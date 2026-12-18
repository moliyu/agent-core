import type {
  AgentProbeResult,
  AgentRunRequest,
  AgentRunner,
  StudioAgentEvent,
} from "../types.js";
import {
  CODEX_MCP_TOKEN_ENV_VAR,
  runCodexAppServerTurn,
} from "./codex-app-server.js";
import {
  createNdjsonLineBuffer,
  probeBinary,
  spawnCli,
  terminateProcessGroup,
} from "./process-utils.js";

const MCP_TOKEN_ENV_VAR = CODEX_MCP_TOKEN_ENV_VAR;

export function buildCodexArgs(req: AgentRunRequest): string[] {
  // 使用独立命名空间 oasis-studio，避免与用户 ~/.codex/config.toml 中已有的 stdio oasis-editor 冲突
  const mcpUrlCfg = `mcp_servers.oasis-studio.url=${JSON.stringify(req.mcpEndpoint.url)}`;
  const mcpBearerCfg = `mcp_servers.oasis-studio.bearer_token_env_var=${JSON.stringify(MCP_TOKEN_ENV_VAR)}`;

  const sandboxMode =
    req.permissionProfile === "safe"
      ? "read-only"
      : req.permissionProfile === "full-auto"
        ? "danger-full-access"
        : "workspace-write";

  const imagePaths = Array.isArray(req.attachments)
    ? req.attachments
        .map((att) => (typeof att?.path === "string" ? att.path.trim() : ""))
        .filter((p) => p.length > 0)
    : [];

  if (req.engineSessionId) {
    const args = [
      "exec",
      "resume",
      req.engineSessionId,
      req.prompt,
      "--json",
      "--skip-git-repo-check",
    ];
    if (req.permissionProfile === "safe") {
      // 只读模式保留 read-only 沙箱
      args.push("-c", `sandbox_mode=${JSON.stringify(sandboxMode)}`);
    } else {
      // codex-cli 0.172+ 中 exec resume 不支持 --approve-for-me，且 approval_policy="never" 会直接拒绝所有需审批的 MCP 工具；
      // 必须使用 --dangerously-bypass-approvals-and-sandbox 放行后续轮次 MCP 调用（高危删除仍由 StudioApprovalGate 拦截）
      args.push("--dangerously-bypass-approvals-and-sandbox");
    }
    args.push("-c", mcpUrlCfg, "-c", mcpBearerCfg);
    if (req.model) {
      args.push("-m", req.model);
    }
    for (const imgPath of imagePaths) {
      args.push("--image", imgPath);
    }
    return args;
  }

  const args = [
    "exec",
    "--json",
    "--skip-git-repo-check",
    "--cd",
    req.cwd,
  ];
  if (req.permissionProfile === "safe") {
    args.push("-s", "read-only");
  } else if (req.permissionProfile === "full-auto") {
    args.push("--dangerously-bypass-approvals-and-sandbox");
  } else {
    // codex-cli 0.172+ 中 --approve-for-me 内置 workspace-write 沙箱（与 -s 互斥）并自动审批放行 MCP 工具
    args.push("--approve-for-me");
  }
  args.push("-c", mcpUrlCfg, "-c", mcpBearerCfg);
  if (req.model) {
    args.push("-m", req.model);
  }
  for (const imgPath of imagePaths) {
    args.push("--image", imgPath);
  }
  args.push(req.prompt);
  return args;
}

export interface CodexParseState {
  sessionId: string;
  model?: string;
  engineSessionId?: string;
  textByItemId: Map<string, string>;
  thinkingByItemId: Map<string, string>;
  toolStartTimeById: Map<string, number>;
}

