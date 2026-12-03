import fs from "node:fs";
import { OasisAgentCore } from "../index.js";
import { PageBridge, PageFetchResult } from "./page-bridge.js";
import { findMatchingBrowserTab, isBlankTabUrl, BrowserTabSummary } from "../tools/oasis-editor-tools.js";

export interface MountMenuOptions {
  /** 已保存页面的 PagesId */
  pageId: string;
  /** 菜单显示名称 */
  title: string;
  /** 可选：父目录名称；不传则挂到顶级目录 ("0")；若目录不存在则自动创建 */
  parentMenu?: string;
  /** 可选：自定义菜单路由路径（如 "/version-list"），不传则自动生成唯一路径 */
  menuPath?: string;
  /** 可选：目标应用 code（不传时从已打开的 App 标签页 sessionStorage["app-code"] 自动读取） */
  appCode?: string;
  /** 可选：指定 App 标签页 targetId */
  targetId?: string;
  /** 可选：按 URL 或标题匹配 App 标签页 */
  urlMatch?: string;
  /** 挂载并刷新缓存后是否自动刷新应用标签页（默认 true；当 navigate=true 时直接导航到新页面） */
  reload?: boolean;
  /** 挂载并刷新缓存后是否直接导航到新挂载的页面 URL（默认 true，省去展开父目录与点击菜单步骤） */
  navigate?: boolean;
  /** Chrome 远程调试端口，默认 9222 */
  port?: number;
  /** 工作区配置的 preview.url（可选） */
  previewUrl?: string;
  /** 工作区配置的 preview.defaultApp（可选） */
  defaultApp?: string;
  /** 工作区配置的 editor.url（用于排除 IDE 标签页） */
  editorUrl?: string;
  /** 可选：工作区 oasis.config.json 路径；当 preview.url 为空且挂载成功时自动回写记住该应用地址 */
  workspaceConfigPath?: string;
  /** 是否在 preview.url 为空时自动回写记住应用 URL（默认 true） */
  rememberPreviewUrl?: boolean;
}

export type MountMenuStatus =
  | "mounted"
  | "already_mounted"
  | "need_app_tab"
  | "need_login";

export interface MountMenuResult {
  success: boolean;
  status: MountMenuStatus;
  message: string;
  appCode?: string;
  treeId?: string;
  parentMenu?: string;
  parentId?: string;
  menuTitle?: string;
  menuPath?: string;
  pageId?: string;
  targetId?: string;
  targetUrl?: string;
  /** 新挂载页面在真实应用中的直达 URL */
  pageUrl?: string;
  reloaded?: boolean;
  navigated?: boolean;
  /** 若本次自动将识别到的应用地址回写到了 oasis.config.json 的 preview.url，此处返回该地址 */
  savedPreviewUrl?: string;
}

export interface RawMenuNode {
  Id?: string;
  id?: string;
  TreeId?: string;
  treeId?: string;
  ParentId?: string;
  parentId?: string;
  Type?: string;
  type?: string;
  Name?: string;
  name?: string;
  Title?: string;
  title?: string;
  Path?: string;
  path?: string;
  PagesId?: string;
  pagesId?: string;
  meta?: {
    name?: string;
    title?: string;
    titleKey?: string;
  };
  children?: RawMenuNode[];
}

export function generateShortMessageCode(prefix = "M"): string {
  const cleanPrefix = prefix.replace(/[^A-Za-z0-9]/g, "").slice(0, 6) || "M";
  const ts = Date.now().toString(36).slice(-6);
  const rand = Math.random().toString(36).slice(2, 6);
  return `${cleanPrefix}${ts}${rand}`.slice(0, 20);
}

export function generateMenuPath(title: string): string {
  const asciiSlug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  const suffix = Date.now().toString(36).slice(-5);
  return asciiSlug ? `/${asciiSlug}-${suffix}` : `/page-${suffix}`;
}

