---
name: start
description: >-
  Oasis 低代码项目启动与引导 Skill：当用户主动触发“开始项目”“启动 Oasis”“打开浏览器”“准备搭建页面”时使用。自动检查工作区初始化状态、探测或拉起调试 Chrome 浏览器、检查 IDE 登录与画布 Bridge 状态，并一步步引导用户开始列表页、详情页或现有页面的可视化搭建。
---

# Oasis 项目启动与浏览器引导 Skill

当用户希望从零开始或恢复一个 Oasis 低代码项目时，按以下标准化步骤完成环境检查、拉起浏览器，并给出清晰的下一步操作引导。

---

## 触发场景
- 用户主动触发本 Skill，或说出：
  - “开始项目” / “启动 Oasis”
  - “打开浏览器准备配置页面”
  - “我要开始做 Oasis 低代码开发了，下一步怎么做”

---

## 执行步骤

### 1. 检查工作区初始化状态
1. 检查当前工作区根目录是否存在 [oasis.config.json](oasis.config.json)、`components/` 与 `AGENTS.md`。
2. 如果尚未初始化：
   - 确认当前目录是用户的目标项目/测试工作区（不要在 `/Users/zzy/work` 等总根目录误执行）；
   - 执行工作区初始化命令（优先使用已安装的 `agent-core init`，若未全局安装则执行 `npx @moliyu/agent-core init`）。
3. 读取 `oasis.config.json` 中的 `port`（默认 `9222`）、`urlMatch`（默认 `"oasis"`）以及 `editor.url`、`editor.username`、`editor.password`（如有）。

### 2. 探测或打开调试 Chrome 浏览器（自动打开 IDE 与登录）
1. **首选方式（已挂载 `oasis-editor` MCP 时）**：
   - 直接调用 MCP 工具 `launch_browser()`（会自动探测调试端口并在未启动时由 MCP 宿主进程拉起独立调试 Chrome；若 `oasis.config.json` 配置了 `editor.url`，会自动导航到该地址；若同时配置了 `editor.username` 与 `editor.password`，会自动完成登录，无需用户手动打开页面）。
   - 若用户临时指定了其他 IDE 地址，可传入 `launch_browser({ url: "<ideUrl>" })`。
   - 返回的 `ideState` 会标明是否已自动导航/登录以及 `bridgeReady` 状态；若出现验证码或二次验证提示，再请用户在浏览器中手动完成验证。
2. **备选方式（MCP 尚未加载 `launch_browser` 或仅使用 CLI 时）**：
   - 先检查调试端口是否已在运行：
     ```bash
     curl -s --max-time 2 http://127.0.0.1:9222/json/list
     ```
     （若 `oasis.config.json` 配置了其他 `port`，替换为对应端口。）
   - 若端口未响应：
     - 若当前终端支持申请宿主机/提权执行，请在**非沙箱权限**下运行 `agent-core launch-chrome`；
     - **严禁**在受限沙箱内直接执行 `agent-core launch-chrome`、`open -na "Google Chrome"` 或 `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`（macOS 沙箱会拦截 Crashpad 写入导致 Chrome 崩溃并弹出“意外退出”窗口）。若无法提权，直接提示用户在**本机终端**运行一次 `agent-core launch-chrome`。
3. **检查已打开的标签页**：
   - 核对返回标签页中是否已有 Oasis IDE 页面；
   - 注意区分 IDE 编辑页与 `/preview` 预览页，不要将 `/preview` 当成编辑画布；
   - **禁止跨目录猜测环境 URL**：若 `oasis.config.json` 中 `editor.url` 为空且当前浏览器停留在 `about:blank`，**不要去父目录或兄弟仓库中搜索测试 URL**，应直接提示用户在浏览器中手动打开 IDE（或在 `oasis.config.json` 中配置 `editor.url`）。

### 3. 检查画布 Bridge 就绪状态
- 如果已配置并启用了 `oasis-editor` MCP：
  - 若 `launch_browser()` 未配置 `editor.url` 且浏览器仍停在空白页，或登录页未配置 `editor.username` / `editor.password`：提示用户可在 `oasis.config.json` 中补充 `editor.url`、`editor.username`、`editor.password` 实现全自动打开与登录（或先在已打开的 Chrome 窗口手动打开/登录 IDE）；
  - 若已登录并停留在 IDE 外层工作台导航页：直接调用 `open_blank_canvas()` 进入空白画布；
  - 若已在画布中：调用 `inspect_ui_tree(mode="outline")` 确认当前页面结构。

### 4. 向用户输出清晰的“下一步引导”
完成浏览器拉起与状态确认后，用简洁的清单告诉用户当前状态与接下来可以直接说的话：

1. **当前环境状态**：
   - 工作区路径与配置端口（如 `9222`）
   - Chrome 是否已打开 / 是否已自动访问 `editorUrl` 并登录 / 当前是否已进入 IDE 画布
2. **如果未配置 `editor.url` 或未登录**：
   - 可在 `oasis.config.json` 中配置 `editor.url`、`editor.username`、`editor.password`，下次即可自动打开并登录；
   - 或在刚打开的 Chrome 窗口中手动访问 Oasis IDE 地址并完成登录，完成后告诉我“**新建空白画布**”或直接进入目标页面。
3. **如果已进入画布，可以立即开始**：
   - **从零新建页面**：告诉我目标页面类型（如列表管理页 / 详情页）以及对应的业务模型/实体（`bmName` / `beName`），我会按 `components/` 规范自动搭建；
   - **修改当前画布**：直接告诉我需要调整的区块、组件或布局需求；
   - **联调与预览提醒**：搭建过程中可在 Chrome 里自由切换到 `/preview` 等标签页查看效果（请保留 IDE 编辑页不要关闭）；配置 `Dialog` / `Drawer` 时设计态不会直接弹窗，无需点击触发按钮。
