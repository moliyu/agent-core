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
