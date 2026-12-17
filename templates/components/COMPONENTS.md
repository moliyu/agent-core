# Oasis 基础原子组件规范 (Design System Knowledge)

本文件是 Oasis 基础原子组件的核心知识库。AI Agent 在进行 UI 决策、选型和生成配置时应以本规范为准。

---

## 1. 核心组件目录与选型指南 (Selection Guide)

| 组件 | 角色 | 适用场景 | 嵌套能力 | 关键属性 |
| :--- | :--- | :--- | :--- | :--- |
| **`Container`** | 结构与布局 | 页面骨架、工具栏、卡片容器、内容排版 | **Canvas 容器**<br/>可包含任意子组件 | `display="flex"`, `flexDirection`, `gap`, `width`, `backgroundColor` |
| **`Text`** | 纯文本展示 | 页面标题、副标题、说明段落、辅助文字 | **纯叶子节点**<br/>无子组件 | `text`, `style: { fontSize, fontWeight, color }` |
| **`Tag`** | 状态与标签 | 审批状态、数据徽标、分类标签、可关闭胶囊 | **纯叶子节点**<br/>无子组件 | `content`, `tagColor="success/error/..."`, `isBorder` |
| **`Button`** | 交互触发 | 主行动点、次要取消、删除二次确认、行内跳转 | **纯叶子节点**<br/>无子组件 | `label`, `theme`, `variant`, `confirmType="popConfirm"` |
| **`Form`** | 表单容器 | 结构化数据录入、校验、BE 提交或函数驱动表单 | **Canvas 容器**<br/>可放 `FormItemContainer` 或 `Container` | `alias`, `beName`, `columns`, `layout`, `rules`, `events` |
| **`FormItemContainer`** | 表单分栏容器 | 简单 1~3 列等宽分栏容器（非唯一子容器） | **Canvas 容器**<br/>放字段控件或 `Container` | 无持久化 props（传 `{}`，严禁配置 `gap`） |
| **`GridPlus`** | 数据表格 | BE 列表展示、分页、排序、筛选、行内编辑、CRUD 操作 | **业务复合组件**<br/>通过 `formDialogProperty` 关联弹窗表单 | `alias`（必填）, `isFinishGuide=true`, `metaData.beName`, `columns`, `pagination` |
| **`Dialog`** | 模态弹窗 | 承载表单弹窗、确认提示、详情抽屉 | **Canvas 容器**<br/>可直接放 `Form` 等子组件 | `alias`, `headTitle`, `showButton`, `footerContent` |
| **`Input`** | 表单输入 | 文本、密码、多行文本、数字录入 | **纯叶子节点**<br/>放入 `FormItemContainer` 内 | `fieldName`, `displayName`, `type`, `required`, `maxLength` |
| **`Transform`** | 转换值选择 | 平台转换码（`transformCode`）字典下拉 | **纯叶子节点**<br/>放入 `FormItemContainer` 内 | `fieldName`, `displayName`, `transformCode`, `parentTransformValue` |
| **`Select`** | 静态下拉 | 固定枚举选项的单选/多选下拉 | **纯叶子节点**<br/>放入 `FormItemContainer` 内 | `fieldName`, `displayName`, `options`, `isMultiple` |
| **`DatetimePicker`** | 日期时间 | 日期、时间、年份选择或双字段日期范围 | **纯叶子节点**<br/>放入 `FormItemContainer` 内 | `type`, `fieldName`, `format`, `isRange` |
| **`CheckBox`** | 复选框 | 多选复选框组或单项开关复选框 | **纯叶子节点**<br/>放入 `FormItemContainer` 内 | `type`, `fieldName`, `options` |
| **`Icon`** | 图标展示 | 语义图标与图标化点击入口 | **纯叶子节点**<br/>无子组件 | `iconName` (`"pi.pi-..."` / `"antd...."`), `iconSize`, `iconColor` |
| **`IteratorContainer`** | 循环容器 | 用一份模板子树循环渲染列表数据 | **Canvas 容器**<br/>仅放一份模板子树 | `iteratorData`, `iteratorKey`, `iteratorVariableName` |
| **`ServiceData`** | 数据服务 | 挂载时执行自定义脚本或查询 BE 数据发布上下文 | **数据容器**<br/>可包裹页面子树 | `dataSourceType`, `customFunction`, `beName`, `resultField` |
| **`PageRoot`** | 页面根节点 | `ROOT` 节点，承载 `bmName`、`css`、`mock`、默认 BE 上下文与 `onLoad` 生命周期事件 | **唯一根节点**<br/>仅允许 `update`，不可插入 | `bmName`, `css`, `beName`, `enableValidFormStatus`, `events` (`onLoad`) |
| **`Prompt`** | 业务提示选择 | 业务 PT 资源弹窗/下拉选择，支持动态级联 | **纯叶子节点**<br/>放入 `FormItemContainer` 内 | `fieldName`, `promptName`, `type`, `config`, `remoteForm` |
| **`StepPlus`** | 流程步骤条 | 多步骤流程展示与分步内容切换 | **槽位容器**<br/>按索引对应 `Container` 槽位 | `alias`, `stepItems`, `direction`, `enableClick` |
| **`SingleUpload`** | 文件上传 | 单文件/多文件上传与业务字段绑定 | **纯叶子节点**<br/>放入 `FormItemContainer` 内 | `fieldName`, `mode`, `listType`, `events` |
| **`Switch`** | 切换开关 | 双值开关（如 `"Y"`/`"N"`），支持自定义文案图标 | **纯叶子节点**<br/>放入 `FormItemContainer` 内 | `fieldName`, `checkValue`, `noCheckValue`（无 `style`） |
| **`Radio`** | 单选框组 | 互斥单选或分段按钮组 | **纯叶子节点**<br/>放入 `FormItemContainer` 内 | `fieldName`, `options`, `optionType`, `buttonStyle` |
| **`Tab`** | 标签页 | 多内容区域切换标签页 | **槽位容器**<br/>每项对应 `Container` Linked Node | `alias`, `tabItem`, `tabType`, `defaultTabActiveKey` |
| **`Card`** | 信息卡片 | 独立内容卡片（自动生成标题/内容/底部等 5 区域） | **复合容器**<br/>先读真实子节点 ID 再更新 | `alias`, `data`, `displayTitle`, `collapsible` |
| **`Dropdown`** | 下拉菜单 | 菜单项触发下拉（带 Trigger/Item 插槽） | **插槽容器**<br/>`DropdownTriggerSlot` / `ItemSlot` | `menuItems`, `trigger`, `placement`, `events` |
| **`Collapse`** | 折叠面板 | 详情页多区块表单分组（可展开/收起） | **槽位容器**<br/>每项对应 `Container` Linked Node | `alias`, `collapseItem`, `defaultActiveKey`, `accordion` |
| **`StateModel`** | 状态模型 | 业务记录状态展示与流转操作 | **纯叶子节点**<br/>无子组件 | `alias`, `beName`, `id`, `displayType`, `isAfterRefreshPage` |
| **`Step`** | 阶段进度条 | 详情页顶部阶段进度展示（区别于带内容槽的 `StepPlus`） | **纯叶子节点**<br/>常包裹在 `ServiceData` 内 | `alias`, `stepItems`, `labelPlacement`, `isPercent` |
| **`Timeline`** | 时间线 | 跟进记录、变更日志等按时间轴展示 | **循环模板容器**<br/>子节点为单条模板（`context.item.data`） | `alias`, `dataSourceType`, `mode`, `onDataInitial`, `beName` |
| **`Grid`** | 经典表格 | 存量项目中的旧版数据表格（新配置优先 `GridPlus`） | **业务复合组件**<br/>通过 `formDialogProperty` 关联弹窗 | `dataConfig`, `gridColumns`, `tableGlobalStyle`, `paginationConfig` |
| **`Drawer`** | 抽屉面板 | 列表页侧滑详情预览、侧边表单、代码/文档预览 | **槽位容器**<br/>`DrawerExtra` / 内容区 / `DrawerFooter` | `alias`, `title`, `width`, `placement`, `showButton` |
| **`Descriptions`** | 描述列表 | 详情页只读摘要信息块（标签-值多列网格） | **纯叶子节点**<br/>无子组件 | `title`, `column`, `bordered`, `descriptionsItem` |
| **`CodeEditor`** | 代码编辑器 | 脚本/SQL 录入或只读代码片段展示（Monaco） | **纯叶子节点**<br/>表单内或独立展示 | `fieldName`, `language`, `theme`, `readOnly`, `defaultValue` |
| **`ColorPicker`** | 颜色选择器 | 主题色、标签色、流程阶段色配置 | **纯叶子节点**<br/>放入 `FormItemContainer` 内 | `fieldName`, `format`, `defaultValue`, `showColorText` |
| **`DetailsPageContainer`** | 详情页框架 | 三段式详情页（Head/Content/Footer）与上一条/下一条翻页 | **槽位容器**<br/>先读 Head/Content/Footer 真实 ID | `enablePage`, `displayHead`, `displayFoot` |
| **`FileUpload`** | 多文件上传 | 表单多附件/图片墙上传（数组模型） | **纯叶子节点**<br/>放入 `FormItemContainer` 内 | `fieldName`, `listType`, `maxCount`, `ruleCode`, `typeCode` |
| **`Image`** | 图片展示 | 头像、缩略图、附件图片预览（支持 `fileId`/`url`） | **纯叶子节点**<br/>无子组件 | `source`, `imageStyle`, `preview`, `lazyLoad` |
| **`Transfer`** | 穿梭框 | 左右双栏穿梭选择与批量移动 | **业务复合组件**<br/>无子组件 | `leftResource`, `rightResource`, `addRightDataSource`, `removeRightDataSource` |
| **`Tree`** | 树形控件 | 左树右表、组织架构树、多选/拖拽树 | **纯叶子节点**<br/>无子组件 | `alias`, `metaData.beName`, `treeFieldNames`, `treeConfig` |
| **`TreeSelect`** | 树选择器 | 表单内单选/多选层级树节点 | **纯叶子节点**<br/>放入 `FormItemContainer` 内 | `fieldName`, `treeData`, `isMultiple`, `isOnlyLeafNode` |
| **`AutoComplete`** | 自动完成 | 支持静态、自定义函数或 BE 异步检索的输入框 | **槽位/叶子控件**<br/>开启自定义模板时读写 `AutoCompleteOptionSlot` | `fieldName`, `dataSourceType`, `customFunction`, `beName` |
| **`Pagination`** | 分页导航 | 配合 `IteratorContainer` 或自定义列表的受控/非受控分页 | **纯叶子节点**<br/>无子组件 | `mode`, `current`, `total`, `pageSize`, `events` |
| **`Progress`** | 进度条 | 线性或环形完成度展示 | **纯叶子节点**<br/>无子组件 | `value`, `variant`, `color`, `showValueLabel` |
| **`SliderInput`** | 滑块输入 | 表单内单值或区间数值滑块输入 | **纯叶子节点**<br/>放入 `FormItemContainer` 内 | `fieldName`, `range`, `min`, `max`, `step`, `quickInput` |
| **`SegmentedBar`** | 分段比例条 | 多阶段/多分类占比可视化进度条 | **纯叶子节点**<br/>无子组件 | `items`, `mode`, `height`, `showTooltip` |
| **`Carousel`** | 轮播图 | 横幅图片/内容轮播展示 | **纯叶子节点**<br/>无子组件 | `carouselItem`, `autoplay`, `arrows`, `dots` |
| **`QrCode`** | 二维码 | 动态生成可下载二维码 | **纯叶子节点**<br/>无子组件 | `alias`, `value`, `size`, `status`, `errorLevel` |
| **`Iframe`** | 内嵌网页 | 嵌入外部页面（带白名单、Sandbox 与工具栏） | **纯叶子节点**<br/>无子组件 | `src`, `height`, `allowedDomains`, `sandbox`, `showFullscreen` |
| **`ButtonGroups`** | 按钮组 | 水平/垂直一组关联按钮（可绑定表单提交/重置） | **纯叶子节点**<br/>数组配置按钮项 | `buttonGroups`, `direction`, `size` |
| **`Table`** | 基础表格 | 静态/轻量可编辑表格（BE 列表优先 `GridPlus`） | **纯叶子节点**<br/>无子组件 | `alias`, `dataSource`, `rowKey`, `tableHead`, `isSummary` |
| **`SubForm`** | 子表单 | 表单内重复子记录集合（主从表从表录入） | **循环模板容器**<br/>运行时生成 `SubFormItem` | `alias`, `metaData.beName`, `title` |
| **`SubFormItem`** | 子表单单项 | `SubForm` 单条记录的运行时模板区域 | **运行时模板节点**<br/>读取 `context.subFormItem` | 无持久化 props（传 `{}`） |
| **`MultipleUpload`** | 多文件上传 | 兼容旧版/自动保存关联子表的多附件上传 | **纯叶子节点**<br/>放入 `FormItemContainer` 内 | `fieldName`, `mode`, `autoSave`, `fileBeName`, `maxCount` |
| **`Tinymce`** | 富文本编辑 | 公告、邮件正文、富文本描述录入 | **纯叶子节点**<br/>放入 `FormItemContainer` 内 | `fieldName`, `minHeight`, `readOnly`, `events` |
| **`IconSelector`** | 图标选择器 | 表单内选择 `antd.` / `pi.` / `svg.` 图标值 | **纯叶子节点**<br/>放入 `FormItemContainer` 内 | `fieldName`, `allowClear`, `defaultValue` |
| **`VariableSelector`** | 变量选择器 | 从层级变量元数据树中单选/多选变量 | **纯叶子节点**<br/>放入 `FormItemContainer` 内 | `fieldName`, `dataMetas`, `isMultiple`, `isOnlyLeafNode` |
| **`SearchParamsConstructor`** | 查询构造器 | 按钮弹窗或平铺式业务查询条件构造 | **纯叶子节点**<br/>无子组件 | `alias`, `displayMode`, `beName`, `filterName`, `condition` |
| **`AndOrComponent`** | 与/或条件 | 客群/规则引擎的与/或条件树编辑器 | **纯叶子节点**<br/>无子组件 | `alias`, `mode`, `customFunction` |
| **`BeConditionBuilder`** | 业务条件树 | BE 字段或自定义 `tableFields` 的可视化条件树 | **Canvas 容器**<br/>无固定静态子节点 | `alias`, `displayType`, `beName`, `tableFields`, `events` |
| **`TreeView`** | 树形卡片视图 | 组织架构/股权穿透等可展开卡片树 | **模板容器**<br/>先读实时 `linkedNodes` 模板 | `alias`, `itemKey`, `data`, `hasChildren`, `events` |
| **`DynamicComponent`** | 动态组件 | 按 `componentName` 动态加载远程组件子树 | **动态容器**<br/>先读实时树节点再改内容 | `componentName`, `visible`, `style` |
| **`FusionPage`** | 融合页面 | 融合模型卡片与底部操作区的页面容器 | **槽位容器**<br/>先读实时子节点再改内容 | `visible`, `hidden` |
| **`ChartPlus`** | 多维图表 | 柱状/折线/饼图等多维统计图表与工具栏 | **纯叶子节点**<br/>无子组件 | `supportExport`, `dimensions`, `statistics`, `chartRenders` |
| **`ChartLinkage`** | 图表联动 | 多图表间的数据联动与准星样式配置 | **纯叶子节点**<br/>无子组件 | `height`, `dimensions`, `linkageConfig` |
| **`LineChart`** | 折线图 | 类别/时间趋势折线与面积堆叠图 | **纯叶子节点**<br/>无子组件 | `data`, `stack`, `legendConfig`, `xAxisConfig`, `yAxisConfig` |
| **`RadarChart`** | 雷达图 | 多维能力/指标对比雷达图 | **纯叶子节点**<br/>无子组件 | `indicators`, `series`, `radarShape`, `events` |
| **`SankeyChart`** | 桑基图 | 节点之间带数值的流向关系图 | **纯叶子节点**<br/>无子组件 | `data`, `nodesConfig`, `linksConfig` |
| **`RelationGraph`** | 关系图谱 | 企业/人物等实体关系网络图 | **模板容器**<br/>内部含 `RelationGraphItemComponent` | `data` (`nodes`, `edges`, `rootId`), `events` |
| **`RelationGraphItemComponent`** | 关系节点模板 | `RelationGraph` 单个节点的展示模板 | **模板子节点**<br/>在 `RelationGraph` 内配置 | `itemColor`, `itemType`, `iconName`, `itemSize` |
| **`GraphPath`** | 转化路径图 | 带时间/转化率轴的路径与流失分析图 | **纯叶子节点**<br/>无子组件 | `data`, `xType`, `yType`, `branchCollapsible`, `events` |
| **`DashboardDesign`** | 仪表盘设计器 | 可拖拽网格布局与面板设计画布 | **动态容器**<br/>先读实时 `LayoutRenderItem` | `alias`, `mode`, `layouts`, `availableTemplates` |
| **`ApprovalFlow`** | 审批流 | 审批流程状态、表单内容与审批操作 | **槽位容器**<br/>先读 `ApprovalFlowContent` | `alias`, `approvalFlowId`, `flowInstanceId`, `events` |
| **`WorkFlow`** | 工作流画布 | LogicFlow 可交互流程图设计画布 | **Canvas 容器**<br/>内部可含 `WorkflowPanel` | `alias`, `readOnly`, `toolbarEnabled`, `events` |
| **`WorkflowPanel`** | 工作流侧栏 | `WorkFlow` 侧边栏容器 | **Canvas 容器**<br/>放侧栏子节点 | `width`, `minHeight`, `style` |
| **`PipelineV2`** | 商机看板 V2 | 可分页、虚拟滚动的阶段与商机看板 | **模板容器**<br/>先读实时阶段/任务模板 | `alias`, `stages`, `stageKey`, `taskKey`, `enableVirtualScroll` |
| **`PipelineKanban`** | 拖拽阶段看板 | 支持跨阶段拖拽移动任务的看板 | **模板容器**<br/>先读实时阶段/任务模板 | `stages`, `direction`, `enableDrag`, `tasksFieldName` |
| **`EventCalendar`** | 日程日历 | 月/周/日/列表及迷你月视图日程组件 | **条件模板容器**<br/>按视图读取 `linkedNodes` | `alias`, `displayMode`, `calendarEvents`, `draggable` |
| **`AssignmentBoard`** | 资源分配看板 | 容器-项目一对一/一对多拖拽分配看板 | **模板容器**<br/>先读 `main-content` 等默认模板 | `alias`, `mode`, `containers`, `items`, `relations` |
| **`SchedulingWorkbench`** | 排班工作台 | 资源时间轴排班与热力图占用工作台 | **条件模板容器**<br/>启用 Tooltip 时读 `linkedNodes` | `alias`, `mode`, `resources`, `entities`, `commitMode` |
| **`BusinessConfigurator`** | 业务配置器 | 业务组件/表单设计器画布 | **纯叶子节点**<br/>无子组件 | `studioHeaderConfig`, `defaultCanvasJson`, `studioEvents` |
| **`BusinessRenderer`** | 业务渲染器 | 渲染业务配置器产物（编辑/预览/只读） | **纯叶子节点**<br/>无子组件 | `viewMode`, `defaultCanvasJson`, `saveEnabled` |
| **`CustomerJourneySearch`** | 客户旅程搜索 | 客户旅程条件检索与回调弹窗 | **纯叶子节点**<br/>无子组件 | `alias`, `searchItem`, `searchFunction`, `resetFunction` |
| **`CustomerJourneyStage`** | 客户旅程阶段 | 客户旅程阶段列表与左右关联展示 | **纯叶子节点**<br/>无子组件 | `left`, `right`, `stages` |
| **`ModelCanvasCard`** | 模型画布卡片 | 模型卡片的 `header` 与 `body` 模板 | **槽位容器**<br/>先读 `header`/`body` 真实 ID | `visible`, `hidden` |
| **`ModelListItemCard`** | 模型列表卡片 | 模型列表项的 `header` 与 `body` 模板 | **槽位容器**<br/>先读 `header`/`body` 真实 ID | `header`, `visible`, `hidden` |
| **`ModelResultFusion`** | 模型结果融合 | 多模型结果融合卡片与计算区 | **槽位容器**<br/>先读模型卡片与融合区 ID | `alias`, `itemKey`, `modelList`, `nodeList` |
| **`InnerModelCard`** | 内部模型卡片 | 模型结果区中的内部卡片容器 | **Canvas 容器**<br/>放置模型内容 | `width`, `visible`, `hidden` |
| **`SchemaBinding`** | Schema 绑定 | 目标 Schema 与源 ContextShape 映射编辑器 | **纯叶子节点**<br/>无子组件 | `alias`, `mode`, `schema`, `contextShape`, `defaultValue` |
| **`SchemaDefinition`** | Schema 定义 | JSON Schema 可视化编辑器 | **纯叶子节点**<br/>无子组件 | `alias`, `defaultValue` |
| **`StructureBuilder`** | 结构化行编辑 | 可展开树形/表格行数据编辑器 | **纯叶子节点**<br/>无子组件 | `alias`, `mode`, `rowKey`, `columns`, `action` |
| **`RecursiveContainer`** | 递归容器 | 按层级数据与模板递归渲染嵌套内容 | **槽位容器**<br/>先读 `RecursiveContainerTemplate` | `alias`, `data`, `itemKey`, `childrenField`, `templates` |
| **`StreamContentRender`** | 流式内容渲染 | AI/SSE 流式 Markdown 与代码块渲染 | **纯叶子节点**<br/>无子组件 | `alias`, `mode`, `copy`, `identifyCodeBlock`, `printEffect` |
| **`LoginForm`** | 登录面板 | 封装宿主账密/验证码/SSO 的登录表单 | **纯叶子节点**<br/>认证由宿主管理 | `size`, `customHeight`, `customGap`, `style` |
| **`ExportProgressDialog`** | 导出进度弹窗 | 轮询后台导出任务进度的弹窗 | **纯叶子节点**<br/>无子组件 | `alias`, `title`, `interval` |
| **`BatchSaveButton`** | 批量保存按钮 | 带 `beforeToSubmit` 校验钩子的批量保存 | **纯叶子节点**<br/>无子组件 | `label`, `theme`, `variant`, `events` |
| **`IssueFeedback`** | 问题反馈卡片 | 带优先级、描述和附件的问题反馈卡片 | **纯叶子节点**<br/>无子组件 | `priority`, `title`, `description`, `attachments` |
| **`ApprovalFlowContent`** | 审批流内容区 | `ApprovalFlow` 承载表单或自定义内容的区域 | **内部槽位节点**<br/>位于 `ApprovalFlow` 内 | `visible`, `hidden`, `style` |
| **`ApprovalFlowSlotContainer`** | 审批流槽位容器 | `ApprovalFlow` 中承载指定槽位或字段的容器 | **内部槽位节点**<br/>位于 `ApprovalFlow` 内 | `slotConfig`, `areaCode`, `fieldName` |
| **`AssignmentBoardContainerTemplate`** | 分配看板容器模板 | `AssignmentBoard` 单个容器卡片模板 | **内部模板节点**<br/>位于 `container` 槽内 | `width`, `height`, `events` (`onContainerClick`) |
| **`AssignmentBoardEmptyState`** | 分配看板空状态 | `AssignmentBoardItemList` 无关联项时的空状态 | **内部模板节点**<br/>位于 `ItemList` 内 | `width`, `height`, `visible`, `hidden` |
| **`AssignmentBoardItemList`** | 分配看板项目列表 | 承载 `ItemTemplate` 与 `EmptyState` 的列表区 | **内部模板容器**<br/>最多含 2 个模板子节点 | `width`, `height`, `visible`, `hidden` |
| **`AssignmentBoardItemTemplate`** | 分配看板项目模板 | `AssignmentBoardItemList` 单个关联项目模板 | **内部模板节点**<br/>位于 `ItemList` 内 | `width`, `height`, `events` (`onItemClick`) |
| **`AutoCompleteOptionSlot`** | 自动补全选项槽 | `AutoComplete` 自定义选项模板 | **内部槽位节点**<br/>无持久化属性 | - |
| **`DetailsPageContainerHead`** | 详情页头部区 | `DetailsPageContainer` 头部与导航区域 | **内部槽位节点**<br/>位于详情页容器内 | `visible`, `hidden`, `style` |
| **`DetailsPageContainerContent`** | 详情页主体区 | `DetailsPageContainer` 主体内容区域 | **内部槽位节点**<br/>位于详情页容器内 | `visible`, `hidden`, `style` |
| **`DetailsPageContainerFooter`** | 详情页底部区 | `DetailsPageContainer` 底部内容与操作区 | **内部槽位节点**<br/>位于详情页容器内 | `visible`, `hidden`, `style` |
| **`DrawerExtra`** | 抽屉额外操作区 | `Drawer` 标题旁的额外内容区域 | **内部槽位节点**<br/>位于 `Drawer` 内 | `visible`, `hidden`, `style` |
| **`DrawerFooter`** | 抽屉底部操作区 | `Drawer` 底部的操作内容区域 | **内部槽位节点**<br/>位于 `Drawer` 内 | `visible`, `hidden`, `style` |
| **`DropdownItemSlot`** | 下拉选项模板槽 | `Dropdown` 单个选项的自定义模板区域 | **内部槽位节点**<br/>无持久化属性 | - |
| **`DropdownTriggerSlot`** | 下拉触发器槽 | `Dropdown` 触发器的自定义内容区域 | **内部槽位节点**<br/>无持久化属性 | - |
| **`EntityTooltipTemplate`** | 实体提示模板 | `SchedulingWorkbench` 实体 Tooltip 模板 | **内部模板节点**<br/>自动创建 `content` | `visible`, `hidden` |
| **`EventTooltipTemplate`** | 日历事件提示模板 | `EventCalendar` 事件 Tooltip 模板 | **内部模板节点**<br/>自动创建 `content` | `visible`, `hidden` |
| **`MiniMonthPanelTemplate`** | 迷你月历模板 | `EventCalendar` 迷你月历面板模板 | **内部模板节点**<br/>自动创建 `content` | `visible`, `hidden` |
| **`LayoutRenderItem`** | 动态布局渲染项 | `DashboardDesign` 动态布局面板渲染项容器 | **内部模板节点**<br/>无持久化属性 | - |
| **`LeftFillContainer`** | 左侧填充容器 | 填充布局左侧可用空间的容器 | **内部布局容器**<br/>用于分栏布局 | `visible`, `hidden`, `style` |
| **`LeftSimpleContainer`** | 固定宽度左容器 | 具有固定宽度配置的简单左侧容器 | **内部布局容器**<br/>用于分栏布局 | `width`, `visible`, `hidden`, `style` |
| **`RightSimpleContainer`** | 固定宽度右容器 | 具有固定宽度配置的简单右侧容器 | **内部布局容器**<br/>用于分栏布局 | `visible`, `hidden`, `style` |
| **`PipelineContainer`** | 流程看板容器 | 流程看板的整体容器和布局区域 | **内部布局容器**<br/>位于看板内 | `heightType`, `height`, `events` |
| **`PipelineItem`** | 流程阶段模板 | `PipelineV2` 生成的阶段模板节点 | **内部模板节点**<br/>含折叠头与任务模板 | `themeColor`, `collapsedTitle` |
| **`PipelineIteratorItem`** | 流程迭代模板项 | `PipelineKanban` 阶段或任务的迭代模板实例 | **内部模板节点**<br/>无持久化属性 | - |
| **`PipelineStageContainer`** | 流程阶段列容器 | 流程看板中单个阶段列的布局容器 | **内部布局容器**<br/>位于阶段模板内 | `widthType`, `width`, `heightType`, `height` |
| **`PipelineStagesIteratorContainer`** | 流程阶段迭代容器 | 按阶段数据迭代渲染阶段模板的容器 | **内部迭代容器**<br/>位于 `PipelineKanban` 内 | `visible`, `hidden` |
| **`PipelineTaskNode`** | 流程任务卡片容器 | `PipelineV2` 阶段任务模板中的 Canvas 容器 | **内部模板节点**<br/>位于 `PipelineItem` 内 | `backgroundColor`, `borderColor` |
| **`PipelineTasksIteratorContainer`** | 流程任务迭代容器 | 按当前阶段任务数据迭代渲染任务模板 | **内部迭代容器**<br/>位于阶段模板内 | `iteratorVariableName`, `indexVariableName` |
| **`RecursiveContainerSlot`** | 递归容器插槽 | `RecursiveContainerTemplate` 自定义内容槽 | **内部槽位节点**<br/>位于模板内 | `visible`, `hidden`, `style` |
| **`RecursiveContainerTemplate`** | 递归容器模板 | `RecursiveContainer` 层级记录渲染模板 | **内部模板节点**<br/>可读取 `context.item` | `templateName`, `visible`, `hidden` |
| **`TimelineItem`** | 时间线节点模板 | `Timeline` 时间线中单条记录的展示模板 | **内部模板节点**<br/>位于 `Timeline` 内 | `visible`, `hidden` |
| **`WorkflowBuiltinNode`** | 工作流内置节点 | 定义可拖入 `WorkFlow` 的内置图标节点 | **内部定义节点**<br/>位于工作流面板内 | `panelLabel`, `type`, `iconName`, `rules` |
| **`WorkflowReactNode`** | 工作流自定义节点 | 定义使用 Craft 模板渲染的自定义节点 | **内部定义节点**<br/>位于工作流面板内 | `panelLabel`, `width`, `height`, `rules` |

