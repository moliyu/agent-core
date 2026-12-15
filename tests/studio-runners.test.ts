import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect } from "vitest";
import {
  buildCodexArgs,
  createCodexParseState,
  parseCodexJsonLine,
} from "../src/studio/runners/codex-runner.js";
import {
  buildClaudeCodeArgs,
  createClaudeMcpConfigContent,
  createClaudeParseState,
  parseClaudeStreamJsonLine,
} from "../src/studio/runners/claude-code-runner.js";
import {
  buildAgyArgs,
  createAgyParseState,
  createAgySessionSettings,
  parseAgyStreamJsonLine,
} from "../src/studio/runners/agy-runner.js";
import {
  buildPiArgs,
  createPiMcpExtensionSource,
  createPiParseState,
  parsePiJsonLine,
} from "../src/studio/runners/pi-runner.js";
import {
  createCachedModelLister,
  createDefaultEngineRegistry,
  EngineRegistry,
  loadClaudeModelsFromConfig,
  loadCodexModelsFromConfig,
  parseAgyModelsOutput,
  parsePiModelsOutput,
} from "../src/studio/runners/engine-registry.js";
import type { AgentRunRequest, AgentRunner } from "../src/studio/types.js";

function makeReq(overrides: Partial<AgentRunRequest> = {}): AgentRunRequest {
  return {
    sessionId: "sess-1",
    prompt: "检查当前画布组件",
    cwd: "/tmp/workspace",
    mcpEndpoint: { url: "http://127.0.0.1:3800/mcp", token: "secret-tok" },
    permissionProfile: "workspace-write",
    signal: new AbortController().signal,
    ...overrides,
  };
}

describe("CodexRunner args & NDJSON parser", () => {
  it("builds initial codex exec args with dynamic MCP config and non-interactive approval policy", () => {
    const args = buildCodexArgs(makeReq({ model: "gpt-5.3-codex" }));
    expect(args[0]).toBe("exec");
    expect(args).toContain("--json");
    expect(args).toContain("--approve-for-me");
    expect(args).not.toContain('approval_policy="never"');
    expect(args).not.toContain("-s");
    expect(args).toContain("-m");
    expect(args).toContain("gpt-5.3-codex");
    expect(args).toContain('mcp_servers.oasis-studio.url="http://127.0.0.1:3800/mcp"');
    expect(args).toContain('mcp_servers.oasis-studio.bearer_token_env_var="OASIS_STUDIO_MCP_TOKEN"');
    expect(args[args.length - 1]).toBe("检查当前画布组件");

    const safeInitial = buildCodexArgs(makeReq({ permissionProfile: "safe" }));
    expect(safeInitial).toContain("-s");
    expect(safeInitial).toContain("read-only");
    expect(safeInitial).not.toContain("--approve-for-me");

    const fullAutoInitial = buildCodexArgs(makeReq({ permissionProfile: "full-auto" }));
    expect(fullAutoInitial).toContain("--dangerously-bypass-approvals-and-sandbox");
  });

  it("builds resume args with bypass approval flag, MCP config, and model passthrough", () => {
    const resumeDefault = buildCodexArgs(
      makeReq({ engineSessionId: "thread-abc", model: "gpt-5.3-codex" })
    );
    expect(resumeDefault.slice(0, 4)).toEqual(["exec", "resume", "thread-abc", "检查当前画布组件"]);
    expect(resumeDefault).toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(resumeDefault).not.toContain('approval_policy="never"');
    expect(resumeDefault).toContain('mcp_servers.oasis-studio.url="http://127.0.0.1:3800/mcp"');
    expect(resumeDefault).toContain('mcp_servers.oasis-studio.bearer_token_env_var="OASIS_STUDIO_MCP_TOKEN"');
    expect(resumeDefault).toContain("-m");
    expect(resumeDefault).toContain("gpt-5.3-codex");
    expect(resumeDefault).not.toContain("--approve-for-me");

    const resumeSafe = buildCodexArgs(
      makeReq({ engineSessionId: "thread-abc", permissionProfile: "safe" })
    );
    expect(resumeSafe).toContain('sandbox_mode="read-only"');

    const resumeFullAuto = buildCodexArgs(
      makeReq({ engineSessionId: "thread-abc", permissionProfile: "full-auto" })
    );
    expect(resumeFullAuto).toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(resumeFullAuto).toContain('mcp_servers.oasis-studio.url="http://127.0.0.1:3800/mcp"');
  });

  it("parses codex JSONL events into normalized StudioAgentEvent stream", () => {
    const state = createCodexParseState("sess-1");

    const e1 = parseCodexJsonLine(
      JSON.stringify({ type: "thread.started", thread_id: "thr-99" }),
      state
    );
    expect(e1).toEqual([
      {
        type: "session_init",
        sessionId: "sess-1",
        engineSessionId: "thr-99",
        engine: "codex",
        model: undefined,
      },
    ]);

    const e2 = parseCodexJsonLine(
      JSON.stringify({
        type: "item.started",
        item: { id: "c1", type: "mcp_tool_call", tool: "inspect_ui_tree", arguments: { depth: 2 } },
      }),
      state
    );
    expect(e2[0].type).toBe("tool_start");
    expect((e2[0] as any).toolName).toBe("inspect_ui_tree");

    const e3 = parseCodexJsonLine(
      JSON.stringify({
        type: "item.completed",
        item: { id: "c1", type: "mcp_tool_call", tool: "inspect_ui_tree", result: { count: 3 } },
      }),
      state
    );
    expect(e3[0].type).toBe("tool_result");
    expect((e3[0] as any).ok).toBe(true);

    // Incremental agent_message delta deduplication
    const e4 = parseCodexJsonLine(
      JSON.stringify({
        type: "item.updated",
        item: { id: "m1", type: "agent_message", text: "你好" },
      }),
      state
    );
    const e5 = parseCodexJsonLine(
      JSON.stringify({
        type: "item.completed",
        item: { id: "m1", type: "agent_message", text: "你好，世界" },
      }),
      state
    );
    expect((e4[0] as any).text).toBe("你好");
    expect((e5[0] as any).text).toBe("，世界");

    const e6 = parseCodexJsonLine(
      JSON.stringify({ type: "turn.completed", usage: { input_tokens: 10 } }),
      state
    );
    expect(e6[0].type).toBe("turn_complete");
    expect((e6[0] as any).engineSessionId).toBe("thr-99");
  });
});

