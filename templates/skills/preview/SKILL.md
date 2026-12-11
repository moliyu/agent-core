---
name: preview
description: >-
  Oasis 页面保存、菜单挂载与真实应用预览验收 Skill：当用户要求“保存页面”“预览页面”“挂到应用菜单看看效果”“发布并验收”或端到端新建交付时使用。支持按需分级执行（局部修改不强制保存/验收、单独保存不强制预览、完整验收时通过 IDE Bridge / `page_fetch` 挂载菜单并按 React History 路由用 `inspect_page` / `interact_page` + `inspect_network` 验收）。
---

# Oasis 页面保存、菜单挂载与预览验收 Skill

本 Skill 采用 **IDE 会话优先 + 全动态发现 + React History 路由** 原则，无需在 `oasis.config.json` 中硬编码应用或菜单树 ID，也不依赖单独 `/admin` 标签页的登录态。

## 前置开关与按需分级策略（`oasis.config.json` -> `preview.auto`，默认 `false`）
在执行保存、挂载菜单或打开预览前，先读取工作区 [oasis.config.json](oasis.config.json) 中的 `preview.auto`（未配置时默认视为 `false`），并将「改画布」「保存」「真实应用验收」解耦，**避免配置完画布后未经要求就擅自保存或切应用验收**：
- **当 `preview.auto !== true`（默认 `false`）时**：**不执行自动保存与预览**——仅在 IDE 画布中操作组件，不调用 `save_page`、不挂载菜单、也不打开 `/preview` 或业务应用标签页；只有用户在当前指令中**明确要求**时才按意图执行（说“保存”仅调 `save_page`，说“预览/挂菜单/验收”才走完整链路）。
- **当 `preview.auto === true` 时，按当前指令意图分级执行**：
  1. **局部调整 / 分步搭建中间步骤**（如“加一列”“调字号”“改表单布局”“先加个弹窗”，未提保存或预览）：**只操作 IDE 画布**，不自动调用 `save_page`，也不打开应用验收；
  2. **仅要求保存**（如“保存一下”“先存起来”）：**只执行第 1 步 `save_page`**，不挂载菜单、不切应用验收；
  3. **明确要求预览/验收，或一次性端到端新建完整页面并交付**：执行完整链路（保存页面 → 挂载/复用菜单 → 刷新缓存 → 打开真实应用验收）。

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

### 第 2 步：一站式挂载菜单并刷新缓存（优先直接调用 `mount_menu`）
不要再手写 6–7 个后台接口去拼 `tzParams`、`TZMenuTree`、`TZMessageCollection`、`TZMenuNode`！直接调用内置 MCP 工具 **`mount_menu`**：
```json
mount_menu({
  "pageId": "<第 1 步拿到的 PagesId>",
  "title": "<菜单显示名称>",
  "parentMenu": "<可选：父目录名称，不传挂根目录，不存在会自动创建>"
})
```
`mount_menu` 会自动处理全流程并返回结构化 `status`：
- **`status: "need_app_tab"`**：说明未配置 `preview.url` 且浏览器未打开目标应用（**零多余后台接口调用**）。**立即暂停**，按返回文案引导用户在调试 Chrome「新建一个标签页」打开并登录目标应用（不要覆盖 IDE 标签页），等用户回复「已登录」后再重新调一次 `mount_menu`；
- **`status: "need_login"`**：目标应用页在登录页或 `401` 过期，**立即暂停**，提示用户登录并回复「已登录」后再重试；
- **`status: "mounted"` 或 `"already_mounted"`**：已完成菜单挂载（或幂等复用已有菜单）、刷新缓存并**直接跳转到新页面 `pageUrl`**（`navigated: true`），无需再手动展开父目录和点菜单，直接进入第 3 步调用 `inspect_page` 验收即可！

> 仅在 `mount_menu` 报错且需要排查底层接口时，才使用 `page_fetch` / `evaluate_browser` 手动查询 `/admin/api/site/app/{appCode}/menu`、`/admin/api/menu/TZMenuTree/...` 与 `/admin/api/infra/menu/refresh/{treeId}`。

### 第 3 步：在真实应用中点击菜单并验收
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
   - **迁移项目收尾确认**：`save_page` 与 `mount_menu` 成功后已自动将 `REACT_PAGE` / `MENU` 记录到本地待迁移清单 `.oasis-pending-migration.json`（不发远程迁移请求）。整块任务收尾时，先调 `manage_migration_project({ action: "list_pending" })` 向用户展示待迁移清单并请用户确认（如有临时测试项可用 `remove_pending` / `clear_pending` 剔除），经用户确认后再调 `manage_migration_project({ action: "sync_pending" })` 批量写入目标迁移项目。
   - **注意事项**：验收期间保留 IDE 编辑标签页不要关闭；`evaluate_browser` 表达式应只返回精简的诊断 JSON。

---

## 路径三：清理测试菜单与测试页面（强制两步用户确认）
当用户要求删除测试菜单或测试页面时，使用内置 MCP 工具 `delete_menu` 与 `delete_page`（均为不可逆删除操作，**严禁未经用户确认直接传 `confirm: true`**）：
1. **第 1 步（预览待删目标）**：先不传 `confirm`（默认 `false`）调用：
   - 删菜单：`delete_menu({ pageId })` 或 `delete_menu({ title: "菜单名", parentMenu: "父目录" })`（若删非空目录需显式 `recursive: true`）
   - 删页面：`delete_page({ name: "页面名称" })`
   工具只查询并返回 `status: "confirmation_required"` 与完整待删除清单，不会真正删除。
2. **第 2 步（用户确认后执行）**：向用户展示待删除的菜单/页面信息，等用户明确回复确认后，再携带 `confirm: true` 重新调用完成删除并刷新菜单缓存。
