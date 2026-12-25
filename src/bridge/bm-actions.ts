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
} from "./oasis-admin-client.js";

const META_LINK_BASE = "/link/TZMetaLink/TZMetaLink";
const META_BM_BASE = "/bm/TZMetaBM/TZMetaBM";

const LINK_FIELDS =
  "Id,Name,ParentBEName,ChildBEName,SourceFieldName,DestFieldName,InterTableName,IParentColName,IChildColName,SearchSpecification,Module,Active,Comments,ModificationNumber";
const BM_FIELDS = "Id,Name,PrimaryBEName,Module,Active,Comments,ModificationNumber";
const BM_ENTITY_FIELDS = "Id,BEName,LinkName,Active,Comments,ModificationNumber";

export interface MetaLinkInput {
  /** Link 名称（全局唯一） */
  name: string;
  /** 父 BE 名称（新建时必填） */
  parentBeName?: string;
  /** 子 BE 名称（新建时必填） */
  childBeName?: string;
  /** 父 BE 源字段名（1:N 关联） */
  sourceFieldName?: string;
  /** 子 BE 目标外键字段名（1:N 关联） */
  destFieldName?: string;
  /** 多对多中间表名（M:N 关联） */
  interTableName?: string;
  /** 中间表父列 */
  iParentColName?: string;
  /** 中间表子列 */
  iChildColName?: string;
  /** 可选搜索条件 */
  searchSpecification?: string;
  /** 所属模块（默认继承 BM.module） */
  module?: string;
  activeFlg?: "Y" | "N";
  comments?: string;
}

export interface BmEntityInput {
  /** 绑定的 BE 名称 */
  beName: string;
  /** 子 BE 关联父 BE 的 Link 名称（主 BE 可省略） */
  linkName?: string;
  activeFlg?: "Y" | "N";
  comments?: string;
}

export interface EnsureBmOptions {
  /** 业务模块名（TZMetaBM.Name） */
  bmName: string;
  /** 主 BE 名称（新建 BM 时必填） */
  primaryBeName?: string;
  /** 所属模块 */
  module?: string;
  /** 是否启用（新建默认 "Y"） */
  activeFlg?: "Y" | "N";
  /** 备注 */
  comments?: string;
  /** 是否自动确保主 BE 也写入 TZMetaBMEntity，默认 true */
  includePrimaryEntity?: boolean;
  /** 声明式幂等管理 TZ_LINK（先于 BMEntity 执行） */
  links?: MetaLinkInput[];
  /** 声明式幂等管理子 BE 绑定（TZMetaBMEntity） */
  childEntities?: BmEntityInput[];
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

export interface EnsureBmChangeItem {
  kind: "link" | "bm" | "bm_entity";
  name: string;
  id?: string;
  changedFields?: string[];
}

export interface EnsureBmResult {
  success: boolean;
  status: "ensured" | "need_admin_tab" | "need_login";
  message: string;
  bmName: string;
  bmId?: string;
  created: EnsureBmChangeItem[];
  updated: EnsureBmChangeItem[];
  skipped: EnsureBmChangeItem[];
  cacheRefreshed: {
    links: boolean;
    linkNames: string[];
    bm: boolean;
    refreshOrder: Array<"link" | "bm">;
  };
  warnings?: string[];
  targetId?: string;
  targetUrl?: string;
}

export interface BmActionsDeps {
  listTabs?: (port: number) => Promise<BrowserTabSummary[]>;
  openTab?: (port: number, url: string) => Promise<string | void>;
  connectTab?: (port: number, targetId: string) => Promise<PageBridge>;
}

function normStr(val: unknown): string {
  return val === undefined || val === null ? "" : String(val).trim();
}

function toAddPayload(desired: Record<string, string | number | undefined>): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(desired)) {
    if (v !== undefined) out[`${k}-value`] = v;
  }
  return out;
}

function computeDiffPayload(
  existing: Record<string, any>,
  desired: Record<string, string | number | undefined>
): { data: Record<string, string | number>; changedFields: string[] } {
  const data: Record<string, string | number> = {};
  const changedFields: string[] = [];

  for (const [fieldKey, nextVal] of Object.entries(desired)) {
    if (nextVal === undefined) continue;
    if (normStr(existing[fieldKey]) !== normStr(nextVal)) {
      data[`${fieldKey}-value`] = nextVal;
      changedFields.push(fieldKey);
    }
  }

  return { data, changedFields };
}