describe("ClaudeCodeRunner args & stream-json parser", () => {
  it("builds strict MCP config and CLI args for workspace-write, safe, and resume", () => {
    const cfg = createClaudeMcpConfigContent({
      url: "http://127.0.0.1:3800/mcp",
      token: "tok-xyz",
    }) as any;
    expect(cfg.mcpServers["oasis-editor"].type).toBe("http");
    expect(cfg.mcpServers["oasis-editor"].headers.Authorization).toBe("Bearer tok-xyz");

    const defaultArgs = buildClaudeCodeArgs(makeReq(), "/tmp/mcp.json");
    expect(defaultArgs).toContain("--strict-mcp-config");
    expect(defaultArgs).toContain("--mcp-config");
    expect(defaultArgs).toContain("/tmp/mcp.json");
    expect(defaultArgs).toContain("acceptEdits");

    const safeArgs = buildClaudeCodeArgs(
      makeReq({ permissionProfile: "safe", engineSessionId: "cl-sess-1", model: "claude-sonnet-4-5" }),
      "/tmp/mcp.json"
    );
    expect(safeArgs).toContain("plan");
    expect(safeArgs).toContain("--disallowedTools");
    expect(safeArgs).toContain("Bash,Write,Edit");
    expect(safeArgs).toContain("--resume");
    expect(safeArgs).toContain("cl-sess-1");
    expect(safeArgs).toContain("--model");
    expect(safeArgs).toContain("claude-sonnet-4-5");
  });

  it("parses Claude Code stream-json NDJSON into normalized StudioAgentEvent stream", () => {
    const state = createClaudeParseState("sess-2");

    const initEv = parseClaudeStreamJsonLine(
      JSON.stringify({ type: "system", subtype: "init", session_id: "cl-42", model: "claude-sonnet" }),
      state
    );
    expect(initEv[0]).toMatchObject({
      type: "session_init",
      engine: "claude-code",
      engineSessionId: "cl-42",
      model: "claude-sonnet",
    });

    const thinkEv = parseClaudeStreamJsonLine(
      JSON.stringify({
        type: "stream_event",
        event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "分析中" } },
      }),
      state
    );
    expect(thinkEv[0]).toEqual({ type: "thinking_delta", sessionId: "sess-2", text: "分析中" });

    const textEv = parseClaudeStreamJsonLine(
      JSON.stringify({
        type: "stream_event",
        event: { type: "content_block_delta", delta: { type: "text_delta", text: "已完成" } },
      }),
      state
    );
    expect(textEv[0]).toEqual({ type: "text_delta", sessionId: "sess-2", text: "已完成" });

    const toolStartEv = parseClaudeStreamJsonLine(
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            { type: "tool_use", id: "tu-1", name: "mcp__oasis-editor__get_component_def", input: { componentTypes: ["Button"] } },
          ],
        },
      }),
      state
    );
    expect(toolStartEv[0]).toMatchObject({
      type: "tool_start",
      callId: "tu-1",
      toolName: "mcp__oasis-editor__get_component_def",
    });

    const toolResEv = parseClaudeStreamJsonLine(
      JSON.stringify({
        type: "user",
        message: {
          content: [{ type: "tool_result", tool_use_id: "tu-1", content: '{"ok":true}', is_error: false }],
        },
      }),
      state
    );
    expect(toolResEv[0]).toMatchObject({
      type: "tool_result",
      callId: "tu-1",
      ok: true,
    });

    const doneEv = parseClaudeStreamJsonLine(
      JSON.stringify({ type: "result", subtype: "success", session_id: "cl-42", duration_ms: 820 }),
      state
    );
    expect(doneEv[0]).toMatchObject({
      type: "turn_complete",
      status: "ok",
      durationMs: 820,
      engineSessionId: "cl-42",
    });
  });
});

