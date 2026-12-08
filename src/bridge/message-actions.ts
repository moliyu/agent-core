import { OasisAgentCore } from "../index.js";
import { PageBridge, PageFetchResult } from "./page-bridge.js";
import { findMatchingBrowserTab, isBlankTabUrl, BrowserTabSummary } from "../tools/oasis-editor-tools.js";
import { isHashRoutedAppUrl } from "./menu-actions.js";

export interface MessageItemInput {
  /** 消息编码（如 "SubmitOrder"、"OrderTitle"），最终 TagCode 为 "{collectionCode}.{code}" */
  code: string;
  /** 中文文案（zh-CN） */
  zhCN: string;
  /** 可选：英文文案（en）；提供时会一并写入 en 词条 */
  en?: string;
}

export interface EnsureMessagesOptions {
  /** 可选：业务模块名（BM Name）。单独传 bmName 不传 items 时，查询该 BM 下已加载的全部消息集合 */
  bmName?: string;
  /** 可选：消息集合编码（通常为当前 BM 下的主 BE 或子 BE 名称） */
  collectionCode?: string;
  /** 可选：新建消息集合时的描述（默认与 collectionCode 相同） */
  collectionDesc?: string;
  /** 可选：要批量创建或补齐的词条列表；省略时为只读查询模式 */
  items?: MessageItemInput[];
  /** 可选：只读查询时的语言（默认 "zh-CN"） */
  locale?: string;
  /** 可选：指定管理端或业务应用标签页 targetId */
  targetId?: string;
  /** 可选：按 URL 或标题匹配标签页 */
  urlMatch?: string;
  /** Chrome 远程调试端口，默认 9222 */
  port?: number;
  /** 工作区配置的 preview.adminUrl（可选） */
  adminUrl?: string;
  /** 工作区配置的 preview.url（可选） */
  previewUrl?: string;
  /** 工作区配置的 editor.url（用于排除 IDE 标签页） */
  editorUrl?: string;
}

export interface EnsureMessageItemResult {
  code: string;
  tagCode: string;
  propValue: { _type: "MessageCollection"; value: string };
  createdLanguages: string[];
  existingLanguages: string[];
}

export interface EnsureMessagesResult {
  success: boolean;
  status: "inspected" | "ensured" | "need_admin_tab" | "need_login";
  message: string;
  bmName?: string;
  collectionCode?: string;
  collectionId?: string;
  createdCollection?: boolean;
  /** 查询模式返回的集合字典：{ [collectionCode]: { [messageCode]: label } } */
  collections?: Record<string, Record<string, string>>;
  /** 写入模式返回的逐条结果 */
  items?: EnsureMessageItemResult[];
  targetId?: string;
  targetUrl?: string;
}

export interface DeleteMessagesOptions {
  /** 要删除词条或整集合的目标消息集合编码（CollectionCode） */
  collectionCode: string;
  /** 要删除的 MessageCode 列表（省略且 deleteCollection=true 时删除整个集合） */
  codes?: string[];
  /** 可选：限定只删除指定语言（如 ["en"]）；省略时删除该 MessageCode 下所有语言记录 */
  languages?: string[];
  /** 是否删除整个消息集合（默认 false；为 true 时将清空集合下所有词条并删除集合本身） */
  deleteCollection?: boolean;
  /** 安全门禁：默认 false 仅预览待删除清单，必须获得用户明确确认后传 true 才执行真实删除 */
  confirm?: boolean;
  /** 可选：指定管理端或业务应用标签页 targetId */
  targetId?: string;
  /** 可选：按 URL 或标题匹配标签页 */
  urlMatch?: string;
  /** Chrome 远程调试端口，默认 9222 */
  port?: number;
  /** 工作区配置的 preview.adminUrl（可选） */
  adminUrl?: string;
  /** 工作区配置的 preview.url（可选） */
  previewUrl?: string;
  /** 工作区配置的 editor.url（用于排除 IDE 标签页） */
  editorUrl?: string;
}

export interface DeleteMessageTargetSummary {
  id: string;
  code: string;
  tagCode: string;
  language: string;
  text: string;
}

export interface DeleteMessagesResult {
  success: boolean;
  status:
    | "confirmation_required"
    | "deleted"
    | "not_found"
    | "need_admin_tab"
    | "need_login";
  message: string;
  collectionCode: string;
  collectionId?: string;
  deleteCollection?: boolean;
  targets?: DeleteMessageTargetSummary[];
  deletedCount?: number;
  deletedCollection?: boolean;
  targetId?: string;
  targetUrl?: string;
}

