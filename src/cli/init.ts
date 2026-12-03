import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_CONFIG } from "../workspace/context.js";
import { compareSemver, getCurrentPackageVersion } from "../runtime/managed-runtime.js";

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
    const configData = {
      port: options.port ?? DEFAULT_CONFIG.port,
      urlMatch: options.urlMatch ?? DEFAULT_CONFIG.urlMatch,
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
      componentsDir: DEFAULT_CONFIG.componentsDir,
      presetsDir: DEFAULT_CONFIG.presetsDir,
    };
    fs.writeFileSync(configPath, JSON.stringify(configData, null, 2), "utf-8");
    log(`[agent-core] 创建配置文件: ${configPath}`);
  } else {
    log(`[agent-core] 配置文件已存在: ${configPath}`);
  }

  // 2. 生成 tsconfig.json (支持工作区内 TS 类型推断与检查)
  const tsconfigPath = path.join(targetDir, "tsconfig.json");
  if (!fs.existsSync(tsconfigPath)) {
    const tsconfigData = {
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        skipLibCheck: true,
      },
      include: ["components/**/*", "presets/**/*"],
    };
    fs.writeFileSync(tsconfigPath, JSON.stringify(tsconfigData, null, 2), "utf-8");
    log(`[agent-core] 创建 TS 配置: ${tsconfigPath}`);
  }

  // 3. 生成 .gitignore
  const gitignorePath = path.join(targetDir, ".gitignore");
  if (!fs.existsSync(gitignorePath)) {
    const gitignoreContent = `node_modules/
dist/
*.log
`;
    fs.writeFileSync(gitignorePath, gitignoreContent, "utf-8");
    log(`[agent-core] 创建 .gitignore: ${gitignorePath}`);
  }

  // 4. 创建 components/ 目录并复制内置基础原子组件规范 (Text, Tag, Button, Container)
  const componentsDir = path.join(targetDir, DEFAULT_CONFIG.componentsDir);
  if (!fs.existsSync(componentsDir)) {
    fs.mkdirSync(componentsDir, { recursive: true });
  }

  // 尝试从 templates/components 复制初始原子组件资产
  const templateComponentsDir = path.resolve(__dirname, "../../templates/components");
  if (fs.existsSync(templateComponentsDir)) {
    const templateFiles = fs.readdirSync(templateComponentsDir);
    for (const file of templateFiles) {
      const srcPath = path.join(templateComponentsDir, file);
      const destPath = path.join(componentsDir, file);
      if (overwriteAssets || !fs.existsSync(destPath)) {
        fs.copyFileSync(srcPath, destPath);
      }
    }
    log(`[agent-core] ${overwriteAssets ? "更新" : "注入"}内置组件规范 (共 129 个): ${componentsDir}`);
  }

  const readmePath = path.join(componentsDir, "README.md");
  if (overwriteAssets || !fs.existsSync(readmePath)) {
    const readmeContent = `# Oasis 组件规范资产 (Code-as-Asset)

本目录内置了 Oasis 129 个完整组件规范（全量覆盖基础排版、布局容器、表单与条件控件、子表单、数据表格、数据服务、图表与关系图、审批/工作流/看板、日历排班、业务专有组件及复合组件内部槽位/模板节点），
每个组件包含严格的 TypeScript 类型接口定义、合法枚举联合类型及推荐配置预设。
Agent 接入后可直接按此规范生成和修改页面 UI。
`;
    fs.writeFileSync(readmePath, readmeContent, "utf-8");
  }

  // 5. 创建 presets/ 目录及初始模板
  const presetsDir = path.join(targetDir, DEFAULT_CONFIG.presetsDir);
  if (!fs.existsSync(presetsDir)) {
    fs.mkdirSync(presetsDir, { recursive: true });
  }
  const presetSamplePath = path.join(presetsDir, "page-templates.ts");
  if (overwriteAssets || !fs.existsSync(presetSamplePath)) {
    const presetSampleContent = `/**
 * Oasis 页面与复杂组件预设模板（沉淀自真实项目页面结构）
 */

export interface PageLayoutPreset {
  name: string;
  description: string;
  structure: Record<string, unknown>;
}

export const listManagePagePreset: PageLayoutPreset = {
  name: "企业级列表管理页",
  description: "顶部筛选 Form + 操作栏 + GridPlus 数据表格 + 新增/编辑 Dialog",
  structure: {
    root: "PageRoot",
    sections: [
      "Container(筛选栏: Form + 搜索/重置 Button)",
      "GridPlus(列表主体 + globalOperationConfig/rowOperationConfig)",
      "Dialog(新增/编辑弹窗: Form -> FormItemContainer -> 字段控件)",
    ],
  },
};

export const detailTabPagePreset: PageLayoutPreset = {
  name: "企业级多页签详情页",
  description: "顶部标题/StateModel + ServiceData/Step 阶段条 + Tab(基本信息 Collapse+Form / 子表 GridPlus / 变更日志 Timeline) + 底部操作栏",
  structure: {
    root: "PageRoot",
    header: [
      "Container(标题 Text + StateModel/Button)",
      "ServiceData -> Step(labelPlacement: vertical, isPercent: true)",
    ],
    body: "Tab -> [基本信息(Collapse -> Form + GridPlus), 关联列表(GridPlus + Dialog), 变更日志(Timeline)]",
    footer: "Container(底部按钮组: Button 保存/返回)",
  },
};

export const drawerDetailPagePreset: PageLayoutPreset = {
  name: "列表 + 侧滑抽屉详情/代码预览页",
  description: "GridPlus 列表 + Dialog(CRUD 表单) + Drawer(Tab + Descriptions/CodeEditor 侧滑预览)",
  structure: {
    root: "PageRoot",
    sections: [
      "GridPlus(列表主体 + 行内查看详情 Button)",
      "Dialog(新增/编辑弹窗: Form -> FormItemContainer -> 字段控件)",
      "Drawer(侧滑详情: Tab -> Descriptions / CodeEditor)",
    ],
  },
};
`;
    fs.writeFileSync(presetSamplePath, presetSampleContent, "utf-8");
  }

  // 6. 创建或更新 AGENTS.md 及 Trae 原生项目规则 (.trae/rules/oasis.md)
  const agentsMdContent = `# Oasis Low-Code Project Instructions

本工作区是一个 Oasis 低代码可视化页面编排工程。

## 可用 MCP 工具集 (oasis-editor)
你拥有对浏览器与 Oasis 画布的直接读写工具（**无需用户指定工具名**，按场景自动选用）：
- \`launch_browser\`: 启动或连接调试 Chrome 浏览器；若工作区配置了 \`editor.url\` / 账号密码会自动打开 IDE 并登录
- \`open_blank_canvas\`: 自动执行【工程 -> 开始工作 -> 新建空白页面】，重置并进入全新空白画布。当刚进入 IDE 页面、画布 Bridge 未就绪或用户要求新建空白页面时直接调用
- \`open_page\`: 按页面名称直接打开 IDE 中已存在的历史页面进入画布编辑态并自动尝试锁定
- \`inspect_be\`: 轻量只读查询 Oasis 业务实体（BE）列表、字段定义与码表枚举选项（搭 \`GridPlus\` / \`Form\` 前优先调用，省去猜接口）
- \`inspect_ui_tree\`: 查看画布组件树（推荐 \`mode: "outline"\`，低 Token 消耗）
- \`batch_edit_ui_tree\`: 批量顺序修改画布组件树（支持 \`$tempId\`，搭建页面/弹窗整棵子树时优先使用）
- \`edit_ui_tree\`: 单步编辑画布（\`insert\` / \`update\` / \`move\` / \`delete\`）
- \`get_ui_components\` / \`get_component_def\`: 查看可用组件列表与属性定义/预设
- \`click_ui_element\`: 点击/高亮选中画布中的节点
- \`save_page\`: 在 IDE 中保存当前页面并获取 \`PagesId\`
- \`mount_menu\`: 一站式将已保存页面挂载到真实业务应用菜单并刷新缓存（未打开应用且未配置 \`preview.url\` 时会立刻返回引导，不再盲目调一堆接口）
- \`inspect_page\` / \`interact_page\`: 仅用于真实业务应用或预览页的精简状态验收（登录态、报错、表格行数、按钮/菜单/输入框摘要）与交互测试（按文本点击菜单/行按钮、兼容 React 受控表单的输入/下拉选择、等待渲染），IDE 画布仍使用 \`inspect_ui_tree\` / \`edit_ui_tree\`
- \`evaluate_browser\` / \`inspect_network\` / \`page_fetch\`: 在指定浏览器标签页执行自定义 JS 诊断、检查网络请求或通过 IDE Bridge / 同源会话调用后台接口

## 组件资产规范 (components/)
- \`Container\`: 通用布局容器组件（支持 Flex / Grid 布局与间距）。
- \`Text\`: 文本节点，提供 pageTitle、sectionTitle、body、secondary 等预设。
- \`Tag\`: 状态胶囊节点，提供 success、warning、error 等预设。
- \`Button\`: 操作按钮节点，提供 primaryAction、secondaryAction、dangerDelete 等预设。
- \`Form\` / \`FormItemContainer\`: 表单容器与等宽分栏容器；简单 1~3 列等宽分栏可用 \`FormItemContainer\`，复杂布局（分组、\`gap\`、跨列等）可直接在 \`Form\` 下使用 \`Container\`。
- \`GridPlus\` / \`Grid\`: 企业级数据表格，支持 BE 元数据查询、分页、排序、筛选、行内编辑与 CRUD 操作。
- \`Dialog\` / \`Drawer\`: 模态对话框与侧滑抽屉容器，分别支持 \`headTitle\`/\`footerContent\` 与 \`DrawerExtra\`/\`DrawerFooter\`。
- \`PageRoot\`: 页面根节点（\`ROOT\`），承载 \`bmName\`、作用域 \`css\` 与默认 BE 上下文。
- \`DetailsPageContainer\` / \`Card\` / \`Tab\` / \`Collapse\` / \`Dropdown\` / \`Descriptions\`: 详情页三段式框架、卡片、标签页、折叠面板、下拉菜单与描述列表。
- \`Input\` / \`Transform\` / \`Select\` / \`AutoComplete\` / \`TreeSelect\` / \`DatetimePicker\` / \`CheckBox\` / \`Radio\` / \`Switch\` / \`Prompt\` / \`SingleUpload\` / \`FileUpload\` / \`CodeEditor\` / \`ColorPicker\`: 常用表单与专业输入控件。
- \`Image\` / \`Icon\` / \`Transfer\` / \`Tree\` / \`IteratorContainer\` / \`ServiceData\` / \`Step\` / \`StepPlus\` / \`StateModel\` / \`Timeline\`: 图片、图标、穿梭框、树形控件、循环渲染容器、数据服务、阶段步骤条、状态模型与时间线。
详细设计规范与排版菜谱见 \`components/COMPONENTS.md\`、接口与详情加载指南见 \`components/DATA_AND_API.md\`、页面模板见 \`presets/page-templates.ts\`。

## 行为准则（自动执行，无需用户在提示词中写技术细节）
即使用户只用自然语言描述业务需求（如“配置一个版本发布清单页面并挂到应用里验收”），也必须自动遵守以下全部工程规范：
1. **自动启动与建画布（严禁反复开关浏览器）**：
   - 始终通过 MCP 工具 \`launch_browser\` 探测或拉起调试 Chrome，**严禁在终端执行 Chrome 启动/杀死/重启命令，也不要反复关闭再打开浏览器**；浏览器已在运行时直接复用其标签页；
   - 尚未进入画布或需新建页面时自动调用 \`open_blank_canvas\` 初始化空白画布（详见 \`.agents/skills/start/SKILL.md\` 与 \`oasis-blank-canvas/SKILL.md\`）；编辑已有页面时直接调用 \`open_page\`；
2. **先看后改、批量搭建**：优先调用 \`inspect_ui_tree\` 查看当前画布节点 ID，结合 \`components/\` 规范与预设，优先使用 \`batch_edit_ui_tree\` 一次搭建整棵子树；
3. **布局防踩坑（\`Container\` 与 \`Form\`）**：
   - \`Container\` 运行时默认 \`flexRatio: 1\`，**所有无需拉伸的容器**（顶栏、工具栏、列表行、卡片、右侧按钮组、流式卡片等）**必须显式设置 \`flexRatio: 0\`**；纵向页面骨架容器需设置 \`flexAlignItems: "flex-start"\` + \`style: { alignItems: "stretch" }\`（参考 \`containerPresets.verticalStack\`）；
   - \`Form\` 使用 \`layout: "vertical"\`（尤其是弹窗/抽屉内表单）时，**必须显式设置 \`labelWidth: "auto"\`**，否则默认 \`"6span"\` 会注入 \`ant-col-18\` 导致输入框只占 75% 宽度；
4. **配置 \`Dialog\` / \`Drawer\` 时**：IDE 设计态不会直接唤起弹窗或抽屉，配置完后不要去点击触发按钮或调用 \`click_ui_element\` 试图打开验证，直接通过 \`batch_edit_ui_tree\` / \`edit_ui_tree\` 往 \`Dialog\` / \`Drawer\` 节点内插入子组件即可；
5. **按需保存与预览验收（\`oasis.config.json\` -> \`preview.auto\`）**：
   - 将「改画布 → 保存 → 应用验收」解耦，**不要每做一步微调都强制保存或切应用验收**；
   - **当 \`preview.auto !== false\`（默认 \`true\`）时，按用户意图分级执行**：
     1. **局部修改 / 分步搭建中间步骤**（如“加个列”“调间距”“改按钮样式”“补个弹窗表单”等未明确要求保存或验收的增量编辑）：**只操作 IDE 画布**，完成后用 \`inspect_ui_tree\` 确认结构无误即汇报，**不自动调用 \`save_page\`，也不切到真实应用验收**；
     2. **阶段性保存**（如用户明确说“保存一下”“先保存”）：**仅调用 \`save_page\`**，不挂载菜单、不切应用验收；
     3. **预览 / 真实应用验收**（用户明确要求“预览”“挂菜单”“保存并验收”，或一次性下达“从零新建完整页面并交付”的端到端需求）：按 \`.agents/skills/preview/SKILL.md\` 依次调用 \`save_page\` → \`mount_menu\` → \`inspect_page\` / \`interact_page\` + \`inspect_network\` 验收；
   - **当 \`preview.auto === false\` 时**：严格**只在 IDE 中操作画布**，不主动保存、挂载菜单或打开预览页（除非用户在当次指令中明确要求）。
6. **工作区配置按需更新（\`oasis.config.json\`）**：当用户明确要求切换环境、更改默认 IDE/预览地址或开关 \`preview.auto\` 时，可直接修改 \`oasis.config.json\`（修改即时生效，无需重启 MCP）；不要在用户仅临时访问其他地址时静默覆盖已有配置。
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
  const templateSkillsDir = path.resolve(__dirname, "../../templates/skills");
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
已刷新: AGENTS.md、.agents/skills/、.trae/rules/oasis.md、.trae/skills/、components/、presets/page-templates.ts
已完整保留: oasis.config.json、tsconfig.json、.gitignore
`);
    return { targetDir };
  }

  log(`
🎉 Oasis Agent 工作区初始化成功！
工作目录: ${targetDir}
已内置组件规范: components/ (共 129 个，详见 components/COMPONENTS.md、components/DATA_AND_API.md、components/RUNTIME_GLOBALS.md 与 components/RUNTIME_CONTEXT.md)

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
