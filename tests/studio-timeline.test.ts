import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EngineRegistry } from "../src/studio/runners/engine-registry.js";
import { StudioServer } from "../src/studio/server.js";
import { StudioSessionStore } from "../src/studio/session-store.js";
import {
  appendTextDelta,
  appendThinkingDelta,
  applyToolResult,
  applyToolStart,
  decideAutoScroll,
  formatToolDuration,
  groupTimelineBlocks,
  isNearBottom,
  resolveMessageBlocks,
  resolveToolGroupStatus,
  STICK_TO_BOTTOM_THRESHOLD_PX,
  summarizeToolGroup,
  type ToolBlock,
} from "../src/studio/timeline.js";
import type {
  AgentRunRequest,
  AgentRunner,
  PersistedChatMessage,
  StudioAgentEvent,
} from "../src/studio/types.js";

const tempDirs: string[] = [];
const servers: StudioServer[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop()!;
    await srv.stop().catch(() => {});
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Studio timeline streaming blocks", () => {
  it("interleaves text -> tool -> text -> tool -> text in chronological order and updates tool_result in place", () => {
    let msg: PersistedChatMessage = {
      id: "asst-1",
      role: "assistant",
      text: "",
      thinking: "",
      tools: [],
      blocks: [],
      status: "streaming",
    };

    msg = appendThinkingDelta(msg, "先分析");
    msg = appendThinkingDelta(msg, "需求");
    msg = appendTextDelta(msg, "我先查看");
    msg = appendTextDelta(msg, "页面结构。");
    msg = applyToolStart(msg, {
      callId: "c1",
      toolName: "inspect_ui_tree",
      args: { depth: 2 },
      startedAt: 1000,
    });
    msg = appendTextDelta(msg, "已拿到节点，继续修改。");
    msg = applyToolStart(msg, {
      callId: "c2",
      toolName: "edit_ui_tree",
      args: { op: "setProp" },
      startedAt: 1100,
    });
    // Out-of-order / late tool_result for c1 should update index 2 in place without moving it
    msg = applyToolResult(msg, {
      callId: "c1",
      toolName: "inspect_ui_tree",
      ok: true,
      durationMs: 42,
      summary: "3 nodes",
    });
    msg = applyToolResult(msg, {
      callId: "c2",
      toolName: "edit_ui_tree",
      ok: false,
      durationMs: 18,
      summary: "invalid prop",
    });
    msg = appendTextDelta(msg, "修改完成。");

    expect(msg.blocks).toEqual([
      { type: "thinking", text: "先分析需求" },
      { type: "text", text: "我先查看页面结构。" },
      {
        type: "tool",
        callId: "c1",
        toolName: "inspect_ui_tree",
        args: { depth: 2 },
        status: "ok",
        startedAt: 1000,
        durationMs: 42,
        summary: "3 nodes",
      },
      { type: "text", text: "已拿到节点，继续修改。" },
      {
        type: "tool",
        callId: "c2",
        toolName: "edit_ui_tree",
        args: { op: "setProp" },
        status: "error",
        startedAt: 1100,
        durationMs: 18,
        summary: "invalid prop",
      },
      { type: "text", text: "修改完成。" },
    ]);

    // Aggregate fields remain compatible
    expect(msg.thinking).toBe("先分析需求");
    expect(msg.text).toBe("我先查看页面结构。已拿到节点，继续修改。修改完成。");
    expect(msg.tools).toHaveLength(2);
    expect(msg.tools?.[0].status).toBe("ok");
    expect(msg.tools?.[1].status).toBe("error");
  });

  it("ignores empty deltas and appends fallback tool block when tool_result arrives without tool_start", () => {
    let msg: PersistedChatMessage = {
      id: "asst-2",
      role: "assistant",
      text: "",
      thinking: "",
      tools: [],
      blocks: [],
    };
    msg = appendThinkingDelta(msg, "");
    msg = appendTextDelta(msg, "");
    expect(msg.blocks).toEqual([]);

    msg = applyToolResult(msg, {
      callId: "orphan-1",
      toolName: "save_page",
      ok: true,
      durationMs: 99,
      summary: "saved",
    });
    expect(msg.blocks).toHaveLength(1);
    expect(msg.blocks?.[0]).toMatchObject({
      type: "tool",
      callId: "orphan-1",
      toolName: "save_page",
      status: "ok",
      durationMs: 99,
      summary: "saved",
    });
    expect(msg.tools).toHaveLength(1);
    expect(msg.tools?.[0].callId).toBe("orphan-1");
  });

  it("falls back to thinking -> tools -> text for legacy messages without blocks", () => {
    const legacyMsg: PersistedChatMessage = {
      id: "legacy-1",
      role: "assistant",
      thinking: "旧会话思考",
      tools: [
        {
          callId: "t1",
          toolName: "inspect_page",
          status: "ok",
          startedAt: 100,
          durationMs: 10,
          summary: "done",
        },
      ],
      text: "旧会话正文",
    };

    expect(resolveMessageBlocks(legacyMsg)).toEqual([
      { type: "thinking", text: "旧会话思考" },
      {
        type: "tool",
        callId: "t1",
        toolName: "inspect_page",
        status: "ok",
        startedAt: 100,
        durationMs: 10,
        summary: "done",
      },
      { type: "text", text: "旧会话正文" },
    ]);

    const emptyStreaming: PersistedChatMessage = {
      id: "stream-empty",
      role: "assistant",
      text: "",
      thinking: "",
      tools: [],
      blocks: [],
      status: "streaming",
    };
    expect(resolveMessageBlocks(emptyStreaming)).toEqual([]);
  });

  it("persists interleaved blocks to disk and preserves order across StudioSessionStore reload alongside legacy sessions", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-timeline-store-"));
    tempDirs.push(dir);

    // Seed a legacy session file on disk without `blocks`
    const legacySession = {
      id: "sess-legacy",
      title: "旧会话",
      engine: "codex",
      createdAt: 1000,
      updatedAt: 1000,
      messages: [
        { id: "u1", role: "user", text: "旧提问" },
        {
          id: "a1",
          role: "assistant",
          text: "旧回复",
          thinking: "旧思考",
          tools: [
            {
              callId: "old-c1",
              toolName: "inspect_ui_tree",
              status: "ok",
              startedAt: 1001,
              durationMs: 5,
            },
          ],
          status: "done",
        },
      ],
    };
    fs.writeFileSync(
      path.join(dir, "sess-legacy.json"),
      JSON.stringify(legacySession, null, 2),
      "utf-8"
    );

    const store1 = new StudioSessionStore({ sessionsDir: dir, defaultEngine: "codex" });
    const s = store1.createSession({ id: "sess-new", engine: "codex" });
    let msg: PersistedChatMessage = {
      id: "a-new",
      role: "assistant",
      text: "",
      thinking: "",
      tools: [],
      blocks: [],
      status: "done",
    };
    msg = appendTextDelta(msg, "第一段说明");
    msg = applyToolStart(msg, { callId: "tc1", toolName: "tool_a", startedAt: 2000 });
    msg = applyToolResult(msg, { callId: "tc1", ok: true, durationMs: 12, summary: "ok-a" });
    msg = appendTextDelta(msg, "第二段说明");
    store1.appendMessage(s.id, msg);

    // Reload from disk
    const store2 = new StudioSessionStore({ sessionsDir: dir, defaultEngine: "codex" });
    const reloadedNew = store2.getSession("sess-new");
    expect(reloadedNew?.messages[0].blocks).toEqual([
      { type: "text", text: "第一段说明" },
      {
        type: "tool",
        callId: "tc1",
        toolName: "tool_a",
        status: "ok",
        startedAt: 2000,
        durationMs: 12,
        summary: "ok-a",
      },
      { type: "text", text: "第二段说明" },
    ]);

    const reloadedLegacy = store2.getSession("sess-legacy");
    expect(reloadedLegacy?.messages[1].blocks).toBeUndefined();
    expect(resolveMessageBlocks(reloadedLegacy!.messages[1]).map((b) => b.type)).toEqual([
      "thinking",
      "tool",
      "text",
    ]);
  });

  it("persists interleaved timeline blocks through StudioServer chat turn", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "studio-timeline-srv-"));
    tempDirs.push(tmp);
    const sessionsDir = path.join(tmp, "sessions");
    const envStorePath = path.join(tmp, "environments.json");
    const workspaceDir = path.join(tmp, "workspace");

    const runner: AgentRunner = {
      id: "mock",
      displayName: "MockEngine",
      probe: async () => ({ id: "mock", name: "MockEngine", installed: true, version: "1.0.0" }),
      runTurn: async (req: AgentRunRequest, onEvent: (ev: StudioAgentEvent) => void) => {
        onEvent({ type: "text_delta", sessionId: req.sessionId, text: "先检查页面" });
        onEvent({
          type: "tool_start",
          sessionId: req.sessionId,
          callId: "srv-c1",
          toolName: "inspect_page",
          args: { detail: true },
          startedAt: 3000,
        });
        onEvent({
          type: "tool_result",
          sessionId: req.sessionId,
          callId: "srv-c1",
          toolName: "inspect_page",
          ok: true,
          durationMs: 15,
          summary: "loaded",
        });
        onEvent({ type: "text_delta", sessionId: req.sessionId, text: "再执行保存" });
        onEvent({
          type: "turn_complete",
          sessionId: req.sessionId,
          status: "ok",
          durationMs: 40,
        });
        return {};
      },
    };
    const registry = new EngineRegistry();
    registry.register({
      id: "mock",
      label: "MockEngine",
      description: "Mock",
      models: [{ id: "m1", label: "M1", default: true }],
      defaultModel: "m1",
      supportsMcp: true,
      detect: async () => ({ installed: true, version: "1.0.0" }),
      createRunner: () => runner,
    });

    const server = new StudioServer({
      host: "127.0.0.1",
      port: 0,
      idePort: 0,
      appPort: 0,
      workspaceDir,
      sessionsDir,
      envStorePath,
      engineRegistry: registry,
    });
    servers.push(server);
    const started = await server.start();
    const authHeaders = { "X-Studio-Token": server.getAuthToken() };

    const stateResp = await fetch(`${started.studioUrl}/api/state`, {
      headers: authHeaders,
    });
    const state = (await stateResp.json()) as { sessionId: string };

    const sendResp = await fetch(`${started.studioUrl}/api/chat/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({
        prompt: "测试交错时间线",
        sessionId: state.sessionId,
        engine: "mock",
        model: "m1",
      }),
    });
    expect(sendResp.status).toBe(202);

    // Wait briefly for mock turn to complete and persist
    let persistedAssistant: PersistedChatMessage | undefined;
    for (let i = 0; i < 40; i++) {
      const sessResp = await fetch(`${started.studioUrl}/api/sessions/${state.sessionId}`, {
        headers: authHeaders,
      });
      const sessData = (await sessResp.json()) as {
        session?: { messages: PersistedChatMessage[] };
      };
      const asst = sessData.session?.messages.find((m) => m.role === "assistant");
      if (asst && asst.status === "done") {
        persistedAssistant = asst;
        break;
      }
      await new Promise((r) => setTimeout(r, 15));
    }

    expect(persistedAssistant).toBeDefined();
    expect(persistedAssistant?.blocks).toEqual([
      { type: "text", text: "先检查页面" },
      {
        type: "tool",
        callId: "srv-c1",
        toolName: "inspect_page",
        args: { detail: true },
        status: "ok",
        startedAt: 3000,
        durationMs: 15,
        summary: "loaded",
      },
      { type: "text", text: "再执行保存" },
    ]);
  });
});

describe("Studio smart stick-to-bottom scroll logic", () => {
  it("detects near-bottom threshold accurately", () => {
    // Exactly at bottom
    expect(isNearBottom({ scrollTop: 600, scrollHeight: 1000, clientHeight: 400 })).toBe(true);
    // Within 48px threshold
    expect(
      isNearBottom({
        scrollTop: 600 - STICK_TO_BOTTOM_THRESHOLD_PX,
        scrollHeight: 1000,
        clientHeight: 400,
      })
    ).toBe(true);
    // Just beyond 48px threshold (user scrolled up)
    expect(
      isNearBottom({
        scrollTop: 600 - STICK_TO_BOTTOM_THRESHOLD_PX - 1,
        scrollHeight: 1000,
        clientHeight: 400,
      })
    ).toBe(false);
    // Content shorter than viewport
    expect(isNearBottom({ scrollTop: 0, scrollHeight: 200, clientHeight: 400 })).toBe(true);
  });

  it("follows bottom when sticking, pauses when scrolled up, and resumes on new user message or session switch", () => {
    // Sticking to bottom -> auto scroll, hide button
    expect(
      decideAutoScroll({
        isStickToBottom: true,
        hasNewUserMessage: false,
        sessionChanged: false,
      })
    ).toEqual({
      shouldScrollToBottom: true,
      nextStickToBottom: true,
      showScrollToBottomButton: false,
    });

    // User scrolled up -> pause auto scroll, show button
    expect(
      decideAutoScroll({
        isStickToBottom: false,
        hasNewUserMessage: false,
        sessionChanged: false,
      })
    ).toEqual({
      shouldScrollToBottom: false,
      nextStickToBottom: false,
      showScrollToBottomButton: true,
    });

    // User sends new message while scrolled up -> resume stick-to-bottom & scroll immediately
    expect(
      decideAutoScroll({
        isStickToBottom: false,
        hasNewUserMessage: true,
        sessionChanged: false,
      })
    ).toEqual({
      shouldScrollToBottom: true,
      nextStickToBottom: true,
      showScrollToBottomButton: false,
    });

    // User switches session while scrolled up -> resume stick-to-bottom & scroll
    expect(
      decideAutoScroll({
        isStickToBottom: false,
        hasNewUserMessage: false,
        sessionChanged: true,
      })
    ).toEqual({
      shouldScrollToBottom: true,
      nextStickToBottom: true,
      showScrollToBottomButton: false,
    });
  });
});

describe("Studio timeline tool grouping and summary", () => {
  it("merges adjacent tool blocks and keeps groupKey stable as tools grow from 1 to 3", () => {
    let msg: PersistedChatMessage = {
      id: "asst-stream-tools",
      role: "assistant",
      text: "",
      thinking: "",
      tools: [],
      blocks: [],
      status: "streaming",
    };

    msg = applyToolStart(msg, { callId: "call-1", toolName: "inspect_page", startedAt: 100 });
    const step1 = groupTimelineBlocks(resolveMessageBlocks(msg));
    expect(step1).toHaveLength(1);
    expect(step1[0].type).toBe("tool-group");
    if (step1[0].type === "tool-group") {
      expect(step1[0].groupKey).toBe("call-1");
      expect(step1[0].tools.map((t) => t.callId)).toEqual(["call-1"]);
    }

    msg = applyToolStart(msg, { callId: "call-2", toolName: "inspect_ui_tree", startedAt: 200 });
    const step2 = groupTimelineBlocks(resolveMessageBlocks(msg));
    expect(step2).toHaveLength(1);
    if (step2[0].type === "tool-group") {
      expect(step2[0].groupKey).toBe("call-1");
      expect(step2[0].tools.map((t) => t.callId)).toEqual(["call-1", "call-2"]);
    }

    msg = applyToolStart(msg, { callId: "call-3", toolName: "edit_ui_tree", startedAt: 300 });
    const step3 = groupTimelineBlocks(resolveMessageBlocks(msg));
    expect(step3).toHaveLength(1);
    if (step3[0].type === "tool-group") {
      expect(step3[0].groupKey).toBe("call-1");
      expect(step3[0].tools.map((t) => t.callId)).toEqual(["call-1", "call-2", "call-3"]);
    }
  });

  it("does not split tool-group on whitespace-only text/thinking, and splits on non-whitespace blocks", () => {
    const t1: ToolBlock = { type: "tool", callId: "c1", toolName: "tool_1", status: "ok", durationMs: 100 };
    const t2: ToolBlock = { type: "tool", callId: "c2", toolName: "tool_2", status: "ok", durationMs: 200 };
    const t3: ToolBlock = { type: "tool", callId: "c3", toolName: "tool_3", status: "ok", durationMs: 300 };
    const t4: ToolBlock = { type: "tool", callId: "c4", toolName: "tool_4", status: "ok", durationMs: 400 };

    const items = groupTimelineBlocks([
      { type: "text", text: "   \n\t " },
      t1,
      { type: "text", text: "\n  " },
      { type: "thinking", text: "   " },
      t2,
      { type: "text", text: "中间说明正文" },
      t3,
      { type: "thinking", text: "二次思考" },
      t4,
    ]);

    expect(items).toEqual([
      { type: "tool-group", groupKey: "c1", tools: [t1, t2] },
      { type: "text", text: "中间说明正文" },
      { type: "tool-group", groupKey: "c3", tools: [t3] },
      { type: "thinking", text: "二次思考" },
      { type: "tool-group", groupKey: "c4", tools: [t4] },
    ]);
  });

  it("formats tool durations accurately", () => {
    expect(formatToolDuration(0)).toBe("0ms");
    expect(formatToolDuration(320)).toBe("320ms");
    expect(formatToolDuration(999)).toBe("999ms");
    expect(formatToolDuration(1000)).toBe("1.0s");
    expect(formatToolDuration(1200)).toBe("1.2s");
    expect(formatToolDuration(1400)).toBe("1.4s");
  });

  it("summarizes single tool in running, ok, and error states", () => {
    expect(
      summarizeToolGroup([
        { type: "tool", callId: "c1", toolName: "inspect_page", status: "running" },
      ])
    ).toEqual({
      title: "正在执行 inspect_page...",
      status: "running",
      statusText: "",
      totalCount: 1,
      completedCount: 0,
      runningCount: 1,
      errorCount: 0,
    });

    expect(
      summarizeToolGroup([
        { type: "tool", callId: "c1", toolName: "inspect_page", status: "ok", durationMs: 320 },
      ])
    ).toEqual({
      title: "inspect_page",
      status: "ok",
      statusText: "成功 (320ms)",
      totalCount: 1,
      completedCount: 1,
      runningCount: 0,
      errorCount: 0,
      totalDurationMs: 320,
    });

    expect(
      summarizeToolGroup([
        { type: "tool", callId: "c1", toolName: "inspect_page", status: "ok", durationMs: 1200 },
      ])
    ).toMatchObject({
      title: "inspect_page",
      status: "ok",
      statusText: "成功 (1.2s)",
      totalDurationMs: 1200,
    });

    expect(
      summarizeToolGroup([
        { type: "tool", callId: "c1", toolName: "edit_ui_tree", status: "error", durationMs: 45 },
      ])
    ).toEqual({
      title: "edit_ui_tree",
      status: "error",
      statusText: "失败",
      totalCount: 1,
      completedCount: 1,
      runningCount: 0,
      errorCount: 1,
      totalDurationMs: 45,
    });
  });

  it("summarizes multiple tools in running, all-ok, and partial-error states", () => {
    // Multiple tools with some running: title shows the LAST running tool
    expect(
      summarizeToolGroup([
        { type: "tool", callId: "c1", toolName: "inspect_page", status: "ok", durationMs: 200 },
        { type: "tool", callId: "c2", toolName: "inspect_ui_tree", status: "running" },
        { type: "tool", callId: "c3", toolName: "edit_ui_tree", status: "running" },
      ])
    ).toEqual({
      title: "正在执行 edit_ui_tree...",
      status: "running",
      statusText: "已完成 1/3",
      totalCount: 3,
      completedCount: 1,
      runningCount: 2,
      errorCount: 0,
      totalDurationMs: 200,
    });

    // Multiple tools all ok: total duration formatted
    expect(
      summarizeToolGroup([
        { type: "tool", callId: "c1", toolName: "inspect_page", status: "ok", durationMs: 400 },
        { type: "tool", callId: "c2", toolName: "inspect_ui_tree", status: "ok", durationMs: 500 },
        { type: "tool", callId: "c3", toolName: "save_page", status: "ok", durationMs: 500 },
      ])
    ).toEqual({
      title: "已调用 3 个工具",
      status: "ok",
      statusText: "1.4s",
      totalCount: 3,
      completedCount: 3,
      runningCount: 0,
      errorCount: 0,
      totalDurationMs: 1400,
    });

    // Multiple tools all finished with errors (last failed -> error)
    expect(
      summarizeToolGroup([
        { type: "tool", callId: "c1", toolName: "inspect_page", status: "ok", durationMs: 120 },
        { type: "tool", callId: "c2", toolName: "edit_ui_tree", status: "error", durationMs: 80 },
        { type: "tool", callId: "c3", toolName: "save_page", status: "error", durationMs: 50 },
      ])
    ).toEqual({
      title: "已调用 3 个工具",
      status: "error",
      statusText: "2 个失败",
      totalCount: 3,
      completedCount: 3,
      runningCount: 0,
      errorCount: 2,
      totalDurationMs: 250,
    });
  });

  it("resolves all 4 tool-group status boundaries accurately (running / ok / warn / error)", () => {
    const ok = (id: string, name = "tool_ok"): ToolBlock => ({
      type: "tool",
      callId: id,
      toolName: name,
      status: "ok",
      durationMs: 100,
    });
    const err = (id: string, name = "tool_err"): ToolBlock => ({
      type: "tool",
      callId: id,
      toolName: name,
      status: "error",
      durationMs: 50,
    });
    const run = (id: string, name = "tool_run"): ToolBlock => ({
      type: "tool",
      callId: id,
      toolName: name,
      status: "running",
    });

    // Empty & single tool
    expect(resolveToolGroupStatus([])).toBe("ok");
    expect(resolveToolGroupStatus([ok("1")])).toBe("ok");
    expect(resolveToolGroupStatus([err("1")])).toBe("error");
    expect(resolveToolGroupStatus([run("1")])).toBe("running");

    // Multi all ok -> ok
    expect(resolveToolGroupStatus([ok("1"), ok("2"), ok("3")])).toBe("ok");

    // Multi intermediate error + last ok -> warn (recovered)
    expect(resolveToolGroupStatus([err("1"), ok("2")])).toBe("warn");
    expect(resolveToolGroupStatus([ok("1"), err("2"), ok("3")])).toBe("warn");
    expect(resolveToolGroupStatus([err("1"), err("2"), ok("3")])).toBe("warn");

    const warnSummary = summarizeToolGroup([ok("1"), err("2"), ok("3")]);
    expect(warnSummary).toMatchObject({
      title: "已调用 3 个工具",
      status: "warn",
      statusText: "已完成 · 含 1 次重试",
      errorCount: 1,
      totalCount: 3,
      completedCount: 3,
      runningCount: 0,
    });

    const multiRetryWarnSummary = summarizeToolGroup([err("1"), err("2"), ok("3")]);
    expect(multiRetryWarnSummary).toMatchObject({
      status: "warn",
      statusText: "已完成 · 含 2 次重试",
      errorCount: 2,
    });

    // Multi intermediate ok + last error -> error (unrecovered)
    expect(resolveToolGroupStatus([ok("1"), err("2")])).toBe("error");
    expect(summarizeToolGroup([ok("1"), err("2")])).toMatchObject({
      title: "已调用 2 个工具",
      status: "error",
      statusText: "1 个失败",
      errorCount: 1,
    });

    // Multi all error -> error
    expect(resolveToolGroupStatus([err("1"), err("2")])).toBe("error");
    expect(summarizeToolGroup([err("1"), err("2")])).toMatchObject({
      title: "已调用 2 个工具",
      status: "error",
      statusText: "2 个失败",
      errorCount: 2,
    });

    // Any running (even after earlier error) -> running
    expect(resolveToolGroupStatus([err("1"), run("2")])).toBe("running");
    expect(resolveToolGroupStatus([ok("1"), err("2"), run("3")])).toBe("running");
    expect(summarizeToolGroup([err("1"), run("2", "save_bs_action")])).toMatchObject({
      title: "正在执行 save_bs_action...",
      status: "running",
      statusText: "已完成 1/2",
      errorCount: 1,
      runningCount: 1,
    });
  });
});