function assertOk(resp: { ok: boolean; status: number; data: unknown }, actionLabel: string): void {
  if (isUnauthorizedResponse(resp as any)) {
    throw new Error("UNAUTHORIZED");
  }
  if (isBusinessError(resp as any)) {
    throw new Error(
      `${actionLabel}失败 (HTTP ${resp.status}): ${JSON.stringify(resp.data).slice(0, 300)}`
    );
  }
}

async function fetchLinkByName(
  apiFetch: AdminApiFetch,
  linkName: string
): Promise<Record<string, any> | undefined> {
  const resp = await apiFetch(
    buildTzParamsUrl(
      `${META_LINK_BASE}/searchList`,
      { "Name-operator": "01", "Name-value": linkName },
      LINK_FIELDS,
      10
    ),
    "GET"
  );
  assertOk(resp, `查询 Link「${linkName}」`);
  return extractRows(resp.data).find((r) => normStr(r.Name ?? r.name) === linkName);
}

async function fetchBmByName(
  apiFetch: AdminApiFetch,
  bmName: string
): Promise<Record<string, any> | undefined> {
  const resp = await apiFetch(
    buildTzParamsUrl(
      `${META_BM_BASE}/searchList`,
      { "Name-operator": "01", "Name-value": bmName },
      BM_FIELDS,
      10
    ),
    "GET"
  );
  assertOk(resp, `查询 BM「${bmName}」`);
  return extractRows(resp.data).find((r) => normStr(r.Name ?? r.name) === bmName);
}

async function fetchBmEntities(
  apiFetch: AdminApiFetch,
  bmId: string,
  bmName: string
): Promise<Array<Record<string, any>>> {
  const resp = await apiFetch(
    buildTzParamsUrl(
      `${META_BM_BASE}/${encodeURIComponent(bmId)}/TZMetaBMEntity/searchList`,
      {},
      BM_ENTITY_FIELDS,
      200
    ),
    "GET"
  );
  assertOk(resp, `查询 BM「${bmName}」实体绑定列表`);
  return extractRows(resp.data);
}

/**
 * 声明式幂等管理 TZMetaBM、TZMetaBMEntity 与 TZMetaLink。
 * 变更完成后强制按顺序调用 TZMetaLink/refreshCache 与 TZMetaBM/refreshCache。
 * 注：MetaBMController L114 存在 ddObj 拼写笔误，POST /bm/TZMetaBM/TZMetaBM/addObj 会命中 L176 通配路由正常执行 addObj。
 */
