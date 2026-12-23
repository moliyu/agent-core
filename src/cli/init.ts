import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_CONFIG } from "../workspace/context.js";
import { compareSemver, getCurrentPackageVersion } from "../runtime/managed-runtime.js";
import { generateQuickRefMarkdown, listBuiltInComponents } from "../knowledge/component-catalog.js";
import { cleanDeprecatedBuiltinSkills, getBuiltInSkillsDir } from "../studio/skill-store.js";

export const TEMPLATE_VERSION_FILE = ".oasis-template-version";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface InitOptions {
  targetDir?: string;
  port?: number;
  urlMatch?: string;
  editorUrl?: string;
  editorUsername?: string;
  editorPassword?: string;
  silent?: boolean;
  /** 仅刷新内置规范资产（components/、presets/、AGENTS.md、.agents/skills/），绝不覆盖 oasis.config.json */
  overwriteAssets?: boolean;
}

export function readWorkspaceTemplateVersion(targetDir?: string): string | null {
  const root = path.resolve(targetDir || process.cwd());
  const versionPath = path.join(root, TEMPLATE_VERSION_FILE);
  try {
    if (!fs.existsSync(versionPath)) return null;
    const raw = fs.readFileSync(versionPath, "utf-8").trim();
    return raw || null;
  } catch {
    return null;
  }
}

export function syncWorkspaceTemplatesIfNeeded(
  targetDir?: string,
  currentVersion = getCurrentPackageVersion()
): { synced: boolean; fromVersion?: string; toVersion: string } {
  const root = path.resolve(targetDir || process.cwd());
  const configPath = path.join(root, "oasis.config.json");
  if (!fs.existsSync(configPath)) {
    return { synced: false, toVersion: currentVersion };
  }
  const recorded = readWorkspaceTemplateVersion(root);
  if (recorded && compareSemver(currentVersion, recorded) <= 0) {
    return { synced: false, fromVersion: recorded, toVersion: currentVersion };
  }
  runInit({
    targetDir: root,
    silent: true,
    overwriteAssets: true,
  });
  return {
    synced: true,
    fromVersion: recorded || undefined,
    toVersion: currentVersion,
  };
}

export function runUpdate(options: { targetDir?: string; silent?: boolean } = {}): { targetDir: string } {
  const targetDir = path.resolve(options.targetDir || process.cwd());
  const configPath = path.join(targetDir, "oasis.config.json");
  if (!fs.existsSync(configPath)) {
    throw new Error(
      `当前目录尚未初始化 Oasis 工作区（未找到 ${configPath}）。请先执行 agent-core init 完成初始化。`
    );
  }
  return runInit({
    targetDir,
    silent: options.silent,
    overwriteAssets: true,
  });
}

