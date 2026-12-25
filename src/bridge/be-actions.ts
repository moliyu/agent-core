import { PageBridge } from "./page-bridge.js";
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

const METADATA_BE_BASE = "/metadata/TZMetaBE/TZMetaBE";
const METADATA_JOIN_BASE = "/metadata/TZMetaBE/TZMetaJoin";

const BE_FIELDS =
  "Id,Name,Class,Table,DataSource,SearchSpecification,ExternalDataSourceFlg,Active,Comments,ModificationNumber";
const FIELD_FIELDS =
  "Id,ParentId,Name,FieldType,Column,Join,Type,TextLength,Precision,Scale,Required,Active,ForceActive,CalculatedValue,ControlType,TransformCode,PTBEName,Comments,Postdefault,DateFormat,Auditable,ModificationNumber";
const JOIN_FIELDS =
  "Id,ParentId,Name,Table,OuterJoinFlag,JoinType,VerticalColName,IntermediateTable,CountPrunableFlg,JoinSequence,Active,Comments,ModificationNumber";
const JOIN_SPEC_FIELDS =
  "Id,ParentId,Name,SourceField,DestinationColumn,SpecType,Active,Comments,ModificationNumber";
const JOIN_CNSTR_FIELDS =
  "Id,ParentId,Name,DestinationColumn,Value,Active,Comments,ModificationNumber";

export interface BeJoinSpecInput {
  /** JoinSpec 名称（通常与所属 Join 名一致） */
  name: string;
  /** 本 BE 源字段名（如 "CreatedBy"） */
  sourceField: string;
  /** 目标表列名（如 "ID"） */
  destinationColumn: string;
  specType?: string;
  activeFlg?: "Y" | "N";
  comments?: string;
}

export interface BeJoinConstraintInput {
  /** JoinConstraint 名称 */
  name: string;
  /** 目标表列名 */
  destinationColumn: string;
  /** 固定约束值 */
  value: string;
  activeFlg?: "Y" | "N";
  comments?: string;
}

export interface BeJoinInput {
  /** Join 名称（同一 BE 下按 Name 唯一） */
  name: string;
  /** 目标关联物理表名（新建时必填） */
  table?: string;
  outerJoinFlag?: "Y" | "N";
  joinType?: string;
  verticalColName?: string;
  intermediateTable?: string;
  countPrunableFlg?: "Y" | "N";
  joinSequence?: number;
  activeFlg?: "Y" | "N";
  comments?: string;
  specs?: BeJoinSpecInput[];
  constraints?: BeJoinConstraintInput[];
}

export interface BeFieldInput {
  /** 字段名（同一 BE 下按 Name 唯一） */
  name: string;
  /** 字段类型（默认：有 join 时为 SReference，否则为 Standard） */
  fieldType?: string;
  /** 物理列名 */
  column?: string;
  /** 关联 Join 名称 */
  join?: string;
  /** 数据类型（如 Varchar / Number / DateTime / Date） */
  type?: string;
  textLength?: number;
  precision?: number;
  scale?: number;
  required?: "Y" | "N";
  activeFlg?: "Y" | "N";
  forceActive?: "Y" | "N";
  calculatedValue?: string;
  controlType?: string;
  transformCode?: string;
  ptBeName?: string;
  comments?: string;
  postdefault?: string;
  dateFormat?: string;
  auditable?: "Y" | "N";
}

