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

/**
 * 解析本机 agy 可执行文件：优先 PATH 中的 `agy`，若未命中则回退检查 `~/.local/bin/agy`。
 */
export function resolveAgyBinary(preferred = "agy"): string {
  if (preferred !== "agy") return preferred;
  const fallback = path.join(os.homedir(), ".local", "bin", "agy");
  if (fs.existsSync(fallback)) {
    return fallback;
  }
  return preferred;
}

/**
 * 为单次 agy 会话生成临时 --settings JSON（不写入用户全局 ~/.gemini 配置）。
 * 注意：agy 1.5.x 的 --settings 仅接受 settings.json 合法键（如 agentMode），
 * 不接受 mcpServers（MCP 服务器由 `agy mcp add` 维护）。
 */
export function createAgySessionSettings(req: AgentRunRequest): Record<string, unknown> {
  const mode =
    req.permissionProfile === "safe"
      ? "plan"
      : req.permissionProfile === "full-auto"
        ? "auto"
        : "accept-edits";

  return {
    agentMode: mode,
  };
}

export function buildAgyArgs(req: AgentRunRequest, settingsPath: string): string[] {
  const args = [
    "-p",
    req.prompt,
    "--output-format",
    "stream-json",
    "--disable-slash-commands",
    "--settings",
    settingsPath,
    "--add-dir",
    req.cwd,
  ];

  if (req.permissionProfile === "safe") {
    args.push("--mode", "plan");
  } else if (req.permissionProfile === "full-auto") {
    args.push("--dangerously-skip-permissions");
  } else {
    args.push("--mode", "accept-edits");
  }

  if (req.model) {
    args.push("--model", req.model);
  }

  if (req.engineSessionId) {
    args.push("--conversation", req.engineSessionId);
  }

  return args;
}

export interface AgyParseState {
  sessionId: string;
  model?: string;
  engineSessionId?: string;
  sawTextDelta: boolean;
  toolStartTimeById: Map<string, number>;
  seenToolStartIds: Set<string>;
}