/**
 * 判断 URL 是否为带 Hash 路由（`#/...`）的 1.0 Vue 应用或管理端页面。
 * 不同部署环境的管理端路径不固定（不一定是 `/admin`），但 1.0/管理端统一使用 Hash 路由，
 * 而 IDE 搭建的页面均运行在 2.0 React（History 路由）应用中。
 */
export function isHashRoutedAppUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    return new URL(url).hash.startsWith("#/");
  } catch {
    return false;
  }
}

/**
 * 根据当前 2.0 业务应用标签页 URL（或 accessAddress / preview.url）、菜单路径与 appCode 拼接 React History 直达页面 URL。
 * 例：currentAppUrl="https://host/app/demoapp/dashboard?ac=demoapp", menuPath="/test-person", appCode="demoapp"
 *  -> "https://host/app/test-person?ac=demoapp"
 * 注意：绝不以 Hash 路由（1.0 应用/管理端）URL 作为 2.0 业务应用基址。
 */
export function buildAppPageUrl(
  currentAppUrl: string | undefined,
  menuPath: string | undefined,
  appCode: string
): string | undefined {
  if (!currentAppUrl || !menuPath || isHashRoutedAppUrl(currentAppUrl)) return undefined;
  try {
    const u = new URL(currentAppUrl);
    const segments = u.pathname.split("/").filter(Boolean);
    const baseSegment = segments.length > 0 ? `/${segments[0]}` : "";
    const normalizedMenuPath = menuPath.startsWith("/") ? menuPath : `/${menuPath}`;
    const fullPath =
      baseSegment && (normalizedMenuPath === baseSegment || normalizedMenuPath.startsWith(`${baseSegment}/`))
        ? normalizedMenuPath
        : `${baseSegment}${normalizedMenuPath}`;
    const qs = appCode ? `?ac=${encodeURIComponent(appCode)}` : "";
    return `${u.origin}${fullPath}${qs}`;
  } catch {
    return undefined;
  }
}

