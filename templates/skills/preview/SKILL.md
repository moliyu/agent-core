---
name: preview
description: >-
  Oasis 页面保存、菜单挂载与真实应用预览验收 Skill：当用户要求“预览页面”“挂到应用菜单看看效果”“发布并验收”时使用。支持在 IDE 中自动保存页面、优先通过 IDE Bridge 代理调用后台接口（避免 oasis-app/admin token 失效）、精确反查应用菜单树、挂载菜单并刷新缓存，以及按新版 React 应用 History 路由打开真实应用并用 `evaluate_browser` + `inspect_network` 验收。
---

# Oasis 页面保存、菜单挂载与预览验收 Skill

本 Skill 采用 **IDE 会话优先 + 全动态发现 + React History 路由** 原则，无需在 `oasis.config.json` 中硬编码应用或菜单树 ID，也不依赖单独 `/admin` 标签页的登录态。

## 前置开关检查（`oasis.config.json` -> `preview.auto`）
在执行保存、挂载菜单或打开预览前，先读取工作区 [oasis.config.json](oasis.config.json) 中的 `preview.auto`（未配置时默认视为 `true`）：
- **当 `preview.auto === false` 时**：**停止执行自动保存与预览**——仅在 IDE 画布中操作组件，不调用 `save_page`、不挂载菜单、也不打开 `/preview` 或业务应用标签页（除非用户在当前指令中明确要求“现在预览/保存”）。
- **当 `preview.auto !== false`（默认开启）时**：按以下流程自动保存页面、挂载菜单（如需要）并打开应用验收。

---

## 触发场景
- 用户说出：
  - “预览一下当前页面” / “到真实应用里看看效果”
  - “保存并把这个页面挂到某个应用的菜单下验收”
  - “刷新菜单缓存并检查预览页有没有报错”

---

## 路径一：轻量级预览（IDE 内置 `/preview`）
若用户只需查看当前画布的纯前端渲染效果（不涉及真实业务应用菜单与权限）：
1. 确保已在 IDE 中触发保存/预览（或通过 `launch_browser()` 查看 `tabs` 中是否已有 `isPreview: true` 的标签页）。
2. 使用 `evaluate_browser({ urlMatch: "/preview", expression: "..." })` 检查 DOM 渲染、样式与错误信息，使用 `inspect_network({ urlMatch: "/preview", action: "list" })` 检查接口请求。

---

## 路径二：真实业务应用菜单挂载与验收（标准完整链路）

### 第 1 步：在 IDE 中保存当前页面并获取 `PagesId`
直接调用内置 MCP 工具 `save_page`（不要再手动模拟右键菜单和弹窗）：
- 若尚未保存过，传入页面名称：`save_page({ name: "页面名称" })`；
- 若已有页面仅需更新保存：`save_page({})`；
- 返回结果直接包含 `{ success: true, id: "<PagesId>", name: "..." }`；
- 若偶发返回 `id` 为空，可通过 `inspect_network({ action: "list", urlFilter: "pages", method: "POST" })` + `detail` 从刚保存请求的响应体中读取 `id`（不要去猜 `/pages/TZPages/...` 或 `/pages/page?name=...` 等接口）。

### 第 2 步：优先通过 IDE Bridge 调后台接口（避免 `/admin` token 失效）
`oasis-app` / `/admin` 的登录态经常过期返回 `401`，而 IDE 标签页本身持有有效登录态。所有后台查询与写入均**优先在 IDE 标签页通过 `evaluate_browser` 调用 `window.__OASIS_UI_EDITOR_BRIDGE__.request({ url, method, data })`**（注意：`url` **省略 `/admin/api` 前缀**）：

1. **确定目标应用（未指定且未打开时先让用户打开并登录 App）**：
   - 按以下顺序确定 `appCode`：
     1. 用户在当前对话中指定的应用名称或 `appCode`；
     2. 调试浏览器中已打开并登录的 App 标签页（通过 `evaluate_browser` 读取 `sessionStorage.getItem("app-code")`）；
     3. 工作区 `oasis.config.json` 中的 `preview.defaultApp` 或 `preview.url`：
        - 若配置了 `preview.url` 且浏览器尚未打开该地址，可先调用 `launch_browser({ url: preview.url, newTab: true })` 打开它（若落到登录页则暂停并提示用户登录），再读取 `sessionStorage.getItem("app-code")` 或与 `/site/apps` 匹配。
   - **若以上均未配置/未打开**：先调用 `b.request({ url: "/site/apps", method: "GET" })` 获取可用应用列表，**暂停挂载，提示用户在调试 Chrome 中「新建一个标签页」打开并登录目标 App 地址（不要覆盖当前 IDE 标签页）**，待用户确认后再读取新标签页的 `app-code` 继续。
   - 查询全部可用应用信息：`b.request({ url: "/site/apps", method: "GET" })`，从返回 `data[]` 中获取目标应用的 `name`、`code`、`applicationType`、`accessAddress`、`indexPath`。
