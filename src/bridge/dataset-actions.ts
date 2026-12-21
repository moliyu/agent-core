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
} from "./oasis-admin-client.js";

const METADATA_BE_BASE = "/metadata/TZMetaBE/TZMetaBE";
const META_BM_BASE = "/bm/TZMetaBM/TZMetaBM";

/** V1 支持创建的安全数据集类型（规范大小写与 DATASET_TYPE 转换值一致） */
export type SupportedDatasetType =
  | "Admin"
  | "Personal"
  | "Creater"
  | "My"
  | "MyTeam"
  | "BU"
  | "SubBU"
  | "PubGroup"
  | "CustomizeSQL";

const SUPPORTED_TYPE_MAP: Record<string, SupportedDatasetType> = {
  admin: "Admin",
  personal: "Personal",
  creater: "Creater",
  my: "My",
  myteam: "MyTeam",
  bu: "BU",
  subbu: "SubBU",
  pubgroup: "PubGroup",
  customizesql: "CustomizeSQL",
};

const OWNER_FIELD_TYPES = new Set<SupportedDatasetType>([
  "Personal",
  "Creater",
  "My",
  "MyTeam",
  "BU",
  "SubBU",
  "PubGroup",
]);

const UNSUPPORTED_COMPLEX_TYPES = new Set([
  "customize",
  "authgroup",
  "territory",
  "membership",
]);

const ROLE_AUTH_REMINDER =
  "数据集已创建并尝试刷新 Dataset 与 BM 双缓存，请到角色管理勾选授权给目标角色（否则业务调用会报 USER_NOT_HAVE_DATASET）；页面绑定 GridPlus.datasets 或 tzParams.dataset 时请使用返回的 id。";

export function normalizeDatasetType(rawType: string): SupportedDatasetType {
  const trimmed = String(rawType ?? "").trim();
  if (!trimmed) {
    throw new Error(
      "数据集类型 type 不能为空。V1 支持：Admin、Personal、Creater、My、MyTeam、BU、SubBU、PubGroup、CustomizeSQL。"
    );
  }
  const key = trimmed.toLowerCase();
  const normalized = SUPPORTED_TYPE_MAP[key];
  if (normalized) return normalized;
  if (UNSUPPORTED_COMPLEX_TYPES.has(key)) {
    throw new Error(
      `数据集类型「${trimmed}」属于复杂子表/权限组/辖区/成员类型，V1 暂不支持通过 ensure_datasets 自动创建；V1 仅支持：Admin、Personal、Creater、My、MyTeam、BU、SubBU、PubGroup、CustomizeSQL。`
    );
  }
  throw new Error(
    `不支持的数据集类型「${trimmed}」。V1 支持：Admin、Personal、Creater、My、MyTeam、BU、SubBU、PubGroup、CustomizeSQL。`
  );
}

export interface DatasetInputItem {
  /** 数据集名称（TZMetaDataSet.Name，同一 BE 下按 Name 精确查重） */
  name: string;
  /** 可选：显示名称（TZMetaDataSet.DisplayName，默认回退为 name） */
  displayName?: string;
  /** 数据集类型（不区分大小写归一化为 Admin / Personal / Creater / My / MyTeam / BU / SubBU / PubGroup / CustomizeSQL） */
  type: string;
  /** 拥有人字段类可选：BE 字段名（如 "CreatedBy"、"OwnerId"），自动反查 TZ_FIELD.ID */
  ownerFieldName?: string;
  /** 拥有人字段类可选：直接传 TZ_FIELD.ID（若同时传 ownerFieldName，优先按 ownerFieldId 校验） */
  ownerFieldId?: string;
  /** CustomizeSQL 类型必填：自定义 SQL 片段（写入 TZMetaDataSet.CustomizeSQL） */
  customizeSql?: string;
  /** 可选：排序号（TZMetaDataSet.Sequence，省略时在现有最大 Sequence 基础上递增） */
  sequence?: number;
  /** 可选：是否有效（TZMetaDataSet.Active，默认 "Y"） */
  activeFlg?: "Y" | "N";
  /** 可选：备注（TZMetaDataSet.Comments） */
  comments?: string;
}