export function runInit(options: InitOptions = {}): { targetDir: string } {
  const targetDir = path.resolve(options.targetDir || process.cwd());
  const overwriteAssets = Boolean(options.overwriteAssets);
  const log = (msg: string) => {
    if (!options.silent) {
      console.log(msg);
    }
  };

  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
  }

  // 1. 生成 oasis.config.json
  const configPath = path.join(targetDir, "oasis.config.json");
  if (!fs.existsSync(configPath)) {
    const configData: Record<string, unknown> = {
      port: options.port ?? DEFAULT_CONFIG.port,
      ...(options.urlMatch ? { urlMatch: options.urlMatch } : {}),
      editor: {
        url: options.editorUrl ?? DEFAULT_CONFIG.editor.url,
        username: options.editorUsername ?? DEFAULT_CONFIG.editor.username,
        password: options.editorPassword ?? DEFAULT_CONFIG.editor.password,
      },
      preview: {
        auto: DEFAULT_CONFIG.preview.auto,
        url: DEFAULT_CONFIG.preview.url,
        defaultApp: DEFAULT_CONFIG.preview.defaultApp,
        adminUrl: DEFAULT_CONFIG.preview.adminUrl,
      },
      migration: {
        projectId: DEFAULT_CONFIG.migration.projectId,
        projectName: DEFAULT_CONFIG.migration.projectName,
      },
      componentsDir: DEFAULT_CONFIG.componentsDir,
      presetsDir: DEFAULT_CONFIG.presetsDir,
    };
    fs.writeFileSync(configPath, JSON.stringify(configData, null, 2), "utf-8");
    log(`[agent-core] 创建配置文件: ${configPath}`);
  } else {
    log(`[agent-core] 配置文件已存在: ${configPath}`);
  }

  // 2. 生成 .gitignore
  const gitignorePath = path.join(targetDir, ".gitignore");
  if (!fs.existsSync(gitignorePath)) {
    const gitignoreContent = `node_modules/
dist/
*.log
.oasis-pending-migration.json
`;
    fs.writeFileSync(gitignorePath, gitignoreContent, "utf-8");
    log(`[agent-core] 创建 .gitignore: ${gitignorePath}`);
  }

  // 3. 生成轻量单文件速查卡 QUICKREF.md（全部组件完整契约已内敛到 MCP，不再平铺 137 个 .ts 文件）
  const quickRefPath = path.join(targetDir, "QUICKREF.md");
  if (overwriteAssets || !fs.existsSync(quickRefPath)) {
    fs.writeFileSync(quickRefPath, generateQuickRefMarkdown(), "utf-8");
    log(`[agent-core] ${overwriteAssets ? "更新" : "生成"}组件速查卡: ${quickRefPath}`);
  }

  // 4. 创建或更新精简 AGENTS.md 及 Trae 原生项目规则 (.trae/rules/oasis.md)
  const agentsMdContent = `# Oasis Low-Code Project Instructions

本工作区是一个 Oasis 低代码可视化页面编排工程（组件速查与推荐结构见 \`QUICKREF.md\`，全部组件完整属性签名已内敛在 \`oasis-editor\` MCP 中）。

## 高效编排工作流（自动执行，无需用户在提示词中写技术细节）
1. **一步进画布（严禁在终端手动启停 Chrome）**：
   - 新建空白页直接调 \`open_blank_canvas\`，打开历史页直接调 \`open_page({ name })\`（用户若指定了环境地址，直接传 \`editorUrl\` 参数即可切环境，无需改 \`urlMatch\`；均自动复用/拉起调试 Chrome 并直接返回初始画布 \`outline\`，无需先调 \`launch_browser\` 或 \`inspect_ui_tree\`；详见 \`.agents/skills/start/SKILL.md\`）；
2. **官方分层查数据 + 一次批量查组件**：
   - 涉及业务实体（BE）前先按官方分层调 \`inspect_be\`：\`inspect_be({ keyword })\` 查业务模型 \`bmName\` → \`inspect_be({ bmName })\` 查该 BM 下全部主/子实体（BE）→ \`inspect_be({ bmName, beName })\` 查字段、数据集、已有 Prompt 与码表（若需要新的业务提示弹窗可调 \`create_prompt\` 一站式创建，无需刷新缓存）；**绑定 BE 的页面必须在 \`apply_ui_tree\` 中同步传入 \`rootProps: { bmName }\`**，否则表格无法加载数据；
   - **自动使用消息集合（国际化）**：绑定 \`bmName\` 的页面默认自动使用消息集合：先调 \`ensure_messages({ bmName })\` 查该 BM 下已有词条并优先复用，缺失文案用 \`ensure_messages({ collectionCode: "<主BE或目标BE>", items })\` 批量补齐中英文（直接走 IDE 会话，服务端即时生效；已打开画布有前端缓存，绑定后核对节点 \`props\` 即可，勿在未刷新 DOM 中死等新文案）；静态文案属性用 \`{ "_type": "MessageCollection", "value": "<Collection>.<Code>" }\`，\`JSExpression\` / \`events\` / \`sendMessage\` / \`confirm.showConfirm\` 中用 \`context.l.get('<Collection>.<Code>')\`；
   - 需要查组件属性与枚举时，调一次 \`get_component_def({ componentTypes: ["GridPlus", "Dialog", "Form", ...] })\` 批量拿全紧凑完整契约（1 轮查完，无需二次请求）；
3. **声明式整树落地（优先 \`apply_ui_tree\`）**：
   - 搭建页面/弹窗/多页签子树时，优先用 \`apply_ui_tree\` 一次提交嵌套结构（支持 \`children\` 与 \`Tab\`/\`Collapse\`/\`Dialog\`/\`Drawer\` 的 \`slots\`），MCP 自动做本地校验、确定性属性补齐与浏览器内单次批执行，并直接返回最新 \`outline\` 与 \`appliedFixes\`；
   - 混合更新/移动/删除用 \`batch_edit_ui_tree\`，单节点微调用 \`edit_ui_tree\`；
4. **核心布局约束**：
   - **把 \`Container\` 当普通 \`div\` 使用**：保持 \`display: "block"\`、\`flexRatio: 0\`，**所有布局、Flex/Grid、间距、对齐、宽高统一写在标准 CSS \`style.*\` 中**（不要使用 \`flexDirection\`/\`flexAlignItems\`/\`flexJustifyContent\` 与 \`alignItems: "stretch"\`，避免拉伸按钮或弹窗触发器）；
   - 配置 \`Dialog\` / \`Drawer\` 时：页面中的触发入口使用独立的业务 \`Button\`（或 \`GridPlus\` 操作按钮）调用 \`context[alias].onOpenDialog()\` / \`onShowDrawer()\`，\`Dialog\` / \`Drawer\` 自身保持 \`showButton: true\` + \`visible: false\`（设计态可点自带按钮编辑，运行态自动隐藏）；直接通过 \`apply_ui_tree\` 往内部插子组件即可，不要手动点业务按钮验证；
   - 垂直 \`Form\` 的 \`labelWidth: "auto"\`、\`null\` 清洗、\`GridPlus\` 操作按钮必填默认值已由 MCP 自动兜底；
5. **按需保存与预览验收（\`oasis.config.json\` -> \`preview.auto\`，默认 \`false\`）**：
   - **当 \`preview.auto !== true\`（默认 \`false\`）时**：**只操作 IDE 画布**，不要主动调用 \`save_page\`、挂载菜单或切应用验收；仅当用户在当次指令中明确要求“保存”时调 \`save_page\`，明确要求“预览”“挂菜单”“验收”时才按 \`.agents/skills/preview/SKILL.md\` 依次调用 \`save_page\` → \`mount_menu\` → \`inspect_page\` / \`interact_page\` + \`inspect_network\` 验收；
   - **当 \`preview.auto === true\` 时**：局部修改 / 分步搭建中间步骤仍只改 IDE 画布，仅在端到端交付整页或明确要求时自动保存并验收。
6. **破坏性删除需用户确认（\`delete_page\` / \`delete_menu\` / \`delete_messages\` / \`delete_transforms\`）**：清理测试页面、应用菜单、消息集合或转换值集合时，必须先不传 \`confirm\`（默认 \`false\`）预览待删目标，将具体清单展示给用户并等待用户明确确认后，才允许携带 \`confirm: true\` 执行真实删除。
7. **迁移项目管理（本地暂存清单 + 收尾批量确认）**：\`ensure_messages\` / \`create_prompt\` / \`ensure_transforms\` / \`save_page\` / \`mount_menu\` 成功后不再静默写入远端迁移项目，而是自动记录到本地待迁移暂存清单 \`.oasis-pending-migration.json\`（如属临时测试项可传 \`stageForMigration: false\` 跳过）。整块页面或配置任务收尾时，先调 \`manage_migration_project({ action: "list_pending" })\` 向用户展示待迁移清单并请用户确认（可按需用 \`remove_pending\` / \`clear_pending\` 剔除测试项），经用户确认后再调 \`manage_migration_project({ action: "sync_pending" })\` 批量幂等写入目标迁移项目（未显式传 \`projectId\` / \`projectName\` 时默认使用 \`oasis.config.json\` 中的 \`migration\` 配置）。
8. **工作区配置按需更新**：用户明确要求切换环境或修改默认配置时可直接改 \`oasis.config.json\`（即时生效，无需重启 MCP）。
`;

  const agentsMdPath = path.join(targetDir, "AGENTS.md");
  if (overwriteAssets || !fs.existsSync(agentsMdPath)) {
    fs.writeFileSync(agentsMdPath, agentsMdContent, "utf-8");
  }

  // Trae 原生自动加载 .trae/rules/*.md（AGENTS.md 在 Trae 中默认关闭需手动导入）
  const traeRulesDir = path.join(targetDir, ".trae/rules");
  const traeRulePath = path.join(traeRulesDir, "oasis.md");
  if (overwriteAssets || !fs.existsSync(traeRulePath)) {
    if (!fs.existsSync(traeRulesDir)) {
      fs.mkdirSync(traeRulesDir, { recursive: true });
    }
    const traeRuleContent = `---
alwaysApply: true
description: Oasis 低代码可视化页面编排工作流、MCP 工具使用规范与组件约束
---

${agentsMdContent.replaceAll(".agents/skills/", ".trae/skills/")}`;
    fs.writeFileSync(traeRulePath, traeRuleContent, "utf-8");
    log(`[agent-core] ${overwriteAssets ? "更新" : "注入"} Trae 项目规则: ${traeRulePath}`);
  }

  // 7. 注入工作区专用 Agent Skills (.agents/skills/ 与 Trae 原生 .trae/skills/)
  const templateSkillsDir = getBuiltInSkillsDir();
  const targetSkillsDirs = [
    path.join(targetDir, ".agents/skills"),
    path.join(targetDir, ".trae/skills"),
  ];
  if (fs.existsSync(templateSkillsDir)) {
    function copyDirRecursive(src: string, dest: string) {
      if (!fs.existsSync(dest)) {
        fs.mkdirSync(dest, { recursive: true });
      }
      for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
        const srcPath = path.join(src, entry.name);
        const destPath = path.join(dest, entry.name);
        if (entry.isDirectory()) {
          copyDirRecursive(srcPath, destPath);
        } else {
          if (overwriteAssets || !fs.existsSync(destPath)) {
            fs.copyFileSync(srcPath, destPath);
          }
        }
      }
    }
    for (const targetSkillsDir of targetSkillsDirs) {
      copyDirRecursive(templateSkillsDir, targetSkillsDir);
      if (overwriteAssets) {
        cleanDeprecatedBuiltinSkills(targetSkillsDir);
      }
      log(`[agent-core] ${overwriteAssets ? "更新" : "注入"}工作区专属 Skills: ${targetSkillsDir}`);
    }
  }

  // 8. 记录当前已同步的内置模板版本，供 MCP 启动时自动检测并静默刷新
  const currentVersion = getCurrentPackageVersion();
  try {
    fs.writeFileSync(path.join(targetDir, TEMPLATE_VERSION_FILE), `${currentVersion}\n`, "utf-8");
  } catch {
    // ignore version stamp write error
  }

  if (overwriteAssets) {
    log(`
✅ Oasis Agent 工作区规范与模板已更新！
工作目录: ${targetDir}
已刷新: AGENTS.md、QUICKREF.md、.agents/skills/、.trae/rules/oasis.md、.trae/skills/
已完整保留: oasis.config.json、.gitignore
`);
    return { targetDir };
  }

  log(`
🎉 Oasis Agent 工作区初始化成功！
工作目录: ${targetDir}
已生成轻量速查卡: QUICKREF.md（全部 ${listBuiltInComponents().length} 个组件完整契约已内敛到 oasis-editor MCP，无需平铺上百个 .ts 文件）

接下来请按你使用的客户端安装/配置 oasis-editor MCP 服务：

1) Codex:
   codex mcp add oasis-editor -- agent-core mcp

2) Claude Code:
   claude mcp add oasis-editor -- agent-core mcp

3) Cursor / Windsurf / Trae / Claude Desktop / Pi (~/.pi/agent/mcp.json):
   {
     "mcpServers": {
       "oasis-editor": {
         "command": "agent-core",
         "args": ["mcp"]
       }
     }
   }

4) 若未全局安装 (@moliyu/agent-core)，可将 command/args 替换为 npx：
   command: "npx"
   args: ["-y", "-p", "@moliyu/agent-core", "agent-core", "mcp"]

可选：在 oasis.config.json 中填写 editor.url / editor.username / editor.password 后，调用 launch_browser 即可自动打开 IDE 并登录。
`);

  return { targetDir };
}
