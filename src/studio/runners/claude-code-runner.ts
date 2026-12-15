import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AgentProbeResult,
  AgentRunRequest,
  AgentRunner,
  StudioAgentEvent,
} from "../types.js";
import {
  createNdjsonLineBuffer,
  probeBinary,
  terminateProcessGroup,
} from "./process-utils.js";

export function createClaudeMcpConfigContent(mcpEndpoint: {
  url: string;
  token: string;
}): Record<string, unknown> {
  return {
    mcpServers: {
      "oasis-editor": {
        type: "http",
        url: mcpEndpoint.url,
        headers: {
          Authorization: `Bearer ${mcpEndpoint.token}`,
        },
      },
    },
  };
}

export function buildClaudeCodeArgs(
  req: AgentRunRequest,
  mcpConfigPath: string
): string[] {
  const args = [
    "-p",
    req.prompt,
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--strict-mcp-config",
    "--mcp-config",
    mcpConfigPath,
  ];

  if (req.permissionProfile === "safe") {
    args.push(
      "--permission-mode",
      "plan",
      "--allowedTools",
      "mcp__oasis-editor__*",
      "--disallowedTools",
      "Bash,Write,Edit"
    );
  } else if (req.permissionProfile === "full-auto") {
    args.push("--permission-mode", "bypassPermissions");
  } else {
    args.push(
      "--permission-mode",
      "acceptEdits",
      "--allowedTools",
      "mcp__oasis-editor__*"
    );
  }

  if (req.model) {
    args.push("--model", req.model);
  }

  if (req.engineSessionId) {
    args.push("--resume", req.engineSessionId);
  }

  return args;
}

export interface ClaudeParseState {
  sessionId: string;
  model?: string;
  engineSessionId?: string;
  seenToolUseIds: Set<string>;
  toolStartTimeById: Map<string, number>;
  sawPartialText: boolean;
}

export function createClaudeParseState(sessionId: string, model?: string): ClaudeParseState {
  return {
    sessionId,
    model,
    seenToolUseIds: new Set(),
    toolStartTimeById: new Map(),
    sawPartialText: false,
  };
}

function summarize(raw: unknown): string {
  if (raw === undefined || raw === null) return "";
  if (typeof raw === "string") return raw.slice(0, 300);
  try {
    const s = JSON.stringify(raw);
    return s.length > 300 ? s.slice(0, 300) + "..." : s;
  } catch {
    return String(raw).slice(0, 300);
  }
}

export function parseClaudeStreamJsonLine(
  line: string,
  state: ClaudeParseState
): StudioAgentEvent[] {
  let obj: any;
  try {
    obj = JSON.parse(line);
  } catch {
    return [];
  }
  if (!obj || typeof obj !== "object") return [];

  const events: StudioAgentEvent[] = [];
  const type = String(obj.type || "");

  if (type === "system" && obj.subtype === "init") {
    const sid = typeof obj.session_id === "string" ? obj.session_id : undefined;
    if (sid) state.engineSessionId = sid;
    events.push({
      type: "session_init",
      sessionId: state.sessionId,
      engineSessionId: sid,
      engine: "claude-code",
      model: typeof obj.model === "string" ? obj.model : state.model,
    });
    return events;
  }

  if (type === "stream_event" && obj.event && typeof obj.event === "object") {
    const ev = obj.event;
    if (ev.type === "content_block_delta" && ev.delta) {
      if (ev.delta.type === "thinking_delta" && typeof ev.delta.thinking === "string") {
        events.push({
          type: "thinking_delta",
          sessionId: state.sessionId,
          text: ev.delta.thinking,
        });
      } else if (ev.delta.type === "text_delta" && typeof ev.delta.text === "string") {
        state.sawPartialText = true;
        events.push({
          type: "text_delta",
          sessionId: state.sessionId,
          text: ev.delta.text,
        });
      }
    }
    return events;
  }

  if (type === "assistant" && Array.isArray(obj.message?.content)) {
    for (const block of obj.message.content) {
      if (block?.type === "tool_use") {
        const callId = String(block.id || `tool-${Date.now()}`);
        if (!state.seenToolUseIds.has(callId)) {
          state.seenToolUseIds.add(callId);
          const startedAt = Date.now();
          state.toolStartTimeById.set(callId, startedAt);
          events.push({
            type: "tool_start",
            sessionId: state.sessionId,
            callId,
            toolName: String(block.name || "tool"),
            args: block.input,
            startedAt,
          });
        }
      } else if (block?.type === "text" && typeof block.text === "string" && !state.sawPartialText) {
        events.push({
          type: "text_delta",
          sessionId: state.sessionId,
          text: block.text,
        });
      }
    }
    return events;
  }

  if (type === "user" && Array.isArray(obj.message?.content)) {
    for (const block of obj.message.content) {
      if (block?.type === "tool_result") {
        const callId = String(block.tool_use_id || "");
        const startedAt = state.toolStartTimeById.get(callId);
        const ok = !block.is_error;
        events.push({
          type: "tool_result",
          sessionId: state.sessionId,
          callId,
          ok,
          durationMs: startedAt ? Date.now() - startedAt : undefined,
          summary: summarize(block.content),
          raw: block.content,
        });
      }
    }
    return events;
  }

  if (type === "result") {
    if (typeof obj.session_id === "string") {
      state.engineSessionId = obj.session_id;
    }
    const isErr = Boolean(obj.is_error) || obj.subtype === "error";
    if (isErr && obj.result) {
      events.push({
        type: "error",
        sessionId: state.sessionId,
        code: "claude_result_error",
        message: String(obj.result),
        recoverable: true,
      });
    }
    events.push({
      type: "turn_complete",
      sessionId: state.sessionId,
      status: isErr ? "error" : "ok",
      durationMs: typeof obj.duration_ms === "number" ? obj.duration_ms : 0,
      usage: obj.usage,
      engineSessionId: state.engineSessionId,
    });
    return events;
  }

  return events;
}