2. **确定目标应用使用的菜单树 `TreeId`**：
   - 先调用 `/site/app/{appCode}/menu` 查看返回节点是否带 `treeId` / `TreeId`；
   - **若返回节点未带 `treeId` 或为空菜单树**，直接查询 `/menu/TZMenuTree/TZMenuTree/searchList?tzParams=...`（过滤 `Type = "application"`），按应用名称匹配目标菜单树 `Id`（或对比 `/site/app/{appCode}/menu` 的节点 ID 确认）。
3. **查询该菜单树的现有节点（确定父目录 `ParentId`）**：
   - `/menu/TZMenuTree/TZMenuTree/{treeId}/TZMenuNode/menuNodesTree?tzParams=...`
   - 顶级目录为 `"0"`，或挂到已有目录节点的 `Id` 下；若目标目录不存在，先新建目录节点（`Type: "0"`）。
4. **查询菜单消息集合（`TZMenuMsgInfo`）的 `CollectionId`**：
   - 必须携带完整 `tzParams`（不带参数会报 `UNKNOWN [object Object]`）：
     ```js
     "/system/TZMessageCollection/TZMessageCollection/searchList?tzParams=" + encodeURIComponent(JSON.stringify({
       resultFld: "Id,CollectionCode,CollectionDesc,ActiveFlg",
       sort: {},
       condition: { "CollectionCode-operator": "01", "CollectionCode-value": "TZMenuMsgInfo" },
       dataset: "",
       page: 1,
       limit: 10,
       resultCount: true,
       filterName: ""
     }))
     ```

> 请求通道选择：查询（`GET`）可通过 IDE 标签页的 `b.request({ url, method: "GET" })`（注意 `url` 省略 `/admin/api` 前缀）；若用户已在新标签页登录目标 App 或 `b.request` 报 `NOT_READY`，统一改用 `page_fetch({ targetId: appTabId, url: "/admin/api/...", method: "GET" })`。

### 第 3 步：执行菜单挂载与刷新缓存（`POST` 写入优先用 `page_fetch`）
`b.request` 发起 `POST` 时可能丢失请求体（报 `Required request body is missing`）或因切换标签页报 `NOT_READY`。因此**所有 `POST` 写入统一优先在已登录的 App 标签页调用 `page_fetch({ targetId: appTabId, url: "/admin/api/...", method: "POST", body })`**（仅当 `/admin/api` 返回 `401` 时提示用户登录或刷新登录态）：
1. **添加菜单多语言消息**（如新建目录也一并添加）：
   - `MessageCode` 须使用**简短的字母数字标识（建议 ≤ 24 字符**，如 `"RelChk" + Date.now().toString(36).slice(-4)`），过长会触发 `500 Field validation failed`；
   - `page_fetch({ targetId: appTabId, url: "/admin/api/system/TZMessageCollection/TZMessageCollection/" + collectionId + "/TZMessageInfo/addObj", method: "POST", body: { dataset: "", data: { "CollectionId-value": collectionId, "Lanuage-value": "zh-CN", "MessageCode-value": code, "MessageDesc-value": label, "TagCode-value": "TZMenuMsgInfo." + code, "ActiveFlg-value": "Y" } } })`
2. **新增菜单节点**：
   - `page_fetch({ targetId: appTabId, url: "/admin/api/menu/TZMenuTree/TZMenuTree/" + treeId + "/TZMenuNode/addObj", method: "POST", body: { dataset: "", data: { "TreeId-value": treeId, "ParentId-value": parentId, "Type-value": "1", "Name-value": name, "Title-value": title, "TitleKey-value": "TZMenuMsgInfo." + code, "Path-value": menuPath, "PagesId-value": pagesId, "Layout-value": "fullLeftSide", "Sequence-value": "999", "Hidden-value": "0", "Icon-value": "center" } } })`
   - 注意：目录节点 `Type-value: "0"`（无需 `PagesId-value`）；菜单项 `Type-value: "1"`（必填 `PagesId-value`）；**`Icon-value` 统一使用 `"center"`，禁止使用 `"folder"`**（`folder.svg` 在应用端缺失会导致菜单渲染异常）。
