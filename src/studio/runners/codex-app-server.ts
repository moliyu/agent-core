import type {
  AgentRunRequest,
  PermissionProfile,
  StudioAgentEvent,
} from "../types.js";
import {
  createNdjsonLineBuffer,
  spawnCli,
  terminateProcessGroup,
} from "./process-utils.js";

export const CODEX_MCP_TOKEN_ENV_VAR = "OASIS_STUDIO_MCP_TOKEN";

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 15_000;
const SHUTDOWN_GRACE_MS = 200;
const INTERRUPT_GRACE_MS = 800;

export type CodexAppServerSandboxMode =
  | "read-only"
  | "workspace-write"
  | "danger-full-access";

export type CodexAppServerApprovalPolicy = "never" | "on-request";

export type CodexAppServerUserInput =
  | { type: "text"; text: string; text_elements: [] }
  | { type: "localImage"; path: string };

export interface CodexAppServerParseState {
  sessionId: string;
  model?: string;
  engineSessionId?: string;
  sessionInitEmitted: boolean;
  textByItemId: Map<string, string>;
  thinkingByItemId: Map<string, string>;
  thinkingStreamedItemIds: Set<string>;
  toolStartTimeById: Map<string, number>;
  lastUsage?: Record<string, unknown>;
  lastErrorMessage?: string;
}

export interface CodexAppServerRunOptions {
  handshakeTimeoutMs?: number;
  clientVersion?: string;
}

export interface CodexAppServerTurnOutcome {
  engineSessionId?: string;
  fallback: boolean;
  fallbackReason?: string;
}

export function createCodexAppServerParseState(
  sessionId: string,
  model?: string
): CodexAppServerParseState {
  return {
    sessionId,
    model,
    sessionInitEmitted: false,
    textByItemId: new Map(),
    thinkingByItemId: new Map(),
    thinkingStreamedItemIds: new Set(),
    toolStartTimeById: new Map(),
  };
}

export function resolveCodexAppServerPolicy(permissionProfile: PermissionProfile): {
  sandbox: CodexAppServerSandboxMode;
  approvalPolicy: CodexAppServerApprovalPolicy;
} {
  if (permissionProfile === "safe") {
    return { sandbox: "read-only", approvalPolicy: "never" };
  }
  if (permissionProfile === "full-auto") {
    return { sandbox: "danger-full-access", approvalPolicy: "on-request" };
  }
  return { sandbox: "workspace-write", approvalPolicy: "on-request" };
}

export function buildCodexAppServerArgs(req: AgentRunRequest): string[] {
  const mcpUrlCfg = `mcp_servers.oasis-studio.url=${JSON.stringify(req.mcpEndpoint.url)}`;
  const mcpBearerCfg = `mcp_servers.oasis-studio.bearer_token_env_var=${JSON.stringify(CODEX_MCP_TOKEN_ENV_VAR)}`;
  return ["app-server", "--stdio", "-c", mcpUrlCfg, "-c", mcpBearerCfg];
}

export function buildCodexAppServerThreadRequest(req: AgentRunRequest): {
  method: "thread/start" | "thread/resume";
  params: Record<string, unknown>;
} {
  const { sandbox, approvalPolicy } = resolveCodexAppServerPolicy(req.permissionProfile);
  const baseParams: Record<string, unknown> = {
    cwd: req.cwd,
    approvalPolicy,
    sandbox,
  };
  if (req.model) {
    baseParams.model = req.model;
  }

  if (req.engineSessionId) {
    return {
      method: "thread/resume",
      params: {
        threadId: req.engineSessionId,
        excludeTurns: true,
        ...baseParams,
      },
    };
  }
  return {
    method: "thread/start",
    params: baseParams,
  };
}

export function buildCodexAppServerTurnInput(
  req: AgentRunRequest
): CodexAppServerUserInput[] {
  const input: CodexAppServerUserInput[] = [
    { type: "text", text: req.prompt, text_elements: [] },
  ];
  if (Array.isArray(req.attachments)) {
    for (const att of req.attachments) {
      const p = typeof att?.path === "string" ? att.path.trim() : "";
      if (p) {
        input.push({ type: "localImage", path: p });
      }
    }
  }
  return input;
}