export class ClaudeCodeRunner implements AgentRunner {
  public readonly id = "claude-code" as const;
  public readonly displayName = "Claude Code CLI";

  constructor(private readonly binary = "claude") {}

  public async probe(): Promise<AgentProbeResult> {
    const res = await probeBinary(this.binary, ["--version"]);
    return {
      id: this.id,
      name: this.displayName,
      ...res,
    };
  }

  public async runTurn(
    req: AgentRunRequest,
    onEvent: (event: StudioAgentEvent) => void
  ): Promise<{ engineSessionId?: string }> {
    const startedAt = Date.now();
    const tmpDir = path.join(os.tmpdir(), `oasis-studio-${process.pid}`);
    fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
    const mcpConfigPath = path.join(
      tmpDir,
      `mcp-config-${crypto.randomBytes(6).toString("hex")}.json`
    );
    fs.writeFileSync(
      mcpConfigPath,
      JSON.stringify(createClaudeMcpConfigContent(req.mcpEndpoint), null, 2),
      { mode: 0o600 }
    );

    const cleanup = () => {
      try {
        if (fs.existsSync(mcpConfigPath)) fs.unlinkSync(mcpConfigPath);
      } catch {
        // ignore cleanup error
      }
    };

    const args = buildClaudeCodeArgs(req, mcpConfigPath);
    const parseState = createClaudeParseState(req.sessionId, req.model);

    return new Promise((resolve) => {
      const child = spawn(this.binary, args, {
        cwd: req.cwd,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env },
      });

      let emittedComplete = false;
      let stderrBuf = "";

      const onAbort = () => {
        terminateProcessGroup(child);
      };
      if (req.signal.aborted) {
        onAbort();
      } else {
        req.signal.addEventListener("abort", onAbort, { once: true });
      }

      const lineBuffer = createNdjsonLineBuffer((line) => {
        const events = parseClaudeStreamJsonLine(line, parseState);
        for (const ev of events) {
          if (ev.type === "turn_complete") {
            emittedComplete = true;
            onEvent({
              ...ev,
              durationMs: ev.durationMs || Date.now() - startedAt,
              engineSessionId: parseState.engineSessionId,
            });
          } else {
            onEvent(ev);
          }
        }
      });

      child.stdout.on("data", (chunk: Buffer) => lineBuffer.push(chunk));
      child.stderr.on("data", (chunk: Buffer) => {
        stderrBuf += chunk.toString("utf-8");
        if (stderrBuf.length > 4000) stderrBuf = stderrBuf.slice(-4000);
      });

      child.on("error", (err) => {
        req.signal.removeEventListener("abort", onAbort);
        cleanup();
        onEvent({
          type: "error",
          sessionId: req.sessionId,
          code: "spawn_error",
          message: `无法启动 Claude Code CLI (${this.binary}): ${err.message}`,
          recoverable: true,
        });
        if (!emittedComplete) {
          onEvent({
            type: "turn_complete",
            sessionId: req.sessionId,
            status: "error",
            durationMs: Date.now() - startedAt,
            engineSessionId: parseState.engineSessionId,
          });
        }
        resolve({ engineSessionId: parseState.engineSessionId });
      });

      child.on("close", (code, signal) => {
        req.signal.removeEventListener("abort", onAbort);
        lineBuffer.flush();
        cleanup();

        if (!emittedComplete) {
          const aborted = req.signal.aborted || signal === "SIGINT" || signal === "SIGTERM";
          if (!aborted && code !== 0) {
            onEvent({
              type: "error",
              sessionId: req.sessionId,
              code: `exit_${code ?? "signal"}`,
              message: stderrBuf.trim() || `Claude Code 进程异常退出 (code=${code}, signal=${signal})`,
              recoverable: true,
            });
          }
          onEvent({
            type: "turn_complete",
            sessionId: req.sessionId,
            status: aborted ? "aborted" : code === 0 ? "ok" : "error",
            durationMs: Date.now() - startedAt,
            engineSessionId: parseState.engineSessionId,
          });
        }
        resolve({ engineSessionId: parseState.engineSessionId });
      });
    });
  }
}
