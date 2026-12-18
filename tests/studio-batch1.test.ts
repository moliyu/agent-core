import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ProxyNetworkMonitor } from "../src/bridge/proxy-network-monitor.js";
import {
  buildStudioContextSnapshot,
  MAX_STUDIO_CONTEXT_CHARS,
  prependStudioContext,
  type StudioContextBridgeReader,
} from "../src/studio/context-snapshot.js";
import {
  resolveDefaultEnvironmentStorePath,
  resolveStudioHomeDir,
} from "../src/studio/env-store.js";
import {
  getStudioVisibleTools,
  STUDIO_BLOCKED_CDP_TOOLS,
  STUDIO_MCP_INSTRUCTIONS,
} from "../src/studio/mcp-http.js";
import { EngineRegistry } from "../src/studio/runners/engine-registry.js";
import { StudioServer } from "../src/studio/server.js";
import {
  DEFAULT_SESSION_TITLE,
  deriveSessionTitleFromText,
  resolveDefaultSessionsDir,
  StudioSessionStore,
} from "../src/studio/session-store.js";
import type {
  AgentRunRequest,
  AgentRunner,
  StudioAgentEvent,
  StudioSlotSnapshot,
} from "../src/studio/types.js";
import { allOasisTools } from "../src/tools/oasis-editor-tools.js";

function parseMcpSseOrJson(text: string): any {
  const dataLine = text.split("\n").find((l) => l.startsWith("data:"));
  return dataLine ? JSON.parse(dataLine.slice("data:".length).trim()) : JSON.parse(text);
}

describe("Studio Batch 1: MCP CDP tool filtering", () => {
  const servers: StudioServer[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.stop();
    }
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it("hides CDP browser management tools in Studio while keeping all Oasis editing/inspection tools and leaving standard allOasisTools intact", () => {
    // 标准 CDP 模式（allOasisTools）100% 保持不变，依然包含 launch_browser（共 26 个工具）
    expect(allOasisTools.length).toBe(26);
    expect(allOasisTools.some((t) => t.name === "launch_browser")).toBe(true);

    // Studio 模式过滤后：不包含任何老 CDP 浏览器管理类工具
    const visible = getStudioVisibleTools(allOasisTools);
    const names = new Set(visible.map((t) => t.name));
    for (const blocked of STUDIO_BLOCKED_CDP_TOOLS) {
      expect(names.has(blocked)).toBe(false);
    }

    // 核心页面编辑、组件定义、UI 树、DOM/网络/控制台检查、菜单/词条/Transform/Prompt 工具完整保留
    const expectedCoreTools = [
      "inspect_ui_tree",
      "edit_ui_tree",
      "apply_ui_tree",
      "batch_edit_ui_tree",
      "get_ui_components",
      "get_component_def",
      "click_ui_element",
      "open_blank_canvas",
      "open_page",
      "save_page",
      "inspect_network",
      "page_fetch",
      "evaluate_browser",
      "inspect_page",
      "interact_page",
      "mount_menu",
      "delete_menu",
      "delete_page",
      "inspect_be",
      "create_prompt",
      "ensure_messages",
      "delete_messages",
      "ensure_transforms",
      "delete_transforms",
      "manage_migration_project",
    ];
    for (const toolName of expectedCoreTools) {
      expect(names.has(toolName)).toBe(true);
    }
    expect(visible.length).toBe(25);
  });

  it("documents open_page({ name, reload: true }) in STUDIO_MCP_INSTRUCTIONS for canvas reload", () => {
    expect(STUDIO_MCP_INSTRUCTIONS).toContain("open_page({ name, reload: true })");
    expect(STUDIO_MCP_INSTRUCTIONS).toContain("evaluate_browser");
    expect(STUDIO_MCP_INSTRUCTIONS).toContain("location.reload()");
  });

  it("rejects direct calls to blocked CDP tools on Studio /mcp with clear embedded-view guidance", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "studio-mcp-filter-"));
    tempDirs.push(tmp);
    const server = new StudioServer({
      host: "127.0.0.1",
      port: 0,
      idePort: 0,
      appPort: 0,
      workspaceDir: path.join(tmp, "ws"),
      envStorePath: path.join(tmp, "environments.json"),
      sessionsDir: path.join(tmp, "sessions"),
    });
    servers.push(server);
    const info = await server.start();

    const initResp = await fetch(info.mcpUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${info.mcpToken}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "test-client", version: "1.0.0" },
        },
      }),
    });
    const mcpSessionId = initResp.headers.get("mcp-session-id")!;

    for (const blockedName of ["launch_browser", "connect_browser", "list_tabs"]) {
      const callResp = await fetch(info.mcpUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: `Bearer ${info.mcpToken}`,
          "mcp-session-id": mcpSessionId,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: blockedName, arguments: {} },
        }),
      });
      expect(callResp.status).toBe(200);
      const payload = parseMcpSseOrJson(await callResp.text());
      expect(payload.result.isError).toBe(true);
      const errText = String(payload.result.content?.[0]?.text || "");
      expect(errText).toContain(blockedName);
      expect(errText).toContain("无需启动外部浏览器");
    }
  });
});

