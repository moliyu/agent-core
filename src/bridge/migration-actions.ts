import { OasisAgentCore } from "../index.js";
import { PageBridge, PageFetchResult } from "./page-bridge.js";
import { findMatchingBrowserTab, isBlankTabUrl, BrowserTabSummary } from "../tools/oasis-editor-tools.js";
import { isHashRoutedAppUrl } from "./menu-actions.js";

const MIGRATION_PROJECT_BASE = "/com/TZMigration/TZMigrationProject";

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
  /** 可选：查看项目配置时按配置类型过滤（如 "MESSAGE"、"PROMPT"、"REACT_PAGE"） */
  filterType?: MigrationConfigType;
  /** 可选：要批量添加到迁移项目的配置项列表；省略时为只读查询模式 */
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
  status: "added" | "existing";
  recordId?: string;
}

export interface ManageMigrationProjectResult {
  success: boolean;
  status:
    | "listed"
    | "inspected"
    | "added"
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
  targetId?: string;
  targetUrl?: string;
}

export interface MigrationActionsDeps {
  listTabs?: (port: number) => Promise<BrowserTabSummary[]>;
  connectTab?: (port: number, tabId: string) => Promise<PageBridge>;
}

export interface AutoMigrationTarget {
  /** 单次调用显式指定的迁移项目（名称或 Id） */
  migrationProject?: string;
  /** 工作区配置 migration.projectId */
  defaultProjectId?: string;
  /** 工作区配置 migration.projectName */
  defaultProjectName?: string;
}

export interface AutoMigrationSummary {
  attempted: boolean;
  success: boolean;
  projectId?: string;
  projectName?: string;
  addedCount?: number;
  existingCount?: number;
  items?: MigrationAddItemResult[];
  message: string;
}

function normalizeMigrationType(raw: string): string {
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
 * 搜索迁移项目、查看迁移项目配置清单，或批量将配置对象幂等添加到指定迁移项目（直接走当前 IDE 会话）。
 */
export async function manageMigrationProject(
  options: ManageMigrationProjectOptions = {},
  deps: MigrationActionsDeps = {}
): Promise<ManageMigrationProjectResult> {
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
    const projectIdInput = (options.projectId || "").trim();
    const projectNameInput = (options.projectName || "").trim();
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
        type: String(r.Type ?? "").trim().toUpperCase(),
        configId: String(r.ConfigId ?? "").trim(),
      }))
      .filter((c) => Boolean(c.type) && Boolean(c.configId));

    const totalConfigs = extractTotalCount(existingCfgResp.data, existingConfigs.length);

    // 模式 2：只读查看项目配置清单
    const items = options.items || [];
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

    // 模式 3：批量幂等添加配置对象
    const existingMap = new Map<string, MigrationConfigRecord>();
    for (const c of existingConfigs) {
      existingMap.set(`${c.type}::${c.configId}`, c);
    }

    const results: MigrationAddItemResult[] = [];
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

      const addResp = await apiFetch(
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

      if (isUnauthorizedResponse(addResp)) {
        return {
          success: false,
          status: "need_login",
          project: targetProject,
          items: results,
          targetId: tab.id,
          targetUrl: pageState.url,
          message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再重试。",
        };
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
        throw new Error(
          `添加 ${type}(${configId}) 到迁移项目「${targetProject.name}」失败 (HTTP ${addResp.status}): ${rawText.slice(0, 300)}`
        );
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

    return {
      success: true,
      status: "added",
      project: targetProject,
      items: results,
      targetId: tab.id,
      targetUrl: pageState.url,
      message: `已同步到迁移项目「${targetProject.name}」(id=${targetProject.id})：新增 ${addedCount} 项，已存在 ${existingCount} 项。`,
    };
  } finally {
    pageBridge.connection.close();
  }
}

/**
 * 供 ensure_messages / create_prompt / ensure_transforms / save_page / mount_menu 使用的自动加入迁移项目辅助函数。
 * 仅在传入了 migrationProject 或工作区配置了默认 migration.projectId/projectName 时触发；
 * 失败时返回失败摘要，不抛出异常阻断主配置流程。
 */
export async function tryAutoAddToMigrationProject(
  target: AutoMigrationTarget,
  items: MigrationConfigItemInput[],
  connectionOptions: {
    targetId?: string;
    urlMatch?: string;
    port?: number;
    adminUrl?: string;
    previewUrl?: string;
    editorUrl?: string;
  },
  deps: MigrationActionsDeps = {}
): Promise<AutoMigrationSummary | undefined> {
  const validItems = items.filter((i) => i.type && String(i.configId || "").trim());
  if (validItems.length === 0) return undefined;

  const explicit = (target.migrationProject || "").trim();
  const defaultId = (target.defaultProjectId || "").trim();
  const defaultName = (target.defaultProjectName || "").trim();

  if (!explicit && !defaultId && !defaultName) {
    return undefined;
  }

  // 如果显式传了纯数字长 ID，优先同时允许按 projectId 或 projectName 匹配（manageMigrationProject 里 projectName 也会精确匹配 Id）
  const projectId = explicit ? (/^\d{8,}$/.test(explicit) ? explicit : undefined) : defaultId || undefined;
  const projectName = explicit ? (projectId ? undefined : explicit) : defaultName || undefined;

  try {
    const res = await manageMigrationProject(
      {
        projectId,
        projectName,
        items: validItems,
        ...connectionOptions,
      },
      deps
    );
    if (!res.success) {
      return {
        attempted: true,
        success: false,
        projectId: res.project?.id,
        projectName: res.project?.name,
        message: `自动加入迁移项目未完成：${res.message}`,
      };
    }
    const addedCount = (res.items || []).filter((i) => i.status === "added").length;
    const existingCount = (res.items || []).filter((i) => i.status === "existing").length;
    return {
      attempted: true,
      success: true,
      projectId: res.project?.id,
      projectName: res.project?.name,
      addedCount,
      existingCount,
      items: res.items,
      message: res.message,
    };
  } catch (e: any) {
    return {
      attempted: true,
      success: false,
      message: `自动加入迁移项目失败（主配置已成功，可稍后调用 manage_migration_project 补加）：${e?.message || String(e)}`,
    };
  }
}