export function buildCodexAppServerApprovalResponse(
  method: string,
  params: unknown,
  permissionProfile: PermissionProfile
): { result?: Record<string, unknown>; error?: { code: number; message: string } } {
  const allowAutoApprove = permissionProfile !== "safe";
  const p = (params && typeof params === "object" ? params : {}) as Record<string, unknown>;

  switch (method) {
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval":
      return { result: { decision: allowAutoApprove ? "accept" : "decline" } };

    case "execCommandApproval":
    case "applyPatchApproval":
      return {
        result: {
          decision: allowAutoApprove ? "approved" : { denied: { rejection: "safe mode" } },
        },
      };

    case "item/permissions/requestApproval":
      return {
        result: {
          permissions: allowAutoApprove && p.permissions && typeof p.permissions === "object"
            ? p.permissions
            : {},
          scope: "turn",
        },
      };

    case "mcpServer/elicitation/request":
      return {
        result: {
          action: allowAutoApprove ? "accept" : "decline",
          content: null,
          _meta: null,
        },
      };

    case "item/tool/requestUserInput":
      return { result: { answers: {} } };

    default:
      return {
        error: {
          code: -32601,
          message: `Unsupported server request method: ${method}`,
        },
      };
  }
}

function summarizeResult(raw: unknown): string {
  if (raw === undefined || raw === null) return "";
  if (typeof raw === "string") return raw.slice(0, 300);
  try {
    const str = JSON.stringify(raw);
    return str.length > 300 ? str.slice(0, 300) + "..." : str;
  } catch {
    return String(raw).slice(0, 300);
  }
}

function extractReasoningText(item: Record<string, unknown>): string {
  const summaryParts = Array.isArray(item.summary)
    ? item.summary.map((s) => (typeof s === "string" ? s : String((s as any)?.text || ""))).filter(Boolean)
    : [];
  if (summaryParts.length > 0) {
    return summaryParts.join("\n");
  }
  const contentParts = Array.isArray(item.content)
    ? item.content.map((c) => (typeof c === "string" ? c : String((c as any)?.text || ""))).filter(Boolean)
    : [];
  if (contentParts.length > 0) {
    return contentParts.join("\n");
  }
  return typeof item.text === "string" ? item.text : "";
}

function emitSessionInitOnce(
  state: CodexAppServerParseState,
  events: StudioAgentEvent[],
  threadId?: string,
  model?: string
): void {
  if (threadId) state.engineSessionId = threadId;
  if (model) state.model = model;
  if (state.sessionInitEmitted) return;
  state.sessionInitEmitted = true;
  events.push({
    type: "session_init",
    sessionId: state.sessionId,
    engineSessionId: state.engineSessionId,
    engine: "codex",
    model: state.model,
  });
}

