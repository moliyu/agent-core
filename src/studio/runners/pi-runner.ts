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
 * 解析本机 pi 可执行文件：优先 PATH 中的 `pi`，若未命中则回退检查 `~/.pi/agent/bin/pi`。
 */
export function resolvePiBinary(preferred = "pi"): string {
  if (preferred !== "pi") return preferred;
  const fallback = path.join(os.homedir(), ".pi", "agent", "bin", "pi");
  if (fs.existsSync(fallback)) {
    return fallback;
  }
  return preferred;
}

/**
 * 生成单次会话临时 Pi 扩展脚本，通过官方 `pi.registerMcpServer` API
 * 动态挂载 Studio 内置 Streamable HTTP `/mcp` 端点（令牌通过环境变量传递，不落盘明文）。
 */
export function createPiMcpExtensionSource(): string {
  return [
    "export default function (pi) {",
    "  const url = process.env.OASIS_STUDIO_MCP_URL;",
    "  const token = process.env.OASIS_STUDIO_MCP_TOKEN;",
    '  if (!url || typeof pi?.registerMcpServer !== "function") return;',
    "  try {",
    '    pi.registerMcpServer("oasis-studio", {',
    "      url,",
    "      headers: token ? { Authorization: `Bearer ${token}` } : undefined,",
    '      exposure: "direct",',
    '      description: "Oasis Studio built-in IDE/App browser bridge MCP",',
    "    });",
    "  } catch {",
    "    // 若存在自定义 MCP 扩展或同名配置则静默回退，不阻断对话",
    "  }",
    "}",
    "",
  ].join("\n");
}

export function buildPiArgs(req: AgentRunRequest, mcpExtensionPath?: string): string[] {
  const args = ["-p", "--mode", "json"];

  if (mcpExtensionPath) {
    args.push("-e", mcpExtensionPath);
  }

  if (req.permissionProfile === "safe") {
    // 只读内置工具；Pi 文档约定 --tools 不含 mcp__* 时保留所有 MCP 工具
    args.push("--tools", "read,grep,find,ls");
  }

  if (req.model) {
    args.push("--model", req.model);
  }

  if (req.engineSessionId) {
    args.push("--session-id", req.engineSessionId);
  }

  args.push("--", req.prompt);
  return args;
}

export interface PiParseState {
  sessionId: string;
  model?: string;
  engineSessionId?: string;
  emittedSessionInitWithModel: boolean;
  sawTextDelta: boolean;
  hadError: boolean;
  lastDurationMs?: number;
  lastUsage?: Record<string, unknown>;
  toolStartTimeById: Map<string, number>;
  seenToolStartIds: Set<string>;
}

export function createPiParseState(sessionId: string, model?: string): PiParseState {
  return {
    sessionId,
    model,
    emittedSessionInitWithModel: false,
    sawTextDelta: false,
    hadError: false,
    toolStartTimeById: new Map(),
    seenToolStartIds: new Set(),
  };
}

function summarize(raw: unknown): string {
  if (raw === undefined || raw === null) return "";
  if (typeof raw === "string") return raw.slice(0, 300);
  if (typeof raw === "object" && Array.isArray((raw as any).content)) {
    const texts = (raw as any).content
      .filter((b: any) => b && b.type === "text" && typeof b.text === "string")
      .map((b: any) => b.text)
      .join("\n")
      .trim();
    if (texts) {
      return texts.length > 300 ? texts.slice(0, 300) + "..." : texts;
    }
  }
  try {
    const s = JSON.stringify(raw);
    return s.length > 300 ? s.slice(0, 300) + "..." : s;
  } catch {
    return String(raw).slice(0, 300);
  }
}