export function flattenMenuNodes(nodes: RawMenuNode[] | undefined | null): RawMenuNode[] {
  if (!Array.isArray(nodes)) return [];
  const out: RawMenuNode[] = [];
  const walk = (list: RawMenuNode[]) => {
    for (const node of list) {
      if (!node || typeof node !== "object") continue;
      out.push(node);
      if (Array.isArray(node.children) && node.children.length > 0) {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return out;
}

function getNodeId(node: RawMenuNode): string {
  return String(node.Id ?? node.id ?? "").trim();
}

function getNodeTreeId(node: RawMenuNode): string {
  return String(node.TreeId ?? node.treeId ?? "").trim();
}

function getNodePagesId(node: RawMenuNode): string {
  return String(node.PagesId ?? node.pagesId ?? "").trim();
}

function getNodeTitle(node: RawMenuNode): string {
  return String(node.Title ?? node.title ?? node.meta?.title ?? node.Name ?? node.name ?? "").trim();
}

function getNodePath(node: RawMenuNode): string {
  return String(node.Path ?? node.path ?? "").trim();
}

function isCatalogNode(node: RawMenuNode): boolean {
  const t = String(node.Type ?? node.type ?? "").toUpperCase();
  return t === "0" || t === "CATALOG" || t === "DIR" || t === "FOLDER";
}

function isItemNode(node: RawMenuNode): boolean {
  const t = String(node.Type ?? node.type ?? "").toUpperCase();
  return t === "1" || t === "ITEM" || Boolean(getNodePagesId(node));
}

function extractArray(payload: any): any[] {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.data)) return payload.data;
  if (Array.isArray(payload?.data?.root)) return payload.data.root;
  if (Array.isArray(payload?.root)) return payload.root;
  if (Array.isArray(payload?.data?.data)) return payload.data.data;
  return [];
}

function buildTzParamsUrl(
  basePath: string,
  condition: Record<string, unknown>,
  resultFld: string,
  limit = 100
): string {
  const tzParams = {
    resultFld,
    sort: {},
    condition,
    dataset: "",
    page: 1,
    limit,
    resultCount: true,
    filterName: "",
  };
  return `${basePath}?tzParams=${encodeURIComponent(JSON.stringify(tzParams))}`;
}

export function pickCandidateAppTab(
  tabs: BrowserTabSummary[],
  options: { targetId?: string; urlMatch?: string; previewUrl?: string; editorUrl?: string }
): BrowserTabSummary | undefined {
  if (options.targetId) {
    return tabs.find((t) => t.id === options.targetId);
  }
  if (options.urlMatch) {
    const q = options.urlMatch.toLowerCase();
    return tabs.find(
      (t) =>
        (t.url && t.url.toLowerCase().includes(q)) ||
        (t.title && t.title.toLowerCase().includes(q))
    );
  }
  if (options.previewUrl) {
    const matched = findMatchingBrowserTab(tabs, options.previewUrl, {
      newTab: true,
      isIdeTarget: false,
    });
    if (matched) return matched;
  }

  let editorOrigin = "";
  if (options.editorUrl) {
    try {
      editorOrigin = new URL(options.editorUrl).origin.toLowerCase();
    } catch {
      // ignore
    }
  }

  return tabs.find((t) => {
    if (!t.url || isBlankTabUrl(t.url) || t.isPreview) return false;
    try {
      const u = new URL(t.url);
      if (u.protocol !== "http:" && u.protocol !== "https:") return false;
      if (editorOrigin && u.origin.toLowerCase() === editorOrigin) return false;
      if (u.hostname.toLowerCase().includes("ide.")) return false;
      const p = u.pathname.toLowerCase();
      if (p === "/preview" || p.endsWith("/preview")) return false;
      // 跳过带 Hash 路由（#/...）的 1.0 Vue 应用与管理端页面（管理端路径不固定，但均走 Hash 路由）
      if (isHashRoutedAppUrl(t.url)) return false;
      return true;
    } catch {
      return false;
    }
  });
}

async function listPageTabs(port: number): Promise<BrowserTabSummary[]> {
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: AbortSignal.timeout(2500),
    });
    if (!resp.ok) return [];
    const raw = (await resp.json()) as Array<{
      id?: string;
      type?: string;
      title?: string;
      url?: string;
    }>;
    return raw
      .filter((t) => t.type === "page")
      .map((t) => ({
        id: t.id,
        title: t.title,
        url: t.url,
        isPreview: Boolean(t.url && t.url.includes("/preview")),
      }));
  } catch {
    return [];
  }
}

export interface MountMenuDeps {
  listTabs?: (port: number) => Promise<BrowserTabSummary[]>;
  openTab?: (port: number, url: string) => Promise<string | void>;
  connectTab?: (port: number, targetId: string) => Promise<PageBridge>;
}

