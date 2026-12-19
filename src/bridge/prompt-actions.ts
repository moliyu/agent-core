import { PageBridge, PageFetchResult } from "./page-bridge.js";
import { BrowserTabSummary } from "./cdp-tabs.js";
import {
  addMessageInfo,
  buildTzParamsUrl,
  connectAdminApiSession,
  extractCreatedId,
  extractRows,
  isBusinessError,
  isUnauthorizedResponse,
} from "./oasis-admin-client.js";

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
  /** 嵌套 Prompt 名称（当 controlType === "prompt" 时按后端约定写入 TransformCode-value，优先于 BE 元数据的 PTBEName；部分旧 BE 中 PTBEName 可能存目标 BE 名，调用方可传 promptTableName 精确覆盖） */
  promptTableName?: string;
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
  promptTableName?: string;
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
  PTBEName?: string;
  PtBeName?: string;
  Type?: string;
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

/**
 * 一站式快速创建 Prompt（PT）及其字段配置，并按消息集合规范自动补齐 BE 字段的 zh-CN TagCode。
 * 新建 Prompt 后无需刷新缓存，立即可在组件 promptName 中使用。
 */
export async function createPrompt(
  options: CreatePromptOptions,
  deps: CreatePromptDeps = {}
): Promise<CreatePromptResult> {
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

  const conn = await connectAdminApiSession(
    {
      ...options,
      needAdminTabMessage:
        "调试 Chrome 中尚未打开已登录的管理端或业务应用标签页。请在调试 Chrome 中「新建一个标签页」打开并登录 Oasis 管理端（或业务应用），完成后回复「已登录」再继续创建 Prompt。",
      needLoginMessage:
        "当前标签页处于登录页，请先在调试 Chrome 中完成登录，然后回复「已登录」再继续创建 Prompt。",
    },
    deps
  );
  if (!conn.ok) {
    return {
      success: false,
      status: conn.status,
      name,
      beName,
      ...(conn.targetId ? { targetId: conn.targetId } : {}),
      ...(conn.targetUrl ? { targetUrl: conn.targetUrl } : {}),
      message: conn.message,
    };
  }

  const { pageBridge, tab: apiTab, pageState, apiFetch } = conn;
  try {
    const checkUnauthorized = (resp: PageFetchResult): CreatePromptResult | null => {
      if (isUnauthorizedResponse(resp)) {
        return {
          success: false,
          status: "need_login",
          name,
          beName,
          targetId: apiTab.id,
          targetUrl: pageState.url || apiTab.url,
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

    const existingList = extractRows(existingResp.data);
    const existing = existingList.find(
      (item) => String(item.Name ?? item.name ?? "").trim() === name
    );
    if (existing) {
      const existingBeName = String(existing.BeName ?? existing.beName ?? "").trim();
      const existingBeId = String(existing.BeId ?? existing.beId ?? "").trim();
      if (existingBeName && existingBeName !== beName) {
        throw new Error(
          `Prompt 名称冲突：「${name}」已存在且绑定在业务实体「${existingBeName}」${existingBeId ? `（BeId: ${existingBeId}）` : ""}上，与本次请求的「${beName}」不一致；请更换 Prompt 名称或确认目标 BE。`
        );
      }
      if (!existingBeName && existingBeId) {
        const targetBeResp = await apiFetch(
          buildTzParamsUrl(
            "/metadata/TZMetaBE/TZMetaBE/searchList",
            { "Name-operator": "01", "Name-value": beName },
            "Id,Name",
            10
          ),
          "GET"
        );
        const unauthTargetBe = checkUnauthorized(targetBeResp);
        if (unauthTargetBe) return unauthTargetBe;
        const targetBeRow = extractRows(targetBeResp.data).find(
          (b) => String(b.Name ?? "").trim() === beName
        );
        const targetBeId = String(targetBeRow?.Id ?? "").trim();
        if (targetBeId && targetBeId !== existingBeId) {
          throw new Error(
            `Prompt 名称冲突：「${name}」已存在且绑定在 BeId=${existingBeId} 上，与本次请求「${beName}」（BeId=${targetBeId}）不一致；请更换 Prompt 名称或确认目标 BE。`
          );
        }
      }
      return {
        success: true,
        status: "already_exists",
        promptId: String(existing.Id ?? existing.id ?? ""),
        name,
        beName: existingBeName || beName,
        beId: existingBeId,
        labelField: String(existing.LabelFieldName ?? labelField),
        valueField: String(existing.ValueFieldName ?? valueField),
        targetId: apiTab.id,
        targetUrl: pageState.url || apiTab.url,
        message: `Prompt「${name}」已存在（BE: ${existingBeName || beName}，Label: ${existing.LabelFieldName || labelField}，Value: ${existing.ValueFieldName || valueField}），直接复用，无需重复创建。`,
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

    const beRow = extractRows(beResp.data).find(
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
        "Id,Name,Comments,ControlType,TransformCode,PTBEName,Type",
        500
      ),
      "GET"
    );
    const unauth3 = checkUnauthorized(fieldsResp);
    if (unauth3) return unauth3;

    const metaFields = extractRows(fieldsResp.data) as RawMetaField[];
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
      const unauthDs = checkUnauthorized(dsResp);
      if (unauthDs) return unauthDs;
      const dsRow = extractRows(dsResp.data).find(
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
      const unauthColl = checkUnauthorized(collResp);
      if (unauthColl) return unauthColl;
      const collRow = extractRows(collResp.data).find(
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
        const unauthAddColl = checkUnauthorized(addCollResp);
        if (unauthAddColl) return unauthAddColl;
        if (isBusinessError(addCollResp)) {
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
          const unauthRetryColl = checkUnauthorized(retryColl);
          if (unauthRetryColl) return unauthRetryColl;
          collectionId = String(extractRows(retryColl.data)[0]?.Id ?? "").trim();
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
        const unauthMsgList = checkUnauthorized(msgListResp);
        if (unauthMsgList) return unauthMsgList;
        const existingCodes = new Set(
          extractRows(msgListResp.data).map((m) => String(m.MessageCode ?? "").trim())
        );

        for (const f of rawInputs) {
          if (existingCodes.has(f.fieldName)) continue;
          const mf = metaFieldMap.get(f.fieldName)!;
          const tagCode = `${beName}.${f.fieldName}`;
          const desc = (f.displayName?.trim() || mf.Comments?.trim() || f.fieldName);
          const addMsgResp = await addMessageInfo(apiFetch, {
            collectionId,
            language: "zh-CN",
            messageCode: f.fieldName,
            messageDesc: desc,
            tagCode,
          });
          const unauthAddMsg = checkUnauthorized(addMsgResp);
          if (unauthAddMsg) return unauthAddMsg;
          if (isBusinessError(addMsgResp)) {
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
    const unauthAddPrompt = checkUnauthorized(addPromptResp);
    if (unauthAddPrompt) return unauthAddPrompt;
    if (isBusinessError(addPromptResp)) {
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
      const unauthRefetch = checkUnauthorized(refetchResp);
      if (unauthRefetch) return unauthRefetch;
      const found = extractRows(refetchResp.data).find(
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
      const isPromptControl = controlType.toLowerCase() === "prompt";
      let transformCode = "";
      let promptTableName = "";
      if (isPromptControl) {
        // 后端 CreatePromptBmPolicy.java:178-182 约定：CONTROL_TYPE="prompt" 时复用 TRANSFORM_CODE 存嵌套 promptTableName
        promptTableName =
          f.promptTableName?.trim() ||
          (mf.PTBEName || mf.PtBeName || "").trim() ||
          (f.transformCode !== undefined ? f.transformCode.trim() : "");
        transformCode = promptTableName;
      } else {
        transformCode =
          f.transformCode !== undefined
            ? f.transformCode.trim()
            : (mf.TransformCode || "").trim();
      }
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
      const unauthAddField = checkUnauthorized(addFieldResp);
      if (unauthAddField) return unauthAddField;
      if (isBusinessError(addFieldResp)) {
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
        ...(promptTableName ? { promptTableName } : {}),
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
