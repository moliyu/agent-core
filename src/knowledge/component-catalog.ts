import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const NON_COMPONENT_TS_FILES = new Set([
  "types",
  "index",
  "runtime-context",
  "runtime-globals",
]);

let cachedTemplatesDir: string | null = null;
let cachedComponentNames: Set<string> | null = null;

/**
 * 定位内置 templates/components 目录（兼容 src/ 与 dist/ 两种运行路径）
 */
export function getBuiltInComponentsDir(): string {
  if (cachedTemplatesDir && fs.existsSync(cachedTemplatesDir)) {
    return cachedTemplatesDir;
  }
  const candidates = [
    path.resolve(__dirname, "../../templates/components"),
    path.resolve(__dirname, "../../../templates/components"),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) {
      cachedTemplatesDir = dir;
      return dir;
    }
  }
  return candidates[0];
}

/**
 * 列出内置全部组件名（来自包内 templates/components/*.ts）
 */
export function listBuiltInComponents(): string[] {
  if (cachedComponentNames) {
    return Array.from(cachedComponentNames).sort();
  }
  const dir = getBuiltInComponentsDir();
  const names = new Set<string>();
  if (fs.existsSync(dir)) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
      const base = entry.name.slice(0, -3);
      if (NON_COMPONENT_TS_FILES.has(base)) continue;
      names.add(base);
    }
  }
  cachedComponentNames = names;
  return Array.from(names).sort();
}

export function isKnownComponentType(componentType: string): boolean {
  if (!cachedComponentNames) {
    listBuiltInComponents();
  }
  return cachedComponentNames!.has(componentType);
}

/**
 * 从原始 TypeScript 组件契约生成“去冗长噪声但保留全部属性名与枚举类型”的紧凑契约。
 * 目的：体积缩减 55%~75%，但 100% 保留所有属性与联合类型枚举，避免二次查 detail="full"。
 */
