import { OasisAgentCore } from "../index.js";
import { PageBridge, PageFetchResult } from "./page-bridge.js";
import { findMatchingBrowserTab, isBlankTabUrl, BrowserTabSummary } from "../tools/oasis-editor-tools.js";
import { isHashRoutedAppUrl } from "./menu-actions.js";

export interface CreatePromptFieldInput {
  /** BE 字段名（如 "Name", "Code", "Id"） */
  fieldName: string;
  /** 字段中文显示名（当 BE 消息集合缺失该字段时自动写入 zh-CN 消息；省略时优先取 BE 字段注释，再回退字段名） */
  displayName?: string;
  /** 是否在 Prompt 弹窗列表中显示（默认：非 valueField 为 true，valueField 为 false） */
  display?: boolean;
  /** 是否作为 Prompt 弹窗查询条件（默认：跟随 display） */
  searchable?: boolean;
  /** 作为查询条件时是否必填（默认 false） */
  required?: boolean;
  /** 显示顺序（默认按传入顺序从 1 递增） */
  displayOrder?: number;
  /** 控件类型（缺省时自动从 BE 字段元数据读取或推导，默认 "string"） */
  controlType?: string;
  /** 转换值集合码表（缺省时自动从 BE 字段元数据带出） */
  transformCode?: string;
  /** 字段类型，默认 "normal" */
  type?: string;
  /** 备注 */
  comments?: string;
}

export interface CreatePromptOptions {
  /** Prompt 名称（对应组件属性 promptName，如 "EmployeeSelectPrompt"） */
  name: string;
  /** 对应的业务实体名称（BE Name，如 "TZOrganizationApplication"） */
  beName: string;
  /** 选中后展示在输入框中的字段名（PtLabel Field，如 "Name"） */
  labelField: string;
  /** 选中后实际写入表单的值字段名（PtValue Field，默认 "Id"） */
  valueField?: string;
  /** Prompt 弹窗展示/搜索字段列表；省略时自动包含 valueField（隐藏）与 labelField（展示+搜索） */
  fields?: CreatePromptFieldInput[];
  /** 可选：关联数据集名称（自动反查 DatasetId） */
  datasetName?: string;
  /** 可选：固定过滤条件（Search Spec，如 "IS_DELETE='N'"） */
  searchSpec?: string;
  /** 可选：备注 */
  comments?: string;
  /** 是否自动确保 BE 消息集合与字段 zh-CN 消息存在（默认 true） */
  ensureMessages?: boolean;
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

export type CreatePromptStatus =
  | "created"
  | "already_exists"
  | "need_admin_tab"
  | "need_login";

export interface CreatePromptFieldResult {
  fieldName: string;
  fieldId: string;
  tagCode: string;
  display: boolean;
  searchable: boolean;
  required: boolean;
  displayOrder: number;
  controlType: string;
  transformCode?: string;
}

export interface CreatePromptResult {
  success: boolean;
  status: CreatePromptStatus;
  message: string;
  promptId?: string;
  name?: string;
  beName?: string;
  beId?: string;
  labelField?: string;
  valueField?: string;
  datasetId?: string;
  datasetName?: string;
  fields?: CreatePromptFieldResult[];
  /** 本次自动创建的消息集合名称（若原本不存在） */
  createdMessageCollection?: string;
  /** 本次自动补齐的字段消息 TagCode 列表 */
  ensuredMessages?: string[];
  targetId?: string;
  targetUrl?: string;
}

export interface CreatePromptDeps {
  listTabs?: (port: number) => Promise<BrowserTabSummary[]>;
  openTab?: (port: number, url: string) => Promise<string | void>;
  connectTab?: (port: number, targetId: string) => Promise<PageBridge>;
}

interface RawMetaField {
  Id?: string;
  Name?: string;
  Comments?: string;
  ControlType?: string;
  TransformCode?: string;
  Type?: string;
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
  limit = 200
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

function inferControlType(meta: RawMetaField): string {
  if (meta.ControlType && meta.ControlType.trim()) {
    return meta.ControlType.trim();
  }
  const t = (meta.Type || "").toLowerCase();
  if (t === "number" || t === "long") return "number";
  if (t === "date") return "date";
  if (t === "datetime") return "datetime";
  if (t === "time") return "time";
  return "string";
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
  options: CreatePromptOptions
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

/**
 * 一站式快速创建 Prompt（PT）及其字段配置，并按消息集合规范自动补齐 BE 字段的 zh-CN TagCode。
 * 新建 Prompt 后无需刷新缓存，立即可在组件 promptName 中使用。
 */
export async function createPrompt(
  options: CreatePromptOptions,
  deps: CreatePromptDeps = {}
): Promise<CreatePromptResult> {
  const port = options.port ?? 9222;
  const name = options.name.trim();
  const beName = options.beName.trim();
  const labelField = options.labelField.trim();
  const valueField = (options.valueField?.trim() || "Id");
  const datasetName = options.datasetName?.trim() || "";
  const searchSpec = options.searchSpec?.trim() || "";
  const comments = options.comments?.trim() || "";
  const ensureMessages = options.ensureMessages !== false;

  if (!name) {
    throw new Error("create_prompt 需要提供 Prompt 名称 name。");
  }
  if (!beName) {
    throw new Error("create_prompt 需要提供业务实体名称 beName。");
  }
  if (!labelField) {
    throw new Error("create_prompt 需要提供展示字段名 labelField（PtLabel Field）。");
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
        targetFilter: (t) => t.id === targetId,
        includeNonEditor: true,
      }));

