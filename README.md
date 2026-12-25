# Oasis Agent Core (`@moliyu/agent-core`)

基于 Chrome DevTools Protocol (CDP) 与本地一体化 Web 工作台的 Oasis 低代码可视化页面编排 MCP 服务与控制桥接库。支持通过 **Codex、Claude Code、Cursor、Windsurf、Trae、Claude Desktop、Pi** 等外部 MCP 客户端连接调试 Chrome，或直接启动本地一体化 Web 工作台（`agent-core studio`，免 CDP 调试端口），通过自然语言完成**页面搭建、增量修改、保存/删除页面、挂载/删除菜单、业务配置管理与真实应用预览验收**。

---

## 一、环境准备

- **Node.js**：18 及以上版本
- **浏览器**：Google Chrome（Windows 也支持自动回退到 Microsoft Edge）
- **AI 客户端**：任意支持 MCP 的客户端（推荐 Codex、Claude Code、Cursor 或 Trae）

---

## 二、快速开始（2 种接入方式，免全局安装）

你可以按使用习惯二选一：
- **方式 A（推荐给已有 AI 客户端的用户）**：用 `setup` 一键接入 Codex / Claude Code / Cursor / Trae 等外部 MCP 客户端，通过独立调试 Chrome 操控 Oasis；
- **方式 B（免 CDP 端口的一体化工作台）**：直接运行 `studio`，在浏览器里同屏使用内嵌 Oasis IDE / 业务 App 视图与多引擎 AI 对话流。

### 方式 A：接入外部 AI 客户端（1 条命令上手）

只需一条命令即可完成**托管运行时安装 + 工作区初始化 + 客户端 MCP 勾选写入 + 环境预检**：

```bash
npx -y @moliyu/agent-core@latest setup
```

交互向导会引导你完成：
1. 自动将最新版安装到本机私有目录 `~/.oasis-agent-core/`（无需 `npm install -g`，后续秒开且支持后台静默自动更新）；
2. 选择或自动创建 Oasis 工作区目录，并可选填写 IDE 地址（直接回车跳过也可，首次进入 IDE 后会自动记住）；
3. 自动探测本机已安装的 **Trae / Trae CN / Codex / Cursor / Claude Code / Windsurf / Pi**，用键盘 **`↑/↓` + `空格` 勾选、回车确认** 即可自动写入 `oasis-editor` MCP 配置（保留原配置中的其他 MCP）；
4. 重启已勾选的 AI 客户端，打开该工作区目录，直接发自然语言指令即可开始搭页面。

> **升级与体检**：
> - **自动更新**：通过 `setup` 接入后，MCP 启动时会秒开本地版本，并在后台每 12 小时静默检查更新；发现新版会在后台下载，下次重启客户端自动生效并自动刷新工作区规则（保留 `oasis.config.json`），同时在首次工具返回时给出 1 行温和提醒（设置环境变量 `OASIS_AUTO_UPDATE=false` 可关闭自动下载，改为仅提示）。
> - **立即手动升级**：`npx -y @moliyu/agent-core@latest upgrade`
> - **环境一键体检**：`npx -y @moliyu/agent-core@latest doctor`

<details>
<summary>手动 / 全局安装方式（可选）</summary>

1. 全局安装：`npm install -g @moliyu/agent-core`
2. 在空目录初始化：`mkdir oasis-workspace && cd oasis-workspace && agent-core init`
3. 刷新老工作区模板：`agent-core update`（自动保留 `oasis.config.json`）
4. 手动配置 MCP：
   - **Codex**：`codex mcp add oasis-editor -- agent-core mcp`
   - **Claude Code**：`claude mcp add oasis-editor -- agent-core mcp`
   - **Cursor / Windsurf / Trae / Claude Desktop / Pi**：
     ```json
     {
       "mcpServers": {
         "oasis-editor": {
           "command": "agent-core",
           "args": ["mcp"]
         }
       }
     }
     ```

</details>