---

## 2. 嵌套与布局规则 (Nesting & Layout Rules)

1. **容器唯一性原则**：
   * 只有 `Container` 是布局容器。`Text`、`Tag`、`Button` 均为叶子节点，**绝不能向 Text/Tag/Button 中添加子组件**。
2. **水平排版规范**：
   * 凡是将文字与标签、多个按钮水平并排摆放的场景，必须用 `Container` 包裹，并设置：
     ```json
     {
       "display": "flex",
       "flexDirection": "row",
       "flexAlignItems": "center",
       "gap": "8px"
     }
     ```
3. **两端对齐规范 (Toolbar)**：
   * 典型的“左侧标题/状态，右侧操作按钮”工具栏，父容器设置：
     ```json
     {
       "display": "flex",
       "flexDirection": "row",
       "flexJustifyContent": "space-between",
       "flexAlignItems": "center",
       "flexRatio": 0,
       "widthType": "fixed",
       "width": "100%"
     }
     ```
4. **⚠️ `Container` 默认 `flexRatio: 1` 陷阱（极其重要）**：
   * `Container` 运行时默认 `flexRatio: 1`（会向 DOM 注入 `style.flex = 1`）。
   * **纵向父容器 (`flexDirection: "column"`)**：头部栏、工具栏、列表行、普通卡片等只需包裹自身高度的子 `Container`，**必须显式设置 `flexRatio: 0`**，否则会与兄弟容器均分高度或被纵向拉伸。
   * **横向父容器 (`flexDirection: "row"`)**：图标容器、按钮组、标签组、右侧状态列等固定/自适应宽度的子 `Container`，**必须显式设置 `flexRatio: 0`**；仅需要占满剩余宽度的主内容区保留 `flexRatio: 1`（或按比例设为 `2`/`3`）。
   * **固定宽高生效条件**：`width` / `height` 仅分别在 `widthType: "fixed"` / `heightType: "fixed"` 时生效；`auto` 模式下请使用 `minWidth`/`maxWidth`/`minHeight`/`maxHeight` 或 `style`。
