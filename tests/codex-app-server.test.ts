import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildCodexAppServerApprovalResponse,
  buildCodexAppServerArgs,
  buildCodexAppServerThreadRequest,
  buildCodexAppServerTurnInput,
  createCodexAppServerParseState,
  parseCodexAppServerNotification,
} from "../src/studio/runners/codex-app-server.js";
import { CodexRunner } from "../src/studio/runners/codex-runner.js";
import type { AgentRunRequest, StudioAgentEvent } from "../src/studio/types.js";

function makeReq(overrides: Partial<AgentRunRequest> = {}): AgentRunRequest {
  return {
    sessionId: "sess-app-1",
    prompt: "检查当前页面组件",
    cwd: "/tmp/workspace",
    mcpEndpoint: { url: "http://127.0.0.1:3800/mcp", token: "tok-app-secret" },
    permissionProfile: "workspace-write",
    signal: new AbortController().signal,
    ...overrides,
  };
}

describe("codex app-server protocol builders & notification parser", () => {
  it("builds app-server stdio args with dynamic MCP URL and OASIS_STUDIO_MCP_TOKEN env var", () => {
    const args = buildCodexAppServerArgs(makeReq());
    expect(args).toEqual([
      "app-server",
      "--stdio",
      "-c",
      'mcp_servers.oasis-studio.url="http://127.0.0.1:3800/mcp"',
      "-c",
      'mcp_servers.oasis-studio.bearer_token_env_var="OASIS_STUDIO_MCP_TOKEN"',
    ]);
  });

  it("builds thread/start and thread/resume requests with permission profiles and model", () => {
    const startReq = buildCodexAppServerThreadRequest(
      makeReq({ model: "gpt-5.3-codex", permissionProfile: "workspace-write" })
    );
    expect(startReq).toEqual({
      method: "thread/start",
      params: {
        cwd: "/tmp/workspace",
        approvalPolicy: "on-request",
        sandbox: "workspace-write",
        model: "gpt-5.3-codex",
      },
    });

    const safeStart = buildCodexAppServerThreadRequest(
      makeReq({ permissionProfile: "safe" })
    );
    expect(safeStart).toEqual({
      method: "thread/start",
      params: {
        cwd: "/tmp/workspace",
        approvalPolicy: "never",
        sandbox: "read-only",
      },
    });

    const resumeFullAuto = buildCodexAppServerThreadRequest(
      makeReq({
        engineSessionId: "thr-resume-1",
        permissionProfile: "full-auto",
        model: "gpt-6.2-sol",
      })
    );
    expect(resumeFullAuto).toEqual({
      method: "thread/resume",
      params: {
        threadId: "thr-resume-1",
        excludeTurns: true,
        cwd: "/tmp/workspace",
        approvalPolicy: "on-request",
        sandbox: "danger-full-access",
        model: "gpt-6.2-sol",
      },
    });
  });

  it("builds turn/start input with text and localImage attachments", () => {
    const input = buildCodexAppServerTurnInput(
      makeReq({
        prompt: "分析截图",
        attachments: [
          {
            id: "a1",
            name: "s1.png",
            path: "/tmp/s1.png",
            mimeType: "image/png",
            size: 120,
          },
          {
            id: "a2",
            name: "empty.png",
            path: "   ",
            mimeType: "image/png",
            size: 0,
          },
          {
            id: "a3",
            name: "s2.png",
            path: "/tmp/s2.png",
            mimeType: "image/png",
            size: 240,
          },
        ],
      })
    );
    expect(input).toEqual([
      { type: "text", text: "分析截图", text_elements: [] },
      { type: "localImage", path: "/tmp/s1.png" },
      { type: "localImage", path: "/tmp/s2.png" },
    ]);
  });

  it("maps server approval requests according to permissionProfile", () => {
    expect(
      buildCodexAppServerApprovalResponse(
        "item/commandExecution/requestApproval",
        {},
        "workspace-write"
      )
    ).toEqual({ result: { decision: "accept" } });

    expect(
      buildCodexAppServerApprovalResponse(
        "item/commandExecution/requestApproval",
        {},
        "safe"
      )
    ).toEqual({ result: { decision: "decline" } });

    expect(
      buildCodexAppServerApprovalResponse(
        "item/fileChange/requestApproval",
        {},
        "full-auto"
      )
    ).toEqual({ result: { decision: "accept" } });

    expect(
      buildCodexAppServerApprovalResponse(
        "mcpServer/elicitation/request",
        {},
        "workspace-write"
      )
    ).toEqual({ result: { action: "accept", content: null, _meta: null } });

    expect(
      buildCodexAppServerApprovalResponse(
        "mcpServer/elicitation/request",
        {},
        "safe"
      )
    ).toEqual({ result: { action: "decline", content: null, _meta: null } });

    expect(
      buildCodexAppServerApprovalResponse(
        "item/permissions/requestApproval",
        { permissions: { network: true } },
        "workspace-write"
      )
    ).toEqual({ result: { permissions: { network: true }, scope: "turn" } });

    expect(
      buildCodexAppServerApprovalResponse("unknown/method", {}, "workspace-write")
    ).toMatchObject({ error: { code: -32601 } });
  });

  it("parses token-level text_delta, thinking_delta, tools, usage, and deduplicates completed items", () => {
    const state = createCodexAppServerParseState("sess-app-1", "gpt-6.2-sol");

    const initEv = parseCodexAppServerNotification(
      "thread/started",
      { thread: { id: "thr-100" } },
      state
    );
    expect(initEv).toEqual([
      {
        type: "session_init",
        sessionId: "sess-app-1",
        engineSessionId: "thr-100",
        engine: "codex",
        model: "gpt-6.2-sol",
      },
    ]);

    // Streaming thinking deltas + completed reasoning dedup
    const r1 = parseCodexAppServerNotification(
      "item/reasoning/summaryTextDelta",
      { itemId: "r-1", delta: "先查看", summaryIndex: 0 },
      state
    );
    const r2 = parseCodexAppServerNotification(
      "item/reasoning/summaryTextDelta",
      { itemId: "r-1", delta: "组件树", summaryIndex: 0 },
      state
    );
    const rDone = parseCodexAppServerNotification(
      "item/completed",
      { item: { id: "r-1", type: "reasoning", summary: ["先查看组件树"], content: [] } },
      state
    );
    expect(r1).toEqual([{ type: "thinking_delta", sessionId: "sess-app-1", text: "先查看" }]);
    expect(r2).toEqual([{ type: "thinking_delta", sessionId: "sess-app-1", text: "组件树" }]);
    expect(rDone).toEqual([]);

    // MCP tool start & completion
    const mStart = parseCodexAppServerNotification(
      "item/started",
      {
        startedAtMs: 1000,
        item: {
          id: "mcp-1",
          type: "mcpToolCall",
          server: "oasis-studio",
          tool: "inspect_ui_tree",
          arguments: { depth: 2 },
          status: "inProgress",
        },
      },
      state
    );
    expect(mStart[0]).toMatchObject({
      type: "tool_start",
      callId: "mcp-1",
      toolName: "inspect_ui_tree",
      args: { depth: 2 },
      startedAt: 1000,
    });

    const mEnd = parseCodexAppServerNotification(
      "item/completed",
      {
        item: {
          id: "mcp-1",
          type: "mcpToolCall",
          server: "oasis-studio",
          tool: "inspect_ui_tree",
          status: "completed",
          result: { count: 4 },
          error: null,
          durationMs: 85,
        },
      },
      state
    );
    expect(mEnd[0]).toMatchObject({
      type: "tool_result",
      callId: "mcp-1",
      toolName: "inspect_ui_tree",
      ok: true,
      durationMs: 85,
    });

    // Shell command execution
    const cStart = parseCodexAppServerNotification(
      "item/started",
      {
        item: { id: "cmd-1", type: "commandExecution", command: "ls -la" },
      },
      state
    );
    expect(cStart[0]).toMatchObject({
      type: "tool_start",
      callId: "cmd-1",
      toolName: "shell",
      args: { command: "ls -la" },
    });

    const cEnd = parseCodexAppServerNotification(
      "item/completed",
      {
        item: {
          id: "cmd-1",
          type: "commandExecution",
          command: "ls -la",
          status: "completed",
          exitCode: 0,
          aggregatedOutput: "ok\n",
          durationMs: 20,
        },
      },
      state
    );
    expect(cEnd[0]).toMatchObject({
      type: "tool_result",
      callId: "cmd-1",
      toolName: "shell",
      ok: true,
      durationMs: 20,
    });

    // Token-by-token agentMessage deltas + completed item dedup
    const d1 = parseCodexAppServerNotification(
      "item/agentMessage/delta",
      { itemId: "m-1", delta: "你" },
      state
    );
    const d2 = parseCodexAppServerNotification(
      "item/agentMessage/delta",
      { itemId: "m-1", delta: "好" },
      state
    );
    const d3 = parseCodexAppServerNotification(
      "item/agentMessage/delta",
      { itemId: "m-1", delta: "世界" },
      state
    );
    const mCompletedExact = parseCodexAppServerNotification(
      "item/completed",
      { item: { id: "m-1", type: "agentMessage", text: "你好世界" } },
      state
    );
    expect(d1).toEqual([{ type: "text_delta", sessionId: "sess-app-1", text: "你" }]);
    expect(d2).toEqual([{ type: "text_delta", sessionId: "sess-app-1", text: "好" }]);
    expect(d3).toEqual([{ type: "text_delta", sessionId: "sess-app-1", text: "世界" }]);
    expect(mCompletedExact).toEqual([]);

    // Usage + turn/completed
    parseCodexAppServerNotification(
      "thread/tokenUsage/updated",
      { tokenUsage: { total: { inputTokens: 12, outputTokens: 4 } } },
      state
    );
    const done = parseCodexAppServerNotification(
      "turn/completed",
      { turn: { id: "turn-1", status: "completed", durationMs: 320, error: null } },
      state
    );
    expect(done).toEqual([
      {
        type: "turn_complete",
        sessionId: "sess-app-1",
        status: "ok",
        durationMs: 320,
        usage: { total: { inputTokens: 12, outputTokens: 4 } },
        engineSessionId: "thr-100",
      },
    ]);
  });
});

