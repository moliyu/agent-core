import { PageBridge, PageFetchResult } from "./page-bridge.js";
import { BrowserTabSummary } from "./cdp-tabs.js";
import {
  AdminApiFetch,
  buildTzParamsUrl,
  connectAdminApiSession,
  extractRows,
  isBusinessError,
  isUnauthorizedResponse,
  unwrapJsonPayload,
} from "./oasis-admin-client.js";

const TABLE_SYNC_BASE = "/table/sync";
const TZ_TABLE_BASE = "/com/TZTable/TZTable";

const TZ_TABLE_FIELDS = "Id,Name,Desc,DataSource,ActiveFlg";
const TZ_COLUMN_FIELDS =
  "Id,TableId,Name,DataType,Textlen,PrecNum,Scale,NotNull,DefaultValue,Comments,ActiveFlg,SupportI18n,OrderSeq";

const DEFAULT_DATA_SOURCE = "main";
const DEFAULT_POLL_INTERVAL_MS = 500;
const DEFAULT_TIMEOUT_MS = 60_000;

export interface I18nColumnOptIn {
  /** 目标物理表名 */
  tableName: string;
  /** 目标物理列名（如 "NAME"、"COMMENTS"） */
  columnName: string;
}

export interface SyncTableMetadataOptions {
  /** 待反向同步的物理表名列表（必填，防止误触发全库同步） */
  tableNames: string[];
  /** 数据源名称，默认 "main" */
  dataSource?: string;
  /** 轮询间隔（毫秒），默认 500 */
  pollIntervalMs?: number;
  /** 超时时间（毫秒），默认 60000 */
  timeoutMs?: number;
  /** 超时时是否尝试调用 /api/table/sync/cancel/{taskId}，默认 true */
  cancelOnTimeout?: boolean;
  /**
   * 显式开启多语言附表 DDL 的列清单（严禁隐式开启）。
   * 传非空数组时必须同时传 confirmI18nDdl: true。
   */
  enableI18nColumns?: I18nColumnOptIn[];
  /** 显式确认允许对 enableI18nColumns 执行不可回滚的 *_I18N 正向建表/加列 DDL，默认 false */
  confirmI18nDdl?: boolean;
  /** 可选：指定标签页 targetId */
  targetId?: string;
  /** 可选：按 URL 或标题匹配标签页 */
  urlMatch?: string;
  /** Chrome 远程调试端口，默认 9222 */
  port?: number;
  /** 工作区配置的 preview.adminUrl（可选） */
  adminUrl?: string;
  /** 工作区配置的 preview.url（可选） */
  previewUrl?: string;
  /** 工作区配置的 editor.url（优先直连 IDE 标签页） */
  editorUrl?: string;
}

export interface SyncColumnSummary {
  id: string;
  name: string;
  dataType: string;
  textLen?: number;
  precision?: number;
  scale?: number;
  notNull?: string;
  comments?: string;
  supportI18n: string;
}

export interface SyncTableSummary {
  id: string;
  name: string;
  dataSource: string;
  activeFlg: string;
  desc?: string;
  columnCount: number;
  i18nColumnCount: number;
  columns: SyncColumnSummary[];
}

export interface SyncTaskProgress {
  taskId: string;
  status: string;
  progress: number;
  totalCount: number;
  successCount: number;
  failedCount: number;
  currentTable?: string;
  duration?: number;
  errorMessage?: string;
  failedTables?: unknown[];
}

export interface I18nColumnChangeResult {
  tableName: string;
  columnName: string;
  columnId: string;
  status: "enabled" | "already_enabled" | "not_found";
}

export interface SyncTableMetadataResult {
  success: boolean;
  status: "synced" | "failed" | "cancelled" | "timeout" | "need_admin_tab" | "need_login";
  message: string;
  dataSource: string;
  fullRebuild: boolean;
  taskId?: string;
  task?: SyncTaskProgress;
  cancelledOnTimeout?: boolean;
  tables?: SyncTableSummary[];
  i18nChanges?: I18nColumnChangeResult[];
  warnings?: string[];
  targetId?: string;
  targetUrl?: string;
}