5. **⚠️ 可选属性严禁传 `null`（避免“该值不能为 null”校验报错）**：
   * IDE 属性面板对所有表单控件（`Input` / `InputNumber`、`Select`、`Transform`、`AutoComplete`、`TreeSelect`、`DatetimePicker`、`Prompt`、`CheckBox`、`Radio`、`Switch`、`SliderInput`、`SingleUpload`、`MultipleUpload`、`FileUpload`、`CodeEditor`、`ColorPicker`、`IconSelector`、`Tinymce`、`VariableSelector` 等）的 `defaultValue`、`placeholder`、`labelWidth`、`min`、`max` 等基础属性均做非 `null` 校验。
   * 无默认值或不需要某项配置时，**直接省略该字段（或按需传空字符串 `""`）**，**严禁传入 `null`**。

---

## 3. 经典业务场景拼装菜谱 (Recipes)

### 场景 A：标准页面顶栏 (Page Header)
* **结构树**：
  * `Container (id: header_container, 两端对齐)`
    * `Container (id: title_group, 水平靠左对齐, gap: 12px)`
      * `Text (id: title_text, "订单详情 #20261124", 20px 加粗)`
      * `Tag (id: status_tag, "进行中", tagColor: "processing")`
    * `Container (id: action_group, 水平靠右对齐, gap: 8px)`
      * `Button (id: cancel_btn, label: "返回列表", variant: "outlined")`
      * `Button (id: pay_btn, label: "立即支付", theme: "primary")`

