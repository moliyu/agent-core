import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, afterEach } from "vitest";
import { WebSocket } from "ws";
import { StudioApprovalGate } from "../src/studio/approval-gate.js";
import { StudioEnvironmentStore } from "../src/studio/env-store.js";
import { EngineRegistry } from "../src/studio/runners/engine-registry.js";
import {
  StudioServer,
  isLoopbackHost,
  resolveDefaultStudioWorkspaceDir,
  resolveStudioWorkspaceDir,
} from "../src/studio/server.js";
import type { AgentRunRequest, AgentRunner, StudioAgentEvent } from "../src/studio/types.js";
import { parseFlagValue } from "../src/cli/index.js";

describe("StudioApprovalGate & CLI flags", () => {
  it("intercepts high-risk confirm=true tools and resolves approval/rejection", async () => {
    const emitted: any[] = [];
    const gate = new StudioApprovalGate((ev) => emitted.push(ev), 5000);

    expect(gate.requiresApproval("delete_page", { pageId: "p1", confirm: false })).toBe(false);
    expect(gate.requiresApproval("delete_page", { pageId: "p1", confirm: true })).toBe(true);
    expect(gate.requiresApproval("delete_menu", { menuId: "m1", confirm: true })).toBe(true);
    expect(gate.requiresApproval("delete_messages", { confirm: true })).toBe(true);
    expect(gate.requiresApproval("delete_transforms", { confirm: true })).toBe(true);
    expect(gate.requiresApproval("manage_migration_project", { action: "sync_pending" })).toBe(true);
    expect(gate.requiresApproval("inspect_ui_tree", {})).toBe(false);

    const p = gate.requestApproval("delete_page", { pageName: "测试页", confirm: true }, "s1");
    expect(emitted.length).toBe(1);
    expect(emitted[0].type).toBe("approval_required");
    const approvalId = emitted[0].approvalId;

    expect(gate.resolveApproval(approvalId, true, "确认")).toBe(true);
    const decision = await p;
    expect(decision.approved).toBe(true);
  });

  it("parses both --flag=value and --flag value CLI formats", () => {
    const argv = [
      "node",
      "cli.js",
      "studio",
      "--no-open",
      "--port",
      "3810",
      "--host",
      "0.0.0.0",
      "--ide-url=http://127.0.0.1:5173",
      "--cwd",
      "/tmp/custom-studio-ws",
    ];
    expect(parseFlagValue(argv, "--port")).toBe("3810");
    expect(parseFlagValue(argv, "--host")).toBe("0.0.0.0");
    expect(parseFlagValue(argv, "--ide-url")).toBe("http://127.0.0.1:5173");
    expect(parseFlagValue(argv, "--cwd")).toBe("/tmp/custom-studio-ws");
    expect(parseFlagValue(["node", "cli.js", "studio", "--cwd=./rel-ws"], "--cwd")).toBe("./rel-ws");
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("0.0.0.0")).toBe(false);
  });

  it("resolves default workspace to ~/.oasis-studio/workspace and resolves relative --cwd paths", () => {
    const expectedDefault = path.join(os.homedir(), ".oasis-studio", "workspace");
    expect(resolveDefaultStudioWorkspaceDir()).toBe(expectedDefault);
    expect(resolveStudioWorkspaceDir(undefined, "/tmp/some-other-dir")).toBe(expectedDefault);
    expect(resolveStudioWorkspaceDir("  ", "/tmp/some-other-dir")).toBe(expectedDefault);
    expect(resolveStudioWorkspaceDir("./my-app", "/tmp/base-dir")).toBe(
      path.resolve("/tmp/base-dir", "my-app")
    );
    expect(resolveStudioWorkspaceDir("/tmp/abs-ws", "/tmp/base-dir")).toBe("/tmp/abs-ws");
  });
});

