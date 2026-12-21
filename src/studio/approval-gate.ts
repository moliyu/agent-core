import crypto from "node:crypto";
import type { PendingApprovalItem, StudioAgentEvent } from "./types.js";

const HIGH_RISK_CONFIRM_TOOLS = new Set([
  "delete_page",
  "delete_menu",
  "delete_messages",
  "delete_transforms",
  "delete_datasets",
]);

interface PendingRecord {
  item: PendingApprovalItem;
  resolve: (decision: { approved: boolean; reason?: string }) => void;
  timer: NodeJS.Timeout;
}

/**
 * Studio 服务端高危操作二次确认拦截门禁：
 * 当 delete_* 带 confirm=true 或 manage_migration_project action=sync_pending 时挂起工具执行，
 * 向 Web UI 推送 approval_required 事件，待用户点击确认/拒绝后放行或驳回。
 */
export class StudioApprovalGate {
  private pending = new Map<string, PendingRecord>();

  constructor(
    private readonly onEvent: (ev: StudioAgentEvent) => void,
    private readonly timeoutMs = 5 * 60 * 1000
  ) {}

  public requiresApproval(toolName: string, args: Record<string, any>): boolean {
    if (HIGH_RISK_CONFIRM_TOOLS.has(toolName) && args?.confirm === true) {
      return true;
    }
    if (toolName === "manage_migration_project" && args?.action === "sync_pending") {
      return true;
    }
    return false;
  }

  public listPending(): PendingApprovalItem[] {
    return Array.from(this.pending.values()).map((p) => p.item);
  }

  public async requestApproval(
    toolName: string,
    args: Record<string, any>,
    sessionId?: string
  ): Promise<{ approved: boolean; reason?: string }> {
    const approvalId = `apr-${crypto.randomBytes(8).toString("hex")}`;
    const targetSummary = this.summarizeArgs(toolName, args);
    const title = `高危操作确认：${toolName}`;
    const createdAt = Date.now();

    const item: PendingApprovalItem = {
      approvalId,
      toolName,
      title,
      targetSummary,
      payload: args,
      createdAt,
    };

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(approvalId)) return;
        this.pending.delete(approvalId);
        this.onEvent({
          type: "approval_resolved",
          approvalId,
          approved: false,
          reason: "等待用户确认超时，已自动拒绝执行",
        });
        resolve({ approved: false, reason: "等待用户确认超时，已自动拒绝执行" });
      }, this.timeoutMs);

      this.pending.set(approvalId, { item, resolve, timer });
      this.onEvent({
        type: "approval_required",
        sessionId,
        approvalId,
        toolName,
        title,
        targetSummary,
        payload: args,
        createdAt,
      });
    });
  }

  public resolveApproval(
    approvalId: string,
    approved: boolean,
    reason?: string
  ): boolean {
    const record = this.pending.get(approvalId);
    if (!record) return false;
    clearTimeout(record.timer);
    this.pending.delete(approvalId);
    this.onEvent({
      type: "approval_resolved",
      approvalId,
      approved,
      reason,
    });
    record.resolve({ approved, reason });
    return true;
  }

  public abortAll(reason = "会话已中止，高危操作已取消"): void {
    for (const [approvalId, record] of this.pending.entries()) {
      clearTimeout(record.timer);
      this.pending.delete(approvalId);
      this.onEvent({
        type: "approval_resolved",
        approvalId,
        approved: false,
        reason,
      });
      record.resolve({ approved: false, reason });
    }
  }

  private summarizeArgs(toolName: string, args: Record<string, any>): string {
    const parts: string[] = [];
    if (args.pageName) parts.push(`页面: ${args.pageName}`);
    if (args.pageId) parts.push(`pageId: ${args.pageId}`);
    if (args.title) parts.push(`菜单: ${args.title}`);
    if (args.menuId) parts.push(`menuId: ${args.menuId}`);
    if (args.beName) parts.push(`BE: ${args.beName}`);
    if (args.names && Array.isArray(args.names)) parts.push(`names: ${args.names.join(", ")}`);
    if (args.ids && Array.isArray(args.ids)) parts.push(`ids: ${args.ids.join(", ")}`);
    if (args.codes && Array.isArray(args.codes)) parts.push(`codes: ${args.codes.join(", ")}`);
    if (args.messageIds && Array.isArray(args.messageIds)) {
      parts.push(`messageIds: ${args.messageIds.join(", ")}`);
    }
    if (args.action) parts.push(`action: ${args.action}`);
    return parts.length > 0 ? parts.join(" | ") : `${toolName} (${JSON.stringify(args).slice(0, 120)})`;
  }
}