---

## 4. 关键排坑要点：Container 的默认 `flexRatio: 1` 行为

Oasis 中 `Container` 的 `flexRatio` 默认值为 `1`（相当于 CSS `flex: 1 1 0%` 或 `flex-grow: 1`）。在编写排版时必须注意以下 3 种典型场景：

1. **两端对齐顶栏中的右侧操作区**：
   - **问题**：若左右两容器都默认 `flexRatio: 1`，两边各占 50% 宽度，右侧按钮组会被强行拉伸或无法自然靠右紧凑排列。
   - **规范**：右侧操作栏 Container 必须显式指定 `flexRatio: 0` 和 `widthType: "auto"`。
2. **纵向卡片内部的行容器**：
   - **问题**：在 `flexDirection: "column"` 的卡片中，内部嵌套的多个行 Container 若为 `flexRatio: 1`，会在纵向主轴上等分卡片高度，导致元素上下之间被撑出过大空白。
   - **规范**：卡片内部的文本行、数值行等包裹容器应显式设置 `flexRatio: 0`。
3. **流式网格/卡片列表 (flexWrap="wrap")**：
   - **问题**：若设置了 3 列卡片（如 `width: "calc((100% - 24px) / 3)"`），当总卡片数不能被 3 整除时，最后一行的卡片会因为 `flexRatio: 1` 自动拉伸铺满剩余宽度。
   - **规范**：希望保持固定/等宽卡片时，卡片必须显式指定 `flexRatio: 0`。