export interface EnsureBeOptions {
  /** 目标业务实体名（TZMetaBE.Name） */
  beName: string;
  /** 主物理表名（新建 BE 时必填；更新或只改子项时可选） */
  tableName?: string;
  /** 实体实现类（新建默认 "TZBEEntityBase"） */
  className?: string;
  /** 数据源名（如 "main"） */
  dataSource?: string;
  /** 默认搜索条件 */
  searchSpecification?: string;
  /** 是否外部实体（新建默认 "N"，设为 "Y" 会关闭默认租户/系统审计列） */
  externalDataSourceFlg?: "Y" | "N";
  /** 是否启用（新建默认 "Y"） */
  activeFlg?: "Y" | "N";
  /** 备注 */
  comments?: string;
  /** 是否调用 generatedSysFields 幂等补齐系统字段与 ByName/ByLastUpdName Join，默认 false */
  generateSysFields?: boolean;
  /** 是否调用 getTableColumns + generatorFields 从物理表反向拉取缺失字段，默认 false */
  syncColumnsFromTable?: boolean;
  /** syncColumnsFromTable=true 时可选：仅同步指定物理列名（大小写不敏感） */
  includeColumns?: string[];
  /** syncColumnsFromTable=true 时可选：排除指定物理列名（大小写不敏感） */
  excludeColumns?: string[];
  /** 声明式幂等管理 Join（含 specs / constraints）；会先于 fields 执行 */
  joins?: BeJoinInput[];
  /** 声明式幂等管理 Field */
  fields?: BeFieldInput[];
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

export interface EnsureBeChangeItem {
  kind: "be" | "join" | "join_spec" | "join_constraint" | "field" | "sys_fields" | "table_columns";
  name: string;
  id?: string;
  changedFields?: string[];
}

export interface EnsureBeResult {
  success: boolean;
  status: "ensured" | "need_admin_tab" | "need_login";
  message: string;
  beName: string;
  beId?: string;
  created: EnsureBeChangeItem[];
  updated: EnsureBeChangeItem[];
  skipped: EnsureBeChangeItem[];
  generatedColumns?: string[];
  cacheRefreshed: {
    fields: boolean;
    fieldCount: number;
    be: boolean;
  };
  warnings?: string[];
  targetId?: string;
  targetUrl?: string;
}

export interface BeActionsDeps {
  listTabs?: (port: number) => Promise<BrowserTabSummary[]>;
  openTab?: (port: number, url: string) => Promise<string | void>;
  connectTab?: (port: number, targetId: string) => Promise<PageBridge>;
}

function normStr(val: unknown): string {
  return val === undefined || val === null ? "" : String(val).trim();
}

function computeDiffPayload(
  existing: Record<string, any>,
  desired: Record<string, string | number | undefined>
): { data: Record<string, string | number>; changedFields: string[] } {
  const data: Record<string, string | number> = {};
  const changedFields: string[] = [];

  for (const [fieldKey, nextVal] of Object.entries(desired)) {
    if (nextVal === undefined) continue;
    const prevVal = existing[fieldKey];
    if (normStr(prevVal) !== normStr(nextVal)) {
      data[`${fieldKey}-value`] = nextVal;
      changedFields.push(fieldKey);
    }
  }

  return { data, changedFields };
}

function toAddPayload(desired: Record<string, string | number | undefined>): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(desired)) {
    if (v !== undefined) out[`${k}-value`] = v;
  }
  return out;
}

function toPascalFieldName(colName: string): string {
  return colName
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1).toLowerCase())
    .join("");
}

function assertAuthorized(resp: { status: number; data: unknown }): void {
  if (isUnauthorizedResponse(resp as any)) {
    throw new Error("UNAUTHORIZED");
  }
}

function assertOk(resp: { ok: boolean; status: number; data: unknown }, actionLabel: string): void {
  assertAuthorized(resp);
  if (isBusinessError(resp as any)) {
    throw new Error(
      `${actionLabel}失败 (HTTP ${resp.status}): ${JSON.stringify(resp.data).slice(0, 300)}`
    );
  }
}

function extractTableColumnsList(payload: unknown): Array<Record<string, any>> {
  const resolved = unwrapJsonPayload(payload);
  if (Array.isArray(resolved)) return resolved.filter((i) => i && typeof i === "object");
  if (!resolved || typeof resolved !== "object") return [];
  const obj = resolved as Record<string, any>;
  if (Array.isArray(obj.data)) {
    return obj.data.filter((i: unknown) => i && typeof i === "object");
  }
  if (obj.data && typeof obj.data === "object") {
    return extractTableColumnsList(obj.data);
  }
  return [];
}

async function fetchBeByName(
  apiFetch: AdminApiFetch,
  beName: string
): Promise<Record<string, any> | undefined> {
  const resp = await apiFetch(
    buildTzParamsUrl(
      `${METADATA_BE_BASE}/searchList`,
      { "Name-operator": "01", "Name-value": beName },
      BE_FIELDS,
      10
    ),
    "GET"
  );
  assertOk(resp, `查询业务实体「${beName}」`);
  return extractRows(resp.data).find((row) => normStr(row.Name ?? row.name) === beName);
}

async function fetchBeFields(
  apiFetch: AdminApiFetch,
  beId: string,
  beName: string
): Promise<Array<Record<string, any>>> {
  const resp = await apiFetch(
    buildTzParamsUrl(
      `${METADATA_BE_BASE}/${encodeURIComponent(beId)}/TZMetaField/searchList`,
      {},
      FIELD_FIELDS,
      500
    ),
    "GET"
  );
  assertOk(resp, `查询 BE「${beName}」字段列表`);
  return extractRows(resp.data);
}

async function fetchBeJoins(
  apiFetch: AdminApiFetch,
  beId: string,
  beName: string
): Promise<Array<Record<string, any>>> {
  const resp = await apiFetch(
    buildTzParamsUrl(
      `${METADATA_BE_BASE}/${encodeURIComponent(beId)}/TZMetaJoin/searchList`,
      {},
      JOIN_FIELDS,
      500
    ),
    "GET"
  );
  assertOk(resp, `查询 BE「${beName}」Join 列表`);
  return extractRows(resp.data);
}