describe("AgyRunner args & stream-json parser", () => {
  it("builds session settings and CLI args for initial turn, resume, model, and profiles", () => {
    const req = makeReq({ model: "mock-agy-medium" });
    const settings = createAgySessionSettings(req) as any;
    expect(settings.agentMode).toBe("accept-edits");
    expect(settings.mcpServers).toBeUndefined();

    const args = buildAgyArgs(req, "/tmp/agy-settings.json");
    expect(args).toContain("-p");
    expect(args).toContain("检查当前画布组件");
    expect(args).toContain("--output-format");
    expect(args).toContain("stream-json");
    expect(args).toContain("--settings");
    expect(args).toContain("/tmp/agy-settings.json");
    expect(args).toContain("--mode");
    expect(args).toContain("accept-edits");
    expect(args).toContain("--model");
    expect(args).toContain("mock-agy-medium");

    const resumeArgs = buildAgyArgs(
      makeReq({
        engineSessionId: "conv-agy-1",
        permissionProfile: "full-auto",
        model: "mock-agy-high",
      }),
      "/tmp/agy-settings.json"
    );
    expect(resumeArgs).toContain("--conversation");
    expect(resumeArgs).toContain("conv-agy-1");
    expect(resumeArgs).toContain("--dangerously-skip-permissions");
    expect(resumeArgs).toContain("mock-agy-high");
  });

  it("parses agy stream-json NDJSON into normalized StudioAgentEvent stream", () => {
    const state = createAgyParseState("sess-agy");

    const initEv = parseAgyStreamJsonLine(
      JSON.stringify({
        event: "init",
        conversation_id: "conv-123",
        init: { model: "mock-agy-low", cwd: "/tmp" },
      }),
      state
    );
    expect(initEv[0]).toMatchObject({
      type: "session_init",
      engine: "agy",
      engineSessionId: "conv-123",
      model: "mock-agy-low",
    });

    const stepEv = parseAgyStreamJsonLine(
      JSON.stringify({
        event: "step_update",
        step_update: {
          conversation_id: "conv-123",
          step_index: 1,
          state: "DONE",
          step_type: "agent_response",
          thinking_delta: "先分析需求",
          text_delta: "已完成",
        },
      }),
      state
    );
    expect(stepEv).toEqual([
      { type: "thinking_delta", sessionId: "sess-agy", text: "先分析需求" },
      { type: "text_delta", sessionId: "sess-agy", text: "已完成" },
    ]);

    const toolEv = parseAgyStreamJsonLine(
      JSON.stringify({
        event: "step_update",
        step_update: {
          conversation_id: "conv-123",
          step_index: 2,
          state: "DONE",
          step_type: "tool_call",
          tool_call_id: "tc-1",
          tool_name: "inspect_ui_tree",
          arguments: { depth: 1 },
          output: { count: 2 },
          duration_seconds: 0.42,
        },
      }),
      state
    );
    expect(toolEv[0]).toMatchObject({
      type: "tool_start",
      callId: "tc-1",
      toolName: "inspect_ui_tree",
    });
    expect(toolEv[1]).toMatchObject({
      type: "tool_result",
      callId: "tc-1",
      ok: true,
      durationMs: 420,
    });

    const resultEv = parseAgyStreamJsonLine(
      JSON.stringify({
        event: "result",
        result: {
          conversation_id: "conv-123",
          status: "SUCCESS",
          response: "已完成",
          duration_seconds: 1.5,
          usage: { input_tokens: 100, output_tokens: 12 },
        },
      }),
      state
    );
    expect(resultEv).toHaveLength(1);
    expect(resultEv[0]).toMatchObject({
      type: "turn_complete",
      status: "ok",
      durationMs: 1500,
      engineSessionId: "conv-123",
    });
  });
});