describe("Studio Batch 1: Live context snapshot", () => {
  function createMockBridgeReader(opts: {
    snapshots: StudioSlotSnapshot[];
    consoleErrors?: Array<{ message: string; source?: string; ts: number }>;
    networkEntries?: Array<{ method: string; url: string; status?: number; failed?: boolean; errorText?: string }>;
    ideSummary?: { pageName?: string; pageId?: string; bmName?: string } | null;
    ideDelayMs?: number;
  }): { reader: StudioContextBridgeReader; evalCalls: number } {
    const monitor = new ProxyNetworkMonitor();
    for (const item of opts.networkEntries || []) {
      const id = monitor.recordRequest({ method: item.method, url: item.url });
      if (item.failed) {
        monitor.recordFailure(id, item.errorText || "net::ERR_FAILED");
      } else {
        monitor.recordResponse(id, { status: item.status ?? 200 });
      }
    }
    const state = { evalCalls: 0 };
    const reader: StudioContextBridgeReader = {
      getSnapshots: () => opts.snapshots,
      getRecentConsoleErrors: (_slotId, limit = 3) => (opts.consoleErrors || []).slice(-limit),
      getNetworkMonitor: () => monitor,
      callSlot: async () => {
        state.evalCalls += 1;
        if (opts.ideDelayMs) {
          await new Promise((r) => setTimeout(r, opts.ideDelayMs));
        }
        return opts.ideSummary ?? null;
      },
    };
    return {
      reader,
      get evalCalls() {
        return state.evalCalls;
      },
    };
  }

  it("builds IDE context snapshot with page summary, recent 3 console errors, and recent 3 >=400 network failures", async () => {
    const mock = createMockBridgeReader({
      snapshots: [
        {
          slotId: "ide",
          targetUrl: "http://127.0.0.1:5173",
          proxyPort: 3801,
          connected: true,
          currentUrl: "http://localhost:3801/ide/editor?pageId=p-101",
          bridgeReady: true,
          updatedAt: Date.now(),
        },
      ],
      ideSummary: { pageName: "订单列表页", pageId: "p-101", bmName: "OrderBM" },
      consoleErrors: [
        { message: "Error 1", ts: 1 },
        { message: "Error 2", ts: 2 },
        { message: "Error 3", ts: 3 },
        { message: "Error 4", ts: 4 },
      ],
      networkEntries: [
        { method: "GET", url: "http://localhost:3801/api/ok", status: 200 },
        { method: "POST", url: "http://localhost:3801/api/v1/order/save", status: 500 },
        { method: "GET", url: "http://localhost:3801/api/v1/order/404", status: 404 },
        { method: "DELETE", url: "http://localhost:3801/api/v1/order/del", status: 403 },
        { method: "PUT", url: "http://localhost:3801/api/v1/order/old", status: 502 },
      ],
    });

    const ctx = await buildStudioContextSnapshot({
      activeSlot: "ide",
      bridgeHub: mock.reader,
    });

    expect(ctx.startsWith("<studio_context>")).toBe(true);
    expect(ctx.endsWith("</studio_context>")).toBe(true);
    expect(ctx.length).toBeLessThan(1200);
    expect(ctx).toContain("IDE 画布 (ide)");
    expect(ctx).toContain("/ide/editor?pageId=p-101");
    expect(ctx).toContain("已连接（画布 Bridge 就绪）");
    expect(ctx).toContain("pageName=订单列表页");
    expect(ctx).toContain("pageId=p-101");
    expect(ctx).toContain("bmName=OrderBM");
    // 只取最近 3 条控制台错误（Error 2, 3, 4），不包含 Error 1
    expect(ctx).not.toContain("Error 1");
    expect(ctx).toContain("Error 2");
    expect(ctx).toContain("Error 4");
    // 只取最近 3 条 >= 400 请求，不含 200 OK
    expect(ctx).not.toContain("/api/ok");
    expect(ctx).toContain("PUT /api/v1/order/old -> 502");
    expect(ctx).toContain("DELETE /api/v1/order/del -> 403");
    expect(ctx).toContain("GET /api/v1/order/404 -> 404");
    expect(ctx).toContain("无需启动外部浏览器");
  });

  it("builds App view snapshot without calling IDE eval and falls back promptly on IDE summary timeout", async () => {
    const appMock = createMockBridgeReader({
      snapshots: [
        {
          slotId: "app",
          targetUrl: "https://sit.example.com/app",
          proxyPort: 3802,
          connected: true,
          currentUrl: "http://localhost:3802/app/demoapp/dashboard?ac=demoapp",
          bridgeReady: false,
          updatedAt: Date.now(),
        },
      ],
    });
    const appCtx = await buildStudioContextSnapshot({
      activeSlot: "app",
      bridgeHub: appMock.reader,
    });
    expect(appCtx).toContain("业务/管理端 (app)");
    expect(appCtx).toContain("/app/demoapp/dashboard?ac=demoapp");
    expect(appMock.evalCalls).toBe(0);

    // IDE eval 超时兜底（50ms 超时，mock 延迟 400ms，不会卡住）
    const slowMock = createMockBridgeReader({
      snapshots: [
        {
          slotId: "ide",
          targetUrl: "http://127.0.0.1:5173",
          proxyPort: 3801,
          connected: true,
          currentUrl: "http://localhost:3801/",
          bridgeReady: true,
          updatedAt: Date.now(),
        },
      ],
      ideSummary: { pageName: "SlowPage" },
      ideDelayMs: 400,
    });
    const started = Date.now();
    const timedOutCtx = await buildStudioContextSnapshot({
      activeSlot: "ide",
      bridgeHub: slowMock.reader,
      ideSummaryTimeoutMs: 60,
    });
    expect(Date.now() - started).toBeLessThan(250);
    expect(timedOutCtx).toContain("IDE 画布 (ide)");
    expect(timedOutCtx).not.toContain("SlowPage");
  });

  it("clamps overly long context snapshots strictly under maxChars and preserves closing tag", async () => {
    const longErr = "E".repeat(400);
    const mock = createMockBridgeReader({
      snapshots: [
        {
          slotId: "ide",
          targetUrl: "http://127.0.0.1:5173/" + "x".repeat(300),
          proxyPort: 3801,
          connected: true,
          bridgeReady: true,
          updatedAt: Date.now(),
        },
      ],
      consoleErrors: [
        { message: longErr, ts: 1 },
        { message: longErr, ts: 2 },
        { message: longErr, ts: 3 },
      ],
      networkEntries: [
        { method: "POST", url: "http://localhost:3801/" + "p".repeat(250), status: 500 },
        { method: "POST", url: "http://localhost:3801/" + "q".repeat(250), status: 502 },
        { method: "POST", url: "http://localhost:3801/" + "r".repeat(250), status: 503 },
      ],
    });

    const ctx = await buildStudioContextSnapshot({
      activeSlot: "ide",
      bridgeHub: mock.reader,
      maxChars: 360,
    });
    expect(ctx.length).toBeLessThanOrEqual(360);
    expect(ctx.endsWith("</studio_context>")).toBe(true);
    expect(MAX_STUDIO_CONTEXT_CHARS).toBeLessThan(1200);

    const combined = prependStudioContext("帮我查一下页面报错", ctx);
    expect(combined.startsWith("<studio_context>")).toBe(true);
    expect(combined.endsWith("帮我查一下页面报错")).toBe(true);
  });
});