export function parseCodexAppServerNotification(
  method: string,
  params: unknown,
  state: CodexAppServerParseState
): StudioAgentEvent[] {
  const p = (params && typeof params === "object" ? params : {}) as Record<string, any>;
  const events: StudioAgentEvent[] = [];

  if (method === "thread/started") {
    const tid = typeof p.thread?.id === "string" ? p.thread.id : undefined;
    emitSessionInitOnce(state, events, tid, undefined);
    return events;
  }

  if (method === "item/agentMessage/delta") {
    const itemId = String(p.itemId || "agent-message");
    const delta = typeof p.delta === "string" ? p.delta : "";
    if (delta) {
      const prev = state.textByItemId.get(itemId) || "";
      state.textByItemId.set(itemId, prev + delta);
      events.push({
        type: "text_delta",
        sessionId: state.sessionId,
        text: delta,
      });
    }
    return events;
  }

  if (
    method === "item/reasoning/summaryTextDelta" ||
    method === "item/reasoning/textDelta"
  ) {
    const itemId = String(p.itemId || "reasoning");
    const delta = typeof p.delta === "string" ? p.delta : "";
    if (delta) {
      state.thinkingStreamedItemIds.add(itemId);
      const prev = state.thinkingByItemId.get(itemId) || "";
      state.thinkingByItemId.set(itemId, prev + delta);
      events.push({
        type: "thinking_delta",
        sessionId: state.sessionId,
        text: delta,
      });
    }
    return events;
  }

  if (method === "item/reasoning/summaryPartAdded") {
    const itemId = String(p.itemId || "reasoning");
    const summaryIndex = typeof p.summaryIndex === "number" ? p.summaryIndex : 0;
    const prev = state.thinkingByItemId.get(itemId) || "";
    if (summaryIndex > 0 && prev && !prev.endsWith("\n")) {
      state.thinkingStreamedItemIds.add(itemId);
      state.thinkingByItemId.set(itemId, prev + "\n");
      events.push({
        type: "thinking_delta",
        sessionId: state.sessionId,
        text: "\n",
      });
    }
    return events;
  }

  if (method === "item/started" || method === "item/completed") {
    const item = p.item;
    if (!item || typeof item !== "object") return events;
    const itemId = String(item.id || `item-${Date.now()}`);
    const itemType = String(item.type || "");

    if (itemType === "agentMessage" && method === "item/completed") {
      const fullText = typeof item.text === "string" ? item.text : "";
      const prev = state.textByItemId.get(itemId) || "";
      if (fullText && fullText.length > prev.length) {
        const delta = fullText.startsWith(prev) ? fullText.slice(prev.length) : fullText;
        state.textByItemId.set(itemId, fullText);
        if (delta) {
          events.push({
            type: "text_delta",
            sessionId: state.sessionId,
            text: delta,
          });
        }
      }
      return events;
    }

    if (itemType === "reasoning" && method === "item/completed") {
      if (!state.thinkingStreamedItemIds.has(itemId)) {
        const fullText = extractReasoningText(item);
        const prev = state.thinkingByItemId.get(itemId) || "";
        if (fullText && fullText.length > prev.length) {
          const delta = fullText.startsWith(prev) ? fullText.slice(prev.length) : fullText;
          state.thinkingByItemId.set(itemId, fullText);
          if (delta) {
            events.push({
              type: "thinking_delta",
              sessionId: state.sessionId,
              text: delta,
            });
          }
        }
      }
      return events;
    }

    if (itemType === "mcpToolCall") {
      const toolName = String(item.tool || item.name || "mcp_tool");
      if (method === "item/started") {
        const startedAt =
          typeof p.startedAtMs === "number"
            ? p.startedAtMs
            : typeof item.startedAtMs === "number"
              ? item.startedAtMs
              : Date.now();
        state.toolStartTimeById.set(itemId, startedAt);
        events.push({
          type: "tool_start",
          sessionId: state.sessionId,
          callId: itemId,
          toolName,
          args: item.arguments,
          startedAt,
        });
      } else {
        const startedAt = state.toolStartTimeById.get(itemId);
        const ok = !item.error && item.status !== "failed";
        const durationMs =
          typeof item.durationMs === "number"
            ? item.durationMs
            : startedAt
              ? Date.now() - startedAt
              : undefined;
        events.push({
          type: "tool_result",
          sessionId: state.sessionId,
          callId: itemId,
          toolName,
          ok,
          durationMs,
          summary: ok ? summarizeResult(item.result) : summarizeResult(item.error),
          raw: ok ? item.result : item.error,
        });
      }
      return events;
    }

    if (itemType === "commandExecution") {
      const cmd = String(item.command || "");
      if (method === "item/started") {
        const startedAt =
          typeof p.startedAtMs === "number"
            ? p.startedAtMs
            : typeof item.startedAtMs === "number"
              ? item.startedAtMs
              : Date.now();
        state.toolStartTimeById.set(itemId, startedAt);
        events.push({
          type: "tool_start",
          sessionId: state.sessionId,
          callId: itemId,
          toolName: "shell",
          args: { command: cmd },
          startedAt,
        });
      } else {
        const startedAt = state.toolStartTimeById.get(itemId);
        const ok =
          item.exitCode === 0 ||
          (item.status === "completed" && (item.exitCode === null || item.exitCode === undefined));
        const durationMs =
          typeof item.durationMs === "number"
            ? item.durationMs
            : startedAt
              ? Date.now() - startedAt
              : undefined;
        events.push({
          type: "tool_result",
          sessionId: state.sessionId,
          callId: itemId,
          toolName: "shell",
          ok,
          durationMs,
          summary: summarizeResult(item.aggregatedOutput || `exit=${item.exitCode}`),
          raw: { exit_code: item.exitCode, output: item.aggregatedOutput },
        });
      }
      return events;
    }

    if (itemType === "fileChange") {
      if (method === "item/started") {
        const startedAt =
          typeof p.startedAtMs === "number"
            ? p.startedAtMs
            : typeof item.startedAtMs === "number"
              ? item.startedAtMs
              : Date.now();
        state.toolStartTimeById.set(itemId, startedAt);
        events.push({
          type: "tool_start",
          sessionId: state.sessionId,
          callId: itemId,
          toolName: "file_change",
          args: { changes: item.changes },
          startedAt,
        });
      } else {
        const startedAt = state.toolStartTimeById.get(itemId);
        const ok = item.status === "completed";
        events.push({
          type: "tool_result",
          sessionId: state.sessionId,
          callId: itemId,
          toolName: "file_change",
          ok,
          durationMs: startedAt ? Date.now() - startedAt : undefined,
          summary: summarizeResult(item.changes),
          raw: item.changes,
        });
      }
      return events;
    }

    if (itemType === "dynamicToolCall") {
      const toolName = String(item.tool || "tool");
      if (method === "item/started") {
        const startedAt =
          typeof p.startedAtMs === "number"
            ? p.startedAtMs
            : typeof item.startedAtMs === "number"
              ? item.startedAtMs
              : Date.now();
        state.toolStartTimeById.set(itemId, startedAt);
        events.push({
          type: "tool_start",
          sessionId: state.sessionId,
          callId: itemId,
          toolName,
          args: item.arguments,
          startedAt,
        });
      } else {
        const startedAt = state.toolStartTimeById.get(itemId);
        const ok = item.success !== false && item.status !== "failed";
        const durationMs =
          typeof item.durationMs === "number"
            ? item.durationMs
            : startedAt
              ? Date.now() - startedAt
              : undefined;
        events.push({
          type: "tool_result",
          sessionId: state.sessionId,
          callId: itemId,
          toolName,
          ok,
          durationMs,
          summary: summarizeResult(item.contentItems),
          raw: item.contentItems,
        });
      }
      return events;
    }

    return events;
  }

  if (method === "thread/tokenUsage/updated") {
    if (p.tokenUsage && typeof p.tokenUsage === "object") {
      state.lastUsage = p.tokenUsage as Record<string, unknown>;
    }
    return events;
  }

  if (method === "error") {
    if (p.willRetry === true) {
      return events;
    }
    const msg =
      typeof p.error?.message === "string"
        ? p.error.message
        : typeof p.message === "string"
          ? p.message
          : "Codex app-server 执行失败";
    state.lastErrorMessage = msg;
    events.push({
      type: "error",
      sessionId: state.sessionId,
      code: "app_server_error",
      message: msg,
      recoverable: true,
    });
    return events;
  }

  if (method === "turn/completed") {
    const turn = p.turn && typeof p.turn === "object" ? p.turn : {};
    const turnStatus = String(turn.status || "completed");
    const status: "ok" | "aborted" | "error" =
      turnStatus === "interrupted"
        ? "aborted"
        : turnStatus === "failed"
          ? "error"
          : "ok";
    if (status === "error") {
      const errMsg =
        typeof turn.error?.message === "string" && turn.error.message
          ? turn.error.message
          : undefined;
      if (errMsg && errMsg !== state.lastErrorMessage) {
        state.lastErrorMessage = errMsg;
        events.push({
          type: "error",
          sessionId: state.sessionId,
          code: "turn_failed",
          message: errMsg,
          recoverable: true,
        });
      }
    }
    events.push({
      type: "turn_complete",
      sessionId: state.sessionId,
      status,
      durationMs: typeof turn.durationMs === "number" ? turn.durationMs : 0,
      usage: state.lastUsage,
      engineSessionId: state.engineSessionId,
    });
    return events;
  }

  return events;
}

