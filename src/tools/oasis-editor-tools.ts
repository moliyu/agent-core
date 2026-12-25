import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { OasisEditorBridge } from "../bridge/oasis-editor-bridge.js";
import { PageBridge } from "../bridge/page-bridge.js";
import {
  BrowserSessionProvider,
  getActiveBrowserSessionProvider,
} from "../bridge/page-transport.js";
import { WorkspaceContext } from "../workspace/context.js";
import { openBlankCanvas, openExistingPage, ensureIdeReady, savePage, deletePage } from "../bridge/ide-actions.js";
import { mountMenu, deleteMenu } from "../bridge/menu-actions.js";
import { createPrompt } from "../bridge/prompt-actions.js";
import { ensureMessages, deleteMessages } from "../bridge/message-actions.js";
import { ensureTransforms, deleteTransforms } from "../bridge/transform-actions.js";
import { ensureDatasets, deleteDatasets } from "../bridge/dataset-actions.js";
import { syncTableMetadata } from "../bridge/table-sync-actions.js";
import { ensureBe } from "../bridge/be-actions.js";
import { ensureBm } from "../bridge/bm-actions.js";
import {
  inspectAction,
  saveAction,
  testAction,
} from "../bridge/groovy-actions.js";
import { manageMigrationProject } from "../bridge/migration-actions.js";
import { stagePendingMigrationItem } from "../bridge/migration-staging.js";
import {
  compileDeclarativeTree,
  DeclarativeTreeNode,
  normalizeComponentProps,
} from "../bridge/tree-compiler.js";
import {
  getBuiltInDoc,
  getComponentContract,
  listBuiltInComponents,
  searchBuiltInComponents,
} from "../knowledge/component-catalog.js";
import {
  BrowserTabSummary,
  findMatchingBrowserTab,
  isBlankTabUrl,
} from "../bridge/cdp-tabs.js";
export {
  findMatchingBrowserTab,
  isBlankTabUrl,
  type BrowserTabSummary,
} from "../bridge/cdp-tabs.js";
import { ChromeLauncher } from "../cdp/chrome-launcher.js";
import { OasisAgentCore, isNonEditorTarget } from "../index.js";

export type ToolExecutionMode =
  | "offline"
  | "page"
  | "ide_lifecycle"
  | "editor_read"
  | "editor_mutation";

export interface ToolExecutionContext {
  workspace: WorkspaceContext;
  pageBridge?: PageBridge;
  /** 可选：按需获取当前已连接的实时 IDE Bridge（用于静态知识库未收录新版本组件时动态兜底查询） */
  getLiveEditor?: () => Promise<OasisEditorBridge | null>;
  /** 可选：生命周期工具按需获取或切换目标环境的 PageBridge */
  getOrInitPageBridge?: (
    excludeTargetIds?: string[],
    overrideEditorUrl?: string
  ) => Promise<PageBridge>;
  /** 可选：生命周期工具初始化画布后同步更新活跃 EditorBridge */
  onEditorReady?: (editor: OasisEditorBridge) => void;
  /** 可选：持久化最近一次成功连接的 IDE targetId / URL */
  saveLastTargetId?: (targetId?: string, url?: string) => void;
  /** 可选：Studio 无 CDP 会话提供器 */
  sessionProvider?: BrowserSessionProvider;
}

export interface AgentToolDefinition {
  name: string;
  description: string;
  executionMode?: ToolExecutionMode;
  requiresEditor?: boolean;
  requiresPageOnly?: boolean;
  parameters: z.ZodTypeAny;
  execute: (
    editor: OasisEditorBridge,
    args: any,
    context?: ToolExecutionContext
  ) => Promise<any>;
}

export function resolveToolExecutionMode(
  tool: AgentToolDefinition,
  args?: Record<string, any>
): ToolExecutionMode {
  if (
    tool.name === "get_ui_components" &&
    typeof args?.componentType === "string" &&
    getBuiltInDoc(args.componentType).found
  ) {
    return "offline";
  }
  if (tool.executionMode) return tool.executionMode;
  if (tool.requiresEditor === false) return "offline";
  if (tool.requiresPageOnly) return "page";
  return "editor_read";
}

function withMigrationStaging<T extends Record<string, any>>(
  workspace: WorkspaceContext,
  res: T,
  item: {
    type: string;
    configId: string;
    label?: string;
    sourceTool: string;
  },
  stage?: boolean
): T & { pendingMigration: ReturnType<typeof stagePendingMigrationItem> } {
  const pendingMigration = stagePendingMigrationItem(workspace.rootDir, item, {
    stage,
    defaultTarget: {
      projectId: workspace.config.migration?.projectId,
      projectName: workspace.config.migration?.projectName,
    },
  });
  return { ...res, pendingMigration };
}

export function formatTreeOutline(
  serializedNodes: Record<string, any>,
  selectedNodeId?: string
): string {
  const nodeEntries = Object.entries(serializedNodes);
  if (nodeEntries.length === 0) return "(页面为空，没有任何节点)";

  let rootId = "ROOT";
  if (!serializedNodes[rootId]) {
    const candidate = nodeEntries.find(
      ([_, node]) => !node.parent || !serializedNodes[node.parent]
    );
    rootId = candidate ? candidate[0] : nodeEntries[0][0];
  }

  const lines: string[] = [];

  const traverse = (nodeId: string, depth: number) => {
    const node = serializedNodes[nodeId];
    if (!node) return;

    const indent = "  ".repeat(depth);
    const typeName = node.type?.resolvedName || node.displayName || "Unknown";
    const isSelected = nodeId === selectedNodeId ? " *" : "";

    const props = node.props || {};
    const propDetails: string[] = [];

    if (typeName === "Text") {
      const textVal =
        typeof props.text === "object" ? props.text?.value || "[表达式]" : props.text;
      if (textVal !== undefined) propDetails.push(`text="${textVal}"`);
    } else if (typeName === "Tag") {
      const contentVal =
        typeof props.content === "object"
          ? props.content?.value || "[表达式]"
          : props.content;
      if (contentVal !== undefined) propDetails.push(`content="${contentVal}"`);
      if (props.tagColor) propDetails.push(`color="${props.tagColor}"`);
    } else if (typeName === "Button") {
      const labelVal =
        typeof props.label === "object"
          ? props.label?.value || "[表达式]"
          : props.label;
      if (labelVal !== undefined) propDetails.push(`label="${labelVal}"`);
      if (props.theme && props.theme !== "primary") propDetails.push(`theme="${props.theme}"`);
      if (props.variant && props.variant !== "solid") propDetails.push(`variant="${props.variant}"`);
    } else if (typeName === "Container") {
      const display = props.display || "block";
      if (display === "flex") {
        propDetails.push(`flex ${props.flexDirection || "row"}`);
        if (props.gap && props.gap !== "0") propDetails.push(`gap: ${props.gap}`);
        if (props.flexJustifyContent && props.flexJustifyContent !== "center") {
          propDetails.push(`justify: ${props.flexJustifyContent}`);
        }
      } else {
        propDetails.push(display);
      }
    }

    const detailStr = propDetails.length > 0 ? ` [${propDetails.join(", ")}]` : "";
    lines.push(`${indent}- ${nodeId} (${typeName})${isSelected}${detailStr}`);

    if (Array.isArray(node.nodes)) {
      for (const childId of node.nodes) {
        traverse(childId, depth + 1);
      }
    }
    if (node.linkedNodes && typeof node.linkedNodes === "object") {
      for (const linkedId of Object.values(node.linkedNodes)) {
        if (typeof linkedId === "string") {
          traverse(linkedId, depth + 1);
        }
      }
    }
  };

  traverse(rootId, 0);
  return lines.join("\n");
}

export const inspectUiTreeTool: AgentToolDefinition = {
  name: "inspect_ui_tree",
  executionMode: "editor_read",
  description:
    "检查当前页面的 UI 组件树。支持树状精简大纲 ('outline')、读取整个页面快照 ('snapshot')、指定节点详情 ('node') 或当前选中节点 ('selected')。",
  parameters: z.object({
    mode: z
      .enum(["outline", "snapshot", "node", "selected"])
      .default("outline")
      .describe(
        "查询模式：'outline' (默认/推荐) 获取低 Token 消耗的精简层级大纲；'snapshot' 获取全页面节点原始列表；'node' 获取指定 nodeId 完整详情；'selected' 获取当前选中节点"
      ),
    nodeId: z.string().optional().describe("当 mode='node' 时必须提供目标节点 ID"),
  }),
  execute: async (editor, args) => {
    if (args.mode === "outline") {
      const snapshot = await editor.getSnapshot();
      return {
        selectedNodeId: snapshot.selectedNodeId,
        totalNodes: Object.keys(snapshot.serializedNodes).length,
        outline: formatTreeOutline(snapshot.serializedNodes, snapshot.selectedNodeId),
      };
    }

    if (args.mode === "snapshot") {
      const snapshot = await editor.getSnapshot();
      const nodeSummary = Object.entries(snapshot.serializedNodes).map(
        ([id, node]) => ({
          id,
          type: node.type?.resolvedName || node.displayName || "Unknown",
          parent: node.parent,
          childCount: node.nodes?.length || 0,
        })
      );
      return {
        selectedNodeId: snapshot.selectedNodeId,
        totalNodes: nodeSummary.length,
        nodes: nodeSummary,
      };
    }

    if (args.mode === "selected") {
      const selected = await editor.getSelectedNode();
      if (!selected.selectedNodeId) {
        return { message: "当前没有选中任何节点" };
      }
      return await editor.getNode(selected.selectedNodeId);
    }

    if (args.mode === "node") {
      if (!args.nodeId) throw new Error("mode='node' 时必须提供 nodeId");
      return await editor.getNode(args.nodeId);
    }

    throw new Error(`不支持的模式: ${args.mode}`);
  },
};

/**
 * 过滤或规范化编辑器组件 props 中的 `null` 值，并自动补齐 GridPlus 操作按钮必填默认字段，
 * 防止触发 IDE 属性面板“该值不能为 null”或保存时的 `do not pass validation` 校验报错。
 */
export function sanitizeEditorProps(
  action: "add" | "update",
  props?: Record<string, unknown>,
  componentType?: string
): Record<string, unknown> | undefined {
  return normalizeComponentProps(componentType, action, props).props;
}

const editActionItemSchema = z.object({
  action: z
    .enum(["add", "update", "move", "delete"])
    .describe("单步编辑操作类型：'add' | 'update' | 'move' | 'delete'"),
  tempId: z
    .string()
    .optional()
    .describe("可选：当 action='add' 时指定的临时 ID（如 '$box'），后续步骤的 parentId/nodeId 可直接引用该值"),
  componentType: z
    .string()
    .optional()
    .describe("当 action='add' 时必须指定组件类型名（如 Button, Container, Text, Tag 等）"),
  parentId: z
    .string()
    .optional()
    .describe("当 action='add' 或 'move' 时指定的父节点 ID（支持引用前面步骤的 tempId）"),
  nodeId: z
    .string()
    .optional()
    .describe("当 action='delete'、'move' 或 'update' 时指定的目标节点 ID（支持引用前面步骤的 tempId）"),
  index: z
    .number()
    .int()
    .optional()
    .describe("插入或移动到的子节点下标索引"),
  props: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("当 action='add' 或 'update' 时传入的属性值字典"),
});

type EditActionItem = z.infer<typeof editActionItemSchema>;

async function executeSingleEditAction(
  editor: OasisEditorBridge,
  step: EditActionItem,
  idMap: Map<string, string>,
  appliedFixes?: string[],
  warnings?: string[]
): Promise<any> {
  const resolveId = (id?: string) => (id ? idMap.get(id) ?? id : undefined);
  const parentId = resolveId(step.parentId);
  const nodeId = resolveId(step.nodeId);

  switch (step.action) {
    case "add": {
      if (!step.componentType || !parentId) {
        throw new Error("添加组件必须提供 componentType 和 parentId");
      }
      const norm = normalizeComponentProps(
        step.componentType,
        "add",
        step.props,
        step.tempId ? `${step.componentType}(${step.tempId})` : step.componentType
      );
      appliedFixes?.push(...norm.appliedFixes);
      warnings?.push(...norm.warnings);
      const res = await editor.addComponent({
        componentType: step.componentType,
        parentId,
        index: step.index,
        props: norm.props,
      });
      if (step.tempId && res?.nodeId) {
        idMap.set(step.tempId, res.nodeId);
      }
      return res;
    }
    case "update": {
      if (!nodeId) throw new Error("更新组件属性必须提供 nodeId");
      if (!step.props) throw new Error("更新组件属性必须提供 props");
      const norm = normalizeComponentProps(step.componentType, "update", step.props, nodeId);
      appliedFixes?.push(...norm.appliedFixes);
      warnings?.push(...norm.warnings);
      return await editor.setNodeProps(nodeId, norm.props ?? {});
    }
    case "move": {
      if (!nodeId || !parentId) {
        throw new Error("移动组件必须提供 nodeId 和 parentId");
      }
      return await editor.moveNode({
        nodeId,
        parentId,
        index: step.index ?? 0,
      });
    }
    case "delete": {
      if (!nodeId) throw new Error("删除组件必须提供 nodeId");
      return await editor.deleteNode(nodeId);
    }
  }
}

export const editUiTreeTool: AgentToolDefinition = {
  name: "edit_ui_tree",
  executionMode: "editor_mutation",
  description:
    "修改单个页面 UI 组件树节点。支持添加组件 (add)、更新属性 (update)、移动组件 (move)、删除组件 (delete) 或撤销/重做 (undo/redo)。若需一次搭建多节点子树，请使用 batch_edit_ui_tree。",
  parameters: z.object({
    action: z
      .enum(["add", "update", "move", "delete", "undo", "redo"])
      .describe("编辑操作类型：'add' 添加；'update' 更新属性；'move' 移动；'delete' 删除；'undo'/'redo' 撤销/重做"),
    componentType: z
      .string()
      .optional()
      .describe(
        "当 action='add' 时必须指定组件类型名（如 Button, Container, Text, Tag 等）"
      ),
    parentId: z
      .string()
      .optional()
      .describe("当 action='add' 或 'move' 时指定的父节点 ID"),
    nodeId: z
      .string()
      .optional()
      .describe("当 action='delete'、'move' 或 'update' 时指定的目标节点 ID"),
    index: z
      .number()
      .int()
      .optional()
      .describe("插入或移动到的子节点下标索引"),
    props: z
      .record(z.string(), z.unknown())
      .optional()
      .describe("当 action='add' 或 'update' 时传入的属性值字典"),
  }),
  execute: async (editor, args) => {
    if (args.action === "undo") return await editor.undo();
    if (args.action === "redo") return await editor.redo();

    return await executeSingleEditAction(
      editor,
      {
        action: args.action,
        componentType: args.componentType,
        parentId: args.parentId,
        nodeId: args.nodeId,
        index: args.index,
        props: args.props,
      },
      new Map()
    );
  },
};

const declarativeNodeSchema = z.object({
  id: z
    .string()
    .optional()
    .describe("可选临时标识（如 '$dialog'），执行后会在 idMap 中映射到真实 nodeId"),
  type: z
    .string()
    .describe("Oasis 组件类型名，如 'Container', 'GridPlus', 'Dialog', 'Form', 'Tab', 'Input'"),
  props: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("组件属性字典；确定性平台默认值（如垂直 Form 的 labelWidth='auto'）会自动补齐"),
  children: z
    .array(z.record(z.string(), z.unknown()))
    .optional()
    .describe("嵌套子节点数组，结构与顶层节点相同：{ id?, type, props?, children?, slots? }"),
  slots: z
    .record(z.string(), z.array(z.record(z.string(), z.unknown())))
    .optional()
    .describe(
      "命名槽位子节点映射，如 Tab 的 { base: [...], log: [...] } 或 Dialog 的 { footerContent: [...] }；懒挂载页签会自动点击唤醒"
    ),
});

export const applyUiTreeTool: AgentToolDefinition = {
  name: "apply_ui_tree",
  executionMode: "editor_mutation",
  description:
    "【推荐首选】一次提交声明式嵌套页面树（支持 children 与 Tab/Collapse/Dialog/Drawer 的 slots）。自动在本地做静态校验与确定性属性补齐（显式回显 appliedFixes），再在浏览器内单次批执行落地（失败自动 undo 回滚），并直接返回最新精简 outline。",
  parameters: z.object({
    parentId: z
      .string()
      .default("ROOT")
      .describe("挂载目标父节点 ID，默认 'ROOT'"),
    nodes: z
      .array(declarativeNodeSchema)
      .min(1)
      .describe("声明式嵌套节点数组，支持递归 children 与命名 slots"),
    index: z
      .number()
      .int()
      .optional()
      .describe("可选：插入到父节点的起始下标"),
    replaceChildren: z
      .boolean()
      .optional()
      .describe("可选：为 true 时先清空 parentId 下已有子节点再写入，默认 false"),
    rootProps: z
      .record(z.string(), z.unknown())
      .optional()
      .describe(
        "可选：同步更新页面根节点 ROOT (PageRoot) 的属性，例如 { bmName: 'TZTestPerson', events: [{ trigger: 'onLoad', code: \"pageAlias.publish('order.list.refresh', () => { context.orderGrid?.refreshGrid(); });\" }] }（页面中存在绑定 BE 的 GridPlus 或 Form 时 bmName 必填，除非 ROOT 已配置 bmName；onLoad 仅在 App 运行时生效）"
      ),
  }),
  execute: async (editor, args) => {
    let existingRootBmName = "";
    let knownComponents: Set<string> | undefined;
    try {
      if (typeof editor.getNode === "function") {
        const rootNode = await editor.getNode("ROOT");
        if (typeof rootNode?.props?.bmName === "string") {
          existingRootBmName = rootNode.props.bmName.trim();
        }
      }
    } catch {
      // ignore mock or offline root probe error
    }

    try {
      if (typeof editor.listComponents === "function") {
        const liveRaw = await editor.listComponents();
        const liveList = Array.isArray((liveRaw as any)?.components)
          ? (liveRaw as any).components
          : Array.isArray(liveRaw)
            ? liveRaw
            : [];
        if (liveList.length > 0) {
          knownComponents = new Set<string>(listBuiltInComponents());
          for (const c of liveList) {
            const name =
              typeof c === "string"
                ? c
                : c?.name || c?.type || c?.resolvedName || c?.componentType;
            if (typeof name === "string" && name.trim()) {
              knownComponents.add(name.trim());
            }
          }
        }
      }
    } catch {
      // fallback to built-in component catalog
    }

    const compiled = compileDeclarativeTree(args.nodes as DeclarativeTreeNode[], {
      knownComponents,
      existingRootBmName,
      rootProps: args.rootProps,
    });
    if (!compiled.ok) {
      throw new Error(
        `声明式树本地校验未通过（未修改画布，共 ${compiled.errors.length} 处错误）：\n- ${compiled.errors.join("\n- ")}`
      );
    }

    const res = await editor.applyDeclarativeTree({
      parentId: args.parentId || "ROOT",
      nodes: compiled.compiledNodes,
      index: args.index,
      replaceChildren: args.replaceChildren,
      rootProps: args.rootProps,
    });

    return {
      success: true,
      createdCount: res.createdCount,
      idMap: res.idMap,
      ...(compiled.appliedFixes.length > 0 ? { appliedFixes: compiled.appliedFixes } : {}),
      ...(compiled.warnings.length > 0 ? { warnings: compiled.warnings } : {}),
      outline: formatTreeOutline(res.serializedNodes, res.selectedNodeId),
    };
  },
};

