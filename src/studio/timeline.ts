import type { ChatTurnBlock, PersistedToolCall } from "./types.js";

export interface TimelineMessageLike {
  text: string;
  thinking?: string;
  tools?: PersistedToolCall[];
  blocks?: ChatTurnBlock[];
}

export interface ToolStartInput {
  callId: string;
  toolName: string;
  args?: unknown;
  startedAt?: number;
}

export interface ToolResultInput {
  callId: string;
  toolName?: string;
  ok: boolean;
  durationMs?: number;
  summary?: string;
}

export function cloneChatBlock(raw: unknown): ChatTurnBlock | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (obj.type === "thinking") {
    const text = typeof obj.text === "string" ? obj.text : "";
    return text ? { type: "thinking", text } : null;
  }
  if (obj.type === "text") {
    const text = typeof obj.text === "string" ? obj.text : "";
    return text ? { type: "text", text } : null;
  }
  if (obj.type === "tool") {
    const status = obj.status === "ok" || obj.status === "error" ? obj.status : "running";
    return {
      type: "tool",
      callId: String(obj.callId || ""),
      toolName: String(obj.toolName || ""),
      ...(obj.args !== undefined ? { args: obj.args } : {}),
      status,
      ...(typeof obj.startedAt === "number" ? { startedAt: obj.startedAt } : {}),
      ...(typeof obj.durationMs === "number" ? { durationMs: obj.durationMs } : {}),
      ...(typeof obj.summary === "string" ? { summary: obj.summary } : {}),
    };
  }
  return null;
}

export function appendThinkingDelta<T extends TimelineMessageLike>(msg: T, rawText: string): T {
  const delta = String(rawText || "");
  if (!delta) return msg;
  const blocks = msg.blocks ? [...msg.blocks] : [];
  const last = blocks[blocks.length - 1];
  if (last && last.type === "thinking") {
    blocks[blocks.length - 1] = { type: "thinking", text: last.text + delta };
  } else {
    blocks.push({ type: "thinking", text: delta });
  }
  return {
    ...msg,
    thinking: (msg.thinking || "") + delta,
    blocks,
  };
}

export function appendTextDelta<T extends TimelineMessageLike>(msg: T, rawText: string): T {
  const delta = String(rawText || "");
  if (!delta) return msg;
  const blocks = msg.blocks ? [...msg.blocks] : [];
  const last = blocks[blocks.length - 1];
  if (last && last.type === "text") {
    blocks[blocks.length - 1] = { type: "text", text: last.text + delta };
  } else {
    blocks.push({ type: "text", text: delta });
  }
  return {
    ...msg,
    text: (msg.text || "") + delta,
    blocks,
  };
}

export function applyToolStart<T extends TimelineMessageLike>(msg: T, ev: ToolStartInput): T {
  const startedAt = typeof ev.startedAt === "number" ? ev.startedAt : Date.now();
  const tools = msg.tools ? [...msg.tools] : [];
  if (!tools.some((t) => t.callId === ev.callId)) {
    tools.push({
      callId: ev.callId,
      toolName: ev.toolName,
      ...(ev.args !== undefined ? { args: ev.args } : {}),
      status: "running",
      startedAt,
    });
  }

  const blocks = msg.blocks ? [...msg.blocks] : [];
  if (!blocks.some((b) => b.type === "tool" && b.callId === ev.callId)) {
    blocks.push({
      type: "tool",
      callId: ev.callId,
      toolName: ev.toolName,
      ...(ev.args !== undefined ? { args: ev.args } : {}),
      status: "running",
      startedAt,
    });
  }

  return {
    ...msg,
    tools,
    blocks,
  };
}

export function applyToolResult<T extends TimelineMessageLike>(msg: T, ev: ToolResultInput): T {
  const nextStatus: "ok" | "error" = ev.ok ? "ok" : "error";
  const prevTools = msg.tools ? [...msg.tools] : [];
  let toolUpdated = false;
  const tools = prevTools.map((t) => {
    if (t.callId !== ev.callId) return t;
    toolUpdated = true;
    return {
      ...t,
      toolName: t.toolName || ev.toolName || "tool",
      status: nextStatus,
      ...(ev.durationMs !== undefined ? { durationMs: ev.durationMs } : {}),
      ...(ev.summary !== undefined ? { summary: ev.summary } : {}),
    };
  });
  if (!toolUpdated) {
    tools.push({
      callId: ev.callId,
      toolName: ev.toolName || "tool",
      status: nextStatus,
      startedAt: Date.now(),
      ...(ev.durationMs !== undefined ? { durationMs: ev.durationMs } : {}),
      ...(ev.summary !== undefined ? { summary: ev.summary } : {}),
    });
  }

  const prevBlocks = msg.blocks ? [...msg.blocks] : [];
  let blockUpdated = false;
  const blocks = prevBlocks.map((b) => {
    if (b.type !== "tool" || b.callId !== ev.callId) return b;
    blockUpdated = true;
    return {
      ...b,
      toolName: b.toolName || ev.toolName || "tool",
      status: nextStatus,
      ...(ev.durationMs !== undefined ? { durationMs: ev.durationMs } : {}),
      ...(ev.summary !== undefined ? { summary: ev.summary } : {}),
    };
  });
  if (!blockUpdated) {
    blocks.push({
      type: "tool",
      callId: ev.callId,
      toolName: ev.toolName || "tool",
      status: nextStatus,
      startedAt: Date.now(),
      ...(ev.durationMs !== undefined ? { durationMs: ev.durationMs } : {}),
      ...(ev.summary !== undefined ? { summary: ev.summary } : {}),
    });
  }

  return {
    ...msg,
    tools,
    blocks,
  };
}