export async function runCodexAppServerTurn(
  binary: string,
  req: AgentRunRequest,
  onEvent: (event: StudioAgentEvent) => void,
  options: CodexAppServerRunOptions = {}
): Promise<CodexAppServerTurnOutcome> {
  const startedAt = Date.now();
  const args = buildCodexAppServerArgs(req);
  const parseState = createCodexAppServerParseState(req.sessionId, req.model);
  const handshakeTimeoutMs = options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
  const clientVersion = options.clientVersion ?? "0.3.1";

  return new Promise<CodexAppServerTurnOutcome>((resolve) => {
    const child = spawnCli(binary, args, {
      cwd: req.cwd,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        [CODEX_MCP_TOKEN_ENV_VAR]: req.mcpEndpoint.token,
      },
    });

    let settled = false;
    let emittedComplete = false;
    let hasEmittedContent = false;
    let turnStarted = false;
    let pendingSessionInit: StudioAgentEvent | undefined;
    let activeThreadId: string | undefined = req.engineSessionId;
    let activeTurnId: string | undefined;
    let interruptSent = false;
    let fallbackRequested = false;
    let fallbackReason: string | undefined;
    let stderrBuf = "";
    let nextRequestId = 1;

    let handshakeTimer: NodeJS.Timeout | undefined;
    let shutdownTimer: NodeJS.Timeout | undefined;

    const clearTimers = () => {
      if (handshakeTimer) {
        clearTimeout(handshakeTimer);
        handshakeTimer = undefined;
      }
      if (shutdownTimer) {
        clearTimeout(shutdownTimer);
        shutdownTimer = undefined;
      }
    };

    const finish = (outcome: CodexAppServerTurnOutcome) => {
      if (settled) return;
      settled = true;
      clearTimers();
      req.signal.removeEventListener("abort", onAbort);
      resolve(outcome);
    };

    const sendJsonRpc = (payload: Record<string, unknown>) => {
      if (child.stdin.destroyed || !child.stdin.writable) return;
      try {
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...payload }) + "\n");
      } catch {
        // ignore broken pipe; close handler will clean up
      }
    };

    const shutdownChild = (graceMs = SHUTDOWN_GRACE_MS) => {
      try {
        if (!child.stdin.destroyed) {
          child.stdin.end();
        }
      } catch {
        // ignore
      }
      if (child.exitCode !== null) return;
      if (shutdownTimer) clearTimeout(shutdownTimer);
      shutdownTimer = setTimeout(() => {
        if (child.exitCode === null) {
          terminateProcessGroup(child);
        }
      }, graceMs);
      shutdownTimer.unref();
    };

    const triggerFallback = (reason: string) => {
      if (fallbackRequested || settled) return;
      fallbackRequested = true;
      fallbackReason = reason;
      clearTimers();
      try {
        if (!child.stdin.destroyed) child.stdin.end();
      } catch {
        // ignore
      }
      if (child.exitCode === null) {
        terminateProcessGroup(child);
      }
      finish({
        engineSessionId: parseState.engineSessionId,
        fallback: true,
        fallbackReason: reason,
      });
    };

    const sendInterruptIfPossible = () => {
      if (interruptSent) return;
      if (activeThreadId && activeTurnId && !child.stdin.destroyed && child.stdin.writable) {
        interruptSent = true;
        sendJsonRpc({
          id: nextRequestId++,
          method: "turn/interrupt",
          params: {
            threadId: activeThreadId,
            turnId: activeTurnId,
          },
        });
        if (shutdownTimer) clearTimeout(shutdownTimer);
        shutdownTimer = setTimeout(() => {
          shutdownChild(0);
        }, INTERRUPT_GRACE_MS);
        shutdownTimer.unref();
        return;
      }
      shutdownChild(0);
    };

    const onAbort = () => {
      clearTimers();
      sendInterruptIfPossible();
    };

    const flushPendingSessionInit = () => {
      if (pendingSessionInit && !fallbackRequested) {
        const ev = pendingSessionInit;
        pendingSessionInit = undefined;
        onEvent(ev);
      }
    };

    const emitEvent = (ev: StudioAgentEvent) => {
      if (fallbackRequested) return;
      if (ev.type === "session_init" && !turnStarted && !hasEmittedContent) {
        pendingSessionInit = ev;
        return;
      }
      if (
        ev.type === "text_delta" ||
        ev.type === "thinking_delta" ||
        ev.type === "tool_start" ||
        ev.type === "tool_result"
      ) {
        hasEmittedContent = true;
        flushPendingSessionInit();
      }
      if (ev.type === "turn_complete") {
        flushPendingSessionInit();
        emittedComplete = true;
        onEvent({
          ...ev,
          durationMs: ev.durationMs > 0 ? ev.durationMs : Date.now() - startedAt,
          engineSessionId: parseState.engineSessionId,
        });
      } else {
        onEvent(ev);
      }
    };

    if (req.signal.aborted) {
      onAbort();
    } else {
      req.signal.addEventListener("abort", onAbort, { once: true });
    }

    child.stdin.on("error", () => {
      // ignore EPIPE when old codex binary rejects app-server immediately
    });

    const initReqId = nextRequestId++;
    let threadReqId: number | undefined;
    let turnReqId: number | undefined;

    const handleRpcMessage = (line: string) => {
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object" || fallbackRequested) return;

      // 1. Server-initiated request (has both id and method)
      if (msg.id !== undefined && typeof msg.method === "string") {
        const resp = buildCodexAppServerApprovalResponse(
          msg.method,
          msg.params,
          req.permissionProfile
        );
        if (resp.error) {
          sendJsonRpc({ id: msg.id, error: resp.error });
        } else {
          sendJsonRpc({ id: msg.id, result: resp.result });
        }
        return;
      }

      // 2. Response to one of our requests (has id, no method)
      if (msg.id !== undefined && msg.method === undefined) {
        if (msg.id === initReqId) {
          if (msg.error) {
            triggerFallback(`initialize error: ${msg.error.message || JSON.stringify(msg.error)}`);
            return;
          }
          sendJsonRpc({ method: "initialized" });
          const threadReq = buildCodexAppServerThreadRequest(req);
          threadReqId = nextRequestId++;
          sendJsonRpc({
            id: threadReqId,
            method: threadReq.method,
            params: threadReq.params,
          });
          return;
        }

        if (threadReqId !== undefined && msg.id === threadReqId) {
          if (msg.error) {
            triggerFallback(`thread request error: ${msg.error.message || JSON.stringify(msg.error)}`);
            return;
          }
          const result = msg.result && typeof msg.result === "object" ? msg.result : {};
          const tid =
            typeof result.thread?.id === "string"
              ? result.thread.id
              : req.engineSessionId;
          const resolvedModel =
            typeof result.model === "string" ? result.model : req.model;
          if (!tid) {
            triggerFallback("thread response missing thread.id");
            return;
          }
          activeThreadId = tid;
          const initEvents: StudioAgentEvent[] = [];
          emitSessionInitOnce(parseState, initEvents, tid, resolvedModel);
          for (const ev of initEvents) emitEvent(ev);

          if (req.signal.aborted) {
            shutdownChild(0);
            return;
          }

          turnReqId = nextRequestId++;
          const turnParams: Record<string, unknown> = {
            threadId: tid,
            input: buildCodexAppServerTurnInput(req),
          };
          if (req.model) {
            turnParams.model = req.model;
          }
          sendJsonRpc({
            id: turnReqId,
            method: "turn/start",
            params: turnParams,
          });
          return;
        }

        if (turnReqId !== undefined && msg.id === turnReqId) {
          if (msg.error) {
            if (!hasEmittedContent && !req.signal.aborted) {
              triggerFallback(`turn/start error: ${msg.error.message || JSON.stringify(msg.error)}`);
            } else {
              emitEvent({
                type: "error",
                sessionId: req.sessionId,
                code: "turn_start_error",
                message: String(msg.error.message || "turn/start 失败"),
                recoverable: true,
              });
              shutdownChild();
            }
            return;
          }
          turnStarted = true;
          flushPendingSessionInit();
          if (handshakeTimer) {
            clearTimeout(handshakeTimer);
            handshakeTimer = undefined;
          }
          const turnId = msg.result?.turn?.id;
          if (typeof turnId === "string" && turnId) {
            activeTurnId = turnId;
          }
          if (req.signal.aborted) {
            sendInterruptIfPossible();
          }
          return;
        }
        return;
      }

      // 3. Server notification (method without id)
      if (typeof msg.method === "string") {
        if (msg.method === "turn/started" && typeof msg.params?.turn?.id === "string") {
          activeTurnId = msg.params.turn.id;
        }
        const events = parseCodexAppServerNotification(msg.method, msg.params, parseState);
        for (const ev of events) {
          emitEvent(ev);
        }
        if (msg.method === "turn/completed") {
          shutdownChild();
        }
      }
    };

    const lineBuffer = createNdjsonLineBuffer(handleRpcMessage);

    child.stdout.on("data", (chunk: Buffer) => lineBuffer.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => {
      stderrBuf += chunk.toString("utf-8");
      if (stderrBuf.length > 4000) {
        stderrBuf = stderrBuf.slice(-4000);
      }
    });

    child.on("error", (err) => {
      clearTimers();
      if (fallbackRequested) return;
      emitEvent({
        type: "error",
        sessionId: req.sessionId,
        code: "spawn_error",
        message: `无法启动 Codex CLI (${binary}): ${err.message}`,
        recoverable: true,
      });
      if (!emittedComplete) {
        emitEvent({
          type: "turn_complete",
          sessionId: req.sessionId,
          status: "error",
          durationMs: Date.now() - startedAt,
          engineSessionId: parseState.engineSessionId,
        });
      }
      finish({ engineSessionId: parseState.engineSessionId, fallback: false });
    });

    child.on("close", (code, signal) => {
      clearTimers();
      lineBuffer.flush();

      if (fallbackRequested) {
        finish({
          engineSessionId: parseState.engineSessionId,
          fallback: true,
          fallbackReason,
        });
        return;
      }

      if (!emittedComplete) {
        const aborted = req.signal.aborted || signal === "SIGINT" || signal === "SIGTERM";
        if (!aborted && !turnStarted && !hasEmittedContent) {
          const cleanErr = stderrBuf
            .split(/\r?\n/)
            .filter((l) => !l.startsWith("WARNING:"))
            .join("\n")
            .trim();
          triggerFallback(
            cleanErr || `codex app-server exited before turn start (code=${code}, signal=${signal})`
          );
          return;
        }
        if (!aborted && code !== 0) {
          const cleanErr = stderrBuf
            .split(/\r?\n/)
            .filter((l) => !l.startsWith("WARNING:"))
            .join("\n")
            .trim();
          emitEvent({
            type: "error",
            sessionId: req.sessionId,
            code: `exit_${code ?? "signal"}`,
            message: cleanErr || `Codex app-server 进程异常退出 (code=${code}, signal=${signal})`,
            recoverable: true,
          });
        }
        emitEvent({
          type: "turn_complete",
          sessionId: req.sessionId,
          status: aborted ? "aborted" : code === 0 ? "ok" : "error",
          durationMs: Date.now() - startedAt,
          engineSessionId: parseState.engineSessionId,
        });
      }

      finish({ engineSessionId: parseState.engineSessionId, fallback: false });
    });

    // Handshake timeout: if app-server fails to reach turn/start in time, fall back to exec --json
    handshakeTimer = setTimeout(() => {
      if (!turnStarted && !hasEmittedContent && !req.signal.aborted) {
        triggerFallback(`codex app-server handshake timed out after ${handshakeTimeoutMs}ms`);
      }
    }, handshakeTimeoutMs);
    handshakeTimer.unref();

    // Kick off JSON-RPC initialize handshake
    if (!req.signal.aborted) {
      sendJsonRpc({
        id: initReqId,
        method: "initialize",
        params: {
          clientInfo: {
            name: "oasis-studio",
            title: "Oasis Studio",
            version: clientVersion,
          },
          capabilities: {
            experimentalApi: false,
            requestAttestation: false,
          },
        },
      });
    }
  });
}
