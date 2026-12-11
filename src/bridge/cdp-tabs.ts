export interface BrowserTabSummary {
  id?: string;
  title?: string;
  url?: string;
  isPreview?: boolean;
}

export function isBlankTabUrl(url?: string): boolean {
  if (!url) return true;
  const u = url.trim().toLowerCase();
  return (
    u === "about:blank" ||
    u.startsWith("about:blank#") ||
    u === "chrome://newtab" ||
    u === "chrome://newtab/" ||
    u === "edge://newtab" ||
    u === "edge://newtab/"
  );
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

function normalizePath(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, "");
  return trimmed || "/";
}

/**
 * 在已有浏览器标签页中查找可复用的匹配标签页，避免关闭重开 Agent 或重复调用 launch_browser 时产生重复标签页。
 */
export function findMatchingBrowserTab(
  tabs: BrowserTabSummary[],
  targetUrl: string,
  options: { newTab?: boolean; isIdeTarget?: boolean } = {}
): BrowserTabSummary | undefined {
  if (!targetUrl || isBlankTabUrl(targetUrl)) return undefined;

  let targetOrigin = "";
  let targetPath = "/";
  let targetAc = "";
  try {
    const parsed = new URL(targetUrl);
    targetOrigin = parsed.origin.toLowerCase();
    targetPath = normalizePath(parsed.pathname);
    targetAc = (parsed.searchParams.get("ac") || "").trim().toLowerCase();
  } catch {
    const normalizedTarget = targetUrl.replace(/\/+$/, "");
    return tabs.find((t) => t.url && t.url.replace(/\/+$/, "") === normalizedTarget);
  }

  const targetIsPreview = targetPath === "/preview" || targetPath.endsWith("/preview");
  const targetIsAdmin = targetPath === "/admin" || targetPath.startsWith("/admin/");
  const targetIsApp = targetPath === "/app" || targetPath.startsWith("/app/");

  const parsedTabs = tabs
    .map((tab) => {
      if (!tab.url) return null;
      try {
        const u = new URL(tab.url);
        return {
          tab,
          origin: u.origin.toLowerCase(),
          path: normalizePath(u.pathname),
          ac: (u.searchParams.get("ac") || "").trim().toLowerCase(),
          isPreview: Boolean(
            tab.isPreview || u.pathname === "/preview" || u.pathname.endsWith("/preview")
          ),
        };
      } catch {
        return { tab, origin: "", path: "", ac: "", isPreview: Boolean(tab.isPreview) };
      }
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  // 1. 精确 URL 或同源同路径匹配（最优先）
  const normalizedTarget = targetUrl.replace(/\/+$/, "");
  const exactMatch = parsedTabs.find(({ tab, origin, path, isPreview }) => {
    if (options.isIdeTarget && !targetIsPreview && isPreview) return false;
    if (tab.url!.replace(/\/+$/, "") === normalizedTarget) return true;
    if (origin !== targetOrigin) return false;
    if (targetPath === "/") {
      return path === "/" && !isPreview;
    }
    return path === targetPath || path.startsWith(`${targetPath}/`);
  });
  if (exactMatch) return exactMatch.tab;

  // 2. 业务应用 SPA 路由复用或管理后台同源复用
  if (targetIsAdmin) {
    const adminMatch = parsedTabs.find(
      ({ origin, path }) =>
        origin === targetOrigin && (path === "/admin" || path.startsWith("/admin/"))
    );
    if (adminMatch) return adminMatch.tab;
  }

  if (targetAc) {
    const acMatch = parsedTabs.find(
      ({ origin, path, ac, isPreview }) =>
        origin === targetOrigin &&
        !isPreview &&
        !(path === "/admin" || path.startsWith("/admin/")) &&
        (ac === targetAc || path.toLowerCase().includes(`/${targetAc}`))
    );
    if (acMatch) return acMatch.tab;
  }

  if (targetIsApp) {
    const appMatch = parsedTabs.find(
      ({ origin, path, isPreview }) =>
        origin === targetOrigin &&
        !isPreview &&
        (path === "/app" || path.startsWith("/app/"))
    );
    if (appMatch) return appMatch.tab;
  }

  // 3. 非 newTab 模式：复用同源非预览页（例如 IDE 页面）；若为 IDE 目标页，还可复用空白页
  if (!options.newTab) {
    const sameOriginMatch = parsedTabs.find(
      ({ origin, isPreview }) => origin === targetOrigin && (!isPreview || targetIsPreview)
    );
    if (sameOriginMatch) return sameOriginMatch.tab;

    if (options.isIdeTarget) {
      const blankMatch = parsedTabs.find(({ tab }) => isBlankTabUrl(tab.url));
      if (blankMatch) return blankMatch.tab;
    }
  }

  return undefined;
}

export interface ListPageTabsOptions {
  /** 连接失败或 HTTP 非 2xx 时是否抛错，默认 true */
  throwOnError?: boolean;
  /** 请求超时毫秒数，默认 3000 */
  timeoutMs?: number;
}

export async function listPageTabs(
  port: number,
  options: ListPageTabsOptions = {}
): Promise<BrowserTabSummary[]> {
  const throwOnError = options.throwOnError ?? true;
  const timeoutMs = options.timeoutMs ?? 3000;
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!resp.ok) {
      if (throwOnError) {
        throw new Error(`无法连接 Chrome 调试端口 ${port} (HTTP ${resp.status})`);
      }
      return [];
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
        isPreview: Boolean(t.url && t.url.includes("/preview")),
      }));
  } catch (err) {
    if (throwOnError) throw err;
    return [];
  }
}

export async function openBrowserTab(
  port: number,
  url: string,
  waitMs = 1500
): Promise<string | undefined> {
  const endpoint = `http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`;
  const resp = await fetch(endpoint, { method: "PUT", signal: AbortSignal.timeout(3000) })
    .catch(() => fetch(endpoint, { method: "GET", signal: AbortSignal.timeout(3000) }))
    .catch(() => null);
  const createdJson = resp?.ok
    ? ((await resp.json().catch(() => null)) as { id?: string } | null)
    : null;
  if (waitMs > 0) {
    await new Promise((r) => setTimeout(r, waitMs));
  }
  return createdJson?.id;
}

/**
 * 识别已跳转到登录页的标签页（兼容管理端 /admin/#/login、应用端 /login 等可配置登录地址），
 * 避免重复开新标签或误报 need_app_tab。
 */
export function findLoginRedirectTab(
  tabList: BrowserTabSummary[],
  options: { refUrl?: string; editorUrl?: string } = {}
): BrowserTabSummary | undefined {
  let editorOrigin = "";
  if (options.editorUrl) {
    try {
      editorOrigin = new URL(options.editorUrl).origin.toLowerCase();
    } catch {
      // ignore invalid URL
    }
  }
  let refOrigin = "";
  if (options.refUrl) {
    try {
      refOrigin = new URL(options.refUrl).origin.toLowerCase();
    } catch {
      // ignore invalid URL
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
}
