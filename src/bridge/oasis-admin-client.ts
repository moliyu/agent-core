import { OasisAgentCore } from "../index.js";
import { PageBridge, PageFetchResult } from "./page-bridge.js";
import { getActiveBrowserSessionProvider } from "./page-transport.js";
import {
  BrowserTabSummary,
  findMatchingBrowserTab,
  isBlankTabUrl,
  isHashRoutedAppUrl,
  listPageTabs,
  openBrowserTab,
} from "./cdp-tabs.js";

export interface AdminApiSessionDeps {
  listTabs?: (port: number) => Promise<BrowserTabSummary[]>;
  openTab?: (port: number, url: string) => Promise<string | void>;
  connectTab?: (port: number, targetId: string) => Promise<PageBridge>;
}

export interface AdminApiSessionOptions {
  port?: number;
  targetId?: string;
  urlMatch?: string;
  adminUrl?: string;
  previewUrl?: string;
  editorUrl?: string;
  /** 缺少标签页时的提示文案 */
  needAdminTabMessage?: string;
  /** 处于登录页时的提示文案 */
  needLoginMessage?: string;
}

export type AdminApiFetch = (
  apiPath: string,
  method?: "GET" | "POST",
  body?: unknown
) => Promise<PageFetchResult>;

export type AdminApiSessionResult =
  | {
      ok: true;
      tab: BrowserTabSummary & { id: string };
      pageBridge: PageBridge;
      pageState: { url: string; authToken: string; apiBase: string };
      apiFetch: AdminApiFetch;
    }
  | {
      ok: false;
      status: "need_admin_tab" | "need_login";
      targetId?: string;
      targetUrl?: string;
      message: string;
    };

export function unwrapJsonPayload(payload: unknown): unknown {
  if (typeof payload !== "string") return payload;
  const trimmed = payload.trim();
  if (!trimmed || (trimmed[0] !== "{" && trimmed[0] !== "[")) return payload;
  try {
    return JSON.parse(trimmed);
  } catch {
    return payload;
  }
}

export function extractRows(payload: unknown): Array<Record<string, any>> {
  const resolved = unwrapJsonPayload(payload);
  if (Array.isArray(resolved)) {
    return resolved.filter((item) => item && typeof item === "object");
  }
  if (!resolved || typeof resolved !== "object") return [];
  const obj = resolved as Record<string, any>;
  for (const key of ["root", "rows", "list", "items", "records"]) {
    if (Array.isArray(obj[key])) {
      return obj[key].filter((item: unknown) => item && typeof item === "object");
    }
  }
  if (
    obj.data !== undefined &&
    obj.data !== null &&
    (typeof obj.data === "object" || typeof obj.data === "string")
  ) {
    return extractRows(obj.data);
  }
  return [];
}

export function extractCreatedId(payload: unknown): string {
  const resolved = unwrapJsonPayload(payload);
  if (!resolved || typeof resolved !== "object") return "";
  const obj = resolved as Record<string, any>;
  for (const key of ["Id", "id"]) {
    const val = obj[key];
    if (typeof val === "string" && val.trim()) return val.trim();
    if (typeof val === "number" && Number.isFinite(val)) return String(val);
  }
  if (
    obj.data !== undefined &&
    obj.data !== null &&
    (typeof obj.data === "object" || typeof obj.data === "string")
  ) {
    return extractCreatedId(obj.data);
  }
  return "";
}

export function buildTzParamsUrl(
  apiPath: string,
  condition: Record<string, unknown>,
  resultFld: string,
  limit = 500,
  order: Record<string, string> = {}
): string {
  const params = new URLSearchParams({
    tzParams: JSON.stringify({
      resultFld,
      sort: order,
      condition,
      dataset: "",
      page: 1,
      limit,
      resultCount: true,
    }),
  });
  return `${apiPath}?${params.toString()}`;
}

export function isUnauthorizedResponse(resp: PageFetchResult): boolean {
  const data = unwrapJsonPayload(resp.data);
  const code = data && typeof data === "object" ? (data as any).code : undefined;
  return resp.status === 401 || code === 401 || code === "401";
}

export function isBusinessError(resp: PageFetchResult): boolean {
  if (!resp.ok) return true;
  const data = unwrapJsonPayload(resp.data);
  const code = data && typeof data === "object" ? (data as any).code : undefined;
  return code !== undefined && String(code) !== "0";
}

