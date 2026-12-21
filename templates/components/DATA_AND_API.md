# Oasis 元数据模型、接口调用与表格/表单详情加载指南

本指南沉淀自 Oasis 元数据管理端、运行时与标准 BE/BS 协议，说明 **BM / BE / Link / BS 元数据层级关系**、**如何在页面中调用接口**、**表格如何加载数据** 以及 **表单如何加载与回填详情**。

---

## 0. Oasis 元数据层级模型（BM / BE / Link / BS）

在 Oasis 平台中，页面数据绑定建立在四层核心元数据之上：

1. **BM（业务模块，Business Module）**：业务聚合边界，对应页面根节点 `PageRoot.bmName`（发布为 `context.meta.bmName`）。每个 BM 指定一个 **主 BE**（`Link` 为空），并通过 **Link** 将相关的 **子 BE** 挂载到同一业务模块下（见元数据管理 → 业务模块管理 → `BMEntity`）。
2. **BE（业务实体，Business Entity）**：绑定一张物理**基础表**与后端处理**类**（通用 `TZBEEntityBase` 或自定义 `*BEService`），内部包含：
   - **数据关联（Join）**：关联其他物理表（支持外连接/纵表项）；
   - **字段管理（Field）**：定义物理列、Join 关联字段、计算字段、纵表字段，以及类型、必填、转换码值、日期格式等；
   - **数据集（Data Set）**：预定义的数据范围过滤集合（对应 `GridPlus` / `Form` 的 `dataset`）；
   - **可配置查询定义（Filter）**：预设查询方案（对应 `GridPlus.filterName`）；
   - **Prompt / 动作编排（BEAction） / 事件钩子 / 审计与附件配置**。
3. **Link（父子关联）**：定义 `父BE` 与 `子BE` 的关联规则，命名惯例为 **`父BE/子BE`**（如 `Order/OrderItem`、`TZOrganizationApplication/TZApplicationRole`），配置 `父BE字段`（通常为 `Id`）↔ `子BE字段`（外键如 `OrderId`）或**中间表**（M:N 关联）。
   - 页面中配置子表/子表单（`GridPlus` / `Form` / `SubForm`）时，`parentBeName` 即为 Link 中 `/` 左侧的父 BE，`parentId` 绑定父记录主键；手写接口时路径前缀变为 `/com/{bm}/{parentBe}/{parentBeId}/{be}/...`。
4. **BS（业务服务，Business Service）与动作统一视图**：不绑定单张表的通用业务服务（如 `FlowService`、`UnitPickerService`、`AsyncExportBS`），其公开动作可通过 `POST /bs/{bsName}/{actionCode}` 调用（需 `isOpen=true`，权限码 `BS:{bsName}:{actionCode}`）；BE 级动作 `POST /com/be/{be}/action-execute/{actionCode}` 为管理端调试/测试入口，业务页面优先用 BS 或标准 CRUD。

---

## 1. 如何调用接口（`ServiceData` + `request`）

### 1.1 通过 `ServiceData` 发布页面数据与方法
推荐使用 `ServiceData`（`dataSourceType: "default"` + `customFunction`）**直接包裹**需要消费数据的区域或整页内容区（保持 `visible: true`，**严禁**设为 `visible: false` 空置，否则 IDE 设计态会渲染大块 `>隐藏状态<` 占位框影响画布排版）。在挂载时执行初始化函数，并通过 `context.updateContext((draft) => { ... })` 发布数据与刷新方法：

```ts
// ServiceData.customFunction.value 实站标准写法（Immer draft 回调）
`return () => {
  const loadDetail = async (id) => {
    if (!id) return;
    context.updateContext((draft) => {
      draft.detailLoading = true;
    });
    try {
      const res = await request({
        url: "/com/TZConsumerLeads/TZConsumerLeads/searchObj/" + id,
        method: "GET",
        params: {
          tzParams: JSON.stringify({
            resultFld: "Id,Name,Mobile,Status,ModificationNumber",
            dataset: "",
          }),
        },
      });
      context.updateContext((draft) => {
        draft.leadDetail = res?.data || {};
        draft.detailLoading = false;
      });
    } catch (e) {
      context.updateContext((draft) => {
        draft.detailLoading = false;
      });
      sendMessage("详情加载失败，请稍后重试", "error");
    }
  };

  // searchList：condition 键成对（-operator + -value，两位数字码），page 必须 >= 1
  const loadList = async (keyword) => {
    const res = await request({
      url: "/com/TZConsumerLeads/TZConsumerLeads/searchList",
      method: "GET",
      params: {
        tzParams: JSON.stringify({
          resultFld: "Id,Name,Mobile,Status",
          condition: keyword ? { "Name-operator": "07", "Name-value": keyword } : {},
          sort: { Id: "ASC" },
          page: 1,
          limit: 20,
          resultCount: true,
        }),
      },
    });
    return res?.data?.root || [];
  };

  const leadId = router?.searchParams?.get("Id") || router?.searchParams?.get("id") || "";
  context.updateContext((draft) => {
    draft.leadDetail = {};
    draft.detailLoading = false;
    draft.reloadLeadDetail = () => loadDetail(leadId);
  });
  if (leadId) loadDetail(leadId);
}`
```