  // 1. 寻找已打开的管理端或业务应用标签页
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
      success: false,
      status: "need_admin_tab",
      name,
      beName,
      message:
        "调试 Chrome 中尚未打开已登录的管理端或业务应用标签页。请在调试 Chrome 中「新建一个标签页」打开并登录 Oasis 管理端（或业务应用），完成后回复「已登录」再继续创建 Prompt。",
    };
  }

  const targetTabId = apiTab.id;
  const pageBridge = await connectToTab(port, targetTabId);
  try {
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
      return {
        success: false,
        status: "need_login",
        name,
        beName,
        targetId: apiTab.id,
        targetUrl: pageState.url || apiTab.url,
        message:
          "当前标签页处于登录页，请先在调试 Chrome 中完成登录，然后回复「已登录」再继续创建 Prompt。",
      };
    }

    const isEditor = isEditorTab(apiTab, options.editorUrl);
    const resolvedApiBase = isEditor
      ? pageState.apiBase || deriveAdminApiBase(options.adminUrl) || deriveAdminApiBase(options.previewUrl)
      : "/admin/api";

    if (isEditor && !resolvedApiBase) {
      return {
        success: false,
        status: "need_admin_tab",
        name,
        beName,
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

    const checkUnauthorized = (resp: PageFetchResult): CreatePromptResult | null => {
      const code = (resp.data as any)?.code;
      if (resp.status === 401 || code === 401 || code === "401") {
        return {
          success: false,
          status: "need_login",
          name,
          beName,
          targetId: apiTab!.id,
          targetUrl: pageState.url || apiTab!.url,
          message:
            "当前会话登录态已过期（HTTP 401），请在调试 Chrome 中刷新并重新登录后再继续创建 Prompt。",
        };
      }
      return null;
    };

    // 2. 幂等检查：同名 Prompt 是否已存在
    const existingResp = await apiFetch(
      buildTzParamsUrl(
        "/prompt/TZPrompt/TZPrompt/searchList",
        { "Name-operator": "01", "Name-value": name },
        "Id,Name,BeName,BeId,LabelField,LabelFieldName,ValueField,ValueFieldName,DatasetId,DatasetName,Searchspec,Comments",
        10
      ),
      "GET"
    );
    const unauth1 = checkUnauthorized(existingResp);
    if (unauth1) return unauth1;

    const existingList = extractArray(existingResp.data);
    const existing = existingList.find(
      (item) => String(item.Name ?? item.name ?? "").trim() === name
    );
    if (existing) {
      return {
        success: true,
        status: "already_exists",
        promptId: String(existing.Id ?? existing.id ?? ""),
        name,
        beName: String(existing.BeName ?? beName),
        beId: String(existing.BeId ?? ""),
        labelField: String(existing.LabelFieldName ?? labelField),
        valueField: String(existing.ValueFieldName ?? valueField),
        targetId: apiTab.id,
        targetUrl: pageState.url || apiTab.url,
        message: `Prompt「${name}」已存在（BE: ${existing.BeName || beName}，Label: ${existing.LabelFieldName || labelField}，Value: ${existing.ValueFieldName || valueField}），直接复用，无需重复创建。`,
      };
    }

    // 3. 反查 BE 的 Id 与全部 TZMetaField
    const beResp = await apiFetch(
      buildTzParamsUrl(
        "/metadata/TZMetaBE/TZMetaBE/searchList",
        { "Name-operator": "01", "Name-value": beName },
        "Id,Name,Comments",
        10
      ),
      "GET"
    );
    const unauth2 = checkUnauthorized(beResp);
    if (unauth2) return unauth2;

    const beRow = extractArray(beResp.data).find(
      (b) => String(b.Name ?? "").trim() === beName
    );
    const beId = String(beRow?.Id ?? "").trim();
    if (!beId) {
      throw new Error(`未在元数据中找到业务实体 BE「${beName}」，请先通过 inspect_be 确认准确名称。`);
    }
    const beComments = String(beRow?.Comments ?? "").trim();

    const fieldsResp = await apiFetch(
      buildTzParamsUrl(
        `/metadata/TZMetaBE/TZMetaBE/${encodeURIComponent(beId)}/TZMetaField/searchList`,
        {},
        "Id,Name,Comments,ControlType,TransformCode,Type",
        500
      ),
      "GET"
    );
    const unauth3 = checkUnauthorized(fieldsResp);
    if (unauth3) return unauth3;

    const metaFields = extractArray(fieldsResp.data) as RawMetaField[];
    const metaFieldMap = new Map<string, RawMetaField>();
    for (const mf of metaFields) {
      if (mf.Name) metaFieldMap.set(mf.Name.trim(), mf);
    }

    const labelMeta = metaFieldMap.get(labelField);
    if (!labelMeta?.Id) {
      throw new Error(
        `BE「${beName}」中不存在 labelField「${labelField}」（已有字段示例: ${Array.from(metaFieldMap.keys()).slice(0, 10).join(", ")}）。`
      );
    }
    const valueMeta = metaFieldMap.get(valueField);
    if (!valueMeta?.Id) {
      throw new Error(
        `BE「${beName}」中不存在 valueField「${valueField}」（已有字段示例: ${Array.from(metaFieldMap.keys()).slice(0, 10).join(", ")}）。`
      );
    }

    // 规范化字段列表：若未提供 fields，默认 [valueField(隐藏), labelField(展示+搜索)]；若提供则自动补齐缺失的 valueField / labelField
    const rawInputs: CreatePromptFieldInput[] =
      options.fields && options.fields.length > 0
        ? options.fields.map((f) => ({ ...f, fieldName: f.fieldName.trim() }))
        : [
            { fieldName: valueField, display: false, searchable: false },
            { fieldName: labelField, display: true, searchable: true },
          ];

    const seenNames = new Set(rawInputs.map((f) => f.fieldName));
    if (!seenNames.has(valueField)) {
      rawInputs.unshift({ fieldName: valueField, display: false, searchable: false });
      seenNames.add(valueField);
    }
    if (!seenNames.has(labelField)) {
      rawInputs.push({ fieldName: labelField, display: true, searchable: true });
      seenNames.add(labelField);
    }

    // 校验所有字段均存在于 BE
    for (const f of rawInputs) {
      if (!metaFieldMap.get(f.fieldName)?.Id) {
        throw new Error(`BE「${beName}」中不存在字段「${f.fieldName}」，无法添加到 Prompt。`);
      }
    }

    // 4. 若指定了 datasetName，反查 DatasetId
    let datasetId = "";
    if (datasetName) {
      const dsResp = await apiFetch(
        buildTzParamsUrl(
          `/metadata/TZMetaBE/TZMetaBE/${encodeURIComponent(beId)}/TZMetaDataSet/searchList`,
          { "Name-operator": "01", "Name-value": datasetName },
          "Id,Name,DisplayName",
          20
        ),
        "GET"
      );
      const dsRow = extractArray(dsResp.data).find(
        (d) => String(d.Name ?? "").trim() === datasetName
      );
      datasetId = String(dsRow?.Id ?? "").trim();
      if (!datasetId) {
        throw new Error(`BE「${beName}」中未找到数据集「${datasetName}」。`);
      }
    }

    // 5. 确保消息集合 CollectionCode = beName 及字段 zh-CN 消息存在
    let createdMessageCollection: string | undefined;
    const ensuredMessages: string[] = [];

    if (ensureMessages) {
      const collResp = await apiFetch(
        buildTzParamsUrl(
          "/system/TZMessageCollection/TZMessageCollection/searchList",
          { "CollectionCode-operator": "01", "CollectionCode-value": beName },
          "Id,CollectionCode,CollectionDesc,ActiveFlg",
          10
        ),
        "GET"
      );
      const collRow = extractArray(collResp.data).find(
        (c) => String(c.CollectionCode ?? "").trim() === beName
      );
      let collectionId = String(collRow?.Id ?? "").trim();

      if (!collectionId) {
        const addCollResp = await apiFetch(
          "/system/TZMessageCollection/TZMessageCollection/addObj",
          "POST",
          {
            dataset: "",
            data: {
              "CollectionCode-value": beName,
              "CollectionDesc-value": beComments || beName,
              "ActiveFlg-value": "Y",
            },
          }
        );
        if (!addCollResp.ok) {
          throw new Error(
            `创建 BE 消息集合「${beName}」失败 (HTTP ${addCollResp.status}): ${JSON.stringify(addCollResp.data).slice(0, 300)}`
          );
        }
        collectionId = extractCreatedId(addCollResp.data);
        if (!collectionId) {
          const retryColl = await apiFetch(
            buildTzParamsUrl(
              "/system/TZMessageCollection/TZMessageCollection/searchList",
              { "CollectionCode-operator": "01", "CollectionCode-value": beName },
              "Id,CollectionCode",
              10
            ),
            "GET"
          );
          collectionId = String(extractArray(retryColl.data)[0]?.Id ?? "").trim();
        }
        if (collectionId) {
          createdMessageCollection = beName;
        }
      }

      if (collectionId) {
        const msgListResp = await apiFetch(
          buildTzParamsUrl(
            `/system/TZMessageCollection/TZMessageCollection/${encodeURIComponent(collectionId)}/TZMessageInfo/searchList`,
            { "Lanuage-operator": "01", "Lanuage-value": "zh-CN" },
            "Id,MessageCode,TagCode,MessageDesc,Lanuage",
            500
          ),
          "GET"
        );
        const existingCodes = new Set(
          extractArray(msgListResp.data).map((m) => String(m.MessageCode ?? "").trim())
        );

        for (const f of rawInputs) {
          if (existingCodes.has(f.fieldName)) continue;
          const mf = metaFieldMap.get(f.fieldName)!;
          const tagCode = `${beName}.${f.fieldName}`;
          const desc = (f.displayName?.trim() || mf.Comments?.trim() || f.fieldName);
          const addMsgResp = await apiFetch(
            `/system/TZMessageCollection/TZMessageCollection/${encodeURIComponent(collectionId)}/TZMessageInfo/addObj`,
            "POST",
            {
              dataset: "",
              data: {
                "CollectionId-value": collectionId,
                "Lanuage-value": "zh-CN",
                "MessageCode-value": f.fieldName,
                "MessageDesc-value": desc,
                "TagCode-value": tagCode,
                "ActiveFlg-value": "Y",
              },
            }
          );
          if (!addMsgResp.ok) {
            throw new Error(
              `写入字段消息「${tagCode}」失败 (HTTP ${addMsgResp.status}): ${JSON.stringify(addMsgResp.data).slice(0, 300)}`
            );
          }
          existingCodes.add(f.fieldName);
          ensuredMessages.push(tagCode);
        }
      }
    }

    // 6. 创建 Prompt 主记录 (TZPrompt)
    const promptData: Record<string, string> = {
      "Name-value": name,
      "BeId-value": beId,
      "LabelField-value": String(labelMeta.Id),
      "ValueField-value": String(valueMeta.Id),
    };
    if (datasetId) promptData["DatasetId-value"] = datasetId;
    if (searchSpec) promptData["Searchspec-value"] = searchSpec;
    if (comments) promptData["Comments-value"] = comments;

    const addPromptResp = await apiFetch("/prompt/TZPrompt/TZPrompt/addObj", "POST", {
      dataset: "",
      data: promptData,
    });
    if (!addPromptResp.ok) {
      throw new Error(
        `创建 Prompt「${name}」失败 (HTTP ${addPromptResp.status}): ${JSON.stringify(addPromptResp.data).slice(0, 300)}`
      );
    }

    let promptId = extractCreatedId(addPromptResp.data);
    if (!promptId) {
      const refetchResp = await apiFetch(
        buildTzParamsUrl(
          "/prompt/TZPrompt/TZPrompt/searchList",
          { "Name-operator": "01", "Name-value": name },
          "Id,Name",
          10
        ),
        "GET"
      );
      const found = extractArray(refetchResp.data).find(
        (item) => String(item.Name ?? "").trim() === name
      );
      promptId = String(found?.Id ?? "").trim();
    }
    if (!promptId) {
      throw new Error(`Prompt「${name}」已提交创建，但未能取回新建记录的 Id。`);
    }

    // 7. 依次创建 Prompt 字段 (TZPromptField)
    const createdFields: CreatePromptFieldResult[] = [];
    for (let i = 0; i < rawInputs.length; i++) {
      const f = rawInputs[i];
      const mf = metaFieldMap.get(f.fieldName)!;
      const isValueOnly = f.fieldName === valueField && f.fieldName !== labelField;
      const display = f.display !== undefined ? f.display : !isValueOnly;
      const searchable = f.searchable !== undefined ? f.searchable : display;
      const required = Boolean(f.required);
      const displayOrder = f.displayOrder !== undefined ? f.displayOrder : i + 1;
      const controlType = f.controlType?.trim() || inferControlType(mf);
      const transformCode =
        f.transformCode !== undefined
          ? f.transformCode.trim()
          : (mf.TransformCode || "").trim();
      const tagCode = `${beName}.${f.fieldName}`;

      const fieldData: Record<string, string> = {
        "PromptId-value": promptId,
        "FieldId-value": String(mf.Id),
        "Type-value": f.type?.trim() || "normal",
        "DisplayFlg-value": display ? "Y" : "N",
        "DisplayOrder-value": String(displayOrder),
        "DisplayName-value": "",
        "TagCode-value": tagCode,
        "ControlType-value": controlType,
        "SearchFlg-value": searchable ? "Y" : "N",
        "Required-value": required ? "Y" : "N",
      };
      if (transformCode) fieldData["TransformCode-value"] = transformCode;
      if (f.comments?.trim()) fieldData["Comments-value"] = f.comments.trim();

      const addFieldResp = await apiFetch(
        `/prompt/TZPrompt/TZPrompt/${encodeURIComponent(promptId)}/TZPromptField/addObj`,
        "POST",
        {
          dataset: "",
          data: fieldData,
        }
      );
      if (!addFieldResp.ok) {
        throw new Error(
          `创建 Prompt 字段「${f.fieldName}」失败 (HTTP ${addFieldResp.status}): ${JSON.stringify(addFieldResp.data).slice(0, 300)}`
        );
      }

      createdFields.push({
        fieldName: f.fieldName,
        fieldId: String(mf.Id),
        tagCode,
        display,
        searchable,
        required,
        displayOrder,
        controlType,
        ...(transformCode ? { transformCode } : {}),
      });
    }

    return {
      success: true,
      status: "created",
      promptId,
      name,
      beName,
      beId,
      labelField,
      valueField,
      ...(datasetId ? { datasetId, datasetName } : {}),
      fields: createdFields,
      ...(createdMessageCollection ? { createdMessageCollection } : {}),
      ...(ensuredMessages.length > 0 ? { ensuredMessages } : {}),
      targetId: apiTab.id,
      targetUrl: pageState.url || apiTab.url,
      message: `已成功创建 Prompt「${name}」（BE: ${beName}，Label: ${labelField}，Value: ${valueField}，共 ${createdFields.length} 个字段，均绑定消息集合 TagCode），无需刷新缓存，可直接在组件 promptName 中使用。`,
    };
  } finally {
    pageBridge.connection.close();
  }
}