初始化完成后，工作区目录中会自动生成：
- `oasis.config.json`：工作区配置文件
- `.gitignore`：默认忽略 `node_modules/`、`dist/`、`*.log` 与本地待迁移暂存清单 `.oasis-pending-migration.json`
- `AGENTS.md`：给 AI 的通用操作规范
- `QUICKREF.md`：轻量组件速查卡（内置 Oasis 组件的完整 TypeScript 契约已内敛到 `oasis-editor` MCP 中，工作区无需平铺大量 `.ts` 文件；对于新版本环境的独有组件会自动回退查询实时 IDE 元数据）
- `.agents/skills/`：内置启动（`start`）、新建空白画布（`oasis-blank-canvas`）、保存与预览验收（`preview`）、BS/BE Groovy 动作脚本速查（`oasis-groovy`）技能
- `.trae/rules/oasis.md` 与 `.trae/skills/`：Trae IDE 原生自动加载的项目规则与技能

### 方式 B：启动本地一体化 Web 工作台（`studio`，免 CDP 调试端口）

如果不希望额外维护 Chrome 9222 远程调试端口，或希望在一个浏览器标签页内同时查看 IDE / 真实应用与 AI 对话流，可直接启动本地 Web 工作台：

```bash
npx -y @moliyu/agent-core@latest studio
# 全局安装用户可直接运行：
agent-core studio
```

启动后默认监听 `http://127.0.0.1:3800` 并自动打开系统浏览器（传 `--no-open` 可跳过自动打开），主要能力包括：
- **默认工作区与多环境管理**：默认工作区位于 `~/.oasis-studio/workspace`（可用 `--cwd=<dir>` 指定其他目录）；支持 Apifox 风格多环境配置（持久化在 `~/.oasis-studio/environments.json`，也可启动时通过 `--ide-url` / `--app-url` 预设），并按环境持久化 Cookie Jar 登录态；
- **内嵌反向代理与实时上下文**：通过本地反向代理同屏承载 Oasis IDE 与业务 App 视图，支持页面元素拾取（Element Picker）、图片附件与实时页面上下文注入，内置 Streamable HTTP MCP 并自动注入 Bearer Token；
- **多引擎对话与工作区 Skills**：自动探测本机可用的 **Codex、Claude Code、Agy、Pi** CLI 与模型列表，支持工作区 Skills 管理、斜杠命令（`/skill`）与持久化对话会话。

---

## 三、配置文件说明（`oasis.config.json`）

所有配置项均为可选，默认即可直接启动；按需填写后体验更顺畅（修改后即时生效，无需重启 MCP）：

```json
{
  "port": 9222,
  "editor": {
    "url": "",
    "username": "",
    "password": ""
  },
  "preview": {
    "auto": false,
    "url": "",
    "defaultApp": "",
    "adminUrl": ""
  },
  "migration": {
    "projectId": "",
    "projectName": ""
  },
  "componentsDir": "components",
  "presetsDir": "presets"
}
```

| 配置项 | 说明 |
| :--- | :--- |
| `port` | 调试 Chrome 的远程调试端口，默认 `9222` |
| `editor.url` | Oasis IDE 地址；填写后 AI 启动浏览器会自动打开并按该域名匹配标签页（也可在对话中直接给地址临时切换环境） |
| `editor.username` / `editor.password` | IDE 登录账号密码（可选）；填写后自动登录，留空则在浏览器中手动登录 |
| `preview.auto` | 是否在整页搭建完成后自动保存并切到真实应用验收，默认 `false`（仅操作 IDE 画布，只有你明确说“保存”或“预览/验收”时才执行）；设为 `true` 时允许端到端交付整页后自动保存并验收 |
| `preview.url` | 默认预览应用地址（如 `https://xxx/app/demoapp/dashboard?ac=demoapp`），留空则运行时动态识别并在首次挂载后自动记住 |
| `preview.defaultApp` | 默认挂载菜单的应用名称或 `appCode`（可选） |
| `preview.adminUrl` | 管理后台地址（可选，一般无需填写，运行时自动发现） |
| `migration.projectId` / `migration.projectName` | 默认目标迁移项目 ID / 名称（可选；仅作为收尾调用 `manage_migration_project({ action: "sync_pending" })` 时的默认目标，写工具不会隐式自动写入远端迁移项目，具体流程见「四、5. 收尾确认并同步迁移项目」） |
| `componentsDir` | 自定义或旧版工作区组件规范目录，默认 `components`（内置组件契约已由 MCP 直接提供，一般无需改动） |
| `presetsDir` | 业务预设配置存放目录，默认 `presets` |