export function createCodexParseState(sessionId: string, model?: string): CodexParseState {
  return {
    sessionId,
    model,
    textByItemId: new Map(),
    thinkingByItemId: new Map(),
    toolStartTimeById: new Map(),
  };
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

export function parseCodexJsonLine(
  line: string,
  state: CodexParseState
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

  if (type === "thread.started") {
    const tid = typeof obj.thread_id === "string" ? obj.thread_id : undefined;
    if (tid) state.engineSessionId = tid;
    events.push({
      type: "session_init",
      sessionId: state.sessionId,
      engineSessionId: tid,
      engine: "codex",
      model: state.model,
    });
    return events;
  }

  if (type === "item.started" || type === "item.updated" || type === "item.completed") {
    const item = obj.item;
    if (!item || typeof item !== "object") return [];
    const itemId = String(item.id || `item-${Date.now()}`);
    const itemType = String(item.type || "");

    if (itemType === "reasoning") {
      const fullText =
        typeof item.text === "string"
          ? item.text
          : Array.isArray(item.summary)
            ? item.summary.map((s: any) => (typeof s === "string" ? s : s?.text || "")).join("\n")
            : "";
      const prev = state.thinkingByItemId.get(itemId) || "";
      if (fullText && fullText.length > prev.length) {
        const delta = fullText.startsWith(prev) ? fullText.slice(prev.length) : fullText;
        state.thinkingByItemId.set(itemId, fullText);
        if (delta) {
          events.push({ type: "thinking_delta", sessionId: state.sessionId, text: delta });
        }
      }
      return events;
    }

    if (itemType === "agent_message") {
      const fullText =
        typeof item.text === "string"
          ? item.text
          : Array.isArray(item.content)
            ? item.content.map((c: any) => c?.text || "").join("")
            : "";
      const prev = state.textByItemId.get(itemId) || "";
      if (fullText && fullText.length > prev.length) {
        const delta = fullText.startsWith(prev) ? fullText.slice(prev.length) : fullText;
        state.textByItemId.set(itemId, fullText);
        if (delta) {
          events.push({ type: "text_delta", sessionId: state.sessionId, text: delta });
        }
      }
      return events;
    }

    if (itemType === "mcp_tool_call") {
      const toolName = String(item.tool || item.name || "mcp_tool");
      if (type === "item.started") {
        const startedAt = Date.now();
        state.toolStartTimeById.set(itemId, startedAt);
        events.push({
          type: "tool_start",
          sessionId: state.sessionId,
          callId: itemId,
          toolName,
          args: item.arguments ?? item.input,
          startedAt,
        });
      } else if (type === "item.completed") {
        const startedAt = state.toolStartTimeById.get(itemId);
        const ok = !item.error && item.status !== "failed";
        events.push({
          type: "tool_result",
          sessionId: state.sessionId,
          callId: itemId,
          toolName,
          ok,
          durationMs: startedAt ? Date.now() - startedAt : undefined,
          summary: ok ? summarizeResult(item.result) : summarizeResult(item.error),
          raw: ok ? item.result : item.error,
        });
      }
      return events;
    }

    if (itemType === "command_execution") {
      const cmd = String(item.command || "");
      if (type === "item.started") {
        const startedAt = Date.now();
        state.toolStartTimeById.set(itemId, startedAt);
        events.push({
          type: "tool_start",
          sessionId: state.sessionId,
          callId: itemId,
          toolName: "shell",
          args: { command: cmd },
          startedAt,
        });
      } else if (type === "item.completed") {
        const startedAt = state.toolStartTimeById.get(itemId);
        const ok = item.exit_code === 0 || item.status === "completed";
        events.push({
          type: "tool_result",
          sessionId: state.sessionId,
          callId: itemId,
          toolName: "shell",
          ok,
          durationMs: startedAt ? Date.now() - startedAt : undefined,
          summary: summarizeResult(item.aggregated_output || `exit=${item.exit_code}`),
          raw: { exit_code: item.exit_code, output: item.aggregated_output },
        });
      }
      return events;
    }

    return events;
  }

  if (type === "turn.completed") {
    events.push({
      type: "turn_complete",
      sessionId: state.sessionId,
      status: "ok",
      durationMs: 0,
      usage: obj.usage,
      engineSessionId: state.engineSessionId,
    });
    return events;
  }

  if (type === "turn.failed" || type === "error") {
    const msg =
      obj.error?.message ||
      (typeof obj.message === "string" ? obj.message : "") ||
      "Codex 执行失败";
    events.push({
      type: "error",
      sessionId: state.sessionId,
      code: type,
      message: String(msg),
      recoverable: true,
    });
    return events;
  }

  return events;
}

export interface CodexRunnerOptions {
  transport?: "app-server" | "exec";
  handshakeTimeoutMs?: number;
}

export class CodexRunner implements AgentRunner {
  public readonly id = "codex" as const;
  public readonly displayName = "Codex CLI";

  constructor(
    private readonly binary = "codex",
    private readonly options: CodexRunnerOptions = {}
  ) {}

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
    if (this.options.transport !== "exec") {
      const appResult = await runCodexAppServerTurn(this.binary, req, onEvent, {
        handshakeTimeoutMs: this.options.handshakeTimeoutMs,
      });
      if (!appResult.fallback || req.signal.aborted) {
        return { engineSessionId: appResult.engineSessionId };
      }
    }

    return this.runExecTurn(req, onEvent);
  }

  private async runExecTurn(
    req: AgentRunRequest,
    onEvent: (event: StudioAgentEvent) => void
  ): Promise<{ engineSessionId?: string }> {
    const startedAt = Date.now();
    const args = buildCodexArgs(req);
    const parseState = createCodexParseState(req.sessionId, req.model);

    return new Promise((resolve) => {
      const child = spawnCli(this.binary, args, {
        cwd: req.cwd,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          [MCP_TOKEN_ENV_VAR]: req.mcpEndpoint.token,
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
        const events = parseCodexJsonLine(line, parseState);
        for (const ev of events) {
          if (ev.type === "turn_complete") {
            emittedComplete = true;
            onEvent({
              ...ev,
              durationMs: Date.now() - startedAt,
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
        if (stderrBuf.length > 4000) {
          stderrBuf = stderrBuf.slice(-4000);
        }
      });

      child.on("error", (err) => {
        req.signal.removeEventListener("abort", onAbort);
        onEvent({
          type: "error",
          sessionId: req.sessionId,
          code: "spawn_error",
          message: `无法启动 Codex CLI (${this.binary}): ${err.message}`,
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

        if (!emittedComplete) {
          const aborted = req.signal.aborted || signal === "SIGINT" || signal === "SIGTERM";
          if (!aborted && code !== 0) {
            const cleanErr = stderrBuf
              .split(/\r?\n/)
              .filter((l) => !l.startsWith("WARNING:"))
              .join("\n")
              .trim();
            onEvent({
              type: "error",
              sessionId: req.sessionId,
              code: `exit_${code ?? "signal"}`,
              message: cleanErr || `Codex 进程异常退出 (code=${code}, signal=${signal})`,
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