/**
 * Resolve ordered timeline blocks for rendering.
 * Falls back to assembling thinking -> tools -> text for legacy persisted messages without `blocks`.
 */
export function resolveMessageBlocks(msg: TimelineMessageLike): ChatTurnBlock[] {
  if (Array.isArray(msg.blocks) && msg.blocks.length > 0) {
    return msg.blocks;
  }
  const fallback: ChatTurnBlock[] = [];
  if (msg.thinking) {
    fallback.push({ type: "thinking", text: msg.thinking });
  }
  if (Array.isArray(msg.tools) && msg.tools.length > 0) {
    for (const t of msg.tools) {
      fallback.push({
        type: "tool",
        callId: t.callId,
        toolName: t.toolName,
        ...(t.args !== undefined ? { args: t.args } : {}),
        status: t.status,
        startedAt: t.startedAt,
        ...(t.durationMs !== undefined ? { durationMs: t.durationMs } : {}),
        ...(t.summary !== undefined ? { summary: t.summary } : {}),
      });
    }
  }
  if (msg.text) {
    fallback.push({ type: "text", text: msg.text });
  }
  return fallback;
}

export type ToolBlock = Extract<ChatTurnBlock, { type: "tool" }>;

export type TimelineRenderItem =
  | { type: "thinking"; text: string }
  | { type: "text"; text: string }
  | { type: "tool-group"; groupKey: string; tools: ToolBlock[] };

export type ToolGroupStatus = "running" | "ok" | "warn" | "error";

export interface ToolGroupSummary {
  title: string;
  status: ToolGroupStatus;
  statusText: string;
  totalCount: number;
  completedCount: number;
  runningCount: number;
  errorCount: number;
  totalDurationMs?: number;
}

/**
 * Resolve the restrained 4-state status for a tool group:
 * - `running`: any tool in the group is still running
 * - `ok`: all tools completed with 0 errors
 * - `warn`: some tools failed in the middle, NOT all failed, and the last tool succeeded (recovered)
 * - `error`: all tools failed, OR the last tool failed (unrecovered)
 */
export function resolveToolGroupStatus(tools: ToolBlock[]): ToolGroupStatus {
  if (tools.length === 0) return "ok";
  let runningCount = 0;
  let errorCount = 0;
  for (const t of tools) {
    if (t.status === "running") runningCount++;
    else if (t.status === "error") errorCount++;
  }
  if (runningCount > 0) return "running";
  if (errorCount === 0) return "ok";
  const lastTool = tools[tools.length - 1];
  if (errorCount === tools.length || lastTool.status === "error") {
    return "error";
  }
  return "warn";
}

export function formatToolDuration(durationMs: number): string {
  const safeMs = Math.max(0, durationMs);
  if (safeMs < 1000) {
    return `${Math.round(safeMs)}ms`;
  }
  return `${(safeMs / 1000).toFixed(1)}s`;
}

/**
 * Group adjacent tool blocks into a single collapsible tool-group item.
 * - `groupKey` always uses the first tool's `callId` so React keeps the DOM node
 *   and user open/close state stable as tools stream from 1 to N.
 * - Whitespace-only text/thinking blocks do not split an adjacent tool group and are omitted.
 */
export function groupTimelineBlocks(blocks: ChatTurnBlock[]): TimelineRenderItem[] {
  const items: TimelineRenderItem[] = [];
  let currentGroup: { type: "tool-group"; groupKey: string; tools: ToolBlock[] } | null = null;

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (block.type === "tool") {
      if (!currentGroup) {
        currentGroup = {
          type: "tool-group",
          groupKey: block.callId || `tool-group-${i}`,
          tools: [block],
        };
        items.push(currentGroup);
      } else {
        currentGroup.tools.push(block);
      }
      continue;
    }

    if (block.text.trim().length === 0) {
      continue;
    }

    currentGroup = null;
    if (block.type === "thinking") {
      items.push({ type: "thinking", text: block.text });
    } else {
      items.push({ type: "text", text: block.text });
    }
  }

  return items;
}