3. **刷新菜单缓存**：
   - `page_fetch({ targetId: appTabId, url: "/admin/api/infra/menu/refresh/" + treeId, method: "GET" })`（或 `b.request({ url: "/infra/menu/refresh/" + treeId, method: "GET" })`）

### 第 4 步：按新版 React History 路由打开真实应用并验收
IDE 开发的页面均为新版 React 应用（`applicationType === "2"`），**严禁拼接 `#/` Hash 路由**：
1. **正确拼接应用入口 URL（注意 `/app`、`/crm` 等均为部署基址，不同环境可能不同）**：
   - 若工作区 `oasis.config.json` 已配置 `preview.url`，优先使用 `preview.url` 作为入口/预览地址（已打开对应标签页时直接复用并刷新）；
   - 否则不要硬编码 `/app` 或任何固定子路径，始终以 `/site/apps` 返回的 `accessAddress`、`indexPath` 与 `code` 为准：
     ```js
     const entryUrl = app.accessAddress.replace(/\/?$/, "/") + app.indexPath + "?ac=" + app.code;
     // 示例: https://sitsprint18.tranzvision.com.cn/app/demoapp/dashboard?ac=demoapp
     ```
   - **从用户已打开的 App 标签页反推 `appCode` 时**（URL 不一定带 `?ac=`，例如 `https://ecrm-dev.ceibs.edu.cn/crm/opportunity/detail?...`）：
     1. **首选**：直接在 App 标签页通过 `evaluate_browser` 读取 `sessionStorage.getItem("app-code")`（`oasis-app` 运行时固定将当前 `appCode` 缓存在 `sessionStorage["app-code"]`）；
     2. **次选**：从 `?ac=` 查询参数或该标签页 `performance.getEntriesByType("resource")` 中的 `/site/app/([^/]+)/menu` 请求提取；
     3. **兜底**：将 `location.origin + location.pathname` 与 `/site/apps` 中的 `accessAddress` / `code` / `indexPath` 做前缀匹配。
   - （仅当 `applicationType === "1"` 的旧版后台应用时，才使用 `accessAddress + indexPath` 的 `#/` Hash 路由。）
2. **打开应用并检查登录态（未登录必须先暂停）**：
   - 调用 `launch_browser({ url: entryUrl, newTab: true })` 打开目标应用（或刷新已打开的应用页）；
   - 优先调用 `inspect_page({ urlMatch: app.code })` 检查 `isLoginPage` 与 `appCode`；
   - **若 `isLoginPage === true`：立即暂停后续所有操作**（不要继续找菜单或验收），明确提示用户在刚打开的浏览器标签页中完成登录并回复“已登录”，待用户确认后再继续点击菜单与验收；
   - 已登录时，优先通过 `interact_page({ urlMatch: app.code, action: "click", text: "<新菜单名称>" })` 点击左侧/顶部菜单进入目标页面。
3. **验收渲染、交互与接口**：
   - 先用 `interact_page({ urlMatch: app.code, action: "wait_for_text", text: "<页面标题或关键字>" })` 等待目标内容渲染完成；
   - 再调用 **1 次** `inspect_page({ urlMatch: app.code })` 一次性检查：
     - `isBlank`（是否白屏）与 `errors`（是否存在错误提示）；
     - `headings`、`tables`（表格表头、实际渲染行数与示例行）以及 `interactive`（按钮、菜单、输入框可见性）；
   - 如需验证新增/编辑弹窗等业务交互，直接用 `interact_page`（`click` 支持 `rowText` / `inDialog`、`fill` / `select` 兼容 React 受控表单）完成测试；仅当需要检查特殊样式（如 `getBoundingClientRect()`）时再补充 `evaluate_browser`；
   - 最后调用 **1 次** `inspect_network({ urlMatch: app.code, action: "list" })` 检查业务接口（如 `/pages/page/...`）HTTP 状态码与返回内容，避免高频轮询。
   - **汇报挂载结果**：验收完成后，向用户明确输出「目标应用 → 父目录 → 新菜单名称 → 实际页面 URL」。
   - **注意事项**：验收期间保留 IDE 编辑标签页不要关闭；`evaluate_browser` 表达式应只返回精简的诊断 JSON。
