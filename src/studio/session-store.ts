import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveStudioHomeDir } from "./env-store.js";
import { cloneChatBlock } from "./timeline.js";
import type {
  AgentEngineId,
  ChatTurnBlock,
  PersistedChatMessage,
  PersistedToolCall,
  StudioSessionRecord,
  StudioSessionSummary,
} from "./types.js";

export const DEFAULT_SESSION_TITLE = "新会话";
export const MAX_SESSION_TITLE_CHARS = 28;

export interface StudioSessionStoreOptions {
  /** 自定义会话目录（默认 ~/.oasis-studio/sessions 或 $OASIS_STUDIO_HOME/sessions） */
  sessionsDir?: string;
  defaultEngine?: AgentEngineId;
}

export function resolveDefaultSessionsDir(): string {
  return path.join(resolveStudioHomeDir(), "sessions");
}

export function deriveSessionTitleFromText(text: string): string {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return DEFAULT_SESSION_TITLE;
  return clean.length > MAX_SESSION_TITLE_CHARS
    ? clean.slice(0, MAX_SESSION_TITLE_CHARS)
    : clean;
}

function isSafeSessionId(id: string): boolean {
  return /^[a-zA-Z0-9_-]{1,80}$/.test(id);
}

function cloneToolCall(t: PersistedToolCall): PersistedToolCall {
  return {
    callId: String(t.callId || ""),
    toolName: String(t.toolName || ""),
    ...(t.args !== undefined ? { args: t.args } : {}),
    status: t.status === "ok" || t.status === "error" ? t.status : "running",
    startedAt: typeof t.startedAt === "number" ? t.startedAt : Date.now(),
    ...(typeof t.durationMs === "number" ? { durationMs: t.durationMs } : {}),
    ...(typeof t.summary === "string" ? { summary: t.summary } : {}),
  };
}

function cloneMessage(msg: PersistedChatMessage): PersistedChatMessage {
  const blocks: ChatTurnBlock[] = Array.isArray(msg.blocks)
    ? msg.blocks.map(cloneChatBlock).filter((b): b is ChatTurnBlock => b !== null)
    : [];
  return {
    id: String(msg.id || ""),
    role: msg.role === "user" || msg.role === "error" ? msg.role : "assistant",
    text: String(msg.text || ""),
    ...(Array.isArray(msg.pickedElements) && msg.pickedElements.length > 0
      ? { pickedElements: msg.pickedElements.map((el) => ({ ...el, rect: { ...el.rect } })) }
      : {}),
    ...(Array.isArray(msg.attachments) && msg.attachments.length > 0
      ? { attachments: msg.attachments.map((att) => ({ ...att })) }
      : {}),
    ...(typeof msg.thinking === "string" && msg.thinking ? { thinking: msg.thinking } : {}),
    ...(Array.isArray(msg.tools) && msg.tools.length > 0
      ? { tools: msg.tools.map(cloneToolCall) }
      : {}),
    ...(blocks.length > 0 ? { blocks } : {}),
    ...(msg.status ? { status: msg.status } : {}),
    ...(typeof msg.durationMs === "number" ? { durationMs: msg.durationMs } : {}),
    ...(typeof msg.engine === "string" && msg.engine ? { engine: msg.engine } : {}),
    ...(typeof msg.engineLabel === "string" && msg.engineLabel
      ? { engineLabel: msg.engineLabel }
      : {}),
    ...(typeof msg.model === "string" && msg.model ? { model: msg.model } : {}),
    ...(typeof msg.createdAt === "number" ? { createdAt: msg.createdAt } : {}),
  };
}

function cloneSession(s: StudioSessionRecord): StudioSessionRecord {
  return {
    id: s.id,
    title: s.title,
    engine: s.engine,
    ...(s.model ? { model: s.model } : {}),
    ...(s.engineSessionId ? { engineSessionId: s.engineSessionId } : {}),
    ...(s.engineSessionIds && Object.keys(s.engineSessionIds).length > 0
      ? { engineSessionIds: { ...s.engineSessionIds } }
      : {}),
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    messages: s.messages.map(cloneMessage),
  };
}

