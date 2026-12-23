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
const META_BE_BASE = "/metadata/TZMetaBE/TZMetaBE";
const BUS_ACTION_BASE = "/com/BusAction/BusAction";
const CODE_ARTIFACT_BASE = "/com/DynamicCodeArtifact/DynamicCodeArtifact";

const BUS_SERVICE_FIELDS = "Id,Name,BusClass,Description,ModificationNumber,Created,LastUpd";
const META_BE_FIELDS = "Id,Name";
const BUS_ACTION_FIELDS =
  "Id,BusId,BusType,BeActionType,ActionCode,ActionDesc,ActionLevel,ArtifactId,IsOpen,SupportStream,StreamTypeKey,ModificationNumber,Created,LastUpd";
const BUS_ACTION_PARAM_FIELDS =
  "Id,ActionId,ParamName,ParamType,DataType,IsRequire,Sequence,ParamDesc,ModificationNumber";
const CODE_ARTIFACT_FIELDS = "Id,Code,DisplayName,ContentType,CodeContent,Version,ModificationNumber";

const ACTION_CODE_REGEX = /^[A-Za-z0-9]+$/;
const LEGACY_ACTION_CODE_REGEX = /^[A-Za-z0-9-]+$/;
const TOP_LEVEL_PACKAGE_REGEX = /^[ \t]*package\s+[A-Za-z_][\w.]*/m;
const TOP_LEVEL_CLASS_REGEX = /^[ \t]*(?:(?:public|final|abstract)\s+)*class\s+[A-Za-z_]\w*/m;
const BE_WRITE_DB_CALL_REGEX =
  /\b(?:insertEntity|insertEntityList|batchInsertList|updateEntityById|updateEntityByIdList|updateEntityByCondition|batchUpdateList|deleteEntityById|deleteEntityByCondition)\s*\(/;

/**
 * 平台码表 BE_HOOK_FUNCTION 定义的全部 25 个合法 BE 生命周期 Hook 名称。
 */
export const BE_HOOK_FUNCTIONS = [
  "beforeInsertEntity",
  "afterInsertEntity",
  "beforeInsertEntityList",
  "afterInsertEntityList",
  "beforeUpdateEntity",
  "afterUpdateEntity",
  "beforeBatchUpdateEntityList",
  "afterBatchUpdateEntityList",
  "beforeUpdateEntityByCondition",
  "afterUpdateEntityByCondition",
  "beforeDeleteEntity",
  "afterDeleteEntity",
  "beforeBatchDeleteEntity",
  "afterBatchDeleteEntity",
  "beforeDeleteEntityByCondition",
  "afterDeleteEntityByCondition",
  "beforeInterBinding",
  "afterInterBinding",
  "beforeUnInterBinding",
  "afterUnInterBinding",
  "beforeTransition",
  "afterTransition",
  "afterSearchEntityObj",
  "afterSearchEntityObjByCondition",
  "afterSearchEntityList",
] as const;

export type BeHookFunction = (typeof BE_HOOK_FUNCTIONS)[number];
const BE_HOOK_FUNCTION_SET = new Set<string>(BE_HOOK_FUNCTIONS);

export type ActionScope = "bs" | "be";
export type BeActionType = "Hook" | "Other";

function collectGroovyCodeWarnings(
  codeContent: string,
  scope: ActionScope,
  beActionType?: BeActionType,
  actionCode?: string
): string[] {
  const warnings: string[] = [];
  if (/sqlQuery/i.test(codeContent)) {
    warnings.push(
      "检测到脚本包含 sqlQuery（忽略大小写），服务端 ActionImportCheck 硬禁 sqlQuery，建议改用 MapHanderByName 或 ActionUtil。"
    );
  }
  if (TOP_LEVEL_PACKAGE_REGEX.test(codeContent) || TOP_LEVEL_CLASS_REGEX.test(codeContent)) {
    warnings.push(
      "检测到顶层 package/class 声明：Oasis Groovy 为裸脚本运行形态（无 package、无 class、无 @Slf4j），建议移除顶层包装以免执行异常。"
    );
  }

  if (scope === "be" && beActionType === "Hook") {
    if (actionCode && /^after/i.test(actionCode) && !/\bsetAfterRsMap\s*\(/.test(codeContent)) {
      warnings.push(
        `检测到 after* 钩子「${actionCode}」未调用 setAfterRsMap(...)：挂载 after* Groovy 钩子后框架不会自动回填 afterRsMap，遗漏会导致对应 CRUD/查询接口返回 null，建议显式执行 intFunParmBean.setAfterRsMap(intFunParmBean.getRunRsMap())。`
      );
    }
    if (/\bparamMap\b/.test(codeContent) || /\boutFunParmBean\b/.test(codeContent)) {
      warnings.push(
        "检测到 BE Hook 脚本引用了 paramMap 或 outFunParmBean：BE Hook 的注入变量为 intFunParmBean 与 beBean，请改用 intFunParmBean.getFieldNameList() / getFieldDataList() / getStrParams() / getRunRsMap()。"
      );
    }
  }

  if (scope === "be" && beActionType === "Other") {
    if (/\bintFunParmBean\b/.test(codeContent) || /\bparamMap\b/.test(codeContent)) {
      warnings.push(
        "检测到 BE Other 脚本引用了 intFunParmBean 或 paramMap：BE Other 的注入变量为 outFunParmBean 与 beBean，请改用 outFunParmBean.getStrParams() 配合 JSONUtil / JacksonUtil 解析入参。"
      );
    }
    if (BE_WRITE_DB_CALL_REGEX.test(codeContent) && !/\bJpaTransactionManager\b/.test(codeContent)) {
      warnings.push(
        "检测到 BE Other 脚本包含写库调用（insert/update/delete）但未使用 JpaTransactionManager：BE Other 无默认事务包裹，涉及多表写库或状态变更时建议显式开启 JPA 事务并在异常时回滚。"
      );
    }
  }

  return warnings;
}

export interface GroovyActionsDeps {
  listTabs?: (port: number) => Promise<BrowserTabSummary[]>;
  openTab?: (port: number, url: string) => Promise<string | void>;
  connectTab?: (port: number, targetId: string) => Promise<PageBridge>;
}

export interface GroovyConnectionOptions {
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

export interface BeEntitySummary {
  id: string;
  name: string;
}

export interface ActionParamDetail {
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

export interface ArtifactDetail {
  id: string;
  code: string;
  displayName: string;
  contentType: string;
  codeContent: string;
  version: number;
  modificationNumber?: string | number;
}

export interface GroovyActionDetail {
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
    input: ActionParamDetail[];
    output: ActionParamDetail[];
  };
  artifact?: ArtifactDetail | null;
}

export interface InspectActionOptions extends GroovyConnectionOptions {
  scope: ActionScope;
  bsName?: string;
  beName?: string;
  beActionType?: BeActionType;
  actionCode?: string;
  includeCode?: boolean;
  keyword?: string;
  limit?: number;
  page?: number;
}

export interface InspectActionResult {
  success: boolean;
  status: "ok" | "not_found" | "need_admin_tab" | "need_login";
  scope: ActionScope;
  message: string;
  found?: boolean;
  bsName?: string;
  beName?: string;
  beActionType?: BeActionType;
  service?: BsServiceSummary;
  entity?: BeEntitySummary;
  actions?: GroovyActionDetail[];
  actionFound?: boolean;
  keyword?: string;
  page?: number;
  limit?: number;
  services?: BsServiceSummary[];
  totalServices?: number;
  entities?: BeEntitySummary[];
  totalEntities?: number;
  matchedActions?: Array<{
    id: string;
    busId: string;
    busType?: string;
    beActionType?: string;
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

export interface ActionParamInput {
  paramName: string;
  dataType?: string;
  isRequire?: "Y" | "N";
  sequence?: number;
  paramDesc?: string;
}

export interface SaveActionOptions extends GroovyConnectionOptions {
  scope: ActionScope;
  bsName?: string;
  beName?: string;
  beActionType?: BeActionType;
  actionCode: string;
  codeContent: string;
  bsClass?: string;
  bsDescription?: string;
  actionDesc?: string;
  artifactDisplayName?: string;
  isOpen?: "Y" | "N";
  supportStream?: "Y" | "N";
  streamTypeKey?: string;
  allowOverrideSource?: boolean;
  params?: {
    input?: ActionParamInput[];
    output?: ActionParamInput[];
  };
}

export interface SaveActionResult {
  success: boolean;
  status: "created" | "updated" | "need_admin_tab" | "need_login";
  scope: ActionScope;
  message: string;
  bsName?: string;
  bsId?: string;
  bsCreated?: boolean;
  bsUpdated?: boolean;
  beName?: string;
  beId?: string;
  beActionType?: BeActionType;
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

export interface TestActionOptions extends GroovyConnectionOptions {
  scope: ActionScope;
  bsName?: string;
  beName?: string;
  beActionType?: BeActionType;
  actionCode: string;
  params?: Record<string, unknown>;
}

export interface TestActionResult {
  success: boolean;
  status: "ok" | "error" | "need_admin_tab" | "need_login";
  scope: ActionScope;
  message: string;
  bsName?: string;
  beName?: string;
  actionCode: string;
  httpStatus?: number;
  result?: unknown;
  errorCode?: string;
  errorMessage?: string;
  rawResponse?: unknown;
  nextStepHint?: string;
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

function mapBeEntity(row: Record<string, any>): BeEntitySummary {
  return {
    id: toStr(row.Id ?? row.id).trim(),
    name: toStr(row.Name ?? row.name).trim(),
  };
}

function mapBusAction(row: Record<string, any>): GroovyActionDetail {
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

function mapBusActionParam(row: Record<string, any>): ActionParamDetail {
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

function mapArtifact(row: Record<string, any>): ArtifactDetail {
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

async function resolveBeByName(
  apiFetch: AdminApiFetch,
  beName: string
): Promise<{ entity: BeEntitySummary | null; unauthorized?: boolean }> {
  const resp = await apiFetch(
    buildTzParamsUrl(
      `${META_BE_BASE}/searchList`,
      { "Name-operator": "01", "Name-value": beName },
      META_BE_FIELDS,
      20
    ),
    "GET"
  );
  if (isUnauthorizedResponse(resp)) return { entity: null, unauthorized: true };
  if (isBusinessError(resp)) {
    const err = extractErrorInfo(resp);
    throw new Error(`查询业务实体「${beName}」(TZMetaBE) 失败: ${err.errorMessage}`);
  }
  const row = extractRows(resp.data).find((r) => toStr(r.Name ?? r.name).trim() === beName);
  return { entity: row ? mapBeEntity(row) : null };
}

async function fetchActionParams(
  apiFetch: AdminApiFetch,
  actionId: string
): Promise<{ rows: ActionParamDetail[]; unauthorized?: boolean }> {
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
): Promise<{ artifact: ArtifactDetail | null; unauthorized?: boolean }> {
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
): Promise<{ action: GroovyActionDetail | null; unauthorized?: boolean }> {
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

async function loadActionDetails(
  apiFetch: AdminApiFetch,
  actions: GroovyActionDetail[]
): Promise<{ unauthorized?: boolean }> {
  for (const action of actions) {
    const paramRes = await fetchActionParams(apiFetch, action.id);
    if (paramRes.unauthorized) return { unauthorized: true };
    action.params = {
      input: paramRes.rows.filter((p) => p.paramType === "input"),
      output: paramRes.rows.filter((p) => p.paramType === "output"),
    };
    if (action.artifactId) {
      const artRes = await fetchArtifactById(apiFetch, action.artifactId);
      if (artRes.unauthorized) return { unauthorized: true };
      action.artifact = artRes.artifact;
    } else {
      action.artifact = null;
    }
  }
  return {};
}

interface UpsertArtifactResult {
  artifactId: string;
  artifactCode: string;
  artifactVersion: number;
  artifactChanged: boolean;
  unauthorized?: boolean;
}

async function upsertArtifact(
  apiFetch: AdminApiFetch,
  opts: {
    existingArtifactId: string;
    baseCode: string;
    defaultDisplayName: string;
    artifactDisplayName?: string;
    codeContent: string;
  }
): Promise<UpsertArtifactResult> {
  let artifactId = opts.existingArtifactId;
  let artifactCode = "";
  let artifactVersion = 1;
  let artifactChanged = false;

  if (artifactId) {
    const artRes = await fetchArtifactById(apiFetch, artifactId);
    if (artRes.unauthorized) {
      return { artifactId, artifactCode, artifactVersion, artifactChanged, unauthorized: true };
    }
    const currentArt = artRes.artifact;
    if (!currentArt) {
      artifactId = "";
    } else {
      artifactCode = currentArt.code;
      artifactVersion = currentArt.version;
      const artPatch: Record<string, unknown> = {};
      if (currentArt.codeContent !== opts.codeContent) {
        artPatch["CodeContent-value"] = opts.codeContent;
      }
      if (
        opts.artifactDisplayName !== undefined &&
        opts.artifactDisplayName !== currentArt.displayName
      ) {
        artPatch["DisplayName-value"] = opts.artifactDisplayName;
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
        if (isUnauthorizedResponse(updArtResp)) {
          return { artifactId, artifactCode, artifactVersion, artifactChanged, unauthorized: true };
        }
        if (isBusinessError(updArtResp)) {
          const err = extractErrorInfo(updArtResp);
          throw new Error(`更新 Groovy 工件失败 (artifactId=${artifactId}): ${err.errorMessage}`);
        }
        artifactChanged = true;
        const refreshedArt = await fetchArtifactById(apiFetch, artifactId);
        if (refreshedArt.unauthorized) {
          return { artifactId, artifactCode, artifactVersion, artifactChanged, unauthorized: true };
        }
        if (refreshedArt.artifact) {
          artifactVersion = refreshedArt.artifact.version;
        } else if (artPatch["CodeContent-value"] !== undefined) {
          artifactVersion = currentArt.version + 1;
        }
      }
    }
  }

  if (!artifactId) {
    const baseCode = opts.baseCode.slice(0, 60);
    let candidateCode = baseCode;
    const displayName = (opts.artifactDisplayName ?? "").trim() || opts.defaultDisplayName;

    let addArtResp = await apiFetch(`${CODE_ARTIFACT_BASE}/addObj`, "POST", {
      dataset: "",
      data: {
        "Code-value": candidateCode,
        "DisplayName-value": displayName,
        "ContentType-value": "GROOVY",
        "CodeContent-value": opts.codeContent,
      },
    });
    if (isUnauthorizedResponse(addArtResp)) {
      return { artifactId, artifactCode, artifactVersion, artifactChanged, unauthorized: true };
    }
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
            "CodeContent-value": opts.codeContent,
          },
        });
        if (isUnauthorizedResponse(addArtResp)) {
          return { artifactId, artifactCode, artifactVersion, artifactChanged, unauthorized: true };
        }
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

  return { artifactId, artifactCode, artifactVersion, artifactChanged };
}

interface NormalizedParamSpec {
  paramName: string;
  paramType: "input" | "output";
  dataType: string;
  isRequire: "Y" | "N";
  sequence: number;
  paramDesc: string;
}

function normalizeParamSpecs(params?: SaveActionOptions["params"]): {
  managedTypes: Set<"input" | "output">;
  specs: NormalizedParamSpec[];
} {
  const managedTypes = new Set<"input" | "output">();
  const specs: NormalizedParamSpec[] = [];
  if (!params) return { managedTypes, specs };

  const seenNames = new Set<string>();
  const processList = (paramType: "input" | "output", list?: ActionParamInput[]) => {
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

async function syncActionParams(
  apiFetch: AdminApiFetch,
  actionId: string,
  managedTypes: Set<"input" | "output">,
  desiredParams: NormalizedParamSpec[]
): Promise<{
  paramsSync?: SaveActionResult["paramsSync"];
  paramsChanged: boolean;
  unauthorized?: boolean;
}> {
  if (managedTypes.size === 0) {
    return { paramsChanged: false };
  }

  const paramBase = `${BUS_ACTION_BASE}/${encodeURIComponent(actionId)}/BusActionParam`;
  const curParamsRes = await fetchActionParams(apiFetch, actionId);
  if (curParamsRes.unauthorized) return { paramsChanged: false, unauthorized: true };

  const existingByName = new Map<string, ActionParamDetail>();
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
      if (isUnauthorizedResponse(delResp)) return { paramsChanged: false, unauthorized: true };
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
      if (isUnauthorizedResponse(addPResp)) return { paramsChanged: false, unauthorized: true };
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
        if (isUnauthorizedResponse(updPResp)) return { paramsChanged: false, unauthorized: true };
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

  return {
    paramsSync: { added, updated, deleted, unchanged },
    paramsChanged: added > 0 || updated > 0 || deleted > 0,
  };
}

async function nudgeBusActionCache(
  apiFetch: AdminApiFetch,
  actionId: string,
  currentActionDesc: string,
  latestActionModNum: string | number | undefined,
  cacheLabel: string
): Promise<{ unauthorized?: boolean }> {
  let modNum = latestActionModNum;
  let desc = currentActionDesc;
  if (modNum === undefined) {
    const refAct = await fetchBusActionById(apiFetch, actionId);
    if (refAct.unauthorized) return { unauthorized: true };
    modNum = refAct.action?.modificationNumber;
    if (refAct.action) {
      desc = refAct.action.actionDesc;
    }
  }
  const nudgeData: Record<string, unknown> = {
    "ActionDesc-value": desc,
  };
  if (modNum !== undefined) {
    nudgeData["ModificationNumber-value"] = modNum;
  }
  // 严格不传 ActionCode-value / ActionLevel-value
  const nudgeResp = await apiFetch(
    `${BUS_ACTION_BASE}/updateObj/${encodeURIComponent(actionId)}`,
    "POST",
    { dataset: "", data: nudgeData }
  );
  if (isUnauthorizedResponse(nudgeResp)) return { unauthorized: true };
  if (isBusinessError(nudgeResp)) {
    const err = extractErrorInfo(nudgeResp);
    throw new Error(`触发 ${cacheLabel} 缓存刷新补刀失败: ${err.errorMessage}`);
  }
  return {};
}

function buildHookCrudVerificationHint(beName: string, actionCode: string): string {
  if (/Insert/i.test(actionCode)) {
    return `后端 ActionUtil.callBEAction 禁止直接执行 BE Hook「${actionCode}」。请通过业务实体「${beName}」的新增接口（addObj / batchAddList）或管理端页面新增测试记录以触发验证。`;
  }
  if (/Update/i.test(actionCode)) {
    return `后端 ActionUtil.callBEAction 禁止直接执行 BE Hook「${actionCode}」。请通过业务实体「${beName}」的更新接口（updateObj / batchUpdateList / updateObjByCondition）或管理端页面修改测试记录以触发验证。`;
  }
  if (/Delete/i.test(actionCode)) {
    return `后端 ActionUtil.callBEAction 禁止直接执行 BE Hook「${actionCode}」。请通过业务实体「${beName}」的删除接口（deleteObj / batchDeleteObj / deleteObjByCondition）或管理端页面删除测试记录以触发验证。`;
  }
  if (/Search/i.test(actionCode)) {
    return `后端 ActionUtil.callBEAction 禁止直接执行 BE Hook「${actionCode}」。请通过业务实体「${beName}」的查询接口（searchList / searchObj / searchObjByCondition）或页面列表/详情查询触发验证。`;
  }
  if (/InterBinding/i.test(actionCode)) {
    return `后端 ActionUtil.callBEAction 禁止直接执行 BE Hook「${actionCode}」。请通过业务实体「${beName}」的中间表绑定/解绑操作触发验证。`;
  }
  if (/Transition/i.test(actionCode)) {
    return `后端 ActionUtil.callBEAction 禁止直接执行 BE Hook「${actionCode}」。请通过业务实体「${beName}」的状态机转换操作触发验证。`;
  }
  return `后端 ActionUtil.callBEAction 禁止直接执行 BE Hook「${actionCode}」。请通过业务实体「${beName}」对应的标准 CRUD 或管理端页面操作触发验证。`;
}

/**
 * 统一只读查询 BS（BusService）或 BE（TZMetaBE Hook/Other）的 Groovy 动作、参数定义与工件源码。
 */
export async function inspectAction(
  options: InspectActionOptions,
  deps: GroovyActionsDeps = {}
): Promise<InspectActionResult> {
  const scope = options.scope;
  if (scope !== "bs" && scope !== "be") {
    throw new Error(`inspect_action 需要指定有效的 scope（"bs" 或 "be"），当前为「${String(scope)}」。`);
  }

  const bsName = (options.bsName ?? "").trim();
  const beName = (options.beName ?? "").trim();
  const beActionType = options.beActionType;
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
      scope,
      message: session.message,
      bsName: scope === "bs" ? bsName || undefined : undefined,
      beName: scope === "be" ? beName || undefined : undefined,
      targetId: session.targetId,
      targetUrl: session.targetUrl,
    };
  }

  const { apiFetch, pageBridge, tab, pageState } = session;
  const needLogin = (): InspectActionResult => ({
    success: false,
    status: "need_login",
    scope,
    message: "当前管理端会话已过期或未登录（HTTP 401），请先在调试 Chrome 中重新登录后重试。",
    bsName: scope === "bs" ? bsName || undefined : undefined,
    beName: scope === "be" ? beName || undefined : undefined,
    targetId: tab.id,
    targetUrl: pageState.url,
  });

  try {
    if (scope === "bs") {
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
            scope: "bs",
            found: false,
            bsName,
            message: `未找到名称为「${bsName}」的业务服务（BusService）。`,
            nextStepHint: `可改用 inspect_action({ scope: "bs", keyword: "${bsName.slice(0, 12)}" }) 模糊检索，或直接调用 save_action({ scope: "bs", ... }) 创建。`,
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
          const detailRes = await loadActionDetails(apiFetch, actions);
          if (detailRes.unauthorized) return needLogin();
        }

        return {
          success: true,
          status: "ok",
          scope: "bs",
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

      let matchedActions: InspectActionResult["matchedActions"];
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
            busType: a.busType,
            beActionType: a.beActionType,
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
        scope: "bs",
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
            ? `选定服务后调用 inspect_action({ scope: "bs", bsName: "${services[0].name}", includeCode: true }) 可查看其全部动作参数与 Groovy 源码。`
            : "未命中服务，可缩短或更换 keyword 重试。",
        targetId: tab.id,
        targetUrl: pageState.url,
      };
    }

    // scope === "be"
    if (beName) {
      const beRes = await resolveBeByName(apiFetch, beName);
      if (beRes.unauthorized) return needLogin();
      if (!beRes.entity) {
        return {
          success: true,
          status: "not_found",
          scope: "be",
          found: false,
          beName,
          ...(beActionType ? { beActionType } : {}),
          message: `未找到名称为「${beName}」的业务实体（TZMetaBE）。`,
          nextStepHint: `可改用 inspect_action({ scope: "be", keyword: "${beName.slice(0, 12)}" }) 或 inspect_be({ beKeyword: "${beName.slice(0, 12)}" }) 模糊检索实体名称。`,
          targetId: tab.id,
          targetUrl: pageState.url,
        };
      }

      const entity = beRes.entity;
      const cond: Record<string, unknown> = {
        "BusId-operator": "01",
        "BusId-value": entity.id,
        "BusType-operator": "01",
        "BusType-value": "BE",
      };
      if (beActionType) {
        cond["BeActionType-operator"] = "01";
        cond["BeActionType-value"] = beActionType;
      }

      const actionsResp = await apiFetch(
        buildTzParamsUrl(`${BUS_ACTION_BASE}/searchList`, cond, BUS_ACTION_FIELDS, 200),
        "GET"
      );
      if (isUnauthorizedResponse(actionsResp)) return needLogin();
      if (isBusinessError(actionsResp)) {
        const err = extractErrorInfo(actionsResp);
        throw new Error(`查询业务实体「${beName}」动作列表失败: ${err.errorMessage}`);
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
        const detailRes = await loadActionDetails(apiFetch, actions);
        if (detailRes.unauthorized) return needLogin();
      }

      return {
        success: true,
        status: "ok",
        scope: "be",
        found: true,
        beName: entity.name,
        ...(beActionType ? { beActionType } : {}),
        entity,
        actions,
        ...(actionCode ? { actionFound } : {}),
        message: actionCode
          ? actionFound
            ? `已查询业务实体「${entity.name}」的 BE 动作「${actionCode}」详情（含参数与脚本源码）。`
            : `已找到业务实体「${entity.name}」，但未找到动作「${actionCode}」（当前共有 ${actions.length} 个${beActionType ? ` ${beActionType}` : ""} 动作）。`
          : `已查询业务实体「${entity.name}」，共 ${actions.length} 个${beActionType ? ` ${beActionType}` : ""} 动作${shouldLoadDetails ? "（已附参数与脚本源码）" : ""}。`,
        targetId: tab.id,
        targetUrl: pageState.url,
      };
    }

    // 跨 BE 分页检索现网 BE Action 与可选实体列表
    const actCondition: Record<string, unknown> = {
      "BusType-operator": "01",
      "BusType-value": "BE",
    };
    if (beActionType) {
      actCondition["BeActionType-operator"] = "01";
      actCondition["BeActionType-value"] = beActionType;
    }
    if (keyword) {
      actCondition["ActionCode-operator"] = "07";
      actCondition["ActionCode-value"] = keyword;
    }

    const actResp = await apiFetch(
      buildPagedTzParamsUrl(`${BUS_ACTION_BASE}/searchList`, actCondition, BUS_ACTION_FIELDS, page, limit, {
        LastUpd: "desc",
      }),
      "GET"
    );
    if (isUnauthorizedResponse(actResp)) return needLogin();
    if (isBusinessError(actResp)) {
      const err = extractErrorInfo(actResp);
      throw new Error(`检索 BE 动作列表失败: ${err.errorMessage}`);
    }

    const actRows = extractRows(actResp.data).map(mapBusAction);
    const matchedActions = actRows.map((a) => ({
      id: a.id,
      busId: a.busId,
      busType: a.busType,
      beActionType: a.beActionType,
      actionCode: a.actionCode,
      actionDesc: a.actionDesc,
      actionLevel: a.actionLevel,
      artifactId: a.artifactId,
      isOpen: a.isOpen,
      supportStream: a.supportStream,
    }));
    const totalMatchedActions = extractTotal(actResp.data, actRows.length);

    let entities: BeEntitySummary[] | undefined;
    let totalEntities: number | undefined;
    if (keyword) {
      const beListResp = await apiFetch(
        buildPagedTzParamsUrl(
          `${META_BE_BASE}/searchList`,
          { "Name-operator": "07", "Name-value": keyword },
          META_BE_FIELDS,
          page,
          limit
        ),
        "GET"
      );
      if (isUnauthorizedResponse(beListResp)) return needLogin();
      if (!isBusinessError(beListResp)) {
        entities = extractRows(beListResp.data).map(mapBeEntity);
        totalEntities = extractTotal(beListResp.data, entities.length);
      }
    }

    return {
      success: true,
      status: "ok",
      scope: "be",
      ...(beActionType ? { beActionType } : {}),
      keyword: keyword || undefined,
      page,
      limit,
      ...(entities !== undefined ? { entities, totalEntities } : {}),
      matchedActions,
      totalMatchedActions,
      message: keyword
        ? `按关键字「${keyword}」检索到 ${matchedActions.length} 条 BE 动作（总计 ${totalMatchedActions}）${entities ? `、${entities.length} 个匹配实体` : ""}。`
        : `已列出第 ${page} 页共 ${matchedActions.length} 条 BE 动作（总计 ${totalMatchedActions}）。`,
      nextStepHint:
        entities && entities.length > 0
          ? `选定实体后调用 inspect_action({ scope: "be", beName: "${entities[0].name}", includeCode: true }) 可查看该 BE 全部 Hook/Other 动作与 Groovy 源码。`
          : `调用 inspect_action({ scope: "be", beName: "<实体名>", includeCode: true }) 可查看指定 BE 的全部 Hook/Other 动作与 Groovy 源码。`,
      targetId: tab.id,
      targetUrl: pageState.url,
    };
  } finally {
    pageBridge.connection.close();
  }
}

/**
 * 统一幂等创建或更新 BS（BusService）或 BE（Hook / Other）Groovy 动作、代码工件与参数，
 * 内置后端避坑、静态软警告与缓存刷新补刀。
 */
export async function saveAction(
  options: SaveActionOptions,
  deps: GroovyActionsDeps = {}
): Promise<SaveActionResult> {
  const scope = options.scope;
  if (scope !== "bs" && scope !== "be") {
    throw new Error(`save_action 需要指定有效的 scope（"bs" 或 "be"），当前为「${String(scope)}」。`);
  }

  const actionCode = toStr(options.actionCode).trim();
  const codeContent = toStr(options.codeContent);

  if (!codeContent.trim()) {
    throw new Error("save_action 需要提供非空的 Groovy 脚本内容 codeContent。");
  }

  if (scope === "bs") {
    const bsName = toStr(options.bsName).trim();
    if (!bsName) {
      throw new Error('save_action (scope="bs") 需要提供非空的业务服务名称 bsName。');
    }
    if (!actionCode || !LEGACY_ACTION_CODE_REGEX.test(actionCode)) {
      throw new Error(
        `save_action 的 actionCode「${actionCode}」不合法：仅允许字母与数字（^[A-Za-z0-9]+$）。`
      );
    }
    if (options.streamTypeKey !== undefined && options.streamTypeKey.trim().length > 18) {
      throw new Error("streamTypeKey 长度不能超过 18 个字符。");
    }

    const codeWarnings = collectGroovyCodeWarnings(codeContent, "bs", undefined, actionCode);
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
        scope: "bs",
        message: session.message,
        bsName,
        actionCode,
        targetId: session.targetId,
        targetUrl: session.targetUrl,
      };
    }

    const { apiFetch, pageBridge, tab, pageState } = session;
    const needLogin = (): SaveActionResult => ({
      success: false,
      status: "need_login",
      scope: "bs",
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
            `save_action 新建动作的 actionCode「${actionCode}」不合法：仅允许字母与数字（^[A-Za-z0-9]+$）。`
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
          `save_action 新建动作的 actionCode「${actionCode}」不合法：仅允许字母与数字（^[A-Za-z0-9]+$）。`
        );
      }

      if (existingAction && existingAction.actionLevel.toLowerCase() !== "script") {
        throw new Error(
          `拒绝覆盖：业务服务「${bsName}」的动作「${actionCode}」当前 ActionLevel 为「${existingAction.actionLevel}」（非 script）。后端禁止修改 ActionLevel 且源码级动作不可被脚本覆盖，请使用新的 actionCode。`
        );
      }

      // 3. 创建或更新 DynamicCodeArtifact
      const artResult = await upsertArtifact(apiFetch, {
        existingArtifactId: existingAction?.artifactId || "",
        baseCode: `${bsName}_${actionCode}`,
        defaultDisplayName: (options.actionDesc ?? "").trim() || `${bsName}.${actionCode}`,
        artifactDisplayName: options.artifactDisplayName,
        codeContent,
      });
      if (artResult.unauthorized) return needLogin();
      const { artifactId, artifactCode, artifactVersion, artifactChanged } = artResult;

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

      // 5. 同步参数
      const syncRes = await syncActionParams(apiFetch, actionId, managedTypes, desiredParams);
      if (syncRes.unauthorized) return needLogin();
      const { paramsSync, paramsChanged } = syncRes;

      // 6. 缓存刷新补刀
      let cacheNudged = false;
      let cacheReason = "already_invalidated_by_action_or_artifact";

      if (bsUpdated || paramsChanged) {
        const nudgeRes = await nudgeBusActionCache(
          apiFetch,
          actionId,
          currentActionDesc,
          latestActionModNum,
          "BsAction:info"
        );
        if (nudgeRes.unauthorized) return needLogin();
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
        scope: "bs",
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

  // scope === "be"
  const beName = toStr(options.beName).trim();
  const beActionType = options.beActionType;

  if (!beName) {
    throw new Error('save_action (scope="be") 需要提供非空的业务实体名称 beName。');
  }
  if (beActionType !== "Hook" && beActionType !== "Other") {
    throw new Error(
      `save_action (scope="be") 需要指定有效的 beActionType（"Hook" 或 "Other"），当前为「${String(beActionType)}」。`
    );
  }

  if (beActionType === "Hook") {
    if (!BE_HOOK_FUNCTION_SET.has(actionCode)) {
      throw new Error(
        `save_action (BE Hook) 的 actionCode「${actionCode}」不在平台 25 个合法 BE_HOOK_FUNCTION 白名单内。合法值：${BE_HOOK_FUNCTIONS.join(", ")}。`
      );
    }
    if (options.params !== undefined) {
      throw new Error(
        "save_action (BE Hook) 不支持 params 参数定义（BE Hook 通过 intFunParmBean 接收上下文），请移除 params 字段。"
      );
    }
  } else {
    if (!actionCode || !LEGACY_ACTION_CODE_REGEX.test(actionCode)) {
      throw new Error(
        `save_action (BE Other) 的 actionCode「${actionCode}」不合法：仅允许字母与数字（^[A-Za-z0-9]+$）。`
      );
    }
  }

  const codeWarnings = collectGroovyCodeWarnings(codeContent, "be", beActionType, actionCode);
  const { managedTypes, specs: desiredParams } =
    beActionType === "Other"
      ? normalizeParamSpecs(options.params)
      : { managedTypes: new Set<"input" | "output">(), specs: [] };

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
      scope: "be",
      message: session.message,
      beName,
      beActionType,
      actionCode,
      targetId: session.targetId,
      targetUrl: session.targetUrl,
    };
  }

  const { apiFetch, pageBridge, tab, pageState } = session;
  const needLogin = (): SaveActionResult => ({
    success: false,
    status: "need_login",
    scope: "be",
    message: "当前管理端会话已过期或未登录（HTTP 401），请先在调试 Chrome 中重新登录后重试。",
    beName,
    beActionType,
    actionCode,
    targetId: tab.id,
    targetUrl: pageState.url,
  });

  try {
    // 1. 通过 TZMetaBE 反查 beId
    const beRes = await resolveBeByName(apiFetch, beName);
    if (beRes.unauthorized) return needLogin();
    if (!beRes.entity) {
      throw new Error(`未找到名称为「${beName}」的业务实体（TZMetaBE），无法保存 BE 动作。`);
    }
    const beId = beRes.entity.id;

    // 2. 查询是否已有同名 BE BusAction
    const actListResp = await apiFetch(
      buildTzParamsUrl(
        `${BUS_ACTION_BASE}/searchList`,
        {
          "BusId-operator": "01",
          "BusId-value": beId,
          "BusType-operator": "01",
          "BusType-value": "BE",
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
      throw new Error(`查询 BE 动作「${beName}.${actionCode}」失败: ${err.errorMessage}`);
    }

    const existingActionRow = extractRows(actListResp.data).find(
      (r) => toStr(r.ActionCode ?? r.actionCode).trim() === actionCode
    );
    const existingAction = existingActionRow ? mapBusAction(existingActionRow) : null;

    if (
      existingAction &&
      existingAction.beActionType &&
      existingAction.beActionType !== beActionType
    ) {
      throw new Error(
        `BE 动作类型冲突：业务实体「${beName}」下动作「${actionCode}」当前 BeActionType 为「${existingAction.beActionType}」，与传入的「${beActionType}」不一致。`
      );
    }

    if (!existingAction && beActionType === "Other" && !ACTION_CODE_REGEX.test(actionCode)) {
      throw new Error(
        `save_action (BE Other) 新建动作的 actionCode「${actionCode}」不合法：仅允许字母与数字（^[A-Za-z0-9]+$）。`
      );
    }

    if (existingAction && existingAction.actionLevel.toLowerCase() !== "script") {
      if (beActionType === "Hook" || options.allowOverrideSource !== true) {
        throw new Error(
          beActionType === "Other"
            ? `拒绝覆盖：业务实体「${beName}」的动作「${actionCode}」当前 ActionLevel 为「${existingAction.actionLevel}」（source）。如确认需要用 Groovy 脚本覆盖源码实现，请显式传入 allowOverrideSource: true。`
            : `拒绝覆盖：业务实体「${beName}」的 Hook「${actionCode}」当前 ActionLevel 为「${existingAction.actionLevel}」（非 script）。`
        );
      }
    }

    let actionId = existingAction?.id || "";
    let actionCreated = false;
    let actionUpdated = false;
    let latestActionModNum: string | number | undefined = existingAction?.modificationNumber;
    let currentActionDesc = existingAction?.actionDesc ?? (options.actionDesc ?? "");
    let artifactId = existingAction?.artifactId || "";
    let artifactCode = "";
    let artifactVersion = 1;
    let artifactChanged = false;

    if (beActionType === "Hook" && !existingAction) {
      // 关键避坑（BusActionBEService#afterInsertEntity）：
      // BE Hook 新建时后端会自动创建 Code = "${beName}-${actionCode}" 的 DynamicCodeArtifact 并回写 ArtifactId。
      // 因此必须先调 BusAction/addObj，再回查自动生成的 ArtifactId 并 updateObj 写入脚本源码！
      const addActResp = await apiFetch(`${BUS_ACTION_BASE}/addObj`, "POST", {
        dataset: "",
        data: {
          "BusId-value": beId,
          "BusType-value": "BE",
          "BeActionType-value": "Hook",
          "ActionCode-value": actionCode,
          "ActionDesc-value": options.actionDesc ?? "",
          "ActionLevel-value": "script",
          "IsOpen-value": "N",
          "SupportStream-value": "N",
          "StreamTypeKey-value": "type",
        },
      });
      if (isUnauthorizedResponse(addActResp)) return needLogin();
      if (isBusinessError(addActResp)) {
        const err = extractErrorInfo(addActResp);
        throw new Error(`创建 BE Hook「${beName}.${actionCode}」失败: ${err.errorMessage}`);
      }
      actionId = extractCreatedId(addActResp.data);
      if (!actionId) {
        throw new Error(`创建 BE Hook「${beName}.${actionCode}」成功但响应未返回 Id。`);
      }
      actionCreated = true;

      // 立即回查后端自动生成的 ArtifactId 与最新 ModificationNumber
      const refreshedAct = await fetchBusActionById(apiFetch, actionId);
      if (refreshedAct.unauthorized) return needLogin();
      const autoArtifactId = refreshedAct.action?.artifactId || "";
      latestActionModNum = refreshedAct.action?.modificationNumber;

      if (autoArtifactId) {
        const artResult = await upsertArtifact(apiFetch, {
          existingArtifactId: autoArtifactId,
          baseCode: `${beName}-${actionCode}`,
          defaultDisplayName: (options.actionDesc ?? "").trim() || `${beName}-${actionCode}`,
          artifactDisplayName: options.artifactDisplayName,
          codeContent,
        });
        if (artResult.unauthorized) return needLogin();
        artifactId = artResult.artifactId;
        artifactCode = artResult.artifactCode;
        artifactVersion = artResult.artifactVersion;
        artifactChanged = artResult.artifactChanged;
      } else {
        // 兜底：若服务端未自动生成 ArtifactId，则自建并回写
        const artResult = await upsertArtifact(apiFetch, {
          existingArtifactId: "",
          baseCode: `${beName}-${actionCode}`,
          defaultDisplayName: (options.actionDesc ?? "").trim() || `${beName}-${actionCode}`,
          artifactDisplayName: options.artifactDisplayName,
          codeContent,
        });
        if (artResult.unauthorized) return needLogin();
        artifactId = artResult.artifactId;
        artifactCode = artResult.artifactCode;
        artifactVersion = artResult.artifactVersion;
        artifactChanged = artResult.artifactChanged;

        const bindPatch: Record<string, unknown> = { "ArtifactId-value": artifactId };
        if (latestActionModNum !== undefined) {
          bindPatch["ModificationNumber-value"] = latestActionModNum;
        }
        const bindResp = await apiFetch(
          `${BUS_ACTION_BASE}/updateObj/${encodeURIComponent(actionId)}`,
          "POST",
          { dataset: "", data: bindPatch }
        );
        if (isUnauthorizedResponse(bindResp)) return needLogin();
        if (isBusinessError(bindResp)) {
          const err = extractErrorInfo(bindResp);
          throw new Error(`绑定 BE Hook 工件失败: ${err.errorMessage}`);
        }
        actionUpdated = true;
      }
    } else {
      // BE Hook 更新 或 BE Other 新建/更新
      const artResult = await upsertArtifact(apiFetch, {
        existingArtifactId: existingAction?.artifactId || "",
        baseCode: `${beName}-${actionCode}`,
        defaultDisplayName: (options.actionDesc ?? "").trim() || `${beName}.${actionCode}`,
        artifactDisplayName: options.artifactDisplayName,
        codeContent,
      });
      if (artResult.unauthorized) return needLogin();
      artifactId = artResult.artifactId;
      artifactCode = artResult.artifactCode;
      artifactVersion = artResult.artifactVersion;
      artifactChanged = artResult.artifactChanged;

      if (!existingAction) {
        // BE Other 新建（固定 SupportStream='N', StreamTypeKey='type'）
        const isOpen = options.isOpen ?? "Y";
        const addActResp = await apiFetch(`${BUS_ACTION_BASE}/addObj`, "POST", {
          dataset: "",
          data: {
            "BusId-value": beId,
            "BusType-value": "BE",
            "BeActionType-value": "Other",
            "ActionCode-value": actionCode,
            "ActionDesc-value": options.actionDesc ?? "",
            "ActionLevel-value": "script",
            "ArtifactId-value": artifactId,
            "IsOpen-value": isOpen,
            "SupportStream-value": "N",
            "StreamTypeKey-value": "type",
          },
        });
        if (isUnauthorizedResponse(addActResp)) return needLogin();
        if (isBusinessError(addActResp)) {
          const err = extractErrorInfo(addActResp);
          throw new Error(`创建 BE Other 动作「${beName}.${actionCode}」失败: ${err.errorMessage}`);
        }
        actionId = extractCreatedId(addActResp.data);
        if (!actionId) {
          throw new Error(`创建 BE Other 动作「${beName}.${actionCode}」成功但响应未返回 Id。`);
        }
        actionCreated = true;
        currentActionDesc = options.actionDesc ?? "";
        const addObj = extractSingleObject(addActResp.data);
        latestActionModNum = addObj?.modificationNum ?? addObj?.ModificationNumber;
      } else {
        // 更新 BusAction（绝不传 ActionCode-value / ActionLevel-value）
        const actPatch: Record<string, unknown> = {};
        if (artifactId !== existingAction.artifactId) {
          actPatch["ArtifactId-value"] = artifactId;
        }
        if (options.actionDesc !== undefined && options.actionDesc !== existingAction.actionDesc) {
          actPatch["ActionDesc-value"] = options.actionDesc;
          currentActionDesc = options.actionDesc;
        }
        if (beActionType === "Hook") {
          if (existingAction.isOpen !== "N") {
            actPatch["IsOpen-value"] = "N";
          }
        } else if (options.isOpen !== undefined && options.isOpen !== existingAction.isOpen) {
          actPatch["IsOpen-value"] = options.isOpen;
        }
        if (existingAction.supportStream && existingAction.supportStream !== "N") {
          actPatch["SupportStream-value"] = "N";
        }
        if (existingAction.streamTypeKey && existingAction.streamTypeKey !== "type") {
          actPatch["StreamTypeKey-value"] = "type";
        }

        if (Object.keys(actPatch).length > 0) {
          if (latestActionModNum !== undefined) {
            actPatch["ModificationNumber-value"] = latestActionModNum;
          }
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
            throw new Error(`更新 BE 动作「${beName}.${actionCode}」失败: ${err.errorMessage}`);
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
    }

    // 5. BE Other 参数同步与缓存补刀
    let paramsSync: SaveActionResult["paramsSync"];
    let paramsChanged = false;
    if (beActionType === "Other" && managedTypes.size > 0) {
      const syncRes = await syncActionParams(apiFetch, actionId, managedTypes, desiredParams);
      if (syncRes.unauthorized) return needLogin();
      paramsSync = syncRes.paramsSync;
      paramsChanged = syncRes.paramsChanged;
    }

    let cacheNudged = false;
    let cacheReason = "already_invalidated_by_action_or_artifact";
    if (paramsChanged) {
      const nudgeRes = await nudgeBusActionCache(
        apiFetch,
        actionId,
        currentActionDesc,
        latestActionModNum,
        `BE(${beName})`
      );
      if (nudgeRes.unauthorized) return needLogin();
      cacheNudged = true;
      cacheReason = "nudged_after_params_change";
    } else if (!actionCreated && !actionUpdated && !artifactChanged) {
      cacheReason = "no_changes_detected";
    }

    return {
      success: true,
      status: actionCreated ? "created" : "updated",
      scope: "be",
      beName,
      beId,
      beActionType,
      actionCode,
      actionId,
      actionCreated,
      artifactId,
      artifactCode: artifactCode || undefined,
      artifactVersion,
      ...(paramsSync ? { paramsSync } : {}),
      cacheRefresh: { nudged: cacheNudged, reason: cacheReason },
      ...(codeWarnings.length > 0 ? { warnings: codeWarnings } : {}),
      message: `${actionCreated ? "已创建" : "已保存更新"} BE ${beActionType} 动作「${beName}.${actionCode}」（artifactVersion=${artifactVersion}${cacheNudged ? "，已触发 BE 缓存刷新补刀" : ""}）。`,
      targetId: tab.id,
      targetUrl: pageState.url,
    };
  } finally {
    pageBridge.connection.close();
  }
}

/**
 * 统一在线试跑 BS 动作（POST /api/com/bus/{bsName}/action-execute/{actionCode}）
 * 或 BE Other 动作（POST /api/com/be/{beName}/action-execute/{actionCode}）。
 * 若目标为 BE Hook，直接拒绝并返回标准 CRUD 触发验证指引。
 */
export async function testAction(
  options: TestActionOptions,
  deps: GroovyActionsDeps = {}
): Promise<TestActionResult> {
  const scope = options.scope;
  if (scope !== "bs" && scope !== "be") {
    throw new Error(`test_action 需要指定有效的 scope（"bs" 或 "be"），当前为「${String(scope)}」。`);
  }

  const actionCode = toStr(options.actionCode).trim();
  if (!actionCode) {
    throw new Error("test_action 需要提供非空的动作编码 actionCode。");
  }

  const bsName = scope === "bs" ? toStr(options.bsName).trim() : "";
  const beName = scope === "be" ? toStr(options.beName).trim() : "";

  if (scope === "bs" && !bsName) {
    throw new Error('test_action (scope="bs") 需要提供非空的业务服务名称 bsName。');
  }
  if (scope === "be" && !beName) {
    throw new Error('test_action (scope="be") 需要提供非空的业务实体名称 beName。');
  }

  // BE Hook 禁止直接试跑，直接拒绝并返回标准 CRUD 触发验证指引
  if (scope === "be" && (options.beActionType === "Hook" || BE_HOOK_FUNCTION_SET.has(actionCode))) {
    const hint = buildHookCrudVerificationHint(beName, actionCode);
    return {
      success: false,
      status: "error",
      scope: "be",
      beName,
      actionCode,
      errorCode: "BE_HOOK_DIRECT_EXECUTION_FORBIDDEN",
      errorMessage: hint,
      nextStepHint: hint,
      message: `拒绝直调 BE Hook「${beName}.${actionCode}」：${hint}`,
    };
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
      scope,
      message: session.message,
      ...(scope === "bs" ? { bsName } : { beName }),
      actionCode,
      targetId: session.targetId,
      targetUrl: session.targetUrl,
    };
  }

  const { apiFetch, pageBridge, tab, pageState } = session;
  const targetLabel = scope === "bs" ? `${bsName}.${actionCode}` : `${beName}.${actionCode}`;
  const execPath =
    scope === "bs"
      ? `/com/bus/${encodeURIComponent(bsName)}/action-execute/${encodeURIComponent(actionCode)}`
      : `/com/be/${encodeURIComponent(beName)}/action-execute/${encodeURIComponent(actionCode)}`;

  try {
    const resp = await apiFetch(execPath, "POST", options.params ?? {});
    if (isUnauthorizedResponse(resp)) {
      return {
        success: false,
        status: "need_login",
        scope,
        message: "当前管理端会话已过期或未登录（HTTP 401），请先在调试 Chrome 中重新登录后重试。",
        ...(scope === "bs" ? { bsName } : { beName }),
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
        scope,
        ...(scope === "bs" ? { bsName } : { beName }),
        actionCode,
        httpStatus: resp.status,
        errorCode: err.errorCode,
        errorMessage: err.errorMessage,
        rawResponse,
        message: `服务端执行「${targetLabel}」失败${err.errorCode ? ` [${err.errorCode}]` : ""}: ${err.errorMessage}`,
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
      scope,
      ...(scope === "bs" ? { bsName } : { beName }),
      actionCode,
      httpStatus: resp.status,
      result,
      rawResponse,
      message: `服务端执行「${targetLabel}」成功。`,
      targetId: tab.id,
      targetUrl: pageState.url,
    };
  } finally {
    pageBridge.connection.close();
  }
}
