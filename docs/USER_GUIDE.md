# Oasis AI 页面搭建助手（`@moliyu/agent-core`）使用说明

`@moliyu/agent-core` 是一个基于 Chrome DevTools Protocol (CDP) 的 MCP 服务，可以让 **Codex、Claude Code、Cursor、Windsurf、Trae、Claude Desktop** 等 AI 客户端直接控制 Oasis 低代码 IDE，通过自然语言完成**页面搭建、增量修改、保存页面、挂载菜单与真实应用预览验收**。

---

## 一、环境准备

- **Node.js**：18 及以上版本
- **浏览器**：Google Chrome（Windows 也支持自动回退到 Microsoft Edge）
- **AI 客户端**：任意支持 MCP 的客户端（推荐 Codex、Claude Code 或 Cursor）

---

## 二、快速开始（1 条命令上手，免全局安装）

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
<summary>手动/全局安装方式（可选）</summary>

1. 全局安装：`npm install -g @moliyu/agent-core`
2. 在空目录初始化：`mkdir oasis-workspace && cd oasis-workspace && agent-core init`
3. 刷新老工作区模板：`agent-core update`（自动保留 `oasis.config.json`）
4. 手动配置 MCP（以 Codex 为例）：`codex mcp add oasis-editor -- agent-core mcp`

</details>

初始化完成后，工作区目录中会自动生成：
- `oasis.config.json`：工作区配置文件
- `AGENTS.md`：给 AI 的通用操作规范
- `components/`：内置 129 个 Oasis 组件规范与排版指南
- `.agents/skills/`：内置启动（`start`）、新建空白画布（`oasis-blank-canvas`）、保存与预览验收（`preview`）技能
- `.trae/rules/oasis.md` 与 `.trae/skills/`：Trae IDE 原生自动加载的项目规则与技能

---

## 三、配置文件说明（`oasis.config.json`）

所有配置项均为可选，默认即可直接启动；按需填写后体验更顺畅：

```json
{
  "port": 9222,
  "urlMatch": "oasis",
  "editor": {
    "url": "",
    "username": "",
    "password": ""
  },
  "preview": {
    "auto": true,
    "url": "",
    "defaultApp": "",
    "adminUrl": ""
  },
  "componentsDir": "components",
  "presetsDir": "presets"
}
```

| 配置项 | 说明 |
| :--- | :--- |
| `port` | 调试 Chrome 的远程调试端口，默认 `9222` |
| `urlMatch` | 识别 Oasis IDE 标签页的 URL/标题关键字，默认 `"oasis"`；若私有部署域名不含常见关键字，可改为实际域名片段 |
| `editor.url` | Oasis IDE 地址；填写后 AI 启动浏览器会自动打开该地址 |
| `editor.username` / `editor.password` | IDE 登录账号密码（可选）；填写后自动登录，留空则在浏览器中手动登录 |
| `preview.auto` | 是否允许按需保存与预览验收，默认 `true`（局部微调仅改画布，说“保存”仅保存，说“预览/验收”或端到端新建交付时才保存并验收）；设为 `false` 时严格只操作 IDE 画布 |
| `preview.url` | 默认预览应用地址（如 `https://xxx/app/demoapp/dashboard?ac=demoapp`），留空则运行时动态识别 |
| `preview.defaultApp` | 默认挂载菜单的应用名称或 `appCode`（可选） |
| `preview.adminUrl` | 管理后台地址（可选，一般无需填写，运行时自动发现） |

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
- 如果未配置 `preview.url` 且浏览器尚未打开目标应用，AI 会先暂停（不会盲目调一堆后台接口）并引导你在调试 Chrome **新建一个标签页**打开并登录目标应用（不要覆盖 IDE 标签页），登录后回复 **`已登录`**，AI 再调用 `mount_menu` 一键挂载菜单、刷新缓存并完成页面验收（首次挂载成功后会自动把该应用地址记住到 `oasis.config.json` 的 `preview.url`，以后免引导）。

### 3. 持续增量修改
> 在列表上面加一个「新增版本」按钮，点击后弹出表单弹窗，可以填写版本、发布内容和状态，提交后添加到列表里并更新预览。

> 给列表每一行加一个「编辑」操作，点击时打开刚才的弹窗并回填当前行数据，修改提交后更新列表。

---

## 五、常见问题（FAQ）

1. **提示工作区未初始化**
   - 确认 AI 客户端是在执行过 `agent-core init` 的目录中启动的；如未初始化，先在该目录运行 `agent-core init`（无需重启 MCP，初始化后可直接继续）。
2. **遇到登录页、验证码或二次验证**
   - AI 会自动暂停并提示你处理，直接在弹出的调试 Chrome 窗口中完成登录，然后回到对话回复 **`已登录`** 即可继续。
3. **不想让 AI 主动保存或挂菜单预览**
   - 默认（`preview.auto: true`）下，日常局部修改本身就只改画布，不会每步强制保存和验收；如希望彻底禁止 AI 主动保存/预览（除非当次明确要求），可将 `oasis.config.json` 中的 `preview.auto` 改为 `false`。
4. **Windows / macOS 找不到 Chrome 路径**
   - 如果 Chrome 安装在非默认位置，可配置环境变量 `CHROME_PATH` 指向 Chrome 可执行文件路径。
5. **升级 `@moliyu/agent-core` 后如何同步工作区规范与 Skills**
   - 升级全局包（`npm install -g @moliyu/agent-core@latest`）后，在工作区目录运行：
     ```bash
     agent-core update
     ```
   - 该命令会刷新 `AGENTS.md`、`.agents/skills/`、`components/` 与 `presets/`，**完整保留你的 `oasis.config.json` 配置**。
6. **Codex 执行时频繁弹出审批确认**
   - 在受控环境下可使用 `codex --approve-for-me` 或 `codex --dangerously-bypass-approvals-and-sandbox` 启动。