/**
 * 会话历史持久化存储：每个会话保存为独立 JSON 文件（原子写入），
 * 默认目录 ~/.oasis-studio/sessions/（支持通过 sessionsDir 或 OASIS_STUDIO_HOME 覆写）。
 */
export class StudioSessionStore {
  public readonly sessionsDir: string;
  private readonly defaultEngine: AgentEngineId;
  private sessions = new Map<string, StudioSessionRecord>();

  constructor(options: StudioSessionStoreOptions = {}) {
    this.sessionsDir = options.sessionsDir
      ? path.resolve(options.sessionsDir)
      : resolveDefaultSessionsDir();
    this.defaultEngine = options.defaultEngine || "codex";
    this.loadAllFromDisk();
  }

  private getSessionFilePath(id: string): string {
    if (!isSafeSessionId(id)) {
      throw new Error(`非法的会话 ID: ${id}`);
    }
    return path.join(this.sessionsDir, `${id}.json`);
  }

  private loadAllFromDisk(): void {
    this.sessions.clear();
    if (!fs.existsSync(this.sessionsDir)) return;
    let files: string[];
    try {
      files = fs.readdirSync(this.sessionsDir);
    } catch {
      return;
    }

    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      const fullPath = path.join(this.sessionsDir, file);
      try {
        const raw = fs.readFileSync(fullPath, "utf-8");
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || typeof parsed.id !== "string") continue;
        if (!isSafeSessionId(parsed.id)) continue;

        const messages: PersistedChatMessage[] = Array.isArray(parsed.messages)
          ? parsed.messages
              .filter((m: any) => m && typeof m === "object" && typeof m.id === "string")
              .map((m: any) => cloneMessage(m))
          : [];

        const firstUserMsg = messages.find((m) => m.role === "user" && m.text.trim());
        const rawTitle = typeof parsed.title === "string" ? parsed.title.trim() : "";
        const title =
          rawTitle && rawTitle !== DEFAULT_SESSION_TITLE
            ? rawTitle
            : firstUserMsg
              ? deriveSessionTitleFromText(firstUserMsg.text)
              : DEFAULT_SESSION_TITLE;

        const engine =
          typeof parsed.engine === "string" && parsed.engine.trim()
            ? parsed.engine.trim()
            : this.defaultEngine;

        const engineSessionIds: Record<string, string> = {};
        if (parsed.engineSessionIds && typeof parsed.engineSessionIds === "object") {
          for (const [k, v] of Object.entries(parsed.engineSessionIds)) {
            if (typeof v === "string" && v.trim()) {
              engineSessionIds[k] = v.trim();
            }
          }
        }
        const engineSessionId =
          typeof parsed.engineSessionId === "string" && parsed.engineSessionId.trim()
            ? parsed.engineSessionId.trim()
            : engineSessionIds[engine];
        if (engineSessionId && !engineSessionIds[engine]) {
          engineSessionIds[engine] = engineSessionId;
        }

        const now = Date.now();
        const record: StudioSessionRecord = {
          id: parsed.id,
          title,
          engine,
          ...(typeof parsed.model === "string" && parsed.model.trim()
            ? { model: parsed.model.trim() }
            : {}),
          ...(engineSessionId ? { engineSessionId } : {}),
          ...(Object.keys(engineSessionIds).length > 0 ? { engineSessionIds } : {}),
          createdAt: typeof parsed.createdAt === "number" ? parsed.createdAt : now,
          updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : now,
          messages,
        };
        this.sessions.set(record.id, record);
      } catch {
        // 忽略损坏的单个会话文件，避免阻断 Studio 启动
      }
    }
  }

  private persistSession(record: StudioSessionRecord): void {
    fs.mkdirSync(this.sessionsDir, { recursive: true });
    const targetPath = this.getSessionFilePath(record.id);
    const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString("hex")}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(record, null, 2), "utf-8");
    fs.renameSync(tmpPath, targetPath);
  }

  public listSummaries(): StudioSessionSummary[] {
    return Array.from(this.sessions.values())
      .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt)
      .map((s) => ({
        id: s.id,
        title: s.title,
        engine: s.engine,
        ...(s.model ? { model: s.model } : {}),
        messageCount: s.messages.length,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
      }));
  }

  public getMostRecentSession(): StudioSessionRecord | null {
    const summaries = this.listSummaries();
    if (summaries.length === 0) return null;
    return this.getSession(summaries[0].id);
  }

  public getSession(id: string): StudioSessionRecord | null {
    const found = this.sessions.get(id);
    return found ? cloneSession(found) : null;
  }

  public createSession(options?: {
    id?: string;
    engine?: AgentEngineId;
    model?: string;
    title?: string;
  }): StudioSessionRecord {
    const id =
      options?.id && isSafeSessionId(options.id)
        ? options.id
        : `sess-${crypto.randomBytes(6).toString("hex")}`;
    const now = Date.now();
    const record: StudioSessionRecord = {
      id,
      title: options?.title?.trim() || DEFAULT_SESSION_TITLE,
      engine: options?.engine?.trim() || this.defaultEngine,
      ...(options?.model?.trim() ? { model: options.model.trim() } : {}),
      createdAt: now,
      updatedAt: now,
      messages: [],
    };
    this.sessions.set(id, record);
    this.persistSession(record);
    return cloneSession(record);
  }

  public ensureSession(
    id: string,
    defaults?: { engine?: AgentEngineId; model?: string }
  ): StudioSessionRecord {
    const existing = this.sessions.get(id);
    if (existing) return cloneSession(existing);
    return this.createSession({
      id,
      engine: defaults?.engine,
      model: defaults?.model,
    });
  }

  public updateSessionMeta(
    sessionId: string,
    patch: {
      engine?: AgentEngineId;
      model?: string;
      engineSessionId?: string;
      title?: string;
    }
  ): StudioSessionRecord | null {
    const record = this.sessions.get(sessionId);
    if (!record) return null;

    if (patch.engine !== undefined && patch.engine.trim()) {
      record.engine = patch.engine.trim();
    }
    if (patch.model !== undefined) {
      record.model = patch.model.trim() || undefined;
    }
    if (patch.title !== undefined && patch.title.trim()) {
      record.title = patch.title.trim();
    }
    if (patch.engineSessionId !== undefined && patch.engineSessionId.trim()) {
      const sid = patch.engineSessionId.trim();
      record.engineSessionId = sid;
      if (!record.engineSessionIds) record.engineSessionIds = {};
      record.engineSessionIds[record.engine] = sid;
    }

    record.updatedAt = Date.now();
    this.persistSession(record);
    return cloneSession(record);
  }

  public appendMessage(sessionId: string, msg: PersistedChatMessage): StudioSessionRecord {
    let record = this.sessions.get(sessionId);
    if (!record) {
      this.createSession({ id: sessionId });
      record = this.sessions.get(sessionId)!;
    }
    const normalized = cloneMessage({
      ...msg,
      createdAt: typeof msg.createdAt === "number" ? msg.createdAt : Date.now(),
    });
    record.messages.push(normalized);

    if (
      normalized.role === "user" &&
      normalized.text.trim() &&
      (!record.title || record.title === DEFAULT_SESSION_TITLE)
    ) {
      record.title = deriveSessionTitleFromText(normalized.text);
    }

    record.updatedAt = Date.now();
    this.persistSession(record);
    return cloneSession(record);
  }

  public upsertMessage(sessionId: string, msg: PersistedChatMessage): StudioSessionRecord | null {
    const record = this.sessions.get(sessionId);
    if (!record) return null;
    const normalized = cloneMessage({
      ...msg,
      createdAt: typeof msg.createdAt === "number" ? msg.createdAt : Date.now(),
    });
    const idx = record.messages.findIndex((m) => m.id === normalized.id);
    if (idx >= 0) {
      record.messages[idx] = normalized;
    } else {
      record.messages.push(normalized);
    }
    record.updatedAt = Date.now();
    this.persistSession(record);
    return cloneSession(record);
  }

  public deleteSession(id: string): boolean {
    if (!this.sessions.has(id)) return false;
    this.sessions.delete(id);
    try {
      const filePath = this.getSessionFilePath(id);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch {
      // ignore unlink errors
    }
    return true;
  }
}
