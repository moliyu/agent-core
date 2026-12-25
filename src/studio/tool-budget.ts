export interface StudioToolBudgetConfig {
  dupWarn: number;
  dupBlock: number;
  inspectBeWarn: number;
  inspectBeBlock: number;
  pageFetchFailWarn: number;
  pageFetchFailBlock: number;
  readOnlyWarn: number;
  readOnlyBlock: number;
}

export const DEFAULT_STUDIO_TOOL_BUDGET: StudioToolBudgetConfig = {
  dupWarn: 2,
  dupBlock: 3,
  inspectBeWarn: 8,
  inspectBeBlock: 15,
  pageFetchFailWarn: 3,
  pageFetchFailBlock: 5,
  readOnlyWarn: 25,
  readOnlyBlock: 40,
};

const READ_ONLY_TOOLS = new Set<string>([
  "inspect_ui_tree",
  "get_ui_components",
  "get_component_def",
  "inspect_be",
  "inspect_action",
  "inspect_network",
  "page_fetch",
  "inspect_page",
]);

const EFFECTIVE_WRITE_TOOLS = new Set<string>([
  "apply_ui_tree",
  "edit_ui_tree",
  "batch_edit_ui_tree",
  "save_page",
  "create_prompt",
  "ensure_messages",
  "ensure_transforms",
  "ensure_datasets",
  "sync_table_metadata",
  "ensure_be",
  "ensure_bm",
  "save_action",
  "test_action",
  "mount_menu",
  "delete_page",
  "delete_menu",
  "delete_messages",
  "delete_transforms",
  "delete_datasets",
]);

function parsePositiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.floor(n);
}

export function resolveStudioToolBudgetConfig(
  overrides?: Partial<StudioToolBudgetConfig>
): StudioToolBudgetConfig {
  return {
    dupWarn: overrides?.dupWarn ?? parsePositiveIntEnv("OASIS_STUDIO_DUP_WARN", DEFAULT_STUDIO_TOOL_BUDGET.dupWarn),
    dupBlock: overrides?.dupBlock ?? parsePositiveIntEnv("OASIS_STUDIO_DUP_BLOCK", DEFAULT_STUDIO_TOOL_BUDGET.dupBlock),
    inspectBeWarn:
      overrides?.inspectBeWarn ??
      parsePositiveIntEnv("OASIS_STUDIO_INSPECT_BE_WARN", DEFAULT_STUDIO_TOOL_BUDGET.inspectBeWarn),
    inspectBeBlock:
      overrides?.inspectBeBlock ??
      parsePositiveIntEnv("OASIS_STUDIO_INSPECT_BE_BLOCK", DEFAULT_STUDIO_TOOL_BUDGET.inspectBeBlock),
    pageFetchFailWarn:
      overrides?.pageFetchFailWarn ??
      parsePositiveIntEnv("OASIS_STUDIO_PAGE_FETCH_FAIL_WARN", DEFAULT_STUDIO_TOOL_BUDGET.pageFetchFailWarn),
    pageFetchFailBlock:
      overrides?.pageFetchFailBlock ??
      parsePositiveIntEnv("OASIS_STUDIO_PAGE_FETCH_FAIL_BLOCK", DEFAULT_STUDIO_TOOL_BUDGET.pageFetchFailBlock),
    readOnlyWarn:
      overrides?.readOnlyWarn ??
      parsePositiveIntEnv("OASIS_STUDIO_READONLY_WARN", DEFAULT_STUDIO_TOOL_BUDGET.readOnlyWarn),
    readOnlyBlock:
      overrides?.readOnlyBlock ??
      parsePositiveIntEnv("OASIS_STUDIO_READONLY_BLOCK", DEFAULT_STUDIO_TOOL_BUDGET.readOnlyBlock),
  };
}

export function canonicalizeArgs(value: unknown): string {
  if (value === null || value === undefined) return String(value);
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return "[" + value.map((item) => canonicalizeArgs(item)).join(",") + "]";
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalizeArgs(obj[k])).join(",") + "}";
}

function isPageFetchFailedResult(ok: boolean, result: unknown): boolean {
  if (!ok) return true;
  if (!result || typeof result !== "object") return false;
  const r = result as Record<string, unknown>;
  if (r.ok === false) return true;
  if (typeof r.status === "number" && r.status >= 400) return true;
  if (r.error) return true;
  return false;
}

interface TurnBudgetState {
  inspectBeCount: number;
  readOnlyCount: number;
  consecutivePageFetchFailures: number;
  dupCounts: Map<string, number>;
}

export class StudioTurnBudgetGuard {
  private readonly config: StudioToolBudgetConfig;
  private activeTurnKey: string | null = null;
  private state: TurnBudgetState = this.createEmptyState();

  constructor(overrides?: Partial<StudioToolBudgetConfig>) {
    this.config = resolveStudioToolBudgetConfig(overrides);
  }

  private createEmptyState(): TurnBudgetState {
    return {
      inspectBeCount: 0,
      readOnlyCount: 0,
      consecutivePageFetchFailures: 0,
      dupCounts: new Map<string, number>(),
    };
  }

  private syncTurn(turnId?: string): void {
    const key = turnId || "__default__";
    if (this.activeTurnKey !== key) {
      this.activeTurnKey = key;
      this.state = this.createEmptyState();
    }
  }