> **登录态说明**：工具会自动拉起一个独立的调试 Chrome，用户数据固定保存在 `~/.oasis-agent-profile`，与日常浏览器完全隔离，登录一次后下次会自动保持登录态。

---

## 四、日常使用方式

在已初始化的工作区目录中启动你的 AI 客户端，**直接用自然语言描述需求即可**，无需指定底层工具或组件名：

### 1. 启动并新建页面
> 帮我新建一个「版本发布清单」页面：上面有页面标题，下面是个列表，展示版本、发布内容和状态（待发布/已发布），先放 2 条示例数据。

- AI 会自动拉起调试 Chrome（如未配置 `editor.url` 或账号，请在弹出的 Chrome 中手动打开并登录 IDE，然后回复“已登录”），进入空白画布并搭好页面。

### 2. 保存并挂载到真实应用预览
> 帮我保存这个页面，并挂到应用菜单里看看效果。

- AI 会自动保存页面（名称重复时自动重命名）；
- 如果未配置 `preview.url` 且浏览器尚未打开目标应用，AI 会先暂停并引导你在调试 Chrome **新建一个标签页**打开并登录目标应用（不要覆盖 IDE 标签页），登录后回复 **`已登录`**，AI 再调用 `mount_menu` 一键挂载菜单、刷新缓存并完成页面验收（首次挂载成功后会自动把该应用地址记住到 `oasis.config.json` 的 `preview.url`，以后免引导）。

### 3. 持续增量修改
> 在列表上面加一个「新增版本」按钮，点击后弹出表单弹窗，可以填写版本、发布内容和状态，提交后添加到列表里并更新预览。

> 给列表每一行加一个「编辑」操作，点击时打开刚才的弹窗并回填当前行数据，修改提交后更新列表。

### 4. 清理测试菜单、页面与业务配置
> 帮我删掉刚才测试挂的菜单和这个测试页面。

- `delete_menu`、`delete_page`、`delete_messages` 与 `delete_transforms` 均内置两步确认门禁：首次调用仅查询待删目标并向你展示清单，等你明确回复确认后才执行真实删除。

### 5. 收尾确认并同步到迁移项目
> 帮我看看本次待迁移清单，确认无误后同步到目标迁移项目。

- 为避免调试过程中的测试页或草稿误写入远端迁移项目，`save_page`、`mount_menu`、`create_prompt`、`ensure_messages`、`ensure_transforms` 成功后只会在工作区根目录的 `.oasis-pending-migration.json` 中做本地暂存，不会静默发远程迁移请求；
- 任务收尾时，AI 会先调用 `manage_migration_project({ action: "list_pending" })` 展示本次待迁移清单供你核对；如有临时测试项，可直接让 AI 剔除（`remove_pending`）或清空（`clear_pending`）；
- 经你确认后，AI 再调用 `manage_migration_project({ action: "sync_pending" })` 批量幂等写入目标迁移项目（未在对话中指定目标时，默认读取 `oasis.config.json` 的 `migration.projectId` / `migration.projectName`）。

---

## 五、MCP 工具列表

### 1. 画布与组件编排

| 工具名称 | 功能描述 |
| :--- | :--- |
| `open_blank_canvas` | 自动执行【工程 -> 开始工作 -> 新建空白页面】，重置并进入全新空白画布，返回初始大纲 |
| `open_page` | 按名称打开 IDE 中的历史页面（可选自动锁定；已打开时传 `reload: true` 可从服务端强制刷新最新定义），返回初始大纲 |
| `apply_ui_tree` | 声明式整树落地（支持嵌套 `children`、`slots` 与 `rootProps`），内置校验与确定性属性修复 |
| `batch_edit_ui_tree` | 批量顺序执行多个画布编辑操作（支持 `tempId` 引用前序新建节点） |
| `edit_ui_tree` | 单节点画布微调（`insert` / `update` / `delete` / `move`） |
| `inspect_ui_tree` | 检查当前页面组件树（支持低 Token 的 `outline` 大纲模式与 `snapshot` 完整快照） |
| `get_component_def` | 批量查询组件完整 TypeScript 契约（优先查内置组件库，未收录时自动回退查询实时 IDE 元数据；传入 `DATA_AND_API` 可直接读取内置数据联调指南） |
| `get_ui_components` | 列出当前 IDE 环境注册的全部可用组件或查看单个组件元数据（传入 `componentType: "DATA_AND_API"` 可直接读取内置数据联调指南） |
| `click_ui_element` | 根据可见文本点击/高亮画布中指定节点内的元素 |

