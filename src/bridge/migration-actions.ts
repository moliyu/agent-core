import { OasisAgentCore } from "../index.js";
import { PageBridge, PageFetchResult } from "./page-bridge.js";
import { findMatchingBrowserTab, isBlankTabUrl, BrowserTabSummary } from "../tools/oasis-editor-tools.js";
import { isHashRoutedAppUrl } from "./menu-actions.js";
import {
  clearPendingMigrationItems,
  DefaultMigrationTarget,
  formatDefaultTargetHint,
  getPendingMigrationFilePath,
  normalizeDefaultTarget,
  normalizeMigrationType,
  PendingMigrationItem,
  readPendingMigrationItems,
  removePendingMigrationItems,
} from "./migration-staging.js";

const MIGRATION_PROJECT_BASE = "/com/TZMigration/TZMigrationProject";

export type ManageMigrationAction =
  | "list_pending"
  | "remove_pending"
  | "clear_pending"
  | "sync_pending";

/** Oasis 平台迁移项目配置子类型（MIGRATION_CONFIG_SUB_TYPE） */
export type MigrationConfigType =
  | "MESSAGE"
  | "PROMPT"
  | "TRANSFORM"
  | "REACT_PAGE"
  | "MENU"
  | "BM"
  | "BE"
  | "LINK"
  | "DISPLAY_FRAME"
  | "PAGE"
  | "BS_SERVICE"
  | "COMPONENT"
  | "ROLE"
  | "PERMISSION"
  | "LICENSE"
  | "SYS_PARAM"
  | "FILTER"
  | "IMPORT_TEMPLATE"
  | "FLOW"
  | "REACT_COMPONENT"
  | "STATE_MODEL"
  | "RULE_ENGINE"
  | "APP_CLASS"
  | "WORK_FLOW"
  | "APP"
  | (string & {});

export interface MigrationConfigItemInput {
  /** 配置子类型（如 MESSAGE / PROMPT / TRANSFORM / REACT_PAGE / MENU 等） */
  type: MigrationConfigType;
  /** 目标对象的主键 Id（如消息集合 Id、Prompt Id、转换值集合 Id、2.0 页面 Id、菜单节点 Id） */
  configId: string;
  /** 可选：便于汇报的可读名称或编码 */
  label?: string;
}