async function fetchJoinSpecs(
  apiFetch: AdminApiFetch,
  joinId: string,
  joinName: string
): Promise<Array<Record<string, any>>> {
  const resp = await apiFetch(
    buildTzParamsUrl(
      `${METADATA_JOIN_BASE}/${encodeURIComponent(joinId)}/TZMetaJoinSpec/searchList`,
      {},
      JOIN_SPEC_FIELDS,
      200
    ),
    "GET"
  );
  assertOk(resp, `查询 Join「${joinName}」JoinSpec 列表`);
  return extractRows(resp.data);
}

async function fetchJoinConstraints(
  apiFetch: AdminApiFetch,
  joinId: string,
  joinName: string
): Promise<Array<Record<string, any>>> {
  const resp = await apiFetch(
    buildTzParamsUrl(
      `${METADATA_JOIN_BASE}/${encodeURIComponent(joinId)}/TZMetaJoinCnstr/searchList`,
      {},
      JOIN_CNSTR_FIELDS,
      200
    ),
    "GET"
  );
  assertOk(resp, `查询 Join「${joinName}」JoinCnstr 列表`);
  return extractRows(resp.data);
}

/**
 * 声明式幂等管理 Oasis BE、Field、Join（含 JoinSpec / JoinCnstr）。
 * 支持可选调用 generatedSysFields 与 getTableColumns/generatorFields，
 * 变更完成后强制刷新字段与 BE 缓存（BE 刷新会在后端级联刷新 UserProperty/Field/Action/关联 BM）。
 */
