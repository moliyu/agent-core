import crypto from "node:crypto";
import type http from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { OasisEditorBridge } from "../bridge/oasis-editor-bridge.js";
import type { PageBridge } from "../bridge/page-bridge.js";
import { ensureIdeReady } from "../bridge/ide-actions.js";
import { getCurrentPackageVersion } from "../runtime/managed-runtime.js";
import { allOasisTools, resolveToolExecutionMode } from "../tools/oasis-editor-tools.js";
import { WorkspaceContext } from "../workspace/context.js";
import type { StudioApprovalGate } from "./approval-gate.js";
import type { StudioBridgeHub } from "./bridge-hub.js";
import { StudioTurnBudgetGuard, type StudioToolBudgetConfig } from "./tool-budget.js";
import type { StudioSlotId } from "./types.js";

export interface StudioMcpHttpOptions {
  workspaceDir: string;
  mcpToken: string;
  authToken?: string;
  bridgeHub: StudioBridgeHub;
  approvalGate: StudioApprovalGate;
  getActiveSessionId?: () => string | undefined;
  getActiveTurnId?: () => string | undefined;
  budgetConfig?: Partial<StudioToolBudgetConfig>;
  onToolActivity?: (activity: {
    phase: "start" | "result";
    toolName: string;
    args?: Record<string, any>;
    ok?: boolean;
    durationMs?: number;
  }) => void;
}

/**
 * 仅适用于外部 CDP Chrome 模式的浏览器管理类工具集合：
 * 在 Studio 内嵌工作台模式下从 tools/list 中隐藏，且被意外调用时返回明确提示。
 * 标准 CLI `agent-core mcp` (src/mcp/server.ts) 不受此列表影响。
 */
export const STUDIO_BLOCKED_CDP_TOOLS = new Set<string>([
  "launch_browser",
  "connect_browser",
  "close_browser",
  "list_tabs",
  "open_tab",
  "switch_tab",
  "close_tab",
  "login_oasis",
  "ensure_ide_ready",
]);

export function getStudioVisibleTools<T extends { name: string }>(tools: readonly T[]): T[] {
  return tools.filter((t) => !STUDIO_BLOCKED_CDP_TOOLS.has(t.name));
}

export const STUDIO_MCP_INSTRUCTIONS = [
  "你是运行在 Oasis Studio 内嵌工作台中的低代码可视化页面编排助手。",
  "所有浏览器操作均通过 Studio 内嵌视图与 studio-bridge.js 执行，无需也不要启动外部 Chrome。",
  "右侧已直连 IDE 画布与业务/管理端视图，可直接调用 open_blank_canvas、open_page、inspect_ui_tree、inspect_page、interact_page、inspect_network 等工具操作或排查；高危删除（confirm: true）会触发前端确认卡片等待用户确认。",
  "需要从服务端重新加载当前画布（如他人更新了页面）时，直接调用 open_page({ name, reload: true })，无需使用 evaluate_browser 查找刷新按钮或手写 location.reload()。",
  "元数据收敛规则：用户未指定具体 BM/BE 时，优先使用 inspect_be 的 beKeyword / onlyChildBe / listAttachmentReady 定位，找到 1–2 个有数据候选即停手进入搭建，禁止拉全库 BM 逐个遍历，也禁止用 page_fetch 裸猜 /com/... 接口。",
  "/com 联调红线：request 省略 /api 前缀；condition 键须成对（-operator 两位数字码 + -value）且 page >= 1；禁止 updateByBeField 做常规更新；Calculated/Vertical 字段不可筛选排序；完整细则调 get_ui_components({ componentType: 'DATA_AND_API' }) 或 get_component_def({ componentType: 'DATA_AND_API' }) 读取 DATA_AND_API。",
].join("\n");

/**
 * 内置 Streamable HTTP MCP 服务端：挂载在 Studio Server 的 /mcp 端点，
 * 携带独立 Bearer mcpToken 鉴权，直接将 Studio 可用的 Oasis 工具路由到 StudioBridgeHub。
 */
export class StudioMcpHttpHandler {
  private sessions = new Map<
    string,
    { server: Server; transport: StreamableHTTPServerTransport }
  >();
  private mutationQueue: Promise<void> = Promise.resolve();
  private readonly budgetGuard: StudioTurnBudgetGuard;