> **实站高频约定（来自线上业务页面）**：
> - **`context.updateContext((draft) => { ... })`**：传入回调修改 `draft`（如 `draft.stepAllStages = step`），**不要**直接传普通对象。
> - **`request` 调用约定**：`url` **必须省略 `/api` 前缀**（如 `/com/{bm}/{be}/searchList`、`/system/TZTransform/transform/{code}/{lang}`（2.10+ 语言码为 `zh-CN`/`en`/`zh-TW`，旧库可能用 `ZHS`）、`/state-model/get/primary-path`）。
> - **常用全局内置对象/函数**：
>   - `router?.searchParams?.get("Id")`：读取 URL 查询参数（注意大小写，部分页面用 `Id` / `TenantId` / `BuId`）。
>   - `user?.positions?.primaryPosition?.buId`：读取当前登录用户的默认组织/岗位信息。
>   - `sendMessage("提示内容", "success" | "error" | "warning")`：全局轻提示。
>   - `context[alias]`：直接调用同页其他组件暴露的方法（如 `context?.leadStage?.setPosition(currentIndex)`）。
> - **两种典型落位（均保持 `visible: true` 包裹子组件）**：
>   1. **包裹局部组件**：如 `ServiceData -> Step`、`ServiceData -> Timeline` 或 `ServiceData -> Table / GridPlus`，加载阶段/列表/字典后直接驱动子组件；
>   2. **包裹整页/主内容区**：将 `ServiceData` 包裹整块业务内容（初始化空数组、`childBuids` 等共享上下文以及 `loadXxx`/`refreshXxx` 方法），供子树内所有 `GridPlus`、`IteratorContainer` 或按钮消费。

### 1.2 标准 BE 接口速查表

> 若操作子实体（Child BE），路径前缀由 `/com/{bm}/{be}/...` 变为 `/com/{bm}/{parentBe}/{parentBeId}/{be}/...`。

| 能力 | Method & URL（省略 `/api`） | 核心参数说明 |
| :--- | :--- | :--- |
| **列表查询** | `GET /com/{bm}/{be}/searchList` | Query `tzParams` (JSON 字符串)：`resultFld`（必填，逗号分隔字段）、`condition`、`sort`、`page`、`limit`、`dataset`、`resultCount`、`filterName` |
| **详情查询** | `GET /com/{bm}/{be}/searchObj/{id}` | Query `tzParams` (JSON 字符串)：`resultFld`（必填）、`dataset` |
| **新增单条** | `POST /com/{bm}/{be}/addObj` | Body：`{ dataset, data: { "FieldName-value": "..." } }`（字段名需带 `-value` 后缀） |
| **修改单条** | `POST /com/{bm}/{be}/updateObj/{id}` | Body：`{ dataset, data: { "Id-value": id, "ModificationNumber-value": ver, "FieldName-value": "..." } }`（必须带版本号 `ModificationNumber-value`） |
| **删除单条** | `POST /com/{bm}/{be}/deleteObj/{id}` | Body/Query：`{ dataset }` |
| **批量删除** | `POST /com/{bm}/{be}/batchDeleteObj` | Body：`{ data: "id1,id2", dataset }` |
| **可用数据集** | `GET /com/{bm}/{be}/userDataset?tzParams={"type":"version2"}` | 获取当前用户在该 BE 下有权限的数据集列表；2.0 现代页面**必传 `type: "version2"`**（漏传走 1.0 模式报错 `PAGE_OR_PAGEZONE_IS_NULL`），返回 `DataSetID`/`DataSetName`/`DataSetType`/`DataSetDisplayName` |
| **单记录权限探测** | `GET /com/{bm}/{be}/dataPermission?tzParams={"id":"<recordId>"}` | 按 `seq` 探测当前用户访问单条记录可用的 `DataSetID`（适合详情页直链/待办入口鉴权） |
| **BE Action** | `POST /com/be/{be}/action-execute/{actionCode}` | 管理端调试/测试入口，业务页面优先使用 BS 或标准 CRUD，调用前需确认生产可用性；入参与响应按实际 Action 定义 |
| **BS Action** | `POST /bs/{bsName}/{actionCode}` | 业务服务（BS）公开动作（如 `POST /bs/UnitPickerService/config`）。权限码固定为 `BS:{bsName}:{actionCode}`；必须配置 `isOpen=true` 才对外开放（否则 403「当前接口未开放」）；框架层不自动开启事务；遇 403 先查 `BS:` 权限再查 `isOpen` |

