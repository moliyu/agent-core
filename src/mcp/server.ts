import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { OasisAgentCore, isNonEditorTarget } from "../index.js";
import { OasisEditorBridge } from "../bridge/oasis-editor-bridge.js";
import { PageBridge } from "../bridge/page-bridge.js";
import { openBlankCanvas, openExistingPage, ensureIdeReady, deletePage } from "../bridge/ide-actions.js";
import { allOasisTools, formatTreeOutline } from "../tools/oasis-editor-tools.js";
import { WorkspaceContext } from "../workspace/context.js";
import { ChromeLauncher } from "../cdp/chrome-launcher.js";
import { syncWorkspaceTemplatesIfNeeded } from "../cli/init.js";
import {
  getCurrentPackageVersion,
  readManagedRuntimeState,
  scheduleBackgroundAutoUpdate,
  writeManagedRuntimeState,
} from "../runtime/managed-runtime.js";

export interface McpServerOptions {
  port?: number;
  urlMatch?: string;
  autoLaunchBrowser?: boolean;
}

const MCP_SERVER_INSTRUCTIONS = [
  "你是 Oasis 低代码可视化页面编排助手，请严格遵循以下高效工作流（即使客户端未自动加载 AGENTS.md 或 Skills）：",
  "1. 浏览器与进入画布：新建空白页直接调用 open_blank_canvas，打开历史页面直接调用 open_page（用户若在对话中指定了环境地址，直接传 editorUrl 参数即可切换/打开该环境，无需改 urlMatch；均会自动复用/拉起调试 Chrome 并附带初始画布 outline）；禁止在终端手动启动或杀死 Chrome。",
  "2. 查数据与查组件（最少轮次）：搭 BE 列表/表单前先调 inspect_be；查组件属性与枚举时调用一次 get_component_def({ componentTypes: ['GridPlus', 'Dialog', 'Form', ...] }) 批量获取紧凑完整契约，不要逐个翻本地源码。",
  "3. 搭建与修改：搭建整页/弹窗/Tab 子树优先用 apply_ui_tree（支持嵌套 children 与 slots，一次落画布并返回最新 outline + appliedFixes）；混合更新/移动/删除用 batch_edit_ui_tree，单节点微调用 edit_ui_tree。",
  "4. 关键规范：非拉伸 Container 需显式设 flexRatio: 0；配置 Dialog/Drawer 时直接往内部插子节点，不要在设计态点击打开验证；垂直 Form 的 labelWidth='auto'、null 清洗、GridPlus 必填按钮字段已由 MCP 自动补齐。",
  "5. 保存与预览：默认（preview.auto 为 false）只操作 IDE 画布，不主动保存或切应用验收；仅当用户明确要求保存时调 save_page，明确要求预览/挂菜单/验收（或 preview.auto 显式设为 true 且端到端交付整页）时，才依次调用 save_page -> mount_menu -> inspect_page / interact_page + inspect_network。",
  "6. 破坏性删除（强制用户确认）：调用 delete_page 或 delete_menu 清理页面/菜单时，首次必须不传 confirm（默认 false）以预览待删目标，向用户展示具体页面/菜单并等待用户明确确认后，才允许传 confirm: true 执行真实删除。",
].join("\n");