describe("Studio Batch 1: SessionStore persistence & StudioServer restart", () => {
  const servers: StudioServer[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.stop();
    }
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it("supports OASIS_STUDIO_HOME override for home, sessions, and env paths", () => {
    const prev = process.env.OASIS_STUDIO_HOME;
    const customHome = fs.mkdtempSync(path.join(os.tmpdir(), "oasis-studio-home-"));
    tempDirs.push(customHome);
    try {
      process.env.OASIS_STUDIO_HOME = customHome;
      expect(resolveStudioHomeDir()).toBe(path.resolve(customHome));
      expect(resolveDefaultSessionsDir()).toBe(path.join(path.resolve(customHome), "sessions"));
      expect(resolveDefaultEnvironmentStorePath()).toBe(
        path.join(path.resolve(customHome), "environments.json")
      );
    } finally {
      if (prev === undefined) delete process.env.OASIS_STUDIO_HOME;
      else process.env.OASIS_STUDIO_HOME = prev;
    }
  });

  it("persists sessions to JSON files, auto-derives 28-char titles, reloads sorted by updatedAt, and deletes cleanly", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-session-store-"));
    tempDirs.push(dir);

    expect(deriveSessionTitleFromText("   ")).toBe(DEFAULT_SESSION_TITLE);
    const longPrompt = "帮我新建一个包含顶部筛选表单和底部明细表格以及弹窗编辑功能的复杂管理页面";
    expect(deriveSessionTitleFromText(longPrompt).length).toBe(28);

    const store1 = new StudioSessionStore({ sessionsDir: dir, defaultEngine: "codex" });
    const s1 = store1.createSession({ engine: "codex", model: "gpt-5" });
    store1.appendMessage(s1.id, { id: "u1", role: "user", text: longPrompt });
    store1.updateSessionMeta(s1.id, { engineSessionId: "codex-thread-1" });

    const s2 = store1.createSession({ engine: "claude-code" });
    store1.appendMessage(s2.id, { id: "u2", role: "user", text: "第二个会话" });

    expect(fs.existsSync(path.join(dir, `${s1.id}.json`))).toBe(true);
    expect(fs.existsSync(path.join(dir, `${s2.id}.json`))).toBe(true);

    // 重启重载
    const store2 = new StudioSessionStore({ sessionsDir: dir, defaultEngine: "codex" });
    const summaries = store2.listSummaries();
    expect(summaries).toHaveLength(2);
    expect(summaries.some((s) => s.id === s1.id && s.title.length === 28 && s.messageCount === 1)).toBe(true);
    expect(store2.getSession(s1.id)?.engineSessionId).toBe("codex-thread-1");

    // 删除 s2
    expect(store2.deleteSession(s2.id)).toBe(true);
    expect(fs.existsSync(path.join(dir, `${s2.id}.json`))).toBe(false);
    expect(store2.listSummaries()).toHaveLength(1);
  });

  it("injects <studio_context> to runner without polluting persisted user messages, and restores history + engineSessionId after StudioServer restart", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "studio-e2e-sessions-"));
    tempDirs.push(tmp);
    const sessionsDir = path.join(tmp, "sessions");
    const envStorePath = path.join(tmp, "environments.json");
    const workspaceDir = path.join(tmp, "workspace");

    const received1: AgentRunRequest[] = [];
    const makeRegistry = (received: AgentRunRequest[], nextEngineSid: string) => {
      const runner: AgentRunner = {
        id: "mock",
        displayName: "MockEngine",
        probe: async () => ({ id: "mock", name: "MockEngine", installed: true, version: "1.0.0" }),
        runTurn: async (req: AgentRunRequest, onEvent: (ev: StudioAgentEvent) => void) => {
          received.push(req);
          onEvent({
            type: "session_init",
            sessionId: req.sessionId,
            engineSessionId: req.engineSessionId || nextEngineSid,
            engine: "mock",
            model: req.model,
          });
          onEvent({
            type: "tool_start",
            sessionId: req.sessionId,
            callId: "c1",
            toolName: "inspect_ui_tree",
            args: {},
            startedAt: Date.now(),
          });
          onEvent({
            type: "tool_result",
            sessionId: req.sessionId,
            callId: "c1",
            toolName: "inspect_ui_tree",
            ok: true,
            durationMs: 12,
            summary: "ok",
          });
          onEvent({ type: "text_delta", sessionId: req.sessionId, text: "已检查完成" });
          onEvent({
            type: "turn_complete",
            sessionId: req.sessionId,
            status: "ok",
            durationMs: 25,
            engineSessionId: req.engineSessionId || nextEngineSid,
          });
          return { engineSessionId: req.engineSessionId || nextEngineSid };
        },
      };
      const reg = new EngineRegistry();
      reg.register({
        id: "mock",
        label: "MockEngine",
        description: "Mock",
        models: [{ id: "m1", label: "M1", default: true }],
        defaultModel: "m1",
        supportsMcp: true,
        detect: async () => ({ installed: true, version: "1.0.0" }),
        createRunner: () => runner,
      });
      return reg;
    };

    // 第 1 次启动 StudioServer
    const server1 = new StudioServer({
      host: "127.0.0.1",
      port: 0,
      idePort: 0,
      appPort: 0,
      workspaceDir,
      envStorePath,
      sessionsDir,
      engineRegistry: makeRegistry(received1, "eng-resume-42"),
    });
    servers.push(server1);
    const info1 = await server1.start();
    const base1 = `http://127.0.0.1:${info1.port}`;
    const authHeaders1 = { "X-Studio-Token": server1.getAuthToken() };

    // 模拟 1 条控制台报错和 1 条失败接口，确认会注入给 runner
    server1.getBridgeHub().recordConsoleError("ide", { message: "TypeError: boom" });
    const reqId = server1.getBridgeHub().getNetworkMonitor("ide").recordRequest({
      method: "POST",
      url: "http://localhost:3801/api/save",
    });
    server1.getBridgeHub().getNetworkMonitor("ide").recordResponse(reqId, { status: 500 });

    const send1 = await fetch(`${base1}/api/chat/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders1 },
      body: JSON.stringify({ prompt: "帮我看下当前页面报错", engine: "mock", model: "m1" }),
    });
    expect(send1.status).toBe(202);
    const send1Body = (await send1.json()) as any;
    const firstSessionId = send1Body.sessionId;

    await new Promise((r) => setTimeout(r, 80));
    expect(received1).toHaveLength(1);
    // Runner 收到的 prompt 带有 <studio_context>
    expect(received1[0].prompt).toContain("<studio_context>");
    expect(received1[0].prompt).toContain("TypeError: boom");
    expect(received1[0].prompt).toContain("POST /api/save -> 500");
    expect(received1[0].prompt).toContain("帮我看下当前页面报错");

    // 持久化与 GET /api/sessions/:id 中只保存用户原始提问，不含 <studio_context>
    const loaded1 = (await (
      await fetch(`${base1}/api/sessions/${firstSessionId}`, { headers: authHeaders1 })
    ).json()) as any;
    expect(loaded1.session.title).toBe("帮我看下当前页面报错");
    expect(loaded1.session.messages).toHaveLength(2);
    expect(loaded1.session.messages[0].text).toBe("帮我看下当前页面报错");
    expect(loaded1.session.messages[0].text).not.toContain("<studio_context>");
    expect(loaded1.session.messages[1].text).toBe("已检查完成");
    expect(loaded1.session.messages[1].tools?.[0]?.toolName).toBe("inspect_ui_tree");

    // 停止 server1，模拟重启 Studio
    await server1.stop();
    servers.pop();

    // 第 2 次启动 StudioServer（复用同一 sessionsDir）
    const received2: AgentRunRequest[] = [];
    const server2 = new StudioServer({
      host: "127.0.0.1",
      port: 0,
      idePort: 0,
      appPort: 0,
      workspaceDir,
      envStorePath,
      sessionsDir,
      engineRegistry: makeRegistry(received2, "eng-should-not-override"),
    });
    servers.push(server2);
    const info2 = await server2.start();
    const base2 = `http://127.0.0.1:${info2.port}`;
    const authHeaders2 = { "X-Studio-Token": server2.getAuthToken() };

    // 启动后自动选中最近一条历史会话
    const listResp = (await (await fetch(`${base2}/api/sessions`, { headers: authHeaders2 })).json()) as any;
    expect(listResp.activeSessionId).toBe(firstSessionId);
    expect(listResp.sessions).toHaveLength(1);
    expect(listResp.sessions[0].title).toBe("帮我看下当前页面报错");
    expect(listResp.sessions[0].messageCount).toBe(2);

    // 继续发消息时自动携带原 engineSessionId（resume）
    const send2 = await fetch(`${base2}/api/chat/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders2 },
      body: JSON.stringify({ prompt: "继续修复", engine: "mock", model: "m1" }),
    });
    expect(send2.status).toBe(202);
    await new Promise((r) => setTimeout(r, 80));
    expect(received2).toHaveLength(1);
    expect(received2[0].engineSessionId).toBe("eng-resume-42");

    // 新建会话 & 切换 & 删除
    const newResp = await fetch(`${base2}/api/sessions/new`, {
      method: "POST",
      headers: authHeaders2,
    });
    expect(newResp.status).toBe(201);
    const newData = (await newResp.json()) as any;
    expect(newData.sessions).toHaveLength(2);

    const delResp = await fetch(`${base2}/api/sessions/${newData.sessionId}`, {
      method: "DELETE",
      headers: authHeaders2,
    });
    expect(delResp.status).toBe(200);
    const delData = (await delResp.json()) as any;
    expect(delData.sessions).toHaveLength(1);
    expect(delData.activeSessionId).toBe(firstSessionId);
  });
});
