import { describe, it, expect, afterEach } from "vitest";
import { WebSocket } from "ws";
import { StudioApprovalGate } from "../src/studio/approval-gate.js";
import { StudioServer, isLoopbackHost } from "../src/studio/server.js";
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
    ];
    expect(parseFlagValue(argv, "--port")).toBe("3810");
    expect(parseFlagValue(argv, "--host")).toBe("0.0.0.0");
    expect(parseFlagValue(argv, "--ide-url")).toBe("http://127.0.0.1:5173");
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("0.0.0.0")).toBe(false);
  });
});

describe("StudioServer integration", () => {
  const servers: StudioServer[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.stop();
    }
  });

  it("starts on 127.0.0.1, enforces /mcp Bearer auth, lists all 26 MCP tools, and handles WS bridge RPC", async () => {
    const server = new StudioServer({
      host: "127.0.0.1",
      port: 0,
      idePort: 0,
      appPort: 0,
      ideUrl: "http://127.0.0.1:5173",
    });
    servers.push(server);
    const info = await server.start();

    // 1. /api/state
    const stateResp = await fetch(`http://127.0.0.1:${info.port}/api/state`);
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
    expect(jsonPayload.result.tools.length).toBe(26);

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
    });
    servers.push(server);
    const info = await server.start();
    expect(info.host).toBe("0.0.0.0");

    const resp = await fetch(`http://127.0.0.1:${info.port}/api/state`);
    expect(resp.status).toBe(200);
    const body = (await resp.json()) as any;
    expect(body.host).toBe("0.0.0.0");
  });
});