4. **纵向容器 (`flexDirection: "column"`) 的默认 `flexAlignItems: "center"` 收缩问题**：
   - **问题**：Oasis `Container` 默认 `flexJustifyContent: "center"`、`flexAlignItems: "center"`。在纵向容器内放置未显式声明 `width: "100%"` 的组件（如 `Collapse`、`Step`、`Tab`、`GridPlus`、`Form`）时，它们会居中并收缩为内容宽度，无法铺满整行。
   - **规范**：纵向页面骨架容器务必设置 `flexJustifyContent: "flex-start"`、`flexAlignItems: "flex-start"`，并在 `style` 中补充 `alignItems: "stretch"`（参考 `containerPresets.verticalStack`）。
5. **CSS Grid / `stretch` 容器中的 `Tag` 胶囊宽度被拉满问题**：
   - **问题**：当 `Tag` 直接作为 CSS Grid 行容器或 `alignItems: "stretch"` 纵向容器的子元素时，会被默认拉伸到整列/整行宽度。
   - **规范**：为 `Tag` 显式设置 `style: { width: "fit-content", justifySelf: "start", alignSelf: "flex-start" }`（参考 `tagPresets`），或用 `flexRatio: 0` 的 `Container` 包裹。

### 场景 B：指标统计卡片 (Stat Card)
* **结构树**：
  * `Container (id: stat_card, 垂直排列, 白色背景, 带圆角与内边距)`
    * `Text (id: stat_label, "本月成交总额", 12px 灰色次级文本)`
    * `Container (id: value_row, 水平排列, 对齐底端, gap: 8px)`
      * `Text (id: stat_val, "¥ 128,450.00", 24px 加粗深色)`
      * `Tag (id: growth_tag, "+15.2%", tagColor: "success")`
    * `Text (id: stat_desc, "较上月同期增长 3,200 元", 12px 灰色)`