export function isEditorTab(tab: BrowserTabSummary, editorUrl?: string): boolean {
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

export function deriveAdminApiBase(url?: string): string {
  if (!url || !/^https?:\/\//i.test(url.trim())) return "";
  try {
    return `${new URL(url.trim()).origin}/admin/api`;
  } catch {
    return "";
  }
}

export function selectAdminApiTab(
  tabs: BrowserTabSummary[],
  options: Pick<
    AdminApiSessionOptions,
    "targetId" | "urlMatch" | "adminUrl" | "previewUrl" | "editorUrl"
  >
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

  // 1. 优先复用当前环境已登录的 IDE 标签页（持有有效 Bearer Token 且放行 CORS，无需额外打开管理端）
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

export const INSPECT_ADMIN_SESSION_SCRIPT = `(() => {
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
    const entries = performance.getEntriesByType("resource") || [];
    for (let i = entries.length - 1; i >= 0; i--) {
      const u = String(entries[i]?.name || "");
      const idx = u.indexOf("/admin/api/");
      if (idx !== -1) {
        apiBase = u.slice(0, idx + "/admin/api".length);
        break;
      }
    }
  } catch {}
  return { url: location.href, isLoginPage, authToken, apiBase };
})()`;

/**
 * 统一连接 Oasis /admin/api 会话：
 * 1. 自动选择可用标签页（IDE -> 管理端 -> 业务应用），无可用页且配置了 adminUrl/previewUrl 时自动新开标签页；
 * 2. 使用可见密码框检测与路由判断拦截登录页；
 * 3. 自动提取 Bearer Token 与 /admin/api 基址；
 * 4. 封装 apiFetch，POST 请求自动补齐 Content-Type: application/json。
 */
export async function connectAdminApiSession(
  options: AdminApiSessionOptions,
  deps: AdminApiSessionDeps = {}
): Promise<AdminApiSessionResult> {
  const port = options.port ?? 9222;
  const activeProvider = getActiveBrowserSessionProvider();
  const getTabs =
    deps.listTabs ??
    (activeProvider
      ? () => activeProvider.listTabs()
      : (p: number) => listPageTabs(p));
  const openNewTab =
    deps.openTab ??
    (activeProvider
      ? async (_p: number, url: string) => (await activeProvider.openTab(url)).id
      : (p: number, url: string) => openBrowserTab(p, url));
  const connectToTab =
    deps.connectTab ??
    (activeProvider
      ? (_p: number, targetId: string) => activeProvider.connectTab(targetId)
      : (p: number, targetId: string) =>
          OasisAgentCore.connect({
            port: p,
            preferredTargetId: targetId,
            targetFilter: (t) => t.id === targetId,
            includeNonEditor: true,
          }));

  let tabs = await getTabs(port);
  let apiTab = selectAdminApiTab(tabs, options);

  const openUrl = options.adminUrl?.trim() || options.previewUrl?.trim() || "";
  if (!apiTab && openUrl) {
    const newId = await openNewTab(port, openUrl);
    tabs = await getTabs(port);
    apiTab = (newId ? tabs.find((t) => t.id === newId) : undefined) || selectAdminApiTab(tabs, options);
  }

  if (!apiTab?.id) {
    return {
      ok: false,
      status: "need_admin_tab",
      message:
        options.needAdminTabMessage ||
        "调试 Chrome 中尚未打开已登录的 IDE、管理端或业务应用标签页。请在调试 Chrome 中「新建一个标签页」打开并登录 Oasis IDE（或管理端/业务应用），完成后回复「已登录」再重试。",
    };
  }

  const pageBridge = await connectToTab(port, apiTab.id);
  const pageState = await pageBridge.evaluate<{
    url: string;
    isLoginPage: boolean;
    authToken: string;
    apiBase?: string;
  }>(INSPECT_ADMIN_SESSION_SCRIPT);

  if (pageState.isLoginPage) {
    pageBridge.connection.close();
    return {
      ok: false,
      status: "need_login",
      targetId: apiTab.id,
      targetUrl: pageState.url || apiTab.url,
      message:
        options.needLoginMessage ||
        "当前标签页处于登录页，请先在调试 Chrome 中完成登录，然后回复「已登录」再重试。",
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

  const baseHeaders: Record<string, string> = {
    Accept: "application/json, text/plain, */*",
  };
  if (pageState.authToken) {
    baseHeaders["Authorization"] = `Bearer ${pageState.authToken}`;
  }

  const apiFetch: AdminApiFetch = async (
    apiPath: string,
    method: "GET" | "POST" = "GET",
    body?: unknown
  ): Promise<PageFetchResult> => {
    const fullUrl = /^https?:\/\//i.test(apiPath)
      ? apiPath
      : `${resolvedApiBase}${
          apiPath.startsWith("/admin/api")
            ? apiPath.slice("/admin/api".length)
            : apiPath.startsWith("/")
              ? apiPath
              : `/${apiPath}`
        }`;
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
    pageState: {
      url: pageState.url || apiTab.url || "",
      authToken: pageState.authToken,
      apiBase: resolvedApiBase,
    },
    apiFetch,
  };
}

export interface AddMessageInfoParams {
  collectionId: string;
  language: string;
  messageCode: string;
  messageDesc: string;
  tagCode: string;
  activeFlg?: string;
}

/**
 * 统一写入 TZMessageInfo 词条（保留后端字段名 Lanuage-value）。
 */
export async function addMessageInfo(
  apiFetch: AdminApiFetch,
  params: AddMessageInfoParams
): Promise<PageFetchResult> {
  return await apiFetch(
    `/system/TZMessageCollection/TZMessageCollection/${encodeURIComponent(params.collectionId)}/TZMessageInfo/addObj`,
    "POST",
    {
      dataset: "",
      data: {
        "CollectionId-value": params.collectionId,
        "Lanuage-value": params.language,
        "MessageCode-value": params.messageCode,
        "MessageDesc-value": params.messageDesc,
        "TagCode-value": params.tagCode,
        "ActiveFlg-value": params.activeFlg ?? "Y",
      },
    }
  );
}
