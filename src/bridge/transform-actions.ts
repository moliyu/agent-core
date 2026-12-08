import { OasisAgentCore } from "../index.js";
import { PageBridge, PageFetchResult } from "./page-bridge.js";
import { findMatchingBrowserTab, isBlankTabUrl, BrowserTabSummary } from "../tools/oasis-editor-tools.js";
import { isHashRoutedAppUrl } from "./menu-actions.js";

const TRANSFORM_BASE = "/system/TZTransform/TZTransformCollection/TZTransformCollection";

export interface TransformItemInput {
  /** 枚举存储值（TransformValue，如 "ACTIVE"、"1"、"M"） */
  value: string;
  /** 中文显示标签（TransformLabel，如 "启用"、"男"） */
  label: string;
  /** 可选：中文长标签/说明（TransformLongLabel，省略时默认同 label） */
  longLabel?: string;
  /** 可选：英文显示标签（提供时同步写入 TZTransformLng 的 Language="en" 记录） */
  enLabel?: string;
  /** 可选：英文长标签（省略时默认同 enLabel） */
  enLongLabel?: string;
  /** 可选：排序号（默认按传入顺序从 1 递增） */
  sort?: number;
  /** 可选：级联父转换值（ParTransValue，用于省/市等父子级联转换） */
  parTransValue?: string;
  /** 是否有效，默认 true（"Y"） */
  active?: boolean;
}