### 场景 C：危险操作按钮 (带 PopConfirm 二次确认)
* 避免直接执行敏感操作：
  ```json
  {
    "label": "彻底删除",
    "theme": "danger",
    "variant": "solid",
    "confirmType": "popConfirm",
    "confirmTitle": "此操作将永久删除该资源且不可逆，确认继续？",
    "confirmPlacement": "top"
  }
  ```

---

## 5. 复杂业务组件规范：`Form` 与 `GridPlus`

### 5.1 Form 表单的双路径布局与绑定规范
1. **结构树规则**：`Form` 下面**并非只能放 `FormItemContainer`**（`FormItemContainer` 本身无任何可配置 props，传入 `{}`）。
2. **两种字段区排版路径**：
   - **简单等宽分栏**：`Form.columns` 设为 `"1"` / `"2"` / `"3"`，字段控件直接放在 `FormItemContainer` 下，运行时自动按 `repeat(columns, minmax(0, 1fr))` 均分。
   - **复杂/灵活布局（含 `gap`、分组、跨列、多区块）**：**可以直接在 `Form` 下放 `Container`**（或在 `FormItemContainer` 下放 `Container`），通过 `Container.style` 配置 Flex/Grid 与 `gap`，再把字段控件放入该 `Container`。两条路径下的字段都能正常继承 `Form` 的 `labelWidth`、校验与提交行为。
