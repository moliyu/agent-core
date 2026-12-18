import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { buildCodexArgs } from "../src/studio/runners/codex-runner.js";
import { createClaudeMcpConfigContent } from "../src/studio/runners/claude-code-runner.js";
import { createPiMcpExtensionSource } from "../src/studio/runners/pi-runner.js";
import { createAgySessionSettings } from "../src/studio/runners/agy-runner.js";
import { EngineRegistry } from "../src/studio/runners/engine-registry.js";
import {
  StudioServer,
  injectStudioTokenMeta,
  isJsonContentType,
  timingSafeTokenEqual,
} from "../src/studio/server.js";
import type { AgentRunRequest, AgentRunner, StudioAgentEvent } from "../src/studio/types.js";

const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=";

describe("Studio security (CSRF / unauthenticated RCE protection)", () => {
  const servers: StudioServer[] = [];
  const tempDirs: string[] = [];

  function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  function createMockRegistry(captured: AgentRunRequest[]): EngineRegistry {
    const runner: AgentRunner = {
      id: "codex",
      displayName: "Mock Codex",
      probe: async () => ({ id: "codex", name: "Mock Codex", installed: true, version: "1.0.0" }),
      runTurn: async (req: AgentRunRequest, onEvent: (ev: StudioAgentEvent) => void) => {
        captured.push(req);
        onEvent({ type: "text_delta", sessionId: req.sessionId, text: "ok" });
        onEvent({
          type: "turn_complete",
          sessionId: req.sessionId,
          status: "ok",
          durationMs: 5,
        });
        return {};
      },
    };
    const registry = new EngineRegistry();
    registry.register({
      id: "codex",
      label: "Mock Codex",
      description: "Mock",
      models: [{ id: "gpt-5", label: "GPT-5", default: true }],
      defaultModel: "gpt-5",
      supportsMcp: true,
      detect: async () => ({ installed: true, version: "1.0.0" }),
      createRunner: () => runner,
    });
    return registry;
  }

  async function startTestServer(opts?: {
    host?: string;
    staticUiDir?: string;
    captured?: AgentRunRequest[];
  }) {
    const tmp = makeTempDir("studio-sec-");
    const captured = opts?.captured ?? [];
    const server = new StudioServer({
      host: opts?.host ?? "127.0.0.1",
      port: 0,
      idePort: 0,
      appPort: 0,
      workspaceDir: path.join(tmp, "ws"),
      envStorePath: path.join(tmp, "environments.json"),
      sessionsDir: path.join(tmp, "sessions"),
      attachmentsDir: path.join(tmp, "attachments"),
      cookiesDir: path.join(tmp, "cookies"),
      staticUiDir: opts?.staticUiDir,
      engineRegistry: createMockRegistry(captured),
    });
    servers.push(server);
    const info = await server.start();
    return { server, info, captured, base: `http://127.0.0.1:${info.port}` };
  }

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.stop();
    }
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it("blocks the reported cross-site text/plain no-cors PoC on /api/chat/send without starting any runner", async () => {
    const captured: AgentRunRequest[] = [];
    const { base } = await startTestServer({ captured });

    const pocResp = await fetch(`${base}/api/chat/send`, {
      method: "POST",
      headers: {
        Origin: "https://evil.example",
        "Sec-Fetch-Site": "cross-site",
        "Content-Type": "text/plain",
      },
      body: JSON.stringify({
        engine: "codex",
        permissionProfile: "full-auto",
        prompt: "run arbitrary command",
      }),
    });
    expect(pocResp.status).toBe(403);
    await new Promise((r) => setTimeout(r, 40));
    expect(captured).toHaveLength(0);
  });

  it("returns 401 when X-Studio-Token is missing or invalid on /api/* and /mcp", async () => {
    const { server, info, base } = await startTestServer();
    const token = server.getAuthToken();
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(info.authToken).toBe(token);

    const chatResp = await fetch(`${base}/api/chat/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "hi", engine: "codex" }),
    });
    expect(chatResp.status).toBe(401);

    // Query token must NOT bypass header requirement on regular /api/* endpoints
    const chatQueryResp = await fetch(`${base}/api/chat/send?token=${token}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "hi", engine: "codex" }),
    });
    expect(chatQueryResp.status).toBe(401);

    const envResp = await fetch(`${base}/api/environments`);
    expect(envResp.status).toBe(401);

    const skillsResp = await fetch(`${base}/api/skills`);
    expect(skillsResp.status).toBe(401);

    const wrongTokenResp = await fetch(`${base}/api/state`, {
      headers: { "X-Studio-Token": "0".repeat(64) },
    });
    expect(wrongTokenResp.status).toBe(401);

    const mcpResp = await fetch(info.mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    expect(mcpResp.status).toBe(401);
  });

  it("returns 403 for cross-site Origin, Origin: null, or Sec-Fetch-Site: cross-site even with a valid token", async () => {
    const { server, info, base } = await startTestServer();
    const token = server.getAuthToken();

    for (const badHeaders of [
      { Origin: "https://evil.example" },
      { Origin: "null" },
      { Origin: `http://127.0.0.1:${info.port + 999}` },
      { "Sec-Fetch-Site": "cross-site" },
    ]) {
      const apiResp = await fetch(`${base}/api/state`, {
        headers: { "X-Studio-Token": token, ...badHeaders },
      });
      expect(apiResp.status).toBe(403);

      const mcpResp = await fetch(info.mcpUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${info.mcpToken}`,
          ...badHeaders,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
      });
      expect(mcpResp.status).toBe(403);
    }
  });

  it("returns 415 for non-JSON Content-Type on JSON routes even with valid token and same-origin Origin", async () => {
    const captured: AgentRunRequest[] = [];
    const { server, info, base } = await startTestServer({ captured });
    const token = server.getAuthToken();
    const sameOrigin = `http://127.0.0.1:${info.port}`;

    for (const badCt of ["text/plain", "text/plain; charset=utf-8", "application/x-www-form-urlencoded"]) {
      const resp = await fetch(`${base}/api/chat/send`, {
        method: "POST",
        headers: {
          Origin: sameOrigin,
          "X-Studio-Token": token,
          "Content-Type": badCt,
        },
        body: JSON.stringify({ prompt: "hi", engine: "codex" }),
      });
      expect(resp.status).toBe(415);

      const mcpResp = await fetch(info.mcpUrl, {
        method: "POST",
        headers: {
          Origin: sameOrigin,
          Authorization: `Bearer ${info.mcpToken}`,
          "Content-Type": badCt,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
      });
      expect(mcpResp.status).toBe(415);
    }

    // Missing Content-Type on JSON body route -> 415
    const noCtResp = await fetch(`${base}/api/skills`, {
      method: "POST",
      headers: { Origin: sameOrigin, "X-Studio-Token": token },
    });
    expect(noCtResp.status).toBe(415);
    expect(captured).toHaveLength(0);
  });

  it("allows valid token + same-origin Origin + application/json (including charset)", async () => {
    const captured: AgentRunRequest[] = [];
    const { server, info, base } = await startTestServer({ captured });
    const token = server.getAuthToken();

    for (const allowedOrigin of [
      `http://127.0.0.1:${info.port}`,
      `http://localhost:${info.port}`,
      `http://[::1]:${info.port}`,
    ]) {
      const stateResp = await fetch(`${base}/api/state`, {
        headers: { Origin: allowedOrigin, "X-Studio-Token": token },
      });
      expect(stateResp.status).toBe(200);
    }

    const sendResp = await fetch(`${base}/api/chat/send`, {
      method: "POST",
      headers: {
        Origin: `http://localhost:${info.port}`,
        "Sec-Fetch-Site": "same-origin",
        "X-Studio-Token": token,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify({ prompt: "hello studio", engine: "codex" }),
    });
    expect(sendResp.status).toBe(202);
    await new Promise((r) => setTimeout(r, 60));
    expect(captured).toHaveLength(1);
  });

  it("enforces Origin matching Host when listening on non-loopback 0.0.0.0", async () => {
    const { server, info, base } = await startTestServer({ host: "0.0.0.0" });
    const token = server.getAuthToken();

    const okResp = await fetch(`${base}/api/state`, {
      headers: {
        "X-Studio-Token": token,
        Origin: `http://127.0.0.1:${info.port}`,
      },
    });
    expect(okResp.status).toBe(200);

    const badResp = await fetch(`${base}/api/state`, {
      headers: {
        "X-Studio-Token": token,
        Origin: "https://evil.example",
      },
    });
    expect(badResp.status).toBe(403);
  });

  it("injects <meta name=\"oasis-studio-token\"> with Cache-Control: no-store on index HTML", async () => {
    const uiDir = makeTempDir("studio-ui-");
    fs.writeFileSync(
      path.join(uiDir, "index.html"),
      "<!doctype html><html><head><title>Test</title></head><body><div id='root'></div></body></html>",
      "utf-8"
    );
    const { server, base } = await startTestServer({ staticUiDir: uiDir });
    const token = server.getAuthToken();

    const resp = await fetch(`${base}/`);
    expect(resp.status).toBe(200);
    expect(resp.headers.get("cache-control")).toBe("no-store");
    const html = await resp.text();
    expect(html).toContain(`<meta name="oasis-studio-token" content="${token}" />`);

    expect(injectStudioTokenMeta("<html><body>hi</body></html>", "abc")).toContain(
      '<meta name="oasis-studio-token" content="abc" />'
    );
  });

  it("supports query ?token= on SSE (/api/events), attachments (/api/attachments/:id), and /ws/ui while blocking cross-site Origin", async () => {
    const { server, info, base } = await startTestServer();
    const token = server.getAuthToken();

    // 1. Upload attachment with X-Studio-Token
    const uploadResp = await fetch(`${base}/api/attachments`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Studio-Token": token },
      body: JSON.stringify({
        name: "pic.png",
        mimeType: "image/png",
        dataBase64: TINY_PNG_BASE64,
      }),
    });
    expect(uploadResp.status).toBe(201);
    const att = (await uploadResp.json()) as { id: string; url: string };

    // Attachment without token -> 401
    expect((await fetch(`${base}${att.url}`)).status).toBe(401);
    // Attachment with ?token= -> 200
    expect((await fetch(`${base}${att.url}?token=${token}`)).status).toBe(200);
    // Attachment with ?token= but cross-site Origin -> 403
    expect(
      (
        await fetch(`${base}${att.url}?token=${token}`, {
          headers: { Origin: "https://evil.example" },
        })
      ).status
    ).toBe(403);

    // 2. SSE /api/events: without token -> 401, with ?token= -> 200
    expect((await fetch(`${base}/api/events`)).status).toBe(401);
    const sseAbort = new AbortController();
    const sseResp = await fetch(`${base}/api/events?token=${token}`, {
      signal: sseAbort.signal,
    });
    expect(sseResp.status).toBe(200);
    sseAbort.abort();

    // 3. WebSocket /ws/ui: without token -> rejected (401), cross-site Origin -> rejected (403), valid ?token= -> connects
    const wsNoToken = new WebSocket(`ws://127.0.0.1:${info.port}/ws/ui`);
    const noTokenStatus = await new Promise<number>((resolve) => {
      wsNoToken.once("unexpected-response", (_req, res) => resolve(res.statusCode || 0));
      wsNoToken.once("error", () => {});
    });
    expect(noTokenStatus).toBe(401);

    const wsCrossSite = new WebSocket(`ws://127.0.0.1:${info.port}/ws/ui?token=${token}`, {
      headers: { Origin: "https://evil.example" },
    });
    const crossSiteStatus = await new Promise<number>((resolve) => {
      wsCrossSite.once("unexpected-response", (_req, res) => resolve(res.statusCode || 0));
      wsCrossSite.once("error", () => {});
    });
    expect(crossSiteStatus).toBe(403);

    const wsOk = new WebSocket(`ws://127.0.0.1:${info.port}/ws/ui?token=${token}`, {
      headers: { Origin: `http://127.0.0.1:${info.port}` },
    });
    await new Promise<void>((resolve, reject) => {
      wsOk.once("open", () => resolve());
      wsOk.once("error", reject);
    });
    wsOk.close();
  });

  it("authenticates /mcp via both Bearer mcpToken and X-Studio-Token and injects MCP credentials across runners", async () => {
    const { server, info } = await startTestServer();
    const authToken = server.getAuthToken();

    // /mcp accepts X-Studio-Token
    const initWithStudioToken = await fetch(info.mcpUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "X-Studio-Token": authToken,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "sec-test", version: "1.0.0" },
        },
      }),
    });
    expect(initWithStudioToken.status).toBe(200);

    // Runner MCP credential injection checks
    const sampleReq: AgentRunRequest = {
      sessionId: "s1",
      prompt: "test",
      cwd: "/tmp",
      mcpEndpoint: { url: info.mcpUrl, token: info.mcpToken },
      permissionProfile: "workspace-write",
      signal: new AbortController().signal,
    };

    const codexArgs = buildCodexArgs(sampleReq);
    expect(codexArgs).toContain(`mcp_servers.oasis-studio.url=${JSON.stringify(info.mcpUrl)}`);
    expect(codexArgs).toContain('mcp_servers.oasis-studio.bearer_token_env_var="OASIS_STUDIO_MCP_TOKEN"');

    const claudeCfg = createClaudeMcpConfigContent(sampleReq.mcpEndpoint) as any;
    expect(claudeCfg.mcpServers["oasis-editor"].headers.Authorization).toBe(`Bearer ${info.mcpToken}`);

    const piExt = createPiMcpExtensionSource();
    expect(piExt).toContain("OASIS_STUDIO_MCP_TOKEN");
    expect(piExt).toContain("Authorization: `Bearer ${token}`");

    const agySettings = createAgySessionSettings(sampleReq);
    expect(agySettings).toEqual({ agentMode: "accept-edits" });

    // Helper unit assertions
    expect(timingSafeTokenEqual(authToken, authToken)).toBe(true);
    expect(timingSafeTokenEqual(authToken, authToken.slice(0, -1) + "z")).toBe(false);
    expect(timingSafeTokenEqual("short", authToken)).toBe(false);
    expect(isJsonContentType("application/json; charset=UTF-8")).toBe(true);
    expect(isJsonContentType("text/plain")).toBe(false);
  });
});