export interface TableSyncActionsDeps {
  listTabs?: (port: number) => Promise<BrowserTabSummary[]>;
  openTab?: (port: number, url: string) => Promise<string | void>;
  connectTab?: (port: number, targetId: string) => Promise<PageBridge>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/**
 * TableSyncController 返回标准 ApiResponse（默认 code: "OK"），
 * 与 TzBaseController（默认 code: "0"）不同，需兼容 "OK" 与 "0"。
 */
function isSyncApiError(resp: PageFetchResult): boolean {
  if (!resp.ok) return true;
  const data = unwrapJsonPayload(resp.data);
  if (!data || typeof data !== "object") return false;
  const code = (data as Record<string, unknown>).code;
  if (code === undefined || code === null || code === "") return false;
  const normalized = String(code).trim().toUpperCase();
  return normalized !== "0" && normalized !== "OK";
}

function unwrapApiData(payload: unknown): Record<string, any> {
  const resolved = unwrapJsonPayload(payload);
  if (!resolved || typeof resolved !== "object") return {};
  const obj = resolved as Record<string, any>;
  if (obj.data && typeof obj.data === "object" && !Array.isArray(obj.data)) {
    return obj.data as Record<string, any>;
  }
  return obj;
}

function toOptionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || String(value).trim() === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatFailedTablesSummary(failedTables?: unknown[]): string {
  if (!Array.isArray(failedTables) || failedTables.length === 0) return "";
  const maxItems = 3;
  const parts = failedTables
    .slice(0, maxItems)
    .map((entry) => {
      if (!entry || typeof entry !== "object") return String(entry).trim();
      const obj = entry as Record<string, unknown>;
      const table = String(obj.tableName ?? obj.table ?? "").trim();
      const err = String(obj.errorMessage ?? obj.error ?? obj.message ?? "").trim();
      const clippedErr = err.length > 300 ? `${err.slice(0, 300)}...` : err;
      if (table && clippedErr) return `${table}: ${clippedErr}`;
      return table || clippedErr || JSON.stringify(obj).slice(0, 200);
    })
    .filter(Boolean);
  if (parts.length === 0) return "";
  const suffix = failedTables.length > maxItems ? ` 等 ${failedTables.length} 张表` : "";
  return `失败明细：${parts.join(" | ")}${suffix}`;
}

function normalizeProgress(raw: Record<string, any>, fallbackTaskId: string): SyncTaskProgress {
  return {
    taskId: String(raw.taskId ?? fallbackTaskId).trim() || fallbackTaskId,
    status: String(raw.status ?? "PENDING").trim().toUpperCase(),
    progress: toOptionalNumber(raw.progress) ?? 0,
    totalCount: toOptionalNumber(raw.totalCount) ?? 0,
    successCount: toOptionalNumber(raw.successCount) ?? 0,
    failedCount: toOptionalNumber(raw.failedCount) ?? 0,
    ...(raw.currentTable ? { currentTable: String(raw.currentTable) } : {}),
    ...(toOptionalNumber(raw.duration) !== undefined ? { duration: toOptionalNumber(raw.duration) } : {}),
    ...(raw.errorMessage ? { errorMessage: String(raw.errorMessage) } : {}),
    ...(Array.isArray(raw.failedTables) && raw.failedTables.length > 0
      ? { failedTables: raw.failedTables }
      : {}),
  };
}

async function fetchTableSummary(
  apiFetch: AdminApiFetch,
  tableName: string,
  dataSource: string,
  warnings: string[]
): Promise<SyncTableSummary | null> {
  const tblResp = await apiFetch(
    buildTzParamsUrl(
      `${TZ_TABLE_BASE}/searchList`,
      { "Name-operator": "01", "Name-value": tableName },
      TZ_TABLE_FIELDS,
      20
    ),
    "GET"
  );
  if (isUnauthorizedResponse(tblResp)) {
    throw new Error("UNAUTHORIZED");
  }
  if (isBusinessError(tblResp)) {
    warnings.push(
      `查询表「${tableName}」元数据 TZTable 失败 (HTTP ${tblResp.status}): ${JSON.stringify(tblResp.data).slice(0, 200)}`
    );
    return null;
  }
  const rows = extractRows(tblResp.data);
  const matched =
    rows.find(
      (r) =>
        String(r.Name ?? r.name ?? "").trim() === tableName &&
        String(r.DataSource ?? r.dataSource ?? DEFAULT_DATA_SOURCE).trim() === dataSource
    ) || rows.find((r) => String(r.Name ?? r.name ?? "").trim() === tableName);

  if (!matched) {
    warnings.push(`同步完成但未在 TZTable 中查到表「${tableName}」（数据源 ${dataSource}）。`);
    return null;
  }

  const tableId = String(matched.Id ?? matched.id ?? "").trim();
  const colResp = await apiFetch(
    buildTzParamsUrl(
      `${TZ_TABLE_BASE}/${encodeURIComponent(tableId)}/TZColumn/searchList`,
      {},
      TZ_COLUMN_FIELDS,
      500,
      { OrderSeq: "asc" }
    ),
    "GET"
  );
  if (isUnauthorizedResponse(colResp)) {
    throw new Error("UNAUTHORIZED");
  }
  const columns: SyncColumnSummary[] = [];
  if (isBusinessError(colResp)) {
    warnings.push(
      `查询表「${tableName}」列元数据 TZColumn 失败 (HTTP ${colResp.status}): ${JSON.stringify(colResp.data).slice(0, 200)}`
    );
  } else {
    for (const row of extractRows(colResp.data)) {
      const colId = String(row.Id ?? row.id ?? "").trim();
      const colName = String(row.Name ?? row.name ?? "").trim();
      if (!colName) continue;
      const textLen = toOptionalNumber(row.Textlen ?? row.textlen);
      const precision = toOptionalNumber(row.PrecNum ?? row.precNum);
      const scale = toOptionalNumber(row.Scale ?? row.scale);
      const notNull = String(row.NotNull ?? row.notNull ?? "").trim();
      const comments = String(row.Comments ?? row.comments ?? "").trim();
      const supportI18n = String(row.SupportI18n ?? row.supportI18n ?? "N").trim().toUpperCase() || "N";
      columns.push({
        id: colId,
        name: colName,
        dataType: String(row.DataType ?? row.dataType ?? "").trim(),
        ...(textLen !== undefined ? { textLen } : {}),
        ...(precision !== undefined ? { precision } : {}),
        ...(scale !== undefined ? { scale } : {}),
        ...(notNull ? { notNull } : {}),
        ...(comments ? { comments } : {}),
        supportI18n,
      });
    }
  }

  const desc = String(matched.Desc ?? matched.desc ?? "").trim();
  return {
    id: tableId,
    name: tableName,
    dataSource: String(matched.DataSource ?? matched.dataSource ?? dataSource).trim() || dataSource,
    activeFlg: String(matched.ActiveFlg ?? matched.activeFlg ?? "Y").trim() || "Y",
    ...(desc ? { desc } : {}),
    columnCount: columns.length,
    i18nColumnCount: columns.filter((c) => c.supportI18n === "Y").length,
    columns,
  };
}

async function applyExplicitI18nColumns(
  apiFetch: AdminApiFetch,
  targets: I18nColumnOptIn[],
  tables: SyncTableSummary[],
  warnings: string[]
): Promise<I18nColumnChangeResult[]> {
  const tableByName = new Map(tables.map((t) => [t.name, t]));
  const results: I18nColumnChangeResult[] = [];

  for (const item of targets) {
    const tbl = tableByName.get(item.tableName);
    const col = tbl?.columns.find((c) => c.name === item.columnName);
    if (!tbl || !col) {
      results.push({
        tableName: item.tableName,
        columnName: item.columnName,
        columnId: "",
        status: "not_found",
      });
      warnings.push(
        `未在已同步元数据中找到列「${item.tableName}.${item.columnName}」，无法开启 SupportI18n。`
      );
      continue;
    }
    if (col.supportI18n === "Y") {
      results.push({
        tableName: item.tableName,
        columnName: item.columnName,
        columnId: col.id,
        status: "already_enabled",
      });
      continue;
    }

    const updResp = await apiFetch(
      `${TZ_TABLE_BASE}/${encodeURIComponent(tbl.id)}/TZColumn/updateObj/${encodeURIComponent(col.id)}`,
      "POST",
      {
        dataset: "",
        data: {
          "Id-value": col.id,
          "SupportI18n-value": "Y",
        },
      }
    );
    if (isUnauthorizedResponse(updResp)) {
      throw new Error("UNAUTHORIZED");
    }
    if (isBusinessError(updResp)) {
      throw new Error(
        `开启列「${item.tableName}.${item.columnName}」SupportI18n 失败 (HTTP ${updResp.status}): ${JSON.stringify(updResp.data).slice(0, 300)}`
      );
    }
    col.supportI18n = "Y";
    results.push({
      tableName: item.tableName,
      columnName: item.columnName,
      columnId: col.id,
      status: "enabled",
    });
  }

  return results;
}

/**
 * 反向同步物理表结构到 Oasis 元数据表（TZ_TABLE / TZ_COLUMN / TZ_INDEX / 约束 / 外键）。
 * 封装 POST /api/table/sync/create + 轮询 GET /api/table/sync/progress/{taskId}，
 * 固定 fullRebuild=true（对齐管理端 SyncDatabase.vue 默认值并规避后端增量模式 TZ_INDEX_COLUMN 冲突），
 * 且严禁隐式开启 SupportI18n='Y'。
 */
export async function syncTableMetadata(
  options: SyncTableMetadataOptions,
  deps: TableSyncActionsDeps = {}
): Promise<SyncTableMetadataResult> {
  const tableNames = Array.from(
    new Set((options.tableNames ?? []).map((t) => String(t ?? "").trim()).filter(Boolean))
  );
  if (tableNames.length === 0) {
    throw new Error("sync_table_metadata 需要提供至少一个物理表名 tableNames（禁止空列表触发全库同步）。");
  }

  const dataSource = options.dataSource?.trim() || DEFAULT_DATA_SOURCE;
  // 对齐管理端 SyncDatabase.vue 默认值，规避后端增量模式 TZ_INDEX_COLUMN 唯一键冲突
  const fullRebuild = true;
  const pollIntervalMs =
    options.pollIntervalMs !== undefined && Number.isFinite(options.pollIntervalMs)
      ? Math.max(0, options.pollIntervalMs)
      : DEFAULT_POLL_INTERVAL_MS;
  const timeoutMs =
    options.timeoutMs !== undefined && Number.isFinite(options.timeoutMs)
      ? Math.max(1, options.timeoutMs)
      : DEFAULT_TIMEOUT_MS;
  const cancelOnTimeout = options.cancelOnTimeout !== false;

  const enableI18nColumns = (options.enableI18nColumns ?? [])
    .map((item) => ({
      tableName: String(item.tableName ?? "").trim(),
      columnName: String(item.columnName ?? "").trim(),
    }))
    .filter((item) => item.tableName && item.columnName);
  const confirmI18nDdl = options.confirmI18nDdl === true;

  if (enableI18nColumns.length > 0 && !confirmI18nDdl) {
    throw new Error(
      "开启 TZ_COLUMN.SUPPORT_I18N='Y' 会立即在真实数据库执行不可回滚的 CREATE/ALTER TABLE *_I18N DDL；请显式传入 confirmI18nDdl: true 后再执行。"
    );
  }

  const conn = await connectAdminApiSession(
    {
      ...options,
      needAdminTabMessage:
        "调试 Chrome 中尚未打开已登录的 IDE、管理端或业务应用标签页。请先打开并登录 Oasis IDE（或管理端），完成后再执行物理表元数据同步。",
      needLoginMessage: "当前标签页处于登录页，请先完成登录再执行物理表元数据同步。",
    },
    deps
  );
  if (!conn.ok) {
    return {
      success: false,
      status: conn.status,
      dataSource,
      fullRebuild,
      ...(conn.targetId ? { targetId: conn.targetId } : {}),
      ...(conn.targetUrl ? { targetUrl: conn.targetUrl } : {}),
      message: conn.message,
    };
  }

  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? Date.now;
  const { pageBridge, tab, pageState, apiFetch } = conn;
  const warnings: string[] = [];

  try {
    const createResp = await apiFetch(`${TABLE_SYNC_BASE}/create`, "POST", {
      dataSource,
      fullRebuild,
      tableNames,
    });
    if (isUnauthorizedResponse(createResp)) {
      return {
        success: false,
        status: "need_login",
        dataSource,
        fullRebuild,
        targetId: tab.id,
        targetUrl: pageState.url,
        message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再执行物理表元数据同步。",
      };
    }
    if (isSyncApiError(createResp)) {
      throw new Error(
        `创建表同步任务失败 (HTTP ${createResp.status}): ${JSON.stringify(createResp.data).slice(0, 300)}`
      );
    }

    const createData = unwrapApiData(createResp.data);
    const taskId = String(createData.taskId ?? "").trim();
    if (!taskId) {
      throw new Error(
        `创建表同步任务未返回 taskId: ${JSON.stringify(createResp.data).slice(0, 300)}`
      );
    }

    const startedAt = now();
    let lastProgress: SyncTaskProgress = {
      taskId,
      status: "PENDING",
      progress: 0,
      totalCount: tableNames.length,
      successCount: 0,
      failedCount: 0,
    };

    while (true) {
      const progressResp = await apiFetch(
        `${TABLE_SYNC_BASE}/progress/${encodeURIComponent(taskId)}`,
        "GET"
      );
      if (isUnauthorizedResponse(progressResp)) {
        return {
          success: false,
          status: "need_login",
          dataSource,
          fullRebuild,
          taskId,
          task: lastProgress,
          targetId: tab.id,
          targetUrl: pageState.url,
          message: "轮询表同步进度时登录态已过期（HTTP 401），请重新登录。",
        };
      }
      if (isSyncApiError(progressResp)) {
        throw new Error(
          `查询表同步任务「${taskId}」进度失败 (HTTP ${progressResp.status}): ${JSON.stringify(progressResp.data).slice(0, 300)}`
        );
      }

      lastProgress = normalizeProgress(unwrapApiData(progressResp.data), taskId);

      if (lastProgress.status === "SUCCESS") {
        break;
      }
      if (lastProgress.status === "FAILED") {
        const failedDetail = formatFailedTablesSummary(lastProgress.failedTables);
        const reasonParts: string[] = [];
        if (lastProgress.errorMessage) reasonParts.push(lastProgress.errorMessage);
        if (failedDetail) reasonParts.push(failedDetail);
        const reasonText = reasonParts.join("；") || "请检查失败表清单";
        return {
          success: false,
          status: "failed",
          dataSource,
          fullRebuild,
          taskId,
          task: lastProgress,
          targetId: tab.id,
          targetUrl: pageState.url,
          message: `表同步任务「${taskId}」执行失败：${reasonText}`,
        };
      }
      if (lastProgress.status === "CANCELLED") {
        return {
          success: false,
          status: "cancelled",
          dataSource,
          fullRebuild,
          taskId,
          task: lastProgress,
          targetId: tab.id,
          targetUrl: pageState.url,
          message: `表同步任务「${taskId}」已取消。`,
        };
      }

      if (now() - startedAt >= timeoutMs) {
        let cancelledOnTimeout = false;
        if (cancelOnTimeout) {
          try {
            const cancelResp = await apiFetch(
              `${TABLE_SYNC_BASE}/cancel/${encodeURIComponent(taskId)}`,
              "POST"
            );
            if (!isSyncApiError(cancelResp)) {
              cancelledOnTimeout = Boolean(unwrapApiData(cancelResp.data).cancelled);
            } else {
              warnings.push(
                `同步超时后取消任务失败 (HTTP ${cancelResp.status}): ${JSON.stringify(cancelResp.data).slice(0, 200)}`
              );
            }
          } catch (err) {
            warnings.push(
              `同步超时后取消任务异常：${err instanceof Error ? err.message : String(err)}`
            );
          }
        }
        return {
          success: false,
          status: "timeout",
          dataSource,
          fullRebuild,
          taskId,
          task: lastProgress,
          cancelledOnTimeout,
          ...(warnings.length > 0 ? { warnings } : {}),
          targetId: tab.id,
          targetUrl: pageState.url,
          message: `表同步任务「${taskId}」轮询超时（>${timeoutMs}ms，当前进度 ${lastProgress.progress}%）。`,
        };
      }

      await sleep(pollIntervalMs);
    }

    const tables: SyncTableSummary[] = [];
    for (const tableName of tableNames) {
      const summary = await fetchTableSummary(apiFetch, tableName, dataSource, warnings);
      if (summary) tables.push(summary);
    }

    let i18nChanges: I18nColumnChangeResult[] | undefined;
    if (enableI18nColumns.length > 0 && confirmI18nDdl) {
      i18nChanges = await applyExplicitI18nColumns(apiFetch, enableI18nColumns, tables, warnings);
      for (const tbl of tables) {
        tbl.i18nColumnCount = tbl.columns.filter((c) => c.supportI18n === "Y").length;
      }
    }

    const totalCols = tables.reduce((acc, t) => acc + t.columnCount, 0);
    return {
      success: true,
      status: "synced",
      dataSource,
      fullRebuild,
      taskId,
      task: lastProgress,
      tables,
      ...(i18nChanges ? { i18nChanges } : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
      targetId: tab.id,
      targetUrl: pageState.url,
      message: `已完成 ${tables.length}/${tableNames.length} 张物理表元数据同步（数据源 ${dataSource}，fullRebuild=${fullRebuild}，共 ${totalCols} 列，任务 ${taskId}）。`,
    };
  } catch (err) {
    if (err instanceof Error && err.message === "UNAUTHORIZED") {
      return {
        success: false,
        status: "need_login",
        dataSource,
        fullRebuild,
        targetId: tab.id,
        targetUrl: pageState.url,
        message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再重试。",
      };
    }
    throw err;
  } finally {
    pageBridge.connection.close();
  }
}