### 1.3 后端查询与写入契约红线

#### 查询红线（`searchList` / `promptSearch`）
1. `condition` 键必须成对：`{ "<Field>-operator": "07", "<Field>-value": "keyword" }`；**漏传任意 `-operator` 会静默清空整批条件，导致查全表**。
2. 操作符必须是两位数字码 `01`-`16`：`01`=EQ、`02`=NE、`03`=GT、`04`=GE、`05`=LT、`06`=LE、`07`=LIKE `%v%`、`08`=startsWith、`09`=endsWith、`10`=IN、`11`=IS NULL、`12`=IS NOT NULL、`13`=NOT IN、`14`=BETWEEN、`15`=`<> OR IS NULL`、`16`=`= OR IS NULL`；传英文或未知码均抛 `PARM_ERROR`。
3. `11`/`12`（空/非空）必须配对 `<Field>-value: ""`；`10`/`13`（IN/NOT_IN）传数组且务必先 `.filter(Boolean)`（含 `null`/`""` 整条条件被丢弃）；加密字段仅允许 `01`。
4. `page` 必须 `>= 1`（`promptSearch` 传 `page: 0` 会产生负数偏移）；`resultFld` 必填（为空报 `SEARCH_FLD_IS_NULL`）；未传 `sort` 时后端默认兜底 `Id ASC`；`promptSearch` 默认受 `oasis.SearchParam.maxPrompt=100` 截断（`total` 上限 100），超过 100 条需收窄筛选条件。
5. 字段能力：`Calculated`/`Vertical` 字段不可筛选、排序；`MReference` 可排序，筛选仅经典 `condition` 模式支持；`TZ_FIELD` 元数据字段忌同时混配 `PT_BENAME` 与 `TRANSFORM_CODE`（会引发控件渲染与 Prompt 字段复用冲突）。
6. 转换值（Transform）红线：`searchList` 不会自动翻译 `transformCode`（返回原存储值，前端需由 `Transform`/`GridPlus` 或查码表映射）；`addObj`/`updateObj` 写入时不会自动校验值是否在枚举范围内；`/system/TZTransform/transform-list/...` 需登录态且无 `ORDER BY SORT`，单码表直查优先走 `/system/TZTransform/transform/{code}/{lang}`（直查 DB 且按 `SORT` 排序；2.10+ 语言码做等值匹配，常用 `zh-CN`/`en`/`zh-TW`）。

#### 写入红线（`updateObj` / `deleteObj`）
1. `updateObj` 原生支持 `i18nData` 且默认 `updateI18n: "Y"`：非默认语言下普通 `updateObj` 仅更新 `{TABLE}_I18N`、不改主表；需改主表时注意语言上下文或显式 `updateI18n`。
2. **禁止用 `updateByBeField` 做常规业务更新**（绕过乐观锁 `ModificationNumber`、BE Hook 与只读检查），仅用于多语言弹窗单字段翻译保存。
3. `deleteObj` 会按 Link 级联删除子 BE（`DEEP_DELETE`），删除前确认影响范围。

#### 数据集（Dataset）红线
1. `tzParams.dataset` 必传 **`TZ_DATASET.ID`（主键 ID）**而非名称 `NAME`，传名称在有数据集的 BE 上会报 `DATA_SET_NOT_MATCHING`。
2. 2.0 无 `PageName`/`PageZoneName` 请求省略或传 `dataset: ""` 会**静默跳过行级过滤**（返回全量，不会自动套默认数据集），业务列表/详情页须先经 `userDataset` 绑定合法 `DataSetID`。
3. 数据集仅拼入 `WHERE` 行过滤（按需激活 `JOIN`）与 `TZ_TABLE_DATASET.CODE == TZ_DATASET.NAME`（区分大小写）脱敏豁免，**不裁剪 `resultFld` 也不改写 `sort`**。
4. 写/删与 PT 行为：`updateObj`/`deleteObj`/批量改删/`upsert`/`importExcel` 均先按 `dataset` 预查可见行防越权；`addObj` 跳过校验，但 **`batchAddList` 未跳过校验**（传无效值报错）；`promptSearch` 强制用 `TZ_PT_DEF.DATASET_ID` 覆盖前端入参，回显传 `initValue: "true"` 自动剥离。
5. 缓存与避坑：新增/修改数据集后须**同时刷新 Dataset 与关联 BM 缓存**（单刷会报 `DATA_SET_NOT_MATCHING` 或残留旧规则）；`CUSTOMIZE` 的 `BASE_DS_ID` 忌指向 `ADMIN`/`CUSTOMIZESQL`（后端 NPE）。管理 BE 数据集定义与自动双刷缓存可使用 `ensure_datasets` / `delete_datasets`（不触碰角色授权，新建后仍须到角色管理勾选授权）。