export interface EnsureDatasetsOptions {
  /** 目标业务实体名称（BE Name，如 "TZTestPersonDataset"） */
  beName: string;
  /** 可选：要幂等创建/补齐的数据集列表；省略或空数组时为只读查看模式 */
  datasets?: DatasetInputItem[];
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

export interface DatasetDetail {
  id: string;
  name: string;
  displayName: string;
  type: string;
  ownerField?: string;
  ownerFieldName?: string;
  customizeSql?: string;
  sequence?: number;
  activeFlg: string;
  modificationNumber?: number;
  comments?: string;
}

export interface EnsureDatasetItemResult {
  id: string;
  name: string;
  displayName: string;
  type: string;
  status: "created" | "existing";
  ownerField?: string;
  ownerFieldName?: string;
  sequence?: number;
  activeFlg: string;
}

export interface CacheRefreshSummary {
  datasetCacheRefreshed: boolean;
  bmNames: string[];
  bmCacheRefreshed: boolean;
}

export interface EnsureDatasetsResult {
  success: boolean;
  status: "inspected" | "ensured" | "not_found" | "need_admin_tab" | "need_login";
  message: string;
  beName: string;
  beId?: string;
  datasets?: DatasetDetail[];
  created?: EnsureDatasetItemResult[];
  existing?: EnsureDatasetItemResult[];
  cacheRefresh?: CacheRefreshSummary;
  warnings?: string[];
  nextSteps?: string[];
  targetId?: string;
  targetUrl?: string;
}

export interface DeleteDatasetsOptions {
  /** 目标业务实体名称（BE Name） */
  beName: string;
  /** 可选：按数据集名称（Name）精确匹配待删记录 */
  names?: string[];
  /** 可选：按数据集主键（Id）精确匹配待删记录 */
  ids?: string[];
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

export interface DeleteDatasetTargetSummary {
  id: string;
  name: string;
  displayName: string;
  type: string;
}

export interface DeleteDatasetsResult {
  success: boolean;
  status: "confirmation_required" | "deleted" | "not_found" | "need_admin_tab" | "need_login";
  message: string;
  beName: string;
  beId?: string;
  targets?: DeleteDatasetTargetSummary[];
  deletedCount?: number;
  cacheRefresh?: CacheRefreshSummary;
  warnings?: string[];
  targetId?: string;
  targetUrl?: string;
}

export interface DatasetActionsDeps {
  listTabs?: (port: number) => Promise<BrowserTabSummary[]>;
  openTab?: (port: number, url: string) => Promise<string | void>;
  connectTab?: (port: number, targetId: string) => Promise<PageBridge>;
}

interface MetaFieldEntry {
  id: string;
  name: string;
}

async function resolveBeId(
  apiFetch: AdminApiFetch,
  beName: string
): Promise<{ beId: string; unauthorized?: boolean }> {
  const beResp = await apiFetch(
    buildTzParamsUrl(
      `${METADATA_BE_BASE}/searchList`,
      { "Name-operator": "01", "Name-value": beName },
      "Id,Name",
      10
    ),
    "GET"
  );
  if (isUnauthorizedResponse(beResp)) {
    return { beId: "", unauthorized: true };
  }
  if (isBusinessError(beResp)) {
    throw new Error(
      `查询业务实体「${beName}」失败 (HTTP ${beResp.status}): ${JSON.stringify(beResp.data).slice(0, 300)}`
    );
  }
  const beRow = extractRows(beResp.data).find(
    (b) => String(b.Name ?? b.name ?? "").trim() === beName
  );
  return { beId: String(beRow?.Id ?? beRow?.id ?? "").trim() };
}

async function fetchBeFields(
  apiFetch: AdminApiFetch,
  beId: string,
  beName: string
): Promise<{
  byId: Map<string, MetaFieldEntry>;
  byName: Map<string, MetaFieldEntry>;
  unauthorized?: boolean;
}> {
  const fieldsResp = await apiFetch(
    buildTzParamsUrl(
      `${METADATA_BE_BASE}/${encodeURIComponent(beId)}/TZMetaField/searchList`,
      {},
      "Id,Name",
      500
    ),
    "GET"
  );
  if (isUnauthorizedResponse(fieldsResp)) {
    return { byId: new Map(), byName: new Map(), unauthorized: true };
  }
  if (isBusinessError(fieldsResp)) {
    throw new Error(
      `查询 BE「${beName}」字段元数据失败 (HTTP ${fieldsResp.status}): ${JSON.stringify(fieldsResp.data).slice(0, 300)}`
    );
  }
  const byId = new Map<string, MetaFieldEntry>();
  const byName = new Map<string, MetaFieldEntry>();
  for (const row of extractRows(fieldsResp.data)) {
    const id = String(row.Id ?? row.id ?? "").trim();
    const name = String(row.Name ?? row.name ?? "").trim();
    if (!id || !name) continue;
    const entry: MetaFieldEntry = { id, name };
    byId.set(id, entry);
    byName.set(name, entry);
  }
  return { byId, byName };
}

async function fetchBeDatasets(
  apiFetch: AdminApiFetch,
  beId: string,
  beName: string,
  fieldById: Map<string, MetaFieldEntry>
): Promise<{ datasets: DatasetDetail[]; unauthorized?: boolean }> {
  const dsResp = await apiFetch(
    buildTzParamsUrl(
      `${METADATA_BE_BASE}/${encodeURIComponent(beId)}/TZMetaDataSet/searchList`,
      {},
      "Id,Name,DisplayName,Type,OwnerField,OwnerFieldName,CustomizeSQL,Sequence,Active,ModificationNumber,Comments",
      500
    ),
    "GET"
  );
  if (isUnauthorizedResponse(dsResp)) {
    return { datasets: [], unauthorized: true };
  }
  if (isBusinessError(dsResp)) {
    throw new Error(
      `查询 BE「${beName}」数据集列表失败 (HTTP ${dsResp.status}): ${JSON.stringify(dsResp.data).slice(0, 300)}`
    );
  }

  const datasets: DatasetDetail[] = extractRows(dsResp.data)
    .map((row): DatasetDetail | null => {
      const id = String(row.Id ?? row.id ?? "").trim();
      const name = String(row.Name ?? row.name ?? "").trim();
      if (!id && !name) return null;
      const ownerField = String(row.OwnerField ?? row.ownerField ?? "").trim();
      const mappedOwnerFieldName =
        (ownerField ? fieldById.get(ownerField)?.name : undefined) ||
        String(row.OwnerFieldName ?? row.ownerFieldName ?? "").trim();
      const customizeSql = String(
        row.CustomizeSQL ?? row.CustomizeSql ?? row.customizesql ?? ""
      ).trim();
      const seqRaw = row.Sequence ?? row.sequence;
      const seqNum =
        seqRaw !== undefined && seqRaw !== null && String(seqRaw).trim() !== ""
          ? Number(seqRaw)
          : undefined;
      const modRaw = row.ModificationNumber ?? row.modificationNumber;
      const modNum =
        modRaw !== undefined && modRaw !== null && String(modRaw).trim() !== ""
          ? Number(modRaw)
          : undefined;
      const activeFlg = String(row.Active ?? row.ActiveFlg ?? row.activeFlg ?? "Y").trim() || "Y";
      const comments = String(row.Comments ?? row.comments ?? "").trim();

      return {
        id,
        name,
        displayName: String(row.DisplayName ?? row.displayName ?? name).trim() || name,
        type: String(row.Type ?? row.type ?? "").trim(),
        ...(ownerField ? { ownerField } : {}),
        ...(mappedOwnerFieldName ? { ownerFieldName: mappedOwnerFieldName } : {}),
        ...(customizeSql ? { customizeSql } : {}),
        ...(seqNum !== undefined && Number.isFinite(seqNum) ? { sequence: seqNum } : {}),
        activeFlg,
        ...(modNum !== undefined && Number.isFinite(modNum) ? { modificationNumber: modNum } : {}),
        ...(comments ? { comments } : {}),
      };
    })
    .filter((d): d is DatasetDetail => d !== null)
    .sort((a, b) => (a.sequence ?? 9999) - (b.sequence ?? 9999));

  return { datasets };
}

async function resolveAssociatedBmNames(
  apiFetch: AdminApiFetch,
  beName: string,
  warnings: string[]
): Promise<string[]> {
  const bmSet = new Set<string>();

  // 1. 优先查 TZMetaBMBEConfigPrompt（可涵盖该 BE 作为主 BE 或子 BE 挂载的全部 BM）
  const promptParams = new URLSearchParams({
    tzParams: JSON.stringify({
      sort: {},
      condition: { "BEName-operator": "01", "BEName-value": beName },
      page: 1,
      limit: 100,
      resultCount: true,
    }),
  });
  const promptResp = await apiFetch(
    `/com/TZMessageCollection/TZMessageCollection/promptSearch/TZMetaBMBEConfigPrompt?${promptParams.toString()}`,
    "GET"
  );
  if (!isUnauthorizedResponse(promptResp) && !isBusinessError(promptResp)) {
    for (const row of extractRows(promptResp.data)) {
      const rowBe = String(row.BEName ?? row.BeName ?? row.beName ?? "").trim();
      const rowBm = String(row.BMName ?? row.BmName ?? row.bmName ?? "").trim();
      if (rowBe === beName && rowBm) {
        bmSet.add(rowBm);
      }
    }
  } else {
    warnings.push(
      `通过 TZMetaBMBEConfigPrompt 反查关联 BM 失败 (HTTP ${promptResp.status})，将回退主 BE 维度查询 TZMetaBM。`
    );
  }

  // 2. 兜底查 TZMetaBM 主表（PrimaryBEName = beName）
  if (bmSet.size === 0) {
    const bmResp = await apiFetch(
      buildTzParamsUrl(
        `${META_BM_BASE}/searchList`,
        { "PrimaryBEName-operator": "01", "PrimaryBEName-value": beName },
        "Id,Name,PrimaryBEName",
        100
      ),
      "GET"
    );
    if (!isUnauthorizedResponse(bmResp) && !isBusinessError(bmResp)) {
      for (const row of extractRows(bmResp.data)) {
        const rowBe = String(row.PrimaryBEName ?? row.primaryBeName ?? "").trim();
        const rowBm = String(row.Name ?? row.name ?? "").trim();
        if (rowBe === beName && rowBm) {
          bmSet.add(rowBm);
        }
      }
    }
  }

  return Array.from(bmSet).sort();
}

async function refreshDatasetAndBmCaches(
  apiFetch: AdminApiFetch,
  beId: string,
  beName: string,
  datasetIds: string[],
  warnings: string[]
): Promise<CacheRefreshSummary> {
  const uniqueIds = Array.from(new Set(datasetIds.map((id) => id.trim()).filter(Boolean)));
  let datasetCacheRefreshed = false;

  if (uniqueIds.length > 0) {
    const dsRefreshResp: PageFetchResult = await apiFetch(
      `${METADATA_BE_BASE}/${encodeURIComponent(beId)}/TZMetaDataSet/refreshCache`,
      "POST",
      { data: uniqueIds.join(",") }
    );
    if (isUnauthorizedResponse(dsRefreshResp) || isBusinessError(dsRefreshResp)) {
      warnings.push(
        `Dataset 缓存刷新失败 (HTTP ${dsRefreshResp.status}): ${JSON.stringify(dsRefreshResp.data).slice(0, 200)}；请到管理端元数据 BE「${beName}」数据集页签手动点击「刷新缓存」。`
      );
    } else {
      datasetCacheRefreshed = true;
    }
  }

  const bmNames = await resolveAssociatedBmNames(apiFetch, beName, warnings);
  let bmCacheRefreshed = false;

  if (bmNames.length === 0) {
    warnings.push(
      `未反查到包含 BE「${beName}」的业务模块（BM），已跳过 BM 缓存刷新；若该 BE 已挂载到 BM，请到管理端业务模块页手动点击「刷新缓存」。`
    );
  } else {
    const bmParams = new URLSearchParams({
      tzParams: JSON.stringify({ data: bmNames.join(",") }),
    });
    const bmRefreshResp = await apiFetch(
      `${META_BM_BASE}/refreshCache?${bmParams.toString()}`,
      "GET"
    );
    if (isUnauthorizedResponse(bmRefreshResp) || isBusinessError(bmRefreshResp)) {
      warnings.push(
        `关联 BM（${bmNames.join(", ")}）缓存刷新失败 (HTTP ${bmRefreshResp.status}): ${JSON.stringify(bmRefreshResp.data).slice(0, 200)}；请到管理端业务模块页手动点击「刷新缓存」。`
      );
    } else {
      bmCacheRefreshed = true;
    }
  }

  return {
    datasetCacheRefreshed,
    bmNames,
    bmCacheRefreshed,
  };
}

/**
 * 查看或幂等创建/补齐业务实体（BE）下的数据集定义（TZMetaDataSet / TZ_DATASET），
 * 创建后自动尝试双刷 Dataset 与关联 BM 缓存；不触碰角色授权表（TZ_ROLE_DATASET_REL）。
 */
export async function ensureDatasets(
  options: EnsureDatasetsOptions,
  deps: DatasetActionsDeps = {}
): Promise<EnsureDatasetsResult> {
  const beName = options.beName?.trim() || "";
  const inputs = options.datasets ?? [];

  if (!beName) {
    throw new Error("ensure_datasets 需要提供业务实体名称 beName。");
  }

  // 预先做纯参数校验，避免无效入参才去连浏览器
  const normalizedInputs = inputs.map((item, idx) => {
    const name = item.name?.trim() || "";
    if (!name) {
      throw new Error(`datasets[${idx}] 缺少必填字段 name。`);
    }
    const type = normalizeDatasetType(item.type);
    const displayName = item.displayName?.trim() || name;
    const ownerFieldName = item.ownerFieldName?.trim() || "";
    const ownerFieldId = item.ownerFieldId?.trim() || "";
    const customizeSql = item.customizeSql?.trim() || "";
    const activeFlg: "Y" | "N" =
      item.activeFlg && item.activeFlg.toUpperCase() === "N" ? "N" : "Y";
    const comments = item.comments?.trim() || "";

    if (OWNER_FIELD_TYPES.has(type) && !ownerFieldName && !ownerFieldId) {
      throw new Error(
        `数据集「${name}」类型为 ${type}，必须提供 ownerFieldName（如 "CreatedBy"）或 ownerFieldId（TZ_FIELD.ID）。`
      );
    }
    if (type === "CustomizeSQL" && !customizeSql) {
      throw new Error(`数据集「${name}」类型为 CustomizeSQL，必须提供非空的 customizeSql。`);
    }
    return {
      name,
      displayName,
      type,
      ownerFieldName,
      ownerFieldId,
      customizeSql,
      sequence: item.sequence,
      activeFlg,
      comments,
    };
  });

  const conn = await connectAdminApiSession(
    {
      ...options,
      needAdminTabMessage:
        "调试 Chrome 中尚未打开已登录的 IDE、管理端或业务应用标签页。请先打开并登录 Oasis IDE（或管理端），完成后再操作数据集。",
      needLoginMessage: "当前标签页处于登录页，请先完成登录再操作数据集。",
    },
    deps
  );
  if (!conn.ok) {
    return {
      success: false,
      status: conn.status,
      beName,
      ...(conn.targetId ? { targetId: conn.targetId } : {}),
      ...(conn.targetUrl ? { targetUrl: conn.targetUrl } : {}),
      message: conn.message,
    };
  }

  const { pageBridge, tab, pageState, apiFetch } = conn;
  try {
    const beResolved = await resolveBeId(apiFetch, beName);
    if (beResolved.unauthorized) {
      return {
        success: false,
        status: "need_login",
        beName,
        targetId: tab.id,
        targetUrl: pageState.url,
        message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再操作数据集。",
      };
    }
    const beId = beResolved.beId;
    if (!beId) {
      return {
        success: false,
        status: "not_found",
        beName,
        targetId: tab.id,
        targetUrl: pageState.url,
        message: `未在元数据中找到业务实体 BE「${beName}」，请先通过 inspect_be 确认准确名称。`,
      };
    }

    const fieldsRes = await fetchBeFields(apiFetch, beId, beName);
    if (fieldsRes.unauthorized) {
      return {
        success: false,
        status: "need_login",
        beName,
        beId,
        targetId: tab.id,
        targetUrl: pageState.url,
        message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再操作数据集。",
      };
    }

    const dsRes = await fetchBeDatasets(apiFetch, beId, beName, fieldsRes.byId);
    if (dsRes.unauthorized) {
      return {
        success: false,
        status: "need_login",
        beName,
        beId,
        targetId: tab.id,
        targetUrl: pageState.url,
        message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再操作数据集。",
      };
    }

    // 查看模式（未传 datasets 或空数组）
    if (normalizedInputs.length === 0) {
      return {
        success: true,
        status: "inspected",
        beName,
        beId,
        datasets: dsRes.datasets,
        targetId: tab.id,
        targetUrl: pageState.url,
        message:
          dsRes.datasets.length > 0
            ? `已查询 BE「${beName}」下 ${dsRes.datasets.length} 个数据集定义。`
            : `BE「${beName}」当前暂无数据集定义，可传入 datasets 数组快速创建。`,
      };
    }

    // 幂等创建/补齐模式
    const existingByName = new Map<string, DatasetDetail>();
    let maxSequence = 0;
    for (const ds of dsRes.datasets) {
      existingByName.set(ds.name, ds);
      if (typeof ds.sequence === "number" && ds.sequence > maxSequence) {
        maxSequence = ds.sequence;
      }
    }

    // 创建前先校验所有待新建项的 ownerField 均能在 TZMetaField 中解析
    const sampleFieldNames = Array.from(fieldsRes.byName.keys()).slice(0, 12).join(", ");
    const resolvedOwnerByIndex = new Map<number, MetaFieldEntry>();
    for (let i = 0; i < normalizedInputs.length; i++) {
      const item = normalizedInputs[i];
      if (existingByName.has(item.name)) continue;
      if (!OWNER_FIELD_TYPES.has(item.type)) continue;

      let matchedField: MetaFieldEntry | undefined;
      if (item.ownerFieldId) {
        matchedField = fieldsRes.byId.get(item.ownerFieldId);
        if (!matchedField) {
          throw new Error(
            `数据集「${item.name}」指定的 ownerFieldId「${item.ownerFieldId}」在 BE「${beName}」中不存在（可用字段示例: ${sampleFieldNames}）。`
          );
        }
      } else if (item.ownerFieldName) {
        matchedField = fieldsRes.byName.get(item.ownerFieldName);
        if (!matchedField) {
          throw new Error(
            `数据集「${item.name}」指定的 ownerFieldName「${item.ownerFieldName}」在 BE「${beName}」中不存在（可用字段示例: ${sampleFieldNames}）。`
          );
        }
      }
      if (matchedField) {
        resolvedOwnerByIndex.set(i, matchedField);
      }
    }

    const created: EnsureDatasetItemResult[] = [];
    const existing: EnsureDatasetItemResult[] = [];
    const createdIds: string[] = [];

    for (let i = 0; i < normalizedInputs.length; i++) {
      const item = normalizedInputs[i];
      const existed = existingByName.get(item.name);
      if (existed) {
        existing.push({
          id: existed.id,
          name: existed.name,
          displayName: existed.displayName,
          type: existed.type,
          status: "existing",
          ...(existed.ownerField ? { ownerField: existed.ownerField } : {}),
          ...(existed.ownerFieldName ? { ownerFieldName: existed.ownerFieldName } : {}),
          ...(existed.sequence !== undefined ? { sequence: existed.sequence } : {}),
          activeFlg: existed.activeFlg,
        });
        continue;
      }

      const seq =
        item.sequence !== undefined && Number.isFinite(item.sequence)
          ? Math.floor(item.sequence)
          : ++maxSequence;
      if (seq > maxSequence) maxSequence = seq;

      const ownerEntry = resolvedOwnerByIndex.get(i);
      const dataPayload: Record<string, string | number> = {
        "BeId-value": beId,
        "BeName-value": beName,
        "Name-value": item.name,
        "DisplayName-value": item.displayName,
        "Type-value": item.type,
        "Sequence-value": seq,
        "Active-value": item.activeFlg,
      };
      if (ownerEntry) {
        dataPayload["OwnerField-value"] = ownerEntry.id;
      }
      if (item.type === "CustomizeSQL") {
        dataPayload["CustomizeSQL-value"] = item.customizeSql;
      }
      if (item.comments) {
        dataPayload["Comments-value"] = item.comments;
      }

      const addResp = await apiFetch(
        `${METADATA_BE_BASE}/${encodeURIComponent(beId)}/TZMetaDataSet/addObj`,
        "POST",
        { dataset: "", data: dataPayload }
      );
      if (isUnauthorizedResponse(addResp)) {
        return {
          success: false,
          status: "need_login",
          beName,
          beId,
          created,
          existing,
          targetId: tab.id,
          targetUrl: pageState.url,
          message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再继续创建数据集。",
        };
      }
      if (isBusinessError(addResp)) {
        throw new Error(
          `创建数据集「${item.name}」失败 (HTTP ${addResp.status}): ${JSON.stringify(addResp.data).slice(0, 300)}`
        );
      }

      let newId = extractCreatedId(addResp.data);
      if (!newId) {
        const retryResp = await fetchBeDatasets(apiFetch, beId, beName, fieldsRes.byId);
        const found = retryResp.datasets.find((d) => d.name === item.name);
        newId = found?.id || "";
      }
      if (!newId) {
        throw new Error(`数据集「${item.name}」已提交创建，但未能取回新建记录的 Id。`);
      }

      createdIds.push(newId);
      const createdItem: EnsureDatasetItemResult = {
        id: newId,
        name: item.name,
        displayName: item.displayName,
        type: item.type,
        status: "created",
        ...(ownerEntry ? { ownerField: ownerEntry.id, ownerFieldName: ownerEntry.name } : {}),
        sequence: seq,
        activeFlg: item.activeFlg,
      };
      created.push(createdItem);
      existingByName.set(item.name, {
        id: newId,
        name: item.name,
        displayName: item.displayName,
        type: item.type,
        ...(ownerEntry ? { ownerField: ownerEntry.id, ownerFieldName: ownerEntry.name } : {}),
        ...(item.type === "CustomizeSQL" ? { customizeSql: item.customizeSql } : {}),
        sequence: seq,
        activeFlg: item.activeFlg,
      });
    }

    const warnings: string[] = [];
    let cacheRefresh: CacheRefreshSummary | undefined;
    if (createdIds.length > 0) {
      cacheRefresh = await refreshDatasetAndBmCaches(
        apiFetch,
        beId,
        beName,
        createdIds,
        warnings
      );
    }

    const nextSteps: string[] = [];
    if (created.length > 0) {
      nextSteps.push(ROLE_AUTH_REMINDER);
    }

    const message =
      created.length > 0
        ? `已为 BE「${beName}」新建 ${created.length} 个数据集、复用已存在 ${existing.length} 个。${ROLE_AUTH_REMINDER}`
        : `BE「${beName}」的目标数据集已全部存在（共 ${existing.length} 个），未重复创建。`;

    return {
      success: true,
      status: "ensured",
      beName,
      beId,
      created,
      existing,
      ...(cacheRefresh ? { cacheRefresh } : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
      ...(nextSteps.length > 0 ? { nextSteps } : {}),
      targetId: tab.id,
      targetUrl: pageState.url,
      message,
    };
  } finally {
    pageBridge.connection.close();
  }
}

/**
 * 删除业务实体（BE）下指定的数据集定义（TZMetaDataSet / TZ_DATASET），含二次确认门禁；
 * 真实删除后自动尝试双刷 Dataset 与关联 BM 缓存。
 */
export async function deleteDatasets(
  options: DeleteDatasetsOptions,
  deps: DatasetActionsDeps = {}
): Promise<DeleteDatasetsResult> {
  const beName = options.beName?.trim() || "";
  const names = Array.from(
    new Set((options.names ?? []).map((n) => n.trim()).filter(Boolean))
  );
  const ids = Array.from(
    new Set((options.ids ?? []).map((id) => id.trim()).filter(Boolean))
  );
  const confirm = options.confirm === true;

  if (!beName) {
    throw new Error("delete_datasets 需要提供业务实体名称 beName。");
  }
  if (names.length === 0 && ids.length === 0) {
    throw new Error("delete_datasets 需要指定至少一个待删除的 names 或 ids。");
  }

  const conn = await connectAdminApiSession(
    {
      ...options,
      needAdminTabMessage:
        "调试 Chrome 中尚未打开已登录的 IDE、管理端或业务应用标签页。请先打开并登录 Oasis IDE（或管理端），完成后再操作数据集。",
      needLoginMessage: "当前标签页处于登录页，请先完成登录再操作数据集。",
    },
    deps
  );
  if (!conn.ok) {
    return {
      success: false,
      status: conn.status,
      beName,
      ...(conn.targetId ? { targetId: conn.targetId } : {}),
      ...(conn.targetUrl ? { targetUrl: conn.targetUrl } : {}),
      message: conn.message,
    };
  }

  const { pageBridge, tab, pageState, apiFetch } = conn;
  try {
    const beResolved = await resolveBeId(apiFetch, beName);
    if (beResolved.unauthorized) {
      return {
        success: false,
        status: "need_login",
        beName,
        targetId: tab.id,
        targetUrl: pageState.url,
        message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再删除数据集。",
      };
    }
    const beId = beResolved.beId;
    if (!beId) {
      return {
        success: false,
        status: "not_found",
        beName,
        targetId: tab.id,
        targetUrl: pageState.url,
        message: `未在元数据中找到业务实体 BE「${beName}」。`,
      };
    }

    const dsRes = await fetchBeDatasets(apiFetch, beId, beName, new Map());
    if (dsRes.unauthorized) {
      return {
        success: false,
        status: "need_login",
        beName,
        beId,
        targetId: tab.id,
        targetUrl: pageState.url,
        message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再删除数据集。",
      };
    }

    const nameSet = new Set(names);
    const idSet = new Set(ids);
    const targets: DeleteDatasetTargetSummary[] = dsRes.datasets
      .filter((ds) => nameSet.has(ds.name) || idSet.has(ds.id))
      .map((ds) => ({
        id: ds.id,
        name: ds.name,
        displayName: ds.displayName,
        type: ds.type,
      }));

    if (targets.length === 0) {
      return {
        success: false,
        status: "not_found",
        beName,
        beId,
        targets: [],
        targetId: tab.id,
        targetUrl: pageState.url,
        message: `在 BE「${beName}」下未匹配到指定的数据集（names: ${names.join(", ") || "-"}，ids: ${ids.join(", ") || "-"}）。`,
      };
    }

    if (!confirm) {
      const previewList = targets
        .slice(0, 10)
        .map((t) => `${t.name}（id=${t.id}, type=${t.type}）`)
        .join("、");
      const moreSuffix = targets.length > 10 ? ` 等共 ${targets.length} 项` : "";
      return {
        success: false,
        status: "confirmation_required",
        beName,
        beId,
        targets,
        targetId: tab.id,
        targetUrl: pageState.url,
        message: `⚠️ 删除数据集操作不可逆。即将从 BE「${beName}」删除 ${targets.length} 个数据集（${previewList}${moreSuffix}）。请先向用户展示上述待删清单并取得明确确认后，再携带 confirm: true 重新调用 delete_datasets。`,
      };
    }

    const deletedIds: string[] = [];
    for (const target of targets) {
      const delResp = await apiFetch(
        `${METADATA_BE_BASE}/${encodeURIComponent(beId)}/TZMetaDataSet/deleteObj/${encodeURIComponent(target.id)}`,
        "POST",
        {}
      );
      if (isUnauthorizedResponse(delResp)) {
        return {
          success: false,
          status: "need_login",
          beName,
          beId,
          targets,
          deletedCount: deletedIds.length,
          targetId: tab.id,
          targetUrl: pageState.url,
          message: "当前会话登录态已过期（HTTP 401），删除已中断，请重新登录后重试。",
        };
      }
      if (isBusinessError(delResp)) {
        throw new Error(
          `删除数据集「${target.name}」(id=${target.id}) 失败 (HTTP ${delResp.status}): ${JSON.stringify(delResp.data).slice(0, 300)}`
        );
      }
      deletedIds.push(target.id);
    }

    const warnings: string[] = [];
    const cacheRefresh = await refreshDatasetAndBmCaches(
      apiFetch,
      beId,
      beName,
      deletedIds,
      warnings
    );

    return {
      success: true,
      status: "deleted",
      beName,
      beId,
      targets,
      deletedCount: deletedIds.length,
      cacheRefresh,
      ...(warnings.length > 0 ? { warnings } : {}),
      targetId: tab.id,
      targetUrl: pageState.url,
      message: `已从 BE「${beName}」删除 ${deletedIds.length} 个数据集，并尝试刷新 Dataset 与关联 BM 缓存。`,
    };
  } finally {
    pageBridge.connection.close();
  }
}