function maybeRememberPreviewUrl(
  workspaceConfigPath: string | undefined,
  existingPreviewUrl: string | undefined,
  rememberPreviewUrl: boolean | undefined,
  candidateUrl: string | undefined
): string | undefined {
  if (rememberPreviewUrl === false) return undefined;
  if (existingPreviewUrl && existingPreviewUrl.trim()) return undefined;
  if (!workspaceConfigPath || !candidateUrl) return undefined;
  if (!/^https?:\/\//i.test(candidateUrl) || isHashRoutedAppUrl(candidateUrl)) return undefined;
  try {
    if (!fs.existsSync(workspaceConfigPath)) return undefined;
    const raw = fs.readFileSync(workspaceConfigPath, "utf-8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return undefined;
    if (parsed.preview && typeof parsed.preview.url === "string" && parsed.preview.url.trim()) {
      return undefined;
    }
    parsed.preview = {
      auto: false,
      ...(parsed.preview || {}),
      url: candidateUrl,
    };
    fs.writeFileSync(workspaceConfigPath, JSON.stringify(parsed, null, 2), "utf-8");
    return candidateUrl;
  } catch {
    return undefined;
  }
}

/**
 * 在已登录的目标业务应用标签页中，一站式完成：
 * 1. 前置门禁：检查应用标签页与登录态（未配置 preview.url 且未打开应用时立即引导，零后台接口调用）
 * 2. 确定 appCode 与菜单树 TreeId
 * 3. 幂等检查是否已挂载相同页面 / 查找或新建父目录
 * 4. 写入 TZMenuMsgInfo 多语言消息 + 新增 TZMenuNode 菜单节点 + 刷新菜单缓存
 * 5. 可选刷新应用标签页使侧边栏立即可见
 */
export async function mountMenu(
  options: MountMenuOptions,
  deps: MountMenuDeps = {}
): Promise<MountMenuResult> {
  const port = options.port ?? 9222;
  const pageId = options.pageId.trim();
  const title = options.title.trim();
  const parentMenu = options.parentMenu?.trim() || "";
  const shouldReload = options.reload !== false;
  const shouldNavigate = options.navigate !== false;

  if (!pageId) {
    throw new Error("mount_menu 需要提供已保存页面的 pageId（PagesId）。");
  }
  if (!title) {
    throw new Error("mount_menu 需要提供菜单显示名称 title。");
  }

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
        includeNonEditor: true,
      }));

  // 1. 前置门禁：查找已打开的业务应用标签页（零后台 API 调用）
  let tabs = await getTabs(port);
  let appTab = pickCandidateAppTab(tabs, {
    targetId: options.targetId,
    urlMatch: options.urlMatch,
    previewUrl: options.previewUrl,
    editorUrl: options.editorUrl,
  });

  // 识别已跳转到登录页的标签页（兼容管理端 /admin/#/login、应用端 /login 等可配置登录地址），避免重复开新标签或误报 need_app_tab
  let editorOrigin = "";
  if (options.editorUrl) {
    try {
      editorOrigin = new URL(options.editorUrl).origin.toLowerCase();
    } catch {
      // ignore
    }
  }
  const findLoginRedirectTab = (tabList: BrowserTabSummary[], refUrl?: string): BrowserTabSummary | undefined => {
    let refOrigin = "";
    if (refUrl) {
      try {
        refOrigin = new URL(refUrl).origin.toLowerCase();
      } catch {
        // ignore
      }
    }
    return tabList.find((t) => {
      if (!t.url || isBlankTabUrl(t.url)) return false;
      try {
        const u = new URL(t.url);
        if (editorOrigin && u.origin.toLowerCase() === editorOrigin) return false;
        if (refOrigin && u.origin.toLowerCase() !== refOrigin) return false;
        return /\/login(?:[/?#]|$)/i.test(u.pathname) || /#\/login(?:[/?]|$)/i.test(u.hash);
      } catch {
        return false;
      }
    });
  };

  if (!appTab && options.previewUrl) {
    const existingLoginTab = findLoginRedirectTab(tabs, options.previewUrl);
    if (existingLoginTab) {
      appTab = existingLoginTab;
    } else {
      const createdId = await openNewTab(port, options.previewUrl);
      tabs = await getTabs(port);
      appTab =
        pickCandidateAppTab(tabs, {
          previewUrl: options.previewUrl,
          editorUrl: options.editorUrl,
        }) ||
        (createdId ? tabs.find((t) => t.id === createdId) : undefined) ||
        findLoginRedirectTab(tabs, options.previewUrl);
    }
  } else if (!appTab) {
    appTab = findLoginRedirectTab(tabs);
  }

  if (!appTab || !appTab.id) {
    return {
      success: false,
      status: "need_app_tab",
      pageId,
      menuTitle: title,
      message:
        "当前未配置 preview.url，且调试 Chrome 中尚未打开目标业务应用标签页。请在调试 Chrome 中「新建一个标签页」打开并登录要挂载菜单的目标应用（不要覆盖当前 IDE 标签页），完成后回复「已登录」再继续挂载；也可将该应用地址填入 oasis.config.json 的 preview.url 以便下次自动打开。",
    };
  }

  // 2. 连接应用标签页，检查登录态、appCode 与 Bearer Token
  const pageBridge = await connectToTab(port, appTab.id);
  try {
    const appState = await pageBridge.evaluate<{
      url: string;
      isLoginPage: boolean;
      appCode: string;
      authToken: string;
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
      let appCode = "";
      try {
        appCode = sessionStorage.getItem("app-code") || "";
      } catch {}
      if (!appCode) {
        try {
          appCode = new URLSearchParams(location.search).get("ac") || "";
        } catch {}
      }

      // 自动提取当前应用会话持有的 JWT Bearer Token（兼容 cookie 或 localStorage/sessionStorage token 鉴权）
      const jwtRegex = /eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}/;
      let authToken = "";
      const scanStorage = (store) => {
        if (!store) return "";
        const preferredKeys = [];
        const otherKeys = [];
        for (let i = 0; i < store.length; i++) {
          const k = store.key(i);
          if (!k) continue;
          if (/token|auth|jwt/i.test(k)) preferredKeys.push(k);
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

      return {
        url: location.href,
        isLoginPage,
        appCode,
        authToken,
      };
    })()`);

    if (appState.isLoginPage) {
      return {
        success: false,
        status: "need_login",
        pageId,
        menuTitle: title,
        targetId: appTab.id,
        targetUrl: appState.url || appTab.url,
        message:
          "目标业务应用当前处于登录页，请先在调试 Chrome 中完成登录，然后回复「已登录」再继续挂载菜单。",
      };
    }

    const appCode = (options.appCode || appState.appCode || options.defaultApp || "").trim();
    if (!appCode) {
      return {
        success: false,
        status: "need_app_tab",
        pageId,
        menuTitle: title,
        targetId: appTab.id,
        targetUrl: appState.url || appTab.url,
        message:
          "已找到标签页但未能识别目标应用的 appCode（sessionStorage['app-code'] 为空）。请确认已在目标业务应用首页完成登录，或显式指定 appCode。",
      };
    }

    const baseHeaders: Record<string, string> = {};
    if (appState.authToken) {
      baseHeaders["Authorization"] = `Bearer ${appState.authToken}`;
    }

    const apiFetch = async (
      apiPath: string,
      method: "GET" | "POST" = "GET",
      body?: unknown
    ): Promise<PageFetchResult> => {
      const fullUrl = apiPath.startsWith("/admin/api") ? apiPath : `/admin/api${apiPath}`;
      return await pageBridge.fetch({
        url: fullUrl,
        method,
        headers: baseHeaders,
        body,
      });
    };

    const checkUnauthorized = (res: PageFetchResult): MountMenuResult | null => {
      if (res.status === 401) {
        return {
          success: false,
          status: "need_login",
          appCode,
          pageId,
          menuTitle: title,
          targetId: appTab!.id,
          targetUrl: appState.url || appTab!.url,
          message:
            "调用应用菜单接口返回 401（登录态已过期）。请在目标业务应用标签页刷新并重新登录，然后回复「已登录」继续。",
        };
      }
      return null;
    };

    // 3. 确定菜单树 TreeId
    const appMenuResp = await apiFetch(`/site/app/${encodeURIComponent(appCode)}/menu`, "GET");
    const unauth1 = checkUnauthorized(appMenuResp);
    if (unauth1) return unauth1;

    const appMenuNodes = flattenMenuNodes(extractArray(appMenuResp.data));
    let treeId = appMenuNodes.map(getNodeTreeId).find(Boolean) || "";

    if (!treeId) {
      const [appsResp, treesResp] = await Promise.all([
        apiFetch("/site/apps", "GET"),
        apiFetch(
          buildTzParamsUrl(
            "/menu/TZMenuTree/TZMenuTree/searchList",
            { "Type-operator": "01", "Type-value": "application" },
            "Id,Name,Type"
          ),
          "GET"
        ),
      ]);
      const unauth2 = checkUnauthorized(appsResp) || checkUnauthorized(treesResp);
      if (unauth2) return unauth2;

      const apps = extractArray(appsResp.data);
      const targetApp = apps.find(
        (a: any) =>
          String(a?.code || "").toLowerCase() === appCode.toLowerCase() ||
          String(a?.name || "").toLowerCase() === appCode.toLowerCase()
      );
      const appName = String(targetApp?.name || "").trim();
      const trees = extractArray(treesResp.data);

      const matchedTree =
        (appName && trees.find((t: any) => String(t?.Name || "").trim() === appName)) ||
        (appName && trees.find((t: any) => String(t?.Name || "").includes(appName))) ||
        trees.find((t: any) => String(t?.Name || "").toLowerCase().includes(appCode.toLowerCase())) ||
        (trees.length === 1 ? trees[0] : undefined);

      if (matchedTree) {
        treeId = String(matchedTree.Id ?? matchedTree.id ?? "").trim();
      }
    }

    if (!treeId) {
      throw new Error(`未能确定应用「${appCode}」对应的菜单树 TreeId，请检查该应用是否已绑定应用菜单树。`);
    }

    // 4. 查询菜单树全部节点，检查是否已挂载相同页面 & 定位父目录
    const nodesResp = await apiFetch(
      buildTzParamsUrl(
        `/menu/TZMenuTree/TZMenuTree/${encodeURIComponent(treeId)}/TZMenuNode/menuNodesTree`,
        {},
        "Id,TreeId,ParentId,Type,Name,Title,Path,PagesId"
      ),
      "GET"
    );
    const unauth3 = checkUnauthorized(nodesResp);
    if (unauth3) return unauth3;

    const allTreeNodes = flattenMenuNodes(extractArray(nodesResp.data));
    const mergedNodes = allTreeNodes.length > 0 ? allTreeNodes : appMenuNodes;

    // 幂等检查：若相同 pageId 已经挂载在该菜单树中，直接刷新缓存并复用，避免重复建垃圾菜单
    const existingItem = mergedNodes.find(
      (n) => isItemNode(n) && getNodePagesId(n) === pageId
    );
    const resolveAppBaseUrl = async (): Promise<string | undefined> => {
      const tabUrl = appState.url || appTab.url;
      if (tabUrl && !isHashRoutedAppUrl(tabUrl)) return tabUrl;
      if (options.previewUrl && !isHashRoutedAppUrl(options.previewUrl)) return options.previewUrl;
      const appsResp = await apiFetch("/site/apps", "GET").catch(() => null);
      const apps = appsResp ? extractArray(appsResp.data) : [];
      const matched = apps.find(
        (a: any) => String(a?.code ?? "").trim().toLowerCase() === appCode.toLowerCase()
      );
      if (matched?.accessAddress) {
        return String(matched.accessAddress).trim();
      }
      return undefined;
    };

    if (existingItem) {
      await apiFetch(`/infra/menu/refresh/${encodeURIComponent(treeId)}`, "GET").catch(() => null);
      const existingTitle = getNodeTitle(existingItem) || title;
      const existingPath = getNodePath(existingItem);
      const appBaseUrl = await resolveAppBaseUrl();
      const pageUrl = buildAppPageUrl(appBaseUrl, existingPath, appCode);
      let navigated = false;
      if (shouldNavigate && pageUrl) {
        await pageBridge.navigate(pageUrl).catch(() => {});
        await new Promise((r) => setTimeout(r, 1200));
        navigated = true;
      } else if (shouldReload) {
        await pageBridge.reload(false).catch(() => {});
        await new Promise((r) => setTimeout(r, 1000));
      }
      const savedPreviewUrl = maybeRememberPreviewUrl(
        options.workspaceConfigPath,
        options.previewUrl,
        options.rememberPreviewUrl,
        appState.url || appTab.url
      );
      return {
        success: true,
        status: "already_mounted",
        appCode,
        treeId,
        parentMenu: parentMenu || "根目录",
        parentId: String(existingItem.ParentId ?? existingItem.parentId ?? "0"),
        menuTitle: existingTitle,
        menuPath: existingPath,
        pageId,
        targetId: appTab.id,
        targetUrl: navigated && pageUrl ? pageUrl : appState.url || appTab.url,
        ...(pageUrl ? { pageUrl } : {}),
        reloaded: !navigated && shouldReload,
        navigated,
        ...(savedPreviewUrl ? { savedPreviewUrl } : {}),
        message: `页面 (${pageId}) 已挂载在应用「${appCode}」的菜单「${existingTitle}」下，已刷新菜单缓存${navigated ? `并直接跳转到 ${pageUrl}` : shouldReload ? "并重新加载应用页" : ""}，无需重复创建。${savedPreviewUrl ? `（已自动记住 preview.url: ${savedPreviewUrl}）` : ""}`,
      };
    }

    // 5. 查询 TZMenuMsgInfo 消息集合 CollectionId
    const collResp = await apiFetch(
      buildTzParamsUrl(
        "/system/TZMessageCollection/TZMessageCollection/searchList",
        { "CollectionCode-operator": "01", "CollectionCode-value": "TZMenuMsgInfo" },
        "Id,CollectionCode,CollectionDesc,ActiveFlg",
        10
      ),
      "GET"
    );
    const unauth4 = checkUnauthorized(collResp);
    if (unauth4) return unauth4;

    const collections = extractArray(collResp.data);
    const collectionId = String(collections[0]?.Id ?? collections[0]?.id ?? "").trim();
    if (!collectionId) {
      throw new Error("未查询到菜单多语言消息集合 TZMenuMsgInfo 的 CollectionId。");
    }

    const addMenuMessage = async (label: string, codePrefix: string): Promise<string> => {
      const code = generateShortMessageCode(codePrefix);
      const msgResp = await apiFetch(
        `/system/TZMessageCollection/TZMessageCollection/${encodeURIComponent(collectionId)}/TZMessageInfo/addObj`,
        "POST",
        {
          dataset: "",
          data: {
            "CollectionId-value": collectionId,
            "Lanuage-value": "zh-CN",
            "MessageCode-value": code,
            "MessageDesc-value": label,
            "TagCode-value": `TZMenuMsgInfo.${code}`,
            "ActiveFlg-value": "Y",
          },
        }
      );
      if (!msgResp.ok) {
        throw new Error(`创建菜单多语言消息「${label}」失败 (HTTP ${msgResp.status}): ${JSON.stringify(msgResp.data).slice(0, 300)}`);
      }
      return code;
    };

    // 6. 解析或自动创建父目录
    let parentId = "0";
    let resolvedParentName = "根目录";
    if (parentMenu) {
      resolvedParentName = parentMenu;
      const existingDir = mergedNodes.find(
        (n) => isCatalogNode(n) && getNodeTitle(n).toLowerCase() === parentMenu.toLowerCase()
      );
      if (existingDir && getNodeId(existingDir)) {
        parentId = getNodeId(existingDir);
      } else {
        const dirCode = await addMenuMessage(parentMenu, "Dir");
        const dirResp = await apiFetch(
          `/menu/TZMenuTree/TZMenuTree/${encodeURIComponent(treeId)}/TZMenuNode/addObj`,
          "POST",
          {
            dataset: "",
            data: {
              "TreeId-value": treeId,
              "ParentId-value": "0",
              "Type-value": "0",
              "Name-value": dirCode,
              "Title-value": parentMenu,
              "TitleKey-value": `TZMenuMsgInfo.${dirCode}`,
              "Path-value": generateMenuPath(parentMenu),
              "Layout-value": "fullLeftSide",
              "Sequence-value": "999",
              "Hidden-value": "0",
              "Icon-value": "center",
            },
          }
        );
        if (!dirResp.ok) {
          throw new Error(`创建父目录「${parentMenu}」失败 (HTTP ${dirResp.status}): ${JSON.stringify(dirResp.data).slice(0, 300)}`);
        }
        const createdDirId = String(
          (dirResp.data as any)?.data?.Id ??
            (dirResp.data as any)?.data?.id ??
            (dirResp.data as any)?.Id ??
            (dirResp.data as any)?.id ??
            ""
        ).trim();
        if (createdDirId) {
          parentId = createdDirId;
        } else {
          // 兜底重新拉一次节点树找到刚创建的目录 ID
          const refreshedNodesResp = await apiFetch(
            buildTzParamsUrl(
              `/menu/TZMenuTree/TZMenuTree/${encodeURIComponent(treeId)}/TZMenuNode/menuNodesTree`,
              {},
              "Id,TreeId,ParentId,Type,Name,Title,Path,PagesId"
            ),
            "GET"
          );
          const createdDir = flattenMenuNodes(extractArray(refreshedNodesResp.data)).find(
            (n) => isCatalogNode(n) && getNodeTitle(n).toLowerCase() === parentMenu.toLowerCase()
          );
          parentId = createdDir ? getNodeId(createdDir) : "0";
        }
      }
    }

    // 7. 写入菜单多语言消息 & 新增菜单节点
    const itemCode = await addMenuMessage(title, "Menu");
    const menuPath = options.menuPath?.trim() || generateMenuPath(title);
    const nodeResp = await apiFetch(
      `/menu/TZMenuTree/TZMenuTree/${encodeURIComponent(treeId)}/TZMenuNode/addObj`,
      "POST",
      {
        dataset: "",
        data: {
          "TreeId-value": treeId,
          "ParentId-value": parentId,
          "Type-value": "1",
          "Name-value": itemCode,
          "Title-value": title,
          "TitleKey-value": `TZMenuMsgInfo.${itemCode}`,
          "Path-value": menuPath,
          "PagesId-value": pageId,
          "Layout-value": "fullLeftSide",
          "Sequence-value": "999",
          "Hidden-value": "0",
          "Icon-value": "center",
        },
      }
    );
    if (!nodeResp.ok) {
      throw new Error(`新增菜单节点「${title}」失败 (HTTP ${nodeResp.status}): ${JSON.stringify(nodeResp.data).slice(0, 300)}`);
    }

    // 8. 刷新菜单缓存并直达新页面（或按需仅刷新当前页）
    await apiFetch(`/infra/menu/refresh/${encodeURIComponent(treeId)}`, "GET").catch(() => null);
    const appBaseUrl = await resolveAppBaseUrl();
    const pageUrl = buildAppPageUrl(appBaseUrl, menuPath, appCode);
    let navigated = false;
    if (shouldNavigate && pageUrl) {
      await pageBridge.navigate(pageUrl).catch(() => {});
      await new Promise((r) => setTimeout(r, 1200));
      navigated = true;
    } else if (shouldReload) {
      await pageBridge.reload(false).catch(() => {});
      await new Promise((r) => setTimeout(r, 1000));
    }

    const savedPreviewUrl = maybeRememberPreviewUrl(
      options.workspaceConfigPath,
      options.previewUrl,
      options.rememberPreviewUrl,
      appState.url || appTab.url
    );

    return {
      success: true,
      status: "mounted",
      appCode,
      treeId,
      parentMenu: resolvedParentName,
      parentId,
      menuTitle: title,
      menuPath,
      pageId,
      targetId: appTab.id,
      targetUrl: navigated && pageUrl ? pageUrl : appState.url || appTab.url,
      ...(pageUrl ? { pageUrl } : {}),
      reloaded: !navigated && shouldReload,
      navigated,
      ...(savedPreviewUrl ? { savedPreviewUrl } : {}),
      message: `已成功将页面 (${pageId}) 挂载到应用「${appCode}」的「${resolvedParentName} -> ${title}」并刷新菜单缓存${navigated ? `，已直接跳转到 ${pageUrl}` : shouldReload ? "与页面" : ""}。${savedPreviewUrl ? `（已自动记住 preview.url: ${savedPreviewUrl}）` : ""}`,
    };
  } finally {
    try {
      pageBridge.connection.close();
    } catch {
      // ignore
    }
  }
}
