import { PageBridge, PageFetchResult } from "./page-bridge.js";
import { BrowserTabSummary } from "./cdp-tabs.js";
import {
  AdminApiFetch,
  buildTzParamsUrl,
  connectAdminApiSession,
  extractCreatedId,
  extractRows,
  isBusinessError,
  isUnauthorizedResponse,
  unwrapJsonPayload,
} from "./oasis-admin-client.js";

const BUS_SERVICE_BASE = "/com/BusService/BusService";
const BUS_ACTION_BASE = "/com/BusAction/BusAction";
const CODE_ARTIFACT_BASE = "/com/DynamicCodeArtifact/DynamicCodeArtifact";

const BUS_SERVICE_FIELDS = "Id,Name,BusClass,Description,ModificationNumber,Created,LastUpd";
const BUS_ACTION_FIELDS =
  "Id,BusId,BusType,BeActionType,ActionCode,ActionDesc,ActionLevel,ArtifactId,IsOpen,SupportStream,StreamTypeKey,ModificationNumber,Created,LastUpd";
const BUS_ACTION_PARAM_FIELDS =
  "Id,ActionId,ParamName,ParamType,DataType,IsRequire,Sequence,ParamDesc,ModificationNumber";
const CODE_ARTIFACT_FIELDS = "Id,Code,DisplayName,ContentType,CodeContent,Version,ModificationNumber";

const ACTION_CODE_REGEX = /^[A-Za-z0-9]+$/;
const LEGACY_ACTION_CODE_REGEX = /^[A-Za-z0-9-]+$/;
const TOP_LEVEL_PACKAGE_REGEX = /^[ \t]*package\s+[A-Za-z_][\w.]*/m;
const TOP_LEVEL_CLASS_REGEX = /^[ \t]*(?:(?:public|final|abstract)\s+)*class\s+[A-Za-z_]\w*/m;

function collectGroovyCodeWarnings(codeContent: string): string[] {
  const warnings: string[] = [];
  if (/sqlQuery/i.test(codeContent)) {
    warnings.push(
      "检测到脚本包含 sqlQuery（忽略大小写），服务端 ActionImportCheck 硬禁 sqlQuery，建议改用 MapHanderByName 或 ActionUtil。"
    );
  }
  if (TOP_LEVEL_PACKAGE_REGEX.test(codeContent) || TOP_LEVEL_CLASS_REGEX.test(codeContent)) {
    warnings.push(
      "检测到顶层 package/class 声明：Oasis BS Groovy 为裸脚本运行形态（无 package、无 class、无 @Slf4j），建议移除顶层包装以免执行异常。"
    );
  }
  return warnings;
}

export interface BsActionsDeps {
  listTabs?: (port: number) => Promise<BrowserTabSummary[]>;
  openTab?: (port: number, url: string) => Promise<string | void>;
  connectTab?: (port: number, targetId: string) => Promise<PageBridge>;
}

export interface BsConnectionOptions {
  targetId?: string;
  urlMatch?: string;
  port?: number;
  adminUrl?: string;
  previewUrl?: string;
  editorUrl?: string;
}

export interface BsServiceSummary {
  id: string;
  name: string;
  busClass: string;
  description: string;
  modificationNumber?: string | number;
  created?: string;
  lastUpd?: string;
}

export interface BsActionParamDetail {
  id: string;
  actionId: string;
  paramName: string;
  paramType: "input" | "output" | string;
  dataType: string;
  isRequire: "Y" | "N" | string;
  sequence: number;
  paramDesc: string;
  modificationNumber?: string | number;
}

export interface BsArtifactDetail {
  id: string;
  code: string;
  displayName: string;
  contentType: string;
  codeContent: string;
  version: number;
  modificationNumber?: string | number;
}

export interface BsActionDetail {
  id: string;
  busId: string;
  busType: string;
  beActionType: string;
  actionCode: string;
  actionDesc: string;
  actionLevel: string;
  artifactId: string;
  isOpen: string;
  supportStream: string;
  streamTypeKey: string;
  modificationNumber?: string | number;
  params?: {
    input: BsActionParamDetail[];
    output: BsActionParamDetail[];
  };
  artifact?: BsArtifactDetail | null;
}

export interface InspectBsOptions extends BsConnectionOptions {
  bsName?: string;
  actionCode?: string;
  includeCode?: boolean;
  keyword?: string;
  limit?: number;
  page?: number;
}

export interface InspectBsResult {
  success: boolean;
  status: "ok" | "not_found" | "need_admin_tab" | "need_login";
  message: string;
  found?: boolean;
  bsName?: string;
  service?: BsServiceSummary;
  actions?: BsActionDetail[];
  actionFound?: boolean;
  keyword?: string;
  page?: number;
  limit?: number;
  services?: BsServiceSummary[];
  totalServices?: number;
  matchedActions?: Array<{
    id: string;
    busId: string;
    actionCode: string;
    actionDesc: string;
    actionLevel: string;
    artifactId: string;
    isOpen: string;
    supportStream: string;
  }>;
  totalMatchedActions?: number;
  nextStepHint?: string;
  targetId?: string;
  targetUrl?: string;
}

export interface BsActionParamInput {
  paramName: string;
  dataType?: string;
  isRequire?: "Y" | "N";
  sequence?: number;
  paramDesc?: string;
}

export interface SaveBsActionOptions extends BsConnectionOptions {
  bsName: string;
  actionCode: string;
  codeContent: string;
  bsClass?: string;
  bsDescription?: string;
  actionDesc?: string;
  artifactDisplayName?: string;
  isOpen?: "Y" | "N";
  supportStream?: "Y" | "N";
  streamTypeKey?: string;
  params?: {
    input?: BsActionParamInput[];
    output?: BsActionParamInput[];
  };
}

export interface SaveBsActionResult {
  success: boolean;
  status: "created" | "updated" | "need_admin_tab" | "need_login";
  message: string;
  bsName: string;
  bsId?: string;
  bsCreated?: boolean;
  bsUpdated?: boolean;
  actionCode: string;
  actionId?: string;
  actionCreated?: boolean;
  artifactId?: string;
  artifactCode?: string;
  artifactVersion?: number;
  paramsSync?: {
    added: number;
    updated: number;
    deleted: number;
    unchanged: number;
  };
  cacheRefresh?: {
    nudged: boolean;
    reason: string;
  };
  warnings?: string[];
  targetId?: string;
  targetUrl?: string;
}