export async function ensureBm(
  options: EnsureBmOptions,
  deps: BmActionsDeps = {}
): Promise<EnsureBmResult> {
  const bmName = options.bmName?.trim() || "";
  if (!bmName) {
    throw new Error("ensure_bm 需要提供业务模块名称 bmName。");
  }

  const links = options.links ?? [];
  const childEntities = options.childEntities ?? [];
  const includePrimaryEntity = options.includePrimaryEntity !== false;

  for (let i = 0; i < links.length; i++) {
    if (!links[i]?.name?.trim()) {
      throw new Error(`links[${i}] 缺少必填字段 name。`);
    }
  }
  for (let i = 0; i < childEntities.length; i++) {
    if (!childEntities[i]?.beName?.trim()) {
      throw new Error(`childEntities[${i}] 缺少必填字段 beName。`);
    }
  }

  const conn = await connectAdminApiSession(
    {
      ...options,
      needAdminTabMessage:
        "调试 Chrome 中尚未打开已登录的 IDE、管理端或业务应用标签页。请先打开并登录 Oasis IDE（或管理端），完成后再操作 BM/Link 元数据。",
      needLoginMessage: "当前标签页处于登录页，请先完成登录再操作 BM/Link 元数据。",
    },
    deps
  );
  if (!conn.ok) {
    return {
      success: false,
      status: conn.status,
      bmName,
      created: [],
      updated: [],
      skipped: [],
      cacheRefreshed: { links: false, linkNames: [], bm: false, refreshOrder: [] },
      ...(conn.targetId ? { targetId: conn.targetId } : {}),
      ...(conn.targetUrl ? { targetUrl: conn.targetUrl } : {}),
      message: conn.message,
    };
  }

  const { pageBridge, tab, pageState, apiFetch } = conn;
  const created: EnsureBmChangeItem[] = [];
  const updated: EnsureBmChangeItem[] = [];
  const skipped: EnsureBmChangeItem[] = [];
  const warnings: string[] = [];
  const linkNamesToRefresh = new Set<string>();

  try {
    // 1. 预检 TZMetaBM 可达并校验新建必填 primaryBeName，避免查询失败或参数缺失留下孤儿 TZMetaLink
    const existingBm = await fetchBmByName(apiFetch, bmName);
    let bmId = normStr(existingBm?.Id ?? existingBm?.id);
    const effectivePrimaryBeName =
      options.primaryBeName?.trim() || normStr(existingBm?.PrimaryBEName);
    if (!existingBm && !effectivePrimaryBeName) {
      throw new Error(`BM「${bmName}」尚不存在，新建时必须提供 primaryBeName。`);
    }

    // 2. 幂等创建/更新 TZMetaLink（先于 TZMetaBMEntity 绑定执行）
    for (const linkInput of links) {
      const linkName = linkInput.name.trim();
      linkNamesToRefresh.add(linkName);
      const existingLink = await fetchLinkByName(apiFetch, linkName);

      if (!existingLink) {
        if (!linkInput.parentBeName?.trim() || !linkInput.childBeName?.trim()) {
          throw new Error(`Link「${linkName}」尚不存在，新建时必须提供 parentBeName 与 childBeName。`);
        }
        const addResp = await apiFetch(`${META_LINK_BASE}/addObj`, "POST", {
          dataset: "",
          data: toAddPayload({
            Name: linkName,
            ParentBEName: linkInput.parentBeName.trim(),
            ChildBEName: linkInput.childBeName.trim(),
            SourceFieldName: linkInput.sourceFieldName?.trim() || undefined,
            DestFieldName: linkInput.destFieldName?.trim() || undefined,
            InterTableName: linkInput.interTableName?.trim() || undefined,
            IParentColName: linkInput.iParentColName?.trim() || undefined,
            IChildColName: linkInput.iChildColName?.trim() || undefined,
            SearchSpecification: linkInput.searchSpecification?.trim() || undefined,
            Module: linkInput.module?.trim() || options.module?.trim() || undefined,
            Active: linkInput.activeFlg ?? "Y",
            LockFlg: "Y",
            Comments: linkInput.comments !== undefined ? linkInput.comments.trim() : undefined,
          }),
        });
        assertOk(addResp, `创建 Link「${linkName}」`);
        const newId = extractCreatedId(addResp.data);
        created.push({ kind: "link", name: linkName, ...(newId ? { id: newId } : {}) });
      } else {
        const linkId = normStr(existingLink.Id ?? existingLink.id);
        const diff = computeDiffPayload(existingLink, {
          ParentBEName: linkInput.parentBeName?.trim() || undefined,
          ChildBEName: linkInput.childBeName?.trim() || undefined,
          SourceFieldName:
            linkInput.sourceFieldName !== undefined ? linkInput.sourceFieldName.trim() : undefined,
          DestFieldName:
            linkInput.destFieldName !== undefined ? linkInput.destFieldName.trim() : undefined,
          InterTableName:
            linkInput.interTableName !== undefined ? linkInput.interTableName.trim() : undefined,
          IParentColName:
            linkInput.iParentColName !== undefined ? linkInput.iParentColName.trim() : undefined,
          IChildColName:
            linkInput.iChildColName !== undefined ? linkInput.iChildColName.trim() : undefined,
          SearchSpecification:
            linkInput.searchSpecification !== undefined
              ? linkInput.searchSpecification.trim()
              : undefined,
          Module: linkInput.module?.trim() || undefined,
          Active: linkInput.activeFlg,
          Comments: linkInput.comments !== undefined ? linkInput.comments.trim() : undefined,
        });
        if (diff.changedFields.length > 0) {
          const updData: Record<string, string | number> = { "Id-value": linkId, ...diff.data };
          if (existingLink.ModificationNumber !== undefined && existingLink.ModificationNumber !== null) {
            updData["ModificationNumber-value"] = existingLink.ModificationNumber;
          }
          const updResp = await apiFetch(
            `${META_LINK_BASE}/updateObj/${encodeURIComponent(linkId)}`,
            "POST",
            { dataset: "", data: updData }
          );
          assertOk(updResp, `更新 Link「${linkName}」`);
          updated.push({ kind: "link", name: linkName, id: linkId, changedFields: diff.changedFields });
        } else {
          skipped.push({ kind: "link", name: linkName, id: linkId });
        }
      }
    }

    // 3. 幂等创建/更新 TZMetaBM
    if (!existingBm) {
      const addBmResp = await apiFetch(`${META_BM_BASE}/addObj`, "POST", {
        dataset: "",
        data: toAddPayload({
          Name: bmName,
          PrimaryBEName: effectivePrimaryBeName,
          Module: options.module?.trim() || undefined,
          Active: options.activeFlg ?? "Y",
          LockFlg: "Y",
          Comments: options.comments !== undefined ? options.comments.trim() : undefined,
        }),
      });
      assertOk(addBmResp, `创建 BM「${bmName}」`);
      bmId = extractCreatedId(addBmResp.data);
      if (!bmId) {
        const refetched = await fetchBmByName(apiFetch, bmName);
        bmId = normStr(refetched?.Id ?? refetched?.id);
      }
      if (!bmId) {
        throw new Error(`BM「${bmName}」已提交创建，但未能取回新建记录的 Id。`);
      }
      created.push({ kind: "bm", name: bmName, id: bmId });
    } else {
      const diff = computeDiffPayload(existingBm, {
        PrimaryBEName: options.primaryBeName?.trim() || undefined,
        Module: options.module?.trim() || undefined,
        Active: options.activeFlg,
        Comments: options.comments !== undefined ? options.comments.trim() : undefined,
      });
      if (diff.changedFields.length > 0) {
        const updData: Record<string, string | number> = { "Id-value": bmId, ...diff.data };
        if (existingBm.ModificationNumber !== undefined && existingBm.ModificationNumber !== null) {
          updData["ModificationNumber-value"] = existingBm.ModificationNumber;
        }
        const updResp = await apiFetch(
          `${META_BM_BASE}/updateObj/${encodeURIComponent(bmId)}`,
          "POST",
          { dataset: "", data: updData }
        );
        assertOk(updResp, `更新 BM「${bmName}」`);
        updated.push({ kind: "bm", name: bmName, id: bmId, changedFields: diff.changedFields });
      } else {
        skipped.push({ kind: "bm", name: bmName, id: bmId });
      }
    }

    // 3. 幂等绑定主 BE 与子 BE 到 TZMetaBMEntity
    const targetEntities: BmEntityInput[] = [];
    if (
      includePrimaryEntity &&
      effectivePrimaryBeName &&
      !childEntities.some((e) => e.beName.trim() === effectivePrimaryBeName && !e.linkName?.trim())
    ) {
      targetEntities.push({ beName: effectivePrimaryBeName, activeFlg: "Y" });
    }
    targetEntities.push(...childEntities);

    if (targetEntities.length > 0) {
      const existingEntities = await fetchBmEntities(apiFetch, bmId, bmName);

      for (const ent of targetEntities) {
        const entBeName = ent.beName.trim();
        const entLinkName = ent.linkName?.trim() || "";
        if (entLinkName) linkNamesToRefresh.add(entLinkName);

        const matched =
          existingEntities.find(
            (row) => normStr(row.BEName) === entBeName && normStr(row.LinkName) === entLinkName
          ) ||
          (entLinkName
            ? existingEntities.find((row) => normStr(row.BEName) === entBeName)
            : undefined);

        if (!matched) {
          const addEntResp = await apiFetch(
            `${META_BM_BASE}/${encodeURIComponent(bmId)}/TZMetaBMEntity/addObj`,
            "POST",
            {
              dataset: "",
              data: toAddPayload({
                ParentId: bmId,
                BEName: entBeName,
                LinkName: entLinkName || undefined,
                Active: ent.activeFlg ?? "Y",
                Comments: ent.comments !== undefined ? ent.comments.trim() : undefined,
              }),
            }
          );
          assertOk(addEntResp, `绑定 BM 实体「${bmName}.${entBeName}」`);
          created.push({
            kind: "bm_entity",
            name: entLinkName ? `${entBeName} (${entLinkName})` : entBeName,
            id: extractCreatedId(addEntResp.data) || undefined,
          });
        } else {
          const entId = normStr(matched.Id);
          const diff = computeDiffPayload(matched, {
            LinkName: ent.linkName !== undefined ? entLinkName : undefined,
            Active: ent.activeFlg,
            Comments: ent.comments !== undefined ? ent.comments.trim() : undefined,
          });
          if (diff.changedFields.length > 0) {
            const updData: Record<string, string | number> = { "Id-value": entId, ...diff.data };
            if (matched.ModificationNumber !== undefined && matched.ModificationNumber !== null) {
              updData["ModificationNumber-value"] = matched.ModificationNumber;
            }
            const updResp = await apiFetch(
              `${META_BM_BASE}/${encodeURIComponent(bmId)}/TZMetaBMEntity/updateObj/${encodeURIComponent(entId)}`,
              "POST",
              { dataset: "", data: updData }
            );
            assertOk(updResp, `更新 BM 实体绑定「${bmName}.${entBeName}」`);
            updated.push({
              kind: "bm_entity",
              name: entLinkName ? `${entBeName} (${entLinkName})` : entBeName,
              id: entId,
              changedFields: diff.changedFields,
            });
          } else {
            skipped.push({
              kind: "bm_entity",
              name: entLinkName ? `${entBeName} (${entLinkName})` : entBeName,
              id: entId,
            });
          }
        }
      }
    }

    // 4. 强制按顺序刷新缓存：先 TZMetaLink/refreshCache，再 TZMetaBM/refreshCache
    const refreshOrder: Array<"link" | "bm"> = [];
    const linkNamesList = Array.from(linkNamesToRefresh).sort();
    let linksCacheRefreshed = false;

    if (linkNamesList.length > 0) {
      refreshOrder.push("link");
      const linkParams = new URLSearchParams({
        tzParams: JSON.stringify({ data: linkNamesList.join(",") }),
      });
      const linkRefreshResp = await apiFetch(
        `${META_LINK_BASE}/refreshCache?${linkParams.toString()}`,
        "GET"
      );
      if (isUnauthorizedResponse(linkRefreshResp) || isBusinessError(linkRefreshResp)) {
        warnings.push(
          `Link（${linkNamesList.join(", ")}）缓存刷新失败 (HTTP ${linkRefreshResp.status}): ${JSON.stringify(linkRefreshResp.data).slice(0, 200)}；请到管理端 Link 页手动点击「刷新缓存」。`
        );
      } else {
        linksCacheRefreshed = true;
      }
    }

    refreshOrder.push("bm");
    let bmCacheRefreshed = false;
    const bmParams = new URLSearchParams({
      tzParams: JSON.stringify({ data: bmName }),
    });
    const bmRefreshResp = await apiFetch(
      `${META_BM_BASE}/refreshCache?${bmParams.toString()}`,
      "GET"
    );
    if (isUnauthorizedResponse(bmRefreshResp) || isBusinessError(bmRefreshResp)) {
      warnings.push(
        `BM「${bmName}」缓存刷新失败 (HTTP ${bmRefreshResp.status}): ${JSON.stringify(bmRefreshResp.data).slice(0, 200)}；请到管理端业务模块页手动点击「刷新缓存」。`
      );
    } else {
      bmCacheRefreshed = true;
    }

    return {
      success: true,
      status: "ensured",
      bmName,
      bmId,
      created,
      updated,
      skipped,
      cacheRefreshed: {
        links: linksCacheRefreshed,
        linkNames: linkNamesList,
        bm: bmCacheRefreshed,
        refreshOrder,
      },
      ...(warnings.length > 0 ? { warnings } : {}),
      targetId: tab.id,
      targetUrl: pageState.url,
      message: `已完成 BM「${bmName}」幂等配置：新增 ${created.length} 项、更新 ${updated.length} 项、跳过 ${skipped.length} 项（缓存刷新顺序：${refreshOrder.join(" -> ")}，Link=${linksCacheRefreshed}，BM=${bmCacheRefreshed}）。`,
    };
  } catch (err) {
    if (err instanceof Error && err.message === "UNAUTHORIZED") {
      return {
        success: false,
        status: "need_login",
        bmName,
        created,
        updated,
        skipped,
        cacheRefreshed: {
          links: false,
          linkNames: Array.from(linkNamesToRefresh).sort(),
          bm: false,
          refreshOrder: [],
        },
        targetId: tab.id,
        targetUrl: pageState.url,
        message: "当前会话登录态已过期（HTTP 401），请刷新并重新登录后再操作 BM/Link 元数据。",
      };
    }
    throw err;
  } finally {
    pageBridge.connection.close();
  }
}