describe("PiRunner args & JSONL parser", () => {
  it("builds Pi CLI args with MCP extension, safe read-only tools, model, and --session-id resume", () => {
    const extSrc = createPiMcpExtensionSource();
    expect(extSrc).toContain("pi.registerMcpServer");
    expect(extSrc).toContain("OASIS_STUDIO_MCP_URL");
    expect(extSrc).toContain("OASIS_STUDIO_MCP_TOKEN");

    const initialArgs = buildPiArgs(
      makeReq({ model: "provider-alpha/model-fast" }),
      "/tmp/pi-mcp.mjs"
    );
    expect(initialArgs.slice(0, 3)).toEqual(["-p", "--mode", "json"]);
    expect(initialArgs).toContain("-e");
    expect(initialArgs).toContain("/tmp/pi-mcp.mjs");
    expect(initialArgs).toContain("--model");
    expect(initialArgs).toContain("provider-alpha/model-fast");
    expect(initialArgs).not.toContain("--session-id");
    expect(initialArgs).not.toContain("--tools");
    expect(initialArgs.slice(-2)).toEqual(["--", "检查当前画布组件"]);

    const safeResumeArgs = buildPiArgs(
      makeReq({
        permissionProfile: "safe",
        engineSessionId: "pi-sess-42",
        model: "provider-beta/coding/model-pro",
      }),
      "/tmp/pi-mcp.mjs"
    );
    expect(safeResumeArgs).toContain("--tools");
    expect(safeResumeArgs).toContain("read,grep,find,ls");
    expect(safeResumeArgs).toContain("--session-id");
    expect(safeResumeArgs).toContain("pi-sess-42");
    expect(safeResumeArgs).toContain("--model");
    expect(safeResumeArgs).toContain("provider-beta/coding/model-pro");
  });

  it("parses Pi JSONL events into normalized StudioAgentEvent stream", () => {
    const state = createPiParseState("sess-pi");

    const s1 = parsePiJsonLine(
      JSON.stringify({
        type: "session",
        version: 3,
        id: "pi-uuid-99",
        cwd: "/tmp/oasis-studio/workspace",
      }),
      state
    );
    expect(s1).toEqual([
      {
        type: "session_init",
        sessionId: "sess-pi",
        engineSessionId: "pi-uuid-99",
        engine: "pi",
        model: undefined,
      },
    ]);

    const s2 = parsePiJsonLine(
      JSON.stringify({
        type: "message_start",
        message: { role: "assistant", provider: "provider-beta", model: "coding/model-pro" },
      }),
      state
    );
    expect(s2[0]).toMatchObject({
      type: "session_init",
      engine: "pi",
      engineSessionId: "pi-uuid-99",
      model: "provider-beta/coding/model-pro",
    });

    const thinkEv = parsePiJsonLine(
      JSON.stringify({
        type: "message_update",
        assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "先查看页面" },
      }),
      state
    );
    expect(thinkEv).toEqual([{ type: "thinking_delta", sessionId: "sess-pi", text: "先查看页面" }]);

    const textEv = parsePiJsonLine(
      JSON.stringify({
        type: "message_update",
        usage: { input: 100, output: 8, totalTokens: 108 },
        assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "已检查完成" },
      }),
      state
    );
    expect(textEv).toEqual([{ type: "text_delta", sessionId: "sess-pi", text: "已检查完成" }]);

    const toolStartEv = parsePiJsonLine(
      JSON.stringify({
        type: "tool_execution_start",
        toolCallId: "call-1",
        toolName: "mcp__oasis_studio__inspect_ui_tree",
        args: { depth: 2 },
      }),
      state
    );
    expect(toolStartEv[0]).toMatchObject({
      type: "tool_start",
      callId: "call-1",
      toolName: "mcp__oasis_studio__inspect_ui_tree",
    });

    const toolEndEv = parsePiJsonLine(
      JSON.stringify({
        type: "tool_execution_end",
        toolCallId: "call-1",
        toolName: "mcp__oasis_studio__inspect_ui_tree",
        result: { content: [{ type: "text", text: "ok: 3 nodes" }] },
        isError: false,
        durationMs: 125,
      }),
      state
    );
    expect(toolEndEv[0]).toMatchObject({
      type: "tool_result",
      callId: "call-1",
      ok: true,
      durationMs: 125,
      summary: "ok: 3 nodes",
    });

    parsePiJsonLine(
      JSON.stringify({
        type: "message_end",
        message: {
          role: "assistant",
          durationMs: 950,
          usage: { input: 120, output: 18, totalTokens: 138 },
          stopReason: "stop",
          content: [{ type: "text", text: "已检查完成" }],
        },
      }),
      state
    );

    const doneEv = parsePiJsonLine(
      JSON.stringify({ type: "agent_settled", aborted: false }),
      state
    );
    expect(doneEv).toHaveLength(1);
    expect(doneEv[0]).toMatchObject({
      type: "turn_complete",
      status: "ok",
      durationMs: 950,
      engineSessionId: "pi-uuid-99",
      usage: { input: 120, output: 18, totalTokens: 138 },
    });
  });
});

