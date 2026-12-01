---
name: issue
description: >-
  拉取并处理 moliyu/agent-core 的 GitHub Issues：查看待办功能需求与 Bug（含截图附件）、复现定位根因、开分支开发修复与单测/真机验证、提交关联 Closes #N 的 PR，并在合并关闭后自动升版本发布 npm 及更新本机全局 @moliyu/agent-core。当用户说“拉一下新 issue”“处理 issue #N”“看看 github 任务”时使用。
---

# Agent-Core GitHub Issue 自举闭环 Skill

本 Skill 专用于 `moliyu/agent-core` 仓库自身的迭代与自举维护（仅存于本仓库 `.agents/skills/issue/`，不会随 `agent-core init` 发布到用户工作区）。

---

## 第 1 步：拉取与检视 Issue

1. **查看待处理列表**（用户未指定编号时）：
   ```bash
   gh issue list -R moliyu/agent-core --state open --limit 20
   ```
   - 若有多条未处理 Issue，优先按编号/紧急度列出清单，或按用户指令选择目标 `#N`。
2. **读取 Issue 完整内容与评论**：
   ```bash
   gh api repos/moliyu/agent-core/issues/<N> --jq '{number, title, state, body, labels: [.labels[].name]}'
   gh api repos/moliyu/agent-core/issues/<N>/comments --jq '.[] | {user: .user.login, body}'
   ```
3. **解析截图附件**（如有 `https://github.com/user-attachments/assets/...`）：
   - 用 `curl -sL "<url>" -o /tmp/issue-<N>.png` 下载，并用 `read` 工具直接查看截图内容，切勿凭空猜测报错信息；查看完毕后清理 `/tmp/issue-<N>.png`。

---

## 第 2 步：复现与根因定位

- **Bug 类 Issue**：
  - 优先构造复现：纯逻辑问题用单测复现；涉及 Oasis IDE / 真实应用交互的问题，优先连接本机 `127.0.0.1:9222` 调试 Chrome（并结合 `/Users/zzy/work/tools-vite` 中的 IDE 源码）现场复现，确认 100% 根因后再动代码。
- **功能需求类 Issue**：
  - 梳理清楚涉及的模块（`src/`、`templates/components/`、`templates/skills/`、`docs/`、`tests/`）；若需求存在多种设计路径或破坏性变更，先简要列出方案请用户确认。

---

## 第 3 步：开分支实现与验证

1. **切出独立分支**（基于最新 `github/main`）：
   ```bash
   git checkout main && git pull github main
   git checkout -b fix/issue-<N>-<short-slug>   # 或 feat/issue-<N>-<short-slug>
   ```
2. **编写代码与单元测试**：
   - 保持改动聚焦于当前 Issue，同步更新受影响的测试与文档/模板。
3. **强制验证**：
   - 执行 `npm run build && npm test`，确保编译与全部单元测试通过；
   - 若改动涉及真实浏览器/IDE 行为（如 `save_page`、`inspect_page`、`interact_page`、`ensureIdeReady`），在 9222 调试 Chrome 中做一次端到端真机复测。

---

## 第 4 步：提交 PR（关联自动关闭）

1. 推送分支并创建 PR：
   ```bash
   git push -u github <branch-name>
   gh pr create -R moliyu/agent-core --base main --head <branch-name> --title "<type>(<scope>): <summary>" --body "..."
   ```
2. PR 正文规范：
   - 首行必须包含 `Closes #<N>`（合并后自动关闭对应 Issue）；
   - 包含「问题原因 / 需求背景」「修复/改动内容」「验证结果（单测 + 真机复测）」。
3. 向用户汇报 PR 链接、根因与验证结果。

---

## 第 5 步：合并关闭后自动发版并更新本机

当用户确认合并（或要求直接合入发版）时，按顺序执行完整发版更新闭环：

1. **升级版本号**（通常为 `patch`，新特性按需 `minor`）：
   ```bash
   npm version patch --no-git-tag-version
   npm run build && npm test
   git add package.json package-lock.json
   git commit -m "chore(release): bump version to <newVersion>"
   git push github <branch-name>
   ```
2. **合并 PR 并自动关闭 Issue**：
   ```bash
   gh pr merge <PR_NUM> -R moliyu/agent-core --merge --delete-branch
   git checkout main && git pull github main
   gh issue view <N> -R moliyu/agent-core --json number,state,title
   ```
3. **等待 GitHub Actions 自动发布 npm**：
   ```bash
   gh run list -R moliyu/agent-core --limit 2
   gh run watch <RUN_ID> -R moliyu/agent-core --exit-status
   ```
4. **等待 npm 同步并更新本机全局包**：
   - 轮询 `https://registry.npmjs.org/@moliyu/agent-core/<newVersion>` 直到返回 HTTP `200`（通常 1–2 分钟）；
   - 更新全局包并确保 Codex MCP 指向标准命令：
     ```bash
     npm install -g @moliyu/agent-core@<newVersion> --prefer-online
     codex mcp remove oasis-editor 2>/dev/null || true
     codex mcp add oasis-editor -- agent-core mcp
     ```
5. **汇报闭环结果**：输出已关闭的 Issue 编号、发布的新版本号、本机校验后的全局版本，以及明确说明用户侧是否需要重新 `init`（仅改 `src/` 无需重新 `init`；改动了 `templates/` 时说明受影响模板）。