export async function ensureBe(
  options: EnsureBeOptions,
  deps: BeActionsDeps = {}
): Promise<EnsureBeResult> {
  const beName = options.beName?.trim() || "";
  if (!beName) {
    throw new Error("ensure_be 需要提供业务实体名称 beName。");
  }

  const joins = options.joins ?? [];
  const fields = options.fields ?? [];

  for (let i = 0; i < joins.length; i++) {
    if (!joins[i]?.name?.trim()) {
      throw new Error(`joins[${i}] 缺少必填字段 name。`);
    }
    for (let j = 0; j < (joins[i].specs ?? []).length; j++) {
      const s = joins[i].specs![j];
      if (!s?.name?.trim() || !s?.sourceField?.trim() || !s?.destinationColumn?.trim()) {
        throw new Error(
          `joins[${i}].specs[${j}] 缺少必填字段 name / sourceField / destinationColumn。`
        );
      }
    }
    for (let j = 0; j < (joins[i].constraints ?? []).length; j++) {
      const c = joins[i].constraints![j];
      if (!c?.name?.trim() || !c?.destinationColumn?.trim() || c.value === undefined) {
        throw new Error(
          `joins[${i}].constraints[${j}] 缺少必填字段 name / destinationColumn / value。`
        );
      }
    }
  }
  for (let i = 0; i < fields.length; i++) {
    if (!fields[i]?.name?.trim()) {
      throw new Error(`fields[${i}] 缺少必填字段 name。`);
    }
  }

  const conn = await connectAdminApiSession(
    {
      ...options,
      needAdminTabMessage:
        "调试 Chrome 中尚未打开已登录的 IDE、管理端或业务应用标签页。请先打开并登录 Oasis IDE（或管理端），完成后再操作 BE 元数据。",
      needLoginMessage: "当前标签页处于登录页，请先完成登录再操作 BE 元数据。",
    },
    deps
  );
  if (!conn.ok) {
    return {
      success: false,
      status: conn.status,
      beName,
      created: [],
      updated: [],
      skipped: [],
      cacheRefreshed: { fields: false, fieldCount: 0, be: false },
      ...(conn.targetId ? { targetId: conn.targetId } : {}),
      ...(conn.targetUrl ? { targetUrl: conn.targetUrl } : {}),
      message: conn.message,
    };
  }

  const { pageBridge, tab, pageState, apiFetch } = conn;
  const created: EnsureBeChangeItem[] = [];
  const updated: EnsureBeChangeItem[] = [];
  const skipped: EnsureBeChangeItem[] = [];
  const warnings: string[] = [];
  const touchedFieldIds = new Set<string>();
  const generatedColumns: string[] = [];

  try {
    // 1. Ensure TZMetaBE
    const existingBe = await fetchBeByName(apiFetch, beName);
    let beId = normStr(existingBe?.Id ?? existingBe?.id);
    let effectiveTableName = options.tableName?.trim() || normStr(existingBe?.Table);
    let effectiveDataSource = options.dataSource?.trim() || normStr(existingBe?.DataSource) || "main";

    if (!existingBe) {
      if (!effectiveTableName) {
        throw new Error(`BE「${beName}」尚不存在，新建时必须提供 tableName（物理表名）。`);
      }
      const addBePayload = toAddPayload({
        Name: beName,
        Class: options.className?.trim() || "TZBEEntityBase",
        Table: effectiveTableName,
        DataSource: options.dataSource?.trim() || undefined,
        SearchSpecification: options.searchSpecification?.trim() || undefined,
        ExternalDataSourceFlg: options.externalDataSourceFlg ?? "N",
        Active: options.activeFlg ?? "Y",
        Comments: options.comments !== undefined ? options.comments.trim() : undefined,
        LockFlg: "Y",
      });
      const addBeResp = await apiFetch(`${METADATA_BE_BASE}/addObj`, "POST", {
        dataset: "",
        data: addBePayload,
      });
      assertOk(addBeResp, `创建 BE「${beName}」`);
      beId = extractCreatedId(addBeResp.data);
      if (!beId) {
        const refetched = await fetchBeByName(apiFetch, beName);
        beId = normStr(refetched?.Id ?? refetched?.id);
      }
      if (!beId) {
        throw new Error(`BE「${beName}」已提交创建，但未能取回新建记录的 Id。`);
      }
      created.push({ kind: "be", name: beName, id: beId });
    } else {
      const beDesired: Record<string, string | number | undefined> = {
        Class: options.className?.trim() || undefined,
        Table: options.tableName?.trim() || undefined,
        DataSource: options.dataSource?.trim() || undefined,
        SearchSpecification:
          options.searchSpecification !== undefined ? options.searchSpecification.trim() : undefined,
        ExternalDataSourceFlg: options.externalDataSourceFlg,
        Active: options.activeFlg,
        Comments: options.comments !== undefined ? options.comments.trim() : undefined,
      };
      const diff = computeDiffPayload(existingBe, beDesired);
      if (diff.changedFields.length > 0) {
        const updData: Record<string, string | number> = {
          "Id-value": beId,
          ...diff.data,
        };
        if (existingBe.ModificationNumber !== undefined && existingBe.ModificationNumber !== null) {
          updData["ModificationNumber-value"] = existingBe.ModificationNumber;
        }
        const updResp = await apiFetch(
          `${METADATA_BE_BASE}/updateObj/${encodeURIComponent(beId)}`,
          "POST",
          { dataset: "", data: updData }
        );
        assertOk(updResp, `更新 BE「${beName}」`);
        updated.push({ kind: "be", name: beName, id: beId, changedFields: diff.changedFields });
      } else {
        skipped.push({ kind: "be", name: beName, id: beId });
      }
    }

    // 2. 可选：从物理表反拉列生成缺失字段
    if (options.syncColumnsFromTable) {
      if (!effectiveTableName) {
        throw new Error(`syncColumnsFromTable=true 但 BE「${beName}」未指定 tableName。`);
      }
      const existingFieldsBefore = await fetchBeFields(apiFetch, beId, beName);
      const existingFieldNames = new Set(existingFieldsBefore.map((f) => normStr(f.Name)));

      const colParams = new URLSearchParams({
        tzParams: JSON.stringify({
          tableName: effectiveTableName,
          dataSource: effectiveDataSource,
        }),
      });
      const colResp = await apiFetch(
        `${METADATA_BE_BASE}/${encodeURIComponent(beId)}/TZMetaField/getTableColumns?${colParams.toString()}`,
        "GET"
      );
      assertOk(colResp, `读取物理表「${effectiveTableName}」列信息`);
      const tableCols = extractTableColumnsList(colResp.data);

      const includeSet = options.includeColumns?.length
        ? new Set(options.includeColumns.map((c) => c.trim().toUpperCase()).filter(Boolean))
        : null;
      const excludeSet = options.excludeColumns?.length
        ? new Set(options.excludeColumns.map((c) => c.trim().toUpperCase()).filter(Boolean))
        : null;

      const tabFields = tableCols
        .map((col) => {
          const colName = normStr(col.colName);
          if (!colName) return null;
          const upper = colName.toUpperCase();
          if (includeSet && !includeSet.has(upper)) return null;
          if (excludeSet && excludeSet.has(upper)) return null;
          const fieldName = normStr(col.fieldName) || toPascalFieldName(colName);
          if (existingFieldNames.has(fieldName)) return null;
          return {
            ...col,
            colName,
            fieldName,
            fieldType: normStr(col.fieldType) || "Varchar",
            // oasis-web (Field.vue / Join.vue) 与后端 FieldBEService.generatedSysFields 统一默认 "string"，
            // 且后端 generatorFields 强制校验 ControlType 非空（HTTP 500 code: 1038）。
            controlType: normStr(col.controlType) || "string",
          };
        })
        .filter((item): item is NonNullable<typeof item> => item !== null);

      if (tabFields.length > 0) {
        const genResp = await apiFetch(
          `${METADATA_BE_BASE}/${encodeURIComponent(beId)}/TZMetaField/generatorFields`,
          "POST",
          {
            sysFields: false,
            tabFields: JSON.stringify(tabFields),
          }
        );
        assertOk(genResp, `从物理表「${effectiveTableName}」批量生成字段`);
        for (const f of tabFields) {
          generatedColumns.push(f.colName);
          created.push({ kind: "table_columns", name: f.fieldName });
        }
      } else {
        skipped.push({ kind: "table_columns", name: effectiveTableName });
      }
    }

    // 3. 可选：幂等生成系统字段及 ByName / ByLastUpdName Join
    if (options.generateSysFields) {
      const fieldsBeforeSys = await fetchBeFields(apiFetch, beId, beName);
      const beforeSysNames = new Set(fieldsBeforeSys.map((f) => normStr(f.Name)));
      const sysResp = await apiFetch(`${METADATA_BE_BASE}/generatedSysFields`, "POST", {
        data: beId,
      });
      assertOk(sysResp, `为 BE「${beName}」生成系统字段`);
      const fieldsAfterSys = await fetchBeFields(apiFetch, beId, beName);
      const hasNewSysFields = fieldsAfterSys.some((f) => {
        const name = normStr(f.Name);
        return Boolean(name) && !beforeSysNames.has(name);
      });
      if (hasNewSysFields) {
        created.push({ kind: "sys_fields", name: beName, id: beId });
      } else {
        skipped.push({ kind: "sys_fields", name: beName, id: beId });
      }
    }

    // 4. 声明式幂等管理 Join（必须先于 Field 执行，避免 SReference/MREFERENCE 报 JOIN_NOT_EXISTENT）
    if (joins.length > 0) {
      const existingJoins = await fetchBeJoins(apiFetch, beId, beName);
      const joinByName = new Map(existingJoins.map((j) => [normStr(j.Name), j]));

      for (const joinInput of joins) {
        const joinName = joinInput.name.trim();
        const existingJoin = joinByName.get(joinName);
        let joinId = normStr(existingJoin?.Id);

        if (!existingJoin) {
          if (!joinInput.table?.trim()) {
            throw new Error(`Join「${joinName}」尚不存在，新建时必须提供 table。`);
          }
          const addJoinData = toAddPayload({
            ParentId: beId,
            Name: joinName,
            Table: joinInput.table.trim(),
            OuterJoinFlag: joinInput.outerJoinFlag ?? "Y",
            JoinType: joinInput.joinType?.trim() || undefined,
            VerticalColName: joinInput.verticalColName?.trim() || undefined,
            IntermediateTable: joinInput.intermediateTable?.trim() || undefined,
            CountPrunableFlg: joinInput.countPrunableFlg,
            JoinSequence: joinInput.joinSequence,
            Active: joinInput.activeFlg ?? "Y",
            Comments: joinInput.comments !== undefined ? joinInput.comments.trim() : undefined,
          });
          const addJoinResp = await apiFetch(
            `${METADATA_BE_BASE}/${encodeURIComponent(beId)}/TZMetaJoin/addObj`,
            "POST",
            { dataset: "", data: addJoinData }
          );
          assertOk(addJoinResp, `创建 Join「${joinName}」`);
          joinId = extractCreatedId(addJoinResp.data);
          if (!joinId) {
            const refetchedJoins = await fetchBeJoins(apiFetch, beId, beName);
            joinId = normStr(refetchedJoins.find((j) => normStr(j.Name) === joinName)?.Id);
          }
          if (!joinId) {
            throw new Error(`Join「${joinName}」已提交创建，但未能取回新建记录的 Id。`);
          }
          created.push({ kind: "join", name: joinName, id: joinId });
        } else {
          const diff = computeDiffPayload(existingJoin, {
            Table: joinInput.table?.trim() || undefined,
            OuterJoinFlag: joinInput.outerJoinFlag,
            JoinType: joinInput.joinType?.trim() || undefined,
            VerticalColName:
              joinInput.verticalColName !== undefined ? joinInput.verticalColName.trim() : undefined,
            IntermediateTable:
              joinInput.intermediateTable !== undefined
                ? joinInput.intermediateTable.trim()
                : undefined,
            CountPrunableFlg: joinInput.countPrunableFlg,
            JoinSequence: joinInput.joinSequence,
            Active: joinInput.activeFlg,
            Comments: joinInput.comments !== undefined ? joinInput.comments.trim() : undefined,
          });
          if (diff.changedFields.length > 0) {
            const updData: Record<string, string | number> = { "Id-value": joinId, ...diff.data };
            if (existingJoin.ModificationNumber !== undefined && existingJoin.ModificationNumber !== null) {
              updData["ModificationNumber-value"] = existingJoin.ModificationNumber;
            }
            const updResp = await apiFetch(
              `${METADATA_BE_BASE}/${encodeURIComponent(beId)}/TZMetaJoin/updateObj/${encodeURIComponent(joinId)}`,
              "POST",
              { dataset: "", data: updData }
            );
            assertOk(updResp, `更新 Join「${joinName}」`);
            updated.push({ kind: "join", name: joinName, id: joinId, changedFields: diff.changedFields });
          } else {
            skipped.push({ kind: "join", name: joinName, id: joinId });
          }
        }

        // JoinSpec
        if (joinInput.specs && joinInput.specs.length > 0) {
          const existingSpecs = await fetchJoinSpecs(apiFetch, joinId, joinName);
          for (const specInput of joinInput.specs) {
            const specName = specInput.name.trim();
            const matched =
              existingSpecs.find(
                (s) =>
                  normStr(s.Name) === specName &&
                  normStr(s.SourceField) === specInput.sourceField.trim() &&
                  normStr(s.DestinationColumn) === specInput.destinationColumn.trim()
              ) || existingSpecs.find((s) => normStr(s.Name) === specName);

            if (!matched) {
              const addSpecResp = await apiFetch(
                `${METADATA_JOIN_BASE}/${encodeURIComponent(joinId)}/TZMetaJoinSpec/addObj`,
                "POST",
                {
                  dataset: "",
                  data: toAddPayload({
                    ParentId: joinId,
                    Name: specName,
                    SourceField: specInput.sourceField.trim(),
                    DestinationColumn: specInput.destinationColumn.trim(),
                    SpecType: specInput.specType?.trim() || undefined,
                    Active: specInput.activeFlg ?? "Y",
                    Comments: specInput.comments !== undefined ? specInput.comments.trim() : undefined,
                  }),
                }
              );
              assertOk(addSpecResp, `创建 JoinSpec「${joinName}.${specName}」`);
              created.push({
                kind: "join_spec",
                name: `${joinName}:${specInput.sourceField}=${specInput.destinationColumn}`,
                id: extractCreatedId(addSpecResp.data) || undefined,
              });
            } else {
              const specId = normStr(matched.Id);
              const diff = computeDiffPayload(matched, {
                SourceField: specInput.sourceField.trim(),
                DestinationColumn: specInput.destinationColumn.trim(),
                SpecType: specInput.specType?.trim() || undefined,
                Active: specInput.activeFlg,
                Comments: specInput.comments !== undefined ? specInput.comments.trim() : undefined,
              });
              if (diff.changedFields.length > 0) {
                const updData: Record<string, string | number> = { "Id-value": specId, ...diff.data };
                if (matched.ModificationNumber !== undefined && matched.ModificationNumber !== null) {
                  updData["ModificationNumber-value"] = matched.ModificationNumber;
                }
                const updResp = await apiFetch(
                  `${METADATA_JOIN_BASE}/${encodeURIComponent(joinId)}/TZMetaJoinSpec/updateObj/${encodeURIComponent(specId)}`,
                  "POST",
                  { dataset: "", data: updData }
                );
                assertOk(updResp, `更新 JoinSpec「${joinName}.${specName}」`);
                updated.push({
                  kind: "join_spec",
                  name: `${joinName}:${specInput.sourceField}=${specInput.destinationColumn}`,
                  id: specId,
                  changedFields: diff.changedFields,
                });
              } else {
                skipped.push({
                  kind: "join_spec",
                  name: `${joinName}:${specInput.sourceField}=${specInput.destinationColumn}`,
                  id: specId,
                });
              }
            }
          }
        }

        // JoinConstraint
        if (joinInput.constraints && joinInput.constraints.length > 0) {
          const existingCnstrs = await fetchJoinConstraints(apiFetch, joinId, joinName);
          for (const cnstrInput of joinInput.constraints) {
            const cnstrName = cnstrInput.name.trim();
            const matched =
              existingCnstrs.find(
                (c) =>
                  normStr(c.Name) === cnstrName &&
                  normStr(c.DestinationColumn) === cnstrInput.destinationColumn.trim()
              ) || existingCnstrs.find((c) => normStr(c.Name) === cnstrName);

            if (!matched) {
              const addCnstrResp = await apiFetch(
                `${METADATA_JOIN_BASE}/${encodeURIComponent(joinId)}/TZMetaJoinCnstr/addObj`,
                "POST",
                {
                  dataset: "",
                  data: toAddPayload({
                    ParentId: joinId,
                    Name: cnstrName,
                    DestinationColumn: cnstrInput.destinationColumn.trim(),
                    Value: String(cnstrInput.value),
                    Active: cnstrInput.activeFlg ?? "Y",
                    Comments: cnstrInput.comments !== undefined ? cnstrInput.comments.trim() : undefined,
                  }),
                }
              );
              assertOk(addCnstrResp, `创建 JoinCnstr「${joinName}.${cnstrName}」`);
              created.push({
                kind: "join_constraint",
                name: `${joinName}:${cnstrInput.destinationColumn}`,
                id: extractCreatedId(addCnstrResp.data) || undefined,
              });
            } else {
              const cnstrId = normStr(matched.Id);
              const diff = computeDiffPayload(matched, {
                DestinationColumn: cnstrInput.destinationColumn.trim(),
                Value: String(cnstrInput.value),
                Active: cnstrInput.activeFlg,
                Comments: cnstrInput.comments !== undefined ? cnstrInput.comments.trim() : undefined,
              });
              if (diff.changedFields.length > 0) {
                const updData: Record<string, string | number> = { "Id-value": cnstrId, ...diff.data };
                if (matched.ModificationNumber !== undefined && matched.ModificationNumber !== null) {
                  updData["ModificationNumber-value"] = matched.ModificationNumber;
                }
                const updResp = await apiFetch(
                  `${METADATA_JOIN_BASE}/${encodeURIComponent(joinId)}/TZMetaJoinCnstr/updateObj/${encodeURIComponent(cnstrId)}`,
                  "POST",
                  { dataset: "", data: updData }
                );
                assertOk(updResp, `更新 JoinCnstr「${joinName}.${cnstrName}」`);
                updated.push({
                  kind: "join_constraint",
                  name: `${joinName}:${cnstrInput.destinationColumn}`,
                  id: cnstrId,
                  changedFields: diff.changedFields,
                });
              } else {
                skipped.push({
                  kind: "join_constraint",
                  name: `${joinName}:${cnstrInput.destinationColumn}`,
                  id: cnstrId,
                });
              }
            }
          }
        }
      }
    }

    // 5. 声明式幂等管理 Field
    if (fields.length > 0) {
      const existingFields = await fetchBeFields(apiFetch, beId, beName);
      const fieldByName = new Map(existingFields.map((f) => [normStr(f.Name), f]));

      for (const fieldInput of fields) {
        const fieldName = fieldInput.name.trim();
        const existingField = fieldByName.get(fieldName);

        if (!existingField) {
          const inferredFieldType =
            fieldInput.fieldType?.trim() || (fieldInput.join?.trim() ? "SReference" : "Standard");
          const addFieldResp = await apiFetch(
            `${METADATA_BE_BASE}/${encodeURIComponent(beId)}/TZMetaField/addObj`,
            "POST",
            {
              dataset: "",
              data: toAddPayload({
                ParentId: beId,
                Name: fieldName,
                FieldType: inferredFieldType,
                Column: fieldInput.column?.trim() || undefined,
                Join: fieldInput.join?.trim() || undefined,
                Type: fieldInput.type?.trim() || undefined,
                TextLength: fieldInput.textLength,
                Precision: fieldInput.precision,
                Scale: fieldInput.scale,
                Required: fieldInput.required ?? "N",
                Active: fieldInput.activeFlg ?? "Y",
                ForceActive: fieldInput.forceActive,
                CalculatedValue: fieldInput.calculatedValue,
                ControlType: fieldInput.controlType?.trim() || undefined,
                TransformCode: fieldInput.transformCode?.trim() || undefined,
                PTBEName: fieldInput.ptBeName?.trim() || undefined,
                Comments: fieldInput.comments !== undefined ? fieldInput.comments.trim() : undefined,
                Postdefault: fieldInput.postdefault,
                DateFormat: fieldInput.dateFormat,
                Auditable: fieldInput.auditable,
              }),
            }
          );
          assertOk(addFieldResp, `创建字段「${beName}.${fieldName}」`);
          const newId = extractCreatedId(addFieldResp.data);
          if (newId) touchedFieldIds.add(newId);
          created.push({ kind: "field", name: fieldName, ...(newId ? { id: newId } : {}) });
        } else {
          const fieldId = normStr(existingField.Id);
          const diff = computeDiffPayload(existingField, {
            FieldType: fieldInput.fieldType?.trim() || undefined,
            Column: fieldInput.column !== undefined ? fieldInput.column.trim() : undefined,
            Join: fieldInput.join !== undefined ? fieldInput.join.trim() : undefined,
            Type: fieldInput.type?.trim() || undefined,
            TextLength: fieldInput.textLength,
            Precision: fieldInput.precision,
            Scale: fieldInput.scale,
            Required: fieldInput.required,
            Active: fieldInput.activeFlg,
            ForceActive: fieldInput.forceActive,
            CalculatedValue: fieldInput.calculatedValue,
            ControlType:
              fieldInput.controlType !== undefined ? fieldInput.controlType.trim() : undefined,
            TransformCode:
              fieldInput.transformCode !== undefined ? fieldInput.transformCode.trim() : undefined,
            PTBEName: fieldInput.ptBeName !== undefined ? fieldInput.ptBeName.trim() : undefined,
            Comments: fieldInput.comments !== undefined ? fieldInput.comments.trim() : undefined,
            Postdefault: fieldInput.postdefault,
            DateFormat: fieldInput.dateFormat,
            Auditable: fieldInput.auditable,
          });
          if (diff.changedFields.length > 0) {
            const updData: Record<string, string | number> = { "Id-value": fieldId, ...diff.data };
            if (existingField.ModificationNumber !== undefined && existingField.ModificationNumber !== null) {
              updData["ModificationNumber-value"] = existingField.ModificationNumber;
            }
            const updResp = await apiFetch(
              `${METADATA_BE_BASE}/${encodeURIComponent(beId)}/TZMetaField/updateObj/${encodeURIComponent(fieldId)}`,
              "POST",
              { dataset: "", data: updData }
            );
            assertOk(updResp, `更新字段「${beName}.${fieldName}」`);
            if (fieldId) touchedFieldIds.add(fieldId);
            updated.push({
              kind: "field",
              name: fieldName,
              id: fieldId,
              changedFields: diff.changedFields,
            });
          } else {
            skipped.push({ kind: "field", name: fieldName, id: fieldId });
          }
        }
      }
    }

    // 6. 强制刷新缓存（先字段级刷新，再 BE 级联刷新：BE -> UserProperty -> Field -> Action -> 父级 BM）
    let fieldsCacheRefreshed = false;
    const fieldIdsToRefresh = Array.from(touchedFieldIds);
    if (fieldIdsToRefresh.length > 0) {
      const fParams = new URLSearchParams({
        tzParams: JSON.stringify({ data: fieldIdsToRefresh.join(",") }),
      });
      const fRefreshResp = await apiFetch(
        `${METADATA_BE_BASE}/${encodeURIComponent(beId)}/TZMetaField/refreshCache?${fParams.toString()}`,
        "GET"
      );
      if (isUnauthorizedResponse(fRefreshResp) || isBusinessError(fRefreshResp)) {
        warnings.push(
          `字段缓存刷新失败 (HTTP ${fRefreshResp.status}): ${JSON.stringify(fRefreshResp.data).slice(0, 200)}`
        );
      } else {
        fieldsCacheRefreshed = true;
      }
    }

    let beCacheRefreshed = false;
    const beRefreshParams = new URLSearchParams({
      tzParams: JSON.stringify({ data: beName }),
    });
    const beRefreshResp = await apiFetch(
      `${METADATA_BE_BASE}/refreshCache?${beRefreshParams.toString()}`,
      "GET"
    );
    if (isUnauthorizedResponse(beRefreshResp) || isBusinessError(beRefreshResp)) {
      warnings.push(
        `BE「${beName}」缓存刷新失败 (HTTP ${beRefreshResp.status}): ${JSON.stringify(beRefreshResp.data).slice(0, 200)}；请到管理端元数据 BE 页手动点击「刷新缓存」。`
      );
    } else {
      beCacheRefreshed = true;
    }

    return {
      success: true,
      status: "ensured",
      beName,
      beId,
      created,
      updated,
      skipped,
      ...(generatedColumns.length > 0 ? { generatedColumns } : {}),
      cacheRefreshed: {
        fields: fieldsCacheRefreshed,
        fieldCount: fieldIdsToRefresh.length,
        be: beCacheRefreshed,
      },
      ...(warnings.length > 0 ? { warnings } : {}),
      targetId: tab.id,
      targetUrl: pageState.url,
      message: `已完成 BE「${beName}」幂等配置：新增 ${created.length} 项、更新 ${updated.length} 项、跳过 ${skipped.length} 项（BE 缓存刷新=${beCacheRefreshed}）。`,
    };
  } catch (err) {
    if (err instanceof Error && err.message === "UNAUTHORIZED") {
      return {
        success: false,
        status: "need_login",
        beName,
        created,
        updated,
        skipped,
        cacheRefreshed: { fields: false, fieldCount: touchedFieldIds.size, be: false },
        targetId: tab.id,
        targetUrl: pageState.url,
        message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再操作 BE 元数据。",
      };
    }
    throw err;
  } finally {
    pageBridge.connection.close();
  }
}