3. **BE 绑定 vs 未绑定原型表单**：
   - **未绑定/函数驱动表单**：保持 `type: "be"` 且将 `beName`、`parentBeName` 留空，**严禁**配置 `BEResultFields`、`id`、`parentId`、`dataset`，也不要调用内置 `toGet()` / `submitForm()`；统一通过 `context.form.setFormFields` / `getFormFields` 或 `context[alias]` 读写。
   - **BE 绑定表单**：仅在 BM/BE 已确认后配置 `beName`、`BEResultFields` 与业务 `rules`。

### 5.2 GridPlus 数据表格关键不变量
1. **三大必填/不变量**：
   - `alias` 必须是非空、页面唯一的字面量字符串（**禁止**用 `JSExpression`）；
   - `isFinishGuide` 必须为 `true`；
   - `metaData.beName` 为空时运行时只渲染占位符 `<Placeholder content="表格" />`。
2. **列与标签规范**：
   - 缺失 BE 字段类型时 `type` 回退为 `"Varchar"`（不能填 `"string"`）；
   - 新配置标签列使用 `cellRender: "tag"` 并保持 `format: "none"`（不要用已废弃的 `format: "tag"`）。
3. **事件格式区分**：
   - `columns[].events` 与 `inlineEditing.events` 是**数组**：`[{ trigger, code }]`；
   - `globalOperationConfig.buttons[].event`、`rowOperationConfig.buttons[].event` 与 `customerProperty.events` 是**包装对象**：`{ id, events: [{ trigger, code }] }`；内置 `add`/`update`/`delete` 无自定义逻辑时直接省略 `event`。
4. **快捷筛选（`customerProperty.quickFilterFields`）**：
   - 位于 `customerProperty` 分组，独立于 `enableInlineGlobalFilter`（未开启高级搜索也可生效），类型为 `GridPlusFilter[]`（不支持变量表达式）；
   - 单文本字段（`controlType: "string"` 且非 `IN`/`NOT_IN`）原位 `<Input>` 直输，多字段或单非文本字段弹 Popover 浮层；与高级搜索完全解耦、互不回显、以最后一次搜索为准。
5. **多字段排序（`customerProperty.enableMultiSort`，默认 `false`）**：
   - 默认关闭：点击列排序仅当前列生效并覆盖 `defaultQueryParams` 初始排序与其他列排序，取消排序请求 `sort: {}`；开启后多字段累加排序；首次加载仍应用 `defaultQueryParams` 初始排序；
   - 值必须为布尔字面量（不支持变量表达式）；运行时 `GridPlusContext` 透出 `enableMultiSort`。
