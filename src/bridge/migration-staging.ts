import fs from "node:fs";
import path from "node:path";

export const PENDING_MIGRATION_FILE = ".oasis-pending-migration.json";

export interface PendingMigrationItem {
  /** 规范化后的配置子类型（如 MESSAGE / PROMPT / TRANSFORM / REACT_PAGE / MENU） */
  type: string;
  /** 目标对象的主键 Id */
  configId: string;
  /** 便于向用户展示的可读名称或编码 */
  label?: string;
  /** 产出该条目的写工具名 */
  sourceTool: string;
  /** 最近一次记录或更新的 ISO 时间戳 */
  updatedAt: string;
}

export interface PendingMigrationStoreFile {
  version: 1;
  items: PendingMigrationItem[];
}

export interface DefaultMigrationTarget {
  projectId?: string;
  projectName?: string;
}

export interface StagePendingMigrationInput {
  type: string;
  configId: string;
  label?: string;
  sourceTool: string;
}

export interface StagePendingMigrationSummary {
  staged: boolean;
  isNew?: boolean;
  item?: PendingMigrationItem;
  totalPending: number;
  filePath: string;
  defaultTarget?: DefaultMigrationTarget;
  message: string;
}

export function normalizeMigrationType(raw: string): string {
  const upper = raw.trim().toUpperCase().replace(/[\s-]+/g, "_");
  const aliases: Record<string, string> = {
    MSG: "MESSAGE",
    MESSAGES: "MESSAGE",
    MESSAGE_COLLECTION: "MESSAGE",
    PT: "PROMPT",
    PROMPTS: "PROMPT",
    TRANSFORMS: "TRANSFORM",
    TRANSFORM_COLLECTION: "TRANSFORM",
    REACTPAGE: "REACT_PAGE",
    PAGE2: "REACT_PAGE",
    MENUS: "MENU",
  };
  return aliases[upper] || upper;
}

export function makeMigrationKey(type: string, configId: string): string {
  return `${normalizeMigrationType(type)}::${String(configId || "").trim()}`;
}

export function normalizeDefaultTarget(
  target?: DefaultMigrationTarget
): DefaultMigrationTarget | undefined {
  const projectId = (target?.projectId || "").trim();
  const projectName = (target?.projectName || "").trim();
  if (!projectId && !projectName) return undefined;
  return {
    ...(projectId ? { projectId } : {}),
    ...(projectName ? { projectName } : {}),
  };
}

export function formatDefaultTargetHint(target?: DefaultMigrationTarget): string {
  const normalized = normalizeDefaultTarget(target);
  if (!normalized) return "";
  const label = normalized.projectName
    ? normalized.projectId
      ? `${normalized.projectName}(${normalized.projectId})`
      : normalized.projectName
    : normalized.projectId!;
  return `（默认目标迁移项目：${label}）`;
}

export function getPendingMigrationFilePath(workspaceRoot: string): string {
  return path.join(path.resolve(workspaceRoot), PENDING_MIGRATION_FILE);
}

export function readPendingMigrationItems(workspaceRoot: string): PendingMigrationItem[] {
  const filePath = getPendingMigrationFilePath(workspaceRoot);
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = fs.readFileSync(filePath, "utf-8");
    const parsed = JSON.parse(raw) as Partial<PendingMigrationStoreFile> | PendingMigrationItem[];
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.items)
        ? parsed.items
        : [];
    const dedup = new Map<string, PendingMigrationItem>();
    for (const entry of list) {
      if (!entry || typeof entry !== "object") continue;
      const type = normalizeMigrationType(String(entry.type || ""));
      const configId = String(entry.configId || "").trim();
      if (!type || !configId) continue;
      const label = typeof entry.label === "string" && entry.label.trim() ? entry.label.trim() : undefined;
      const sourceTool =
        typeof entry.sourceTool === "string" && entry.sourceTool.trim()
          ? entry.sourceTool.trim()
          : "unknown";
      const updatedAt =
        typeof entry.updatedAt === "string" && entry.updatedAt.trim()
          ? entry.updatedAt.trim()
          : "";
      dedup.set(`${type}::${configId}`, {
        type,
        configId,
        ...(label ? { label } : {}),
        sourceTool,
        updatedAt,
      });
    }
    return Array.from(dedup.values());
  } catch {
    return [];
  }
}

export function writePendingMigrationItems(
  workspaceRoot: string,
  items: PendingMigrationItem[]
): void {
  const filePath = getPendingMigrationFilePath(workspaceRoot);
  if (items.length === 0) {
    fs.rmSync(filePath, { force: true });
    return;
  }
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const payload: PendingMigrationStoreFile = {
    version: 1,
    items,
  };
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + "\n", "utf-8");
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    fs.rmSync(tmpPath, { force: true });
    throw err;
  }
}