### 2. 页面、业务实体与菜单管理

| 工具名称 | 功能描述 |
| :--- | :--- |
| `inspect_be` | 按官方分层只读查询业务模型（BM）与业务实体（BE）：支持 `beKeyword` / `onlyChildBe` 反查所属 BM、`bmNames`（最多 10 个）批量展开、`beName` 查字段/数据集/过滤器/样本行、`listAttachmentReady` / `includeAttachmentConfigs` 查附件配置及 `transformCode` 查码表枚举 |
| `sync_table_metadata` | 将物理表结构反向同步至 `TZ_TABLE` / `TZ_COLUMN` 元数据（轮询进度与超时取消）；固定 `fullRebuild=true` 全量重建（对齐管理端默认值并规避后端增量索引冲突），严禁隐式开启 `SUPPORT_I18N='Y'`（需显式 `confirmI18nDdl: true`） |
| `ensure_be` | 声明式幂等管理 `TZMetaBE`、Join（含 `JoinSpec` / `JoinCnstr`）与 `TZMetaField`，支持从物理表反拉列与补齐系统字段；先 Join 后 Field，变更后强制刷新字段与 BE 缓存 |
| `ensure_bm` | 声明式幂等管理 `TZMetaBM`、`TZMetaBMEntity` 与 `TZMetaLink`（含主子 BE 绑定），变更后强制按 `TZMetaLink` → `TZMetaBM` 顺序刷新缓存 |
| `save_page` | 保存/另存为当前画布页面（自动处理重名、未锁定与元数据版本冲突），成功后自动记录到本地待迁移暂存清单 |
| `delete_page` | 删除指定页面（内置两步确认门禁，默认仅预览待删目标） |
| `mount_menu` | 一站式将已保存页面挂载到目标应用菜单、刷新缓存并直达页面，成功后自动记录到本地待迁移暂存清单 |
| `delete_menu` | 删除目标应用中的菜单节点并刷新缓存（内置两步确认门禁，默认拒绝非空目录级联删除） |
| `create_prompt` | 一站式创建业务实体 Prompt 弹窗配置，成功后自动记录到本地待迁移暂存清单 |
| `ensure_messages` | 查询或批量补齐中英文消息集合词条，写入成功后自动记录到本地待迁移暂存清单 |
| `delete_messages` | 删除消息集合词条或整个集合（内置两步确认门禁） |
| `ensure_transforms` | 查询或批量补齐转换值集合枚举项，写入成功后自动记录到本地待迁移暂存清单 |
| `delete_transforms` | 删除转换值集合枚举项或整个集合（内置两步确认门禁） |
| `inspect_action` | 统一只读查询 BS（`scope="bs"`）与 BE（`scope="be"`，支持 `Hook`/`Other`）Groovy 动作、参数与源码 |
| `save_action` | 统一幂等创建或更新 BS 与 BE（`Hook`/`Other`）Groovy 动作、工件与参数，内置避坑校验、静态软警告与缓存补刀 |
| `test_action` | 在线试跑 BS 与 BE `Other` 动作验证白名单/编译/返回值（BE `Hook` 自动拒绝并给出标准 CRUD 验证指引） |
| `manage_migration_project` | 管理本地待迁移暂存清单（`list_pending` / `remove_pending` / `clear_pending` / `sync_pending`）与远端迁移项目（搜索、查看配置、批量幂等同步）；任务收尾先展示清单经用户确认后再批量写入 |

### 3. 真实应用验收与浏览器诊断

| 工具名称 | 功能描述 |
| :--- | :--- |
| `launch_browser` | 探测或拉起独立调试 Chrome，按需复用/打开指定 URL 标签页 |
| `inspect_page` | 检查真实应用页面摘要（登录态、路由、标题、按钮、表格、表单、错误提示等） |
| `interact_page` | 在真实应用页面执行点击、填表、下拉选择、等待文本等验收交互 |
| `inspect_network` | 查看目标标签页的网络请求与响应记录 |
| `page_fetch` | 在已登录标签页上下文内发起同源 HTTP 请求 |
| `evaluate_browser` | 在目标标签页执行受控 JavaScript 表达式并安全截断返回 |