export function createAgyParseState(sessionId: string, model?: string): AgyParseState {
  return {
    sessionId,
    model,
    sawTextDelta: false,
    toolStartTimeById: new Map(),
    seenToolStartIds: new Set(),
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

export function parseAgyStreamJsonLine(
  line: string,
  state: AgyParseState
): StudioAgentEvent[] {
  let obj: any;
  try {
    obj = JSON.parse(line);
  } catch {
    return [];
  }
  if (!obj || typeof obj !== "object") return [];

  const events: StudioAgentEvent[] = [];
  const evType = String(obj.event || obj.type || "");

  if (evType === "init") {
    const cid =
      typeof obj.conversation_id === "string"
        ? obj.conversation_id
        : typeof obj.init?.conversation_id === "string"
          ? obj.init.conversation_id
          : undefined;
    if (cid) state.engineSessionId = cid;
    const model = typeof obj.init?.model === "string" ? obj.init.model : state.model;
    if (model) state.model = model;
    events.push({
      type: "session_init",
      sessionId: state.sessionId,
      engineSessionId: cid,
      engine: "agy",
      model,
    });
    return events;
  }

  if (evType === "step_update") {
    const su = obj.step_update && typeof obj.step_update === "object" ? obj.step_update : obj;
    const cid = typeof su.conversation_id === "string" ? su.conversation_id : undefined;
    if (cid && !state.engineSessionId) {
      state.engineSessionId = cid;
    }

    const thinkingDelta =
      typeof su.thinking_delta === "string"
        ? su.thinking_delta
        : typeof su.thought_delta === "string"
          ? su.thought_delta
          : "";
    if (thinkingDelta) {
      events.push({
        type: "thinking_delta",
        sessionId: state.sessionId,
        text: thinkingDelta,
      });
    }

    const textDelta = typeof su.text_delta === "string" ? su.text_delta : "";
    if (textDelta) {
      state.sawTextDelta = true;
      events.push({
        type: "text_delta",
        sessionId: state.sessionId,
        text: textDelta,
      });
    }

    // 兼容 agy 工具调用步骤事件（step_type 含 tool 或存在 tool_call/tool_name 字段）
    const stepType = String(su.step_type || "");
    const stepState = String(su.state || "").toUpperCase();
    const toolName =
      typeof su.tool_name === "string"
        ? su.tool_name
        : typeof su.tool_call?.name === "string"
          ? su.tool_call.name
          : typeof su.name === "string" && stepType.includes("tool")
            ? su.name
            : "";

    if (toolName) {
      const callId = String(
        su.tool_call_id || su.call_id || su.id || `agy-step-${su.step_index ?? Date.now()}`
      );
      if (!state.seenToolStartIds.has(callId)) {
        state.seenToolStartIds.add(callId);
        const startedAt = Date.now();
        state.toolStartTimeById.set(callId, startedAt);
        events.push({
          type: "tool_start",
          sessionId: state.sessionId,
          callId,
          toolName,
          args: su.tool_args ?? su.arguments ?? su.tool_call?.arguments ?? su.input,
          startedAt,
        });
      }
      if (stepState === "DONE" || stepState === "ERROR" || stepState === "FAILED") {
        const startedAt = state.toolStartTimeById.get(callId);
        const ok = stepState === "DONE" && !su.error;
        events.push({
          type: "tool_result",
          sessionId: state.sessionId,
          callId,
          toolName,
          ok,
          durationMs:
            typeof su.duration_seconds === "number"
              ? Math.round(su.duration_seconds * 1000)
              : startedAt
                ? Date.now() - startedAt
                : undefined,
          summary: ok
            ? summarize(su.output ?? su.result ?? su.tool_output)
            : summarize(su.error ?? su.output ?? "工具执行失败"),
          raw: ok ? (su.output ?? su.result) : su.error,
        });
      }
    }

    return events;
  }

  if (evType === "result" || "response" in obj) {
    const res = obj.result && typeof obj.result === "object" ? obj.result : obj;
    const cid =
      typeof res.conversation_id === "string"
        ? res.conversation_id
        : typeof obj.conversation_id === "string"
          ? obj.conversation_id
          : undefined;
    if (cid) state.engineSessionId = cid;

    if (!state.sawTextDelta && typeof res.response === "string" && res.response) {
      state.sawTextDelta = true;
      events.push({
        type: "text_delta",
        sessionId: state.sessionId,
        text: res.response,
      });
    }

    const statusUpper = String(res.status || "SUCCESS").toUpperCase();
    const isErr = statusUpper === "ERROR" || statusUpper === "FAILED" || Boolean(res.error);
    if (isErr) {
      const errMsg =
        typeof res.error === "string"
          ? res.error
          : res.error?.message || "Agy 执行失败";
      events.push({
        type: "error",
        sessionId: state.sessionId,
        code: "agy_result_error",
        message: String(errMsg),
        recoverable: true,
      });
    }

    const durationMs =
      typeof res.duration_seconds === "number"
        ? Math.round(res.duration_seconds * 1000)
        : 0;

    events.push({
      type: "turn_complete",
      sessionId: state.sessionId,
      status: isErr ? "error" : "ok",
      durationMs,
      usage: res.usage && typeof res.usage === "object" ? res.usage : undefined,
      engineSessionId: state.engineSessionId,
    });
    return events;
  }

  if (evType === "error") {
    const msg =
      typeof obj.message === "string"
        ? obj.message
        : obj.error?.message || "Agy 执行出错";
    events.push({
      type: "error",
      sessionId: state.sessionId,
      code: "agy_error",
      message: String(msg),
      recoverable: true,
    });
  }

  return events;
}

export class AgyRunner implements AgentRunner {
  public readonly id = "agy" as const;
  public readonly displayName = "Antigravity CLI (Agy)";

  constructor(private readonly binary = "agy") {}

  public async probe(): Promise<AgentProbeResult> {
    let res = await probeBinary(this.binary, ["--version"]);
    if (!res.installed && this.binary === "agy") {
      const fallback = path.join(os.homedir(), ".local", "bin", "agy");
      if (fs.existsSync(fallback)) {
        res = await probeBinary(fallback, ["--version"]);
      }
    }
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
    const tmpDir = path.join(os.tmpdir(), `oasis-studio-agy-${process.pid}`);
    fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
    const settingsPath = path.join(
      tmpDir,
      `agy-settings-${crypto.randomBytes(6).toString("hex")}.json`
    );
    fs.writeFileSync(
      settingsPath,
      JSON.stringify(createAgySessionSettings(req), null, 2),
      { mode: 0o600 }
    );

    const cleanup = () => {
      try {
        if (fs.existsSync(settingsPath)) fs.unlinkSync(settingsPath);
      } catch {
        // ignore
      }
    };

    const bin = resolveAgyBinary(this.binary);
    const args = buildAgyArgs(req, settingsPath);
    const parseState = createAgyParseState(req.sessionId, req.model);

    return new Promise((resolve) => {
      const child = spawn(bin, args, {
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
        const events = parseAgyStreamJsonLine(line, parseState);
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
          message: `无法启动 Agy CLI (${bin}): ${err.message}`,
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
              message: stderrBuf.trim() || `Agy 进程异常退出 (code=${code}, signal=${signal})`,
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