---

## 2. 表格如何加载数据

### 2.1 `GridPlus`（BE 自动加载，推荐）
1. 确保 `isFinishGuide: true` 且 `alias` 为页面唯一非空字面量字符串。
2. 配置 `metaData`：
   - `beName`：目标业务实体名（为空时运行时仅显示占位符）；
   - `parentId`：子表场景下用 `JSExpression` 绑定父记录 ID；
   - `datasets` / `filterName` / `defaultQueryParams`：按需配置数据集、可配置查询或默认过滤条件。
3. 运行时 `GridPlus` 会自动请求 `searchList` 加载分页数据；外部脚本可通过 `context[alias]` 触发刷新或检索。

### 2.2 `ServiceData` + `IteratorContainer`（自定义接口 / 卡片列表）
1. `ServiceData` 调用自定义接口或 `searchList`，通过 `context.updateContext((draft) => { draft.items = list; })` 发布数组。
2. `IteratorContainer` 的 `iteratorData` 绑定 `return context.items || []`。
3. 模板子树内通过 `context.iterator.item` 与 `context.iterator.index` 读取当前项字段。

---

## 3. 表单如何加载详情（`Form` 三种路径）

### 3.1 路径 A：BE 自动加载详情（独立详情页 / 编辑页）
适用于表单直接绑定业务实体并自动拉取/提交的场景：
- 配置 `beName`（及子实体的 `parentBeName`）与 `BEResultFields`（需要回填的字段列表）。
- 将 `id` 配置为 `JSExpression` 从路由或上下文读取主键，例如：
  ```json
  {
    "_type": "JSExpression",
    "value": "return router?.searchParams?.get('id') || '';"
  }
  ```
- 子实体表单还需配置 `parentId`（`JSExpression` 绑定父记录 ID）。
- 挂载后或调用 `context[alias].toGet()` 时，表单自动请求 `searchObj/{id}` 并回填字段；提交时调用 `submitForm()`。

### 3.2 路径 B：`GridPlus` 列表行点击弹窗加载详情（CRUD 弹窗）
适用于列表页的新增/编辑弹窗：
1. 在 `GridPlus` 同级放置共享 `Dialog`，其内部放置 `Form -> FormItemContainer -> 字段控件`。
2. `Form` 配置好 `alias`、`beName`、`BEResultFields`（**不手写固定 `id`**）。
3. 将 `Dialog` 与 `Form` 的真实节点 ID 填入 `GridPlus.formDialogProperty`（`addDialogNodeId`、`addFormNodeId`、`updateDialogNodeId`、`updateFormNodeId`）。
4. 运行时点击表格行“编辑”按钮，`GridPlus` 会自动打开弹窗并将当前行 `Id` 注入 `Form` 加载详情。

### 3.3 路径 C：自定义接口 / 函数驱动回填（未绑定 BE 原型表单）
适用于提交到非标准接口或由 `ServiceData` 统一拉取多块数据的页面：
1. `Form` 保持 `type: "be"`，但**将 `beName`、`parentBeName`、`BEResultFields`、`id`、`parentId`、`dataset` 全部留空**（且不要调用 `toGet()` / `submitForm()`）。
2. 由 `ServiceData` 或按钮事件调用 `request(...)` 获取详情数据后，调用：
   - **Form 内部事件/子脚本**：`context.form.setFormFields(detailObj)`
   - **Form 外部脚本**：`context[formAlias].setFormFields(detailObj)`
3. 读取表单当前值：
   - **事件回调中**（`onChange` / `onClick` / `onConfirm`）：使用 `context.form.getFormFields()` 或 `context[formAlias].getFormFields()`；
   - **`JSExpression` 属性联动中**（`disabled` / `placeholder` / `text` / `visible` / `confirmDisabled`）：**读取响应式 `context.form?.data`（或 `context[formAlias]?.data`）**，避免在 `JSExpression` 中调用 `getFormFields()` 导致运行态不触发重算。