6. **导出字段白名单（`exportFields`）**：
   - 在 `globalOperationConfig.buttons` 中开启 `operationType: "export"` 即可启用统一导出字段选择器（勾选、拖拽排序、偏好记忆、审核导出紧凑双栏布局）；
   - 通过顶层属性 `exportFields`（`ExportFieldConfig[]`，不支持变量表达式）显式声明允许导出的字段白名单（不再自动放开全部 BE 字段）：未配置时默认仅允许导出当前表格列；已配置时服务端导出（查询后 / 已勾选 / 审核导出）严格仅展示并允许导出白名单内字段（表格列排前默认勾选，非表格列含 `Calculated`/`MReference` 排后默认不勾选；无交集兜底全选白名单字段）。

### 5.3 `Dialog` / `Drawer` 弹窗与抽屉设计态规范
* **标题与底部按钮字段**：`Dialog` 标题使用 `headTitle`（不是 `title`）；底部按钮使用 `footer: true` + `footerContent: [...]`（提交表单用 `buttonBehavior: "submit"` + `formAlias`，关闭弹窗用 `buttonBehavior: "cancel"` + `isCloseDialog: true`）。`Drawer` 则使用 `title` 及自动生成的 `DrawerExtra` / `DrawerFooter` Linked Node。
* **IDE 设计态不会直接唤起弹窗/抽屉**：在 IDE 配置器中直接点击 `GridPlus` 新建/编辑按钮或普通业务 `Button` 不会弹出关联的 `Dialog` / `Drawer`。配置完 `Dialog` / `Drawer` 后，**严禁**点击画布触发按钮或调用 `click_ui_element` 试图唤起/验证打开；往内部添加 `Form` 等组件时直接通过 `edit_ui_tree` 插入节点即可。
* 由 `GridPlus` 或业务按钮通过 `context[alias].onOpenDialog()` / `onShowDrawer()` 唤起时，保持 `Dialog` / `Drawer` 自身 `showButton: true` 并设 `visible: false`（设计态可点自带按钮弹出编辑，运行态隐藏）。
* **弹窗/抽屉内垂直表单 (`layout: "vertical"`) 的宽度规范**：`Form` 默认 `labelWidth: "6span"`（缺省也会回退为 `"6span"`），会注入 `wrapperCol: { span: 18 }`（`ant-col-18`），导致垂直布局下表单控件宽度只有 75%、右侧留出 25% 空白。在 `Dialog` / `Drawer` 中使用 `layout: "vertical"` 的 `Form` 时，**必须显式设置 `labelWidth: "auto"`**（参考 `formPresets.verticalDrawerForm`）。

---

## 6. 实站沉淀：企业级 CRM 页面典型架构菜谱 (CRM Recipes)

以下两类结构沉淀自真实线上业务页面（如「个人客户线索管理」「个人客户线索详情」）：

### 6.1 企业级列表管理页（List Management Page）
* **典型结构树**：
  * `PageRoot (ROOT)`
    * `Container (页面主容器, vertical, gap: 12px)`
      * `Container (顶部筛选卡片)` → `Form (columns: "3" 或 "4", 放 Input/Transform/Prompt)` + `Container (搜索 / 高级搜索 / 重置 Button 组)`
      * `GridPlus`（或存量页面中的 `Grid`，绑定 BE 实体与 `globalOperationConfig` / `rowOperationConfig`）
      * `Dialog`（新增/修改弹窗，内部放 `Form -> FormItemContainer -> 字段控件`）

### 6.2 企业级多页签详情页（Detail Page with Step & Collapse & Timeline）
* **典型结构树**：
  * `PageRoot (ROOT)`
    * `Container (详情页整体容器, vertical)`
      * `Container (顶部-主体区域外部容器)`
        * `Container (顶部标题与状态区)`
          * `Container (标题行: Text 标题 + Button/StateModel 状态流转)`
          * `ServiceData` → `Step (labelPlacement: "vertical", isPercent: true, stepItems 动态绑定 context?.stepAllStages)`
        * `Container (主内容区域)`
          * `Tab (如 "基本信息" / "联系报告" / "变更日志"，每个页签对应一个 Container Linked Node)`
            * **基本信息槽位**：`Collapse (defaultActiveKey 全展开)` → 各折叠块 Linked Node 内放 `Form (主表单)` 或子表 `GridPlus`
            * **联系报告槽位**：`GridPlus` / `Grid` + 关联 `Dialog`
            * **变更日志槽位**：`Timeline (dataSourceType: "default" 或 "be", 子节点为单条模板)`
      * `Container (底部固定操作栏, flexDirection: "row", flexJustifyContent: "flex-end")` → `Button (保存 / 返回)`

### 6.3 列表页 + 侧滑抽屉详情 / 代码预览（`Drawer` + `Tab` + `CodeEditor`）
* 沉淀自「数据埋点-埋点事件管理」等配置管理页面：
  * `PageRoot (ROOT)` → `Container`
    * `GridPlus`（或 `Grid`）+ 新增/编辑 `Dialog`
    * `Drawer (alias: "detailDrawer", showButton: false, placement: "right", width: 720)`：行内“详情/查看代码”按钮触发 `context.detailDrawer.onShowDrawer()`
      * 抽屉内容区放 `Tab`（多环境/多格式切页）+ `Text` 说明 + `CodeEditor (readOnly: true, isNeedFormItem: false)`，底部 `DrawerFooter` 放关闭/复制 `Button`。

---

> **接口调用与详情加载**：关于 `ServiceData` + `request` 调用标准 BE 接口、`GridPlus` 列表加载以及 `Form` 详情加载与回填的完整协议，见 [DATA_AND_API.md](./DATA_AND_API.md)。