describe("CodexRunner end-to-end with mock codex app-server & exec fallback", () => {
  const tempDirs: string[] = [];

  function writeMockCodexBinary(scriptBody: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mock-codex-"));
    tempDirs.push(dir);
    const binPath = path.join(dir, "mock-codex");
    fs.writeFileSync(binPath, `#!/usr/bin/env node\n${scriptBody}\n`, { mode: 0o755 });
    return binPath;
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  // Spawns a lightweight Node mock CLI subprocess; may exceed 100ms under CI load.
  it("streams token-level deltas, handles approval requests, and supports thread/resume + images", async () => {
    const captureFile = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "mock-codex-cap-")),
      "captured.json"
    );
    tempDirs.push(path.dirname(captureFile));

    const binPath = writeMockCodexBinary(`
const fs = require("node:fs");
const readline = require("node:readline");
const captured = { argv: process.argv.slice(2), token: process.env.OASIS_STUDIO_MCP_TOKEN, requests: [], responses: [] };
function send(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method) captured.requests.push(msg);
  else captured.responses.push(msg);

  if (msg.method === "initialize") {
    send({ id: msg.id, result: { userAgent: "mock/1.0", platformOs: "macos" } });
  } else if (msg.method === "thread/resume" || msg.method === "thread/start") {
    const tid = msg.params.threadId || "thr-new-1";
    send({ method: "thread/started", params: { thread: { id: tid } } });
    send({ id: msg.id, result: { thread: { id: tid }, model: msg.params.model || "gpt-6.2-sol" } });
  } else if (msg.method === "turn/start") {
    send({ id: msg.id, result: { turn: { id: "turn-99", status: "inProgress" } } });
    // Ask client for command execution approval
    send({ id: 900, method: "item/commandExecution/requestApproval", params: { threadId: msg.params.threadId, turnId: "turn-99", itemId: "cmd-1" } });
  } else if (msg.id === 900) {
    // Emit streaming reasoning, tool, and 4 token-level text deltas
    send({ method: "item/reasoning/summaryTextDelta", params: { itemId: "r1", delta: "思", summaryIndex: 0 } });
    send({ method: "item/reasoning/summaryTextDelta", params: { itemId: "r1", delta: "考", summaryIndex: 0 } });
    send({ method: "item/started", params: { item: { id: "t1", type: "mcpToolCall", tool: "inspect_page", arguments: {} } } });
    send({ method: "item/completed", params: { item: { id: "t1", type: "mcpToolCall", tool: "inspect_page", status: "completed", result: { ok: true }, durationMs: 12 } } });
    for (const ch of ["逐", "字", "流", "式"]) {
      send({ method: "item/agentMessage/delta", params: { itemId: "m1", delta: ch } });
    }
    send({ method: "item/completed", params: { item: { id: "m1", type: "agentMessage", text: "逐字流式" } } });
    send({ method: "turn/completed", params: { threadId: "thr-prev-7", turn: { id: "turn-99", status: "completed", durationMs: 42 } } });
    fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify(captured));
  }
});
rl.on("close", () => process.exit(0));
`);

    const runner = new CodexRunner(binPath);
    const events: StudioAgentEvent[] = [];
    const res = await runner.runTurn(
      makeReq({
        cwd: process.cwd(),
        engineSessionId: "thr-prev-7",
        model: "gpt-6.2-sol",
        attachments: [
          {
            id: "img1",
            name: "shot.png",
            path: "/tmp/shot.png",
            mimeType: "image/png",
            size: 10,
          },
        ],
      }),
      (ev) => events.push(ev)
    );

    expect(res.engineSessionId).toBe("thr-prev-7");
    const textDeltas = events.filter((e) => e.type === "text_delta").map((e: any) => e.text);
    expect(textDeltas).toEqual(["逐", "字", "流", "式"]);
    const thinkingDeltas = events.filter((e) => e.type === "thinking_delta").map((e: any) => e.text);
    expect(thinkingDeltas).toEqual(["思", "考"]);
    expect(events.some((e) => e.type === "tool_start" && e.toolName === "inspect_page")).toBe(true);
    expect(events.some((e) => e.type === "tool_result" && e.ok === true)).toBe(true);
    expect(events[events.length - 1]).toMatchObject({
      type: "turn_complete",
      status: "ok",
      engineSessionId: "thr-prev-7",
    });

    const captured = JSON.parse(fs.readFileSync(captureFile, "utf-8"));
    expect(captured.token).toBe("tok-app-secret");
    expect(captured.argv[0]).toBe("app-server");
    const resumeReq = captured.requests.find((r: any) => r.method === "thread/resume");
    expect(resumeReq.params.threadId).toBe("thr-prev-7");
    const turnReq = captured.requests.find((r: any) => r.method === "turn/start");
    expect(turnReq.params.input).toContainEqual({ type: "localImage", path: "/tmp/shot.png" });
    expect(captured.responses).toContainEqual({
      jsonrpc: "2.0",
      id: 900,
      result: { decision: "accept" },
    });
  });

  // Spawns a lightweight Node mock CLI subprocess; may exceed 100ms under CI load.
  it("sends turn/interrupt and emits aborted turn_complete when AbortSignal fires", async () => {
    const captureFile = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "mock-codex-abort-")),
      "abort.json"
    );
    tempDirs.push(path.dirname(captureFile));

    const binPath = writeMockCodexBinary(`
const fs = require("node:fs");
const readline = require("node:readline");
function send(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ id: msg.id, result: { userAgent: "mock/1.0", platformOs: "macos" } });
  } else if (msg.method === "thread/start") {
    send({ id: msg.id, result: { thread: { id: "thr-abort-1" }, model: "gpt-6.2-sol" } });
  } else if (msg.method === "turn/start") {
    send({ id: msg.id, result: { turn: { id: "turn-abort-1", status: "inProgress" } } });
    send({ method: "item/agentMessage/delta", params: { itemId: "m1", delta: "前半" } });
  } else if (msg.method === "turn/interrupt") {
    fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify(msg.params));
    send({ id: msg.id, result: {} });
    send({ method: "turn/completed", params: { threadId: "thr-abort-1", turn: { id: "turn-abort-1", status: "interrupted", durationMs: 15 } } });
  }
});
rl.on("close", () => process.exit(0));
`);

    const ac = new AbortController();
    const runner = new CodexRunner(binPath);
    const events: StudioAgentEvent[] = [];

    await runner.runTurn(makeReq({ cwd: process.cwd(), signal: ac.signal }), (ev) => {
      events.push(ev);
      if (ev.type === "text_delta") {
        ac.abort();
      }
    });

    const interruptParams = JSON.parse(fs.readFileSync(captureFile, "utf-8"));
    expect(interruptParams).toEqual({ threadId: "thr-abort-1", turnId: "turn-abort-1" });
    expect(events[events.length - 1]).toMatchObject({
      type: "turn_complete",
      status: "aborted",
      engineSessionId: "thr-abort-1",
    });
  });

  // Spawns two lightweight Node mock CLI subprocesses (app-server fail -> exec fallback); may exceed 100ms.
  it("automatically falls back to codex exec --json when app-server is unsupported or handshake fails", async () => {
    const binPath = writeMockCodexBinary(`
const sub = process.argv[2];
if (sub === "app-server") {
  process.stderr.write("error: unrecognized subcommand 'app-server'\\n");
  process.exit(2);
}
if (sub === "exec") {
  process.stdout.write(JSON.stringify({ type: "thread.started", thread_id: "thr-exec-fallback" }) + "\\n");
  process.stdout.write(JSON.stringify({ type: "item.completed", item: { id: "m1", type: "agent_message", text: "降级成功" } }) + "\\n");
  process.stdout.write(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 5 } }) + "\\n");
  process.exit(0);
}
process.exit(1);
`);

    const runner = new CodexRunner(binPath);
    const events: StudioAgentEvent[] = [];
    const res = await runner.runTurn(makeReq({ cwd: process.cwd() }), (ev) => events.push(ev));

    expect(res.engineSessionId).toBe("thr-exec-fallback");
    expect(events.some((e) => e.type === "error")).toBe(false);
    expect(events.filter((e) => e.type === "text_delta").map((e: any) => e.text)).toEqual([
      "降级成功",
    ]);
    expect(events[events.length - 1]).toMatchObject({
      type: "turn_complete",
      status: "ok",
      engineSessionId: "thr-exec-fallback",
    });
  });

  // Spawns two lightweight Node mock CLI subprocesses (JSON-RPC initialize error -> exec fallback); may exceed 100ms.
  it("falls back to codex exec --json when app-server returns a JSON-RPC handshake error", async () => {
    const binPath = writeMockCodexBinary(`
const readline = require("node:readline");
const sub = process.argv[2];
if (sub === "app-server") {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.method === "initialize") {
      process.stdout.write(JSON.stringify({ id: msg.id, error: { code: -32601, message: "initialize failed" } }) + "\\n");
    }
  });
  rl.on("close", () => process.exit(0));
  return;
}
if (sub === "exec") {
  process.stdout.write(JSON.stringify({ type: "thread.started", thread_id: "thr-rpc-fallback" }) + "\\n");
  process.stdout.write(JSON.stringify({ type: "item.completed", item: { id: "m1", type: "agent_message", text: "握手降级成功" } }) + "\\n");
  process.stdout.write(JSON.stringify({ type: "turn.completed" }) + "\\n");
  process.exit(0);
}
process.exit(1);
`);

    const runner = new CodexRunner(binPath);
    const events: StudioAgentEvent[] = [];
    const res = await runner.runTurn(makeReq({ cwd: process.cwd() }), (ev) => events.push(ev));

    expect(res.engineSessionId).toBe("thr-rpc-fallback");
    expect(events.some((e) => e.type === "error")).toBe(false);
    expect(events.filter((e) => e.type === "text_delta").map((e: any) => e.text)).toEqual([
      "握手降级成功",
    ]);
    expect(events[events.length - 1]).toMatchObject({
      type: "turn_complete",
      status: "ok",
      engineSessionId: "thr-rpc-fallback",
    });
  });
});