describe("StudioServer integration", () => {
  const servers: StudioServer[] = [];
  const tempDirs: string[] = [];

  function makeTempEnvPath(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-env-test-"));
    tempDirs.push(dir);
    return path.join(dir, "environments.json");
  }

  function makeTempSessionsDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-sessions-test-"));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.stop();
    }
    while (tempDirs.length > 0) {
      const d = tempDirs.pop()!;
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  });

  it("starts on 127.0.0.1, enforces /mcp Bearer auth, lists Studio-filtered MCP tools, and handles WS bridge RPC", async () => {
    const server = new StudioServer({
      host: "127.0.0.1",
      port: 0,
      idePort: 0,
      appPort: 0,
      ideUrl: "http://127.0.0.1:5173",
      envStorePath: makeTempEnvPath(),
      sessionsDir: makeTempSessionsDir(),
    });
    servers.push(server);
    const info = await server.start();

    // 1. /api/state
    const authHeaders = { "X-Studio-Token": server.getAuthToken() };
    const stateResp = await fetch(`http://127.0.0.1:${info.port}/api/state`, {
      headers: authHeaders,
    });
    expect(stateResp.status).toBe(200);
    const state = (await stateResp.json()) as any;
    expect(state.ideUrl).toBe("http://127.0.0.1:5173");
    expect(state.slots.length).toBe(2);

    // 2. /mcp rejects unauthorized
    const unauth = await fetch(info.mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    expect(unauth.status).toBe(401);

    // 3. /mcp initialize + tools/list with Bearer token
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
    expect(initResp.status).toBe(200);
    const mcpSessionId = initResp.headers.get("mcp-session-id");
    expect(mcpSessionId).toBeTruthy();

    const listResp = await fetch(info.mcpUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${info.mcpToken}`,
        "mcp-session-id": mcpSessionId!,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    });
    expect(listResp.status).toBe(200);
    const listText = await listResp.text();
    const jsonPayload = listText.includes("data:")
      ? JSON.parse(
          listText
            .split("\n")
            .find((l) => l.startsWith("data:"))!
            .slice("data:".length)
            .trim()
        )
      : JSON.parse(listText);
    expect(jsonPayload.result.tools.length).toBe(33);
    expect(jsonPayload.result.tools.some((t: any) => t.name === "ensure_datasets")).toBe(true);
    expect(jsonPayload.result.tools.some((t: any) => t.name === "delete_datasets")).toBe(true);
    expect(jsonPayload.result.tools.some((t: any) => t.name === "sync_table_metadata")).toBe(true);
    expect(jsonPayload.result.tools.some((t: any) => t.name === "ensure_be")).toBe(true);
    expect(jsonPayload.result.tools.some((t: any) => t.name === "ensure_bm")).toBe(true);
    expect(jsonPayload.result.tools.some((t: any) => t.name === "inspect_action")).toBe(true);
    expect(jsonPayload.result.tools.some((t: any) => t.name === "save_action")).toBe(true);
    expect(jsonPayload.result.tools.some((t: any) => t.name === "test_action")).toBe(true);
    expect(jsonPayload.result.tools.some((t: any) => t.name === "launch_browser")).toBe(false);

    // 4. WebSocket /ws/bridge RPC round-trip
    const ideToken = server.getBridgeHub().getSlotToken("ide")!;
    const ws = new WebSocket(
      `ws://127.0.0.1:${info.port}/ws/bridge?slot=ide&token=${ideToken}`
    );
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    ws.on("message", (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.type === "rpc" && msg.method === "eval") {
        ws.send(JSON.stringify({ type: "rpc_result", id: msg.id, ok: true, value: "rpc-ok" }));
      }
    });
    const pb = server.getBridgeHub().createPageBridge("ide");
    const evalRes = await pb.evaluate("1+1");
    expect(evalRes).toBe("rpc-ok");
    ws.close();
  });

  it("supports --host 0.0.0.0 without blocking startup or access", async () => {
    const server = new StudioServer({
      host: "0.0.0.0",
      port: 0,
      idePort: 0,
      appPort: 0,
      envStorePath: makeTempEnvPath(),
      sessionsDir: makeTempSessionsDir(),
    });
    servers.push(server);
    const info = await server.start();
    expect(info.host).toBe("0.0.0.0");

    const resp = await fetch(`http://127.0.0.1:${info.port}/api/state`, {
      headers: { "X-Studio-Token": server.getAuthToken() },
    });
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as any;
    expect(body.host).toBe("0.0.0.0");
  });

  it("persists Apifox-style environments via REST API and hot-switches proxy targets", async () => {
    const envPath = makeTempEnvPath();
    const server = new StudioServer({
      host: "127.0.0.1",
      port: 0,
      idePort: 0,
      appPort: 0,
      ideUrl: "http://127.0.0.1:5173",
      envStorePath: envPath,
      sessionsDir: makeTempSessionsDir(),
    });
    servers.push(server);
    const info = await server.start();
    const base = `http://127.0.0.1:${info.port}`;
    const authHeaders = { "X-Studio-Token": server.getAuthToken() };

    // 启动参数自动同步为默认环境
    const list1 = (await (await fetch(`${base}/api/environments`, { headers: authHeaders })).json()) as any;
    expect(list1.environments).toHaveLength(1);
    expect(list1.environments[0].ideUrl).toBe("http://127.0.0.1:5173");

    // 新增 SIT 环境并激活
    const createResp = await fetch(`${base}/api/environments`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({
        name: "SIT 环境",
        ideUrl: "https://sit-ide.example.com",
        appUrl: "https://sit-app.example.com",
        description: "联调测试",
        activate: true,
      }),
    });
    expect(createResp.status).toBe(201);
    const created = (await createResp.json()) as any;
    expect(created.activeEnvId).toBe(created.environment.id);
    expect(created.state.ideUrl).toBe("https://sit-ide.example.com");
    expect(created.state.appUrl).toBe("https://sit-app.example.com");

    // 更新该环境
    const updateResp = await fetch(`${base}/api/environments/${created.environment.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({
        name: "SIT 联调环境",
        ideUrl: "https://sit2-ide.example.com",
        appUrl: "https://sit2-app.example.com",
      }),
    });
    expect(updateResp.status).toBe(200);
    const updated = (await updateResp.json()) as any;
    expect(updated.state.ideUrl).toBe("https://sit2-ide.example.com");

    // 重新读取落盘文件确认持久化
    const reloadedStore = new StudioEnvironmentStore({ storagePath: envPath });
    expect(reloadedStore.getActive()?.name).toBe("SIT 联调环境");
    expect(reloadedStore.getSnapshot().environments).toHaveLength(2);

    // 切回默认环境并删除 SIT 环境
    const defaultId = list1.environments[0].id;
    const actResp = await fetch(`${base}/api/environments/${defaultId}/activate`, {
      method: "POST",
      headers: authHeaders,
    });
    expect(actResp.status).toBe(200);
    const actData = (await actResp.json()) as any;
    expect(actData.state.ideUrl).toBe("http://127.0.0.1:5173");

    const delResp = await fetch(`${base}/api/environments/${created.environment.id}`, {
      method: "DELETE",
      headers: authHeaders,
    });
    expect(delResp.status).toBe(200);
    const delData = (await delResp.json()) as any;
    expect(delData.environments).toHaveLength(1);
  });

  it("exposes registry engines/models via /api/engines and forwards selected engine + model on /api/chat/send", async () => {
    const received: AgentRunRequest[] = [];
    const mockRunner: AgentRunner = {
      id: "agy",
      displayName: "Agy",
      probe: async () => ({ id: "agy", name: "Agy", installed: true, version: "1.5.30" }),
      runTurn: async (req: AgentRunRequest, onEvent: (ev: StudioAgentEvent) => void) => {
        received.push(req);
        onEvent({
          type: "session_init",
          sessionId: req.sessionId,
          engineSessionId: "agy-conv-1",
          engine: "agy",
          model: req.model,
        });
        onEvent({ type: "text_delta", sessionId: req.sessionId, text: "hello" });
        onEvent({
          type: "turn_complete",
          sessionId: req.sessionId,
          status: "ok",
          durationMs: 12,
          engineSessionId: "agy-conv-1",
        });
        return { engineSessionId: "agy-conv-1" };
      },
    };
    let probeRound = 0;
    const registry = new EngineRegistry();
    registry.register({
      id: "agy",
      label: "Agy",
      description: "Antigravity CLI",
      models: [{ id: "", label: "CLI 默认模型", default: true }],
      defaultModel: "",
      supportsMcp: true,
      detect: async () => ({ installed: true, version: "1.5.30" }),
      listModels: async () => {
        probeRound++;
        return {
          models: [
            { id: "", label: "CLI 默认模型", default: true },
            { id: "mock-model-a", label: "Mock Model A" },
            { id: `mock-model-r${probeRound}`, label: `Mock Model R${probeRound}` },
          ],
          defaultModel: "",
        };
      },
      createRunner: () => mockRunner,
    });

    const server = new StudioServer({
      host: "127.0.0.1",
      port: 0,
      idePort: 0,
      appPort: 0,
      envStorePath: makeTempEnvPath(),
      sessionsDir: makeTempSessionsDir(),
      engineRegistry: registry,
    });
    servers.push(server);
    const info = await server.start();
    const base = `http://127.0.0.1:${info.port}`;
    const authHeaders = { "X-Studio-Token": server.getAuthToken() };

    const engResp = (await (await fetch(`${base}/api/engines?refresh=1`, { headers: authHeaders })).json()) as any;
    expect(engResp.engines).toHaveLength(1);
    expect(engResp.engines[0].id).toBe("agy");
    expect(engResp.engines[0].models.map((m: any) => m.id)).toContain("mock-model-a");

    // POST /api/engines/refresh 强制重新探测
    const refreshResp = await fetch(`${base}/api/engines/refresh`, {
      method: "POST",
      headers: authHeaders,
    });
    expect(refreshResp.status).toBe(200);
    const refreshData = (await refreshResp.json()) as any;
    expect(refreshData.ok).toBe(true);
    expect(refreshData.engines[0].models.map((m: any) => m.id)).toContain(
      `mock-model-r${probeRound}`
    );

    // GET /api/state?refresh=1 强制重新探测并返回最新 state
    const stateRefreshResp = (await (await fetch(`${base}/api/state?refresh=1`, { headers: authHeaders })).json()) as any;
    expect(stateRefreshResp.engines[0].models.map((m: any) => m.id)).toContain(
      `mock-model-r${probeRound}`
    );

    const sendResp = await fetch(`${base}/api/chat/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({
        prompt: "测试模型透传",
        engine: "agy",
        model: "mock-model-a",
        permissionProfile: "workspace-write",
      }),
    });
    expect(sendResp.status).toBe(202);
    const sendData = (await sendResp.json()) as any;
    expect(sendData.engine).toBe("agy");
    expect(sendData.model).toBe("mock-model-a");

    // 等待异步 runTurn 完成
    await new Promise((r) => setTimeout(r, 80));
    expect(received).toHaveLength(1);
    expect(received[0].model).toBe("mock-model-a");
  });

  it("waits for cold-start IDE WebSocket bridge connection via waitForSlotConnected", async () => {
    const server = new StudioServer({
      host: "127.0.0.1",
      port: 0,
      idePort: 0,
      appPort: 0,
      envStorePath: makeTempEnvPath(),
      sessionsDir: makeTempSessionsDir(),
    });
    servers.push(server);
    const info = await server.start();

    const hub = server.getBridgeHub();
    const waitPromise = hub.waitForSlotConnected("ide", 3000);

    // 延迟 80ms 模拟 iframe 冷启动建立 WebSocket 连接
    setTimeout(() => {
      const ideToken = hub.getSlotToken("ide")!;
      const ws = new WebSocket(
        `ws://127.0.0.1:${info.port}/ws/bridge?slot=ide&token=${ideToken}`
      );
      ws.once("open", () => {
        setTimeout(() => ws.close(), 100);
      });
    }, 80);

    const connected = await waitPromise;
    expect(connected).toBe(true);
  });

  it("defaults workspaceDir to ~/.oasis-studio/workspace and honors explicit --cwd override", async () => {
    const envPath1 = makeTempEnvPath();
    const defaultServer = new StudioServer({
      host: "127.0.0.1",
      port: 0,
      idePort: 0,
      appPort: 0,
      envStorePath: envPath1,
      sessionsDir: makeTempSessionsDir(),
    });
    servers.push(defaultServer);
    const info1 = await defaultServer.start();
    const expectedDefault = path.join(os.homedir(), ".oasis-studio", "workspace");
    expect(info1.workspaceDir).toBe(expectedDefault);
    expect(info1.envStorePath).toBe(envPath1);
    expect(fs.existsSync(expectedDefault)).toBe(true);

    const state1 = (await (
      await fetch(`http://127.0.0.1:${info1.port}/api/state`, {
        headers: { "X-Studio-Token": defaultServer.getAuthToken() },
      })
    ).json()) as any;
    expect(state1.workspaceDir).toBe(expectedDefault);

    const customBase = fs.mkdtempSync(path.join(os.tmpdir(), "studio-cwd-test-"));
    tempDirs.push(customBase);
    const customWs = path.join(customBase, "nested-workspace");
    const customServer = new StudioServer({
      host: "127.0.0.1",
      port: 0,
      idePort: 0,
      appPort: 0,
      workspaceDir: customWs,
      envStorePath: makeTempEnvPath(),
      sessionsDir: makeTempSessionsDir(),
    });
    servers.push(customServer);
    const info2 = await customServer.start();
    expect(info2.workspaceDir).toBe(customWs);
    expect(fs.existsSync(customWs)).toBe(true);
  });
});