export interface ManageMigrationProjectOptions {
  /** 可选：本地待迁移清单动作（list_pending / remove_pending / clear_pending / sync_pending） */
  action?: ManageMigrationAction;
  /** 可选：设为 true 时等同于 action: "sync_pending"，将本地待迁移清单批量同步到目标迁移项目 */
  usePending?: boolean;
  /** 可选：action="remove_pending" 时指定要从待迁移清单剔除的 configId 列表 */
  configIds?: string[];
  /** 可选：action="sync_pending" 时跳过本次同步的 configId 列表（跳过项继续保留在清单中） */
  excludeConfigIds?: string[];
  /** 可选：工作区根目录，用于定位 .oasis-pending-migration.json（默认 process.cwd()） */
  workspaceRoot?: string;
  /** 可选：工作区 oasis.config.json 配置的默认目标迁移项目 Id（仅用于 sync_pending 回退与提示） */
  defaultProjectId?: string;
  /** 可选：工作区 oasis.config.json 配置的默认目标迁移项目名称（仅用于 sync_pending 回退与提示） */
  defaultProjectName?: string;
  /** 可选：按名称或描述关键字搜索迁移项目（不传 projectId/projectName 时生效） */
  keyword?: string;
  /** 搜索或查看配置的返回条数上限（默认 30，最大 200） */
  limit?: number;
  /** 分页偏移量（默认 0） */
  offset?: number;
  /** 可选：目标迁移项目 Id */
  projectId?: string;
  /** 可选：目标迁移项目名称（精确匹配优先，唯一包含匹配兜底） */
  projectName?: string;
  /** 可选：查看项目配置或待迁移清单时按配置类型过滤（如 "MESSAGE"、"PROMPT"、"REACT_PAGE"） */
  filterType?: MigrationConfigType;
  /** 可选：要批量添加到迁移项目的配置项列表（或 remove_pending 时精确指定 type+configId） */
  items?: MigrationConfigItemInput[];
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

export interface MigrationProjectSummary {
  id: string;
  name: string;
  status?: string;
  description?: string;
  autoAddMessage?: boolean;
  autoAddLink?: boolean;
  autoAddMenu?: boolean;
  startDate?: string;
  endDate?: string;
}

export interface MigrationConfigRecord {
  id: string;
  projectId: string;
  type: string;
  configId: string;
}

export interface MigrationAddItemResult {
  type: string;
  configId: string;
  label?: string;
  status: "added" | "existing" | "failed";
  recordId?: string;
  error?: string;
}

export interface ManageMigrationProjectResult {
  success: boolean;
  status:
    | "listed"
    | "inspected"
    | "added"
    | "pending_listed"
    | "pending_removed"
    | "pending_cleared"
    | "pending_empty"
    | "synced_pending"
    | "partial_failed"
    | "sync_failed"
    | "missing_project"
    | "invalid_params"
    | "not_found"
    | "ambiguous_project"
    | "need_admin_tab"
    | "need_login";
  message: string;
  keyword?: string;
  totalProjects?: number;
  returnedCount?: number;
  truncated?: boolean;
  nextOffset?: number;
  projects?: MigrationProjectSummary[];
  project?: MigrationProjectSummary;
  totalConfigs?: number;
  countsByType?: Record<string, number>;
  configs?: MigrationConfigRecord[];
  items?: MigrationAddItemResult[];
  addedCount?: number;
  existingCount?: number;
  failedCount?: number;
  pendingCount?: number;
  pendingItems?: PendingMigrationItem[];
  removedCount?: number;
  removedItems?: PendingMigrationItem[];
  excludedCount?: number;
  remainingPendingCount?: number;
  remainingPendingItems?: PendingMigrationItem[];
  defaultTarget?: DefaultMigrationTarget;
  pendingFilePath?: string;
  targetId?: string;
  targetUrl?: string;
}

export interface MigrationActionsDeps {
  listTabs?: (port: number) => Promise<BrowserTabSummary[]>;
  connectTab?: (port: number, tabId: string) => Promise<PageBridge>;
}

function extractRows(data: unknown): Array<Record<string, any>> {
  if (!data || typeof data !== "object") return [];
  const obj = data as Record<string, any>;
  const candidates = [obj.data?.root, obj.root, obj.data?.rows, obj.data];
  for (const c of candidates) {
    if (Array.isArray(c)) {
      return c.filter((item) => item && typeof item === "object");
    }
  }
  return [];
}

function extractTotalCount(data: unknown, fallback: number): number {
  if (!data || typeof data !== "object") return fallback;
  const obj = data as Record<string, any>;
  const raw = obj.data?.totalCount ?? obj.totalCount;
  const num = Number(raw);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

function extractCreatedId(data: unknown): string {
  if (!data || typeof data !== "object") return "";
  const obj = data as Record<string, any>;
  for (const key of ["Id", "id"]) {
    if (obj[key] !== undefined && obj[key] !== null && String(obj[key]).trim()) {
      return String(obj[key]).trim();
    }
  }
  if (obj.data && typeof obj.data === "object") {
    return extractCreatedId(obj.data);
  }
  return "";
}

function buildTzParamsUrl(
  apiPath: string,
  condition: Record<string, unknown>,
  resultFld: string,
  limit = 500,
  sort: Record<string, string> = {}
): string {
  const params = new URLSearchParams({
    tzParams: JSON.stringify({
      resultFld,
      sort,
      condition,
      dataset: "",
      page: 1,
      limit,
      resultCount: true,
    }),
  });
  return `${apiPath}?${params.toString()}`;
}

function isEditorTab(tab: BrowserTabSummary, editorUrl?: string): boolean {
  const url = (tab.url || "").toLowerCase();
  if (!url) return false;
  if (url.includes("/preview")) return false;
  if (editorUrl) {
    try {
      const editorHost = new URL(editorUrl).host.toLowerCase();
      if (tab.url && new URL(tab.url).host.toLowerCase() === editorHost) return true;
    } catch {
      // ignore invalid URL
    }
  }
  return url.includes("ide.") || url.includes("ide-") || url.includes("/ui-editor");
}

function deriveAdminApiBase(url?: string): string {
  if (!url || !/^https?:\/\//i.test(url.trim())) return "";
  try {
    return `${new URL(url.trim()).origin}/admin/api`;
  } catch {
    return "";
  }
}

async function listPageTabs(port: number): Promise<BrowserTabSummary[]> {
  const resp = await fetch(`http://127.0.0.1:${port}/json/list`, {
    signal: AbortSignal.timeout(3000),
  });
  if (!resp.ok) {
    throw new Error(`无法连接 Chrome 调试端口 ${port} (HTTP ${resp.status})`);
  }
  const raw = (await resp.json()) as Array<{
    id?: string;
    type?: string;
    title?: string;
    url?: string;
  }>;
  return raw
    .filter((t) => t.type === "page" && t.id)
    .map((t) => ({
      id: t.id!,
      title: t.title || "",
      url: t.url || "",
    }));
}

function selectApiTab(
  tabs: BrowserTabSummary[],
  options: { targetId?: string; urlMatch?: string; adminUrl?: string; previewUrl?: string; editorUrl?: string }
): BrowserTabSummary | undefined {
  if (options.targetId) {
    return tabs.find((t) => t.id === options.targetId);
  }
  if (options.urlMatch) {
    const matched = findMatchingBrowserTab(tabs, options.urlMatch);
    if (matched) return matched;
  }

  const validTabs = tabs.filter(
    (t) => Boolean(t.url) && !isBlankTabUrl(t.url!) && /^https?:\/\//i.test(t.url!)
  );

  // 1. 优先复用当前环境已登录的 IDE 标签页（持有有效 Bearer Token 且放行 CORS，无需管理端）
  const editorTabs = validTabs.filter((t) => isEditorTab(t, options.editorUrl));
  if (options.editorUrl) {
    const matchedEditor = findMatchingBrowserTab(editorTabs, options.editorUrl);
    if (matchedEditor) return matchedEditor;
  }
  if (editorTabs.length > 0) return editorTabs[0];

  // 2. 兜底：管理端或业务应用标签页
  const nonEditorTabs = validTabs.filter((t) => !isEditorTab(t, options.editorUrl));
  if (options.adminUrl) {
    const matched = findMatchingBrowserTab(nonEditorTabs, options.adminUrl);
    if (matched) return matched;
  }
  const hashTab = nonEditorTabs.find((t) => isHashRoutedAppUrl(t.url));
  if (hashTab) return hashTab;

  if (options.previewUrl) {
    const matched = findMatchingBrowserTab(nonEditorTabs, options.previewUrl);
    if (matched) return matched;
  }

  return nonEditorTabs[0];
}

function isUnauthorizedResponse(resp: PageFetchResult): boolean {
  const code = (resp.data as any)?.code;
  return resp.status === 401 || code === 401 || code === "401";
}

function isBusinessError(resp: PageFetchResult): boolean {
  if (!resp.ok) return true;
  const code = (resp.data as any)?.code;
  return code !== undefined && String(code) !== "0";
}

function toProjectSummary(r: Record<string, any>): MigrationProjectSummary {
  return {
    id: String(r.Id ?? r.id ?? "").trim(),
    name: String(r.Name ?? r.name ?? "").trim(),
    ...(r.Status ? { status: String(r.Status).trim() } : {}),
    ...(r.Description ? { description: String(r.Description).trim() } : {}),
    autoAddMessage: String(r.AutoAddMessage ?? "").toUpperCase() === "Y",
    autoAddLink: String(r.AutoAddLink ?? "").toUpperCase() === "Y",
    autoAddMenu: String(r.AutoAddMenu ?? "").toUpperCase() === "Y",
    ...(r.StartDate ? { startDate: String(r.StartDate).trim() } : {}),
    ...(r.EndDate ? { endDate: String(r.EndDate).trim() } : {}),
  };
}

async function openAndConnectApiTab(
  options: {
    port?: number;
    targetId?: string;
    urlMatch?: string;
    adminUrl?: string;
    previewUrl?: string;
    editorUrl?: string;
  },
  deps: MigrationActionsDeps
): Promise<
  | {
      ok: true;
      tab: BrowserTabSummary;
      pageBridge: PageBridge;
      pageState: { url: string; authToken: string; apiBase: string };
      apiFetch: (
        apiPath: string,
        method?: "GET" | "POST",
        body?: unknown
      ) => Promise<PageFetchResult>;
    }
  | {
      ok: false;
      status: "need_admin_tab" | "need_login";
      message: string;
      targetId?: string;
      targetUrl?: string;
    }
> {
  const port = options.port ?? 9222;
  const getTabs = deps.listTabs ?? listPageTabs;
  const connectTab =
    deps.connectTab ??
    (async (p: number, tabId: string) =>
      OasisAgentCore.connect({
        port: p,
        preferredTargetId: tabId,
        targetFilter: (t) => t.id === tabId,
        includeNonEditor: true,
      }));

  const tabs = await getTabs(port);
  const tab = selectApiTab(tabs, options);
  if (!tab || !tab.id) {
    return {
      ok: false,
      status: "need_admin_tab",
      message:
        "当前调试浏览器中未找到可用的 Oasis IDE、管理端或业务应用标签页。请先打开并登录 Oasis IDE（或任意同环境业务应用/管理端）后再重试。",
    };
  }

  const pageBridge = await connectTab(port, tab.id);

  const pageState = (await pageBridge.evaluate(`(() => {
    const href = location.href || "";
    const hasPasswordInput = !!document.querySelector('input[type="password"]');
    const isLoginPage =
      hasPasswordInput ||
      /\\/(login|signin|auth|sso)(\\?|#|\\/|$)/i.test(href) ||
      /#\\/?(login|signin|auth|sso)(\\?|\\/|$)/i.test(href);
    const jwtRegex = /eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}/;
    let authToken = "";
    try {
      for (const store of [localStorage, sessionStorage]) {
        for (let i = 0; i < store.length; i++) {
          const k = store.key(i);
          if (!k) continue;
          const v = store.getItem(k) || "";
          const m = v.match(jwtRegex);
          if (m) { authToken = m[0]; break; }
        }
        if (authToken) break;
      }
    } catch {}
    let apiBase = "";
    try {
      const entries = performance.getEntriesByType("resource") || [];
      for (let i = entries.length - 1; i >= 0; i--) {
        const name = String(entries[i].name || "");
        const m = name.match(/^(https?:\\/\\/[^/]+\\/admin\\/api)\\//i);
        if (m) { apiBase = m[1]; break; }
      }
    } catch {}
    if (!apiBase && /^https?:/i.test(location.origin)) {
      const isIdeHost = /(?:^|\\.)[^.]*ide[^.]*\\./i.test(location.hostname) || location.pathname.includes("/ui-editor");
      if (!isIdeHost) {
        apiBase = location.origin + "/admin/api";
      }
    }
    return { url: href, isLoginPage, authToken, apiBase };
  })()`)) as { url: string; isLoginPage: boolean; authToken: string; apiBase: string };

  if (pageState.isLoginPage) {
    pageBridge.connection.close();
    return {
      ok: false,
      status: "need_login",
      targetId: tab.id,
      targetUrl: pageState.url,
      message: `目标标签页当前停留在登录页（${pageState.url}），请先在调试浏览器中完成登录，再重试迁移项目操作。`,
    };
  }

  const resolvedApiBase =
    pageState.apiBase ||
    deriveAdminApiBase(options.adminUrl) ||
    deriveAdminApiBase(options.previewUrl) ||
    "/admin/api";

  const authHeaders: Record<string, string> = {};
  if (pageState.authToken) {
    authHeaders["Authorization"] = `Bearer ${pageState.authToken}`;
  }

  const apiFetch = async (
    apiPath: string,
    method: "GET" | "POST" = "GET",
    body?: unknown
  ): Promise<PageFetchResult> => {
    const fullUrl = /^https?:\/\//i.test(apiPath)
      ? apiPath
      : `${resolvedApiBase}${apiPath.startsWith("/") ? apiPath : `/${apiPath}`}`;
    return pageBridge.fetch({
      url: fullUrl,
      method,
      headers: Object.keys(authHeaders).length > 0 ? authHeaders : undefined,
      body,
    });
  };

  return {
    ok: true,
    tab,
    pageBridge,
    pageState: { ...pageState, apiBase: resolvedApiBase },
    apiFetch,
  };
}

/**
 * 迁移项目管理（含本地待迁移暂存清单查看/剔除/清空/一键批量确认同步，以及远端迁移项目搜索/查询/批量添加）。
 */
export async function manageMigrationProject(
  options: ManageMigrationProjectOptions = {},
  deps: MigrationActionsDeps = {}
): Promise<ManageMigrationProjectResult> {
  const effectiveAction: ManageMigrationAction | undefined =
    options.action ?? (options.usePending ? "sync_pending" : undefined);
  const workspaceRoot = options.workspaceRoot || process.cwd();
  const pendingFilePath = getPendingMigrationFilePath(workspaceRoot);
  const defaultTarget = normalizeDefaultTarget({
    projectId: options.defaultProjectId,
    projectName: options.defaultProjectName,
  });

  // 本地动作 1：查看待迁移清单（零网络请求）
  if (effectiveAction === "list_pending") {
    const allPending = readPendingMigrationItems(workspaceRoot);
    const filterType = options.filterType ? normalizeMigrationType(options.filterType) : "";
    const countsByType: Record<string, number> = {};
    for (const item of allPending) {
      countsByType[item.type] = (countsByType[item.type] || 0) + 1;
    }
    const filtered = filterType
      ? allPending.filter((item) => item.type === filterType)
      : allPending;
    const targetHint = formatDefaultTargetHint(defaultTarget);

    return {
      success: true,
      status: "pending_listed",
      pendingCount: allPending.length,
      returnedCount: filtered.length,
      countsByType,
      pendingItems: filtered,
      ...(defaultTarget ? { defaultTarget } : {}),
      pendingFilePath,
      message:
        allPending.length === 0
          ? `当前本地待迁移清单为空${targetHint}。`
          : `当前本地待迁移清单共有 ${allPending.length} 项${
              filterType ? `（其中 ${filterType} 共 ${filtered.length} 项）` : ""
            }${targetHint}。请向用户展示清单确认（可按需用 remove_pending 剔除测试项），确认后调用 action: "sync_pending" 批量同步。`,
    };
  }

  // 本地动作 2：从待迁移清单剔除指定条目（零网络请求）
  if (effectiveAction === "remove_pending") {
    const hasConfigIds = Array.isArray(options.configIds) && options.configIds.length > 0;
    const hasItems = Array.isArray(options.items) && options.items.length > 0;
    if (!hasConfigIds && !hasItems) {
      const current = readPendingMigrationItems(workspaceRoot);
      return {
        success: false,
        status: "invalid_params",
        pendingCount: current.length,
        pendingItems: current,
        pendingFilePath,
        message:
          "请通过 configIds 或 items 指定要从待迁移清单剔除的条目；若要清空全部，请使用 action: 'clear_pending'。",
      };
    }

    const { removed, remaining } = removePendingMigrationItems(workspaceRoot, {
      configIds: options.configIds,
      items: options.items,
      filterType: options.filterType,
    });

    return {
      success: true,
      status: "pending_removed",
      removedCount: removed.length,
      removedItems: removed,
      pendingCount: remaining.length,
      pendingItems: remaining,
      ...(defaultTarget ? { defaultTarget } : {}),
      pendingFilePath,
      message:
        removed.length > 0
          ? `已从待迁移清单剔除 ${removed.length} 项，剩余 ${remaining.length} 项。`
          : `未在待迁移清单中匹配到指定条目，当前仍剩余 ${remaining.length} 项。`,
    };
  }

  // 本地动作 3：清空待迁移清单（零网络请求）
  if (effectiveAction === "clear_pending") {
    const filterType = options.filterType ? normalizeMigrationType(options.filterType) : "";
    const { removed, remaining } = clearPendingMigrationItems(workspaceRoot, filterType || undefined);
    return {
      success: true,
      status: "pending_cleared",
      removedCount: removed.length,
      removedItems: removed,
      pendingCount: remaining.length,
      pendingItems: remaining,
      ...(defaultTarget ? { defaultTarget } : {}),
      pendingFilePath,
      message: filterType
        ? `已清空待迁移清单中的 ${filterType} 条目共 ${removed.length} 项，剩余 ${remaining.length} 项。`
        : `已清空待迁移清单（共移除 ${removed.length} 项）。`,
    };
  }

  // 准备 sync_pending 的待同步列表与目标项目回退（先在本地校验，避免无意义的浏览器连接）
  const isSyncPending = effectiveAction === "sync_pending";
  let pendingSyncItems: PendingMigrationItem[] = [];
  let excludedCount = 0;
  let projectIdInput = (options.projectId || "").trim();
  let projectNameInput = (options.projectName || "").trim();

  if (isSyncPending) {
    const allPending = readPendingMigrationItems(workspaceRoot);
    const filterType = options.filterType ? normalizeMigrationType(options.filterType) : "";
    const excludeSet = new Set(
      (options.excludeConfigIds || []).map((id) => String(id || "").trim()).filter(Boolean)
    );
    const typeMatched = filterType
      ? allPending.filter((item) => item.type === filterType)
      : allPending;
    pendingSyncItems = typeMatched.filter((item) => !excludeSet.has(item.configId));
    excludedCount = typeMatched.length - pendingSyncItems.length;

    if (pendingSyncItems.length === 0) {
      return {
        success: true,
        status: "pending_empty",
        pendingCount: allPending.length,
        excludedCount,
        remainingPendingCount: allPending.length,
        remainingPendingItems: allPending,
        ...(defaultTarget ? { defaultTarget } : {}),
        pendingFilePath,
        message:
          allPending.length === 0
            ? "待迁移清单为空，无需同步。"
            : `待迁移清单中无可同步条目（共 ${allPending.length} 项，本次排除/过滤后剩余 0 项）。`,
      };
    }

    if (!projectIdInput && !projectNameInput && defaultTarget) {
      projectIdInput = defaultTarget.projectId || "";
      projectNameInput = defaultTarget.projectName || "";
    }

    if (!projectIdInput && !projectNameInput) {
      return {
        success: false,
        status: "missing_project",
        pendingCount: allPending.length,
        pendingItems: pendingSyncItems,
        remainingPendingCount: allPending.length,
        remainingPendingItems: allPending,
        pendingFilePath,
        message:
          "未指定目标迁移项目，且 oasis.config.json 未配置默认 migration.projectId / migration.projectName。请传 projectId 或 projectName（可先不带参数调用 manage_migration_project 列出可用迁移项目）。",
      };
    }
  }

  const conn = await openAndConnectApiTab(options, deps);
  if (!conn.ok) {
    return {
      success: false,
      status: conn.status,
      message: conn.message,
      targetId: conn.targetId,
      targetUrl: conn.targetUrl,
    };
  }

  const { tab, pageBridge, pageState, apiFetch } = conn;

  try {
    const hasTargetProject = Boolean(projectIdInput || projectNameInput);

    // 拉取迁移项目列表
    const projectsResp = await apiFetch(
      buildTzParamsUrl(
        `${MIGRATION_PROJECT_BASE}/searchList`,
        {},
        "Id,Name,Description,Status,AutoAddMessage,AutoAddLink,AutoAddMenu,StartDate,EndDate",
        500,
        { Id: "desc" }
      )
    );
    if (isUnauthorizedResponse(projectsResp)) {
      return {
        success: false,
        status: "need_login",
        targetId: tab.id,
        targetUrl: pageState.url,
        message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再重试。",
      };
    }
    if (isBusinessError(projectsResp)) {
      throw new Error(
        `查询迁移项目列表失败 (HTTP ${projectsResp.status}): ${JSON.stringify(projectsResp.data).slice(0, 300)}`
      );
    }

    const allProjects = extractRows(projectsResp.data)
      .map(toProjectSummary)
      .filter((p) => Boolean(p.id));

    // 模式 1：搜索/列出迁移项目
    if (!hasTargetProject) {
      const kw = (options.keyword || "").trim().toLowerCase();
      const filtered = kw
        ? allProjects.filter(
            (p) =>
              p.name.toLowerCase().includes(kw) ||
              (p.description || "").toLowerCase().includes(kw) ||
              p.id.toLowerCase().includes(kw)
          )
        : allProjects;

      const limit = Math.min(Math.max(options.limit ?? 30, 1), 200);
      const offset = Math.max(options.offset ?? 0, 0);
      const sliced = filtered.slice(offset, offset + limit);
      const truncated = offset + sliced.length < filtered.length;

      return {
        success: true,
        status: "listed",
        keyword: options.keyword,
        totalProjects: filtered.length,
        returnedCount: sliced.length,
        truncated,
        ...(truncated ? { nextOffset: offset + sliced.length } : {}),
        projects: sliced,
        targetId: tab.id,
        targetUrl: pageState.url,
        message: `共找到 ${filtered.length} 个迁移项目${kw ? `（关键字: "${options.keyword}"）` : ""}，当前返回 ${sliced.length} 个。`,
      };
    }

    // 定位目标迁移项目
    let targetProject: MigrationProjectSummary | undefined;
    if (projectIdInput) {
      targetProject = allProjects.find((p) => p.id === projectIdInput);
    }
    if (!targetProject && projectNameInput) {
      const lowerName = projectNameInput.toLowerCase();
      // 1) 精确匹配名称或 Id
      targetProject = allProjects.find(
        (p) => p.name.toLowerCase() === lowerName || p.id === projectNameInput
      );
      // 2) 唯一包含匹配兜底
      if (!targetProject) {
        const partial = allProjects.filter((p) => p.name.toLowerCase().includes(lowerName));
        if (partial.length === 1) {
          targetProject = partial[0];
        } else if (partial.length > 1) {
          return {
            success: false,
            status: "ambiguous_project",
            projects: partial.slice(0, 10),
            targetId: tab.id,
            targetUrl: pageState.url,
            message: `找到 ${partial.length} 个名称包含「${projectNameInput}」的迁移项目（${partial
              .slice(0, 5)
              .map((p) => `${p.name}(${p.id})`)
              .join("、")}），请传精确的 projectName 或 projectId。`,
          };
        }
      }
    }

    if (!targetProject) {
      return {
        success: false,
        status: "not_found",
        targetId: tab.id,
        targetUrl: pageState.url,
        message: `未找到迁移项目「${projectNameInput || projectIdInput}」。可不传 projectId/projectName 先列出可用迁移项目。`,
      };
    }

    // 拉取项目下已有配置清单（用于查看或添加前幂等去重）
    const existingCfgResp = await apiFetch(
      buildTzParamsUrl(
        `${MIGRATION_PROJECT_BASE}/${encodeURIComponent(targetProject.id)}/TZMigrationConfig/searchList`,
        {},
        "Id,ProjectId,ConfigId,Type",
        2000
      )
    );
    if (isUnauthorizedResponse(existingCfgResp)) {
      return {
        success: false,
        status: "need_login",
        project: targetProject,
        targetId: tab.id,
        targetUrl: pageState.url,
        message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再重试。",
      };
    }
    if (isBusinessError(existingCfgResp)) {
      throw new Error(
        `查询迁移项目「${targetProject.name}」已有配置失败 (HTTP ${existingCfgResp.status}): ${JSON.stringify(existingCfgResp.data).slice(0, 300)}`
      );
    }

    const existingConfigs: MigrationConfigRecord[] = extractRows(existingCfgResp.data)
      .map((r) => ({
        id: String(r.Id ?? r.id ?? "").trim(),
        projectId: String(r.ProjectId ?? targetProject!.id).trim(),
        type: normalizeMigrationType(String(r.Type ?? "")),
        configId: String(r.ConfigId ?? "").trim(),
      }))
      .filter((c) => Boolean(c.type) && Boolean(c.configId));

    const totalConfigs = extractTotalCount(existingCfgResp.data, existingConfigs.length);

    // 模式 2：只读查看项目配置清单
    const items: MigrationConfigItemInput[] = isSyncPending
      ? pendingSyncItems.map((p) => ({ type: p.type, configId: p.configId, label: p.label }))
      : options.items || [];
    if (items.length === 0) {
      const filterType = options.filterType ? normalizeMigrationType(options.filterType) : "";
      const countsByType: Record<string, number> = {};
      for (const c of existingConfigs) {
        countsByType[c.type] = (countsByType[c.type] || 0) + 1;
      }
      const filtered = filterType
        ? existingConfigs.filter((c) => c.type === filterType)
        : existingConfigs;

      const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
      const offset = Math.max(options.offset ?? 0, 0);
      const sliced = filtered.slice(offset, offset + limit);
      const truncated = offset + sliced.length < filtered.length;

      return {
        success: true,
        status: "inspected",
        project: targetProject,
        totalConfigs: filterType ? filtered.length : totalConfigs,
        returnedCount: sliced.length,
        truncated,
        ...(truncated ? { nextOffset: offset + sliced.length } : {}),
        countsByType,
        configs: sliced,
        targetId: tab.id,
        targetUrl: pageState.url,
        message: `迁移项目「${targetProject.name}」(id=${targetProject.id}) 当前共有 ${totalConfigs} 条配置${
          filterType ? `（其中 ${filterType} 共 ${filtered.length} 条）` : ""
        }。`,
      };
    }

    // 模式 3：批量幂等添加配置对象（直接传 items 或 sync_pending）
    const existingMap = new Map<string, MigrationConfigRecord>();
    for (const c of existingConfigs) {
      existingMap.set(`${c.type}::${c.configId}`, c);
    }

    const results: MigrationAddItemResult[] = [];
    let authExpired = false;

    for (const rawItem of items) {
      const type = normalizeMigrationType(rawItem.type);
      const configId = String(rawItem.configId || "").trim();
      if (!type || !configId) continue;

      const key = `${type}::${configId}`;
      const found = existingMap.get(key);
      if (found) {
        results.push({
          type,
          configId,
          ...(rawItem.label ? { label: rawItem.label } : {}),
          status: "existing",
          recordId: found.id || undefined,
        });
        continue;
      }

      let addResp: PageFetchResult;
      try {
        addResp = await apiFetch(
          `${MIGRATION_PROJECT_BASE}/${encodeURIComponent(targetProject.id)}/TZMigrationConfig/addObj`,
          "POST",
          {
            dataset: "",
            data: {
              "ProjectId-value": targetProject.id,
              "Type-value": type,
              "ConfigId-value": configId,
            },
          }
        );
      } catch (e: any) {
        if (!isSyncPending) {
          throw e;
        }
        results.push({
          type,
          configId,
          ...(rawItem.label ? { label: rawItem.label } : {}),
          status: "failed",
          error: e?.message || String(e),
        });
        continue;
      }

      if (isUnauthorizedResponse(addResp)) {
        authExpired = true;
        break;
      }
      if (isBusinessError(addResp)) {
        const rawText = JSON.stringify(addResp.data ?? "");
        // 若服务端本身报已存在/重复，按幂等 existing 处理
        if (/已存在|重复|exist|duplicate/i.test(rawText)) {
          const dupRecord: MigrationAddItemResult = {
            type,
            configId,
            ...(rawItem.label ? { label: rawItem.label } : {}),
            status: "existing",
          };
          results.push(dupRecord);
          existingMap.set(key, { id: "", projectId: targetProject.id, type, configId });
          continue;
        }
        const errMsg = `添加 ${type}(${configId}) 到迁移项目「${targetProject.name}」失败 (HTTP ${addResp.status}): ${rawText.slice(0, 300)}`;
        if (!isSyncPending) {
          throw new Error(errMsg);
        }
        results.push({
          type,
          configId,
          ...(rawItem.label ? { label: rawItem.label } : {}),
          status: "failed",
          error: errMsg,
        });
        continue;
      }

      const recordId = extractCreatedId(addResp.data);
      existingMap.set(key, { id: recordId, projectId: targetProject.id, type, configId });
      results.push({
        type,
        configId,
        ...(rawItem.label ? { label: rawItem.label } : {}),
        status: "added",
        ...(recordId ? { recordId } : {}),
      });
    }

    const addedCount = results.filter((r) => r.status === "added").length;
    const existingCount = results.filter((r) => r.status === "existing").length;
    const failedCount = results.filter((r) => r.status === "failed").length;

    if (isSyncPending) {
      // 仅从本地清单移除已成功新增或确认已存在的条目，失败与未处理/排除项保留以便重试
      const succeededItems = results
        .filter((r) => r.status === "added" || r.status === "existing")
        .map((r) => ({ type: r.type, configId: r.configId }));
      const { remaining } =
        succeededItems.length > 0
          ? removePendingMigrationItems(workspaceRoot, { items: succeededItems })
          : { remaining: readPendingMigrationItems(workspaceRoot) };

      if (authExpired) {
        return {
          success: false,
          status: "need_login",
          project: targetProject,
          items: results,
          addedCount,
          existingCount,
          failedCount,
          excludedCount,
          remainingPendingCount: remaining.length,
          remainingPendingItems: remaining,
          pendingFilePath,
          targetId: tab.id,
          targetUrl: pageState.url,
          message: `当前会话登录态已过期（HTTP 401）；已成功同步 ${addedCount + existingCount} 项并移出清单，剩余 ${remaining.length} 项保留待重试。`,
        };
      }

      if (failedCount > 0) {
        const partial = addedCount + existingCount > 0;
        return {
          success: false,
          status: partial ? "partial_failed" : "sync_failed",
          project: targetProject,
          items: results,
          addedCount,
          existingCount,
          failedCount,
          excludedCount,
          remainingPendingCount: remaining.length,
          remainingPendingItems: remaining,
          pendingFilePath,
          targetId: tab.id,
          targetUrl: pageState.url,
          message: `同步到迁移项目「${targetProject.name}」(id=${targetProject.id}) ${
            partial ? "部分完成" : "失败"
          }：新增 ${addedCount} 项，已存在 ${existingCount} 项，失败 ${failedCount} 项（失败项已保留在待迁移清单中，当前剩余 ${remaining.length} 项，可直接重试）。`,
        };
      }

      return {
        success: true,
        status: "synced_pending",
        project: targetProject,
        items: results,
        addedCount,
        existingCount,
        failedCount: 0,
        excludedCount,
        remainingPendingCount: remaining.length,
        remainingPendingItems: remaining,
        pendingFilePath,
        targetId: tab.id,
        targetUrl: pageState.url,
        message: `已将待迁移清单同步到迁移项目「${targetProject.name}」(id=${targetProject.id})：新增 ${addedCount} 项，已存在 ${existingCount} 项${
          excludedCount > 0 ? `，本次排除 ${excludedCount} 项` : ""
        }；本地待迁移清单剩余 ${remaining.length} 项。`,
      };
    }

    if (authExpired) {
      return {
        success: false,
        status: "need_login",
        project: targetProject,
        items: results,
        addedCount,
        existingCount,
        targetId: tab.id,
        targetUrl: pageState.url,
        message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再重试。",
      };
    }

    return {
      success: true,
      status: "added",
      project: targetProject,
      items: results,
      addedCount,
      existingCount,
      targetId: tab.id,
      targetUrl: pageState.url,
      message: `已同步到迁移项目「${targetProject.name}」(id=${targetProject.id})：新增 ${addedCount} 项，已存在 ${existingCount} 项。`,
    };
  } finally {
    pageBridge.connection.close();
  }
}