export interface MessageActionsDeps {
  listTabs?: (port: number) => Promise<BrowserTabSummary[]>;
  openTab?: (port: number, url: string) => Promise<string | void>;
  connectTab?: (port: number, targetId: string) => Promise<PageBridge>;
}

function extractArray(payload: unknown): any[] {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== "object") return [];
  const obj = payload as Record<string, any>;
  if (Array.isArray(obj.data?.root)) return obj.data.root;
  if (Array.isArray(obj.data?.data)) return obj.data.data;
  if (Array.isArray(obj.data)) return obj.data;
  if (Array.isArray(obj.root)) return obj.root;
  return [];
}

function extractCreatedId(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  const obj = payload as Record<string, any>;
  const candidates = [
    obj.data?.Id,
    obj.data?.id,
    obj.data?.data?.Id,
    obj.data?.data?.id,
    obj.Id,
    obj.id,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) return c.trim();
    if (typeof c === "number" && Number.isFinite(c)) return String(c);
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

  // 1. 优先复用当前环境已登录的 IDE 标签页（持有有效 Bearer Token 且服务端放行 CORS，无需额外打开管理端）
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

async function openAndConnectAdminTab(
  options: {
    port?: number;
    targetId?: string;
    urlMatch?: string;
    adminUrl?: string;
    previewUrl?: string;
    editorUrl?: string;
  },
  deps: MessageActionsDeps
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
        "调试 Chrome 中尚未打开已登录的管理端或业务应用标签页。请在调试 Chrome 中「新建一个标签页」打开并登录 Oasis 管理端（或业务应用），完成后回复「已登录」再继续操作消息集合。",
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
      message:
        "当前标签页处于登录页，请先在调试 Chrome 中完成登录，然后回复「已登录」再继续操作消息集合。",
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

function isUnauthorizedResponse(resp: PageFetchResult): boolean {
  const code = (resp.data as any)?.code;
  return resp.status === 401 || code === 401 || code === "401";
}

/**
 * 查询或批量创建/补齐消息集合（TZMessageCollection + TZMessageInfo）。
 * - 只传 bmName（或 collectionCode）且不传 items：只读查询已加载的集合与词条；
 * - 传 collectionCode + items：自动确保集合存在，幂等跳过已存在词条，批量写入缺失的 zh-CN / en 词条（无需刷新缓存）。
 */
export async function ensureMessages(
  options: EnsureMessagesOptions,
  deps: MessageActionsDeps = {}
): Promise<EnsureMessagesResult> {
  const bmName = options.bmName?.trim() || "";
  const collectionCode = options.collectionCode?.trim() || "";
  const collectionDesc = options.collectionDesc?.trim() || "";
  const items = options.items || [];
  const locale = options.locale?.trim() || "zh-CN";

  if (!bmName && !collectionCode) {
    throw new Error("ensure_messages 至少需要提供 bmName（查询模式）或 collectionCode（查询/写入模式）。");
  }
  if (items.length > 0 && !collectionCode) {
    throw new Error("批量写入消息词条时必须指定 collectionCode（通常为当前 BM 下的主 BE 或目标 BE 名称）。");
  }

  const conn = await openAndConnectAdminTab(options, deps);
  if (!conn.ok) {
    return {
      success: false,
      status: conn.status,
      ...(bmName ? { bmName } : {}),
      ...(collectionCode ? { collectionCode } : {}),
      ...(conn.targetId ? { targetId: conn.targetId } : {}),
      ...(conn.targetUrl ? { targetUrl: conn.targetUrl } : {}),
      message: conn.message,
    };
  }

  const { pageBridge, tab, pageState, apiFetch } = conn;
  try {
    // 模式 1：只读查询（未提供 items）
    if (items.length === 0) {
      if (bmName) {
        const resp = await apiFetch(
          "/system/TZMessageCollection/TZMessageCollection/getAllCollection",
          "POST",
          {
            bm: bmName,
            ...(collectionCode ? { code: [collectionCode] } : {}),
            data: locale,
          }
        );
        if (isUnauthorizedResponse(resp)) {
          return {
            success: false,
            status: "need_login",
            bmName,
            targetId: tab.id,
            targetUrl: pageState.url,
            message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再查询消息集合。",
          };
        }
        const rawData = (resp.data as any)?.data ?? resp.data ?? {};
        const collections: Record<string, Record<string, string>> =
          rawData && typeof rawData === "object" && !Array.isArray(rawData) ? rawData : {};
        const keys = Object.keys(collections);

        return {
          success: true,
          status: "inspected",
          bmName,
          ...(collectionCode ? { collectionCode } : {}),
          collections,
          targetId: tab.id,
          targetUrl: pageState.url,
          message: `已获取 BM「${bmName}」下 ${keys.length} 个消息集合（${keys.join(", ") || "暂无"}），可优先复用已有词条，缺失文案可写入该 BM 下的主 BE 或目标 BE 集合。`,
        };
      }

      // 仅按 collectionCode 查询单集合
      const resp = await apiFetch(
        "/system/TZMessageCollection/TZMessageCollection/getAllCollection",
        "POST",
        {
          bm: "",
          code: [collectionCode],
          data: locale,
        }
      );
      if (isUnauthorizedResponse(resp)) {
        return {
          success: false,
          status: "need_login",
          collectionCode,
          targetId: tab.id,
          targetUrl: pageState.url,
          message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再查询消息集合。",
        };
      }
      const rawData = (resp.data as any)?.data ?? resp.data ?? {};
      const collections: Record<string, Record<string, string>> =
        rawData && typeof rawData === "object" && !Array.isArray(rawData) ? rawData : {};
      const count = Object.keys(collections[collectionCode] || {}).length;
      return {
        success: true,
        status: "inspected",
        collectionCode,
        collections,
        targetId: tab.id,
        targetUrl: pageState.url,
        message: `已查询消息集合「${collectionCode}」（${locale}，共 ${count} 条词条）。`,
      };
    }

    // 模式 2：批量创建/补齐词条
    const collResp = await apiFetch(
      buildTzParamsUrl(
        "/system/TZMessageCollection/TZMessageCollection/searchList",
        { "CollectionCode-operator": "01", "CollectionCode-value": collectionCode },
        "Id,CollectionCode,CollectionDesc,ActiveFlg",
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
        message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再创建消息集合。",
      };
    }

    const collRow = extractArray(collResp.data).find(
      (c) => String(c.CollectionCode ?? "").trim() === collectionCode
    );
    let collectionId = String(collRow?.Id ?? "").trim();
    let createdCollection = false;

    if (!collectionId) {
      const addCollResp = await apiFetch(
        "/system/TZMessageCollection/TZMessageCollection/addObj",
        "POST",
        {
          dataset: "",
          data: {
            "CollectionCode-value": collectionCode,
            "CollectionDesc-value": collectionDesc || collectionCode,
            "ActiveFlg-value": "Y",
          },
        }
      );
      if (isUnauthorizedResponse(addCollResp)) {
        return {
          success: false,
          status: "need_login",
          collectionCode,
          targetId: tab.id,
          targetUrl: pageState.url,
          message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再创建消息集合。",
        };
      }
      if (!addCollResp.ok) {
        throw new Error(
          `创建消息集合「${collectionCode}」失败 (HTTP ${addCollResp.status}): ${JSON.stringify(addCollResp.data).slice(0, 300)}`
        );
      }
      collectionId = extractCreatedId(addCollResp.data);
      if (!collectionId) {
        const retryResp = await apiFetch(
          buildTzParamsUrl(
            "/system/TZMessageCollection/TZMessageCollection/searchList",
            { "CollectionCode-operator": "01", "CollectionCode-value": collectionCode },
            "Id,CollectionCode",
            10
          ),
          "GET"
        );
        collectionId = String(extractArray(retryResp.data)[0]?.Id ?? "").trim();
      }
      if (!collectionId) {
        throw new Error(`消息集合「${collectionCode}」已提交创建，但未能取回新建记录的 Id。`);
      }
      createdCollection = true;
    }

    // 查出该集合已有词条（含多语言）
    const existingResp = await apiFetch(
      buildTzParamsUrl(
        `/system/TZMessageCollection/TZMessageCollection/${encodeURIComponent(collectionId)}/TZMessageInfo/searchList`,
        {},
        "Id,MessageCode,TagCode,MessageDesc,Lanuage,ActiveFlg",
        500
      ),
      "GET"
    );
    if (isUnauthorizedResponse(existingResp)) {
      return {
        success: false,
        status: "need_login",
        collectionCode,
        collectionId,
        targetId: tab.id,
        targetUrl: pageState.url,
        message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再操作消息集合。",
      };
    }

    const existingMap = new Set<string>();
    for (const row of extractArray(existingResp.data)) {
      const mCode = String(row.MessageCode ?? "").trim();
      const lang = String(row.Lanuage ?? "").trim();
      if (mCode && lang) {
        existingMap.add(`${mCode}::${lang}`);
      }
    }

    // 若本次新建了集合且提供了中文描述，自动补一条自引用分组词条（供 IDE 树选择器显示分组名）
    if (createdCollection && collectionDesc && collectionDesc !== collectionCode) {
      const selfTag = `${collectionCode}.${collectionCode}`;
      if (!existingMap.has(`${collectionCode}::zh-CN`)) {
        const selfResp = await apiFetch(
          `/system/TZMessageCollection/TZMessageCollection/${encodeURIComponent(collectionId)}/TZMessageInfo/addObj`,
          "POST",
          {
            dataset: "",
            data: {
              "CollectionId-value": collectionId,
              "Lanuage-value": "zh-CN",
              "MessageCode-value": collectionCode,
              "MessageDesc-value": collectionDesc,
              "TagCode-value": selfTag,
              "ActiveFlg-value": "Y",
            },
          }
        );
        if (selfResp.ok) {
          existingMap.add(`${collectionCode}::zh-CN`);
        }
      }
    }

    const results: EnsureMessageItemResult[] = [];
    for (const rawItem of items) {
      const code = rawItem.code.trim();
      const zhCN = rawItem.zhCN.trim();
      const en = rawItem.en?.trim() || "";
      if (!code || !zhCN) continue;

      const tagCode = `${collectionCode}.${code}`;
      const createdLanguages: string[] = [];
      const existingLanguages: string[] = [];

      const langsToEnsure: Array<{ lang: string; text: string }> = [{ lang: "zh-CN", text: zhCN }];
      if (en) {
        langsToEnsure.push({ lang: "en", text: en });
      }

      for (const { lang, text } of langsToEnsure) {
        const key = `${code}::${lang}`;
        if (existingMap.has(key)) {
          existingLanguages.push(lang);
          continue;
        }
        const addMsgResp = await apiFetch(
          `/system/TZMessageCollection/TZMessageCollection/${encodeURIComponent(collectionId)}/TZMessageInfo/addObj`,
          "POST",
          {
            dataset: "",
            data: {
              "CollectionId-value": collectionId,
              "Lanuage-value": lang,
              "MessageCode-value": code,
              "MessageDesc-value": text,
              "TagCode-value": tagCode,
              "ActiveFlg-value": "Y",
            },
          }
        );
        if (isUnauthorizedResponse(addMsgResp)) {
          return {
            success: false,
            status: "need_login",
            collectionCode,
            collectionId,
            targetId: tab.id,
            targetUrl: pageState.url,
            message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再操作消息集合。",
          };
        }
        if (!addMsgResp.ok) {
          throw new Error(
            `写入消息词条「${tagCode}」(${lang}) 失败 (HTTP ${addMsgResp.status}): ${JSON.stringify(addMsgResp.data).slice(0, 300)}`
          );
        }
        existingMap.add(key);
        createdLanguages.push(lang);
      }

      results.push({
        code,
        tagCode,
        propValue: { _type: "MessageCollection", value: tagCode },
        createdLanguages,
        existingLanguages,
      });
    }

    const createdEntries = results.reduce((sum, r) => sum + r.createdLanguages.length, 0);
    return {
      success: true,
      status: "ensured",
      ...(bmName ? { bmName } : {}),
      collectionCode,
      collectionId,
      createdCollection,
      items: results,
      targetId: tab.id,
      targetUrl: pageState.url,
      message: `消息集合「${collectionCode}」${createdCollection ? "已新建并" : ""}就绪：处理 ${results.length} 个词条（新增 ${createdEntries} 条语言记录）。服务端已即时生效（无需调刷新缓存接口），可直接用 propValue 绑定组件属性；注意当前已打开的 IDE 画布有前端内存缓存，新增词条需刷新 IDE 页面后才会在画布渲染出新文案，绑定后核对节点 props 即可，不要在未刷新的画布 DOM 中死等或排查。`,
    };
  } finally {
    pageBridge.connection.close();
  }
}

/**
 * 删除指定消息集合下的词条，或删除整个消息集合（含预览确认门禁）。
 * 默认 confirm=false 仅查询并返回待删除目标，需用户明确确认后再传 confirm=true 执行真实删除。
 */
export async function deleteMessages(
  options: DeleteMessagesOptions,
  deps: MessageActionsDeps = {}
): Promise<DeleteMessagesResult> {
  const collectionCode = options.collectionCode.trim();
  const codes = (options.codes || []).map((c) => c.trim()).filter(Boolean);
  const languages = (options.languages || []).map((l) => l.trim()).filter(Boolean);
  const deleteCollection = Boolean(options.deleteCollection);
  const confirm = options.confirm === true;

  if (!collectionCode) {
    throw new Error("delete_messages 需要提供 collectionCode。");
  }
  if (!deleteCollection && codes.length === 0) {
    throw new Error("delete_messages 需要指定要删除的 codes 列表，或显式设置 deleteCollection: true 以删除整个集合。");
  }

  const conn = await openAndConnectAdminTab(options, deps);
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
        "/system/TZMessageCollection/TZMessageCollection/searchList",
        { "CollectionCode-operator": "01", "CollectionCode-value": collectionCode },
        "Id,CollectionCode,CollectionDesc,ActiveFlg",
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
        message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再删除消息集合。",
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
        message: `未找到消息集合「${collectionCode}」。`,
      };
    }

    const infoResp = await apiFetch(
      buildTzParamsUrl(
        `/system/TZMessageCollection/TZMessageCollection/${encodeURIComponent(collectionId)}/TZMessageInfo/searchList`,
        {},
        "Id,MessageCode,TagCode,MessageDesc,Lanuage",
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
        message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再删除消息集合。",
      };
    }

    const allRows = extractArray(infoResp.data);
    const codeSet = new Set(codes);
    const langSet = new Set(languages);

    const targets: DeleteMessageTargetSummary[] = allRows
      .filter((r) => {
        const mCode = String(r.MessageCode ?? "").trim();
        const lang = String(r.Lanuage ?? "").trim();
        if (!deleteCollection && !codeSet.has(mCode)) return false;
        if (langSet.size > 0 && !langSet.has(lang)) return false;
        return Boolean(String(r.Id ?? "").trim());
      })
      .map((r) => ({
        id: String(r.Id).trim(),
        code: String(r.MessageCode ?? "").trim(),
        tagCode: String(r.TagCode ?? `${collectionCode}.${r.MessageCode ?? ""}`).trim(),
        language: String(r.Lanuage ?? "").trim(),
        text: String(r.MessageDesc ?? "").trim(),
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
        message: `消息集合「${collectionCode}」中未找到匹配的消息词条（codes: ${codes.join(", ")}）。`,
      };
    }

    if (!confirm) {
      const previewList = targets
        .slice(0, 15)
        .map((t) => `${t.tagCode}[${t.language}]="${t.text}"`)
        .join("、");
      const moreSuffix = targets.length > 15 ? ` 等共 ${targets.length} 条` : "";
      const actionDesc = deleteCollection
        ? `永久删除整个消息集合「${collectionCode}」及其下全部 ${targets.length} 条语言词条`
        : `永久删除消息集合「${collectionCode}」中的 ${targets.length} 条语言词条`;
      return {
        success: false,
        status: "confirmation_required",
        collectionCode,
        collectionId,
        deleteCollection,
        targets,
        targetId: tab.id,
        targetUrl: pageState.url,
        message: `⚠️ 删除消息集合操作不可逆。即将${actionDesc}${targets.length > 0 ? `（${previewList}${moreSuffix}）` : ""}。请先向用户展示上述待删清单并取得明确确认后，再携带 confirm: true 重新调用 delete_messages。`,
      };
    }

    // 执行真实删除：先删子词条（官方接口：POST .../TZMessageInfo/deleteMessageInfo）
    for (const t of targets) {
      const delResp = await apiFetch(
        `/system/TZMessageCollection/TZMessageCollection/${encodeURIComponent(collectionId)}/TZMessageInfo/deleteMessageInfo`,
        "POST",
        { data: t.id, dataset: "" }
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
      const delCode = (delResp.data as any)?.code;
      if (!delResp.ok || (delCode !== undefined && String(delCode) !== "0")) {
        throw new Error(
          `删除消息词条「${t.tagCode}」(${t.language}, id=${t.id}) 失败 (HTTP ${delResp.status}): ${JSON.stringify(delResp.data).slice(0, 300)}`
        );
      }
    }

    let deletedCollection = false;
    if (deleteCollection) {
      const delColResp = await apiFetch(
        `/system/TZMessageCollection/TZMessageCollection/deleteMessageCollection`,
        "POST",
        { data: collectionId, dataset: "" }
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
      const delColCode = (delColResp.data as any)?.code;
      if (!delColResp.ok || (delColCode !== undefined && String(delColCode) !== "0")) {
        throw new Error(
          `删除消息集合「${collectionCode}」(id=${collectionId}) 失败 (HTTP ${delColResp.status}): ${JSON.stringify(delColResp.data).slice(0, 300)}`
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
        ? `已删除整个消息集合「${collectionCode}」及其下 ${targets.length} 条词条（无需刷新缓存）。`
        : `已从消息集合「${collectionCode}」删除 ${targets.length} 条词条（无需刷新缓存）。`,
    };
  } finally {
    pageBridge.connection.close();
  }
}