  constructor(private readonly options: StudioMcpHttpOptions) {
    this.budgetGuard = new StudioTurnBudgetGuard(options.budgetConfig);
  }

  private enqueueMutation<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.mutationQueue.then(fn, fn);
    this.mutationQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private resolveSlotForTarget(targetId?: string, urlMatch?: string): StudioSlotId {
    if (targetId === "app" || targetId === "studio-app") return "app";
    if (targetId === "ide" || targetId === "studio-ide") return "ide";
    if (urlMatch) {
      const needle = urlMatch.toLowerCase();
      const snapshots = this.options.bridgeHub.getSnapshots();
      const matched = snapshots.find(
        (s) =>
          (s.currentUrl || "").toLowerCase().includes(needle) ||
          (s.targetUrl || "").toLowerCase().includes(needle) ||
          (s.title || "").toLowerCase().includes(needle)
      );
      if (matched) return matched.slotId;
      if (needle.includes("/app") || needle.includes("/admin") || needle.includes("/preview")) {
        return "app";
      }
    }
    return "ide";
  }

  private createConfiguredServer(): Server {
    const serverVersion = getCurrentPackageVersion();
    const server = new Server(
      {
        name: "oasis-agent-core",
        version: serverVersion,
      },
      {
        capabilities: { tools: {} },
        instructions: STUDIO_MCP_INSTRUCTIONS,
      }
    );

    const visibleTools = getStudioVisibleTools(allOasisTools);

    server.setRequestHandler(ListToolsRequestSchema, async () => {
      return {
        tools: visibleTools.map((t) => {
          const jsonSchema = z.toJSONSchema(t.parameters, { target: "openapi-3.0" }) as any;
          return {
            name: t.name,
            description: t.description,
            inputSchema: {
              type: "object",
              properties: jsonSchema.properties ?? {},
              required: jsonSchema.required ?? [],
            },
          };
        }),
      };
    });

    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name, arguments: rawArgs } = request.params;
      if (STUDIO_BLOCKED_CDP_TOOLS.has(name)) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `工具 [${name}] 仅适用于外部 CDP Chrome 模式，在 Oasis Studio 内嵌工作台中已禁用。右侧已直连内嵌 IDE 画布与业务/管理端页面，无需启动外部浏览器或管理 Chrome 标签页，请直接调用 open_blank_canvas、open_page、inspect_ui_tree、inspect_page、interact_page、inspect_network 等工具。`,
            },
          ],
        };
      }
      const tool = visibleTools.find((t) => t.name === name);
      if (!tool) {
        return {
          isError: true,
          content: [{ type: "text", text: `未知工具: ${name}` }],
        };
      }

      const workspace = WorkspaceContext.findAndLoad(this.options.workspaceDir);
      const startedAt = Date.now();
      const activeTurnId = this.options.getActiveTurnId?.();
      let preBudgetWarnings: string[] = [];

      try {
        const validatedArgs = tool.parameters.parse(rawArgs ?? {}) as Record<string, any>;

        // 按 turnId 隔离的只读预算与重复调用门禁（绝不阻断写操作）
        const preBudget = this.budgetGuard.beforeCall(activeTurnId, name, validatedArgs);
        if (!preBudget.allowed) {
          this.options.onToolActivity?.({
            phase: "result",
            toolName: name,
            ok: false,
            durationMs: Date.now() - startedAt,
          });
          return {
            isError: true,
            content: [{ type: "text", text: preBudget.blockReason }],
          };
        }
        preBudgetWarnings = preBudget.warnings;

        // 高危操作二次确认门禁
        if (this.options.approvalGate.requiresApproval(name, validatedArgs)) {
          const decision = await this.options.approvalGate.requestApproval(
            name,
            validatedArgs,
            this.options.getActiveSessionId?.()
          );
          if (!decision.approved) {
            return {
              isError: true,
              content: [
                {
                  type: "text",
                  text: decision.reason || "用户已在 Studio 工作台拒绝该高危操作",
                },
              ],
            };
          }
        }

        this.options.onToolActivity?.({ phase: "start", toolName: name, args: validatedArgs });

        const mode = resolveToolExecutionMode(tool, validatedArgs);

        const getOrInitPageBridge = async (
          _excludeTargetIds?: string[],
          overrideEditorUrl?: string
        ): Promise<PageBridge> => {
          this.options.bridgeHub.activateSlot("ide");
          if (overrideEditorUrl) {
            await this.options.bridgeHub.openTab(overrideEditorUrl, { slot: "ide" });
            // 切换环境 URL 会触发 iframe 重载，留出短暂窗口等待新 studio-bridge.js 握手
            await new Promise((r) => setTimeout(r, 300));
          }
          await this.options.bridgeHub.waitForSlotConnected("ide", 12000);
          return this.options.bridgeHub.createPageBridge("ide");
        };

        const getOrInitEditor = async (): Promise<OasisEditorBridge> => {
          this.options.bridgeHub.activateSlot("ide");
          await this.options.bridgeHub.waitForSlotConnected("ide", 8000);
          const pageBridge = this.options.bridgeHub.createPageBridge("ide");
          const editor = new OasisEditorBridge(pageBridge);
          try {
            await editor.waitForReady(5000);
            return editor;
          } catch {
            if (
              workspace.config.editor.url ||
              (workspace.config.editor.username && workspace.config.editor.password)
            ) {
              const res = await ensureIdeReady(pageBridge, {
                editorUrl: workspace.config.editor.url,
                editorUsername: workspace.config.editor.username,
                editorPassword: workspace.config.editor.password,
              }).catch(() => null);
              if (res?.bridgeReady) return editor;
            }
            throw new Error(
              "Studio 右侧 IDE 画布 Bridge 尚未就绪。请确认右侧已打开并登录 Oasis IDE 画布，或先调用 open_blank_canvas / open_page。"
            );
          }
        };

        let result: unknown;
        switch (mode) {
          case "offline": {
            const getLiveEditor = async (): Promise<OasisEditorBridge | null> => {
              try {
                const pb = this.options.bridgeHub.createPageBridge("ide");
                const ed = new OasisEditorBridge(pb);
                const av = await ed.getAvailability();
                return av?.available ? ed : null;
              } catch {
                return null;
              }
            };
            result = await tool.execute(null as any, validatedArgs, {
              workspace,
              getLiveEditor,
              sessionProvider: this.options.bridgeHub,
            });
            break;
          }

          case "page": {
            const slotId = this.resolveSlotForTarget(
              validatedArgs?.targetId,
              validatedArgs?.urlMatch
            );
            await this.options.bridgeHub.waitForSlotConnected(slotId, 8000);
            const pageBridge = this.options.bridgeHub.createPageBridge(slotId);
            result = await tool.execute(new OasisEditorBridge(pageBridge), validatedArgs, {
              workspace,
              pageBridge,
              sessionProvider: this.options.bridgeHub,
            });
            break;
          }

          case "ide_lifecycle": {
            result = await this.enqueueMutation(async () => {
              return await tool.execute(null as any, validatedArgs, {
                workspace,
                getOrInitPageBridge,
                sessionProvider: this.options.bridgeHub,
              });
            });
            break;
          }

          case "editor_mutation": {
            result = await this.enqueueMutation(async () => {
              const editor = await getOrInitEditor();
              return await tool.execute(editor, validatedArgs, {
                workspace,
                sessionProvider: this.options.bridgeHub,
              });
            });
            break;
          }

          case "editor_read": {
            const editor = await getOrInitEditor();
            result = await tool.execute(editor, validatedArgs, {
              workspace,
              sessionProvider: this.options.bridgeHub,
            });
            break;
          }
        }

        const postBudget = this.budgetGuard.afterCall(activeTurnId, name, true, result);
        if (postBudget.blockAfter) {
          this.options.onToolActivity?.({
            phase: "result",
            toolName: name,
            ok: false,
            durationMs: Date.now() - startedAt,
          });
          return {
            isError: true,
            content: [{ type: "text", text: postBudget.blockReason }],
          };
        }

        this.options.onToolActivity?.({
          phase: "result",
          toolName: name,
          ok: true,
          durationMs: Date.now() - startedAt,
        });

        const baseText = typeof result === "string" ? result : JSON.stringify(result, null, 2);
        const allBudgetWarnings = [...preBudget.warnings, ...postBudget.warnings];
        const finalText =
          allBudgetWarnings.length > 0
            ? `${baseText}\n\n${allBudgetWarnings.join("\n")}`
            : baseText;

        return {
          content: [
            {
              type: "text",
              text: finalText,
            },
          ],
        };
      } catch (err: any) {
        const postErrBudget = this.budgetGuard.afterCall(activeTurnId, name, false);
        this.options.onToolActivity?.({
          phase: "result",
          toolName: name,
          ok: false,
          durationMs: Date.now() - startedAt,
        });
        const errText = `执行工具 [${name}] 出错: ${err?.message || err}`;
        let finalErrText = errText;
        if (postErrBudget.blockAfter) {
          finalErrText = `${errText}\n\n${postErrBudget.blockReason}`;
        } else {
          const allErrWarnings = [...preBudgetWarnings, ...postErrBudget.warnings];
          if (allErrWarnings.length > 0) {
            finalErrText = `${errText}\n\n${allErrWarnings.join("\n")}`;
          }
        }
        return {
          isError: true,
          content: [{ type: "text", text: finalErrText }],
        };
      }
    });

    return server;
  }

  public isAuthorizedRequest(req: http.IncomingMessage): boolean {
    const timingSafeEqualStr = (provided: string, expected: string): boolean => {
      if (!provided || !expected) return false;
      const a = Buffer.from(provided, "utf-8");
      const b = Buffer.from(expected, "utf-8");
      if (a.length !== b.length) return false;
      return crypto.timingSafeEqual(a, b);
    };

    const validTokens = [this.options.mcpToken];
    if (this.options.authToken && this.options.authToken !== this.options.mcpToken) {
      validTokens.push(this.options.authToken);
    }

    const authRaw = Array.isArray(req.headers.authorization)
      ? req.headers.authorization[0]
      : req.headers.authorization;
    if (typeof authRaw === "string") {
      const match = authRaw.trim().match(/^Bearer\s+(.+)$/i);
      if (match) {
        const bearer = match[1].trim();
        if (validTokens.some((tok) => timingSafeEqualStr(bearer, tok))) {
          return true;
        }
      }
    }

    const studioTokenRaw = Array.isArray(req.headers["x-studio-token"])
      ? req.headers["x-studio-token"][0]
      : req.headers["x-studio-token"];
    if (typeof studioTokenRaw === "string") {
      const token = studioTokenRaw.trim();
      if (validTokens.some((tok) => timingSafeEqualStr(token, tok))) {
        return true;
      }
    }

    return false;
  }

  public async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    parsedBody?: unknown
  ): Promise<void> {
    // 独立 Bearer / X-Studio-Token 鉴权（timing-safe）
    if (!this.isAuthorizedRequest(req)) {
      res.writeHead(401, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify({ error: "Unauthorized: invalid Studio MCP token" }));
      return;
    }

    const sessionIdHeader = req.headers["mcp-session-id"];
    const sessionId = Array.isArray(sessionIdHeader) ? sessionIdHeader[0] : sessionIdHeader;

    if (sessionId && this.sessions.has(sessionId)) {
      const existing = this.sessions.get(sessionId)!;
      await existing.transport.handleRequest(req, res, parsedBody);
      return;
    }

    if (req.method === "POST") {
      const server = this.createConfiguredServer();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => crypto.randomUUID(),
        onsessioninitialized: (newSid) => {
          this.sessions.set(newSid, { server, transport });
        },
      });
      transport.onclose = () => {
        const sid = transport.sessionId;
        if (sid) {
          this.sessions.delete(sid);
        }
      };
      await server.connect(transport);
      await transport.handleRequest(req, res, parsedBody);
      return;
    }

    res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Missing or unknown mcp-session-id" }));
  }

  public async closeAll(): Promise<void> {
    for (const { transport } of this.sessions.values()) {
      try {
        await transport.close();
      } catch {
        // ignore
      }
    }
    this.sessions.clear();
  }
}