describe("EngineRegistry extensibility", () => {
  it("registers codex, claude-code, agy, and pi by default and allows zero-invasive plugin registration", async () => {
    const reg = createDefaultEngineRegistry();
    expect(reg.list().map((d) => d.id)).toEqual(["codex", "claude-code", "agy", "pi"]);
    expect(reg.get("agy")?.models.length).toBeGreaterThan(0);
    expect(reg.get("pi")?.models.length).toBeGreaterThan(0);

    const customReg = new EngineRegistry();
    let createdCount = 0;
    const fakeRunner: AgentRunner = {
      id: "opencode",
      displayName: "OpenCode",
      probe: async () => ({ id: "opencode", name: "OpenCode", installed: true, version: "1.0.0" }),
      runTurn: async () => ({ engineSessionId: "oc-1" }),
    };
    customReg.register({
      id: "opencode",
      label: "OpenCode",
      description: "Custom OpenCode engine",
      models: [{ id: "qwen-coder-3", label: "Qwen Coder 3", default: true }],
      defaultModel: "qwen-coder-3",
      supportsMcp: true,
      detect: async () => ({ installed: true, version: "1.0.0" }),
      createRunner: () => {
        createdCount++;
        return fakeRunner;
      },
    });

    const probed = await customReg.probeAll();
    expect(probed).toHaveLength(1);
    expect(probed[0]).toMatchObject({
      id: "opencode",
      label: "OpenCode",
      installed: true,
      version: "1.0.0",
      defaultModel: "qwen-coder-3",
    });
    expect(customReg.getRunner("opencode")).toBe(fakeRunner);
    expect(customReg.getRunner("opencode")).toBe(fakeRunner);
    expect(createdCount).toBe(1);
  });

  it("supports dynamic listModels() with force refresh and graceful fallback on failure", async () => {
    let callCount = 0;
    const reg = new EngineRegistry();
    reg.register({
      id: "dynamic-cli",
      label: "Dynamic CLI",
      description: "Dynamic model test",
      models: [{ id: "", label: "CLI 默认模型", default: true }],
      defaultModel: "",
      supportsMcp: true,
      detect: async () => ({ installed: true, version: "2.0.0" }),
      listModels: createCachedModelLister(async () => {
        callCount++;
        return {
          models: [
            { id: "", label: "CLI 默认模型", default: true },
            { id: `mock-v${callCount}`, label: `Mock Model v${callCount}` },
          ],
          defaultModel: "",
        };
      }, 60_000),
      createRunner: () => ({
        id: "dynamic-cli",
        displayName: "Dynamic CLI",
        probe: async () => ({ id: "dynamic-cli", name: "Dynamic CLI", installed: true }),
        runTurn: async () => ({}),
      }),
    });

    reg.register({
      id: "failing-cli",
      label: "Failing CLI",
      description: "Fallback test",
      models: [{ id: "", label: "CLI 默认模型", default: true }],
      defaultModel: "",
      supportsMcp: true,
      detect: async () => ({ installed: true, version: "1.0.0" }),
      listModels: async () => {
        throw new Error("timeout");
      },
      createRunner: () => ({
        id: "failing-cli",
        displayName: "Failing CLI",
        probe: async () => ({ id: "failing-cli", name: "Failing CLI", installed: true }),
        runTurn: async () => ({}),
      }),
    });

    const p1 = await reg.probeAll();
    expect(p1[0].models?.map((m) => m.id)).toEqual(["", "mock-v1"]);
    expect(p1[1].models?.map((m) => m.id)).toEqual([""]);
    expect(callCount).toBe(1);

    // 缓存命中不重复探测
    const p2 = await reg.probeAll();
    expect(p2[0].models?.map((m) => m.id)).toEqual(["", "mock-v1"]);
    expect(callCount).toBe(1);

    // force: true 穿透缓存
    const p3 = await reg.probeAll({ force: true });
    expect(p3[0].models?.map((m) => m.id)).toEqual(["", "mock-v2"]);
    expect(callCount).toBe(2);
  });
});

