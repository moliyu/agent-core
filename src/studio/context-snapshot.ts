import path from "node:path";
import type { ProxyNetworkMonitor } from "../bridge/proxy-network-monitor.js";
import type { StudioConsoleErrorEntry } from "./bridge-hub.js";
import type {
  AttachmentRef,
  PickedElementInfo,
  StudioSlotId,
  StudioSlotSnapshot,
  WorkspaceSkill,
} from "./types.js";

export const MAX_STUDIO_CONTEXT_CHARS = 1180;
export const DEFAULT_IDE_SUMMARY_TIMEOUT_MS = 800;

export interface StudioContextBridgeReader {
  getSnapshots(): StudioSlotSnapshot[];
  getRecentConsoleErrors(slotId: StudioSlotId, limit?: number): StudioConsoleErrorEntry[];
  getNetworkMonitor(slotId: StudioSlotId): Pick<ProxyNetworkMonitor, "listEntries">;
  callSlot<T = any>(
    slotId: string,
    method: "eval" | "navigate" | "reload" | "back" | "dispatchClick",
    params?: Record<string, unknown>,
    timeoutMs?: number
  ): Promise<T>;
}

export interface StudioContextSnapshotOptions {
  activeSlot: StudioSlotId;
  bridgeHub: StudioContextBridgeReader;
  pickedElements?: PickedElementInfo[];
  ideSummaryTimeoutMs?: number;
  maxChars?: number;
}

interface IdePageSummary {
  pageName?: string;
  pageId?: string;
  bmName?: string;
}

function truncateText(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  if (maxLen <= 3) return clean.slice(0, maxLen);
  return `${clean.slice(0, maxLen - 3)}...`;
}

function extractUrlPath(rawUrl?: string): string {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return "/";
  try {
    const parsed = new URL(trimmed);
    return `${parsed.pathname || "/"}${parsed.search}${parsed.hash}`;
  } catch {
    return trimmed;
  }
}

async function readIdePageSummary(
  bridgeHub: StudioContextBridgeReader,
  timeoutMs: number
): Promise<IdePageSummary | null> {
  const expr = `(() => {
    try {
      const b = window.__OASIS_UI_EDITOR_BRIDGE__;
      if (!b) return null;
      const page = typeof b.getSession === "function" ? (b.getSession()?.data?.page || {}) : {};
      const rootProps = typeof b.getSnapshot === "function"
        ? (b.getSnapshot()?.data?.serializedNodes?.ROOT?.props || {})
        : {};
      return {
        pageName: typeof page.name === "string" ? page.name.trim() : "",
        pageId: page.id != null ? String(page.id).trim() : "",
        bmName: typeof rootProps.bmName === "string" ? rootProps.bmName.trim() : "",
      };
    } catch {
      return null;
    }
  })()`;

  let timer: NodeJS.Timeout | undefined;
  try {
    const timeoutPromise = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), Math.max(50, timeoutMs));
      timer.unref?.();
    });
    const res = await Promise.race([
      bridgeHub
        .callSlot<IdePageSummary | null>("ide", "eval", { expression: expr }, timeoutMs)
        .catch(() => null),
      timeoutPromise,
    ]);
    if (!res || typeof res !== "object") return null;
    return {
      pageName: typeof res.pageName === "string" ? res.pageName.trim() : undefined,
      pageId: typeof res.pageId === "string" ? res.pageId.trim() : undefined,
      bmName: typeof res.bmName === "string" ? res.bmName.trim() : undefined,
    };
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function clampContextBlock(innerLines: string[], maxChars: number): string {
  const openTag = "<studio_context>\n";
  const closeTag = "\n</studio_context>";
  const inner = innerLines.join("\n");
  const full = `${openTag}${inner}${closeTag}`;
  if (full.length <= maxChars) return full;

  const suffix = "\n...(已截断)";
  const allowedInnerLen = Math.max(0, maxChars - openTag.length - closeTag.length - suffix.length);
  const clipped = inner.slice(0, allowedInnerLen).trimEnd();
  return `${openTag}${clipped}${suffix}${closeTag}`;
}

/**
 * 在发送用户消息给 CLI Runner 前，组装极精简（默认 <= 1180 字符）的当前现场上下文区块。
 * 仅附加到发给 Agent 的 prompt 前面，绝不污染前端聊天显示或持久化消息。
 */