export function parsePiJsonLine(line: string, state: PiParseState): StudioAgentEvent[] {
  let obj: any;
  try {
    obj = JSON.parse(line);
  } catch {
    return [];
  }
  if (!obj || typeof obj !== "object") return [];

  const events: StudioAgentEvent[] = [];
  const evType = String(obj.type || "");

  if (evType === "session") {
    const sid = typeof obj.id === "string" && obj.id ? obj.id : undefined;
    if (sid) state.engineSessionId = sid;
    if (state.model) {
      state.emittedSessionInitWithModel = true;
    }
    events.push({
      type: "session_init",
      sessionId: state.sessionId,
      engineSessionId: state.engineSessionId,
      engine: "pi",
      model: state.model,
    });
    return events;
  }

  if (evType === "message_start") {
    const msg = obj.message;
    if (msg && msg.role === "assistant") {
      const resolvedModel =
        typeof msg.model === "string" && msg.model
          ? typeof msg.provider === "string" &&
            msg.provider &&
            !msg.model.startsWith(`${msg.provider}/`)
            ? `${msg.provider}/${msg.model}`
            : msg.model
          : undefined;
      if (resolvedModel && (!state.emittedSessionInitWithModel || state.model !== resolvedModel)) {
        state.model = resolvedModel;
        state.emittedSessionInitWithModel = true;
        events.push({
          type: "session_init",
          sessionId: state.sessionId,
          engineSessionId: state.engineSessionId,
          engine: "pi",
          model: resolvedModel,
        });
      }
    }
    return events;
  }

  if (evType === "message_update") {
    if (obj.usage && typeof obj.usage === "object") {
      state.lastUsage = obj.usage;
    }
    const ae = obj.assistantMessageEvent;
    if (!ae || typeof ae !== "object") return events;

    if (ae.type === "thinking_delta" && typeof ae.delta === "string" && ae.delta) {
      events.push({
        type: "thinking_delta",
        sessionId: state.sessionId,
        text: ae.delta,
      });
    } else if (ae.type === "text_delta" && typeof ae.delta === "string" && ae.delta) {
      state.sawTextDelta = true;
      events.push({
        type: "text_delta",
        sessionId: state.sessionId,
        text: ae.delta,
      });
    } else if (ae.type === "error") {
      state.hadError = true;
      const errMsg =
        typeof ae.error === "string"
          ? ae.error
          : ae.error?.errorMessage || ae.error?.message || ae.reason || "Pi 流式响应异常";
      events.push({
        type: "error",
        sessionId: state.sessionId,
        code: "pi_stream_error",
        message: String(errMsg),
        recoverable: true,
      });
    }
    return events;
  }

  if (evType === "message_end") {
    const msg = obj.message;
    if (msg && msg.role === "assistant") {
      if (msg.usage && typeof msg.usage === "object") {
        state.lastUsage = msg.usage;
      }
      if (typeof msg.durationMs === "number") {
        state.lastDurationMs = msg.durationMs;
      }
      if (!state.sawTextDelta && Array.isArray(msg.content)) {
        const text = msg.content
          .filter((b: any) => b && b.type === "text" && typeof b.text === "string")
          .map((b: any) => b.text)
          .join("");
        if (text) {
          state.sawTextDelta = true;
          events.push({
            type: "text_delta",
            sessionId: state.sessionId,
            text,
          });
        }
      }
      if (msg.stopReason === "error" || msg.errorMessage) {
        state.hadError = true;
        events.push({
          type: "error",
          sessionId: state.sessionId,
          code: "pi_assistant_error",
          message: String(msg.errorMessage || "Pi 模型执行失败"),
          recoverable: true,
        });
      }
    }
    return events;
  }

  if (evType === "tool_execution_start") {
    const callId = String(obj.toolCallId || `pi-tool-${Date.now()}`);
    const toolName = String(obj.toolName || "unknown_tool");
    if (!state.seenToolStartIds.has(callId)) {
      state.seenToolStartIds.add(callId);
      const startedAt = Date.now();
      state.toolStartTimeById.set(callId, startedAt);
      events.push({
        type: "tool_start",
        sessionId: state.sessionId,
        callId,
        toolName,
        args: obj.args,
        startedAt,
      });
    }
    return events;
  }

  if (evType === "tool_execution_end") {
    const callId = String(obj.toolCallId || `pi-tool-${Date.now()}`);
    const toolName = typeof obj.toolName === "string" ? obj.toolName : undefined;
    const startedAt = state.toolStartTimeById.get(callId);
    const ok = !obj.isError;
    events.push({
      type: "tool_result",
      sessionId: state.sessionId,
      callId,
      toolName,
      ok,
      durationMs:
        typeof obj.durationMs === "number"
          ? obj.durationMs
          : startedAt
            ? Date.now() - startedAt
            : undefined,
      summary: summarize(obj.result ?? (ok ? "ok" : "工具执行失败")),
      raw: obj.result,
    });
    return events;
  }

  if (evType === "auto_retry_end" && obj.success === false) {
    state.hadError = true;
    events.push({
      type: "error",
      sessionId: state.sessionId,
      code: "pi_retry_failed",
      message: String(obj.finalError || "Pi 自动重试失败"),
      recoverable: true,
    });
    return events;
  }

  if (evType === "extension_error") {
    events.push({
      type: "error",
      sessionId: state.sessionId,
      code: "pi_extension_error",
      message: String(obj.error || "Pi 扩展执行出错"),
      recoverable: true,
    });
    return events;
  }

  if (evType === "agent_settled") {
    const aborted = Boolean(obj.aborted);
    events.push({
      type: "turn_complete",
      sessionId: state.sessionId,
      status: aborted ? "aborted" : state.hadError ? "error" : "ok",
      durationMs: state.lastDurationMs ?? 0,
      usage: state.lastUsage,
      engineSessionId: state.engineSessionId,
    });
    return events;
  }

  return events;
}

export class PiRunner implements AgentRunner {
  public readonly id = "pi" as const;
  public readonly displayName = "Pi Coding Agent";

  constructor(private readonly binary = "pi") {}

  public async probe(): Promise<AgentProbeResult> {
    let res = await probeBinary(this.binary, ["--version"]);
    if (!res.installed && this.binary === "pi") {
      const fallback = path.join(os.homedir(), ".pi", "agent", "bin", "pi");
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
    const tmpDir = path.join(os.tmpdir(), `oasis-studio-pi-${process.pid}`);
    fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
    const mcpExtPath = path.join(
      tmpDir,
      `pi-mcp-${crypto.randomBytes(6).toString("hex")}.mjs`
    );
    fs.writeFileSync(mcpExtPath, createPiMcpExtensionSource(), { mode: 0o600 });

    const cleanup = () => {
      try {
        if (fs.existsSync(mcpExtPath)) fs.unlinkSync(mcpExtPath);
      } catch {
        // ignore
      }
    };

    const bin = resolvePiBinary(this.binary);
    const args = buildPiArgs(req, mcpExtPath);
    const parseState = createPiParseState(req.sessionId, req.model);

    return new Promise((resolve) => {
      const child = spawn(bin, args, {
        cwd: req.cwd,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          OASIS_STUDIO_MCP_URL: req.mcpEndpoint.url,
          OASIS_STUDIO_MCP_TOKEN: req.mcpEndpoint.token,
        },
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
        const events = parsePiJsonLine(line, parseState);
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
          message: `无法启动 Pi CLI (${bin}): ${err.message}`,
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
              message: stderrBuf.trim() || `Pi 进程异常退出 (code=${code}, signal=${signal})`,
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