describe("Dynamic model discovery parsers & config loaders", () => {
  it("parseAgyModelsOutput strips ANSI/spinners, parses both tab-separated and space-aligned rows, and deduplicates", () => {
    const raw = [
      "\r⠋ Fetching available models...\r⠙ Fetching available models...\r\x1b[32malpha-pro-high\x1b[0m       Alpha Pro (High)",
      "alpha-pro-medium\tAlpha Pro (Medium)",
      "beta-lite            Beta Lite",
      "alpha-pro-medium     Alpha Pro (Medium Duplicate)",
      "Error: something unrelated",
      "",
    ].join("\n");

    const parsed = parseAgyModelsOutput(raw);
    expect(parsed).toEqual([
      { id: "alpha-pro-high", label: "Alpha Pro (High)" },
      { id: "alpha-pro-medium", label: "Alpha Pro (Medium)" },
      { id: "beta-lite", label: "Beta Lite" },
    ]);
  });

  it("parsePiModelsOutput parses provider/model table and annotates configured default", () => {
    const raw = [
      "provider         model                 context  max-out  thinking  images",
      "acme-cloud       coder-mini            256K     64K      no        no",
      "acme-cloud       coder-max             1.0M     128K     yes       yes",
      "relay-hub        vendor/reasoner-v2    500K     128K     yes       yes",
    ].join("\n");

    const parsed = parsePiModelsOutput(raw, {
      defaultProvider: "relay-hub",
      defaultModel: "vendor/reasoner-v2",
    });

    expect(parsed).toHaveLength(3);
    expect(parsed[0]).toEqual({
      id: "acme-cloud/coder-mini",
      label: "acme-cloud/coder-mini",
      description: "上下文 256K · 最大输出 64K",
    });
    expect(parsed[1]).toEqual({
      id: "acme-cloud/coder-max",
      label: "acme-cloud/coder-max",
      description: "上下文 1.0M · 最大输出 128K · 支持思考",
    });
    expect(parsed[2]).toEqual({
      id: "relay-hub/vendor/reasoner-v2",
      label: "relay-hub/vendor/reasoner-v2 (当前默认)",
      description: "上下文 500K · 最大输出 128K · 支持思考",
    });
  });

  it("loadCodexModelsFromConfig filters hidden/non-API models, sorts by priority, and reads config.toml default", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-models-test-"));
    try {
      fs.writeFileSync(
        path.join(tmpDir, "config.toml"),
        [
          "# top-level default",
          'model = "mock-codex-fast"',
          "",
          "[profiles.alt]",
          'model = "should-ignore-profile-model"',
        ].join("\n"),
        "utf-8"
      );
      fs.writeFileSync(
        path.join(tmpDir, "models_cache.json"),
        JSON.stringify({
          models: [
            {
              slug: "mock-codex-legacy",
              display_name: "Mock Codex Legacy",
              visibility: "hide",
              supported_in_api: true,
              priority: 1,
            },
            {
              slug: "mock-codex-offline",
              display_name: "Mock Codex Offline",
              visibility: "list",
              supported_in_api: false,
              priority: 2,
            },
            {
              slug: "mock-codex-fast",
              display_name: "Mock Codex Fast",
              description: "Balanced coding model",
              visibility: "list",
              supported_in_api: true,
              priority: 20,
            },
            {
              slug: "mock-codex-flagship",
              display_name: "Mock Codex Flagship",
              description: "Highest capability model",
              visibility: "list",
              supported_in_api: true,
              priority: 10,
            },
          ],
        }),
        "utf-8"
      );

      const loaded = loadCodexModelsFromConfig({ codexDir: tmpDir });
      expect(loaded.defaultModel).toBe("");
      expect(loaded.configuredDefault).toBe("mock-codex-fast");
      expect(loaded.models.map((m) => m.id)).toEqual([
        "",
        "mock-codex-flagship",
        "mock-codex-fast",
      ]);
      expect(loaded.models[0].label).toBe("CLI 默认模型 (mock-codex-fast)");
      expect(loaded.models[2].label).toBe("Mock Codex Fast (当前默认)");

      // 目录不存在时仅返回 CLI 默认模型
      const emptyLoaded = loadCodexModelsFromConfig({
        codexDir: path.join(tmpDir, "non-existent"),
      });
      expect(emptyLoaded.models).toHaveLength(1);
      expect(emptyLoaded.models[0].id).toBe("");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("loadClaudeModelsFromConfig reads settings.json model and merges public aliases", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-models-test-"));
    try {
      // 无 settings.json 时返回默认项 + 3 个公开别名
      const baseLoaded = loadClaudeModelsFromConfig({ claudeDir: tmpDir });
      expect(baseLoaded.defaultModel).toBe("");
      expect(baseLoaded.configuredDefault).toBeUndefined();
      expect(baseLoaded.models.map((m) => m.id)).toEqual(["", "sonnet", "opus", "haiku"]);

      // settings.json 指向公开别名
      fs.writeFileSync(
        path.join(tmpDir, "settings.json"),
        JSON.stringify({ model: "opus" }),
        "utf-8"
      );
      const aliasLoaded = loadClaudeModelsFromConfig({ claudeDir: tmpDir });
      expect(aliasLoaded.configuredDefault).toBe("opus");
      expect(aliasLoaded.models[0].label).toBe("CLI 默认模型 (opus)");
      expect(aliasLoaded.models.find((m) => m.id === "opus")?.label).toContain("(当前默认)");

      // settings.json 指向自定义完整模型 ID
      fs.writeFileSync(
        path.join(tmpDir, "settings.json"),
        JSON.stringify({ model: "mock-claude-custom" }),
        "utf-8"
      );
      const customLoaded = loadClaudeModelsFromConfig({ claudeDir: tmpDir });
      expect(customLoaded.models.map((m) => m.id)).toEqual([
        "",
        "mock-claude-custom",
        "sonnet",
        "opus",
        "haiku",
      ]);
      expect(customLoaded.models[1].label).toBe("mock-claude-custom (当前默认)");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