export function compactTypeScriptContract(rawTs: string): string {
  let out = rawTs;

  // 1. 移除开头的 ./types.js import（Agent 已知通用类型）
  out = out.replace(/^import\s+type\s+\{[^}]+\}\s+from\s+["']\.\/types\.js["'];?\s*\n+/gm, "");

  // 2. 剥离顶层 JSDoc 中超长的 @usageGuidelines 段落，保留 @description 一句话概述
  out = out.replace(/(\n\s*\*\s*@usageGuidelines[\s\S]*?)(?=\n\s*\*\/)/g, "");

  // 3. 移除冗长的 export const xxxPresets = { ... }; 对象字面量（保留 preset 名称提示即可）
  const presetMatch = out.match(/export\s+const\s+(\w+Presets)\s*=\s*\{([\s\S]*?)\n\};/);
  if (presetMatch) {
    const presetVarName = presetMatch[1];
    const presetBody = presetMatch[2];
    const presetKeys = Array.from(presetBody.matchAll(/^\s{2}(\w+)\s*:/gm)).map((m) => m[1]);
    const replacement =
      presetKeys.length > 0
        ? `// Available ${presetVarName}: ${presetKeys.join(", ")}`
        : "";
    out = out.replace(
      /(?:\/\*\*(?:(?!\*\/)[\s\S])*\*\/\s*)?export\s+const\s+\w+Presets\s*=\s*\{[\s\S]*?\n\};/g,
      replacement
    );
  }

  // 4. 压缩多行 JSDoc 注释为单行（仅针对字段上方的短注释）
  out = out.replace(/\/\*\*\s*\n\s*\*\s*([^\n*@]+?)\s*\n\s*\*\//g, "/** $1 */");

  // 5. 压缩多余空行
  out = out.replace(/\n{3,}/g, "\n\n").trim();

  return out;
}

export interface ComponentContractResult {
  componentType: string;
  found: boolean;
  detail: "compact" | "full";
  code?: string;
  error?: string;
}

const BUILT_IN_DOC_ALIASES: Record<string, string> = {
  data_and_api: "DATA_AND_API.md",
  "data_and_api.md": "DATA_AND_API.md",
};

/**
 * 读取内置 Markdown 文档（如 DATA_AND_API），直接从 npm 包内 templates/components 读取，零落盘且始终与运行版本一致
 */
export function getBuiltInDoc(docName: string): {
  found: boolean;
  docName: string;
  content?: string;
} {
  const key = docName.trim().toLowerCase();
  const fileName = BUILT_IN_DOC_ALIASES[key];
  if (!fileName) {
    return { found: false, docName };
  }
  const filePath = path.join(getBuiltInComponentsDir(), fileName);
  if (!fs.existsSync(filePath)) {
    return { found: false, docName };
  }
  return {
    found: true,
    docName: fileName.replace(/\.md$/i, ""),
    content: fs.readFileSync(filePath, "utf-8"),
  };
}

/**
 * 读取指定组件的契约（默认从包内 templates/components 读取，始终与当前运行版本一致）
 */
export function getComponentContract(
  componentType: string,
  options: { detail?: "compact" | "full"; fallbackWorkspaceDir?: string } = {}
): ComponentContractResult {
  const detail = options.detail || "compact";
  const builtInDoc = getBuiltInDoc(componentType);
  if (builtInDoc.found && builtInDoc.content !== undefined) {
    return {
      componentType: builtInDoc.docName,
      found: true,
      detail,
      code: builtInDoc.content,
    };
  }
  const safeName = componentType.replace(/[^a-zA-Z0-9_$-]/g, "_");
  const builtInPath = path.join(getBuiltInComponentsDir(), `${safeName}.ts`);

  let raw: string | null = null;
  if (fs.existsSync(builtInPath)) {
    raw = fs.readFileSync(builtInPath, "utf-8");
  } else if (options.fallbackWorkspaceDir) {
    const wsPath = path.join(options.fallbackWorkspaceDir, `${safeName}.ts`);
    if (fs.existsSync(wsPath)) {
      raw = fs.readFileSync(wsPath, "utf-8");
    }
  }

  if (raw === null) {
    const all = listBuiltInComponents();
    const lower = componentType.toLowerCase();
    const suggestions = all.filter((n) => n.toLowerCase().includes(lower)).slice(0, 6);
    return {
      componentType,
      found: false,
      detail,
      error:
        suggestions.length > 0
          ? `未找到组件 [${componentType}]，相近组件: ${suggestions.join(", ")}`
          : `未找到组件 [${componentType}]，请通过 get_component_def({ query: "..." }) 检索可用组件名。`,
    };
  }

  return {
    componentType,
    found: true,
    detail,
    code: detail === "full" ? raw : compactTypeScriptContract(raw),
  };
}

/**
 * 按关键字检索匹配的组件名列表
 */
export function searchBuiltInComponents(query: string, limit = 20): string[] {
  const q = query.trim().toLowerCase();
  const all = listBuiltInComponents();
  if (!q) return all.slice(0, limit);

  const exactOrPrefix: string[] = [];
  const contains: string[] = [];
  const docMatch: string[] = [];
  const dir = getBuiltInComponentsDir();

  for (const name of all) {
    const lower = name.toLowerCase();
    if (lower === q || lower.startsWith(q)) {
      exactOrPrefix.push(name);
    } else if (lower.includes(q)) {
      contains.push(name);
    } else {
      try {
        const head = fs.readFileSync(path.join(dir, `${name}.ts`), "utf-8").slice(0, 800);
        if (head.toLowerCase().includes(q)) {
          docMatch.push(name);
        }
      } catch {
        // ignore
      }
    }
  }

  return [...exactOrPrefix, ...contains, ...docMatch].slice(0, limit);
}

/**
 * 生成写入用户工作区的轻量单文件速查卡（<= 8KB），替代旧版平铺 137 个 .ts 文件
 */
export function generateQuickRefMarkdown(): string {
  const all = listBuiltInComponents();
  return `# Oasis 低代码组件与编排速查卡（QUICKREF）

> 全部 **${all.length}** 个组件的完整 TypeScript 契约已内嵌在 \`oasis-editor\` MCP 中，**无需翻找本地源码**。需要某几个组件的完整属性与枚举时，一次批量调用即可：
> \`get_component_def({ componentTypes: ["GridPlus", "Dialog", "Form", "Input"] })\`

---

## 一、推荐工作流（最快 3~4 轮完成一页）

1. **进画布**：新页直接调 \`open_blank_canvas\`，老页调 \`open_page({ name })\`（均自动复用浏览器并直接返回当前画布 \`outline\`，无需先调 \`launch_browser\` / \`inspect_ui_tree\`）。
2. **查数据**：涉及业务实体（BE）列表/表单前，先调 \`inspect_be\` 获取所属业务模块 \`bmName\`（BM 聚合了主 BE 及通过 Link \`父BE/子BE\` 挂载的子 BE，子表/子表单按 Link 配置 \`parentBeName\` + \`parentId\`）、字段名、类型、数据集与码表枚举（**有 BE 绑定时必须在 \`apply_ui_tree\` 传入 \`rootProps: { bmName }\`**）。
3. **一次查全组件契约**：用 \`get_component_def({ componentTypes: [...] })\` 一次性拿齐本页需要的组件完整属性签名。
4. **声明式整树写入**：优先用 \`apply_ui_tree\` 一次提交嵌套页面树（支持 \`children\` 与 \`slots\`），MCP 会自动完成静态校验、确定性属性补齐与浏览器内单次批执行。

---

## 二、\`apply_ui_tree\` 极简示例（CRUD 列表 + 弹窗表单）

\`\`\`json
{
  "parentId": "ROOT",
  "rootProps": { "bmName": "TZTestPerson" },
  "nodes": [
    {
      "id": "$page",
      "type": "Container",
      "props": {
        "display": "block",
        "flexRatio": 0,
        "style": { "padding": "16px", "width": "100%" }
      },
      "children": [
        {
          "type": "Container",
          "props": {
            "display": "block",
            "flexRatio": 0,
            "style": { "display": "flex", "alignItems": "center", "justifyContent": "space-between", "marginBottom": "16px" }
          },
          "children": [
            { "type": "Text", "props": { "text": "人员管理", "fontSize": "20px", "fontWeight": "600" } }
          ]
        },
        {
          "id": "$grid",
          "type": "GridPlus",
          "props": { "alias": "personGrid", "beName": "TZPerson", "columns": [...] }
        },
        {
          "id": "$dialog",
          "type": "Dialog",
          "props": { "alias": "personDialog", "headTitle": "人员信息", "showButton": true, "visible": false, "width": "640px" },
          "children": [
            {
              "id": "$form",
              "type": "Form",
              "props": { "alias": "personForm", "beName": "TZPerson", "layout": "vertical" },
              "children": [
                {
                  "type": "Container",
                  "props": {
                    "display": "block",
                    "flexRatio": 0,
                    "style": { "display": "grid", "gridTemplateColumns": "repeat(2, minmax(0, 1fr))", "columnGap": "16px", "rowGap": "12px", "width": "100%" }
                  },
                  "children": [
                    { "type": "Input", "props": { "displayName": "姓名", "fieldName": "Name", "required": true } }
                  ]
                }
              ]
            }
          ]
        }
      ]
    }
  ]
}
\`\`\`

> **带槽位组件（\`Tab\` / \`Collapse\` / \`Dialog\` / \`Drawer\`）**：直接在节点上传 \`slots\`（如 \`slots: { base: [...], log: [...] }\`），执行器会自动定位/唤醒对应 \`linkedNodes\` 并填充子树。

---

## 三、Top 15 高频组件速查

| 组件 | 用途 | 核心属性 | 说明 |
| :--- | :--- | :--- | :--- |
| **Container** | 普通 \`div\` 布局容器 | \`display: "block"\`, \`flexRatio: 0\`, \`style\` | 当普通 \`div\` 用，Flex/Grid/间距/对齐全写 \`style.*\`；页面外层用块级 \`div\` 避免拉伸按钮 |
| **Text** | 文本/标题 | \`text\`, \`fontSize\`, \`fontWeight\`, \`color\` | 叶子节点 |
| **Button** | 操作按钮 | \`label\`, \`type\`, \`size\`, \`events\` | 叶子节点 |
| **Tag** | 状态胶囊 | \`text\`, \`color\`, \`bordered\` | 叶子节点 |
| **GridPlus** | 企业级 BE 表格 | \`alias\`, \`beName\`, \`columns\`, \`exportFields\`, \`globalOperationConfig\` | 自动补默认字段与 \`Varchar\`；快捷筛选见 \`quickFilterFields\`；导出按 \`exportFields\` 白名单（未配仅表格列） |
| **Dialog** | 模态弹窗 | \`alias\`, \`headTitle\`, \`width\`, \`showButton\`, \`visible\` | 由独立按钮调 \`context[alias].onOpenDialog()\` 唤起；自身保持 \`showButton: true, visible: false\`；支持 \`slots: { headTitle, footerContent }\` |
| **Drawer** | 侧滑抽屉 | \`alias\`, \`title\`, \`width\`, \`showButton\`, \`visible\` | 由独立按钮调 \`context[alias].onShowDrawer()\` 唤起；自身保持 \`showButton: true, visible: false\`；支持 \`slots: { DrawerExtra, DrawerFooter }\` |
| **Form** | 表单容器 | \`alias\`, \`beName\`, \`layout\`, \`columns\`, \`rules\` | \`layout: "vertical"\` 时 MCP 自动补 \`labelWidth: "auto"\`；多列带间距推荐下挂 Grid \`Container\` |
| **Input** | 单行文本 | \`displayName\`, \`fieldName\`, \`placeholder\`, \`required\` | 表单控件 |
| **InputNumber** | 数字输入 | \`displayName\`, \`fieldName\`, \`min\`, \`max\`, \`precision\` | 表单控件 |
| **Select** | 下拉选择 | \`displayName\`, \`fieldName\`, \`options\`, \`beName\` | 支持码表枚举 |
| **DatetimePicker** | 日期/时间 | \`displayName\`, \`fieldName\`, \`type\`, \`isRange\`, \`format\` | 表单控件 |
| **Tab** | 标签页 | \`alias\`, \`tabItem\`, \`defaultTabActiveKey\`, \`tabType\` | 通过 \`slots: { [key]: [...] }\` 填充各页签 |
| **Collapse** | 折叠面板 | \`alias\`, \`collapseItem\`, \`defaultActiveKey\` | 通过 \`slots: { [key]: [...] }\` 填充各面板 |
| **ServiceData** | 数据服务 | \`alias\`, \`dataSourceType\`, \`customFunction\`, \`beName\` | 保持可见并包裹数据消费组件 |

---

## 四、MCP 自动规范化（无需死记避坑规则）
写入画布前，MCP 会自动处理以下确定性规则并在返回体 \`appliedFixes\` 中显式回显：
- 自动清理所有 \`null\` 属性；
- \`Form\` 设 \`layout: "vertical"\` 时自动补 \`labelWidth: "auto"\`、\`isFinishGuide: true\`、\`type: "be"\`，无 \`beName\` 时剔除非法 BE 绑定字段；
- \`Container\` 传了固定 \`width\`/\`height\` 时自动补 \`widthType\`/\`heightType: "fixed"\`；
- \`GridPlus\` 自动补齐 \`isFinishGuide: true\`、按钮必填默认字段、缺省列 \`type: "Varchar"\`，并将 \`format: "tag"\` 转为 \`cellRender: "tag", format: "none"\`；
- \`FormItemContainer\` 自动剥离不支持的 \`gap\`/\`style\`。

---

## 五、元数据层级与接口速查（BM / BE / Link / BS）
- **BM / BE / Link**：\`PageRoot.bmName\` 定业务模块边界，内含 1 个主 BE（\`isPrimary: true\`）及 Link（\`父BE/子BE\`）挂载的子 BE（子表/子表单配 \`beName\` + \`parentBeName\` + \`parentId\`）。
- **字段性质（\`fieldProperties\`）**：\`GridPlus.columns\` 透传 \`inspect_be\` 的 \`type\`/\`fieldProperties\`/\`joinType\`/\`controlType\`/\`transformCode\`/\`promptName\`。后端字段能力矩阵：
  - \`Standard\`/\`ForeignId\`/\`SReference\`：可筛选、排序、导出；仅 \`Standard\` 与带 \`extend\` 的非 \`systemField\` \`SReference\` 可写（\`Form\`）。
  - \`MReference\`：**可排序**；经典 \`condition\` 可筛选，GridPlus 高级搜索/快捷筛选（\`conditionBuilder\`）不支持。
  - \`StaticCalculated\`：可筛选、排序、导出；只读。\`Calculated\`：筛选 NPE、排序非法 SQL，仅可导出；只读。
  - \`Vertical\`（纵表字段）：\`searchList\` 不加载（列恒空）、筛选被忽略、不可排序导出，仅 \`searchObj\` 可见。
  - 多语言列排序不回退主表值；加密字段仅支持 \`01\`（EQ）筛选。
- **Prompt / Transform / 迁移项目**：Prompt 查 \`inspect_be.prompts\`，缺失调 \`create_prompt\`；转换值用 \`ensure_transforms\`/\`delete_transforms\`；5 个写工具（\`ensure_messages\`/\`create_prompt\`/\`ensure_transforms\`/\`save_page\`/\`mount_menu\`）成功后仅暂存到 \`.oasis-pending-migration.json\`，收尾先 \`manage_migration_project({ action: "list_pending" })\` 给用户确认（可 \`remove_pending\`/\`clear_pending\`），再 \`sync_pending\` 批量同步。
- **消息集合（国际化）**：\`PageRoot\` 按 \`bmName\` 加载各 BE 同名集合到 \`context.l\`。先 \`ensure_messages({ bmName })\` 复用，缺失调 \`ensure_messages({ collectionCode, items })\` 补齐中英文（清理用 \`delete_messages\`）：静态属性用 \`{ "_type": "MessageCollection", "value": "<Collection>.<Code>" }\`，脚本用 \`context.l.get('<Collection>.<Code>')\`。
- **\`request({ url, method, params/data })\`（省 \`/api\`）**：主实体 \`/com/{bm}/{be}/(searchList|searchObj/{id}|addObj|updateObj/{id}|deleteObj/{id})\`；子实体 \`/com/{bm}/{parentBe}/{parentBeId}/{be}/...\`；BE 动作 \`POST /com/be/{be}/action-execute/{actionCode}\`（管理端调试入口，业务页优先 BS/标准 CRUD，需确认生产可用）；BS 动作 \`POST /bs/{bsName}/{actionCode}\`（权限码 \`BS:{bsName}:{actionCode}\`；须 \`isOpen=true\` 否则 403；不自动开事务；403 先查权限再查 \`isOpen\`）。\`condition\` 键必须成对（Field-operator + Field-value，两位数字码 01-16，漏传会静默查全表），细则见 DATA_AND_API §1.3。

---

## 六、脚本与联动极简速查
- **\`JSExpression\`**：\`{ "_type": "JSExpression", "value": "return ...;", "defaultValue": ... }\`，须带 \`return\`；表单联动读响应式 \`context.form?.data\`，勿用 \`getFormFields()\`。
- **\`events\`**：\`[{ "trigger": "onChange" | "onClick" | "onConfirm", "code": "..." }]\`，入参 \`params[0]\`/\`params[1]\`，回调读写用 \`getFormFields()\`/\`setFormFields({ ... })\`。
- **跨页联动（\`PageRoot.onLoad\` + \`pageAlias\` + \`router.remove()\`）**：列表页 \`ROOT.events\` 配 \`trigger: "onLoad"\`（仅 App 生效）调 \`pageAlias.publish('xxx.refresh', () => { context.<grid>?.refreshGrid(); })\`（须用箭头函数读 \`context\` 防旧闭包，卸载自动注销）；详情页保存后调 \`pageAlias.invoke('xxx.refresh')\` + \`router.remove()\`（\`.then(res => ...)\` 非 \`async\` 回调直接同步调用勿写 \`await\`；默认 \`onActivate\` 切回合流，可选 \`immediate\`，跨窗口走按站点+应用隔离的 \`BroadcastChannel\`；可用 \`unpublish/has/list\`）。

---

## 七、全部内置组件清单（共 ${all.length} 个）

${all.map((n) => `\`${n}\``).join(" · ")}
`;
}
