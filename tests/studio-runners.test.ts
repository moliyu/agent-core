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
import type { AgentRunRequest } from "../src/studio/types.js";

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
  it("builds initial codex exec args with dynamic MCP config and sandbox profile", () => {
    const args = buildCodexArgs(makeReq({ model: "o4-mini" }));
    expect(args[0]).toBe("exec");
    expect(args).toContain("--json");
    expect(args).toContain("--approve-for-me");
    expect(args).not.toContain("-s");
    expect(args).toContain("-m");
    expect(args).toContain("o4-mini");
    expect(args).toContain('mcp_servers.oasis-studio.url="http://127.0.0.1:3800/mcp"');
    expect(args).toContain('mcp_servers.oasis-studio.bearer_token_env_var="OASIS_STUDIO_MCP_TOKEN"');
    expect(args[args.length - 1]).toBe("检查当前画布组件");

    const safeInitial = buildCodexArgs(makeReq({ permissionProfile: "safe" }));
    expect(safeInitial).toContain("-s");
    expect(safeInitial).toContain("read-only");
    expect(safeInitial).not.toContain("--approve-for-me");
  });

  it("builds resume args and safe read-only sandbox", () => {
    const args = buildCodexArgs(
      makeReq({ engineSessionId: "thread-abc", permissionProfile: "safe" })
    );
    expect(args.slice(0, 4)).toEqual(["exec", "resume", "thread-abc", "检查当前画布组件"]);
    expect(args).toContain('sandbox_mode="read-only"');
    expect(args).not.toContain("--approve-for-me");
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