  public beforeCall(
    turnId: string | undefined,
    toolName: string,
    args: Record<string, unknown>
  ): { allowed: true; warnings: string[] } | { allowed: false; blockReason: string } {
    this.syncTurn(turnId);

    // 写操作与非只读工具永远不被只读预算拦截
    if (!READ_ONLY_TOOLS.has(toolName)) {
      return { allowed: true, warnings: [] };
    }

    const dupKey = `${toolName}:${canonicalizeArgs(args)}`;
    const nextDupCount = (this.state.dupCounts.get(dupKey) ?? 0) + 1;
    if (nextDupCount >= this.config.dupBlock) {
      return {
        allowed: false,
        blockReason: `[Studio 预算熔断] 本轮已使用相同参数调用 ${toolName} 达到 ${nextDupCount} 次，已拒绝重复调用。请直接复用前次返回结果，停止重复探测并进入页面搭建或收尾回复。`,
      };
    }

    if (toolName === "inspect_be" && this.state.inspectBeCount + 1 >= this.config.inspectBeBlock) {
      return {
        allowed: false,
        blockReason: `[Studio 预算熔断] 本轮 inspect_be 已达到上限（${this.config.inspectBeBlock} 次），已暂停继续遍历。请直接基于已找到的候选 BM/BE 调用 apply_ui_tree 搭建，或向用户汇总当前发现并收尾（写操作不受拦截）。`,
      };
    }

    if (
      toolName === "page_fetch" &&
      this.state.consecutivePageFetchFailures >= this.config.pageFetchFailBlock
    ) {
      return {
        allowed: false,
        blockReason: `[Studio 预算熔断] 本轮 page_fetch 已连续失败 ${this.state.consecutivePageFetchFailures} 次，已熔断。探测 Oasis 元数据与附件配置请改用 inspect_be（经 Bridge 自动鉴权与补齐 /api 前缀），勿用 page_fetch 裸猜 /com/... 路径。`,
      };
    }

    if (this.state.readOnlyCount + 1 >= this.config.readOnlyBlock) {
      return {
        allowed: false,
        blockReason: `[Studio 预算熔断] 本轮只读探测工具已达到上限（${this.config.readOnlyBlock} 次），已熔断多余只读探测。请直接调用 apply_ui_tree / edit_ui_tree / save_page 等写操作（不受限制且执行成功后会刷新探索计数），或向用户收尾回复。`,
      };
    }

    // 通过门禁，正式累加计数
    this.state.dupCounts.set(dupKey, nextDupCount);
    this.state.readOnlyCount += 1;
    if (toolName === "inspect_be") {
      this.state.inspectBeCount += 1;
    }

    const warnings: string[] = [];
    if (nextDupCount >= this.config.dupWarn) {
      warnings.push(
        `[Studio 预算提醒] 本轮已使用相同参数调用过 ${toolName}（第 ${nextDupCount} 次），请直接复用前次结果，避免重复探测。`
      );
    }
    if (toolName === "inspect_be" && this.state.inspectBeCount >= this.config.inspectBeWarn) {
      warnings.push(
        `[Studio 预算提醒] 本轮 inspect_be 已调用 ${this.state.inspectBeCount} 次（上限 ${this.config.inspectBeBlock} 次），请停止逐个遍历 BM，改用 beKeyword / onlyChildBe / listAttachmentReady 或直接基于已有候选进入搭建。`
      );
    }
    if (this.state.readOnlyCount >= this.config.readOnlyWarn) {
      warnings.push(
        `[Studio 预算提醒] 本轮只读探测工具已累计调用 ${this.state.readOnlyCount} 次（上限 ${this.config.readOnlyBlock} 次），请收敛探测并尽快进入搭建或回复。`
      );
    }

    return { allowed: true, warnings };
  }

  public afterCall(
    turnId: string | undefined,
    toolName: string,
    ok: boolean,
    result?: unknown
  ): { blockAfter: false; warnings: string[] } | { blockAfter: true; blockReason: string } {
    this.syncTurn(turnId);

    // 有效写操作成功后刷新本轮探索计数，避免多阶段搭建被误伤
    if (EFFECTIVE_WRITE_TOOLS.has(toolName) && ok) {
      this.state = this.createEmptyState();
      return { blockAfter: false, warnings: [] };
    }

    if (toolName === "page_fetch") {
      if (isPageFetchFailedResult(ok, result)) {
        this.state.consecutivePageFetchFailures += 1;
        if (this.state.consecutivePageFetchFailures >= this.config.pageFetchFailBlock) {
          return {
            blockAfter: true,
            blockReason: `[Studio 预算熔断] page_fetch 已连续失败 ${this.state.consecutivePageFetchFailures} 次（HTTP 401/404 或请求异常），已停止继续盲测。探测 Oasis 元数据/附件配置请改用 inspect_be（经 Bridge 自动鉴权与补齐 /api 前缀），勿用 page_fetch 裸猜 /com/... 路径。`,
          };
        }
        if (this.state.consecutivePageFetchFailures >= this.config.pageFetchFailWarn) {
          return {
            blockAfter: false,
            warnings: [
              `[Studio 预算提醒] page_fetch 已连续失败 ${this.state.consecutivePageFetchFailures} 次，探测 Oasis 元数据/附件配置请改用 inspect_be（经 Bridge 自动鉴权），勿用 page_fetch 裸猜 /com/... 路径。`,
            ],
          };
        }
      } else {
        this.state.consecutivePageFetchFailures = 0;
      }
    }

    return { blockAfter: false, warnings: [] };
  }
}