export async function startMcpServer(options: McpServerOptions = {}): Promise<void> {
  const serverVersion = getCurrentPackageVersion();
  let workspace = WorkspaceContext.findAndLoad();
  const pendingSessionNotices: string[] = [];

  if (!workspace.isInitialized()) {
    console.error(`[oasis-agent-core] ${workspace.getUninitializedErrorMessage()}`);
  } else {
    // 若当前运行版本高于工作区已同步的模板版本，自动静默刷新规范与 Skills（绝对保留 oasis.config.json）
    try {
      const syncRes = syncWorkspaceTemplatesIfNeeded(workspace.rootDir, serverVersion);
      if (syncRes.synced) {
        const msg = `ℹ️ oasis-editor 已自动升级到 v${syncRes.toVersion}，并同步了最新工作区规则与 Skills（已保留 oasis.config.json）。`;
        console.error(`[oasis-agent-core] ${msg}`);
        pendingSessionNotices.push(msg);
      }
    } catch {
      // ignore template sync failure
    }
  }

  // 消费上次后台更新留下的生效提醒（若与模板同步提醒未重复）
  try {
    const runtimeState = readManagedRuntimeState();
    if (runtimeState?.pendingNoticeToVersion === serverVersion) {
      if (pendingSessionNotices.length === 0) {
        pendingSessionNotices.push(
          `ℹ️ oasis-editor 已自动升级到 v${serverVersion}。`
        );
      }
      const { pendingNoticeFromVersion: _f, pendingNoticeToVersion: _t, ...rest } = runtimeState;
      writeManagedRuntimeState(rest);
    }
  } catch {
    // ignore state read/write failure
  }

  // 后台异步检查并静默更新托管运行时（非阻塞、12h 节流、仅托管目录生效）
  void scheduleBackgroundAutoUpdate({
    onUpdateReady: ({ toVersion }) => {
      const msg = `ℹ️ oasis-editor 已在后台更新至 v${toVersion}，重启 AI 客户端后自动生效。`;
      console.error(`[oasis-agent-core] ${msg}`);
      pendingSessionNotices.push(msg);
    },
    onUpdateAvailable: ({ toVersion }) => {
      const msg = `ℹ️ 检测到 oasis-editor 新版本 v${toVersion}，可运行 npx -y @moliyu/agent-core@latest upgrade 升级。`;
      console.error(`[oasis-agent-core] ${msg}`);
      pendingSessionNotices.push(msg);
    },
  });

  function buildToolResponse(result: unknown) {
    const content: Array<{ type: "text"; text: string }> = [
      {
        type: "text",
        text: typeof result === "string" ? result : JSON.stringify(result, null, 2),
      },
    ];
    if (pendingSessionNotices.length > 0) {
      const noticeText = pendingSessionNotices.splice(0, pendingSessionNotices.length).join("\n");
      content.push({ type: "text", text: noticeText });
    }
    return { content };
  }

  const getPort = () => options.port ?? workspace.config.port;
  const getUrlMatch = () => options.urlMatch ?? workspace.config.urlMatch;

  // 创建 MCP Server 实例
  const server = new Server(
    {
      name: "oasis-agent-core",
      version: serverVersion,
    },
    {
      capabilities: {
        tools: {},
      },
      instructions: MCP_SERVER_INSTRUCTIONS,
    }
  );

  let pageBridgeInstance: PageBridge | null = null;
  let editorBridge: OasisEditorBridge | null = null;
  const targetBridges = new Map<string, PageBridge>();
  let mutationQueue: Promise<void> = Promise.resolve();

  function enqueueEditorMutation<T>(fn: () => Promise<T>): Promise<T> {
    const run = mutationQueue.then(fn, fn);
    mutationQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  const getLastTargetStatePath = () =>
    path.join(os.tmpdir(), `oasis-agent-last-target-${getPort()}.json`);

  function loadLastTargetId(): string | undefined {
    try {
      const statePath = getLastTargetStatePath();
      if (!fs.existsSync(statePath)) return undefined;
      const raw = JSON.parse(fs.readFileSync(statePath, "utf-8"));
      return typeof raw?.targetId === "string" && raw.targetId ? raw.targetId : undefined;
    } catch {
      return undefined;
    }
  }

  function saveLastTargetId(targetId?: string, url?: string): void {
    if (!targetId) return;
    try {
      fs.writeFileSync(
        getLastTargetStatePath(),
        JSON.stringify({ targetId, url: url || "", updatedAt: new Date().toISOString() }, null, 2),
        "utf-8"
      );
    } catch {
      // ignore state persistence failures
    }
  }

  function resetBridgeState(): void {
    try {
      pageBridgeInstance?.connection?.close();
    } catch {
      // ignore close errors
    }
    pageBridgeInstance = null;
    editorBridge = null;
  }

  function extractHostname(rawUrl?: string): string {
    if (!rawUrl || !rawUrl.trim()) return "";
    try {
      return new URL(rawUrl.trim()).hostname.toLowerCase();
    } catch {
      return "";
    }
  }

  async function getOrInitPageBridge(
    excludeTargetIds?: string[],
    overrideEditorUrl?: string
  ): Promise<PageBridge> {
    const effectiveEditorUrl = (overrideEditorUrl || workspace.config.editor.url || "").trim();
    const targetHost = extractHostname(effectiveEditorUrl);

    if (pageBridgeInstance && !excludeTargetIds?.includes(pageBridgeInstance.targetId ?? "")) {
      const currentHost = extractHostname(pageBridgeInstance.targetUrl);
      const hostMismatch = Boolean(overrideEditorUrl && targetHost && currentHost !== targetHost);
      if (hostMismatch) {
        resetBridgeState();
      } else {
        try {
          const ok = await pageBridgeInstance.evaluate<boolean>("Boolean(window)");
          if (ok) return pageBridgeInstance;
        } catch {
          pageBridgeInstance = null;
        }
      }
    }

    const port = getPort();
    const urlMatch = getUrlMatch();

    // 检查端口，若未监听且配置允许，自动拉起独立免弹窗 Chrome
    if (options.autoLaunchBrowser !== false) {
      await ChromeLauncher.ensureRunning({
        port,
        userDataDir: workspace.getUserDataDir(),
        targetUrl: effectiveEditorUrl || "about:blank",
      }).catch((e) => {
        console.error(`[oasis-agent-core] 自动启动 Chrome 提示: ${e.message}`);
      });
    }

    // 若用户显式传了 editorUrl 或配置了 editor.url，优先按其 host 精确匹配已有标签页；若显式切环境且尚无对应标签页，直接新开标签页
    let forcedTargetId: string | undefined;
    if (targetHost) {
      try {
        const listResp = await fetch(`http://127.0.0.1:${port}/json/list`);
        if (listResp.ok) {
          const tabs = (await listResp.json()) as Array<{
            id: string;
            type: string;
            url: string;
            title: string;
          }>;
          const matchedTab = tabs.find(
            (t) =>
              t.type === "page" &&
              !isNonEditorTarget(t) &&
              !excludeTargetIds?.includes(t.id) &&
              extractHostname(t.url) === targetHost
          );
          if (matchedTab) {
            forcedTargetId = matchedTab.id;
          } else if (overrideEditorUrl) {
            const newResp = await fetch(
              `http://127.0.0.1:${port}/json/new?${encodeURIComponent(effectiveEditorUrl)}`,
              { method: "PUT" }
            );
            if (newResp.ok) {
              const created = (await newResp.json()) as { id?: string };
              if (created?.id) {
                forcedTargetId = created.id;
              }
            }
          }
        }
      } catch {
        // fall through to standard OasisAgentCore.connect
      }
    }

    pageBridgeInstance = await OasisAgentCore.connect({
      port,
      preferredTargetId: forcedTargetId || loadLastTargetId(),
      excludeTargetIds,
      targetFilter: (target) => {
        if (isNonEditorTarget(target)) {
          return false;
        }
        if (forcedTargetId) {
          return target.id === forcedTargetId;
        }
        if (targetHost && extractHostname(target.url) === targetHost) {
          return true;
        }
        if (urlMatch && urlMatch !== "oasis") {
          return target.url.includes(urlMatch) || target.title.includes(urlMatch);
        }
        const text = (target.title + " " + target.url).toLowerCase();
        return (
          text.includes("oasis") ||
          text.includes("ide") ||
          text.includes("tranzvision") ||
          text.includes("ecrm") ||
          text.includes("devide") ||
          text.includes("platform")
        );
      },
    });

    return pageBridgeInstance;
  }

  async function getPageBridgeForTarget(targetId?: string, targetUrlMatch?: string): Promise<PageBridge> {
    if (!targetId && !targetUrlMatch) {
      return getOrInitPageBridge();
    }

    const cacheKey = targetId ? `id:${targetId}` : `match:${targetUrlMatch}`;
    const cached = targetBridges.get(cacheKey);
    if (cached) {
      try {
        const ok = await cached.evaluate<boolean>("Boolean(window)");
        if (ok) return cached;
      } catch {
        try {
          cached.connection.close();
        } catch {
          // ignore
        }
        targetBridges.delete(cacheKey);
      }
    }

    const port = getPort();
    if (options.autoLaunchBrowser !== false) {
      await ChromeLauncher.ensureRunning({
        port,
        userDataDir: workspace.getUserDataDir(),
        targetUrl: workspace.config.editor.url || "about:blank",
      }).catch((e) => {
        console.error(`[oasis-agent-core] 自动启动 Chrome 提示: ${e.message}`);
      });
    }

    const bridge = await OasisAgentCore.connect({
      port,
      preferredTargetId: targetId,
      includeNonEditor: true,
      targetFilter: (target) => {
        if (targetId) return target.id === targetId;
        if (targetUrlMatch) {
          const needle = targetUrlMatch.toLowerCase();
          return (
            target.url.toLowerCase().includes(needle) ||
            target.title.toLowerCase().includes(needle)
          );
        }
        return false;
      },
    });

    if (targetId && bridge.targetId !== targetId) {
      try {
        bridge.connection.close();
      } catch {
        // ignore
      }
      throw new Error(`未找到指定的浏览器标签页 targetId: ${targetId}`);
    }
    if (
      targetUrlMatch &&
      !bridge.targetUrl?.toLowerCase().includes(targetUrlMatch.toLowerCase())
    ) {
      try {
        bridge.connection.close();
      } catch {
        // ignore
      }
      throw new Error(`未找到匹配 "${targetUrlMatch}" 的浏览器标签页`);
    }

    targetBridges.set(cacheKey, bridge);
    return bridge;
  }

  async function getOrInitEditor(): Promise<OasisEditorBridge> {
    if (editorBridge) {
      try {
        const avail = await editorBridge.getAvailability();
        if (avail && avail.available) {
          saveLastTargetId(editorBridge.pageBridge.targetId, editorBridge.pageBridge.targetUrl);
          return editorBridge;
        }
      } catch {
        editorBridge = null;
      }
    }

    const triedIds: string[] = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      let pageBridge: PageBridge;
      try {
        pageBridge = await getOrInitPageBridge(triedIds.length > 0 ? triedIds : undefined);
      } catch {
        break;
      }
      const candidate = new OasisEditorBridge(pageBridge);
      try {
        await candidate.waitForReady(5000);
        editorBridge = candidate;
        saveLastTargetId(pageBridge.targetId, pageBridge.targetUrl);
        return editorBridge;
      } catch {
        // 快速探测是否已登录但停留在欢迎页/操作面板（尚未进入画布）
        const onIdeShell = await pageBridge
          .evaluate<boolean>(`(() => {
            const hasPwd = Array.from(document.querySelectorAll('input[type="password"]')).some((el) => {
              const r = el.getBoundingClientRect();
              return r.width > 0 && r.height > 0;
            });
            if (hasPwd) return false;
            return Boolean(
              document.querySelector('.menubar_projectMenu__6e2_s, .p-menubar, [class*="WorkspaceOperationPanel"]')
            );
          })()`)
          .catch(() => false);
        if (onIdeShell) {
          saveLastTargetId(pageBridge.targetId, pageBridge.targetUrl);
          throw new Error(
            "当前已登录 Oasis IDE，但尚未进入具体画布页（停留在欢迎页或工作区操作面板），因此画布 Bridge 尚未挂载。请先调用 [open_blank_canvas] 新建空白画布，或调用 [open_page] 打开已有页面后再重试。"
          );
        }

        // 若配置了 editorUrl 或登录凭据，尝试自动打开 IDE 并登录
        if (
          attempt === 0 &&
          (workspace.config.editor.url ||
            (workspace.config.editor.username && workspace.config.editor.password))
        ) {
          const ideRes = await ensureIdeReady(pageBridge, {
            editorUrl: workspace.config.editor.url,
            editorUsername: workspace.config.editor.username,
            editorPassword: workspace.config.editor.password,
          });
          if (ideRes.bridgeReady) {
            editorBridge = candidate;
            saveLastTargetId(pageBridge.targetId, pageBridge.targetUrl);
            return editorBridge;
          }
          if (ideRes.navigated || ideRes.loggedIn) {
            saveLastTargetId(pageBridge.targetId, ideRes.currentUrl || pageBridge.targetUrl);
            throw new Error(
              "已自动打开并登录 Oasis IDE，但当前尚未进入具体画布。请调用 [open_blank_canvas] 自动新建空白页面，或手动进入画布后再重试。"
            );
          }
        }
        if (pageBridge.targetId) {
          triedIds.push(pageBridge.targetId);
        }
        resetBridgeState();
      }
    }

    throw new Error(
      `Oasis 画布通信 Bridge 尚未就绪。若当前尚未打开或尚未登录 Oasis IDE，请先在已打开的 Chrome 窗口中访问对应 IDE 地址并完成登录；若已登录并停留在 IDE 外层页面，可调用 [open_blank_canvas] 自动新建空白页面，或手动进入画布后再重试。`
    );
  }

  const allTools = [...allOasisTools];

  // 1. 注册工具列表
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: allTools.map((t) => {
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

  // 2. 注册工具执行
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const tool = allTools.find((t) => t.name === name);
    if (!tool) {
      return {
        isError: true,
        content: [{ type: "text", text: `未知工具: ${name}` }],
      };
    }

    if (!workspace.isInitialized()) {
      return {
        isError: true,
        content: [{ type: "text", text: workspace.getUninitializedErrorMessage() }],
      };
    }
    workspace = WorkspaceContext.findAndLoad(workspace.rootDir);

    try {
      // 2.1 针对无需编辑器的工具（如 launch_browser、get_component_def），无需连接画布 Bridge
      if (tool.requiresEditor === false) {
        const validatedArgs = tool.parameters.parse(args ?? {});
        const getLiveEditor = async (): Promise<OasisEditorBridge | null> => {
          if (editorBridge) {
            try {
              const av = await editorBridge.getAvailability();
              if (av && av.available) return editorBridge;
            } catch {
              // ignore stale bridge
            }
          }
          try {
            const pb = await OasisAgentCore.connect({
              port: getPort(),
              preferredTargetId: loadLastTargetId(),
              timeoutMs: 2500,
            });
            const candidate = new OasisEditorBridge(pb);
            const av = await candidate.getAvailability();
            if (av && av.available) {
              editorBridge = candidate;
              pageBridgeInstance = pb;
              return candidate;
            }
            try {
              pb.connection.close();
            } catch {}
          } catch {
            // IDE not open or bridge not ready; stay offline
          }
          return null;
        };
        const result = await tool.execute(null as any, validatedArgs, {
          workspace,
          getLiveEditor,
        });
        return buildToolResponse(result);
      }

      if (tool.requiresPageOnly) {
        const validatedArgs = tool.parameters.parse(args ?? {}) as Record<string, any>;
        const pageBridge = await getPageBridgeForTarget(
          validatedArgs?.targetId,
          validatedArgs?.urlMatch
        );
        const result = await tool.execute(
          new OasisEditorBridge(pageBridge),
          validatedArgs,
          { workspace, pageBridge }
        );
        return buildToolResponse(result);
      }

      if (name === "open_blank_canvas") {
        const validatedArgs = tool.parameters.parse(args ?? {}) as Record<string, any>;
        const overrideEditorUrl =
          typeof validatedArgs.editorUrl === "string" ? validatedArgs.editorUrl.trim() : undefined;
        const res = await enqueueEditorMutation(async () => {
          const pageBridge = await getOrInitPageBridge(undefined, overrideEditorUrl);
          await pageBridge.activate();
          const out = await openBlankCanvas(pageBridge, {
            editorUrl: overrideEditorUrl || workspace.config.editor.url,
            editorUsername: workspace.config.editor.username,
            editorPassword: workspace.config.editor.password,
          });
          editorBridge = new OasisEditorBridge(pageBridge);
          await editorBridge.waitForReady(15000);
          saveLastTargetId(pageBridge.targetId, pageBridge.targetUrl);
          let outline: string | undefined;
          try {
            const snap = await editorBridge.getSnapshot();
            outline = formatTreeOutline(snap.serializedNodes, snap.selectedNodeId);
          } catch {
            // ignore outline error
          }
          return { ...out, ...(outline ? { outline } : {}) };
        });
        return buildToolResponse(res);
      }

      if (name === "delete_page") {
        const validatedArgs = tool.parameters.parse(args ?? {}) as Record<string, any>;
        const overrideEditorUrl =
          typeof validatedArgs.editorUrl === "string" ? validatedArgs.editorUrl.trim() : undefined;
        const res = await enqueueEditorMutation(async () => {
          const pageBridge = await getOrInitPageBridge(undefined, overrideEditorUrl);
          const out = await deletePage(pageBridge, {
            name: validatedArgs.name,
            device: validatedArgs.device,
            confirm: validatedArgs.confirm,
            editorUrl: overrideEditorUrl || workspace.config.editor.url,
            editorUsername: workspace.config.editor.username,
            editorPassword: workspace.config.editor.password,
          });
          saveLastTargetId(pageBridge.targetId, pageBridge.targetUrl);
          return out;
        });
        return buildToolResponse(res);
      }

      if (name === "open_page") {
        const validatedArgs = tool.parameters.parse(args ?? {}) as Record<string, any>;
        const overrideEditorUrl =
          typeof validatedArgs.editorUrl === "string" ? validatedArgs.editorUrl.trim() : undefined;
        const res = await enqueueEditorMutation(async () => {
          const pageBridge = await getOrInitPageBridge(undefined, overrideEditorUrl);
          await pageBridge.activate();
          const out = await openExistingPage(pageBridge, {
            name: validatedArgs.name,
            device: validatedArgs.device,
            autoLock: validatedArgs.autoLock,
            editorUrl: overrideEditorUrl || workspace.config.editor.url,
            editorUsername: workspace.config.editor.username,
            editorPassword: workspace.config.editor.password,
          });
          editorBridge = new OasisEditorBridge(pageBridge);
          await editorBridge.waitForReady(15000);
          saveLastTargetId(pageBridge.targetId, pageBridge.targetUrl);
          let outline: string | undefined;
          try {
            const snap = await editorBridge.getSnapshot();
            outline = formatTreeOutline(snap.serializedNodes, snap.selectedNodeId);
          } catch {
            // ignore outline error
          }
          return { ...out, ...(outline ? { outline } : {}) };
        });
        return buildToolResponse(res);
      }

      const validatedArgs = tool.parameters.parse(args ?? {});
      const isMutationTool =
        name === "apply_ui_tree" ||
        name === "edit_ui_tree" ||
        name === "batch_edit_ui_tree" ||
        name === "save_page";
      const shouldActivateCanvas = isMutationTool || name === "click_ui_element";
      const result = isMutationTool
        ? await enqueueEditorMutation(async () => {
            const editor = await getOrInitEditor();
            if (shouldActivateCanvas) {
              await editor.pageBridge.activate();
            }
            return await tool.execute(editor, validatedArgs, { workspace });
          })
        : await (async () => {
            const editor = await getOrInitEditor();
            if (shouldActivateCanvas) {
              await editor.pageBridge.activate();
            }
            return await tool.execute(editor, validatedArgs, { workspace });
          })();
      return buildToolResponse(result);
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `执行工具 [${name}] 出错: ${err.message}` }],
      };
    }
  });

  // 3. 启动标准 stdio 传输通道
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[oasis-agent-core] MCP Server started on stdio, target CDP port: ${getPort()}`);
}