export async function buildStudioContextSnapshot(
  options: StudioContextSnapshotOptions
): Promise<string> {
  const {
    activeSlot,
    bridgeHub,
    pickedElements,
    ideSummaryTimeoutMs = DEFAULT_IDE_SUMMARY_TIMEOUT_MS,
    maxChars = MAX_STUDIO_CONTEXT_CHARS,
  } = options;

  const snapshots = bridgeHub.getSnapshots();
  const slotSnap = snapshots.find((s) => s.slotId === activeSlot);
  const viewLabel = activeSlot === "ide" ? "IDE 画布 (ide)" : "业务/管理端 (app)";
  const currentPath = truncateText(
    extractUrlPath(slotSnap?.currentUrl || slotSnap?.targetUrl),
    140
  );

  let bridgeStatus = slotSnap?.connected ? "已连接" : "未连接";
  if (activeSlot === "ide" && slotSnap?.connected) {
    bridgeStatus += slotSnap.bridgeReady ? "（画布 Bridge 就绪）" : "（画布 Bridge 未就绪）";
  }

  const lines: string[] = [
    `当前激活视图: ${viewLabel}`,
    `当前页面路径: ${currentPath}`,
    `Bridge 状态: ${bridgeStatus}`,
  ];

  // IDE 已连接时，轻量读取当前打开的页面摘要（严格 800ms 超时兜底）
  if (activeSlot === "ide" && slotSnap?.connected) {
    const summary = await readIdePageSummary(bridgeHub, ideSummaryTimeoutMs);
    if (summary) {
      const parts: string[] = [];
      if (summary.pageName) parts.push(`pageName=${truncateText(summary.pageName, 60)}`);
      if (summary.pageId) parts.push(`pageId=${truncateText(summary.pageId, 48)}`);
      if (summary.bmName) parts.push(`bmName=${truncateText(summary.bmName, 48)}`);
      if (parts.length > 0) {
        lines.push(`当前 IDE 页面: ${parts.join(", ")}`);
      }
    }
  }

  // 用户拾取的页面元素（优先置顶，避免被长日志截断）
  if (Array.isArray(pickedElements) && pickedElements.length > 0) {
    lines.push("用户拾取的页面元素:");
    for (const el of pickedElements.slice(0, 6)) {
      const parts: string[] = [];
      const slotTag = el.slotId || activeSlot;
      const title = el.componentName || el.tagName || "element";
      parts.push(`[${slotTag}] ${truncateText(title, 40)}`);
      if (el.nodeId) {
        parts.push(`nodeId=${truncateText(el.nodeId, 48)}`);
      }
      if (el.parentNodeId) {
        const parentDesc = el.parentComponentName
          ? `${truncateText(el.parentComponentName, 30)}(${truncateText(el.parentNodeId, 32)})`
          : truncateText(el.parentNodeId, 32);
        parts.push(`parent=${parentDesc}`);
      }
      if (el.text) {
        parts.push(`text="${truncateText(el.text, 60)}"`);
      }
      if (el.selector) {
        parts.push(`selector=${truncateText(el.selector, 80)}`);
      }
      if (el.rect) {
        parts.push(`rect=(${el.rect.x},${el.rect.y},${el.rect.width}x${el.rect.height})`);
      }
      lines.push(`- ${parts.join(" ")}`);
    }
  }

  // 最近 3 条前端控制台错误
  const consoleErrors = bridgeHub.getRecentConsoleErrors(activeSlot, 3);
  if (consoleErrors.length > 0) {
    lines.push("最近控制台错误:");
    for (const err of consoleErrors) {
      lines.push(`- ${truncateText(err.message, 120)}`);
    }
  }

  // 最近 3 条失败网络请求（status >= 400 或 failed）
  try {
    const monitor = bridgeHub.getNetworkMonitor(activeSlot);
    const entries = monitor.listEntries({ limit: 50 });
    const failed = entries
      .filter((e) => e.failed || (typeof e.status === "number" && e.status >= 400))
      .slice(0, 3);
    if (failed.length > 0) {
      lines.push("最近失败网络请求:");
      for (const req of failed) {
        const reqPath = truncateText(extractUrlPath(req.url), 90);
        const statusPart =
          typeof req.status === "number"
            ? String(req.status)
            : `FAILED${req.errorText ? `(${truncateText(req.errorText, 40)})` : ""}`;
        lines.push(`- ${req.method} ${reqPath} -> ${statusPart}`);
      }
    }
  } catch {
    // 槽位尚未注册网络监控时静默忽略
  }

  lines.push(
    "你正在 Oasis Studio 内嵌工作台运行，右侧已直连上述页面，请直接调用 MCP 工具操作或排查，无需启动外部浏览器。"
  );

  return clampContextBlock(lines, maxChars);
}

export function prependStudioContext(userPrompt: string, contextBlock: string): string {
  const ctx = (contextBlock || "").trim();
  if (!ctx) return userPrompt;
  return `${ctx}\n\n${userPrompt}`;
}

export function appendAttachmentsToPrompt(
  prompt: string,
  attachments?: AttachmentRef[]
): string {
  if (!Array.isArray(attachments) || attachments.length === 0) {
    return prompt;
  }
  const lines = attachments
    .filter((a) => a && typeof a.path === "string" && a.path.trim())
    .map((a) => `[用户附带图片: ${a.path.trim()}]`);
  if (lines.length === 0) return prompt;
  return `${prompt}\n\n${lines.join("\n")}`;
}

export interface ParsedSlashSkillInvocation {
  skillId: string;
  restPrompt: string;
}

export function parseSlashSkillInvocation(prompt: string): ParsedSlashSkillInvocation | null {
  const trimmed = (prompt || "").trim();
  const match = trimmed.match(/^\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,63})(?:\s+([\s\S]*))?$/);
  if (!match) return null;
  return {
    skillId: match[1],
    restPrompt: (match[2] || "").trim(),
  };
}

export function buildInvokedSkillBlock(skill: WorkspaceSkill): string {
  const skillDir = path.dirname(skill.filePath);
  return [
    `<invoked_skill name="${skill.id}" path="${skill.filePath}" dir="${skillDir}">`,
    skill.content.trim(),
    `</invoked_skill>`,
    `用户通过 /${skill.id} 显式触发了上述工作区 Skill，请严格遵循其中的规范与步骤执行任务。`,
  ].join("\n");
}

export function injectInvokedSkillToPrompt(
  userPrompt: string,
  skill: WorkspaceSkill | null
): string {
  if (!skill) return userPrompt;
  const block = buildInvokedSkillBlock(skill);
  return `${block}\n\n${userPrompt}`;
}