> 注：在 `agent-core studio` 本地工作台模式下，IDE 与业务 App 视图由工作台内嵌反向代理托管，`launch_browser` 等外部 CDP 浏览器管理类工具会自动对模型隐藏；标准 `agent-core mcp` 模式不受影响。

---

## 六、常用 CLI 命令与目录架构

```bash
npx -y @moliyu/agent-core@latest setup     # 一键交互式配置向导（推荐）
npx -y @moliyu/agent-core@latest upgrade   # 立即升级托管运行时并同步当前工作区模板
npx -y @moliyu/agent-core@latest doctor    # 环境与客户端 MCP 状态体检

agent-core init                            # 在当前目录初始化工作区
agent-core update                          # 刷新工作区规范与 Skills（保留 oasis.config.json）
agent-core mcp                             # 启动标准 stdio MCP 服务
agent-core launch-chrome                   # 独立拉起调试浏览器
agent-core studio                          # 启动本地一体化 Web 工作台（默认 http://127.0.0.1:3800）
agent-core studio --cwd=./my-ws --no-open  # 指定工作区目录且不自动打开浏览器（另支持 --port/--host/--ide-url/--app-url）
```

```text
agent-core/
├── src/
│   ├── cdp/         # Chrome 路径探测、进程拉起、WebSocket CDP 客户端
│   ├── bridge/      # OasisEditorBridge、树编译器 (tree-compiler)、IDE 宏动作、菜单操作与网络监控
│   ├── knowledge/   # 内置组件契约目录与 QUICKREF 生成器
│   ├── tools/       # 面向 Agent 的 Zod 校验标准工具集
│   ├── workspace/   # 工作区配置加载与管理 (oasis.config.json)
│   ├── runtime/     # 托管运行时安装与后台自动更新
│   ├── mcp/         # Model Context Protocol (MCP) Stdio 服务端
│   ├── studio/      # 本地一体化 Web 工作台后端（反向代理、Streamable HTTP MCP、多环境与多引擎运行器）
│   └── cli/         # CLI 命令 (setup, upgrade, doctor, init, update, launch-chrome, mcp, studio)
├── studio-ui/       # 本地一体化 Web 工作台前端（React + Vite）
├── templates/
│   ├── components/  # 内置 Oasis 组件 TypeScript 契约与规范文档
│   └── skills/      # 工作区专属 Agent Skills (start, oasis-blank-canvas, preview, oasis-groovy)
└── tests/           # 单元测试与集成测试集
```

---

## 七、常见问题（FAQ）

1. **提示工作区未初始化**
   - 确认 AI 客户端是在执行过 `setup` 或 `agent-core init` 的目录中启动的；如未初始化，先在该目录运行 `agent-core init`（无需重启 MCP，初始化后可直接继续）。
2. **遇到登录页、验证码或二次验证**
   - AI 会自动暂停并提示你处理，直接在弹出的调试 Chrome 窗口中完成登录，然后回到对话回复 **`已登录`** 即可继续。
3. **希望 AI 搭完一整页后自动保存并挂菜单验收**
   - 默认（`preview.auto: false`）下，AI 只操作 IDE 画布，不会主动保存或切应用验收（仅当你明确说“保存”或“预览/验收”时才执行）；如希望端到端新建整页后自动保存并验收，可将 `oasis.config.json` 中的 `preview.auto` 改为 `true`。
4. **Windows / macOS 找不到 Chrome 路径**
   - 如果 Chrome 安装在非默认位置，可配置环境变量 `CHROME_PATH` 指向 Chrome 可执行文件路径。
5. **升级 `@moliyu/agent-core` 后如何同步工作区规范与 Skills**
   - 通过 `setup` 接入的用户会在新版本生效时自动同步；全局安装用户升级后可在工作区目录运行：
     ```bash
     agent-core update
     ```
   - 该命令会刷新 `AGENTS.md`、`QUICKREF.md`、`.agents/skills/` 与 `.trae/`，**完整保留你的 `oasis.config.json` 配置**。
6. **Codex 执行时频繁弹出审批确认**
   - 在受控环境下可使用 `codex --approve-for-me` 或 `codex --dangerously-bypass-approvals-and-sandbox` 启动。