export const batchEditUiTreeTool: AgentToolDefinition = {
  name: "batch_edit_ui_tree",
  executionMode: "editor_mutation",
  description:
    "批量顺序修改页面 UI 组件树（适合包含 update/move/delete 的混合批量修改；新建整棵子树优先用 apply_ui_tree）。add 步骤可指定 tempId（如 '$box'），后续步骤的 parentId/nodeId 可直接引用该 tempId。",
  parameters: z.object({
    actions: z
      .array(editActionItemSchema)
      .min(1)
      .describe("按顺序串行执行的编辑步骤列表"),
  }),
  execute: async (editor, args) => {
    const idMap = new Map<string, string>();
    const appliedFixes: string[] = [];
    const warnings: string[] = [];
    const summary: Array<{
      index: number;
      action: string;
      nodeId?: string;
      componentType?: string;
    }> = [];
    for (let i = 0; i < args.actions.length; i++) {
      const step = args.actions[i];
      try {
        const res = await executeSingleEditAction(editor, step, idMap, appliedFixes, warnings);
        summary.push({
          index: i,
          action: step.action,
          nodeId: res?.nodeId || step.nodeId,
          componentType: step.componentType || res?.node?.type,
        });
      } catch (err: any) {
        throw new Error(
          `批量编辑第 ${i + 1}/${args.actions.length} 步 (${step.action}) 失败: ${err?.message || err}。已完成 ${summary.length} 步，已生成的 tempId 映射: ${JSON.stringify(Object.fromEntries(idMap))}`
        );
      }
    }
    let outline: string | undefined;
    try {
      const snap = await editor.getSnapshot();
      outline = formatTreeOutline(snap.serializedNodes, snap.selectedNodeId);
    } catch {
      // ignore outline fallback error
    }
    return {
      batch: true,
      total: args.actions.length,
      succeeded: summary.length,
      idMap: Object.fromEntries(idMap),
      ...(appliedFixes.length > 0 ? { appliedFixes } : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
      summary,
      ...(outline ? { outline } : {}),
    };
  },
};

export const getUiComponentsTool: AgentToolDefinition = {
  name: "get_ui_components",
  executionMode: "editor_read",
  description:
    "获取当前页面支持的组件库列表，或查看某个特定组件类型的运行时元数据；传入 componentType: 'DATA_AND_API' 可直接从包内读取 DATA_AND_API.md 联调与数据加载指南（查组件完整 TS 属性签名请优先用 get_component_def 批量查询）。",
  parameters: z.object({
    componentType: z
      .string()
      .optional()
      .describe(
        "可选：若指定，则返回该组件的详细元数据和属性 schema（传入 'DATA_AND_API' 直接返回内置 DATA_AND_API.md 文档）；若不指定则返回组件清单"
      ),
  }),
  execute: async (editor, args, context) => {
    if (args.componentType) {
      const builtInDoc = getBuiltInDoc(args.componentType);
      if (builtInDoc.found && builtInDoc.content !== undefined) {
        return {
          source: "builtin_doc",
          componentType: builtInDoc.docName,
          content: builtInDoc.content,
        };
      }
      const contract = getComponentContract(args.componentType, {
        detail: "compact",
        fallbackWorkspaceDir: context?.workspace?.getComponentsDir(),
      });
      if (contract.found) {
        return {
          source: "builtin_typescript_contract",
          componentType: args.componentType,
          typescriptContract: contract.code,
        };
      }
      return await editor.getComponentMetadata(args.componentType);
    }
    return await editor.listComponents();
  },
};

function formatLiveComponentMetadata(comp: Record<string, any>): string {
  const typeName = String(comp.type || comp.displayName || "UnknownComponent");
  const isCanvas = Boolean(comp.isCanvas);
  const lines: string[] = [
    `// [Live IDE Metadata] ${typeName} (isCanvas: ${isCanvas}${comp.packageDirName ? `, pkg: ${comp.packageDirName}` : ""})`,
    `interface ${typeName}Props {`,
  ];

  const seenProps = new Set<string>();
  const groups = Array.isArray(comp.propertyConfigs) ? comp.propertyConfigs : [];
  for (const group of groups) {
    const items = Array.isArray(group?.items) ? group.items : [];
    for (const item of items) {
      const propName = typeof item?.name === "string" ? item.name.trim() : "";
      if (!propName || seenProps.has(propName)) continue;
      seenProps.add(propName);

      let tsType = String(item.valueType || "unknown");
      const selectOpts = item?.inputDetails?.select?.options;
      if (Array.isArray(selectOpts) && selectOpts.length > 0) {
        const unionParts = selectOpts
          .map((o: any) => (o && o.value !== undefined ? JSON.stringify(o.value) : null))
          .filter(Boolean);
        if (unionParts.length > 0) {
          tsType = unionParts.join(" | ");
        }
      }

      const comments: string[] = [];
      if (item.defaultValue !== undefined && item.defaultValue !== "") {
        const defStr = JSON.stringify(item.defaultValue);
        if (defStr && defStr.length <= 60) {
          comments.push(`default: ${defStr}`);
        }
      }
      if (item.inputType && item.inputType !== "Input" && item.inputType !== "Select") {
        comments.push(`inputType: ${item.inputType}`);
      }
      const commentSuffix = comments.length > 0 ? ` // ${comments.join(", ")}` : "";
      lines.push(`  ${propName}?: ${tsType};${commentSuffix}`);
    }
  }
  lines.push("}");
  return lines.join("\n");
}

export const getComponentDefTool: AgentToolDefinition = {
  name: "get_component_def",
  executionMode: "offline",
  requiresEditor: false,
  description:
    "一次批量查询多个组件的完整 TypeScript 契约（默认 compact 模式：去除冗余注释但 100% 保留全部属性名与枚举联合类型，1 轮查完无需二次请求）；传入 'DATA_AND_API' 可直接从包内读取 DATA_AND_API.md 联调与数据加载指南。优先查内置知识库；若静态知识库未收录（如新版本 IDE 新增的组件），自动回退查询当前已连接 IDE 的实时 getComponentMetadata。也支持 query 关键词检索可用组件名。",
  parameters: z.object({
    componentTypes: z
      .array(z.string())
      .optional()
      .describe("推荐：一次批量查询多个组件名，如 ['GridPlus', 'Dialog', 'Form', 'Input']"),
    componentType: z
      .string()
      .optional()
      .describe("兼容单组件查询，如 'Button'"),
    query: z
      .string()
      .optional()
      .describe("可选：按中英文关键字检索可用组件名（如 '上传'、'表格'、'date'）"),
    detail: z
      .enum(["compact", "full"])
      .optional()
      .default("compact")
      .describe("compact（默认）：完整属性与枚举，去冗长注释；full：含全部预设示例与长注释"),
  }),
  execute: async (editor, args, context) => {
    const wsDir = context?.workspace?.getComponentsDir();

    if (args.query && !args.componentType && (!args.componentTypes || args.componentTypes.length === 0)) {
      const matches = searchBuiltInComponents(args.query);
      return {
        query: args.query,
        totalBuiltIn: listBuiltInComponents().length,
        matches,
      };
    }

    const requested = Array.from(
      new Set([
        ...(Array.isArray(args.componentTypes) ? args.componentTypes : []),
        ...(args.componentType ? [args.componentType] : []),
      ])
    ).filter(Boolean);

    if (requested.length === 0) {
      const all = listBuiltInComponents();
      return {
        totalBuiltIn: all.length,
        components: all,
        hint: "请传入 componentTypes: ['GridPlus', 'Form', ...] 一次批量获取契约，或传 query 检索。",
      };
    }

    const detail = args.detail || "compact";

    let liveEditorResolved = false;
    let cachedLiveEditor: OasisEditorBridge | null = editor ?? null;
    const resolveLiveEditor = async (): Promise<OasisEditorBridge | null> => {
      if (cachedLiveEditor) return cachedLiveEditor;
      if (liveEditorResolved) return null;
      liveEditorResolved = true;
      if (typeof context?.getLiveEditor === "function") {
        try {
          cachedLiveEditor = await context.getLiveEditor();
        } catch {
          cachedLiveEditor = null;
        }
      }
      return cachedLiveEditor;
    };

    const fetchLiveContract = async (name: string): Promise<string | null> => {
      const liveEd = await resolveLiveEditor();
      if (!liveEd || typeof liveEd.getComponentMetadata !== "function") return null;
      try {
        const meta = await liveEd.getComponentMetadata(name);
        const list = Array.isArray(meta?.components)
          ? meta.components
          : Array.isArray(meta)
            ? (meta as any[])
            : [];
        const matched =
          list.find(
            (c: any) =>
              String(c?.type || c?.displayName || "").toLowerCase() === name.toLowerCase()
          ) || list[0];
        if (!matched) return null;
        return formatLiveComponentMetadata(matched);
      } catch {
        return null;
      }
    };

    if (requested.length === 1 && args.componentType && !args.componentTypes) {
      const single = getComponentContract(requested[0], {
        detail,
        fallbackWorkspaceDir: wsDir,
      });
      if (single.found && single.code) {
        return {
          componentType: single.componentType,
          detail: single.detail,
          source: "built-in",
          code: single.code,
        };
      }
      const liveCode = await fetchLiveContract(requested[0]);
      if (liveCode) {
        return {
          componentType: requested[0],
          detail: "live-metadata",
          source: "live-ide",
          code: liveCode,
        };
      }
      throw new Error(
        single.error ||
          `静态知识库未收录组件 [${requested[0]}]，且当前未获取到该组件的实时 IDE 元数据（可能是新版本环境新增组件，请先进入 IDE 画布后重试）。`
      );
    }

    const definitions: Record<string, string> = {};
    const liveFallbackComponents: string[] = [];
    const missing: string[] = [];
    for (const name of requested) {
      const res = getComponentContract(name, { detail, fallbackWorkspaceDir: wsDir });
      if (res.found && res.code) {
        definitions[name] = res.code;
      } else {
        const liveCode = await fetchLiveContract(name);
        if (liveCode) {
          definitions[name] = liveCode;
          liveFallbackComponents.push(name);
        } else {
          missing.push(
            `${name}（静态知识库未收录，且未获取到实时 IDE 元数据；不代表该组件不存在，请确认已进入 IDE 画布）`
          );
        }
      }
    }

    return {
      detail,
      count: Object.keys(definitions).length,
      definitions,
      ...(liveFallbackComponents.length > 0 ? { liveFallbackComponents } : {}),
      ...(missing.length > 0 ? { missing } : {}),
    };
  },
};

export const clickUiElementTool: AgentToolDefinition = {
  name: "click_ui_element",
  executionMode: "editor_read",
  description:
    "在当前画布中，根据可见文字点击指定节点内的元素（例如点击按钮、选项卡等）。",
  parameters: z.object({
    nodeId: z.string().describe("目标节点的 ID"),
    text: z.string().describe("需要点击的目标文本"),
    match: z
      .enum(["exact", "contains"])
      .optional()
      .default("exact")
      .describe("文本匹配模式，默认 exact (精确匹配)"),
  }),
  execute: async (editor, args) => {
    return await editor.clickNodeElementByText({
      nodeId: args.nodeId,
      text: args.text,
      match: args.match,
    });
  },
};

export const openBlankCanvasTool: AgentToolDefinition = {
  name: "open_blank_canvas",
  executionMode: "ide_lifecycle",
  description:
    "在 Oasis IDE 页面中自动完成【工程 -> 开始工作 -> (若有弹窗确认则自动接受) -> 新建空白页面】的完整流程，初始化全新空白画布并激活底层通信 Bridge。支持直接传入 editorUrl 切换/打开指定环境 IDE（无需修改 oasis.config.json 或 urlMatch）。",
  parameters: z.object({
    editorUrl: z
      .string()
      .optional()
      .describe("可选：目标 Oasis IDE 地址（如 'https://betecjide.tranzvision.com.cn/'）；传入时优先匹配或打开该环境标签页，覆盖默认配置"),
  }),
  execute: async (editor, args, context) => {
    const overrideEditorUrl =
      typeof args?.editorUrl === "string" ? args.editorUrl.trim() : undefined;
    const pageBridge = context?.getOrInitPageBridge
      ? await context.getOrInitPageBridge(undefined, overrideEditorUrl)
      : context?.pageBridge ?? editor?.pageBridge;
    if (!pageBridge) {
      throw new Error("open_blank_canvas 缺少可用的 PageBridge 上下文。");
    }
    const res = await openBlankCanvas(pageBridge, {
      editorUrl: overrideEditorUrl || context?.workspace?.config?.editor?.url,
      editorUsername: context?.workspace?.config?.editor?.username,
      editorPassword: context?.workspace?.config?.editor?.password,
    });
    const activeEditor =
      editor && editor.pageBridge === pageBridge ? editor : new OasisEditorBridge(pageBridge);
    await activeEditor.waitForReady(15000);
    context?.onEditorReady?.(activeEditor);
    context?.saveLastTargetId?.(pageBridge.targetId, pageBridge.targetUrl);
    let outline: string | undefined;
    try {
      const snap = await activeEditor.getSnapshot();
      outline = formatTreeOutline(snap.serializedNodes, snap.selectedNodeId);
    } catch {
      // ignore outline error
    }
    return { ...res, ...(outline ? { outline } : {}) };
  },
};

export const inspectNetworkTool: AgentToolDefinition = {
  name: "inspect_network",
  executionMode: "page",
  description:
    "查看当前浏览器页面通过 CDP 捕获到的 XHR/Fetch 接口请求（含 POST 请求、请求头、POST 参数与响应体）。支持列表检索 ('list')、查看单条请求完整详情 ('detail') 和清空缓存 ('clear')。",
  requiresPageOnly: true,
  parameters: z.object({
    action: z
      .enum(["list", "detail", "clear"])
      .default("list")
      .describe("操作模式：'list' 列出最近捕获的请求；'detail' 查看指定 requestId 完整请求与响应；'clear' 清空缓冲区"),
    requestId: z
      .string()
      .optional()
      .describe("当 action='detail' 时必须提供目标请求的 requestId"),
    urlFilter: z
      .string()
      .optional()
      .describe("仅在 action='list' 时生效，按 URL 关键字忽略大小写过滤"),
    method: z
      .string()
      .optional()
      .describe("仅在 action='list' 时生效，按 HTTP 方法过滤（如 GET, POST）"),
    limit: z
      .number()
      .int()
      .min(1)
      .optional()
      .default(20)
      .describe("仅在 action='list' 时生效，返回最新请求条数上限（默认 20，超出 100 时自动按 100 截断）"),
    targetId: z
      .string()
      .optional()
      .describe("可选：指定要查看的浏览器标签页 targetId（默认使用当前活动连接）"),
    urlMatch: z
      .string()
      .optional()
      .describe("可选：按 URL 或标题关键字匹配目标标签页（如 '/admin'、'/app/'、'/preview'）"),
  }),
  execute: async (editor, args, context) => {
    const pageBridge = context?.pageBridge || editor?.pageBridge;
    if (!pageBridge) {
      throw new Error("当前未连接到浏览器页面");
    }

    if (args.action === "clear") {
      pageBridge.networkMonitor.clear();
      return { cleared: true, message: "已清空网络请求监听缓冲区" };
    }

    if (args.action === "detail") {
      if (!args.requestId) {
        throw new Error("action='detail' 时必须提供 requestId");
      }
      return await pageBridge.networkMonitor.getEntryDetail(args.requestId);
    }

    const entries = pageBridge.networkMonitor.listEntries({
      urlFilter: args.urlFilter,
      method: args.method,
      limit: args.limit,
    });
    return {
      totalReturned: entries.length,
      requests: entries,
    };
  },
};

export const pageFetchTool: AgentToolDefinition = {
  name: "page_fetch",
  executionMode: "page",
  description:
    "在当前浏览器页面上下文中直接发起 HTTP 请求（支持 GET/POST/PUT/DELETE/PATCH），自动复用当前登录态 Cookie 与同源鉴权状态，用于主动查询业务元数据、字段定义或调试后端接口。",
  requiresPageOnly: true,
  parameters: z.object({
    url: z.string().min(1).describe("请求路径或完整 URL（如 '/com/bm/be/query'）"),
    method: z
      .enum(["GET", "POST", "PUT", "DELETE", "PATCH"])
      .default("GET")
      .describe("HTTP 请求方法，默认 GET"),
    headers: z
      .record(z.string(), z.string())
      .optional()
      .describe("附加请求头字典"),
    body: z
      .unknown()
      .optional()
      .describe("请求体（非 GET 请求时生效；传入对象会自动 JSON 序列化并设置 Content-Type: application/json）"),
    timeoutMs: z
      .number()
      .int()
      .min(1000)
      .max(60000)
      .optional()
      .default(15000)
      .describe("请求超时时间（毫秒），默认 15000"),
    targetId: z
      .string()
      .optional()
      .describe("可选：指定发起请求的浏览器标签页 targetId（用于复用对应站点的登录态，如管理后台或业务应用）"),
    urlMatch: z
      .string()
      .optional()
      .describe("可选：按 URL 或标题关键字匹配目标标签页（如 '/admin'、'/app/'）"),
  }),
  execute: async (editor, args, context) => {
    const pageBridge = context?.pageBridge || editor?.pageBridge;
    if (!pageBridge) {
      throw new Error("当前未连接到浏览器页面");
    }

    return await pageBridge.fetch({
      url: args.url,
      method: args.method,
      headers: args.headers,
      body: args.body,
      timeoutMs: args.timeoutMs,
    });
  },
};

const DEFAULT_EVALUATE_MAX_CHARS = 12000;

export function formatEvaluateOutput(
  value: unknown,
  maxOutputChars: number = DEFAULT_EVALUATE_MAX_CHARS
): { result: unknown; truncated?: boolean; totalChars?: number } {
  if (value === undefined || value === null || typeof value === "boolean" || typeof value === "number") {
    return { result: value };
  }
  const serialized = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  if (serialized.length <= maxOutputChars) {
    return { result: value };
  }
  return {
    result:
      serialized.slice(0, maxOutputChars) +
      `\n... [输出已截断，共 ${serialized.length} 字符，建议在表达式中只返回筛选字段或聚合统计]`,
    truncated: true,
    totalChars: serialized.length,
  };
}

export const evaluateBrowserTool: AgentToolDefinition = {
  name: "evaluate_browser",
  executionMode: "page",
  description:
    "在指定浏览器标签页（默认当前页面，或通过 targetId / urlMatch 指定预览页/业务应用/管理端）的主 JS 上下文中执行表达式，用于验收真实渲染结果、DOM 样式、报错提示或运行时状态。返回结果自动截断，建议只返回筛选字段、聚合计数或受限切片。",
  requiresPageOnly: true,
  parameters: z.object({
    expression: z
      .string()
      .min(1)
      .describe("在目标页面上下文中执行的 JavaScript 表达式（支持返回 Promise）"),
    targetId: z
      .string()
      .optional()
      .describe("可选：目标标签页 targetId（可从 launch_browser 返回的 tabs 中获取）"),
    urlMatch: z
      .string()
      .optional()
      .describe("可选：按 URL 或标题关键字匹配标签页（如 '/app/'、'/preview'、'/admin'）"),
    timeoutMs: z
      .number()
      .int()
      .min(1000)
      .max(60000)
      .optional()
      .default(10000)
      .describe("执行超时时间（毫秒），默认 10000"),
    maxOutputChars: z
      .number()
      .int()
      .min(500)
      .max(50000)
      .optional()
      .default(DEFAULT_EVALUATE_MAX_CHARS)
      .describe("返回内容最大字符数，默认 12000"),
  }),
  execute: async (editor, args, context) => {
    const pageBridge = context?.pageBridge || editor?.pageBridge;
    if (!pageBridge) {
      throw new Error("当前未连接到浏览器页面");
    }

    const raw = await pageBridge.evaluate(args.expression, {
      timeoutMs: args.timeoutMs,
      awaitPromise: true,
      returnByValue: true,
    });
    const formatted = formatEvaluateOutput(raw, args.maxOutputChars);
    return {
      targetUrl: pageBridge.targetUrl,
      targetId: pageBridge.targetId,
      ...formatted,
    };
  },
};

export const launchBrowserTool: AgentToolDefinition = {
  name: "launch_browser",
  executionMode: "offline",
  description:
    "探测或拉起当前工作区对应的独立调试 Chrome 浏览器（绕过终端沙箱限制，严禁通过终端手动启停或反复关闭浏览器）；若配置了 editor.url / editor.username / editor.password 或传入 url，会自动复用已有匹配标签页（避免重复打开多个标签页），仅在不存在匹配页时新建标签页并在需要时尝试登录，返回当前标签页列表。",
  requiresEditor: false,
  parameters: z.object({
    url: z
      .string()
      .optional()
      .describe("可选：要打开的 URL（默认使用工作区 oasis.config.json 的 editorUrl 或 about:blank）"),
    newTab: z
      .boolean()
      .optional()
      .default(false)
      .describe(
        "可选：当浏览器已在运行时，是否在独立于 IDE 的标签页中打开 url（若已存在匹配该地址或同一应用的标签页，会直接复用并激活，不会重复新建标签页）"
      ),
  }),
  execute: async (_editor, args, context) => {
    const workspace = context?.workspace ?? WorkspaceContext.findAndLoad();
    const targetUrl = args?.url || workspace.config.editor.url || "about:blank";
    const isIdeTarget =
      !args?.newTab &&
      (!args?.url || !workspace.config.editor.url || args.url === workspace.config.editor.url);

    // Studio 内嵌无 CDP 模式：直接切换/打开工作台右侧内嵌视图，不拉起外部 Chrome
    const sessionProvider = context?.sessionProvider ?? getActiveBrowserSessionProvider();
    if (sessionProvider?.kind === "studio") {
      const slot = isIdeTarget ? "ide" : "app";
      const opened = await sessionProvider.openTab(targetUrl, {
        slot,
        newTab: Boolean(args?.newTab),
      });
      if (opened.id) {
        await sessionProvider.activateTab(opened.id).catch(() => {});
      }
      const tabs = await sessionProvider.listTabs();
      return {
        status: "studio_embedded",
        slot,
        ...(targetUrl !== "about:blank" ? { targetUrl } : {}),
        activeTab: opened,
        tabs,
      };
    }

    const port = workspace.config.port ?? 9222;
    const userDataDir = workspace.getUserDataDir();

    const status = await ChromeLauncher.ensureRunning({
      port,
      userDataDir,
      targetUrl,
    });

    const listTabs = async (): Promise<BrowserTabSummary[]> => {
      try {
        const resp = await fetch(`http://127.0.0.1:${port}/json/list`, {
          signal: AbortSignal.timeout(2000),
        });
        if (!resp.ok) return [];
        const raw = (await resp.json()) as Array<{
          id?: string;
          type?: string;
          title?: string;
          url?: string;
        }>;
        return raw
          .filter((t) => t.type === "page")
          .map((t) => ({
            id: t.id,
            title: t.title,
            url: t.url,
            isPreview: Boolean(t.url && t.url.includes("/preview")),
          }));
      } catch {
        return [];
      }
    };

    let tabs = await listTabs();
    let ideState:
      | { navigated: boolean; loggedIn: boolean; bridgeReady: boolean; currentUrl: string }
      | { error: string }
      | undefined;
    let createdNewTab = false;
    let reusedTabId: string | undefined;

    if (!isBlankTabUrl(targetUrl)) {
      let targetOrigin = "";
      try {
        targetOrigin = new URL(targetUrl).origin;
      } catch {
        // ignore invalid url
      }

      const matchingTab = findMatchingBrowserTab(tabs, targetUrl, {
        newTab: args?.newTab,
        isIdeTarget,
      });

      let preferredTabId = matchingTab?.id;

      // 仅当浏览器已运行且当前没有可复用的匹配标签页时，才新建标签页
      if (status.alreadyRunning && !matchingTab) {
        const newTabEndpoint = `http://127.0.0.1:${port}/json/new?${encodeURIComponent(targetUrl)}`;
        const createdResp = await fetch(newTabEndpoint, { method: "PUT", signal: AbortSignal.timeout(3000) })
          .catch(() => fetch(newTabEndpoint, { method: "GET", signal: AbortSignal.timeout(3000) }))
          .catch(() => null);
        if (createdResp?.ok) {
          const createdJson = (await createdResp.json().catch(() => null)) as { id?: string } | null;
          if (createdJson?.id) preferredTabId = createdJson.id;
        }
        createdNewTab = true;
        await new Promise((r) => setTimeout(r, 1200));
        tabs = await listTabs();
      } else if (status.alreadyRunning && matchingTab?.id) {
        reusedTabId = matchingTab.id;
      }

      // 仅针对 IDE 目标页面执行自动导航与自动登录检查
      if (isIdeTarget) {
        let pageBridge: PageBridge | null = null;
        try {
          pageBridge = await OasisAgentCore.connect({
            port,
            preferredTargetId: preferredTabId,
            includeNonEditor: Boolean(matchingTab && isBlankTabUrl(matchingTab.url)),
            targetFilter: (target) => {
              if (isBlankTabUrl(target.url)) {
                return true;
              }
              if (isNonEditorTarget(target)) {
                return false;
              }
              if (targetOrigin && target.url.startsWith(targetOrigin)) {
                return true;
              }
              return false;
            },
          });
          ideState = await ensureIdeReady(pageBridge, {
            editorUrl: targetUrl,
            editorUsername: workspace.config.editor.username,
            editorPassword: workspace.config.editor.password,
          });
        } catch (err: any) {
          ideState = { error: err?.message || String(err) };
        } finally {
          try {
            pageBridge?.connection?.close();
          } catch {
            // ignore close errors
          }
        }
      }
      tabs = await listTabs();
    }

    // 若 editor.url 尚未配置且本次已成功就绪 IDE 画布，自动回写记住 editor.url（不覆盖已有配置）
    let savedEditorUrl: string | undefined;
    if (
      !workspace.config.editor.url &&
      ideState &&
      "bridgeReady" in ideState &&
      ideState.bridgeReady &&
      ideState.currentUrl &&
      /^https?:\/\//i.test(ideState.currentUrl)
    ) {
      const cfgPath = path.join(workspace.rootDir, "oasis.config.json");
      try {
        if (fs.existsSync(cfgPath)) {
          const parsed = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
          if (parsed && typeof parsed === "object" && !parsed.editor?.url) {
            const normalizedUrl = new URL(ideState.currentUrl).origin + "/";
            parsed.editor = { ...(parsed.editor || {}), url: normalizedUrl };
            fs.writeFileSync(cfgPath, JSON.stringify(parsed, null, 2), "utf-8");
            savedEditorUrl = normalizedUrl;
          }
        }
      } catch {
        // ignore config write failure
      }
    }

    return {
      status: status.alreadyRunning ? "already_running" : "launched",
      port,
      userDataDir,
      ...(targetUrl !== "about:blank" ? { targetUrl } : {}),
      ...(savedEditorUrl ? { savedEditorUrl } : {}),
      ...(reusedTabId ? { reusedTabId } : {}),
      createdNewTab,
      ...(ideState ? { ideState } : {}),
      tabs,
    };
  },
};

export const savePageTool: AgentToolDefinition = {
  name: "save_page",
  executionMode: "editor_mutation",
  description:
    "在当前 Oasis IDE 画布中自动保存页面（若页面尚未保存过，或传入 saveAs=true，则自动触发【保存新页面】并填写名称提交），返回保存后的页面 id（即 PagesId）与 name。保存前会自动等待 IDE 异步加载渲染完成，并拦截异常的 CraftJS hidden=true 节点，防止折叠区域或未显示页签被误存为隐藏状态。",
  parameters: z.object({
    name: z
      .string()
      .optional()
      .describe("可选：页面名称（首次保存或另存为新页面时必填，如 '版本发布清单'）"),
    saveAs: z
      .boolean()
      .optional()
      .default(false)
      .describe("可选：是否强制另存为新页面，默认 false（已有页面直接保存）"),
    allowHiddenNodes: z
      .boolean()
      .optional()
      .default(false)
      .describe("可选：是否允许保存仍处于 CraftJS hidden=true 状态的节点，默认 false（拦截异常隐藏）"),
    stageForMigration: z
      .boolean()
      .optional()
      .default(true)
      .describe("可选：保存成功后是否将此 2.0 页面（REACT_PAGE）记录到本地待迁移暂存清单（.oasis-pending-migration.json），默认 true；临时测试页可传 false 跳过暂存（不发远程迁移请求，任务收尾统一确认后同步）"),
  }),
  execute: async (editor, args, context) => {
    const workspace = context?.workspace ?? WorkspaceContext.findAndLoad();
    const res = await savePage(editor.pageBridge, {
      name: args.name,
      saveAs: args.saveAs,
      allowHiddenNodes: args.allowHiddenNodes,
    });
    if (res.success && res.id) {
      return withMigrationStaging(
        workspace,
        res,
        {
          type: "REACT_PAGE",
          configId: res.id,
          label: res.name || res.id,
          sourceTool: "save_page",
        },
        args.stageForMigration
      );
    }
    return res;
  },
};

export const inspectPageTool: AgentToolDefinition = {
  name: "inspect_page",
  executionMode: "page",
  description:
    "仅用于真实业务应用或预览页的精简状态验收（IDE 画布编排仍用 inspect_ui_tree）。一次性返回页面 URL、appCode、是否登录页、是否白屏、报错提示、可见弹窗、标题、表格概览及可见菜单/按钮/输入框摘要，避免手写大段 evaluate_browser 诊断脚本。",
  requiresPageOnly: true,
  parameters: z.object({
    targetId: z
      .string()
      .optional()
      .describe("可选：目标标签页 targetId（可从 launch_browser 返回的 tabs 中获取）"),
    urlMatch: z
      .string()
      .optional()
      .describe("可选：按 URL 或标题关键字匹配标签页（如 '/app/'、'/preview'、appCode）"),
    textFilter: z
      .string()
      .optional()
      .describe("可选：仅筛选包含该关键字的按钮/菜单/输入框"),
    maxItems: z
      .number()
      .int()
      .min(1)
      .optional()
      .default(40)
      .describe("每类交互元素最多返回的条数，默认 40（超出 200 时自动按 200 截断）"),
  }),
  execute: async (editor, args, context) => {
    const pageBridge = context?.pageBridge || editor?.pageBridge;
    if (!pageBridge) {
      throw new Error("当前未连接到浏览器页面");
    }

    const filterStr = (args.textFilter || "").trim().toLowerCase();
    const maxItems = Math.min(Math.max(args.maxItems ?? 40, 1), 200);

    const snapshot = await pageBridge.evaluate<Record<string, unknown>>(
      `(() => {
        const filter = ${JSON.stringify(filterStr)};
        const maxItems = ${JSON.stringify(maxItems)};
        const norm = (s) => String(s || "").replace(/\\s+/g, " ").trim();
        const isVisible = (el) => {
          if (!el || !(el instanceof Element)) return false;
          const style = window.getComputedStyle(el);
          if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        };
        const isInDialog = (el) => {
          const dlg = el.closest('[role="dialog"], .ant-modal, .ant-drawer-content, .p-dialog');
          return Boolean(dlg && isVisible(dlg));
        };
        const matchFilter = (txt) => !filter || txt.toLowerCase().includes(filter);

        const bodyText = norm(document.body ? document.body.innerText : "");
        const hasPasswordInput = Array.from(document.querySelectorAll('input[type="password"]')).some(isVisible);
        const isLoginPage =
          location.pathname.includes("/login") ||
          location.hash.includes("#/login") ||
          hasPasswordInput;

        let appCode = "";
        try {
          appCode = sessionStorage.getItem("app-code") || "";
        } catch {}

        const errorSelectors = [
          ".ant-message-error",
          ".ant-alert-error",
          ".ant-notification-notice-error",
          ".p-toast-message-error",
          ".ant-form-item-explain-error",
          '[role="alert"]',
        ];
        const errors = [];
        const seenErr = new Set();
        for (const el of document.querySelectorAll(errorSelectors.join(","))) {
          if (!isVisible(el)) continue;
          const txt = norm(el.textContent);
          if (txt && !seenErr.has(txt)) {
            seenErr.add(txt);
            errors.push(txt.slice(0, 200));
          }
          if (errors.length >= 10) break;
        }

        const dialogs = [];
        for (const dlg of document.querySelectorAll('[role="dialog"], .ant-modal, .ant-drawer-content, .p-dialog')) {
          if (!isVisible(dlg)) continue;
          const titleEl = dlg.querySelector(".ant-modal-title, .ant-drawer-title, .p-dialog-title, h1, h2, h3");
          dialogs.push({
            title: norm(titleEl ? titleEl.textContent : "").slice(0, 120),
            textPreview: norm(dlg.textContent).slice(0, 240),
          });
          if (dialogs.length >= 5) break;
        }

        const headings = [];
        const seenH = new Set();
        for (const el of document.querySelectorAll("h1, h2, h3, [class*='pageTitle'], [class*='page-title']")) {
          if (!isVisible(el)) continue;
          const txt = norm(el.textContent);
          if (txt && !seenH.has(txt)) {
            seenH.add(txt);
            headings.push(txt.slice(0, 120));
          }
          if (headings.length >= 10) break;
        }

        const tables = [];
        for (const tbl of document.querySelectorAll("table, .ant-table-wrapper")) {
          if (!isVisible(tbl)) continue;
          if (tbl.tagName === "TABLE" && tbl.closest(".ant-table-wrapper")) continue;
          const headers = Array.from(tbl.querySelectorAll("thead th"))
            .filter(isVisible)
            .map((th) => norm(th.textContent))
            .filter(Boolean)
            .slice(0, 20);
          const bodyRows = Array.from(tbl.querySelectorAll("tbody tr")).filter(
            (tr) => isVisible(tr) && !tr.classList.contains("ant-table-measure-row") && !tr.classList.contains("ant-table-placeholder")
          );
          const sampleRows = bodyRows.slice(0, 3).map((tr) =>
            Array.from(tr.querySelectorAll("td"))
              .map((td) => norm(td.textContent).slice(0, 60))
              .slice(0, 10)
          );
          tables.push({
            headers,
            rowCount: bodyRows.length,
            sampleRows,
          });
          if (tables.length >= 5) break;
        }

        const buttons = [];
        const seenBtn = new Set();
        for (const el of document.querySelectorAll('button, [role="button"], a.ant-btn')) {
          if (!isVisible(el)) continue;
          const txt = norm(el.textContent || el.getAttribute("aria-label") || el.getAttribute("title"));
          if (!txt || !matchFilter(txt)) continue;
          const inDialog = isInDialog(el);
          const disabled = Boolean(el.disabled || el.getAttribute("aria-disabled") === "true" || el.classList.contains("ant-btn-disabled"));
          const key = txt + "|" + inDialog + "|" + disabled;
          if (seenBtn.has(key)) continue;
          seenBtn.add(key);
          buttons.push({ text: txt.slice(0, 80), disabled, inDialog });
          if (buttons.length >= maxItems) break;
        }

        const menuItems = [];
        const seenMenu = new Set();
        for (const el of document.querySelectorAll('.ant-menu-item, .ant-menu-submenu-title, [role="menuitem"], nav a')) {
          if (!isVisible(el)) continue;
          const txt = norm(el.textContent);
          if (!txt || !matchFilter(txt) || seenMenu.has(txt)) continue;
          seenMenu.add(txt);
          const active =
            el.classList.contains("ant-menu-item-selected") ||
            el.getAttribute("aria-current") === "page";
          menuItems.push({ text: txt.slice(0, 80), active });
          if (menuItems.length >= maxItems) break;
        }

        const inputs = [];
        for (const el of document.querySelectorAll('input:not([type="hidden"]), textarea, select, .ant-select')) {
          if (!isVisible(el)) continue;
          if (el.tagName === "INPUT" && el.closest(".ant-select")) continue;
          const formItem = el.closest(".ant-form-item, .p-field, .form-item");
          const labelEl = formItem
            ? formItem.querySelector("label, .ant-form-item-label")
            : el.id
              ? document.querySelector('label[for="' + CSS.escape(el.id) + '"]')
              : null;
          const label = norm(labelEl ? labelEl.textContent : "").replace(/[*：:]+$/g, "").trim();
          const placeholder = norm(
            el.getAttribute("placeholder") ||
              (el.querySelector && el.querySelector(".ant-select-selection-placeholder")?.textContent) ||
              ""
          );
          const isSelect = el.tagName === "SELECT" || el.classList.contains("ant-select");
          const val = isSelect
            ? norm(
                el.tagName === "SELECT"
                  ? el.options?.[el.selectedIndex]?.textContent || el.value
                  : el.querySelector(".ant-select-selection-item")?.textContent || ""
              )
            : el.type === "password"
              ? (el.value ? "***" : "")
              : norm(el.value || "");
          const combined = label + " " + placeholder + " " + val;
          if (!matchFilter(combined)) continue;
          inputs.push({
            label: label.slice(0, 60),
            placeholder: placeholder.slice(0, 60),
            type: isSelect ? "select" : (el.tagName === "TEXTAREA" ? "textarea" : (el.type || "text")),
            value: val.slice(0, 100),
            inDialog: isInDialog(el),
          });
          if (inputs.length >= maxItems) break;
        }

        return {
          url: location.href,
          title: document.title,
          appCode,
          isLoginPage,
          isBlank: bodyText.length === 0,
          errors,
          dialogs,
          headings,
          tables,
          interactive: {
            buttons,
            menuItems,
            inputs,
          },
          textPreview: bodyText.slice(0, 600),
        };
      })()`,
      { timeoutMs: 10000, awaitPromise: false, returnByValue: true }
    );

    return {
      targetUrl: pageBridge.targetUrl,
      targetId: pageBridge.targetId,
      ...snapshot,
    };
  },
};

export const interactPageTool: AgentToolDefinition = {
  name: "interact_page",
  executionMode: "page",
  description:
    "仅用于真实业务应用或预览页的交互验收（IDE 画布编辑仍用 edit_ui_tree / batch_edit_ui_tree）。支持按文本点击按钮/菜单/表格行操作、兼容 React 受控表单的输入与下拉选择，以及等待指定文本渲染完成或消失。",
  requiresPageOnly: true,
  parameters: z.object({
    action: z
      .enum(["click", "fill", "select", "wait_for_text"])
      .describe("交互动作：click(点击)、fill(填充输入框)、select(下拉框选择)、wait_for_text(等待文本出现/消失)"),
    targetId: z
      .string()
      .optional()
      .describe("可选：目标标签页 targetId"),
    urlMatch: z
      .string()
      .optional()
      .describe("可选：按 URL 或标题关键字匹配标签页（如 '/app/'、'/preview'、appCode）"),
    text: z
      .string()
      .optional()
      .describe("click 时要点击的可见文本（按钮/菜单/链接）；wait_for_text 时要等待的目标文本"),
    label: z
      .string()
      .optional()
      .describe("fill / select 时按表单字段标签（或 placeholder）定位控件，如 '版本'、'发布内容'、'状态'"),
    value: z
      .string()
      .optional()
      .describe("fill 时要填入的值，或 select 时要选择的选项显示文本"),
    selector: z
      .string()
      .optional()
      .describe("可选：CSS 选择器（作为精确兜底定位）"),
    rowText: z
      .string()
      .optional()
      .describe("click 时可选：先定位包含该文本的表格行或列表项，再在其内部查找 text（如点某行的 '编辑' 按钮）"),
    inDialog: z
      .boolean()
      .optional()
      .default(false)
      .describe("可选：是否限定在当前可见弹窗/抽屉内查找目标元素（操作弹窗表单/按钮时建议设为 true）"),
    nth: z
      .number()
      .int()
      .min(0)
      .optional()
      .default(0)
      .describe("可选：匹配到多个元素时取第几个（从 0 开始），默认 0"),
    absent: z
      .boolean()
      .optional()
      .default(false)
      .describe("wait_for_text 时可选：设为 true 表示等待目标文本消失（如等待弹窗关闭）"),
    timeoutMs: z
      .number()
      .int()
      .min(500)
      .max(30000)
      .optional()
      .default(8000)
      .describe("wait_for_text 超时时间（毫秒），默认 8000"),
  }),
  execute: async (editor, args, context) => {
    const pageBridge = context?.pageBridge || editor?.pageBridge;
    if (!pageBridge) {
      throw new Error("当前未连接到浏览器页面");
    }

    if (args.action === "wait_for_text") {
      if (!args.text || !args.text.trim()) {
        throw new Error("wait_for_text 必须提供 text 参数");
      }
      const targetText = args.text.trim();
      const wantAbsent = Boolean(args.absent);
      const timeoutMs = args.timeoutMs ?? 8000;
      const start = Date.now();

      while (Date.now() - start <= timeoutMs) {
        const present = await pageBridge.evaluate<boolean>(
          `(() => {
            const needle = ${JSON.stringify(targetText)};
            const inDialog = ${JSON.stringify(Boolean(args.inDialog))};
            const norm = (s) => String(s || "").replace(/\\s+/g, " ").trim();
            const isVisible = (el) => {
              if (!el || !(el instanceof Element)) return false;
              const style = window.getComputedStyle(el);
              if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
              const rect = el.getBoundingClientRect();
              return rect.width > 0 && rect.height > 0;
            };
            if (inDialog) {
              const dlgs = Array.from(document.querySelectorAll('[role="dialog"], .ant-modal, .ant-drawer-content, .p-dialog')).filter(isVisible);
              return dlgs.some((d) => norm(d.innerText).includes(needle));
            }
            return norm(document.body ? document.body.innerText : "").includes(needle);
          })()`,
          { timeoutMs: 5000, awaitPromise: false, returnByValue: true }
        );

        if ((!wantAbsent && present) || (wantAbsent && !present)) {
          return {
            success: true,
            action: "wait_for_text",
            text: targetText,
            absent: wantAbsent,
            elapsedMs: Date.now() - start,
            targetId: pageBridge.targetId,
            targetUrl: pageBridge.targetUrl,
          };
        }
        await new Promise((r) => setTimeout(r, 250));
      }

      throw new Error(
        `等待文本「${targetText}」${wantAbsent ? "消失" : "出现"}超时 (${timeoutMs}ms)`
      );
    }

    if (args.action === "click") {
      if (!args.text && !args.selector) {
        throw new Error("click 必须提供 text 或 selector 参数");
      }
      const res = await pageBridge.evaluate<{ ok: boolean; matchedText?: string; reason?: string }>(
        `(() => {
          const text = ${JSON.stringify((args.text || "").trim())};
          const selector = ${JSON.stringify((args.selector || "").trim())};
          const rowText = ${JSON.stringify((args.rowText || "").trim())};
          const inDialog = ${JSON.stringify(Boolean(args.inDialog))};
          const nth = ${JSON.stringify(args.nth ?? 0)};
          const norm = (s) => String(s || "").replace(/\\s+/g, " ").trim();
          const isVisible = (el) => {
            if (!el || !(el instanceof Element)) return false;
            const style = window.getComputedStyle(el);
            if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          };

          let scope = document;
          if (inDialog) {
            const dlgs = Array.from(document.querySelectorAll('[role="dialog"], .ant-modal, .ant-drawer-content, .p-dialog')).filter(isVisible);
            if (dlgs.length === 0) return { ok: false, reason: "当前页面没有可见的弹窗或抽屉" };
            scope = dlgs[dlgs.length - 1];
          }

          if (rowText) {
            const rowCandidates = Array.from(
              scope.querySelectorAll('tr, [role="row"], .ant-list-item, [class*="row"], [class*="Row"]')
            ).filter((el) => isVisible(el) && norm(el.innerText).includes(rowText));
            if (rowCandidates.length === 0) {
              return { ok: false, reason: "未找到包含文本「" + rowText + "」的行元素" };
            }
            // 选择最内层匹配行，避免选中外层整张表格容器
            rowCandidates.sort((a, b) => norm(a.innerText).length - norm(b.innerText).length);
            scope = rowCandidates[0];
          }

          let target = null;
          if (selector) {
            const list = Array.from(scope.querySelectorAll(selector)).filter(isVisible);
            target = list[nth] || null;
          } else {
            const clickableSelector =
              'button, [role="button"], a, .ant-menu-item, .ant-menu-submenu-title, [role="menuitem"], [role="tab"], .ant-tabs-tab';
            const candidates = Array.from(scope.querySelectorAll(clickableSelector)).filter(isVisible);
            const exact = candidates.filter((el) => {
              const t = norm(el.textContent || el.getAttribute("aria-label") || el.getAttribute("title"));
              return t === text;
            });
            const partial = exact.length > 0
              ? exact
              : candidates.filter((el) => {
                  const t = norm(el.textContent || el.getAttribute("aria-label") || el.getAttribute("title"));
                  return t.includes(text);
                });
            target = partial[nth] || null;
          }

          if (!target) {
            return { ok: false, reason: "未找到可点击目标: " + (selector || text) };
          }
          target.scrollIntoView({ block: "center", inline: "nearest" });
          target.click();
          return {
            ok: true,
            matchedText: norm(target.textContent || target.getAttribute("aria-label") || target.tagName).slice(0, 100),
          };
        })()`,
        { timeoutMs: 10000, awaitPromise: false, returnByValue: true }
      );

      if (!res.ok) {
        throw new Error(res.reason || "点击失败");
      }
      return {
        success: true,
        action: "click",
        matchedText: res.matchedText,
        targetId: pageBridge.targetId,
        targetUrl: pageBridge.targetUrl,
      };
    }

    if (args.action === "fill") {
      if (args.value === undefined) {
        throw new Error("fill 必须提供 value 参数");
      }
      if (!args.label && !args.selector) {
        throw new Error("fill 必须提供 label 或 selector 参数");
      }
      const res = await pageBridge.evaluate<{ ok: boolean; matchedLabel?: string; reason?: string }>(
        `(() => {
          const label = ${JSON.stringify((args.label || "").trim())};
          const selector = ${JSON.stringify((args.selector || "").trim())};
          const val = ${JSON.stringify(args.value)};
          const inDialog = ${JSON.stringify(Boolean(args.inDialog))};
          const nth = ${JSON.stringify(args.nth ?? 0)};
          const norm = (s) => String(s || "").replace(/\\s+/g, " ").trim();
          const isVisible = (el) => {
            if (!el || !(el instanceof Element)) return false;
            const style = window.getComputedStyle(el);
            if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          };

          let scope = document;
          if (inDialog) {
            const dlgs = Array.from(document.querySelectorAll('[role="dialog"], .ant-modal, .ant-drawer-content, .p-dialog')).filter(isVisible);
            if (dlgs.length === 0) return { ok: false, reason: "当前页面没有可见的弹窗或抽屉" };
            scope = dlgs[dlgs.length - 1];
          }

          let target = null;
          let matchedLabel = "";
          if (selector) {
            const list = Array.from(scope.querySelectorAll(selector)).filter(isVisible);
            target = list[nth] || null;
            matchedLabel = selector;
          } else {
            const fields = Array.from(scope.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), textarea')).filter(
              (el) => isVisible(el) && !el.closest(".ant-select")
            );
            const matched = fields.filter((el) => {
              const formItem = el.closest(".ant-form-item, .p-field, .form-item");
              const lblEl = formItem ? formItem.querySelector("label, .ant-form-item-label") : null;
              const lbl = norm(lblEl ? lblEl.textContent : "").replace(/[*：:]+$/g, "").trim();
              const ph = norm(el.getAttribute("placeholder") || "");
              const aria = norm(el.getAttribute("aria-label") || "");
              return lbl === label || lbl.includes(label) || ph.includes(label) || aria.includes(label);
            });
            target = matched[nth] || null;
            matchedLabel = label;
          }

          if (!target) {
            return { ok: false, reason: "未找到输入框: " + (selector || label) };
          }

          target.focus();
          const proto =
            target.tagName === "TEXTAREA"
              ? Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")
              : Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value");
          if (proto && proto.set) {
            proto.set.call(target, val);
          } else {
            target.value = val;
          }
          target.dispatchEvent(new Event("input", { bubbles: true }));
          target.dispatchEvent(new Event("change", { bubbles: true }));
          return { ok: true, matchedLabel };
        })()`,
        { timeoutMs: 10000, awaitPromise: false, returnByValue: true }
      );

      if (!res.ok) {
        throw new Error(res.reason || "填充输入框失败");
      }
      return {
        success: true,
        action: "fill",
        matchedLabel: res.matchedLabel,
        value: args.value,
        targetId: pageBridge.targetId,
        targetUrl: pageBridge.targetUrl,
      };
    }

    // action === "select"
    if (!args.value) {
      throw new Error("select 必须提供 value 参数（选项显示文本）");
    }
    if (!args.label && !args.selector) {
      throw new Error("select 必须提供 label 或 selector 参数");
    }
    const res = await pageBridge.evaluate<{ ok: boolean; selected?: string; reason?: string }>(
      `(async () => {
        const label = ${JSON.stringify((args.label || "").trim())};
        const selector = ${JSON.stringify((args.selector || "").trim())};
        const optText = ${JSON.stringify(args.value.trim())};
        const inDialog = ${JSON.stringify(Boolean(args.inDialog))};
        const nth = ${JSON.stringify(args.nth ?? 0)};
        const norm = (s) => String(s || "").replace(/\\s+/g, " ").trim();
        const isVisible = (el) => {
          if (!el || !(el instanceof Element)) return false;
          const style = window.getComputedStyle(el);
          if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        };

        let scope = document;
        if (inDialog) {
          const dlgs = Array.from(document.querySelectorAll('[role="dialog"], .ant-modal, .ant-drawer-content, .p-dialog')).filter(isVisible);
          if (dlgs.length === 0) return { ok: false, reason: "当前页面没有可见的弹窗或抽屉" };
          scope = dlgs[dlgs.length - 1];
        }

        let target = null;
        if (selector) {
          const list = Array.from(scope.querySelectorAll(selector)).filter(isVisible);
          target = list[nth] || null;
        } else {
          const selects = Array.from(scope.querySelectorAll("select, .ant-select, .p-dropdown")).filter(isVisible);
          const matched = selects.filter((el) => {
            const formItem = el.closest(".ant-form-item, .p-field, .form-item");
            const lblEl = formItem ? formItem.querySelector("label, .ant-form-item-label") : null;
            const lbl = norm(lblEl ? lblEl.textContent : "").replace(/[*：:]+$/g, "").trim();
            const ph = norm(el.querySelector(".ant-select-selection-placeholder")?.textContent || "");
            return lbl === label || lbl.includes(label) || ph.includes(label);
          });
          target = matched[nth] || null;
        }

        if (!target) {
          return { ok: false, reason: "未找到下拉选择框: " + (selector || label) };
        }

        if (target.tagName === "SELECT") {
          const opt = Array.from(target.options).find(
            (o) => norm(o.textContent) === optText || o.value === optText
          );
          if (!opt) return { ok: false, reason: "未找到下拉选项: " + optText };
          target.value = opt.value;
          target.dispatchEvent(new Event("change", { bubbles: true }));
          return { ok: true, selected: norm(opt.textContent) };
        }

        const trigger = target.querySelector(".ant-select-selector") || target;
        trigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        trigger.click();
        await new Promise((r) => setTimeout(r, 250));

        const options = Array.from(
          document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option, .p-dropdown-panel .p-dropdown-item, [role="option"]')
        ).filter(isVisible);
        const matchOpt =
          options.find((o) => norm(o.textContent) === optText) ||
          options.find((o) => norm(o.textContent).includes(optText));
        if (!matchOpt) {
          return { ok: false, reason: "下拉已展开，但未找到选项: " + optText };
        }
        matchOpt.click();
        return { ok: true, selected: norm(matchOpt.textContent) };
      })()`,
      { timeoutMs: 10000, awaitPromise: true, returnByValue: true }
    );

    if (!res.ok) {
      throw new Error(res.reason || "下拉选择失败");
    }
    return {
      success: true,
      action: "select",
      selected: res.selected,
      targetId: pageBridge.targetId,
      targetUrl: pageBridge.targetUrl,
    };
  },
};

export const mountMenuTool: AgentToolDefinition = {
  name: "mount_menu",
  executionMode: "offline",
  description:
    "一站式将已保存页面（PagesId）挂载到真实业务应用的菜单树并刷新缓存与页面。若未配置 preview.url 且浏览器尚未打开目标应用，会立即返回引导（零多余后台接口调用）；若已打开并登录，自动完成 appCode 识别、菜单树定位、幂等去重、父目录复用/创建、多语言消息写入、菜单节点创建及缓存刷新。",
  requiresEditor: false,
  parameters: z.object({
    pageId: z.string().min(1).describe("已保存页面的 PagesId（来自 save_page 返回的 id）"),
    title: z.string().min(1).describe("菜单显示名称（如 '测试人员管理'）"),
    parentMenu: z
      .string()
      .optional()
      .describe("可选：父目录名称（如 '测试目录'）；不传则挂在顶级目录；不存在时自动创建"),
    menuPath: z
      .string()
      .optional()
      .describe("可选：自定义路由路径（如 '/test-person'）；不传则自动生成唯一路径"),
    appCode: z
      .string()
      .optional()
      .describe("可选：目标应用 code；不传时从已打开的应用标签页 sessionStorage['app-code'] 自动读取"),
    targetId: z
      .string()
      .optional()
      .describe("可选：指定业务应用标签页 targetId"),
    urlMatch: z
      .string()
      .optional()
      .describe("可选：按 URL 或标题关键字匹配业务应用标签页"),
    reload: z
      .boolean()
      .optional()
      .default(true)
      .describe("当 navigate=false 时，挂载并刷新菜单缓存后是否自动刷新应用标签页（默认 true）"),
    navigate: z
      .boolean()
      .optional()
      .default(true)
      .describe("挂载并刷新菜单缓存后是否直接跳转到新挂载的页面 URL（默认 true，省去展开父目录与点菜单步骤）"),
    stageForMigration: z
      .boolean()
      .optional()
      .default(true)
      .describe("可选：挂载成功后是否将该菜单节点（MENU）记录到本地待迁移暂存清单（.oasis-pending-migration.json），默认 true；临时测试菜单可传 false 跳过暂存（不发远程迁移请求，任务收尾统一确认后同步）"),
  }),
  execute: async (_editor, args, context) => {
    const workspace = context?.workspace ?? WorkspaceContext.findAndLoad();
    const res = await mountMenu({
      pageId: args.pageId,
      title: args.title,
      parentMenu: args.parentMenu,
      menuPath: args.menuPath,
      appCode: args.appCode,
      targetId: args.targetId,
      urlMatch: args.urlMatch,
      reload: args.reload,
      navigate: args.navigate,
      port: workspace.config.port ?? 9222,
      previewUrl: workspace.config.preview.url,
      defaultApp: workspace.config.preview.defaultApp,
      editorUrl: workspace.config.editor.url,
      workspaceConfigPath: path.join(workspace.rootDir, "oasis.config.json"),
    });
    if (res.success && res.menuId) {
      return withMigrationStaging(
        workspace,
        res,
        {
          type: "MENU",
          configId: res.menuId,
          label: res.menuTitle || args.title,
          sourceTool: "mount_menu",
        },
        args.stageForMigration
      );
    }
    return res;
  },
};

export const deleteMenuTool: AgentToolDefinition = {
  name: "delete_menu",
  executionMode: "offline",
  description:
    "删除真实业务应用中的菜单节点并刷新菜单缓存（破坏性操作，不可撤回）。⚠️ 强制两步用户确认：首次调用不要传 confirm（或 confirm=false），工具只查询待删除菜单清单并返回 status='confirmation_required'；必须向用户展示待删菜单并等待用户明确回复确认后，再携带 confirm: true 执行真实删除。严禁未经用户确认直接传 confirm: true。",
  requiresEditor: false,
  parameters: z.object({
    menuId: z.string().optional().describe("可选：精确指定待删除菜单节点的 Id"),
    pageId: z.string().optional().describe("可选：按绑定的页面 PagesId 匹配待删除菜单项"),
    title: z
      .string()
      .optional()
      .describe("可选：按菜单显示名称精确匹配（可搭配 parentMenu 限定父目录，避免误删同名菜单）"),
    parentMenu: z
      .string()
      .optional()
      .describe("可选：搭配 title 使用，限定父目录名称"),
    recursive: z
      .boolean()
      .optional()
      .default(false)
      .describe("删除目录节点时是否级联删除下属子菜单（默认 false，遇到非空目录将拦截并列出子菜单）"),
    confirm: z
      .boolean()
      .optional()
      .default(false)
      .describe("是否已获用户明确确认；默认 false 仅预览待删除菜单不执行删除，必须在向用户展示目标并获用户明确确认后才传 true"),
    appCode: z
      .string()
      .optional()
      .describe("可选：目标业务应用 code；不传时自动从已打开的 App 标签页读取"),
    targetId: z.string().optional().describe("可选：指定业务应用标签页 targetId"),
    urlMatch: z.string().optional().describe("可选：按 URL 或标题关键字匹配业务应用标签页"),
    reload: z
      .boolean()
      .optional()
      .default(true)
      .describe("删除并刷新菜单缓存后是否重载应用标签页（默认 true）"),
  }),
  execute: async (_editor, args, context) => {
    const workspace = context?.workspace ?? WorkspaceContext.findAndLoad();
    return await deleteMenu({
      menuId: args.menuId,
      pageId: args.pageId,
      title: args.title,
      parentMenu: args.parentMenu,
      recursive: args.recursive,
      confirm: args.confirm,
      appCode: args.appCode,
      targetId: args.targetId,
      urlMatch: args.urlMatch,
      reload: args.reload,
      port: workspace.config.port ?? 9222,
      previewUrl: workspace.config.preview.url,
      defaultApp: workspace.config.preview.defaultApp,
      editorUrl: workspace.config.editor.url,
    });
  },
};

export const deletePageTool: AgentToolDefinition = {
  name: "delete_page",
  executionMode: "ide_lifecycle",
  description:
    "在 Oasis IDE 中永久删除指定页面（官方 DELETE /pages/page/{name}/{device}，破坏性操作，不可撤回）。⚠️ 强制两步用户确认：首次调用不要传 confirm（或 confirm=false），工具只查询页面是否存在及元数据并返回 status='confirmation_required'；必须向用户展示待删页面信息并等待用户明确回复确认后，再携带 confirm: true 执行真实删除。严禁未经用户确认直接传 confirm: true。",
  parameters: z.object({
    name: z.string().min(1).describe("要删除的页面名称"),
    device: z.string().optional().default("default").describe("适用设备，默认 'default'"),
    confirm: z
      .boolean()
      .optional()
      .default(false)
      .describe("是否已获用户明确确认；默认 false 仅预览待删页面不执行删除，必须在向用户展示目标并获用户明确确认后才传 true"),
    editorUrl: z
      .string()
      .optional()
      .describe("可选：目标 Oasis IDE 地址；传入时优先匹配或打开该环境标签页"),
  }),
  execute: async (editor, args, context) => {
    const overrideEditorUrl =
      typeof args?.editorUrl === "string" ? args.editorUrl.trim() : undefined;
    const workspace = context?.workspace;
    const pageBridge = context?.getOrInitPageBridge
      ? await context.getOrInitPageBridge(undefined, overrideEditorUrl)
      : context?.pageBridge ?? editor?.pageBridge;
    if (!pageBridge) {
      throw new Error("delete_page 缺少可用的 PageBridge 上下文。");
    }
    const out = await deletePage(pageBridge, {
      name: args.name,
      device: args.device,
      confirm: args.confirm,
      editorUrl: overrideEditorUrl || workspace?.config.editor.url,
      editorUsername: workspace?.config.editor.username,
      editorPassword: workspace?.config.editor.password,
    });
    context?.saveLastTargetId?.(pageBridge.targetId, pageBridge.targetUrl);
    return out;
  },
};

export const openPageTool: AgentToolDefinition = {
  name: "open_page",
  executionMode: "ide_lifecycle",
  description:
    "在 Oasis IDE 中按页面名称打开已有页面进入画布编辑态（自动展开页面列表、过滤并双击打开，并在打开后自动尝试锁定页面避免保存报未锁定错误）。若目标页已在画布打开且需从服务端强制刷新最新定义，可传 reload: true；支持直接传入 editorUrl 切换目标环境 IDE。",
  parameters: z.object({
    name: z.string().min(1).describe("要打开的已有页面名称（如 '测试人员管理'）"),
    device: z.string().optional().default("default").describe("适用设备，默认 'default'"),
    autoLock: z
      .boolean()
      .optional()
      .default(true)
      .describe("打开后是否自动调用锁定接口，默认 true"),
    reload: z
      .boolean()
      .optional()
      .default(false)
      .describe("是否强制从服务端重新加载页面定义（默认 false；当画布已被他人更新或需丢弃本地未保存态重拉时设为 true）"),
    editorUrl: z
      .string()
      .optional()
      .describe("可选：目标 Oasis IDE 地址；传入时优先匹配或打开该环境标签页"),
  }),
  execute: async (editor, args, context) => {
    const overrideEditorUrl =
      typeof args?.editorUrl === "string" ? args.editorUrl.trim() : undefined;
    const workspace = context?.workspace;
    const pageBridge = context?.getOrInitPageBridge
      ? await context.getOrInitPageBridge(undefined, overrideEditorUrl)
      : context?.pageBridge ?? editor?.pageBridge;
    if (!pageBridge) {
      throw new Error("open_page 缺少可用的 PageBridge 上下文。");
    }
    const out = await openExistingPage(pageBridge, {
      name: args.name,
      device: args.device,
      autoLock: args.autoLock,
      reload: args.reload,
      editorUrl: overrideEditorUrl || workspace?.config.editor.url,
      editorUsername: workspace?.config.editor.username,
      editorPassword: workspace?.config.editor.password,
    });
    const activeEditor =
      editor && editor.pageBridge === pageBridge ? editor : new OasisEditorBridge(pageBridge);
    await activeEditor.waitForReady(15000);
    context?.onEditorReady?.(activeEditor);
    context?.saveLastTargetId?.(pageBridge.targetId, pageBridge.targetUrl);
    let outline: string | undefined;
    try {
      const snap = await activeEditor.getSnapshot();
      outline = formatTreeOutline(snap.serializedNodes, snap.selectedNodeId);
    } catch {
      // ignore outline error
    }
    return { ...out, ...(outline ? { outline } : {}) };
  },
};

export const inspectBeTool: AgentToolDefinition = {
  name: "inspect_be",
  executionMode: "editor_read",
  description:
    "轻量只读查询 Oasis 业务模型（BM）与业务实体（BE）元数据（复用 IDE 官方与白名单接口）：1) 传 beKeyword / onlyChildBe 按 BE 名称/备注或子实体反向定位所属 BM（优先用此模式，禁止全库遍历 BM）；2) 传 listAttachmentReady: true 列出已配置附件引擎的 BE（无权限时自动降级检索文件子 BE）；3) 传 bmNames（最多 10 个）批量展开多个 BM 的主/子 BE；4) 传 bmName 列出该 BM 下全部主/子 BE；5) 传 beName 返回字段、数据集、过滤器、所属 BM（可选 includeAttachmentConfigs、includeSampleRow）；6) 传 transformCode 查码表枚举；7) 仅传 keyword 或无参搜索 BM 列表（默认 20 条，上限 80 条）。如需查询或修改 BE 的 Groovy 钩子（Hook）或自定义动作（Other），请调用 inspect_action / save_action（传 scope: \"be\"）。",
  parameters: z.object({
    bmName: z
      .string()
      .optional()
      .describe("可选：业务模型名称（如 'OJourneyDefinitionModel' 或 'TZTestPerson'）；单传时返回该 BM 下全部主/子业务实体（BE）"),
    bmNames: z
      .array(z.string())
      .optional()
      .describe("可选：批量查询多个 BM 下的主/子 BE 列表（硬上限 10 个，超限报错并提示改用 beKeyword 反查）"),
    beName: z
      .string()
      .optional()
      .describe("可选：业务实体名称（如 'OJourneyDefinition'）；传入时返回该实体的完整字段定义、数据集与过滤器"),
    parentBeName: z
      .string()
      .optional()
      .describe("可选：配合 bmName + beName + includeAttachmentConfigs: true 查询子 BE 的附件配置时指定父 BE 名称"),
    beKeyword: z
      .string()
      .optional()
      .describe("可选：按 BE 名称（英文）或备注（中文）反向搜索所属 BM 与父子关系，支持搭配 onlyChildBe"),
    onlyChildBe: z
      .boolean()
      .optional()
      .default(false)
      .describe("可选：仅筛选挂在父 BE 下的子实体（ParentBeName 非空），可单传或配合 beKeyword 使用"),
    listAttachmentReady: z
      .boolean()
      .optional()
      .default(false)
      .describe("可选：列出已配置 TZ_BE_ATTACHMENT_CONFIG（Attachment 组件可用）的 BE；若无权限自动降级检索文件类子 BE（MultipleUpload 路径）"),
    includeAttachmentConfigs: z
      .boolean()
      .optional()
      .default(false)
      .describe("可选：仅配合具体 bmName + beName 使用，通过 Bridge 查询 /com/{bm}/{be}/attachmentConfigs（禁止无参全库扫）"),
    keyword: z
      .string()
      .optional()
      .describe("可选：不传 bmName/beName/beKeyword 时按中英文关键字筛选业务模型（BM）列表"),
    transformCode: z
      .string()
      .optional()
      .describe("可选：码表/转换编码（如 'PERSON_GENDER'），返回对应枚举选项列表"),
    language: z
      .string()
      .optional()
      .describe("可选：配合 transformCode 查询码表时的语言码（如 'zh-CN'、'en'、'zh-TW' 或旧库 'ZHS'）；默认 'ZHS'（向后兼容；后端做等值匹配，2.10+ 环境若维护了 zh-CN 覆盖标签请显式传 'zh-CN'）"),
    includeSampleRow: z
      .boolean()
      .optional()
      .default(false)
      .describe("可选：传 beName 时是否顺带拉取 1 条真实数据样本与总条数（默认 false）"),
    limit: z
      .number()
      .int()
      .min(1)
      .optional()
      .default(20)
      .describe("搜索列表时最多返回条数，默认 20（BM 列表上限 80，beKeyword/onlyChildBe/listAttachmentReady 上限 50）"),
    offset: z
      .number()
      .int()
      .min(0)
      .optional()
      .default(0)
      .describe("搜索业务模型列表时的起始偏移量，默认 0（可配合 limit 翻页）"),
  }),
  execute: async (editor, args) => {
    const pageBridge = editor.pageBridge;
    const beName = (args.beName || "").trim();
    const bmNameArg = (args.bmName || "").trim();
    const parentBeNameArg = (args.parentBeName || "").trim();
    const bmNamesList = Array.from(
      new Set((Array.isArray(args.bmNames) ? args.bmNames : []).map((s: unknown) => String(s || "").trim()).filter(Boolean))
    );
    const beKeyword = (args.beKeyword || "").trim();
    const onlyChildBe = Boolean(args.onlyChildBe);
    const listAttachmentReady = Boolean(args.listAttachmentReady);
    const includeAttachmentConfigs = Boolean(args.includeAttachmentConfigs);
    const keyword = (args.keyword || "").trim();
    const transformCode = (args.transformCode || "").trim();
    const language = (args.language || "").trim() || "ZHS";
    const rawLimit = args.limit ?? 20;
    const bmListLimit = Math.min(Math.max(rawLimit, 1), 80);
    const beSearchLimit = Math.min(Math.max(rawLimit, 1), 50);
    const offset = Math.max(args.offset ?? 0, 0);
    const includeSampleRow = Boolean(args.includeSampleRow);

    if (bmNamesList.length > 10) {
      throw new Error(
        `bmNames 单次最多查询 10 个 BM（当前传入 ${bmNamesList.length} 个），请缩小范围或改用 beKeyword / onlyChildBe / listAttachmentReady 反向定位。`
      );
    }

    if (includeAttachmentConfigs && (!bmNameArg || !beName)) {
      throw new Error(
        "includeAttachmentConfigs 仅允许配合具体的 bmName 和 beName 使用（禁止无参全库扫描）；若需发现支持附件的实体，请改用 listAttachmentReady: true 或 beKeyword: 'File' + onlyChildBe: true。"
      );
    }

    return await pageBridge.evaluate<Record<string, unknown>>(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const getBridge = async (waitMs = 2500) => {
        const deadline = Date.now() + waitMs;
        while (Date.now() < deadline) {
          const cur = window.__OASIS_UI_EDITOR_BRIDGE__;
          if (cur && typeof cur.request === "function") {
            try {
              const av = typeof cur.getAvailability === "function" ? cur.getAvailability() : { ok: true };
              if (av && av.ok) return cur;
            } catch {}
          }
          await sleep(50);
        }
        return window.__OASIS_UI_EDITOR_BRIDGE__;
      };

      const bridgeRequest = async (req) => {
        const b = await getBridge();
        if (!b || typeof b.request !== "function") {
          throw new Error("当前 IDE 画布 Bridge 未就绪，请先调用 open_blank_canvas 或 open_page 进入画布后再查询 BM/BE 元数据");
        }
        return await b.request(req);
      };

      const warnings = [];
      const errText = (e) => (e && e.message ? e.message : String(e));
      const checkResp = (label, resp) => {
        if (resp && resp.ok === false) {
          let detail = "";
          try { detail = JSON.stringify(resp.data).slice(0, 200); } catch {}
          warnings.push(label + " 查询失败（HTTP " + (resp.status ?? "?") + (detail ? ": " + detail : "") + "），结果可能为空或不完整");
          return false;
        }
        return true;
      };
      const checkTotal = (label, resp, rows) => {
        const total = Number(resp?.data?.total);
        if (Number.isFinite(total) && total > rows.length) {
          warnings.push(label + "已截断（返回 " + rows.length + " / 总计 " + total + "，受后端 maxPrompt/limit 限制）");
          return true;
        }
        return false;
      };
      const extractRows = (resp) => {
        if (Array.isArray(resp?.data?.root)) return resp.data.root;
        if (Array.isArray(resp?.data?.data)) return resp.data.data;
        if (Array.isArray(resp?.data)) return resp.data;
        return [];
      };
      const hasNonAscii = (s) => /[^\\x00-\\x7F]/.test(String(s || ""));

      const mapMetaBmBeRow = (r) => {
        const parentRaw = String(r.ParentBeName || r.parentBeName || "").trim();
        const bmName = String(r.BMName || r.BmName || r.bmName || "").trim();
        const beName = String(r.BEName || r.BeName || r.beName || "").trim();
        if (!beName && !bmName) return null;
        return {
          bmName,
          beName,
          parentBeName: parentRaw || null,
          beComments: String(r.beComments || r.BeComments || r.Comments || r.comments || "").trim(),
          isChild: Boolean(parentRaw),
        };
      };
      const metaBmBeRowKey = (item) => item.bmName + "\0" + item.beName + "\0" + (item.parentBeName || "");
      const matchesBeFilter = (item, kwLower, childOnly) => {
        if (childOnly && !item.parentBeName) return false;
        if (!kwLower) return true;
        return (
          item.beName.toLowerCase().includes(kwLower) ||
          item.beComments.toLowerCase().includes(kwLower) ||
          item.bmName.toLowerCase().includes(kwLower)
        );
      };

      const fetchPromptPages = async ({
        promptName,
        condition,
        pageSize,
        maxPages = 10,
        mapRow,
        rowKey,
        clientFilter = null,
        stopWhenMatched = null,
      }) => {
        const seen = new Set();
        const matched = [];
        let firstResp = null;
        let serverTotal = NaN;
        let rawFetched = 0;
        let filteredOutCount = 0;
        let scanTruncated = false;

        for (let page = 1; page <= maxPages; page++) {
          const tzPayload = { sort: {}, condition, page, limit: pageSize, resultCount: true };
          let resp = null;
          try {
            resp = await bridgeRequest({
              url: "/com/TZMessageCollection/TZMessageCollection/promptSearch/" + promptName + "?tzParams=" +
                encodeURIComponent(JSON.stringify(tzPayload)),
              method: "GET",
            });
          } catch (e) {
            if (page === 1) {
              return {
                ok: false,
                source: promptName,
                resp: null,
                error: e,
                items: [],
                total: 0,
                serverTotal: NaN,
                serverIgnoredCondition: false,
                scanTruncated: false,
                scannedCount: 0,
                maxScan: maxPages * pageSize,
              };
            }
            scanTruncated = true;
            break;
          }

          if (!resp || resp.ok === false || resp.data === undefined) {
            if (page === 1) {
              return {
                ok: false,
                source: promptName,
                resp,
                error: null,
                items: [],
                total: 0,
                serverTotal: NaN,
                serverIgnoredCondition: false,
                scanTruncated: false,
                scannedCount: 0,
                maxScan: maxPages * pageSize,
              };
            }
            scanTruncated = true;
            break;
          }

          if (page === 1) {
            firstResp = resp;
            const tn = Number(resp?.data?.total);
            if (Number.isFinite(tn)) serverTotal = tn;
          }

          const rawRows = extractRows(resp);
          if (rawRows.length === 0) break;

          let newUnique = 0;
          for (const raw of rawRows) {
            const item = mapRow(raw);
            if (!item) continue;
            const k = rowKey(item);
            if (seen.has(k)) continue;
            seen.add(k);
            newUnique++;
            if (!clientFilter || clientFilter(item)) {
              matched.push(item);
            } else {
              filteredOutCount++;
            }
          }
          rawFetched += rawRows.length;

          const reachedTotal = Number.isFinite(serverTotal)
            ? rawFetched >= serverTotal || seen.size >= serverTotal
            : rawRows.length < pageSize;
          if (reachedTotal) break;
          if (newUnique === 0) {
            scanTruncated = true;
            break;
          }
          if (filteredOutCount === 0 && stopWhenMatched !== null && matched.length >= stopWhenMatched) {
            break;
          }
          if (page === maxPages) {
            scanTruncated = true;
          }
        }

        const serverIgnoredCondition = filteredOutCount > 0;
        const maxPromptCapped = serverTotal === 100;
        if (maxPromptCapped) {
          warnings.push(
            promptName +
              " 服务端返回 total=100，可能受后端 oasis.SearchParam.maxPrompt=100 截断导致遗漏后续记录，建议缩小关键词或收窄筛选条件。"
          );
        }
        const total = serverIgnoredCondition
          ? matched.length
          : Number.isFinite(serverTotal)
            ? Math.max(serverTotal, matched.length)
            : matched.length;
        return {
          ok: true,
          source: promptName,
          resp: firstResp,
          error: null,
          items: matched,
          total,
          serverTotal,
          serverIgnoredCondition,
          scanTruncated,
          maxPromptCapped,
          scannedCount: seen.size,
          maxScan: maxPages * pageSize,
        };
      };

      const queryMetaBmBePrompt = async (condition, pageLimit, allowFallback = true, opts = {}) => {
        const clientFilter = opts.clientFilter || null;
        const maxPages = opts.maxPages ?? 10;
        const stopWhenMatched = opts.stopWhenMatched ?? null;
        const primaryRes = await fetchPromptPages({
          promptName: "TZMetaBMBEConfigPrompt",
          condition,
          pageSize: pageLimit,
          maxPages,
          mapRow: mapMetaBmBeRow,
          rowKey: metaBmBeRowKey,
          clientFilter,
          stopWhenMatched,
        });
        if (primaryRes.ok) return primaryRes;

        if (!allowFallback) {
          return primaryRes;
        }

        const fbCond = { ...condition };
        if (fbCond["beComments-value"] !== undefined && fbCond["BEName-value"] === undefined) {
          fbCond["BEName-operator"] = "07";
          fbCond["BEName-value"] = fbCond["beComments-value"];
          delete fbCond["beComments-operator"];
          delete fbCond["beComments-value"];
        }
        const fbRes = await fetchPromptPages({
          promptName: "TZBENamePrompt",
          condition: fbCond,
          pageSize: pageLimit,
          maxPages,
          mapRow: mapMetaBmBeRow,
          rowKey: metaBmBeRowKey,
          clientFilter,
          stopWhenMatched,
        });
        if (fbRes.ok) return fbRes;
        if (fbRes.error) {
          warnings.push("BE/BM 映射查询失败（" + errText(fbRes.error) + "），结果可能为空或不完整");
        } else {
          checkResp("BE/BM 映射查询", fbRes.resp);
        }
        return fbRes;
      };

      const out = {};
      const finish = () => {
        if (warnings.length > 0) out.warnings = warnings;
        return out;
      };

      if (${JSON.stringify(transformCode)}) {
        const tc = ${JSON.stringify(transformCode)};
        const lang = ${JSON.stringify(language)};
        const tr = await bridgeRequest({
          url: "/system/TZTransform/transform/" + encodeURIComponent(tc) + "/" + encodeURIComponent(lang),
          method: "GET",
        });
        checkResp("转换值集合 " + tc, tr);
        const filterNullPlaceholder = (arr) =>
          arr.filter((item) => !(item && typeof item === "object" && "value" in item && item.value === null));
        const rawOpts = tr?.data ?? tr;
        const cleanedOpts = Array.isArray(rawOpts)
          ? filterNullPlaceholder(rawOpts)
          : rawOpts && typeof rawOpts === "object" && Array.isArray(rawOpts.data)
            ? { ...rawOpts, data: filterNullPlaceholder(rawOpts.data) }
            : rawOpts;
        out.transformCode = tc;
        out.language = lang;
        out.transformOptions = cleanedOpts;
      }

      // 模式 A：listAttachmentReady -> 探测支持附件能力的 BE（403/失败优雅降级为 File 子 BE）
      if (${JSON.stringify(listAttachmentReady)}) {
        const attLimit = ${JSON.stringify(beSearchLimit)};
        let attResp = null;
        let attErr = "";
        try {
          attResp = await bridgeRequest({
            url: "/com/TZMetaBE/TZBeAttachmentConfig/searchList?tzParams=" +
              encodeURIComponent(JSON.stringify({
                resultFld: "Id,BeId,BeName,Code,Name,StorageRuleName,StorageTypeName,MaxCount",
                sort: {},
                condition: {},
                page: 1,
                limit: attLimit,
                resultCount: true,
              })),
            method: "GET",
          });
        } catch (e) {
          attErr = errText(e);
        }

        if (attResp && attResp.ok !== false && attResp.status !== 403 && attResp.data !== undefined) {
          const rows = extractRows(attResp);
          const totalNum = Number(attResp?.data?.total);
          const configs = rows.map((r) => ({
            id: r.Id || r.id || "",
            beId: r.BeId || r.beId || "",
            beName: r.BeName || r.beName || "",
            code: r.Code || r.code || "",
            name: r.Name || r.name || "",
            storageRuleName: r.StorageRuleName || r.storageRuleName || "",
            storageTypeName: r.StorageTypeName || r.storageTypeName || "",
            ...(r.MaxCount !== undefined || r.maxCount !== undefined ? { maxCount: r.MaxCount ?? r.maxCount } : {}),
          }));
          out.mode = "listAttachmentReady";
          out.fallback = false;
          out.total = Number.isFinite(totalNum) ? totalNum : configs.length;
          out.returnedCount = configs.length;
          out.attachmentConfigs = configs;
          out.nextStepHint = "已获取配置了 TZ_BE_ATTACHMENT_CONFIG 的业务实体（适用于新标准 Attachment 组件）。选定 1-2 个候选后，调 inspect_be({ beName, includeSampleRow: true }) 查所属 BM 与字段；若目标页面只需经典多文件子表上传，也可用 MultipleUpload（不依赖 attachmentConfigs，配合 inspect_be({ beKeyword: 'File', onlyChildBe: true }) 查找文件子 BE）。";
          return finish();
        }

        const fbReason = attErr
          ? "TZBeAttachmentConfig 查询异常（" + attErr + "）"
          : "TZBeAttachmentConfig 返回 HTTP " + (attResp?.status ?? "?") + "（当前账号可能无 TZMetaBE:TZBeAttachmentConfig:retrieve 权限）";
        const fbRes = await queryMetaBmBePrompt(
          { "BEName-operator": "07", "BEName-value": "File", "ParentBeName-operator": "12", "ParentBeName-value": "" },
          Math.max(attLimit, 50),
          true,
          {
            clientFilter: (item) => matchesBeFilter(item, "file", true),
            stopWhenMatched: attLimit,
          }
        );
        const fbSliced = fbRes.items.slice(0, attLimit);
        out.mode = "listAttachmentReady";
        out.fallback = true;
        out.fallbackReason = fbReason;
        out.attachmentConfigs = [];
        out.childFileBes = fbSliced;

        if (fbSliced.length > 0) {
          if (fbRes.scanTruncated) {
            out.truncated = true;
            warnings.push(
              "后端未完全执行服务端过滤，客户端已扫描前 " + fbRes.scannedCount +
                (Number.isFinite(fbRes.serverTotal) ? " / " + fbRes.serverTotal : "") +
                " 条记录（上限 " + fbRes.maxScan + " 条）并筛选出 " + fbRes.items.length + " 条文件子 BE 命中。"
            );
          } else if (fbRes.maxPromptCapped || fbSliced.length < fbRes.total) {
            out.truncated = true;
          }
          out.total = fbRes.total;
          out.returnedCount = fbSliced.length;
          out.source = fbRes.source;
          out.nextStepHint = fbReason + "，已自动降级检索含 File 子实体的 BM/BE（childFileBes）。推荐直接使用 MultipleUpload（autoSave: true，不依赖 attachmentConfigs，仅需文件子 BE 与 parentBeIdFieldName/fileIdFieldName），选定 1 个候选后调 inspect_be({ bmName, beName }) 查看字段；若需确认新标准 Attachment 组件配置，请对已知具体 bmName+beName 调 inspect_be({ bmName, beName, includeAttachmentConfigs: true })。";
          return finish();
        }

        const standaloneRes = await queryMetaBmBePrompt(
          { "BEName-operator": "07", "BEName-value": "File" },
          Math.max(attLimit, 50),
          true,
          {
            clientFilter: (item) => matchesBeFilter(item, "file", false) || matchesBeFilter(item, "附件", false),
            stopWhenMatched: attLimit,
          }
        );
        const standaloneSliced = standaloneRes.items.slice(0, attLimit);
        if (standaloneRes.scanTruncated) {
          out.truncated = true;
          warnings.push(
            "后端未完全执行服务端过滤，客户端已放宽扫描前 " + standaloneRes.scannedCount +
              (Number.isFinite(standaloneRes.serverTotal) ? " / " + standaloneRes.serverTotal : "") +
              " 条记录（上限 " + standaloneRes.maxScan + " 条）并筛选出 " + standaloneRes.items.length + " 条独立文件 BE 命中。"
          );
        } else if (standaloneRes.maxPromptCapped || standaloneSliced.length < standaloneRes.total) {
          out.truncated = true;
        }
        out.standaloneFileBes = standaloneSliced;
        out.total = standaloneRes.total;
        out.returnedCount = standaloneSliced.length;
        out.source = standaloneRes.source || fbRes.source;
        out.nextStepHint = standaloneSliced.length > 0
          ? fbReason + "，且按 onlyChildBe 检索 File 子实体返回 0 条（childFileBes 为空），已自动放宽为不限 onlyChildBe 的 File/附件 匹配并命中独立建模文件 BE（standaloneFileBes）。选定 1 个候选后调 inspect_be({ bmName, beName }) 查看字段（确认文件 ID / 关联外键字段），再结合 MultipleUpload 或 Attachment 组件方案搭建。"
          : fbReason + "，且按 File 子实体及放宽不限 onlyChildBe 的 File/附件 匹配均返回 0 条。可改用 inspect_be({ beKeyword: '<业务域关键词>' }) 查找目标 BM/BE，或对已知 bmName+beName 调 inspect_be({ bmName, beName, includeAttachmentConfigs: true })。";
        return finish();
      }

      // 模式 B：bmNames 批量查询多个 BM（上限 10 个）
      if (${JSON.stringify(bmNamesList)}.length > 0) {
        const targetBms = ${JSON.stringify(bmNamesList)};
        const byBm = {};
        const exactBmSet = new Set(targetBms);
        const lowerBmMap = new Map();
        for (const bm of targetBms) {
          byBm[bm] = [];
          const lower = bm.toLowerCase();
          if (!lowerBmMap.has(lower)) lowerBmMap.set(lower, bm);
        }
        const resolveTargetBm = (rawBm) => {
          if (!rawBm) return null;
          if (exactBmSet.has(rawBm)) return rawBm;
          return lowerBmMap.get(rawBm.toLowerCase()) || null;
        };

        const fillMissingFromSummary = async (bms) => {
          const summaries = await Promise.all(
            bms.map(async (bm) => {
              try {
                const resp = await bridgeRequest({
                  url: "/business-entities/summary?businessModule=" + encodeURIComponent(bm),
                  method: "GET",
                });
                checkResp("BM(" + bm + ") 实体列表", resp);
                return { bm, rows: extractRows(resp) };
              } catch (e) {
                warnings.push("BM(" + bm + ") 实体列表 查询失败（" + errText(e) + "）");
                return { bm, rows: [] };
              }
            })
          );
          for (const { bm, rows } of summaries) {
            byBm[bm] = rows.map((e) => {
              const linkStr = typeof e.link === "string" && e.link.trim() ? e.link.trim() : null;
              const linkParts = linkStr ? linkStr.split("/").filter(Boolean) : [];
              const parentBeName = linkParts.length >= 2 ? linkParts[linkParts.length - 2] : null;
              return {
                beName: e.name || e.Name || "",
                parentBeName,
                beComments: e.displayName || e.DisplayName || "",
                isPrimary: !linkStr,
              };
            });
          }
        };

        const batchPrompt = await queryMetaBmBePrompt(
          { "BMName-operator": "10", "BMName-value": targetBms },
          200,
          false,
          {
            maxPages: 5,
            clientFilter: (item) => Boolean(resolveTargetBm(item.bmName)),
          }
        );

        if (batchPrompt.ok) {
          for (const item of batchPrompt.items) {
            const canonicalBm = resolveTargetBm(item.bmName);
            if (!canonicalBm) continue;
            byBm[canonicalBm].push({
              beName: item.beName,
              parentBeName: item.parentBeName,
              beComments: item.beComments,
              isPrimary: !item.parentBeName,
            });
          }
          const missingBms = targetBms.filter((bm) => byBm[bm].length === 0);
          let sourceLabel = batchPrompt.source;
          if (missingBms.length > 0 && (batchPrompt.serverIgnoredCondition || batchPrompt.scanTruncated)) {
            await fillMissingFromSummary(missingBms);
            sourceLabel = batchPrompt.source + "+business-entities/summary";
          }
          out.bmNames = targetBms;
          out.source = sourceLabel;
          out.byBm = byBm;
          out.nextStepHint = "已一次性获取 " + targetBms.length + " 个 BM 的主/子 BE 映射。请选定 1 个候选调 inspect_be({ bmName, beName }) 查看字段后直接进入搭建。";
          return finish();
        }

        // 降级为受 10 个上限保护的并发 /business-entities/summary
        await fillMissingFromSummary(targetBms);
        out.bmNames = targetBms;
        out.source = "business-entities/summary";
        out.byBm = byBm;
        out.nextStepHint = "已通过 /business-entities/summary 批量获取 " + targetBms.length + " 个 BM 的主/子 BE 列表。请选定 1 个候选调 inspect_be({ bmName, beName }) 查看字段后直接进入搭建。";
        return finish();
      }

      // 模式 C：beKeyword / onlyChildBe 按 BE 反查所属 BM 或查子实体
      if (${JSON.stringify(beKeyword)} || (${JSON.stringify(onlyChildBe)} && !${JSON.stringify(bmNameArg)} && !${JSON.stringify(beName)})) {
        const bkw = ${JSON.stringify(beKeyword)};
        const bkwLower = bkw.toLowerCase();
        const childOnly = ${JSON.stringify(onlyChildBe)};
        const lim = ${JSON.stringify(beSearchLimit)};
        const off = ${JSON.stringify(offset)};
        const condition = {};
        if (bkw) {
          if (hasNonAscii(bkw)) {
            condition["beComments-operator"] = "07";
            condition["beComments-value"] = bkw;
          } else {
            condition["BEName-operator"] = "07";
            condition["BEName-value"] = bkw;
          }
        }
        if (childOnly) {
          condition["ParentBeName-operator"] = "12";
          condition["ParentBeName-value"] = "";
        }
        const searchRes = await queryMetaBmBePrompt(condition, Math.max(lim, 50), true, {
          clientFilter: (item) => matchesBeFilter(item, bkwLower, childOnly),
          stopWhenMatched: off + lim,
        });
        const sliced = searchRes.items.slice(off, off + lim);
        const totalMatched = searchRes.total;
        const hasMore = off + sliced.length < totalMatched;
        if (searchRes.scanTruncated) {
          out.truncated = true;
          warnings.push(
            "后端未完全执行服务端过滤，客户端已扫描前 " + searchRes.scannedCount +
              (Number.isFinite(searchRes.serverTotal) ? " / " + searchRes.serverTotal : "") +
              " 条记录（上限 " + searchRes.maxScan + " 条）并筛选出 " + searchRes.items.length + " 条命中；如需更多结果请缩小 beKeyword。"
          );
        } else if (searchRes.maxPromptCapped) {
          out.truncated = true;
          if (hasMore) out.nextOffset = off + sliced.length;
        } else if (hasMore) {
          out.truncated = true;
          out.nextOffset = off + sliced.length;
        }
        if (bkw) out.beKeyword = bkw;
        if (childOnly) out.onlyChildBe = true;
        if (off > 0) out.offset = off;
        out.source = searchRes.source;
        out.total = totalMatched;
        out.returnedCount = sliced.length;
        out.items = sliced;
        out.nextStepHint = sliced.length > 0
          ? "已命中 " + sliced.length + " 个 BE/BM 映射（总计 " + totalMatched + "）。请直接选定 1 个候选调用 inspect_be({ bmName: '" + (sliced[0].bmName || "<bmName>") + "', beName: '" + (sliced[0].beName || "<beName>") + "' }) 查看字段后进入搭建，禁止继续全库遍历。"
          : "未命中匹配 BE，可尝试更短的英文/中文 beKeyword，或调用 inspect_be({ listAttachmentReady: true }) 探测已配附件的实体。";
        return finish();
      }

      // 模式 1：传入 bmName 且未传 beName -> 走官方 /business-entities/summary 精确列出该 BM 下全部主/子实体
      if (${JSON.stringify(bmNameArg)} && !${JSON.stringify(beName)}) {
        const bm = ${JSON.stringify(bmNameArg)};
        const resp = await bridgeRequest({
          url: "/business-entities/summary?businessModule=" + encodeURIComponent(bm),
          method: "GET",
        });
        const rawEntities = extractRows(resp);
        out.bmName = bm;
        out.entityCount = rawEntities.length;
        out.entities = rawEntities.map((e) => {
          const linkStr = typeof e.link === "string" && e.link.trim() ? e.link.trim() : null;
          const linkParts = linkStr ? linkStr.split("/").filter(Boolean) : [];
          const parentBeName = linkParts.length >= 2 ? linkParts[linkParts.length - 2] : undefined;
          return {
            id: e.id ?? e.Id ?? undefined,
            name: e.name || e.Name || "",
            displayName: e.displayName || e.DisplayName || "",
            isPrimary: !linkStr,
            link: linkStr,
            ...(parentBeName ? { parentBeName } : {}),
          };
        });
        const primaryEntity = out.entities.find((e) => e.isPrimary && String(e.name || "").toLowerCase() !== "common") || out.entities.find((e) => e.isPrimary);
        if (primaryEntity?.name) {
          out.primaryBeName = primaryEntity.name;
        }
        out.nextStepHint = "已获取业务模块 " + bm + " 下的全部业务实体（isPrimary: true 为主 BE；子 BE 已从 link 拆出 parentBeName，配置子表/子表单时填 beName + parentBeName + parentId）。下一步可调 inspect_be({ bmName: '" + bm + "', beName: '<实体名>' }) 查看字段、数据集与已有 Prompt，并调 ensure_messages({ bmName: '" + bm + "' }) 查看可用消息集合，搭页面时请在 apply_ui_tree 传入 rootProps: { bmName: '" + bm + "' }。";
        return finish();
      }

      // 模式 2：传入 beName -> 轻量化并发查字段 + Dataset(/business-entities/dataset) + Filter + Prompt + 所属 BM (+ 可选 attachmentConfigs)
      if (${JSON.stringify(beName)}) {
        const bn = ${JSON.stringify(beName)};
        const bmArg = ${JSON.stringify(bmNameArg)};
        const parentArg = ${JSON.stringify(parentBeNameArg)};
        const wantAtt = ${JSON.stringify(includeAttachmentConfigs)};

        const fetchDatasets = async () => {
          try {
            const dsLite = await bridgeRequest({
              url: "/business-entities/dataset?businessName=" + encodeURIComponent(bn),
              method: "GET",
            });
            if (dsLite && dsLite.ok !== false && (Array.isArray(dsLite.data) || Array.isArray(dsLite?.data?.data))) {
              return extractRows(dsLite);
            }
          } catch {}
          // 降级 DatasetConfiguration
          const dsResp = await bridgeRequest({
            url: "/com/TZMessageCollection/TZMessageCollection/promptSearch/DatasetConfiguration?tzParams=" +
              encodeURIComponent(JSON.stringify({ sort: {}, condition: { "BeName-operator": "01", "BeName-value": bn }, page: 1, limit: 50, resultCount: true })),
            method: "GET",
          }).catch((e) => { warnings.push("Dataset 列表 查询失败（" + errText(e) + "），结果可能为空或不完整"); return null; });
          checkResp("Dataset 列表", dsResp);
          const rows = Array.isArray(dsResp?.data?.root) ? dsResp.data.root : [];
          if (checkTotal("Dataset 列表", dsResp, rows)) out.truncated = true;
          return rows;
        };

        const fetchAttachmentConfigs = async () => {
          if (!wantAtt || !bmArg) return null;
          const attUrl = parentArg
            ? "/com/" + encodeURIComponent(bmArg) + "/" + encodeURIComponent(parentArg) + "/" + encodeURIComponent(bn) + "/attachmentConfigs"
            : "/com/" + encodeURIComponent(bmArg) + "/" + encodeURIComponent(bn) + "/attachmentConfigs";
          try {
            const resp = await bridgeRequest({ url: attUrl, method: "GET" });
            if (resp && resp.ok !== false && resp.status !== 403 && resp.status !== 404) {
              return { configs: extractRows(resp), note: null };
            }
            return {
              configs: [],
              note: "接口 " + attUrl + " 返回 HTTP " + (resp?.status ?? "?") + "（未配置 TZ_BE_ATTACHMENT_CONFIG 或当前账号无权限）；若使用经典多文件上传请改用 MultipleUpload（不依赖 attachmentConfigs）。",
            };
          } catch (e) {
            return {
              configs: [],
              note: "接口 " + attUrl + " 查询失败（" + errText(e) + "）；若使用经典多文件上传请改用 MultipleUpload（不依赖 attachmentConfigs）。",
            };
          }
        };

        const fetchPrompts = async () => {
          let promptResp = null;
          let promptErr = null;
          try {
            promptResp = await bridgeRequest({
              url: "/prompt/TZPrompt/TZPrompt/searchList?tzParams=" +
                encodeURIComponent(JSON.stringify({
                  resultFld: "Id,Name,BeName,LabelFieldName,ValueFieldName,Comments",
                  sort: {},
                  condition: { "BeName-operator": "01", "BeName-value": bn },
                  page: 1,
                  limit: 50,
                  resultCount: false,
                })),
              method: "GET",
            });
          } catch (e) {
            promptErr = e;
          }

          if (promptResp && promptResp.ok !== false && promptResp.status !== 403) {
            return Array.isArray(promptResp?.data?.root) ? promptResp.data.root : extractRows(promptResp);
          }

          // 403 或权限/查询失败时优雅降级调 @PermissionFree 的 /prompt/summary 按 beName 过滤
          try {
            const summaryResp = await bridgeRequest({
              url: "/prompt/summary",
              method: "GET",
            });
            if (summaryResp && summaryResp.ok !== false && summaryResp.data !== undefined) {
              return extractRows(summaryResp).filter((pt) => {
                const ptBe = String(pt.beName || pt.BeName || pt.businessEntityName || "").trim();
                return ptBe === bn;
              });
            }
          } catch {}

          if (promptErr) {
            warnings.push("Prompt 列表 查询失败（" + errText(promptErr) + "），结果可能为空或不完整");
          } else {
            checkResp("Prompt 列表", promptResp);
          }
          return [];
        };

        const [fResp, rawDatasets, filterResp, rawPrompts, owningRes, attResult] = await Promise.all([
          bridgeRequest({
            url: "/business-entities/field?businessName=" + encodeURIComponent(bn),
            method: "GET",
          }),
          fetchDatasets(),
          bridgeRequest({
            url: "/com/TZMessageCollection/TZMessageCollection/promptSearch/FilterConfiguration?tzParams=" +
              encodeURIComponent(JSON.stringify({ sort: {}, condition: { "BeName-operator": "01", "BeName-value": bn }, page: 1, limit: 50, resultCount: true })),
            method: "GET",
          }).catch((e) => { warnings.push("Filter 列表 查询失败（" + errText(e) + "），结果可能为空或不完整"); return null; }),
          fetchPrompts(),
          bmArg
            ? Promise.resolve(null)
            : queryMetaBmBePrompt({ "BEName-operator": "01", "BEName-value": bn }, 50, true, {
                clientFilter: (item) => item.beName === bn && Boolean(item.bmName),
              }),
          fetchAttachmentConfigs(),
        ]);

        const rawFields = extractRows(fResp);
        checkResp("Filter 列表", filterResp);
        const rawFilters = Array.isArray(filterResp?.data?.root) ? filterResp.data.root : [];
        if (checkTotal("Filter 列表", filterResp, rawFilters)) out.truncated = true;

        let suggestedBmNames = [];
        let owningBms = [];
        if (bmArg) {
          suggestedBmNames = [bmArg];
        } else if (owningRes && owningRes.items.length > 0) {
          owningBms = owningRes.items
            .filter((m) => m.bmName && m.beName === bn)
            .map((m) => ({
              bmName: m.bmName,
              parentBeName: m.parentBeName,
              isPrimary: !m.parentBeName,
            }));
          suggestedBmNames = Array.from(new Set(owningBms.map((m) => m.bmName))).slice(0, 10);
        }
        if (owningRes && owningRes.scanTruncated) {
          warnings.push(
            "所属 BM 反查已扫描前 " + owningRes.scannedCount +
              (Number.isFinite(owningRes.serverTotal) ? " / " + owningRes.serverTotal : "") +
              " 条记录（上限 " + owningRes.maxScan + " 条），owningBms 可能不完整。"
          );
        }

        out.beName = bn;
        if (bmArg) out.bmName = bmArg;
        if (owningBms.length > 0) out.owningBms = owningBms;
        out.suggestedBmNames = suggestedBmNames;
        out.bmHint = suggestedBmNames.length > 0
          ? "使用该 BE 时必须在 ROOT (PageRoot) 上配置 bmName（推荐: " + suggestedBmNames[0] + "），可通过 apply_ui_tree 的 rootProps: { bmName } 一次设置。"
          : "未找到所属 BM，请先调用 inspect_be({ beKeyword: '" + bn + "' }) 确认对应 bmName，再配到 ROOT.bmName。";
        out.fieldCount = rawFields.length;
        out.fields = rawFields.map((f) => ({
          name: f.name,
          displayName: f.displayName || f.label || f.description || "",
          type: f.type,
          length: f.length ?? undefined,
          precision: f.precision ?? undefined,
          fieldProperties: f.fieldProperties ?? undefined,
          joinType: f.joinType ?? undefined,
          controlType: f.controlType ?? undefined,
          transformCode: f.transformCode || f.transform || undefined,
          promptName: f.promptName || undefined,
          systemField: f.systemField ?? undefined,
          required: f.required ?? undefined,
        }));
        if (rawDatasets.length > 0) {
          out.datasets = rawDatasets.map((d) => {
            const dsType = d.Type || d.type || d.DataSetType || d.dataSetType || d.datasetType || "";
            return {
              id: d.Id || d.id || "",
              name: d.Name || d.name || "",
              displayName: d.DisplayName || d.displayName || "",
              ...(dsType ? { type: dsType } : {}),
            };
          });
        }
        if (rawFilters.length > 0) {
          out.filters = rawFilters.map((fl) => ({
            id: fl.Id || fl.id || "",
            name: fl.Name || fl.name || "",
            displayName: fl.DisplayName || fl.displayName || "",
          }));
        }
        if (rawPrompts.length > 0) {
          out.prompts = rawPrompts.map((pt) => ({
            id: pt.Id || pt.id || "",
            name: pt.Name || pt.name || "",
            labelFieldName: pt.LabelFieldName || pt.labelFieldName || "",
            valueFieldName: pt.ValueFieldName || pt.valueFieldName || "",
            ...(pt.Comments || pt.comments ? { comments: pt.Comments || pt.comments } : {}),
          }));
        }
        if (attResult) {
          out.attachmentConfigs = attResult.configs;
          if (attResult.note) out.attachmentConfigNote = attResult.note;
        }

        if (${JSON.stringify(includeSampleRow)} && rawFields.length > 0) {
          const effectiveBm = bmArg || suggestedBmNames[0] || bn;
          const fldNames = rawFields.slice(0, 20).map((f) => f.name).filter(Boolean).join(",");
          const q = new URLSearchParams({
            tzParams: JSON.stringify({
              resultFld: fldNames || "Id",
              sort: {},
              condition: {},
              dataset: "",
              page: 1,
              limit: 1,
              resultCount: true,
              filterName: "",
            }),
          });
          const sResp = await bridgeRequest({
            url: "/com/" + encodeURIComponent(effectiveBm) + "/" + encodeURIComponent(bn) + "/searchList?" + q.toString(),
            method: "GET",
          }).catch(() => null);
          out.sample = {
            bmName: effectiveBm,
            ok: Boolean(sResp?.ok),
            total: sResp?.data?.total ?? null,
            row: sResp?.data?.root?.[0] ?? null,
          };
        }
        return finish();
      }

      // 模式 3：BM 列表模式（优先 TZBMNamePrompt + 服务端 condition 下推，失败降级 BmConfiguration；默认 20 上限 80）
      if (!${JSON.stringify(transformCode)}) {
        const kw = ${JSON.stringify(keyword)};
        const kwLower = kw.toLowerCase();
        const lim = ${JSON.stringify(bmListLimit)};
        const off = ${JSON.stringify(offset)};
        const serverPage = Math.floor(off / lim) + 1;
        const primaryCond = {};
        if (kw) {
          if (hasNonAscii(kw)) {
            primaryCond["Comments-operator"] = "07";
            primaryCond["Comments-value"] = kw;
          } else {
            primaryCond["Name-operator"] = "07";
            primaryCond["Name-value"] = kw;
          }
        }

        const mapBmRow = (r) => {
          const name = String(r.Name || r.name || "").trim();
          if (!name) return null;
          const primaryBe = r.PrimaryBEName || r.primaryBeName;
          return {
            name,
            ...(primaryBe ? { primaryBeName: primaryBe } : {}),
            module: r.Module || r.module || "",
            comments: r.Comments || r.comments || "",
          };
        };
        const matchesBmKeyword = (x) =>
          x.name.toLowerCase().includes(kwLower) ||
          (x.comments || "").toLowerCase().includes(kwLower) ||
          (x.module || "").toLowerCase().includes(kwLower) ||
          (x.primaryBeName || "").toLowerCase().includes(kwLower);

        if (kwLower) {
          let bmRes = await fetchPromptPages({
            promptName: "TZBMNamePrompt",
            condition: primaryCond,
            pageSize: 80,
            maxPages: 10,
            mapRow: mapBmRow,
            rowKey: (x) => x.name,
            clientFilter: matchesBmKeyword,
            stopWhenMatched: off + lim,
          });
          if (!bmRes.ok) {
            const fbCond = !hasNonAscii(kw) ? { "Name-operator": "07", "Name-value": kw } : {};
            bmRes = await fetchPromptPages({
              promptName: "BmConfiguration",
              condition: fbCond,
              pageSize: 80,
              maxPages: 10,
              mapRow: mapBmRow,
              rowKey: (x) => x.name,
              clientFilter: matchesBmKeyword,
              stopWhenMatched: off + lim,
            });
            if (!bmRes.ok) {
              if (bmRes.error) {
                warnings.push("BM 列表 查询失败（" + errText(bmRes.error) + "），结果可能为空或不完整");
              } else {
                checkResp("BM 列表", bmRes.resp);
              }
            }
          }
          const sliced = bmRes.items.slice(off, off + lim);
          const totalBms = bmRes.total;
          const hasMore = off + sliced.length < totalBms;
          if (bmRes.scanTruncated) {
            out.truncated = true;
            warnings.push(
              "后端未完全执行服务端过滤，BM 列表客户端已扫描前 " + bmRes.scannedCount +
                (Number.isFinite(bmRes.serverTotal) ? " / " + bmRes.serverTotal : "") +
                " 条记录（上限 " + bmRes.maxScan + " 条）并筛选出 " + bmRes.items.length + " 条命中；请尝试更精确的 keyword。"
            );
          } else if (bmRes.maxPromptCapped) {
            out.truncated = true;
            if (hasMore) out.nextOffset = off + sliced.length;
          } else if (hasMore) {
            out.truncated = true;
            out.nextOffset = off + sliced.length;
          }
          out.source = bmRes.source;
          out.totalBusinessModels = totalBms;
          if (off > 0) out.offset = off;
          out.returnedCount = sliced.length;
          out.businessModels = sliced;
          out.bmHint = hasMore
            ? "当前返回第 " + (off + 1) + "-" + (off + sliced.length) + " 条（共 " + totalBms + " 条），可传更精确的 keyword 或 offset: " + (off + sliced.length) + "；如需按子实体或附件定位 BM，请改用 beKeyword / onlyChildBe / listAttachmentReady，禁止逐个展开全部 BM。"
            : "请先从 businessModels 选定业务模型 bmName（对应 ROOT.bmName），再调用 inspect_be({ bmName }) 获取该模型下全部主/子业务实体（BE）。";
        } else {
          let bmResp = null;
          let usedSource = "TZBMNamePrompt";
          try {
            bmResp = await bridgeRequest({
              url: "/com/TZMessageCollection/TZMessageCollection/promptSearch/TZBMNamePrompt?tzParams=" +
                encodeURIComponent(JSON.stringify({ sort: {}, condition: primaryCond, page: serverPage, limit: lim, resultCount: true })),
              method: "GET",
            });
          } catch {
            bmResp = null;
          }

          if (!bmResp || bmResp.ok === false || bmResp.data === undefined) {
            usedSource = "BmConfiguration";
            try {
              bmResp = await bridgeRequest({
                url: "/com/TZMessageCollection/TZMessageCollection/promptSearch/BmConfiguration?tzParams=" +
                  encodeURIComponent(JSON.stringify({ sort: {}, condition: {}, page: serverPage, limit: lim, resultCount: true })),
                method: "GET",
              });
              checkResp("BM 列表", bmResp);
            } catch (e) {
              warnings.push("BM 列表 查询失败（" + errText(e) + "），结果可能为空或不完整");
              bmResp = null;
            }
          }

          const mapped = extractRows(bmResp).map(mapBmRow).filter(Boolean);
          const respTotalNum = Number(bmResp?.data?.total);
          const isClientFullArray = mapped.length > lim;
          const sliced = isClientFullArray ? mapped.slice(off, off + lim) : mapped.slice(0, lim);
          const totalBms = Number.isFinite(respTotalNum)
            ? respTotalNum
            : isClientFullArray
              ? mapped.length
              : off + sliced.length;
          const hasMore = off + sliced.length < totalBms;
          if (Number.isFinite(respTotalNum) && respTotalNum > sliced.length && !isClientFullArray && off === 0) {
            checkTotal("BM 列表", bmResp, sliced);
          }
          if (respTotalNum === 100) {
            out.truncated = true;
            warnings.push(
              usedSource +
                " 服务端返回 total=100，可能受后端 oasis.SearchParam.maxPrompt=100 截断导致遗漏后续记录，建议传更精确的 keyword 或改用 beKeyword 反查。"
            );
          }

          out.source = usedSource;
          out.totalBusinessModels = totalBms;
          if (off > 0) out.offset = off;
          out.returnedCount = sliced.length;
          out.businessModels = sliced;
          if (hasMore) {
            out.truncated = true;
            out.nextOffset = off + sliced.length;
          }
          out.bmHint = hasMore
            ? "当前返回第 " + (off + 1) + "-" + (off + sliced.length) + " 条（共 " + totalBms + " 条），可传更精确的 keyword 或 offset: " + (off + sliced.length) + "；如需按子实体或附件定位 BM，请改用 beKeyword / onlyChildBe / listAttachmentReady，禁止逐个展开全部 BM。"
            : "请先从 businessModels 选定业务模型 bmName（对应 ROOT.bmName），再调用 inspect_be({ bmName }) 获取该模型下全部主/子业务实体（BE）。";
        }
      }

      return finish();
    })()`);
  },
};

export const createPromptTool: AgentToolDefinition = {
  name: "create_prompt",
  executionMode: "offline",
  description:
    "一站式快速创建 Prompt（PT）及其字段配置，自动反查 BE/字段 Id 并按消息集合规范补齐字段的 zh-CN TagCode（{beName}.{fieldName}）；同名已存在时幂等复用，创建后无需刷新缓存，可直接在 Prompt 组件或表格列 promptName 中使用。",
  requiresEditor: false,
  parameters: z.object({
    name: z.string().min(1).describe("Prompt 名称（对应组件属性 promptName，如 'EmployeeSelectPrompt'）"),
    beName: z.string().min(1).describe("对应的业务实体名称（BE Name，如 'TZOrganizationApplication'）"),
    labelField: z.string().min(1).describe("选中后展示在输入框中的字段名（PtLabel Field，如 'Name'）"),
    valueField: z
      .string()
      .optional()
      .describe("选中后实际写入表单的值字段名（PtValue Field，默认 'Id'）"),
    fields: z
      .array(
        z.object({
          fieldName: z.string().min(1).describe("BE 字段名"),
          displayName: z
            .string()
            .optional()
            .describe("可选：字段中文显示名（当消息集合缺失该字段时自动写入 zh-CN 消息；省略时取 BE 字段注释或字段名）"),
          display: z
            .boolean()
            .optional()
            .describe("是否在 Prompt 弹窗列表中显示（默认：非 valueField 为 true，valueField 为 false）"),
          searchable: z
            .boolean()
            .optional()
            .describe("是否作为 Prompt 弹窗查询条件（默认跟随 display）"),
          required: z.boolean().optional().describe("作为查询条件时是否必填（默认 false）"),
          displayOrder: z.number().int().optional().describe("展示顺序（默认按传入顺序从 1 递增）"),
          controlType: z
            .string()
            .optional()
            .describe("控件类型（省略时自动从 BE 元数据读取或推导，默认 'string'）"),
          transformCode: z
            .string()
            .optional()
            .describe("转换值集合码表（省略时自动从 BE 元数据带出）"),
          promptTableName: z
            .string()
            .optional()
            .describe("可选：当 controlType 为 'prompt' 时的嵌套 Prompt 名称（按后端约定写入 TransformCode-value，优先于 BE 字段的 PTBEName；部分旧 BE 中 PTBEName 可能存目标 BE 名，可传此参数精确覆盖）"),
          type: z.string().optional().describe("字段类型，默认 'normal'"),
          comments: z.string().optional().describe("备注"),
        })
      )
      .optional()
      .describe("可选：Prompt 弹窗展示/搜索字段列表；省略时自动包含 valueField（隐藏）与 labelField（展示+搜索）"),
    datasetName: z.string().optional().describe("可选：关联数据集名称（自动反查 DatasetId）"),
    searchSpec: z.string().optional().describe("可选：固定过滤条件（Search Spec，如 \"IS_DELETE='N'\"）"),
    comments: z.string().optional().describe("可选：备注说明"),
    ensureMessages: z
      .boolean()
      .optional()
      .describe("是否自动确保 BE 消息集合与字段 zh-CN 消息存在（默认 true）"),
    targetId: z.string().optional().describe("可选：指定管理端或业务应用标签页 targetId"),
    urlMatch: z.string().optional().describe("可选：按 URL 或标题匹配管理端/应用标签页"),
    stageForMigration: z
      .boolean()
      .optional()
      .default(true)
      .describe("可选：创建成功后是否将该 Prompt（PROMPT）记录到本地待迁移暂存清单（.oasis-pending-migration.json），默认 true；临时测试项可传 false 跳过暂存（不发远程迁移请求，任务收尾统一确认后同步）"),
  }),
  execute: async (_editor, args, context) => {
    const workspace = context?.workspace ?? WorkspaceContext.findAndLoad();
    const config = workspace.config;
    const res = await createPrompt({
      name: args.name,
      beName: args.beName,
      labelField: args.labelField,
      valueField: args.valueField,
      fields: args.fields,
      datasetName: args.datasetName,
      searchSpec: args.searchSpec,
      comments: args.comments,
      ensureMessages: args.ensureMessages,
      targetId: args.targetId,
      urlMatch: args.urlMatch,
      port: config?.port ?? 9222,
      adminUrl: config?.preview?.adminUrl,
      previewUrl: config?.preview?.url,
      editorUrl: config?.editor?.url,
    });
    if (res.success && res.promptId) {
      return withMigrationStaging(
        workspace,
        res,
        {
          type: "PROMPT",
          configId: res.promptId,
          label: res.name || args.name,
          sourceTool: "create_prompt",
        },
        args.stageForMigration
      );
    }
    return res;
  },
};

export const ensureMessagesTool: AgentToolDefinition = {
  name: "ensure_messages",
  executionMode: "offline",
  description:
    "查询或自动批量创建/补齐消息集合（TZMessageCollection + TZMessageInfo，无需刷新缓存）。只传 bmName（或 collectionCode）不传 items 时为只读查询，返回该 BM 下已加载的全部集合与词条；传入 collectionCode + items 时自动确保集合存在并幂等写入缺失的 zh-CN / en 词条，直接返回可用于组件属性的 `{ _type: 'MessageCollection', value: '<collectionCode>.<code>' }`。",
  requiresEditor: false,
  parameters: z.object({
    bmName: z
      .string()
      .optional()
      .describe("可选：业务模块名（BM Name）。只读查询该 BM 下已加载的全部消息集合（含检测是否挂载 common）"),
    collectionCode: z
      .string()
      .optional()
      .describe("消息集合编码（写入模式必填；必须为当前页面 ROOT.bmName 下的主 BE 或子 BE 名称）"),
    collectionDesc: z
      .string()
      .optional()
      .describe("可选：新建消息集合时的中文描述（同时自动写入自引用分组词条，供 IDE 树选择器显示中文名）"),
    items: z
      .array(
        z.object({
          code: z.string().min(1).describe("消息编码（如 'PageTitle'、'SubmitBtn'），最终 TagCode 为 '{collectionCode}.{code}'"),
          zhCN: z.string().min(1).describe("中文文案（zh-CN）"),
          en: z.string().optional().describe("英文文案（en，建议同时提供以便双语国际化）"),
        })
      )
      .optional()
      .describe("可选：要批量创建或补齐的词条列表；省略时为只读查询模式"),
    locale: z.string().optional().describe("可选：只读查询时的语言，默认 'zh-CN'"),
    targetId: z.string().optional().describe("可选：指定管理端或业务应用标签页 targetId"),
    urlMatch: z.string().optional().describe("可选：按 URL 或标题匹配标签页"),
    stageForMigration: z
      .boolean()
      .optional()
      .default(true)
      .describe("可选：写入词条后是否将该消息集合（MESSAGE）记录到本地待迁移暂存清单（.oasis-pending-migration.json），默认 true；临时测试项可传 false 跳过暂存（不发远程迁移请求，任务收尾统一确认后同步）"),
  }),
  execute: async (_editor, args, context) => {
    const workspace = context?.workspace ?? WorkspaceContext.findAndLoad();
    const config = workspace.config;
    const res = await ensureMessages({
      bmName: args.bmName,
      collectionCode: args.collectionCode,
      collectionDesc: args.collectionDesc,
      items: args.items,
      locale: args.locale,
      targetId: args.targetId,
      urlMatch: args.urlMatch,
      port: config?.port ?? 9222,
      adminUrl: config?.preview?.adminUrl,
      previewUrl: config?.preview?.url,
      editorUrl: config?.editor?.url,
    });
    if (res.success && res.status === "ensured" && res.collectionId) {
      return withMigrationStaging(
        workspace,
        res,
        {
          type: "MESSAGE",
          configId: res.collectionId,
          label: res.collectionCode || args.collectionCode,
          sourceTool: "ensure_messages",
        },
        args.stageForMigration
      );
    }
    return res;
  },
};

export const deleteMessagesTool: AgentToolDefinition = {
  name: "delete_messages",
  executionMode: "offline",
  description:
    "删除消息集合中的指定词条或删除整个消息集合（含预览确认门禁）。首次调用不传 confirm（默认 false）仅查询并返回待删除目标清单；必须先向用户展示并获得明确确认后，才允许传 confirm: true 执行真实删除。",
  requiresEditor: false,
  parameters: z.object({
    collectionCode: z.string().min(1).describe("目标消息集合编码（CollectionCode）"),
    codes: z
      .array(z.string().min(1))
      .optional()
      .describe("要删除的 MessageCode 列表（省略且 deleteCollection: true 时删除整个集合）"),
    languages: z
      .array(z.string().min(1))
      .optional()
      .describe("可选：限定只删除指定语言（如 ['en']）；省略时删除该 MessageCode 下所有语言记录"),
    deleteCollection: z
      .boolean()
      .optional()
      .describe("是否删除整个消息集合（默认 false；为 true 时将清空集合下所有词条并删除集合本身）"),
    confirm: z
      .boolean()
      .optional()
      .describe("安全门禁：默认 false 仅预览待删除目标，只有取得用户明确确认后才传 true 执行真实删除"),
    targetId: z.string().optional().describe("可选：指定管理端或业务应用标签页 targetId"),
    urlMatch: z.string().optional().describe("可选：按 URL 或标题匹配标签页"),
  }),
  execute: async (_editor, args, context) => {
    const config = context?.workspace?.config;
    return await deleteMessages({
      collectionCode: args.collectionCode,
      codes: args.codes,
      languages: args.languages,
      deleteCollection: args.deleteCollection,
      confirm: args.confirm,
      targetId: args.targetId,
      urlMatch: args.urlMatch,
      port: config?.port ?? 9222,
      adminUrl: config?.preview?.adminUrl,
      previewUrl: config?.preview?.url,
      editorUrl: config?.editor?.url,
    });
  },
};

export const ensureTransformsTool: AgentToolDefinition = {
  name: "ensure_transforms",
  executionMode: "offline",
  description:
    "搜索、查看或一站式创建/补齐转换值集合（Transform / 码表，直接走当前 IDE 会话无需管理端）。1) 不传 collectionCode 时按中英文 keyword 搜索全量转换值集合（/transform/summary）；2) 单传 collectionCode 查看该集合的枚举项、排序、级联父值与英文多语言；3) 传 collectionCode + items 幂等创建集合并批量写入 TZTransformInfo（及可选英文 TZTransformLng）。",
  requiresEditor: false,
  parameters: z.object({
    keyword: z.string().optional().describe("可选：按中英文关键字搜索全量转换值集合（不传 collectionCode 时生效）"),
    limit: z.number().int().min(1).max(200).optional().describe("可选：搜索返回条数上限（默认 30，最大 200）"),
    offset: z.number().int().min(0).optional().describe("可选：搜索分页偏移量（默认 0）"),
    collectionCode: z
      .string()
      .optional()
      .describe("转换值集合编码（即组件 transformCode，如 'ORDER_STATUS'）；单传查详情，配合 items 批量创建/补齐"),
    collectionDesc: z.string().optional().describe("可选：新建转换值集合时的中文描述"),
    parCollectCode: z.string().optional().describe("可选：父转换值集合编码（ParCollectCode，用于省/市等父子级联转换）"),
    items: z
      .array(
        z.object({
          value: z.string().min(1).describe("枚举存储值（TransformValue，如 'ACTIVE'、'1'）"),
          label: z.string().min(1).describe("中文显示标签（TransformLabel，如 '启用'）"),
          longLabel: z.string().optional().describe("可选：中文长标签/说明（默认同 label）"),
          enLabel: z.string().optional().describe("可选：英文显示标签（提供时同步写入 TZTransformLng 的 en 记录）"),
          enLongLabel: z.string().optional().describe("可选：英文长标签（默认同 enLabel）"),
          sort: z.number().int().optional().describe("可选：排序号（默认按顺序从 1 递增）"),
          parTransValue: z.string().optional().describe("可选：级联父转换值（ParTransValue）"),
          active: z.boolean().optional().describe("是否有效，默认 true"),
        })
      )
      .optional()
      .describe("可选：要批量创建或补齐的枚举项列表；省略时为只读查询模式"),
    targetId: z.string().optional().describe("可选：指定标签页 targetId"),
    urlMatch: z.string().optional().describe("可选：按 URL 或标题匹配标签页"),
    stageForMigration: z
      .boolean()
      .optional()
      .default(true)
      .describe("可选：写入枚举后是否将该转换值集合（TRANSFORM）记录到本地待迁移暂存清单（.oasis-pending-migration.json），默认 true；临时测试项可传 false 跳过暂存（不发远程迁移请求，任务收尾统一确认后同步）"),
  }),
  execute: async (_editor, args, context) => {
    const workspace = context?.workspace ?? WorkspaceContext.findAndLoad();
    const config = workspace.config;
    const res = await ensureTransforms({
      keyword: args.keyword,
      limit: args.limit,
      offset: args.offset,
      collectionCode: args.collectionCode,
      collectionDesc: args.collectionDesc,
      parCollectCode: args.parCollectCode,
      items: args.items,
      targetId: args.targetId,
      urlMatch: args.urlMatch,
      port: config?.port ?? 9222,
      adminUrl: config?.preview?.adminUrl,
      previewUrl: config?.preview?.url,
      editorUrl: config?.editor?.url,
    });
    if (res.success && res.status === "ensured" && res.collectionId) {
      return withMigrationStaging(
        workspace,
        res,
        {
          type: "TRANSFORM",
          configId: res.collectionId,
          label: res.collectionCode || args.collectionCode,
          sourceTool: "ensure_transforms",
        },
        args.stageForMigration
      );
    }
    return res;
  },
};

export const deleteTransformsTool: AgentToolDefinition = {
  name: "delete_transforms",
  executionMode: "offline",
  description:
    "删除转换值集合中的指定枚举项或删除整个转换值集合（含预览确认门禁）。首次调用不传 confirm（默认 false）仅预览待删目标清单；必须向用户展示并取得明确确认后，才允许传 confirm: true 执行真实删除。",
  requiresEditor: false,
  parameters: z.object({
    collectionCode: z.string().min(1).describe("目标转换值集合编码（CollectionCode）"),
    values: z
      .array(z.string().min(1))
      .optional()
      .describe("要删除的 TransformValue 列表（省略且 deleteCollection: true 时删除整个集合）"),
    deleteCollection: z
      .boolean()
      .optional()
      .describe("是否删除整个转换值集合（默认 false；为 true 时先清空所有枚举项再删除集合本身）"),
    confirm: z
      .boolean()
      .optional()
      .describe("安全门禁：默认 false 仅预览待删除目标，只有取得用户明确确认后才传 true 执行真实删除"),
    targetId: z.string().optional().describe("可选：指定标签页 targetId"),
    urlMatch: z.string().optional().describe("可选：按 URL 或标题匹配标签页"),
  }),
  execute: async (_editor, args, context) => {
    const config = context?.workspace?.config;
    return await deleteTransforms({
      collectionCode: args.collectionCode,
      values: args.values,
      deleteCollection: args.deleteCollection,
      confirm: args.confirm,
      targetId: args.targetId,
      urlMatch: args.urlMatch,
      port: config?.port ?? 9222,
      adminUrl: config?.preview?.adminUrl,
      previewUrl: config?.preview?.url,
      editorUrl: config?.editor?.url,
    });
  },
};

export const ensureDatasetsTool: AgentToolDefinition = {
  name: "ensure_datasets",
  executionMode: "offline",
  description:
    "查看或幂等创建/补齐业务实体（BE）下的数据集定义（TZMetaDataSet / TZ_DATASET，不触碰角色授权 TZ_ROLE_DATASET_REL）。1) 仅传 beName（不传 datasets 或空数组）返回该 BE 下全部数据集及反查的 ownerFieldName；2) 传 beName + datasets 幂等创建缺失数据集（按 Name 精确查重，不重复建、不静默覆盖；V1 支持 Admin、拥有人字段类 Personal/Creater/My/MyTeam/BU/SubBU/PubGroup 及 CustomizeSQL，自动反查 TZ_FIELD.ID 并在新建后自动尝试双刷 Dataset 与关联 BM 缓存）。创建后需到角色管理勾选授权，页面绑定 GridPlus.datasets 或 tzParams.dataset 时使用返回的 id。",
  requiresEditor: false,
  parameters: z.object({
    beName: z.string().min(1).describe("目标业务实体名称（BE Name，如 'TZTestPersonDataset'）"),
    datasets: z
      .array(
        z.object({
          name: z.string().min(1).describe("数据集名称（TZMetaDataSet.Name，同一 BE 下按 Name 精确查重）"),
          displayName: z.string().optional().describe("可选：显示名称（DisplayName，默认回退为 name）"),
          type: z
            .string()
            .min(1)
            .describe(
              "数据集类型（不区分大小写归一化）：Admin / Personal / Creater / My / MyTeam / BU / SubBU / PubGroup / CustomizeSQL（V1 不支持 Customize / AuthGroup / Territory / Membership）"
            ),
          ownerFieldName: z
            .string()
            .optional()
            .describe("拥有人字段类可选：BE 字段名（如 'CreatedBy'），自动反查 TZ_FIELD.ID"),
          ownerFieldId: z
            .string()
            .optional()
            .describe("拥有人字段类可选：直接传入 TZ_FIELD.ID"),
          customizeSql: z
            .string()
            .optional()
            .describe("CustomizeSQL 类型必填：自定义 SQL 片段（写入 CustomizeSQL 字段）"),
          sequence: z.number().int().min(1).optional().describe("可选：排序号（默认在现有最大 Sequence 基础上递增）"),
          activeFlg: z.enum(["Y", "N"]).optional().describe("可选：是否有效（默认 'Y'）"),
          comments: z.string().optional().describe("可选：备注"),
        })
      )
      .optional()
      .describe("可选：要幂等创建/补齐的数据集列表；省略或空数组时为只读查看模式"),
    targetId: z.string().optional().describe("可选：指定标签页 targetId"),
    urlMatch: z.string().optional().describe("可选：按 URL 或标题匹配标签页"),
  }),
  execute: async (_editor, args, context) => {
    const config = context?.workspace?.config;
    return await ensureDatasets({
      beName: args.beName,
      datasets: args.datasets,
      targetId: args.targetId,
      urlMatch: args.urlMatch,
      port: config?.port ?? 9222,
      adminUrl: config?.preview?.adminUrl,
      previewUrl: config?.preview?.url,
      editorUrl: config?.editor?.url,
    });
  },
};

export const deleteDatasetsTool: AgentToolDefinition = {
  name: "delete_datasets",
  executionMode: "offline",
  description:
    "删除业务实体（BE）下指定的数据集定义（TZMetaDataSet / TZ_DATASET，含二次确认门禁）。首次调用不传 confirm（默认 false）仅预览待删目标清单（含 id/name/displayName/type）；必须向用户展示并取得明确确认后，才允许传 confirm: true 执行真实删除，并在删除后自动尝试双刷 Dataset 与关联 BM 缓存。",
  requiresEditor: false,
  parameters: z.object({
    beName: z.string().min(1).describe("目标业务实体名称（BE Name）"),
    names: z
      .array(z.string().min(1))
      .optional()
      .describe("可选：按数据集名称（Name）精确匹配待删记录"),
    ids: z
      .array(z.string().min(1))
      .optional()
      .describe("可选：按数据集主键（Id）精确匹配待删记录"),
    confirm: z
      .boolean()
      .optional()
      .describe("安全门禁：默认 false 仅预览待删除目标，只有取得用户明确确认后才传 true 执行真实删除"),
    targetId: z.string().optional().describe("可选：指定标签页 targetId"),
    urlMatch: z.string().optional().describe("可选：按 URL 或标题匹配标签页"),
  }),
  execute: async (_editor, args, context) => {
    const config = context?.workspace?.config;
    return await deleteDatasets({
      beName: args.beName,
      names: args.names,
      ids: args.ids,
      confirm: args.confirm,
      targetId: args.targetId,
      urlMatch: args.urlMatch,
      port: config?.port ?? 9222,
      adminUrl: config?.preview?.adminUrl,
      previewUrl: config?.preview?.url,
      editorUrl: config?.editor?.url,
    });
  },
};

export const manageMigrationProjectTool: AgentToolDefinition = {
  name: "manage_migration_project",
  executionMode: "offline",
  description:
    "迁移项目管理与本地待迁移清单工具（推荐“本地暂存 + 收尾批量确认”工作流）：save_page / mount_menu / create_prompt / ensure_messages / ensure_transforms 成功后仅本地暂存到 .oasis-pending-migration.json，不再静默发远程迁移请求。整块配置任务收尾时，请先调用 action='list_pending' 展示待迁移清单并请用户确认（可按需用 action='remove_pending' 或 'clear_pending' 剔除测试项），经用户确认后再调 action='sync_pending'（或 usePending=true）批量幂等同步到目标迁移项目（未传 projectId/projectName 时自动使用 oasis.config.json 的默认 migration 配置；仅移除成功/已存在项，失败项保留以便重试）。同时完整保留原有远端能力：不传 action 与 projectId/projectName 时搜索/列出迁移项目；传 projectId/projectName 查看已有配置清单；传 projectId/projectName + items 直接批量添加。",
  requiresEditor: false,
  parameters: z.object({
    action: z
      .enum(["list_pending", "remove_pending", "clear_pending", "sync_pending"])
      .optional()
      .describe(
        "可选：本地待迁移清单动作：list_pending（查看本地暂存清单，零网络）、remove_pending（按 configIds 或 items 剔除指定测试项，零网络）、clear_pending（清空暂存清单，可配合 filterType 按类型清空，零网络）、sync_pending（将本地暂存清单批量确认同步到目标迁移项目，支持 excludeConfigIds 排除）"
      ),
    usePending: z
      .boolean()
      .optional()
      .describe("可选：设为 true 时等同于 action='sync_pending'，批量同步本地待迁移暂存清单"),
    configIds: z
      .array(z.string().min(1))
      .optional()
      .describe("可选：action='remove_pending' 时要从本地待迁移清单剔除的 configId 列表"),
    excludeConfigIds: z
      .array(z.string().min(1))
      .optional()
      .describe("可选：action='sync_pending' 时跳过本次同步的 configId 列表（跳过项保留在清单中）"),
    keyword: z.string().optional().describe("可选：按名称或描述关键字搜索远端迁移项目（不传 action 与 projectId/projectName 时生效）"),
    limit: z.number().int().min(1).max(200).optional().describe("可选：返回条数上限（默认 30/50，最大 200）"),
    offset: z.number().int().min(0).optional().describe("可选：分页偏移量（默认 0）"),
    projectId: z.string().optional().describe("可选：目标迁移项目 Id（sync_pending 未传时回退到 oasis.config.json 的 migration.projectId）"),
    projectName: z.string().optional().describe("可选：目标迁移项目名称（精确匹配优先，唯一包含匹配兜底；sync_pending 未传时回退到 oasis.config.json 的 migration.projectName）"),
    filterType: z
      .string()
      .optional()
      .describe("可选：查看/清空/同步清单时按配置类型过滤（如 'MESSAGE'、'PROMPT'、'TRANSFORM'、'REACT_PAGE'、'MENU'）"),
    items: z
      .array(
        z.object({
          type: z
            .string()
            .min(1)
            .describe("配置子类型（如 MESSAGE / PROMPT / TRANSFORM / REACT_PAGE / MENU / BM / BE / LINK 等）"),
          configId: z
            .string()
            .min(1)
            .describe("对象主键 Id（消息集合 Id / Prompt Id / 转换值集合 Id / 2.0 页面 Id / 菜单节点 Id）"),
          label: z.string().optional().describe("可选：便于汇报的可读名称或编码"),
        })
      )
      .optional()
      .describe("可选：直接批量添加到远端迁移项目的配置项列表（或在 action='remove_pending' 时精确指定要剔除的 type+configId）"),
    targetId: z.string().optional().describe("可选：指定标签页 targetId"),
    urlMatch: z.string().optional().describe("可选：按 URL 或标题匹配标签页"),
  }),
  execute: async (_editor, args, context) => {
    const workspace = context?.workspace ?? WorkspaceContext.findAndLoad();
    const config = workspace.config;
    return await manageMigrationProject({
      action: args.action,
      usePending: args.usePending,
      configIds: args.configIds,
      excludeConfigIds: args.excludeConfigIds,
      workspaceRoot: workspace.rootDir,
      defaultProjectId: config?.migration?.projectId,
      defaultProjectName: config?.migration?.projectName,
      keyword: args.keyword,
      limit: args.limit,
      offset: args.offset,
      projectId: args.projectId,
      projectName: args.projectName,
      filterType: args.filterType,
      items: args.items,
      targetId: args.targetId,
      urlMatch: args.urlMatch,
      port: config?.port ?? 9222,
      adminUrl: config?.preview?.adminUrl,
      previewUrl: config?.preview?.url,
      editorUrl: config?.editor?.url,
    });
  },
};

export const inspectActionTool: AgentToolDefinition = {
  name: "inspect_action",
  executionMode: "offline",
  description:
    "统一只读查询 Oasis Groovy 动作（BusAction）、参数（BusActionParam）与动态脚本源码（DynamicCodeArtifact），通过 scope 区分业务服务（bs）与业务实体（be）：1) scope=\"bs\"：传 bsName 查指定 BusService 及其动作，或传 keyword 分页检索现网 BS 动作范例；2) scope=\"be\"：传 beName（自动经 TZMetaBE 反查 beId）与可选 beActionType（\"Hook\" | \"Other\"）查该 BE 的生命周期钩子与自定义动作，或传 keyword 跨 BE 检索现网范例。传 actionCode 或 includeCode: true 时一并拉取参数定义与完整 Groovy 源码及版本号。",
  requiresEditor: false,
  parameters: z.object({
    scope: z.enum(["bs", "be"]).describe("目标作用域：'bs' 表示业务服务（BusService），'be' 表示业务实体（BE Hook / Other）"),
    bsName: z
      .string()
      .optional()
      .describe("scope='bs' 可选：精确查询指定业务服务名称（BusService.Name，如 'EventEngineService'）"),
    beName: z
      .string()
      .optional()
      .describe("scope='be' 可选：精确查询指定业务实体名称（TZMetaBE.Name，如 'DemoOrder'）"),
    beActionType: z
      .enum(["Hook", "Other"])
      .optional()
      .describe("scope='be' 可选：按 BE 动作类型筛选（'Hook' 生命周期钩子 / 'Other' 自定义动作）"),
    actionCode: z
      .string()
      .optional()
      .describe("可选：与 bsName / beName 配合，精确聚焦单个动作并自动加载其参数与 Groovy 源码"),
    includeCode: z
      .boolean()
      .optional()
      .describe("可选：传 bsName / beName 且未指定 actionCode 时，设为 true 可一并拉取全部动作的参数与 Groovy 源码"),
    keyword: z
      .string()
      .optional()
      .describe("可选：未传 bsName / beName 时按关键字分页模糊检索现网动作列表与对应服务/实体"),
    page: z.number().int().min(1).optional().describe("可选：分页页码（默认 1）"),
    limit: z.number().int().min(1).max(100).optional().describe("可选：每页条数（默认 20，最大 100）"),
    targetId: z.string().optional().describe("可选：指定标签页 targetId"),
    urlMatch: z.string().optional().describe("可选：按 URL 或标题匹配标签页"),
  }),
  execute: async (_editor, args, context) => {
    const config = context?.workspace?.config;
    return await inspectAction({
      scope: args.scope,
      bsName: args.bsName,
      beName: args.beName,
      beActionType: args.beActionType,
      actionCode: args.actionCode,
      includeCode: args.includeCode,
      keyword: args.keyword,
      page: args.page,
      limit: args.limit,
      targetId: args.targetId,
      urlMatch: args.urlMatch,
      port: config?.port ?? 9222,
      adminUrl: config?.preview?.adminUrl,
      previewUrl: config?.preview?.url,
      editorUrl: config?.editor?.url,
    });
  },
};

const actionParamItemSchema = z.object({
  paramName: z.string().min(1).describe("参数名称（同一动作内唯一）"),
  dataType: z
    .string()
    .min(1)
    .optional()
    .describe(
      "参数类型（ACTION_PARAM_TYPE 码表，合法枚举值：'String' | 'Number' | 'Json' | 'Map' | 'Object' | 'boolean' | 'Datetime'，注意大小写，默认 'String'）"
    ),
  isRequire: z.enum(["Y", "N"]).optional().describe("是否必填（'Y' / 'N'，默认 'N'）"),
  sequence: z.number().int().min(1).max(20).optional().describe("排序号（1–20，默认按数组顺序从 1 递增）"),
  paramDesc: z.string().optional().describe("可选：参数说明"),
});

export const saveActionTool: AgentToolDefinition = {
  name: "save_action",
  executionMode: "offline",
  description:
    "统一幂等创建或更新 Oasis BS 或 BE（Hook / Other）Groovy 动作（BusAction + DynamicCodeArtifact + BusActionParam）。1) scope=\"bs\"：自动查/建 BusService，拒绝覆盖 source 动作；2) scope=\"be\"：需传 beName 与 beActionType（\"Hook\" | \"Other\"）；Hook 强校验 25 个合法 BE_HOOK_FUNCTION 白名单（beforeInsertEntity/afterInsertEntity/beforeUpdateEntity/afterUpdateEntity/beforeDeleteEntity/afterDeleteEntity/...）、强制 IsOpen='N'、拒绝 params、新建时先建 BusAction 再更新后端自动生成的 ArtifactId（避开 afterInsertEntity 覆盖坑）；Other 支持 allowOverrideSource 覆盖 Java 源码、固定 SupportStream='N' 与 StreamTypeKey='type'。所有更新均不传 ActionCode-value / ActionLevel-value / Code-value，参数变更后自动补刀刷新缓存，并返回非阻断静态软警告 warnings[]。",
  requiresEditor: false,
  parameters: z.object({
    scope: z.enum(["bs", "be"]).describe("目标作用域：'bs' 表示业务服务，'be' 表示业务实体"),
    bsName: z.string().min(1).optional().describe("scope='bs' 必填：目标业务服务名称（BusService.Name）"),
    beName: z.string().min(1).optional().describe("scope='be' 必填：目标业务实体名称（TZMetaBE.Name）"),
    beActionType: z
      .enum(["Hook", "Other"])
      .optional()
      .describe("scope='be' 必填：BE 动作类型（'Hook' 生命周期钩子 / 'Other' 自定义动作）"),
    actionCode: z
      .string()
      .min(1)
      .describe(
        "动作编码（BusAction.ActionCode）：BS/BE Other 新建仅允许 ^[A-Za-z0-9]+$（更新存量可保留既有编码）；BE Hook 必须命中 25 个合法 BE_HOOK_FUNCTION 白名单"
      ),
    codeContent: z
      .string()
      .min(1)
      .describe(
        "完整 Groovy 裸脚本源码（BS 同步与 BE Other 须返回 Map；BE after* Hook 须显式调用 intFunParmBean.setAfterRsMap(...)）"
      ),
    bsClass: z.string().optional().describe("scope='bs' 可选：Spring Bean 名称（新建默认 'TzBsActionBase'）"),
    bsDescription: z.string().optional().describe("scope='bs' 可选：业务服务描述（传入且变更时同步更新）"),
    actionDesc: z.string().optional().describe("可选：动作描述"),
    artifactDisplayName: z.string().optional().describe("可选：DynamicCodeArtifact 显示名"),
    isOpen: z
      .enum(["Y", "N"])
      .optional()
      .describe("可选：是否开放（BS 新建默认 'N'；BE Other 新建默认 'Y'；BE Hook 强制 'N'）"),
    supportStream: z
      .enum(["Y", "N"])
      .optional()
      .describe("scope='bs' 可选：是否支持 SSE 流式输出（新建默认 'N'；BE 固定 'N'）"),
    streamTypeKey: z
      .string()
      .max(18)
      .optional()
      .describe("scope='bs' 可选：流式帧类型键名（新建默认 'type'，最长 18 字符；BE 固定 'type'）"),
    allowOverrideSource: z
      .boolean()
      .optional()
      .describe("scope='be' 且 beActionType='Other' 可选：默认 false，仅当显式传 true 时允许给 source 级动作挂接覆盖 Groovy 脚本"),
    params: z
      .object({
        input: z.array(actionParamItemSchema).optional().describe("可选：入参列表（传入时幂等增/改/删 input 参数）"),
        output: z.array(actionParamItemSchema).optional().describe("可选：出参列表（传入时幂等增/改/删 output 参数）"),
      })
      .optional()
      .describe("可选：BS 与 BE Other 的入参/出参定义（BE Hook 不支持，传入会报错）"),
    targetId: z.string().optional().describe("可选：指定标签页 targetId"),
    urlMatch: z.string().optional().describe("可选：按 URL 或标题匹配标签页"),
  }),
  execute: async (_editor, args, context) => {
    const config = context?.workspace?.config;
    return await saveAction({
      scope: args.scope,
      bsName: args.bsName,
      beName: args.beName,
      beActionType: args.beActionType,
      actionCode: args.actionCode,
      codeContent: args.codeContent,
      bsClass: args.bsClass,
      bsDescription: args.bsDescription,
      actionDesc: args.actionDesc,
      artifactDisplayName: args.artifactDisplayName,
      isOpen: args.isOpen,
      supportStream: args.supportStream,
      streamTypeKey: args.streamTypeKey,
      allowOverrideSource: args.allowOverrideSource,
      params: args.params,
      targetId: args.targetId,
      urlMatch: args.urlMatch,
      port: config?.port ?? 9222,
      adminUrl: config?.preview?.adminUrl,
      previewUrl: config?.preview?.url,
      editorUrl: config?.editor?.url,
    });
  },
};

export const testActionTool: AgentToolDefinition = {
  name: "test_action",
  executionMode: "offline",
  description:
    "在线试跑指定 BS 动作（POST /api/com/bus/{bsName}/action-execute/{actionCode}）或 BE Other 动作（POST /api/com/be/{beName}/action-execute/{actionCode}），即时验证 ActionImportCheck 白名单、Groovy 编译与返回值。若目标为 BE Hook，会直接拒绝并返回对应标准 CRUD 触发验证指引。⚠️ 注意：服务端会真实执行该脚本（非干跑/dry-run），且 BE Other 与 BS 均无默认事务回滚保护，对有写库、发消息或外部接口副作用的脚本，务必使用隔离测试入参或先征求用户确认。",
  requiresEditor: false,
  parameters: z.object({
    scope: z.enum(["bs", "be"]).describe("目标作用域：'bs' 表示业务服务，'be' 表示业务实体（仅支持 Other）"),
    bsName: z.string().min(1).optional().describe("scope='bs' 必填：目标业务服务名称（BusService.Name）"),
    beName: z.string().min(1).optional().describe("scope='be' 必填：目标业务实体名称（TZMetaBE.Name）"),
    beActionType: z
      .enum(["Hook", "Other"])
      .optional()
      .describe("scope='be' 可选：若明确为 'Hook' 将直接拒绝并返回 CRUD 验证指引"),
    actionCode: z.string().min(1).describe("目标动作编码（BusAction.ActionCode）"),
    params: z
      .record(z.string(), z.any())
      .optional()
      .describe("可选：传给脚本 paramMap（BS）或 outFunParmBean.strParams（BE Other）的 JSON 入参对象（默认 {}）"),
    targetId: z.string().optional().describe("可选：指定标签页 targetId"),
    urlMatch: z.string().optional().describe("可选：按 URL 或标题匹配标签页"),
  }),
  execute: async (_editor, args, context) => {
    const config = context?.workspace?.config;
    return await testAction({
      scope: args.scope,
      bsName: args.bsName,
      beName: args.beName,
      beActionType: args.beActionType,
      actionCode: args.actionCode,
      params: args.params,
      targetId: args.targetId,
      urlMatch: args.urlMatch,
      port: config?.port ?? 9222,
      adminUrl: config?.preview?.adminUrl,
      previewUrl: config?.preview?.url,
      editorUrl: config?.editor?.url,
    });
  },
};

export const syncTableMetadataTool: AgentToolDefinition = {
  name: "sync_table_metadata",
  executionMode: "offline",
  description:
    "将真实数据库物理表结构反向同步到 Oasis 元数据表（TZ_TABLE / TZ_COLUMN / TZ_INDEX / 约束 / 外键）。封装 POST /api/table/sync/create 与轮询 GET /api/table/sync/progress/{taskId}（超时自动尝试取消）。安全护栏：1) 必填非空 tableNames（禁止空列表触发全库同步）；2) 固定 fullRebuild=true 全量重建（对齐管理端 SyncDatabase.vue 默认值并规避后端增量模式 TZ_INDEX_COLUMN 冲突）；3) 严禁隐式开启 TZ_COLUMN.SUPPORT_I18N='Y'，如需开启附表多语言 DDL 必须同时传 enableI18nColumns 与 confirmI18nDdl: true。",
  requiresEditor: false,
  parameters: z.object({
    tableNames: z
      .array(z.string().min(1))
      .min(1)
      .describe("待反向同步的物理表名列表（必填且至少 1 张，防止误触发全库同步）"),
    dataSource: z.string().min(1).optional().describe("可选：数据源名称（默认 'main'）"),
    pollIntervalMs: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("可选：轮询任务进度间隔毫秒数（默认 500）"),
    timeoutMs: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe("可选：轮询超时毫秒数（默认 60000）"),
    cancelOnTimeout: z
      .boolean()
      .optional()
      .describe("可选：超时时是否尝试调用 /api/table/sync/cancel/{taskId}（默认 true）"),
    enableI18nColumns: z
      .array(
        z.object({
          tableName: z.string().min(1).describe("目标物理表名"),
          columnName: z.string().min(1).describe("目标物理列名"),
        })
      )
      .optional()
      .describe("可选：显式开启多语言附表 DDL 的列清单（传非空数组时必须同时传 confirmI18nDdl: true）"),
    confirmI18nDdl: z
      .boolean()
      .optional()
      .describe("安全门禁：默认 false；显式确认允许对 enableI18nColumns 执行不可回滚的 *_I18N DDL 时才传 true"),
    targetId: z.string().optional().describe("可选：指定标签页 targetId"),
    urlMatch: z.string().optional().describe("可选：按 URL 或标题匹配标签页"),
  }),
  execute: async (_editor, args, context) => {
    const config = context?.workspace?.config;
    return await syncTableMetadata({
      tableNames: args.tableNames,
      dataSource: args.dataSource,
      pollIntervalMs: args.pollIntervalMs,
      timeoutMs: args.timeoutMs,
      cancelOnTimeout: args.cancelOnTimeout,
      enableI18nColumns: args.enableI18nColumns,
      confirmI18nDdl: args.confirmI18nDdl,
      targetId: args.targetId,
      urlMatch: args.urlMatch,
      port: config?.port ?? 9222,
      adminUrl: config?.preview?.adminUrl,
      previewUrl: config?.preview?.url,
      editorUrl: config?.editor?.url,
    });
  },
};

export const ensureBeTool: AgentToolDefinition = {
  name: "ensure_be",
  executionMode: "offline",
  description:
    "声明式幂等管理 Oasis 业务实体（TZMetaBE）、Join（含 TZMetaJoinSpec / TZMetaJoinCnstr）与字段（TZMetaField）。按 beName 精确查重，不存在则 addObj（新建必填 tableName），存在则按字段 diff 调 updateObj（附带 ModificationNumber-value）；支持可选 syncColumnsFromTable（getTableColumns + generatorFields 反拉物理表列）与 generateSysFields（generatedSysFields 补齐系统字段）。严格先确保 Join 再处理 Field（避免 SReference/MREFERENCE 报 JOIN_NOT_EXISTENT），完成后强制先刷 TZMetaField/refreshCache（针对变更字段）再刷 TZMetaBE/refreshCache（后端级联刷新 UserProperty/Field/Action/关联 BM）。",
  requiresEditor: false,
  parameters: z.object({
    beName: z.string().min(1).describe("目标业务实体名称（TZMetaBE.Name）"),
    tableName: z.string().min(1).optional().describe("主物理表名（新建 BE 时必填；更新或只改子项时可选）"),
    className: z.string().min(1).optional().describe("可选：实体实现类（新建默认 'TZBEEntityBase'）"),
    dataSource: z.string().min(1).optional().describe("可选：数据源名（如 'main'）"),
    searchSpecification: z.string().optional().describe("可选：默认搜索条件"),
    externalDataSourceFlg: z
      .enum(["Y", "N"])
      .optional()
      .describe("可选：是否外部实体（新建默认 'N'，设为 'Y' 会关闭默认租户/系统审计列）"),
    activeFlg: z.enum(["Y", "N"]).optional().describe("可选：是否启用（新建默认 'Y'）"),
    comments: z.string().optional().describe("可选：备注"),
    generateSysFields: z
      .boolean()
      .optional()
      .describe("可选：是否调用 generatedSysFields 幂等补齐系统字段及 ByName/ByLastUpdName Join（默认 false）"),
    syncColumnsFromTable: z
      .boolean()
      .optional()
      .describe("可选：是否调用 getTableColumns + generatorFields 从物理表反向拉取缺失字段（默认 false）"),
    includeColumns: z
      .array(z.string().min(1))
      .optional()
      .describe("syncColumnsFromTable=true 时可选：仅同步指定物理列名（大小写不敏感）"),
    excludeColumns: z
      .array(z.string().min(1))
      .optional()
      .describe("syncColumnsFromTable=true 时可选：排除指定物理列名（大小写不敏感）"),
    joins: z
      .array(
        z.object({
          name: z.string().min(1).describe("Join 名称（同一 BE 下按 Name 唯一）"),
          table: z.string().min(1).optional().describe("目标关联物理表名（新建时必填）"),
          outerJoinFlag: z.enum(["Y", "N"]).optional().describe("可选：是否外连接（新建默认 'Y'）"),
          joinType: z.string().optional().describe("可选：Join 类型"),
          verticalColName: z.string().optional().describe("可选：纵向列名"),
          intermediateTable: z.string().optional().describe("可选：中间表名"),
          countPrunableFlg: z.enum(["Y", "N"]).optional().describe("可选：CountPrunableFlg"),
          joinSequence: z.number().int().optional().describe("可选：Join 顺序"),
          activeFlg: z.enum(["Y", "N"]).optional().describe("可选：是否启用（新建默认 'Y'）"),
          comments: z.string().optional().describe("可选：备注"),
          specs: z
            .array(
              z.object({
                name: z.string().min(1).describe("JoinSpec 名称"),
                sourceField: z.string().min(1).describe("本 BE 源字段名"),
                destinationColumn: z.string().min(1).describe("目标表列名"),
                specType: z.string().optional().describe("可选：SpecType"),
                activeFlg: z.enum(["Y", "N"]).optional().describe("可选：是否启用"),
                comments: z.string().optional().describe("可选：备注"),
              })
            )
            .optional()
            .describe("可选：JoinSpec 列表"),
          constraints: z
            .array(
              z.object({
                name: z.string().min(1).describe("JoinConstraint 名称"),
                destinationColumn: z.string().min(1).describe("目标表列名"),
                value: z.string().describe("固定约束值"),
                activeFlg: z.enum(["Y", "N"]).optional().describe("可选：是否启用"),
                comments: z.string().optional().describe("可选：备注"),
              })
            )
            .optional()
            .describe("可选：JoinConstraint 列表"),
        })
      )
      .optional()
      .describe("可选：声明式幂等管理 Join（先于 fields 执行）"),
    fields: z
      .array(
        z.object({
          name: z.string().min(1).describe("字段名（同一 BE 下按 Name 唯一）"),
          fieldType: z
            .string()
            .optional()
            .describe("可选：字段类型（新建默认：有 join 时 'SReference'，否则 'Standard'）"),
          column: z.string().optional().describe("可选：物理列名"),
          join: z.string().optional().describe("可选：关联 Join 名称"),
          type: z.string().optional().describe("可选：数据类型（如 Varchar / Number / DateTime / Date）"),
          textLength: z.number().int().optional().describe("可选：文本长度"),
          precision: z.number().int().optional().describe("可选：数值精度"),
          scale: z.number().int().optional().describe("可选：小数位数"),
          required: z.enum(["Y", "N"]).optional().describe("可选：是否必填"),
          activeFlg: z.enum(["Y", "N"]).optional().describe("可选：是否启用（新建默认 'Y'）"),
          forceActive: z.enum(["Y", "N"]).optional().describe("可选：ForceActive"),
          calculatedValue: z.string().optional().describe("可选：计算字段表达式"),
          controlType: z.string().optional().describe("可选：控件类型"),
          transformCode: z.string().optional().describe("可选：转换值集合编码"),
          ptBeName: z.string().optional().describe("可选：PTBEName"),
          comments: z.string().optional().describe("可选：备注"),
          postdefault: z.string().optional().describe("可选：Postdefault"),
          dateFormat: z.string().optional().describe("可选：DateFormat"),
          auditable: z.enum(["Y", "N"]).optional().describe("可选：Auditable"),
        })
      )
      .optional()
      .describe("可选：声明式幂等管理 Field"),
    targetId: z.string().optional().describe("可选：指定标签页 targetId"),
    urlMatch: z.string().optional().describe("可选：按 URL 或标题匹配标签页"),
  }),
  execute: async (_editor, args, context) => {
    const config = context?.workspace?.config;
    return await ensureBe({
      beName: args.beName,
      tableName: args.tableName,
      className: args.className,
      dataSource: args.dataSource,
      searchSpecification: args.searchSpecification,
      externalDataSourceFlg: args.externalDataSourceFlg,
      activeFlg: args.activeFlg,
      comments: args.comments,
      generateSysFields: args.generateSysFields,
      syncColumnsFromTable: args.syncColumnsFromTable,
      includeColumns: args.includeColumns,
      excludeColumns: args.excludeColumns,
      joins: args.joins,
      fields: args.fields,
      targetId: args.targetId,
      urlMatch: args.urlMatch,
      port: config?.port ?? 9222,
      adminUrl: config?.preview?.adminUrl,
      previewUrl: config?.preview?.url,
      editorUrl: config?.editor?.url,
    });
  },
};

export const ensureBmTool: AgentToolDefinition = {
  name: "ensure_bm",
  executionMode: "offline",
  description:
    "声明式幂等管理 Oasis 业务模块（TZMetaBM）、实体绑定（TZMetaBMEntity）与主子关联（TZMetaLink）。按顺序先幂等创建/更新 Link，再创建/更新 BM（新建必填 primaryBeName），随后绑定主 BE（includePrimaryEntity 默认 true）及 childEntities；完成后强制按 TZMetaLink/refreshCache -> TZMetaBM/refreshCache 顺序刷新缓存，并返回结构化变更摘要。",
  requiresEditor: false,
  parameters: z.object({
    bmName: z.string().min(1).describe("业务模块名称（TZMetaBM.Name）"),
    primaryBeName: z.string().min(1).optional().describe("主 BE 名称（新建 BM 时必填）"),
    module: z.string().optional().describe("可选：所属模块"),
    activeFlg: z.enum(["Y", "N"]).optional().describe("可选：是否启用（新建默认 'Y'）"),
    comments: z.string().optional().describe("可选：备注"),
    includePrimaryEntity: z
      .boolean()
      .optional()
      .describe("可选：是否自动确保主 BE 写入 TZMetaBMEntity（默认 true）"),
    links: z
      .array(
        z.object({
          name: z.string().min(1).describe("Link 名称（全局唯一）"),
          parentBeName: z.string().min(1).optional().describe("父 BE 名称（新建时必填）"),
          childBeName: z.string().min(1).optional().describe("子 BE 名称（新建时必填）"),
          sourceFieldName: z.string().optional().describe("可选：父 BE 源字段名（1:N）"),
          destFieldName: z.string().optional().describe("可选：子 BE 外键字段名（1:N）"),
          interTableName: z.string().optional().describe("可选：多对多中间表名（M:N）"),
          iParentColName: z.string().optional().describe("可选：中间表父列"),
          iChildColName: z.string().optional().describe("可选：中间表子列"),
          searchSpecification: z.string().optional().describe("可选：搜索条件"),
          module: z.string().optional().describe("可选：所属模块（默认继承 BM.module）"),
          activeFlg: z.enum(["Y", "N"]).optional().describe("可选：是否启用（新建默认 'Y'）"),
          comments: z.string().optional().describe("可选：备注"),
        })
      )
      .optional()
      .describe("可选：声明式幂等管理 TZ_LINK（先于 BMEntity 执行）"),
    childEntities: z
      .array(
        z.object({
          beName: z.string().min(1).describe("绑定的子 BE 名称"),
          linkName: z.string().optional().describe("可选：关联父 BE 的 Link 名称"),
          activeFlg: z.enum(["Y", "N"]).optional().describe("可选：是否启用（新建默认 'Y'）"),
          comments: z.string().optional().describe("可选：备注"),
        })
      )
      .optional()
      .describe("可选：声明式幂等管理子 BE 绑定（TZMetaBMEntity）"),
    targetId: z.string().optional().describe("可选：指定标签页 targetId"),
    urlMatch: z.string().optional().describe("可选：按 URL 或标题匹配标签页"),
  }),
  execute: async (_editor, args, context) => {
    const config = context?.workspace?.config;
    return await ensureBm({
      bmName: args.bmName,
      primaryBeName: args.primaryBeName,
      module: args.module,
      activeFlg: args.activeFlg,
      comments: args.comments,
      includePrimaryEntity: args.includePrimaryEntity,
      links: args.links,
      childEntities: args.childEntities,
      targetId: args.targetId,
      urlMatch: args.urlMatch,
      port: config?.port ?? 9222,
      adminUrl: config?.preview?.adminUrl,
      previewUrl: config?.preview?.url,
      editorUrl: config?.editor?.url,
    });
  },
};

export const allOasisTools: AgentToolDefinition[] = [
  launchBrowserTool,
  inspectUiTreeTool,
  applyUiTreeTool,
  editUiTreeTool,
  batchEditUiTreeTool,
  savePageTool,
  mountMenuTool,
  deleteMenuTool,
  deletePageTool,
  openPageTool,
  inspectBeTool,
  createPromptTool,
  ensureMessagesTool,
  deleteMessagesTool,
  ensureTransformsTool,
  deleteTransformsTool,
  ensureDatasetsTool,
  deleteDatasetsTool,
  syncTableMetadataTool,
  ensureBeTool,
  ensureBmTool,
  inspectActionTool,
  saveActionTool,
  testActionTool,
  manageMigrationProjectTool,
  getUiComponentsTool,
  getComponentDefTool,
  clickUiElementTool,
  openBlankCanvasTool,
  inspectNetworkTool,
  pageFetchTool,
  evaluateBrowserTool,
  inspectPageTool,
  interactPageTool,
];