export function summarizeToolGroup(tools: ToolBlock[]): ToolGroupSummary {
  const totalCount = tools.length;
  if (totalCount === 0) {
    return {
      title: "已调用 0 个工具",
      status: "ok",
      statusText: "",
      totalCount: 0,
      completedCount: 0,
      runningCount: 0,
      errorCount: 0,
    };
  }

  let runningCount = 0;
  let errorCount = 0;
  let lastRunning: ToolBlock | null = null;
  let durationSum = 0;
  let hasDuration = false;

  for (const t of tools) {
    if (t.status === "running") {
      runningCount++;
      lastRunning = t;
    } else if (t.status === "error") {
      errorCount++;
    }
    if (typeof t.durationMs === "number" && Number.isFinite(t.durationMs) && t.durationMs >= 0) {
      durationSum += t.durationMs;
      hasDuration = true;
    }
  }

  const completedCount = totalCount - runningCount;
  const totalDurationMs = hasDuration ? durationSum : undefined;

  if (runningCount > 0 && lastRunning) {
    const name = lastRunning.toolName || "tool";
    return {
      title: `正在执行 ${name}...`,
      status: "running",
      statusText: totalCount === 1 ? "" : `已完成 ${completedCount}/${totalCount}`,
      totalCount,
      completedCount,
      runningCount,
      errorCount,
      ...(totalDurationMs !== undefined ? { totalDurationMs } : {}),
    };
  }

  if (totalCount === 1) {
    const only = tools[0];
    const name = only.toolName || "tool";
    if (only.status === "error") {
      return {
        title: name,
        status: "error",
        statusText: "失败",
        totalCount,
        completedCount,
        runningCount,
        errorCount,
        ...(totalDurationMs !== undefined ? { totalDurationMs } : {}),
      };
    }
    return {
      title: name,
      status: "ok",
      statusText: totalDurationMs !== undefined ? `成功 (${formatToolDuration(totalDurationMs)})` : "成功",
      totalCount,
      completedCount,
      runningCount,
      errorCount,
      ...(totalDurationMs !== undefined ? { totalDurationMs } : {}),
    };
  }

  const status = resolveToolGroupStatus(tools);

  if (status === "warn") {
    return {
      title: `已调用 ${totalCount} 个工具`,
      status: "warn",
      statusText: `已完成 · 含 ${errorCount} 次重试`,
      totalCount,
      completedCount,
      runningCount,
      errorCount,
      ...(totalDurationMs !== undefined ? { totalDurationMs } : {}),
    };
  }

  if (status === "error") {
    return {
      title: `已调用 ${totalCount} 个工具`,
      status: "error",
      statusText: `${errorCount} 个失败`,
      totalCount,
      completedCount,
      runningCount,
      errorCount,
      ...(totalDurationMs !== undefined ? { totalDurationMs } : {}),
    };
  }

  return {
    title: `已调用 ${totalCount} 个工具`,
    status: "ok",
    statusText: totalDurationMs !== undefined ? formatToolDuration(totalDurationMs) : "全部成功",
    totalCount,
    completedCount,
    runningCount,
    errorCount,
    ...(totalDurationMs !== undefined ? { totalDurationMs } : {}),
  };
}

export const STICK_TO_BOTTOM_THRESHOLD_PX = 48;

export interface ScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

export function isNearBottom(
  metrics: ScrollMetrics,
  thresholdPx: number = STICK_TO_BOTTOM_THRESHOLD_PX
): boolean {
  const distanceToBottom = metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight;
  return distanceToBottom <= thresholdPx;
}

export interface AutoScrollDecisionInput {
  isStickToBottom: boolean;
  hasNewUserMessage: boolean;
  sessionChanged: boolean;
}

export interface AutoScrollDecision {
  shouldScrollToBottom: boolean;
  nextStickToBottom: boolean;
  showScrollToBottomButton: boolean;
}

export function decideAutoScroll(input: AutoScrollDecisionInput): AutoScrollDecision {
  if (input.hasNewUserMessage || input.sessionChanged) {
    return {
      shouldScrollToBottom: true,
      nextStickToBottom: true,
      showScrollToBottomButton: false,
    };
  }
  if (input.isStickToBottom) {
    return {
      shouldScrollToBottom: true,
      nextStickToBottom: true,
      showScrollToBottomButton: false,
    };
  }
  return {
    shouldScrollToBottom: false,
    nextStickToBottom: false,
    showScrollToBottomButton: true,
  };
}