export function stagePendingMigrationItem(
  workspaceRoot: string,
  input: StagePendingMigrationInput,
  options: {
    stage?: boolean;
    defaultTarget?: DefaultMigrationTarget;
    now?: () => string;
  } = {}
): StagePendingMigrationSummary {
  const filePath = getPendingMigrationFilePath(workspaceRoot);
  const defaultTarget = normalizeDefaultTarget(options.defaultTarget);
  const targetHint = formatDefaultTargetHint(defaultTarget);

  const type = normalizeMigrationType(input.type || "");
  const configId = String(input.configId || "").trim();
  const label = typeof input.label === "string" && input.label.trim() ? input.label.trim() : undefined;

  if (!type || !configId) {
    const existing = readPendingMigrationItems(workspaceRoot);
    return {
      staged: false,
      totalPending: existing.length,
      filePath,
      ...(defaultTarget ? { defaultTarget } : {}),
      message: `缺少有效的配置类型或主键 Id，未加入待迁移清单；当前待迁移共 ${existing.length} 项${targetHint}。`,
    };
  }

  if (options.stage === false) {
    const existing = readPendingMigrationItems(workspaceRoot);
    return {
      staged: false,
      totalPending: existing.length,
      filePath,
      ...(defaultTarget ? { defaultTarget } : {}),
      message: `已按 stageForMigration=false 跳过暂存；当前待迁移共 ${existing.length} 项${targetHint}。`,
    };
  }

  try {
    const existing = readPendingMigrationItems(workspaceRoot);
    const key = `${type}::${configId}`;
    const timestamp = options.now ? options.now() : new Date().toISOString();
    const index = existing.findIndex((item) => `${item.type}::${item.configId}` === key);

    let isNew = true;
    let nextItem: PendingMigrationItem;
    if (index >= 0) {
      isNew = false;
      const prev = existing[index];
      nextItem = {
        type,
        configId,
        ...(label || prev.label ? { label: label || prev.label } : {}),
        sourceTool: input.sourceTool,
        updatedAt: timestamp,
      };
      existing[index] = nextItem;
    } else {
      nextItem = {
        type,
        configId,
        ...(label ? { label } : {}),
        sourceTool: input.sourceTool,
        updatedAt: timestamp,
      };
      existing.push(nextItem);
    }

    writePendingMigrationItems(workspaceRoot, existing);

    return {
      staged: true,
      isNew,
      item: nextItem,
      totalPending: existing.length,
      filePath,
      ...(defaultTarget ? { defaultTarget } : {}),
      message: `已${isNew ? "暂存" : "更新"}到本地待迁移清单（${type}:${label || configId}），当前待迁移共 ${existing.length} 项${targetHint}。任务收尾时请先向用户展示清单确认，再调用 manage_migration_project({ action: "sync_pending" }) 批量同步。`,
    };
  } catch (e: any) {
    return {
      staged: false,
      totalPending: 0,
      filePath,
      ...(defaultTarget ? { defaultTarget } : {}),
      message: `本地待迁移暂存失败（主配置已成功）：${e?.message || String(e)}`,
    };
  }
}

export function removePendingMigrationItems(
  workspaceRoot: string,
  matcher: {
    configIds?: string[];
    items?: Array<{ type?: string; configId: string }>;
    filterType?: string;
  }
): {
  removed: PendingMigrationItem[];
  remaining: PendingMigrationItem[];
  filePath: string;
} {
  const filePath = getPendingMigrationFilePath(workspaceRoot);
  const existing = readPendingMigrationItems(workspaceRoot);
  const filterType = matcher.filterType ? normalizeMigrationType(matcher.filterType) : "";

  const configIdSet = new Set(
    (matcher.configIds || []).map((id) => String(id || "").trim()).filter(Boolean)
  );
  const typedKeySet = new Set<string>();
  const untypedIdSet = new Set<string>();
  for (const item of matcher.items || []) {
    const cid = String(item.configId || "").trim();
    if (!cid) continue;
    if (item.type && item.type.trim()) {
      typedKeySet.add(`${normalizeMigrationType(item.type)}::${cid}`);
    } else {
      untypedIdSet.add(cid);
    }
  }

  const removed: PendingMigrationItem[] = [];
  const remaining: PendingMigrationItem[] = [];

  for (const entry of existing) {
    const key = `${entry.type}::${entry.configId}`;
    const matchesByItems = typedKeySet.has(key) || untypedIdSet.has(entry.configId);
    const matchesByConfigIds =
      configIdSet.has(entry.configId) && (!filterType || entry.type === filterType);
    if (matchesByItems || matchesByConfigIds) {
      removed.push(entry);
    } else {
      remaining.push(entry);
    }
  }

  if (removed.length > 0) {
    writePendingMigrationItems(workspaceRoot, remaining);
  }

  return { removed, remaining, filePath };
}

export function clearPendingMigrationItems(
  workspaceRoot: string,
  filterType?: string
): {
  removed: PendingMigrationItem[];
  remaining: PendingMigrationItem[];
  filePath: string;
} {
  const filePath = getPendingMigrationFilePath(workspaceRoot);
  const existing = readPendingMigrationItems(workspaceRoot);
  const normalizedFilter = filterType ? normalizeMigrationType(filterType) : "";

  if (!normalizedFilter) {
    if (existing.length > 0 || fs.existsSync(filePath)) {
      writePendingMigrationItems(workspaceRoot, []);
    }
    return { removed: existing, remaining: [], filePath };
  }

  const removed: PendingMigrationItem[] = [];
  const remaining: PendingMigrationItem[] = [];
  for (const entry of existing) {
    if (entry.type === normalizedFilter) {
      removed.push(entry);
    } else {
      remaining.push(entry);
    }
  }
  if (removed.length > 0) {
    writePendingMigrationItems(workspaceRoot, remaining);
  }
  return { removed, remaining, filePath };
}