export interface TestBsActionOptions extends BsConnectionOptions {
  bsName: string;
  actionCode: string;
  params?: Record<string, unknown>;
}

export interface TestBsActionResult {
  success: boolean;
  status: "ok" | "error" | "need_admin_tab" | "need_login";
  message: string;
  bsName: string;
  actionCode: string;
  httpStatus?: number;
  result?: unknown;
  errorCode?: string;
  errorMessage?: string;
  rawResponse?: unknown;
  targetId?: string;
  targetUrl?: string;
}

function toStr(val: unknown): string {
  if (val === null || val === undefined) return "";
  return String(val);
}

function toNum(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function extractTotal(payload: unknown, fallback: number): number {
  const resolved = unwrapJsonPayload(payload);
  if (!resolved || typeof resolved !== "object") return fallback;
  const obj = resolved as Record<string, any>;
  if (typeof obj.total === "number" && Number.isFinite(obj.total)) return obj.total;
  if (typeof obj.total === "string" && obj.total.trim() && Number.isFinite(Number(obj.total))) {
    return Number(obj.total);
  }
  if (obj.data && typeof obj.data === "object") {
    return extractTotal(obj.data, fallback);
  }
  return fallback;
}

function extractSingleObject(payload: unknown): Record<string, any> | null {
  const resolved = unwrapJsonPayload(payload);
  if (!resolved || typeof resolved !== "object") return null;
  const obj = resolved as Record<string, any>;
  if (obj.data !== undefined && obj.data !== null) {
    const inner = unwrapJsonPayload(obj.data);
    if (inner && typeof inner === "object" && !Array.isArray(inner)) {
      return inner as Record<string, any>;
    }
  }
  if (Array.isArray(obj)) return null;
  return obj;
}

function extractErrorInfo(resp: PageFetchResult): { errorCode?: string; errorMessage: string } {
  const resolved = unwrapJsonPayload(resp.data);
  if (resolved && typeof resolved === "object") {
    const obj = resolved as Record<string, any>;
    const code = obj.code !== undefined && obj.code !== null ? String(obj.code) : undefined;
    const msg =
      toStr(obj.msg) ||
      toStr(obj.message) ||
      toStr(obj.error) ||
      (obj.data && typeof obj.data === "object"
        ? toStr((obj.data as any).msg) || toStr((obj.data as any).message)
        : "");
    if (msg) {
      return { errorCode: code, errorMessage: msg };
    }
  }
  if (typeof resolved === "string" && resolved.trim()) {
    return { errorMessage: resolved.trim().slice(0, 800) };
  }
  return { errorMessage: `HTTP ${resp.status}` };
}

function buildPagedTzParamsUrl(
  apiPath: string,
  condition: Record<string, unknown>,
  resultFld: string,
  page = 1,
  limit = 20,
  sort: Record<string, string> = {}
): string {
  const params = new URLSearchParams({
    tzParams: JSON.stringify({
      resultFld,
      sort,
      condition,
      dataset: "",
      page,
      limit,
      resultCount: true,
    }),
  });
  return `${apiPath}?${params.toString()}`;
}

function buildSearchObjUrl(apiPath: string, resultFld: string): string {
  const params = new URLSearchParams({
    tzParams: JSON.stringify({
      resultFld,
      dataset: "",
    }),
  });
  return `${apiPath}?${params.toString()}`;
}

function mapBusService(row: Record<string, any>): BsServiceSummary {
  return {
    id: toStr(row.Id ?? row.id).trim(),
    name: toStr(row.Name ?? row.name).trim(),
    busClass: toStr(row.BusClass ?? row.busClass).trim(),
    description: toStr(row.Description ?? row.description),
    modificationNumber: row.ModificationNumber ?? row.modificationNumber,
    created: row.Created ? toStr(row.Created) : undefined,
    lastUpd: row.LastUpd ? toStr(row.LastUpd) : undefined,
  };
}

function mapBusAction(row: Record<string, any>): BsActionDetail {
  return {
    id: toStr(row.Id ?? row.id).trim(),
    busId: toStr(row.BusId ?? row.busId).trim(),
    busType: toStr(row.BusType ?? row.busType).trim(),
    beActionType: toStr(row.BeActionType ?? row.beActionType).trim(),
    actionCode: toStr(row.ActionCode ?? row.actionCode).trim(),
    actionDesc: toStr(row.ActionDesc ?? row.actionDesc),
    actionLevel: toStr(row.ActionLevel ?? row.actionLevel).trim(),
    artifactId: toStr(row.ArtifactId ?? row.artifactId).trim(),
    isOpen: toStr(row.IsOpen ?? row.isOpen).trim(),
    supportStream: toStr(row.SupportStream ?? row.supportStream).trim(),
    streamTypeKey: toStr(row.StreamTypeKey ?? row.streamTypeKey).trim(),
    modificationNumber: row.ModificationNumber ?? row.modificationNumber,
  };
}

function mapBusActionParam(row: Record<string, any>): BsActionParamDetail {
  return {
    id: toStr(row.Id ?? row.id).trim(),
    actionId: toStr(row.ActionId ?? row.actionId).trim(),
    paramName: toStr(row.ParamName ?? row.paramName).trim(),
    paramType: toStr(row.ParamType ?? row.paramType).trim(),
    dataType: toStr(row.DataType ?? row.dataType).trim(),
    isRequire: toStr(row.IsRequire ?? row.isRequire).trim() || "N",
    sequence: toNum(row.Sequence ?? row.sequence, 1),
    paramDesc: toStr(row.ParamDesc ?? row.paramDesc),
    modificationNumber: row.ModificationNumber ?? row.modificationNumber,
  };
}

function mapArtifact(row: Record<string, any>): BsArtifactDetail {
  return {
    id: toStr(row.Id ?? row.id).trim(),
    code: toStr(row.Code ?? row.code).trim(),
    displayName: toStr(row.DisplayName ?? row.displayName),
    contentType: toStr(row.ContentType ?? row.contentType).trim(),
    codeContent: toStr(row.CodeContent ?? row.codeContent),
    version: toNum(row.Version ?? row.version, 1),
    modificationNumber: row.ModificationNumber ?? row.modificationNumber,
  };
}

async function fetchActionParams(
  apiFetch: AdminApiFetch,
  actionId: string
): Promise<{ rows: BsActionParamDetail[]; unauthorized?: boolean }> {
  const resp = await apiFetch(
    buildTzParamsUrl(
      `${BUS_ACTION_BASE}/${encodeURIComponent(actionId)}/BusActionParam/searchList`,
      {},
      BUS_ACTION_PARAM_FIELDS,
      200,
      { Sequence: "asc" }
    ),
    "GET"
  );
  if (isUnauthorizedResponse(resp)) return { rows: [], unauthorized: true };
  if (isBusinessError(resp)) {
    const err = extractErrorInfo(resp);
    throw new Error(`查询 BusActionParam 失败 (actionId=${actionId}): ${err.errorMessage}`);
  }
  const rows = extractRows(resp.data).map(mapBusActionParam);
  rows.sort((a, b) => a.sequence - b.sequence || a.paramName.localeCompare(b.paramName));
  return { rows };
}

async function fetchArtifactById(
  apiFetch: AdminApiFetch,
  artifactId: string
): Promise<{ artifact: BsArtifactDetail | null; unauthorized?: boolean }> {
  const resp = await apiFetch(
    buildSearchObjUrl(
      `${CODE_ARTIFACT_BASE}/searchObj/${encodeURIComponent(artifactId)}`,
      CODE_ARTIFACT_FIELDS
    ),
    "GET"
  );
  if (isUnauthorizedResponse(resp)) return { artifact: null, unauthorized: true };
  if (isBusinessError(resp)) {
    const err = extractErrorInfo(resp);
    throw new Error(`查询 DynamicCodeArtifact 失败 (artifactId=${artifactId}): ${err.errorMessage}`);
  }
  const obj = extractSingleObject(resp.data);
  if (!obj || !toStr(obj.Id ?? obj.id).trim()) {
    return { artifact: null };
  }
  return { artifact: mapArtifact(obj) };
}

async function fetchBusActionById(
  apiFetch: AdminApiFetch,
  actionId: string
): Promise<{ action: BsActionDetail | null; unauthorized?: boolean }> {
  const resp = await apiFetch(
    buildSearchObjUrl(`${BUS_ACTION_BASE}/searchObj/${encodeURIComponent(actionId)}`, BUS_ACTION_FIELDS),
    "GET"
  );
  if (isUnauthorizedResponse(resp)) return { action: null, unauthorized: true };
  if (isBusinessError(resp)) {
    const err = extractErrorInfo(resp);
    throw new Error(`查询 BusAction 失败 (actionId=${actionId}): ${err.errorMessage}`);
  }
  const obj = extractSingleObject(resp.data);
  if (!obj || !toStr(obj.Id ?? obj.id).trim()) {
    return { action: null };
  }
  return { action: mapBusAction(obj) };
}

/**
 * 只读查询业务服务（BusService）、动作（BusAction）、参数（BusActionParam）与 Groovy 工件源码（DynamicCodeArtifact）。
 */
export async function inspectBs(
  options: InspectBsOptions = {},
  deps: BsActionsDeps = {}
): Promise<InspectBsResult> {
  const bsName = (options.bsName ?? "").trim();
  const actionCode = (options.actionCode ?? "").trim();
  const keyword = (options.keyword ?? "").trim();
  const page = Math.max(1, Math.floor(options.page ?? 1));
  const limit = Math.min(100, Math.max(1, Math.floor(options.limit ?? 20)));

  const session = await connectAdminApiSession(
    {
      port: options.port,
      targetId: options.targetId,
      urlMatch: options.urlMatch,
      adminUrl: options.adminUrl,
      previewUrl: options.previewUrl,
      editorUrl: options.editorUrl,
    },
    deps
  );
  if (!session.ok) {
    return {
      success: false,
      status: session.status,
      message: session.message,
      bsName: bsName || undefined,
      targetId: session.targetId,
      targetUrl: session.targetUrl,
    };
  }

  const { apiFetch, pageBridge, tab, pageState } = session;
  const needLogin = (): InspectBsResult => ({
    success: false,
    status: "need_login",
    message: "当前管理端会话已过期或未登录（HTTP 401），请先在调试 Chrome 中重新登录后重试。",
    bsName: bsName || undefined,
    targetId: tab.id,
    targetUrl: pageState.url,
  });

  try {
    // 1. 精确查询指定业务服务
    if (bsName) {
      const bsResp = await apiFetch(
        buildTzParamsUrl(
          `${BUS_SERVICE_BASE}/searchList`,
          { "Name-operator": "01", "Name-value": bsName },
          BUS_SERVICE_FIELDS,
          20
        ),
        "GET"
      );
      if (isUnauthorizedResponse(bsResp)) return needLogin();
      if (isBusinessError(bsResp)) {
        const err = extractErrorInfo(bsResp);
        throw new Error(`查询业务服务「${bsName}」失败: ${err.errorMessage}`);
      }

      const serviceRow = extractRows(bsResp.data).find(
        (r) => toStr(r.Name ?? r.name).trim() === bsName
      );
      if (!serviceRow) {
        return {
          success: true,
          status: "not_found",
          found: false,
          bsName,
          message: `未找到名称为「${bsName}」的业务服务（BusService）。`,
          nextStepHint: `可改用 inspect_bs({ keyword: "${bsName.slice(0, 12)}" }) 模糊检索，或直接调用 save_bs_action 创建。`,
          targetId: tab.id,
          targetUrl: pageState.url,
        };
      }

      const service = mapBusService(serviceRow);
      const actionsResp = await apiFetch(
        buildTzParamsUrl(
          `${BUS_ACTION_BASE}/searchList`,
          {
            "BusId-operator": "01",
            "BusId-value": service.id,
            "BusType-operator": "01",
            "BusType-value": "BUS",
          },
          BUS_ACTION_FIELDS,
          200
        ),
        "GET"
      );
      if (isUnauthorizedResponse(actionsResp)) return needLogin();
      if (isBusinessError(actionsResp)) {
        const err = extractErrorInfo(actionsResp);
        throw new Error(`查询业务服务「${bsName}」动作列表失败: ${err.errorMessage}`);
      }

      let actions = extractRows(actionsResp.data).map(mapBusAction);
      let actionFound: boolean | undefined;

      if (actionCode) {
        const matched = actions.filter((a) => a.actionCode === actionCode);
        actionFound = matched.length > 0;
        if (actionFound) {
          actions = matched;
        }
      }

      const shouldLoadDetails = Boolean(actionCode ? actionFound : options.includeCode);
      if (shouldLoadDetails) {
        for (const action of actions) {
          const paramRes = await fetchActionParams(apiFetch, action.id);
          if (paramRes.unauthorized) return needLogin();
          action.params = {
            input: paramRes.rows.filter((p) => p.paramType === "input"),
            output: paramRes.rows.filter((p) => p.paramType === "output"),
          };
          if (action.artifactId) {
            const artRes = await fetchArtifactById(apiFetch, action.artifactId);
            if (artRes.unauthorized) return needLogin();
            action.artifact = artRes.artifact;
          } else {
            action.artifact = null;
          }
        }
      }

      return {
        success: true,
        status: "ok",
        found: true,
        bsName: service.name,
        service,
        actions,
        ...(actionCode ? { actionFound } : {}),
        message: actionCode
          ? actionFound
            ? `已查询业务服务「${service.name}」的动作「${actionCode}」详情（含参数与脚本源码）。`
            : `已找到业务服务「${service.name}」，但未找到动作「${actionCode}」（当前共有 ${actions.length} 个动作）。`
          : `已查询业务服务「${service.name}」，共 ${actions.length} 个动作${shouldLoadDetails ? "（已附参数与脚本源码）" : ""}。`,
        targetId: tab.id,
        targetUrl: pageState.url,
      };
    }

    // 2. 分页检索现网 BusService / BusAction 列表
    const bsCondition: Record<string, unknown> = keyword
      ? { "Name-operator": "07", "Name-value": keyword }
      : {};
    const listResp = await apiFetch(
      buildPagedTzParamsUrl(
        `${BUS_SERVICE_BASE}/searchList`,
        bsCondition,
        BUS_SERVICE_FIELDS,
        page,
        limit,
        { LastUpd: "desc" }
      ),
      "GET"
    );
    if (isUnauthorizedResponse(listResp)) return needLogin();
    if (isBusinessError(listResp)) {
      const err = extractErrorInfo(listResp);
      throw new Error(`检索业务服务列表失败: ${err.errorMessage}`);
    }

    const services = extractRows(listResp.data).map(mapBusService);
    const totalServices = extractTotal(listResp.data, services.length);

    let matchedActions: InspectBsResult["matchedActions"];
    let totalMatchedActions: number | undefined;
    if (keyword) {
      const actResp = await apiFetch(
        buildPagedTzParamsUrl(
          `${BUS_ACTION_BASE}/searchList`,
          {
            "BusType-operator": "01",
            "BusType-value": "BUS",
            "ActionCode-operator": "07",
            "ActionCode-value": keyword,
          },
          BUS_ACTION_FIELDS,
          page,
          limit,
          { LastUpd: "desc" }
        ),
        "GET"
      );
      if (isUnauthorizedResponse(actResp)) return needLogin();
      if (!isBusinessError(actResp)) {
        const actRows = extractRows(actResp.data).map(mapBusAction);
        matchedActions = actRows.map((a) => ({
          id: a.id,
          busId: a.busId,
          actionCode: a.actionCode,
          actionDesc: a.actionDesc,
          actionLevel: a.actionLevel,
          artifactId: a.artifactId,
          isOpen: a.isOpen,
          supportStream: a.supportStream,
        }));
        totalMatchedActions = extractTotal(actResp.data, actRows.length);
      }
    }

    return {
      success: true,
      status: "ok",
      keyword: keyword || undefined,
      page,
      limit,
      services,
      totalServices,
      ...(matchedActions !== undefined ? { matchedActions, totalMatchedActions } : {}),
      message: keyword
        ? `按关键字「${keyword}」检索到 ${services.length} 条业务服务（总计 ${totalServices}）${matchedActions ? `、${matchedActions.length} 条匹配动作` : ""}。`
        : `已列出第 ${page} 页共 ${services.length} 条业务服务（总计 ${totalServices}）。`,
      nextStepHint:
        services.length > 0
          ? `选定服务后调用 inspect_bs({ bsName: "${services[0].name}", includeCode: true }) 可查看其全部动作参数与 Groovy 源码。`
          : "未命中服务，可缩短或更换 keyword 重试。",
      targetId: tab.id,
      targetUrl: pageState.url,
    };
  } finally {
    pageBridge.connection.close();
  }
}

interface NormalizedParamSpec {
  paramName: string;
  paramType: "input" | "output";
  dataType: string;
  isRequire: "Y" | "N";
  sequence: number;
  paramDesc: string;
}

function normalizeParamSpecs(params?: SaveBsActionOptions["params"]): {
  managedTypes: Set<"input" | "output">;
  specs: NormalizedParamSpec[];
} {
  const managedTypes = new Set<"input" | "output">();
  const specs: NormalizedParamSpec[] = [];
  if (!params) return { managedTypes, specs };

  const seenNames = new Set<string>();
  const processList = (paramType: "input" | "output", list?: BsActionParamInput[]) => {
    if (list === undefined) return;
    managedTypes.add(paramType);
    list.forEach((item, idx) => {
      const paramName = toStr(item?.paramName).trim();
      if (!paramName) {
        throw new Error(`params.${paramType}[${idx}] 的 paramName 不能为空。`);
      }
      if (seenNames.has(paramName)) {
        throw new Error(
          `参数名「${paramName}」在同一动作内重复（TZ_BUSACTION_PARAM 存在 (ACTION_ID, PARAM_NAME) 唯一约束）。`
        );
      }
      seenNames.add(paramName);

      const dataType = toStr(item?.dataType).trim() || "String";
      const isRequireRaw = toStr(item?.isRequire).trim() || "N";
      if (isRequireRaw !== "Y" && isRequireRaw !== "N") {
        throw new Error(`参数「${paramName}」的 isRequire 仅允许 'Y' 或 'N'，当前为「${isRequireRaw}」。`);
      }
      const sequence = item?.sequence !== undefined ? Number(item.sequence) : idx + 1;
      if (!Number.isInteger(sequence) || sequence < 1 || sequence > 20) {
        throw new Error(`参数「${paramName}」的 sequence 必须为 1–20 的整数，当前为 ${item?.sequence}。`);
      }
      specs.push({
        paramName,
        paramType,
        dataType,
        isRequire: isRequireRaw,
        sequence,
        paramDesc: toStr(item?.paramDesc),
      });
    });
  };

  processList("input", params.input);
  processList("output", params.output);
  return { managedTypes, specs };
}

/**
 * 幂等创建或更新业务服务（BusService）下的 script 类型 Groovy 动作、DynamicCodeArtifact 与 BusActionParam，
 * 避开 BusActionBEService 更新传 ActionCode-value 的后端缺陷，并在改动 BusService/BusActionParam 后自动补刀刷新 BsAction:info 缓存。
 */
export async function saveBsAction(
  options: SaveBsActionOptions,
  deps: BsActionsDeps = {}
): Promise<SaveBsActionResult> {
  const bsName = toStr(options.bsName).trim();
  const actionCode = toStr(options.actionCode).trim();
  const codeContent = toStr(options.codeContent);

  if (!bsName) {
    throw new Error("save_bs_action 需要提供非空的业务服务名称 bsName。");
  }
  if (!actionCode || !LEGACY_ACTION_CODE_REGEX.test(actionCode)) {
    throw new Error(
      `save_bs_action 的 actionCode「${actionCode}」不合法：仅允许字母与数字（^[A-Za-z0-9]+$）。`
    );
  }
  if (!codeContent.trim()) {
    throw new Error("save_bs_action 需要提供非空的 Groovy 脚本内容 codeContent。");
  }
  if (options.streamTypeKey !== undefined && options.streamTypeKey.trim().length > 18) {
    throw new Error("streamTypeKey 长度不能超过 18 个字符。");
  }

  const codeWarnings = collectGroovyCodeWarnings(codeContent);
  const { managedTypes, specs: desiredParams } = normalizeParamSpecs(options.params);

  const session = await connectAdminApiSession(
    {
      port: options.port,
      targetId: options.targetId,
      urlMatch: options.urlMatch,
      adminUrl: options.adminUrl,
      previewUrl: options.previewUrl,
      editorUrl: options.editorUrl,
    },
    deps
  );
  if (!session.ok) {
    return {
      success: false,
      status: session.status,
      message: session.message,
      bsName,
      actionCode,
      targetId: session.targetId,
      targetUrl: session.targetUrl,
    };
  }

  const { apiFetch, pageBridge, tab, pageState } = session;
  const needLogin = (): SaveBsActionResult => ({
    success: false,
    status: "need_login",
    message: "当前管理端会话已过期或未登录（HTTP 401），请先在调试 Chrome 中重新登录后重试。",
    bsName,
    actionCode,
    targetId: tab.id,
    targetUrl: pageState.url,
  });

  try {
    // 1. 查/建 BusService
    const bsResp = await apiFetch(
      buildTzParamsUrl(
        `${BUS_SERVICE_BASE}/searchList`,
        { "Name-operator": "01", "Name-value": bsName },
        BUS_SERVICE_FIELDS,
        20
      ),
      "GET"
    );
    if (isUnauthorizedResponse(bsResp)) return needLogin();
    if (isBusinessError(bsResp)) {
      const err = extractErrorInfo(bsResp);
      throw new Error(`查询业务服务「${bsName}」失败: ${err.errorMessage}`);
    }

    const existingBsRow = extractRows(bsResp.data).find(
      (r) => toStr(r.Name ?? r.name).trim() === bsName
    );
    let bsId = "";
    let bsCreated = false;
    let bsUpdated = false;

    if (!existingBsRow) {
      if (!ACTION_CODE_REGEX.test(actionCode)) {
        throw new Error(
          `save_bs_action 新建动作的 actionCode「${actionCode}」不合法：仅允许字母与数字（^[A-Za-z0-9]+$）。`
        );
      }
      const addBsResp = await apiFetch(`${BUS_SERVICE_BASE}/addObj`, "POST", {
        dataset: "",
        data: {
          "Name-value": bsName,
          "BusClass-value": (options.bsClass ?? "").trim() || "TzBsActionBase",
          "Description-value": options.bsDescription ?? "",
        },
      });
      if (isUnauthorizedResponse(addBsResp)) return needLogin();
      if (isBusinessError(addBsResp)) {
        const err = extractErrorInfo(addBsResp);
        throw new Error(`创建业务服务「${bsName}」失败: ${err.errorMessage}`);
      }
      bsId = extractCreatedId(addBsResp.data);
      if (!bsId) {
        throw new Error(`创建业务服务「${bsName}」成功但响应未返回 Id。`);
      }
      bsCreated = true;
    } else {
      const existingBs = mapBusService(existingBsRow);
      bsId = existingBs.id;
      const bsPatch: Record<string, unknown> = {};
      if (
        options.bsDescription !== undefined &&
        options.bsDescription !== existingBs.description
      ) {
        bsPatch["Description-value"] = options.bsDescription;
      }
      if (
        options.bsClass !== undefined &&
        options.bsClass.trim() &&
        options.bsClass.trim() !== existingBs.busClass
      ) {
        bsPatch["BusClass-value"] = options.bsClass.trim();
      }
      if (Object.keys(bsPatch).length > 0) {
        if (existingBs.modificationNumber !== undefined) {
          bsPatch["ModificationNumber-value"] = existingBs.modificationNumber;
        }
        const updBsResp = await apiFetch(
          `${BUS_SERVICE_BASE}/updateObj/${encodeURIComponent(bsId)}`,
          "POST",
          { dataset: "", data: bsPatch }
        );
        if (isUnauthorizedResponse(updBsResp)) return needLogin();
        if (isBusinessError(updBsResp)) {
          const err = extractErrorInfo(updBsResp);
          throw new Error(`更新业务服务「${bsName}」失败: ${err.errorMessage}`);
        }
        bsUpdated = true;
      }
    }

    // 2. 查是否已有同名 BusAction，拒绝覆盖非 script（如 source）动作
    const actListResp = await apiFetch(
      buildTzParamsUrl(
        `${BUS_ACTION_BASE}/searchList`,
        {
          "BusId-operator": "01",
          "BusId-value": bsId,
          "BusType-operator": "01",
          "BusType-value": "BUS",
          "ActionCode-operator": "01",
          "ActionCode-value": actionCode,
        },
        BUS_ACTION_FIELDS,
        20
      ),
      "GET"
    );
    if (isUnauthorizedResponse(actListResp)) return needLogin();
    if (isBusinessError(actListResp)) {
      const err = extractErrorInfo(actListResp);
      throw new Error(`查询业务服务动作「${bsName}.${actionCode}」失败: ${err.errorMessage}`);
    }

    const existingActionRow = extractRows(actListResp.data).find(
      (r) => toStr(r.ActionCode ?? r.actionCode).trim() === actionCode
    );
    const existingAction = existingActionRow ? mapBusAction(existingActionRow) : null;

    if (!existingAction && !ACTION_CODE_REGEX.test(actionCode)) {
      throw new Error(
        `save_bs_action 新建动作的 actionCode「${actionCode}」不合法：仅允许字母与数字（^[A-Za-z0-9]+$）。`
      );
    }

    if (existingAction && existingAction.actionLevel.toLowerCase() !== "script") {
      throw new Error(
        `拒绝覆盖：业务服务「${bsName}」的动作「${actionCode}」当前 ActionLevel 为「${existingAction.actionLevel}」（非 script）。后端禁止修改 ActionLevel 且源码级动作不可被脚本覆盖，请使用新的 actionCode。`
      );
    }

    // 3. 创建或更新 DynamicCodeArtifact（固定 ContentType: 'GROOVY'）
    let artifactId = existingAction?.artifactId || "";
    let artifactCode = "";
    let artifactVersion = 1;
    let artifactChanged = false;

    if (artifactId) {
      const artRes = await fetchArtifactById(apiFetch, artifactId);
      if (artRes.unauthorized) return needLogin();
      const currentArt = artRes.artifact;
      if (!currentArt) {
        // 关联的工件已不存在，重新创建
        artifactId = "";
      } else {
        artifactCode = currentArt.code;
        artifactVersion = currentArt.version;
        const artPatch: Record<string, unknown> = {};
        if (currentArt.codeContent !== codeContent) {
          artPatch["CodeContent-value"] = codeContent;
        }
        if (
          options.artifactDisplayName !== undefined &&
          options.artifactDisplayName !== currentArt.displayName
        ) {
          artPatch["DisplayName-value"] = options.artifactDisplayName;
        }
        if (Object.keys(artPatch).length > 0) {
          // 重要：更新 DynamicCodeArtifact 时不传 Code-value，避开后端 != 判重缺陷
          if (currentArt.modificationNumber !== undefined) {
            artPatch["ModificationNumber-value"] = currentArt.modificationNumber;
          }
          const updArtResp = await apiFetch(
            `${CODE_ARTIFACT_BASE}/updateObj/${encodeURIComponent(artifactId)}`,
            "POST",
            { dataset: "", data: artPatch }
          );
          if (isUnauthorizedResponse(updArtResp)) return needLogin();
          if (isBusinessError(updArtResp)) {
            const err = extractErrorInfo(updArtResp);
            throw new Error(`更新 Groovy 工件失败 (artifactId=${artifactId}): ${err.errorMessage}`);
          }
          artifactChanged = true;
          const refreshedArt = await fetchArtifactById(apiFetch, artifactId);
          if (refreshedArt.unauthorized) return needLogin();
          if (refreshedArt.artifact) {
            artifactVersion = refreshedArt.artifact.version;
          } else if (artPatch["CodeContent-value"] !== undefined) {
            artifactVersion = currentArt.version + 1;
          }
        }
      }
    }

    if (!artifactId) {
      const baseCode = `${bsName}_${actionCode}`.slice(0, 60);
      let candidateCode = baseCode;
      const displayName =
        (options.artifactDisplayName ?? "").trim() ||
        (options.actionDesc ?? "").trim() ||
        `${bsName}.${actionCode}`;

      let addArtResp = await apiFetch(`${CODE_ARTIFACT_BASE}/addObj`, "POST", {
        dataset: "",
        data: {
          "Code-value": candidateCode,
          "DisplayName-value": displayName,
          "ContentType-value": "GROOVY",
          "CodeContent-value": codeContent,
        },
      });
      if (isUnauthorizedResponse(addArtResp)) return needLogin();
      if (isBusinessError(addArtResp)) {
        const firstErr = extractErrorInfo(addArtResp);
        if (firstErr.errorMessage.includes("已存在")) {
          candidateCode = `${baseCode.slice(0, 48)}_${Date.now().toString(36)}`;
          addArtResp = await apiFetch(`${CODE_ARTIFACT_BASE}/addObj`, "POST", {
            dataset: "",
            data: {
              "Code-value": candidateCode,
              "DisplayName-value": displayName,
              "ContentType-value": "GROOVY",
              "CodeContent-value": codeContent,
            },
          });
          if (isUnauthorizedResponse(addArtResp)) return needLogin();
        }
      }
      if (isBusinessError(addArtResp)) {
        const err = extractErrorInfo(addArtResp);
        throw new Error(`创建 Groovy 工件失败: ${err.errorMessage}`);
      }
      artifactId = extractCreatedId(addArtResp.data);
      if (!artifactId) {
        throw new Error("创建 Groovy 工件成功但响应未返回 Id。");
      }
      artifactCode = candidateCode;
      artifactVersion = 1;
      artifactChanged = true;
    }

    // 4. 创建或更新 BusAction（更新绝不传 ActionCode-value 与 ActionLevel-value）
    let actionId = existingAction?.id || "";
    let actionCreated = false;
    let actionUpdated = false;
    let latestActionModNum: string | number | undefined = existingAction?.modificationNumber;
    let currentActionDesc = existingAction?.actionDesc ?? (options.actionDesc ?? "");

    if (!existingAction) {
      const isOpen = options.isOpen ?? "N";
      const supportStream = options.supportStream ?? "N";
      const streamTypeKey = (options.streamTypeKey ?? "").trim() || "type";
      const addActResp = await apiFetch(`${BUS_ACTION_BASE}/addObj`, "POST", {
        dataset: "",
        data: {
          "BusId-value": bsId,
          "BusType-value": "BUS",
          "BeActionType-value": "Other",
          "ActionCode-value": actionCode,
          "ActionDesc-value": options.actionDesc ?? "",
          "ActionLevel-value": "script",
          "ArtifactId-value": artifactId,
          "IsOpen-value": isOpen,
          "SupportStream-value": supportStream,
          "StreamTypeKey-value": streamTypeKey,
        },
      });
      if (isUnauthorizedResponse(addActResp)) return needLogin();
      if (isBusinessError(addActResp)) {
        const err = extractErrorInfo(addActResp);
        throw new Error(`创建 BusAction「${bsName}.${actionCode}」失败: ${err.errorMessage}`);
      }
      actionId = extractCreatedId(addActResp.data);
      if (!actionId) {
        throw new Error(`创建 BusAction「${bsName}.${actionCode}」成功但响应未返回 Id。`);
      }
      actionCreated = true;
      currentActionDesc = options.actionDesc ?? "";
      const addObj = extractSingleObject(addActResp.data);
      latestActionModNum = addObj?.modificationNum ?? addObj?.ModificationNumber;
    } else {
      const actPatch: Record<string, unknown> = {};
      if (artifactId !== existingAction.artifactId) {
        actPatch["ArtifactId-value"] = artifactId;
      }
      if (options.actionDesc !== undefined && options.actionDesc !== existingAction.actionDesc) {
        actPatch["ActionDesc-value"] = options.actionDesc;
        currentActionDesc = options.actionDesc;
      }
      if (options.isOpen !== undefined && options.isOpen !== existingAction.isOpen) {
        actPatch["IsOpen-value"] = options.isOpen;
      }
      if (
        options.supportStream !== undefined &&
        options.supportStream !== existingAction.supportStream
      ) {
        actPatch["SupportStream-value"] = options.supportStream;
      }
      if (
        options.streamTypeKey !== undefined &&
        options.streamTypeKey.trim() &&
        options.streamTypeKey.trim() !== existingAction.streamTypeKey
      ) {
        actPatch["StreamTypeKey-value"] = options.streamTypeKey.trim();
      }

      if (Object.keys(actPatch).length > 0) {
        if (latestActionModNum !== undefined) {
          actPatch["ModificationNumber-value"] = latestActionModNum;
        }
        // 严格防回归：更新 BusAction 时绝不携带 ActionCode-value 与 ActionLevel-value
        delete actPatch["ActionCode-value"];
        delete actPatch["ActionLevel-value"];

        const updActResp = await apiFetch(
          `${BUS_ACTION_BASE}/updateObj/${encodeURIComponent(actionId)}`,
          "POST",
          { dataset: "", data: actPatch }
        );
        if (isUnauthorizedResponse(updActResp)) return needLogin();
        if (isBusinessError(updActResp)) {
          const err = extractErrorInfo(updActResp);
          throw new Error(`更新 BusAction「${bsName}.${actionCode}」失败: ${err.errorMessage}`);
        }
        actionUpdated = true;
        const updObj = extractSingleObject(updActResp.data);
        if (updObj?.modificationNum !== undefined) {
          latestActionModNum = updObj.modificationNum;
        } else if (updObj?.ModificationNumber !== undefined) {
          latestActionModNum = updObj.ModificationNumber;
        } else {
          latestActionModNum = undefined;
        }
      }
    }

    // 5. 若传入 params，幂等增/改/删对应 BusActionParam
    let paramsSync: SaveBsActionResult["paramsSync"];
    let paramsChanged = false;

    if (managedTypes.size > 0) {
      const paramBase = `${BUS_ACTION_BASE}/${encodeURIComponent(actionId)}/BusActionParam`;
      const curParamsRes = await fetchActionParams(apiFetch, actionId);
      if (curParamsRes.unauthorized) return needLogin();

      const existingByName = new Map<string, BsActionParamDetail>();
      for (const p of curParamsRes.rows) {
        existingByName.set(p.paramName, p);
      }

      const desiredNames = new Set(desiredParams.map((p) => p.paramName));
      let added = 0;
      let updated = 0;
      let deleted = 0;
      let unchanged = 0;

      // 删除不再存在的托管类型参数（先删避免同名不同类型冲突）
      for (const existing of curParamsRes.rows) {
        if (
          managedTypes.has(existing.paramType as "input" | "output") &&
          !desiredNames.has(existing.paramName)
        ) {
          const delResp = await apiFetch(
            `${paramBase}/deleteObj/${encodeURIComponent(existing.id)}`,
            "POST",
            { dataset: "" }
          );
          if (isUnauthorizedResponse(delResp)) return needLogin();
          if (isBusinessError(delResp)) {
            const err = extractErrorInfo(delResp);
            throw new Error(`删除 BusActionParam「${existing.paramName}」失败: ${err.errorMessage}`);
          }
          existingByName.delete(existing.paramName);
          deleted++;
        }
      }

      // 新增或更新参数
      for (const spec of desiredParams) {
        const existing = existingByName.get(spec.paramName);
        if (!existing) {
          const addPResp = await apiFetch(`${paramBase}/addObj`, "POST", {
            dataset: "",
            data: {
              "ActionId-value": actionId,
              "ParamName-value": spec.paramName,
              "ParamType-value": spec.paramType,
              "DataType-value": spec.dataType,
              "IsRequire-value": spec.isRequire,
              "Sequence-value": spec.sequence,
              "ParamDesc-value": spec.paramDesc,
            },
          });
          if (isUnauthorizedResponse(addPResp)) return needLogin();
          if (isBusinessError(addPResp)) {
            const err = extractErrorInfo(addPResp);
            throw new Error(`新增 BusActionParam「${spec.paramName}」失败: ${err.errorMessage}`);
          }
          added++;
        } else {
          const pPatch: Record<string, unknown> = {};
          if (existing.paramType !== spec.paramType) pPatch["ParamType-value"] = spec.paramType;
          if (existing.dataType !== spec.dataType) pPatch["DataType-value"] = spec.dataType;
          if (existing.isRequire !== spec.isRequire) pPatch["IsRequire-value"] = spec.isRequire;
          if (existing.sequence !== spec.sequence) pPatch["Sequence-value"] = spec.sequence;
          if (existing.paramDesc !== spec.paramDesc) pPatch["ParamDesc-value"] = spec.paramDesc;

          if (Object.keys(pPatch).length > 0) {
            pPatch["ActionId-value"] = actionId;
            if (existing.modificationNumber !== undefined) {
              pPatch["ModificationNumber-value"] = existing.modificationNumber;
            }
            const updPResp = await apiFetch(
              `${paramBase}/updateObj/${encodeURIComponent(existing.id)}`,
              "POST",
              { dataset: "", data: pPatch }
            );
            if (isUnauthorizedResponse(updPResp)) return needLogin();
            if (isBusinessError(updPResp)) {
              const err = extractErrorInfo(updPResp);
              throw new Error(`更新 BusActionParam「${spec.paramName}」失败: ${err.errorMessage}`);
            }
            updated++;
          } else {
            unchanged++;
          }
        }
      }

      paramsSync = { added, updated, deleted, unchanged };
      paramsChanged = added > 0 || updated > 0 || deleted > 0;
    }

    // 6. 缓存刷新补刀：改动 BusService 或 BusActionParam 后对 BusAction 执行一次无害 updateObj（不传 ActionCode-value）
    // 以确保后端 ActionScriptCacheInvalidator 在事务提交后失效 BsAction:info 缓存
    let cacheNudged = false;
    let cacheReason = "already_invalidated_by_action_or_artifact";

    if (bsUpdated || paramsChanged) {
      if (latestActionModNum === undefined) {
        const refAct = await fetchBusActionById(apiFetch, actionId);
        if (refAct.unauthorized) return needLogin();
        latestActionModNum = refAct.action?.modificationNumber;
        if (refAct.action) {
          currentActionDesc = refAct.action.actionDesc;
        }
      }
      const nudgeData: Record<string, unknown> = {
        "ActionDesc-value": currentActionDesc,
      };
      if (latestActionModNum !== undefined) {
        nudgeData["ModificationNumber-value"] = latestActionModNum;
      }
      const nudgeResp = await apiFetch(
        `${BUS_ACTION_BASE}/updateObj/${encodeURIComponent(actionId)}`,
        "POST",
        { dataset: "", data: nudgeData }
      );
      if (isUnauthorizedResponse(nudgeResp)) return needLogin();
      if (isBusinessError(nudgeResp)) {
        const err = extractErrorInfo(nudgeResp);
        throw new Error(`触发 BsAction:info 缓存刷新补刀失败: ${err.errorMessage}`);
      }
      cacheNudged = true;
      cacheReason =
        bsUpdated && paramsChanged
          ? "nudged_after_bs_and_params_change"
          : bsUpdated
            ? "nudged_after_bs_change"
            : "nudged_after_params_change";
    } else if (!actionCreated && !actionUpdated && !artifactChanged) {
      cacheReason = "no_changes_detected";
    }

    return {
      success: true,
      status: actionCreated ? "created" : "updated",
      bsName,
      bsId,
      bsCreated,
      bsUpdated,
      actionCode,
      actionId,
      actionCreated,
      artifactId,
      artifactCode: artifactCode || undefined,
      artifactVersion,
      ...(paramsSync ? { paramsSync } : {}),
      cacheRefresh: { nudged: cacheNudged, reason: cacheReason },
      ...(codeWarnings.length > 0 ? { warnings: codeWarnings } : {}),
      message: `${actionCreated ? "已创建" : "已保存更新"}业务服务动作「${bsName}.${actionCode}」（artifactVersion=${artifactVersion}${cacheNudged ? "，已触发缓存刷新补刀" : ""}）。`,
      targetId: tab.id,
      targetUrl: pageState.url,
    };
  } finally {
    pageBridge.connection.close();
  }
}

/**
 * 调用后端 POST /api/com/bus/{bsName}/action-execute/{actionCode} 在线真实执行业务服务动作（绕过 IS_OPEN），
 * 用于验证 ActionImportCheck 白名单、Groovy 编译与返回值。
 */
export async function testBsAction(
  options: TestBsActionOptions,
  deps: BsActionsDeps = {}
): Promise<TestBsActionResult> {
  const bsName = toStr(options.bsName).trim();
  const actionCode = toStr(options.actionCode).trim();
  if (!bsName) {
    throw new Error("test_bs_action 需要提供非空的业务服务名称 bsName。");
  }
  if (!actionCode) {
    throw new Error("test_bs_action 需要提供非空的动作编码 actionCode。");
  }

  const session = await connectAdminApiSession(
    {
      port: options.port,
      targetId: options.targetId,
      urlMatch: options.urlMatch,
      adminUrl: options.adminUrl,
      previewUrl: options.previewUrl,
      editorUrl: options.editorUrl,
    },
    deps
  );
  if (!session.ok) {
    return {
      success: false,
      status: session.status,
      message: session.message,
      bsName,
      actionCode,
      targetId: session.targetId,
      targetUrl: session.targetUrl,
    };
  }

  const { apiFetch, pageBridge, tab, pageState } = session;
  try {
    const resp = await apiFetch(
      `/com/bus/${encodeURIComponent(bsName)}/action-execute/${encodeURIComponent(actionCode)}`,
      "POST",
      options.params ?? {}
    );
    if (isUnauthorizedResponse(resp)) {
      return {
        success: false,
        status: "need_login",
        message: "当前管理端会话已过期或未登录（HTTP 401），请先在调试 Chrome 中重新登录后重试。",
        bsName,
        actionCode,
        httpStatus: resp.status,
        targetId: tab.id,
        targetUrl: pageState.url,
      };
    }

    const rawResponse = unwrapJsonPayload(resp.data);
    const isExecError = (() => {
      if (!resp.ok) return true;
      if (rawResponse && typeof rawResponse === "object" && !Array.isArray(rawResponse)) {
        const code = (rawResponse as Record<string, any>).code;
        if (code !== undefined && code !== null) {
          const norm = String(code).trim().toUpperCase();
          return norm !== "0" && norm !== "OK" && norm !== "200";
        }
      }
      return false;
    })();
    if (isExecError) {
      const err = extractErrorInfo(resp);
      return {
        success: false,
        status: "error",
        bsName,
        actionCode,
        httpStatus: resp.status,
        errorCode: err.errorCode,
        errorMessage: err.errorMessage,
        rawResponse,
        message: `服务端执行「${bsName}.${actionCode}」失败${err.errorCode ? ` [${err.errorCode}]` : ""}: ${err.errorMessage}`,
        targetId: tab.id,
        targetUrl: pageState.url,
      };
    }

    let result: unknown = rawResponse;
    if (rawResponse && typeof rawResponse === "object" && !Array.isArray(rawResponse)) {
      const obj = rawResponse as Record<string, any>;
      if (obj.code !== undefined && obj.data !== undefined) {
        result = unwrapJsonPayload(obj.data);
      }
    }

    return {
      success: true,
      status: "ok",
      bsName,
      actionCode,
      httpStatus: resp.status,
      result,
      rawResponse,
      message: `服务端执行「${bsName}.${actionCode}」成功。`,
      targetId: tab.id,
      targetUrl: pageState.url,
    };
  } finally {
    pageBridge.connection.close();
  }
}