export interface EnsureTransformsOptions {
  /** 可选：按中英文关键字搜索全部转换值集合（不传 collectionCode 时生效） */
  keyword?: string;
  /** 搜索返回条数上限（默认 30，最大 200） */
  limit?: number;
  /** 搜索分页偏移量（默认 0） */
  offset?: number;
  /** 可选：转换值集合编码（即组件 transformCode，如 "ORDER_STATUS"）；单传时查详情，配合 items 时批量创建/补齐 */
  collectionCode?: string;
  /** 可选：新建集合时的中文描述（默认同 collectionCode） */
  collectionDesc?: string;
  /** 可选：父转换值集合编码（ParCollectCode，用于级联转换） */
  parCollectCode?: string;
  /** 可选：要批量创建或补齐的枚举项列表；省略时为只读查询模式 */
  items?: TransformItemInput[];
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

export interface TransformSummaryItem {
  id: string;
  code: string;
  name: string;
}

export interface TransformOptionDetail {
  id?: string;
  value: string;
  label: string;
  longLabel?: string;
  sort?: number;
  active: boolean;
  parTransValue?: string;
  enLabel?: string;
  enLongLabel?: string;
}

export interface EnsureTransformItemResult {
  value: string;
  label: string;
  status: "created" | "existing";
  createdEn?: boolean;
}

export interface EnsureTransformsResult {
  success: boolean;
  status: "searched" | "inspected" | "ensured" | "not_found" | "need_admin_tab" | "need_login";
  message: string;
  keyword?: string;
  totalCollections?: number;
  returnedCount?: number;
  truncated?: boolean;
  nextOffset?: number;
  collections?: TransformSummaryItem[];
  collectionCode?: string;
  collectionDesc?: string;
  parCollectCode?: string;
  collectionId?: string;
  createdCollection?: boolean;
  options?: TransformOptionDetail[];
  items?: EnsureTransformItemResult[];
  targetId?: string;
  targetUrl?: string;
}

export interface DeleteTransformsOptions {
  /** 目标转换值集合编码（CollectionCode） */
  collectionCode: string;
  /** 要删除的 TransformValue 列表（省略且 deleteCollection=true 时删除整个集合） */
  values?: string[];
  /** 是否删除整个转换值集合（默认 false；为 true 时先清空所有枚举项再删除集合本身） */
  deleteCollection?: boolean;
  /** 安全门禁：默认 false 仅预览待删除清单，必须获得用户明确确认后传 true 才执行真实删除 */
  confirm?: boolean;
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

export interface DeleteTransformTargetSummary {
  id: string;
  value: string;
  label: string;
}

export interface DeleteTransformsResult {
  success: boolean;
  status: "confirmation_required" | "deleted" | "not_found" | "need_admin_tab" | "need_login";
  message: string;
  collectionCode: string;
  collectionId?: string;
  deleteCollection?: boolean;
  targets?: DeleteTransformTargetSummary[];
  deletedCount?: number;
  deletedCollection?: boolean;
  targetId?: string;
  targetUrl?: string;
}

export interface TransformActionsDeps {
  listTabs?: (port: number) => Promise<BrowserTabSummary[]>;
  openTab?: (port: number, url: string) => Promise<string | void>;
  connectTab?: (port: number, targetId: string) => Promise<PageBridge>;
}

function extractArray(data: unknown): Array<Record<string, any>> {
  if (Array.isArray(data)) return data as Array<Record<string, any>>;
  if (data && typeof data === "object") {
    const obj = data as Record<string, any>;
    for (const key of ["root", "rows", "list", "items", "records"]) {
      if (Array.isArray(obj[key])) return obj[key];
    }
    if (obj.data && typeof obj.data === "object") {
      return extractArray(obj.data);
    }
  }
  return [];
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
  limit = 500
): string {
  const params = new URLSearchParams({
    tzParams: JSON.stringify({
      resultFld,
      sort: {},
      condition,
      dataset: "",
      page: 1,
      limit,
      resultCount: false,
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

async function openAndConnectApiTab(
  options: {
    port?: number;
    targetId?: string;
    urlMatch?: string;
    adminUrl?: string;
    previewUrl?: string;
    editorUrl?: string;
  },
  deps: TransformActionsDeps
): Promise<
  | {
      ok: true;
      tab: BrowserTabSummary & { id: string };
      pageBridge: PageBridge;
      pageState: { url: string; authToken: string };
      apiFetch: (apiPath: string, method?: "GET" | "POST", body?: unknown) => Promise<PageFetchResult>;
    }
  | {
      ok: false;
      status: "need_admin_tab" | "need_login";
      targetId?: string;
      targetUrl?: string;
      message: string;
    }
> {
  const port = options.port ?? 9222;
  const getTabs = deps.listTabs ?? listPageTabs;
  const openNewTab =
    deps.openTab ??
    (async (p: number, url: string): Promise<string | undefined> => {
      const endpoint = `http://127.0.0.1:${p}/json/new?${encodeURIComponent(url)}`;
      const resp = await fetch(endpoint, { method: "PUT", signal: AbortSignal.timeout(3000) })
        .catch(() => fetch(endpoint, { method: "GET", signal: AbortSignal.timeout(3000) }))
        .catch(() => null);
      const createdJson = resp?.ok
        ? ((await resp.json().catch(() => null)) as { id?: string } | null)
        : null;
      await new Promise((r) => setTimeout(r, 1500));
      return createdJson?.id;
    });
  const connectToTab =
    deps.connectTab ??
    ((p: number, targetId: string) =>
      OasisAgentCore.connect({
        port: p,
        preferredTargetId: targetId,
        targetFilter: (t) => t.id === targetId,
        includeNonEditor: true,
      }));

  let tabs = await getTabs(port);
  let apiTab = selectApiTab(tabs, options);

  const openUrl = options.adminUrl?.trim() || options.previewUrl?.trim() || "";
  if (!apiTab && openUrl) {
    const newId = await openNewTab(port, openUrl);
    tabs = await getTabs(port);
    apiTab = (newId ? tabs.find((t) => t.id === newId) : undefined) || selectApiTab(tabs, options);
  }

  if (!apiTab?.id) {
    return {
      ok: false,
      status: "need_admin_tab",
      message:
        "调试 Chrome 中尚未打开已登录的 IDE、管理端或业务应用标签页。请先打开并登录 Oasis IDE（或管理端），完成后再操作转换值集合。",
    };
  }

  const pageBridge = await connectToTab(port, apiTab.id);
  const pageState = await pageBridge.evaluate<{
    url: string;
    isLoginPage: boolean;
    authToken: string;
    apiBase?: string;
  }>(`(() => {
    const isVisible = (el) => {
      if (!el || !(el instanceof Element)) return false;
      const s = window.getComputedStyle(el);
      if (s.display === "none" || s.visibility === "hidden" || s.opacity === "0") return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const hasPassword = Array.from(document.querySelectorAll('input[type="password"]')).some(isVisible);
    const isLoginPage =
      location.pathname.includes("/login") ||
      location.hash.includes("#/login") ||
      hasPassword;
    const jwtRegex = /eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}/;
    let authToken = "";
    const scanStorage = (store) => {
      if (!store) return "";
      const preferredKeys = [];
      const otherKeys = [];
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        if (!k) continue;
        if (/token|auth|jwt|user/i.test(k)) preferredKeys.push(k);
        else otherKeys.push(k);
      }
      for (const k of [...preferredKeys, ...otherKeys]) {
        try {
          const v = store.getItem(k) || "";
          const m = v.match(jwtRegex);
          if (m) return m[0];
        } catch {}
      }
      return "";
    };
    try {
      authToken = scanStorage(localStorage) || scanStorage(sessionStorage);
    } catch {}
    let apiBase = "";
    try {
      const entries = performance.getEntriesByType("resource");
      for (let i = entries.length - 1; i >= 0; i--) {
        const u = entries[i]?.name || "";
        const idx = u.indexOf("/admin/api/");
        if (idx !== -1) {
          apiBase = u.slice(0, idx + "/admin/api".length);
          break;
        }
      }
    } catch {}
    return { url: location.href, isLoginPage, authToken, apiBase };
  })()`);

  if (pageState.isLoginPage) {
    pageBridge.connection.close();
    return {
      ok: false,
      status: "need_login",
      targetId: apiTab.id,
      targetUrl: pageState.url || apiTab.url,
      message: "当前标签页处于登录页，请先完成登录再操作转换值集合。",
    };
  }

  const isEditor = isEditorTab(apiTab, options.editorUrl);
  const resolvedApiBase = isEditor
    ? pageState.apiBase || deriveAdminApiBase(options.adminUrl) || deriveAdminApiBase(options.previewUrl)
    : "/admin/api";

  if (isEditor && !resolvedApiBase) {
    pageBridge.connection.close();
    return {
      ok: false,
      status: "need_admin_tab",
      targetId: apiTab.id,
      targetUrl: pageState.url || apiTab.url,
      message:
        "已连接 IDE 标签页，但尚未检测到后端 /admin/api 基址（请先在 IDE 中打开任意页面，或打开已登录的管理端/业务应用标签页）。",
    };
  }

  const baseHeaders: Record<string, string> = {};
  if (pageState.authToken) {
    baseHeaders["Authorization"] = `Bearer ${pageState.authToken}`;
  }

  const apiFetch = async (
    apiPath: string,
    method: "GET" | "POST" = "GET",
    body?: unknown
  ): Promise<PageFetchResult> => {
    const normalizedPath = apiPath.startsWith("/admin/api")
      ? apiPath.slice("/admin/api".length)
      : apiPath;
    const fullUrl = `${resolvedApiBase}${normalizedPath}`;
    return await pageBridge.fetch({
      url: fullUrl,
      method,
      headers:
        method === "POST"
          ? { ...baseHeaders, "Content-Type": "application/json" }
          : baseHeaders,
      ...(body !== undefined ? { body } : {}),
    });
  };

  return {
    ok: true,
    tab: { ...apiTab, id: apiTab.id },
    pageBridge,
    pageState: { url: pageState.url || apiTab.url || "", authToken: pageState.authToken },
    apiFetch,
  };
}

/**
 * 搜索、查看或批量创建/补齐转换值集合（TZTransformCollection + TZTransformInfo + TZTransformLng）。
 */
export async function ensureTransforms(
  options: EnsureTransformsOptions = {},
  deps: TransformActionsDeps = {}
): Promise<EnsureTransformsResult> {
  const keyword = options.keyword?.trim() || "";
  const collectionCode = options.collectionCode?.trim() || "";
  const collectionDesc = options.collectionDesc?.trim() || "";
  const parCollectCode = options.parCollectCode?.trim() || "";
  const items = options.items || [];
  const limit = Math.min(Math.max(options.limit ?? 30, 1), 200);
  const offset = Math.max(options.offset ?? 0, 0);

  if (items.length > 0 && !collectionCode) {
    throw new Error("批量写入转换值枚举时必须提供 collectionCode。");
  }

  const conn = await openAndConnectApiTab(options, deps);
  if (!conn.ok) {
    return {
      success: false,
      status: conn.status,
      ...(collectionCode ? { collectionCode } : {}),
      ...(conn.targetId ? { targetId: conn.targetId } : {}),
      ...(conn.targetUrl ? { targetUrl: conn.targetUrl } : {}),
      message: conn.message,
    };
  }

  const { pageBridge, tab, pageState, apiFetch } = conn;
  try {
    // 模式 1：不传 collectionCode -> 搜全量转换值集合摘要（/transform/summary）
    if (!collectionCode) {
      const resp = await apiFetch("/transform/summary", "GET");
      if (isUnauthorizedResponse(resp)) {
        return {
          success: false,
          status: "need_login",
          targetId: tab.id,
          targetUrl: pageState.url,
          message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再查询转换值集合。",
        };
      }
      const rawList = extractArray(resp.data);
      const kwLower = keyword.toLowerCase();
      const filtered: TransformSummaryItem[] = rawList
        .map((r) => ({
          id: String(r.id ?? r.Id ?? "").trim(),
          code: String(r.code ?? r.CollectionCode ?? "").trim(),
          name: String(r.name ?? r.CollectionDesc ?? "").trim(),
        }))
        .filter((item) => {
          if (!item.code) return false;
          if (!kwLower) return true;
          return item.code.toLowerCase().includes(kwLower) || item.name.toLowerCase().includes(kwLower);
        });

      const sliced = filtered.slice(offset, offset + limit);
      const hasMore = offset + sliced.length < filtered.length;

      return {
        success: true,
        status: "searched",
        ...(keyword ? { keyword } : {}),
        totalCollections: filtered.length,
        returnedCount: sliced.length,
        ...(hasMore ? { truncated: true, nextOffset: offset + sliced.length } : {}),
        collections: sliced,
        targetId: tab.id,
        targetUrl: pageState.url,
        message: `共匹配 ${filtered.length} 个转换值集合（本次返回 ${sliced.length} 个）。可传 collectionCode 查看具体枚举项，或传 collectionCode + items 快速创建/补齐。`,
      };
    }

    // 查询目标转换值集合
    const collResp = await apiFetch(
      buildTzParamsUrl(
        `${TRANSFORM_BASE}/searchList`,
        { "CollectionCode-operator": "01", "CollectionCode-value": collectionCode },
        "Id,CollectionCode,CollectionDesc,Active,ParCollectCode",
        10
      ),
      "GET"
    );
    if (isUnauthorizedResponse(collResp)) {
      return {
        success: false,
        status: "need_login",
        collectionCode,
        targetId: tab.id,
        targetUrl: pageState.url,
        message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再操作转换值集合。",
      };
    }

    const collRow = extractArray(collResp.data).find(
      (c) => String(c.CollectionCode ?? "").trim() === collectionCode
    );
    let collectionId = String(collRow?.Id ?? "").trim();
    let createdCollection = false;

    // 模式 2：只读查看详情（未传 items）
    if (items.length === 0) {
      if (!collectionId) {
        return {
          success: false,
          status: "not_found",
          collectionCode,
          targetId: tab.id,
          targetUrl: pageState.url,
          message: `未找到转换值集合「${collectionCode}」，可传入 items 直接创建。`,
        };
      }

      const [infoResp, lngResp] = await Promise.all([
        apiFetch(
          buildTzParamsUrl(
            `${TRANSFORM_BASE}/${encodeURIComponent(collectionId)}/TZTransformInfo/searchList`,
            {},
            "Id,CollectionId,TransformValue,TransformLabel,TransformLongLabel,Sort,Active,ParTransValue",
            500
          ),
          "GET"
        ),
        apiFetch(
          buildTzParamsUrl(
            `${TRANSFORM_BASE}/${encodeURIComponent(collectionId)}/TZTransformLng/searchList`,
            {},
            "Id,CollectionId,TransformValue,TransformLabel,TransformLongLabel,Language,Active,ParTransValue",
            500
          ),
          "GET"
        ),
      ]);

      const enMap = new Map<string, { label: string; longLabel: string }>();
      for (const l of extractArray(lngResp.data)) {
        if (String(l.Language ?? "").trim().toLowerCase() === "en") {
          const val = String(l.TransformValue ?? "").trim();
          if (val) {
            enMap.set(val, {
              label: String(l.TransformLabel ?? "").trim(),
              longLabel: String(l.TransformLongLabel ?? "").trim(),
            });
          }
        }
      }

      const optionsList: TransformOptionDetail[] = extractArray(infoResp.data)
        .map((r) => {
          const value = String(r.TransformValue ?? "").trim();
          const en = enMap.get(value);
          const sortNum = r.Sort !== undefined && r.Sort !== "" ? Number(r.Sort) : undefined;
          return {
            id: String(r.Id ?? "").trim() || undefined,
            value,
            label: String(r.TransformLabel ?? "").trim(),
            ...(String(r.TransformLongLabel ?? "").trim()
              ? { longLabel: String(r.TransformLongLabel).trim() }
              : {}),
            ...(sortNum !== undefined && !Number.isNaN(sortNum) ? { sort: sortNum } : {}),
            active: String(r.Active ?? "Y").trim().toUpperCase() !== "N",
            ...(String(r.ParTransValue ?? "").trim()
              ? { parTransValue: String(r.ParTransValue).trim() }
              : {}),
            ...(en?.label ? { enLabel: en.label } : {}),
            ...(en?.longLabel ? { enLongLabel: en.longLabel } : {}),
          };
        })
        .sort((a, b) => (a.sort ?? 9999) - (b.sort ?? 9999));

      return {
        success: true,
        status: "inspected",
        collectionCode,
        collectionDesc: String(collRow?.CollectionDesc ?? "").trim(),
        ...(String(collRow?.ParCollectCode ?? "").trim()
          ? { parCollectCode: String(collRow?.ParCollectCode).trim() }
          : {}),
        collectionId,
        options: optionsList,
        targetId: tab.id,
        targetUrl: pageState.url,
        message: `已获取转换值集合「${collectionCode}」（共 ${optionsList.length} 个枚举项）。`,
      };
    }

    // 模式 3：创建/补齐转换值集合及枚举项
    if (!collectionId) {
      const colData: Record<string, string> = {
        "CollectionCode-value": collectionCode,
        "CollectionDesc-value": collectionDesc || collectionCode,
        "Active-value": "Y",
      };
      if (parCollectCode) colData["ParCollectCode-value"] = parCollectCode;

      const addColResp = await apiFetch(`${TRANSFORM_BASE}/addObj`, "POST", {
        dataset: "",
        data: colData,
      });
      if (isUnauthorizedResponse(addColResp)) {
        return {
          success: false,
          status: "need_login",
          collectionCode,
          targetId: tab.id,
          targetUrl: pageState.url,
          message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再创建转换值集合。",
        };
      }
      if (isBusinessError(addColResp)) {
        throw new Error(
          `创建转换值集合「${collectionCode}」失败 (HTTP ${addColResp.status}): ${JSON.stringify(addColResp.data).slice(0, 300)}`
        );
      }
      collectionId = extractCreatedId(addColResp.data);
      if (!collectionId) {
        const retryResp = await apiFetch(
          buildTzParamsUrl(
            `${TRANSFORM_BASE}/searchList`,
            { "CollectionCode-operator": "01", "CollectionCode-value": collectionCode },
            "Id,CollectionCode",
            10
          ),
          "GET"
        );
        collectionId = String(extractArray(retryResp.data)[0]?.Id ?? "").trim();
      }
      if (!collectionId) {
        throw new Error(`转换值集合「${collectionCode}」已提交创建，但未能取回新建记录 Id。`);
      }
      createdCollection = true;
    }

    // 查出已有枚举项与英文多语言记录以便幂等去重
    const [existingInfoResp, existingLngResp] = await Promise.all([
      apiFetch(
        buildTzParamsUrl(
          `${TRANSFORM_BASE}/${encodeURIComponent(collectionId)}/TZTransformInfo/searchList`,
          {},
          "Id,TransformValue,ParTransValue",
          500
        ),
        "GET"
      ),
      apiFetch(
        buildTzParamsUrl(
          `${TRANSFORM_BASE}/${encodeURIComponent(collectionId)}/TZTransformLng/searchList`,
          {},
          "Id,TransformValue,Language,ParTransValue",
          500
        ),
        "GET"
      ),
    ]);

    const existingValues = new Set<string>();
    for (const r of extractArray(existingInfoResp.data)) {
      const val = String(r.TransformValue ?? "").trim();
      const par = String(r.ParTransValue ?? "").trim();
      if (val) existingValues.add(`${par}::${val}`);
    }

    const existingEnValues = new Set<string>();
    for (const r of extractArray(existingLngResp.data)) {
      if (String(r.Language ?? "").trim().toLowerCase() === "en") {
        const val = String(r.TransformValue ?? "").trim();
        const par = String(r.ParTransValue ?? "").trim();
        if (val) existingEnValues.add(`${par}::${val}`);
      }
    }

    const results: EnsureTransformItemResult[] = [];
    for (let i = 0; i < items.length; i++) {
      const raw = items[i];
      const value = raw.value.trim();
      const label = raw.label.trim();
      const longLabel = raw.longLabel?.trim() || label;
      const enLabel = raw.enLabel?.trim() || "";
      const enLongLabel = raw.enLongLabel?.trim() || enLabel;
      const parTransValue = raw.parTransValue?.trim() || "";
      const sort = raw.sort !== undefined ? raw.sort : i + 1;
      const active = raw.active === false ? "N" : "Y";
      if (!value || !label) continue;

      const dedupeKey = `${parTransValue}::${value}`;
      let status: "created" | "existing" = "existing";

      if (!existingValues.has(dedupeKey)) {
        const infoData: Record<string, string> = {
          "CollectionId-value": collectionId,
          "TransformValue-value": value,
          "TransformLabel-value": label,
          "TransformLongLabel-value": longLabel,
          "Sort-value": String(sort),
          "Active-value": active,
        };
        if (parTransValue) infoData["ParTransValue-value"] = parTransValue;

        const addInfoResp = await apiFetch(
          `${TRANSFORM_BASE}/${encodeURIComponent(collectionId)}/TZTransformInfo/addObj`,
          "POST",
          { dataset: "", data: infoData }
        );
        if (isUnauthorizedResponse(addInfoResp)) {
          return {
            success: false,
            status: "need_login",
            collectionCode,
            collectionId,
            targetId: tab.id,
            targetUrl: pageState.url,
            message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再操作转换值集合。",
          };
        }
        if (isBusinessError(addInfoResp)) {
          throw new Error(
            `写入转换值「${collectionCode}.${value}」失败 (HTTP ${addInfoResp.status}): ${JSON.stringify(addInfoResp.data).slice(0, 300)}`
          );
        }
        existingValues.add(dedupeKey);
        status = "created";
      }

      let createdEn = false;
      if (enLabel && !existingEnValues.has(dedupeKey)) {
        const lngData: Record<string, string> = {
          "CollectionId-value": collectionId,
          "TransformValue-value": value,
          "TransformLabel-value": enLabel,
          "TransformLongLabel-value": enLongLabel,
          "Language-value": "en",
          "Active-value": active,
        };
        if (parTransValue) lngData["ParTransValue-value"] = parTransValue;

        const addLngResp = await apiFetch(
          `${TRANSFORM_BASE}/${encodeURIComponent(collectionId)}/TZTransformLng/addObj`,
          "POST",
          { dataset: "", data: lngData }
        );
        if (isUnauthorizedResponse(addLngResp)) {
          return {
            success: false,
            status: "need_login",
            collectionCode,
            collectionId,
            targetId: tab.id,
            targetUrl: pageState.url,
            message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再操作转换值集合。",
          };
        }
        if (isBusinessError(addLngResp)) {
          throw new Error(
            `写入转换值英文多语言「${collectionCode}.${value}」失败 (HTTP ${addLngResp.status}): ${JSON.stringify(addLngResp.data).slice(0, 300)}`
          );
        }
        existingEnValues.add(dedupeKey);
        createdEn = true;
      }

      results.push({
        value,
        label,
        status,
        ...(createdEn ? { createdEn: true } : {}),
      });
    }

    const createdCount = results.filter((r) => r.status === "created").length;
    return {
      success: true,
      status: "ensured",
      collectionCode,
      collectionDesc: collectionDesc || String(collRow?.CollectionDesc ?? collectionCode),
      ...(parCollectCode ? { parCollectCode } : {}),
      collectionId,
      createdCollection,
      items: results,
      targetId: tab.id,
      targetUrl: pageState.url,
      message: `转换值集合「${collectionCode}」${createdCollection ? "已新建并" : ""}就绪：处理 ${results.length} 个枚举项（新增 ${createdCount} 项），可直接填入 Transform 组件或 GridPlus 列的 transformCode 属性。`,
    };
  } finally {
    pageBridge.connection.close();
  }
}

/**
 * 删除指定转换值集合下的枚举项，或删除整个转换值集合（含预览确认门禁）。
 */
export async function deleteTransforms(
  options: DeleteTransformsOptions,
  deps: TransformActionsDeps = {}
): Promise<DeleteTransformsResult> {
  const collectionCode = options.collectionCode.trim();
  const values = (options.values || []).map((v) => v.trim()).filter(Boolean);
  const deleteCollection = Boolean(options.deleteCollection);
  const confirm = options.confirm === true;

  if (!collectionCode) {
    throw new Error("delete_transforms 需要提供 collectionCode。");
  }
  if (!deleteCollection && values.length === 0) {
    throw new Error("delete_transforms 需要指定要删除的 values 列表，或显式设置 deleteCollection: true 以删除整个集合。");
  }

  const conn = await openAndConnectApiTab(options, deps);
  if (!conn.ok) {
    return {
      success: false,
      status: conn.status,
      collectionCode,
      ...(conn.targetId ? { targetId: conn.targetId } : {}),
      ...(conn.targetUrl ? { targetUrl: conn.targetUrl } : {}),
      message: conn.message,
    };
  }

  const { pageBridge, tab, pageState, apiFetch } = conn;
  try {
    const collResp = await apiFetch(
      buildTzParamsUrl(
        `${TRANSFORM_BASE}/searchList`,
        { "CollectionCode-operator": "01", "CollectionCode-value": collectionCode },
        "Id,CollectionCode,CollectionDesc",
        10
      ),
      "GET"
    );
    if (isUnauthorizedResponse(collResp)) {
      return {
        success: false,
        status: "need_login",
        collectionCode,
        targetId: tab.id,
        targetUrl: pageState.url,
        message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再删除转换值集合。",
      };
    }

    const collRow = extractArray(collResp.data).find(
      (c) => String(c.CollectionCode ?? "").trim() === collectionCode
    );
    const collectionId = String(collRow?.Id ?? "").trim();
    if (!collectionId) {
      return {
        success: false,
        status: "not_found",
        collectionCode,
        targetId: tab.id,
        targetUrl: pageState.url,
        message: `未找到转换值集合「${collectionCode}」。`,
      };
    }

    const infoResp = await apiFetch(
      buildTzParamsUrl(
        `${TRANSFORM_BASE}/${encodeURIComponent(collectionId)}/TZTransformInfo/searchList`,
        {},
        "Id,TransformValue,TransformLabel",
        500
      ),
      "GET"
    );
    if (isUnauthorizedResponse(infoResp)) {
      return {
        success: false,
        status: "need_login",
        collectionCode,
        collectionId,
        targetId: tab.id,
        targetUrl: pageState.url,
        message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再删除转换值集合。",
      };
    }

    const valueSet = new Set(values);
    const targets: DeleteTransformTargetSummary[] = extractArray(infoResp.data)
      .filter((r) => {
        const val = String(r.TransformValue ?? "").trim();
        if (!deleteCollection && !valueSet.has(val)) return false;
        return Boolean(String(r.Id ?? "").trim());
      })
      .map((r) => ({
        id: String(r.Id).trim(),
        value: String(r.TransformValue ?? "").trim(),
        label: String(r.TransformLabel ?? "").trim(),
      }));

    if (!deleteCollection && targets.length === 0) {
      return {
        success: false,
        status: "not_found",
        collectionCode,
        collectionId,
        deleteCollection: false,
        targets: [],
        targetId: tab.id,
        targetUrl: pageState.url,
        message: `转换值集合「${collectionCode}」中未找到匹配的枚举项（values: ${values.join(", ")}）。`,
      };
    }

    if (!confirm) {
      const previewList = targets
        .slice(0, 15)
        .map((t) => `${t.value}="${t.label}"`)
        .join("、");
      const moreSuffix = targets.length > 15 ? ` 等共 ${targets.length} 项` : "";
      const actionDesc = deleteCollection
        ? `永久删除整个转换值集合「${collectionCode}」及其下全部 ${targets.length} 个枚举项`
        : `永久删除转换值集合「${collectionCode}」中的 ${targets.length} 个枚举项`;
      return {
        success: false,
        status: "confirmation_required",
        collectionCode,
        collectionId,
        deleteCollection,
        targets,
        targetId: tab.id,
        targetUrl: pageState.url,
        message: `⚠️ 删除转换值集合操作不可逆。即将${actionDesc}${targets.length > 0 ? `（${previewList}${moreSuffix}）` : ""}。请先向用户展示上述待删清单并取得明确确认后，再携带 confirm: true 重新调用 delete_transforms。`,
      };
    }

    for (const t of targets) {
      const delResp = await apiFetch(
        `${TRANSFORM_BASE}/${encodeURIComponent(collectionId)}/TZTransformInfo/deleteObj/${encodeURIComponent(t.id)}`,
        "POST",
        {}
      );
      if (isUnauthorizedResponse(delResp)) {
        return {
          success: false,
          status: "need_login",
          collectionCode,
          collectionId,
          targetId: tab.id,
          targetUrl: pageState.url,
          message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再重试删除。",
        };
      }
      if (isBusinessError(delResp)) {
        throw new Error(
          `删除转换值「${collectionCode}.${t.value}」(id=${t.id}) 失败 (HTTP ${delResp.status}): ${JSON.stringify(delResp.data).slice(0, 300)}`
        );
      }
    }

    let deletedCollection = false;
    if (deleteCollection) {
      const delColResp = await apiFetch(
        `${TRANSFORM_BASE}/deleteObj/${encodeURIComponent(collectionId)}`,
        "POST",
        {}
      );
      if (isUnauthorizedResponse(delColResp)) {
        return {
          success: false,
          status: "need_login",
          collectionCode,
          collectionId,
          targetId: tab.id,
          targetUrl: pageState.url,
          message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再重试删除。",
        };
      }
      if (isBusinessError(delColResp)) {
        throw new Error(
          `删除转换值集合「${collectionCode}」(id=${collectionId}) 失败 (HTTP ${delColResp.status}): ${JSON.stringify(delColResp.data).slice(0, 300)}`
        );
      }
      deletedCollection = true;
    }

    return {
      success: true,
      status: "deleted",
      collectionCode,
      collectionId,
      deleteCollection,
      targets,
      deletedCount: targets.length,
      deletedCollection,
      targetId: tab.id,
      targetUrl: pageState.url,
      message: deletedCollection
        ? `已删除整个转换值集合「${collectionCode}」及其下 ${targets.length} 个枚举项。`
        : `已从转换值集合「${collectionCode}」删除 ${targets.length} 个枚举项。`,
    };
  } finally {
    pageBridge.connection.close();
  }
}
