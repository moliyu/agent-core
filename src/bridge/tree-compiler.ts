import {
  isKnownComponentType,
  listBuiltInComponents,
} from "../knowledge/component-catalog.js";

export interface DeclarativeTreeNode {
  /** 可选临时标识（如 "$dialog"），执行完成后会在 idMap 中映射到真实 nodeId */
  id?: string;
  /** Oasis 组件类型名（如 "Container", "GridPlus", "Form", "Dialog", "Tab"） */
  type: string;
  /** 组件属性字典 */
  props?: Record<string, unknown>;
  /** 默认子节点列表 */
  children?: DeclarativeTreeNode[];
  /** 命名槽位子节点映射（如 Tab 的 { base: [...], log: [...] } 或 Dialog 的 { footerContent: [...] }） */
  slots?: Record<string, DeclarativeTreeNode[]>;
}

export interface NormalizePropsResult {
  props: Record<string, unknown> | undefined;
  appliedFixes: string[];
  warnings: string[];
}

export interface CompileTreeResult {
  ok: boolean;
  compiledNodes: DeclarativeTreeNode[];
  errors: string[];
  warnings: string[];
  appliedFixes: string[];
  totalNodes: number;
}

const NON_NULL_STRING_PROPS = new Set(["defaultValue", "placeholder", "tip"]);

const NON_NULL_SCALAR_PROPS = new Set([
  "labelWidth",
  "min",
  "max",
  "step",
  "precision",
  "maxLength",
]);

const GRID_PLUS_GLOBAL_BUTTON_DEFAULTS: Record<string, unknown> = {
  title: "",
  loadingMode: "none",
  permission: "",
  deleteTip: "",
  iconName: "",
  disabled: false,
  event: {},
  menuId: "",
  parentMenuId: "",
  importTemplateBeName: "",
  importTemplates: [],
  additionalParameters: {},
  danger: false,
  iconPosition: "start",
  personIdField: "",
  emailTemplates: [],
  replyTo: "",
  smsTemplates: [],
};

const GRID_PLUS_ROW_BUTTON_DEFAULTS: Record<string, unknown> = {
  title: "",
  loadingMode: "none",
  permission: "",
  deleteTip: "",
  iconName: "",
  disabled: false,
  event: {},
  menuId: "",
  parentMenuId: "",
  additionalParameters: {},
  danger: false,
  iconPosition: "start",
};

const KNOWN_LEAF_COMPONENTS = new Set([
  "Text",
  "Button",
  "Tag",
  "Input",
  "InputNumber",
  "Select",
  "AutoComplete",
  "TreeSelect",
  "DatetimePicker",
  "CheckBox",
  "Radio",
  "Switch",
  "Prompt",
  "SingleUpload",
  "FileUpload",
  "CodeEditor",
  "ColorPicker",
  "Image",
  "Icon",
  "Table",
  "Transfer",
  "Timeline",
]);

const ENUM_CONSTRAINTS: Record<string, Record<string, string[]>> = {
  Form: {
    layout: ["horizontal", "vertical", "inline"],
    columns: ["1", "2", "3"],
    size: ["small", "middle", "large"],
    labelAlign: ["left", "right"],
  },
  Container: {
    flexDirection: ["row", "column", "row-reverse", "column-reverse"],
    display: ["flex", "block", "grid", "inline-flex", "inline-block"],
  },
  Dialog: {
    size: ["small", "middle", "large"],
  },
  Tab: {
    tabType: ["line", "card"],
    tabPosition: ["top", "right", "bottom", "left"],
    size: ["large", "middle", "small"],
  },
};

function normalizeOperationButtons(
  config: unknown,
  defaults: Record<string, unknown>,
  ensureShow = false
): { value: unknown; fixed: boolean } {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    return { value: config, fixed: false };
  }
  let fixed = false;
  const obj = { ...(config as Record<string, unknown>) };
  if (ensureShow && obj.show === undefined) {
    obj.show = true;
    fixed = true;
  }
  if (Array.isArray(obj.buttons)) {
    obj.buttons = obj.buttons.map((btn) => {
      if (!btn || typeof btn !== "object" || Array.isArray(btn)) return btn;
      const merged: Record<string, unknown> = { ...defaults };
      const rawBtn = btn as Record<string, unknown>;
      for (const defKey of Object.keys(defaults)) {
        if (rawBtn[defKey] === undefined || rawBtn[defKey] === null) {
          fixed = true;
        }
      }
      for (const [k, v] of Object.entries(rawBtn)) {
        if (v !== undefined && v !== null) {
          merged[k] = v;
        }
      }
      if (merged.operationType === "menu") {
        if (typeof merged.menuId !== "string" || !merged.menuId.trim()) {
          merged.menuId = globalThis.crypto.randomUUID();
          fixed = true;
        }
        if (merged.parentMenuId !== "") {
          merged.parentMenuId = "";
          fixed = true;
        }
      }
      return merged;
    });
  }
  return { value: obj, fixed };
}

/**
 * 确定性 Props 规范化器（Props Compiler）：
 * 只做 100% 零歧义的平台硬约束补齐，且每一处自动改写都显式记入 appliedFixes，绝不黑盒静默改写。
 */
export function normalizeComponentProps(
  componentType: string | undefined,
  action: "add" | "update",
  props?: Record<string, unknown>,
  nodePath = componentType || "node"
): NormalizePropsResult {
  if (!props) {
    return { props, appliedFixes: [], warnings: [] };
  }

  const appliedFixes: string[] = [];
  const warnings: string[] = [];
  const cleaned: Record<string, unknown> = {};

  // 1. 通用 null 清洗 & GridPlus 按钮补齐
  for (const [key, value] of Object.entries(props)) {
    if (value === null) {
      if (action === "add") {
        appliedFixes.push(`${nodePath}: 省略 null 属性 "${key}"`);
        continue;
      }
      if (NON_NULL_STRING_PROPS.has(key)) {
        cleaned[key] = "";
        appliedFixes.push(`${nodePath}: 将 null 属性 "${key}" 规范化为 ""`);
        continue;
      }
      if (NON_NULL_SCALAR_PROPS.has(key)) {
        appliedFixes.push(`${nodePath}: 忽略 null 标量属性 "${key}"`);
        continue;
      }
    }

    if (key === "globalOperationConfig") {
      const res = normalizeOperationButtons(value, GRID_PLUS_GLOBAL_BUTTON_DEFAULTS, false);
      cleaned[key] = res.value;
      if (res.fixed) {
        appliedFixes.push(`${nodePath}: 自动补齐 globalOperationConfig 按钮必填默认字段`);
      }
      continue;
    }

    if (key === "rowOperationConfig") {
      const res = normalizeOperationButtons(value, GRID_PLUS_ROW_BUTTON_DEFAULTS, true);
      cleaned[key] = res.value;
      if (res.fixed) {
        appliedFixes.push(`${nodePath}: 自动补齐 rowOperationConfig 按钮必填默认字段`);
      }
      continue;
    }

    cleaned[key] = value;
  }

  // 2. 组件级确定性硬约束
  if (componentType === "Form") {
    if (action === "add") {
      if (cleaned.isFinishGuide === undefined) {
        cleaned.isFinishGuide = true;
        appliedFixes.push(`${nodePath}: 补齐 isFinishGuide=true`);
      }
      if (cleaned.type === undefined) {
        cleaned.type = "be";
        appliedFixes.push(`${nodePath}: 补齐 type="be"`);
      }
    }
    if (
      cleaned.layout === "vertical" &&
      (cleaned.labelWidth === undefined || cleaned.labelWidth === "")
    ) {
      cleaned.labelWidth = "auto";
      appliedFixes.push(`${nodePath}: 垂直布局自动补齐 labelWidth="auto"（避免 75% 宽度截断）`);
    }
    const hasBeName =
      typeof cleaned.beName === "string"
        ? cleaned.beName.trim().length > 0
        : Boolean(cleaned.beName);
    if (action === "add" && !hasBeName) {
      for (const forbidden of ["BEResultFields", "id", "parentId", "dataset"]) {
        if (cleaned[forbidden] !== undefined) {
          delete cleaned[forbidden];
          appliedFixes.push(`${nodePath}: 未绑定 beName，自动剔除非法字段 "${forbidden}"`);
        }
      }
    }
  }

  if (componentType === "Container") {
    if (
      cleaned.width !== undefined &&
      cleaned.width !== "" &&
      cleaned.widthType === undefined
    ) {
      cleaned.widthType = "fixed";
      appliedFixes.push(`${nodePath}: 检测到显式 width，自动补齐 widthType="fixed"`);
    }
    if (
      cleaned.height !== undefined &&
      cleaned.height !== "" &&
      cleaned.heightType === undefined
    ) {
      cleaned.heightType = "fixed";
      appliedFixes.push(`${nodePath}: 检测到显式 height，自动补齐 heightType="fixed"`);
    }
    const isPlainDiv =
      cleaned.display === undefined || cleaned.display === "block";
    const hasCustomFlexProps =
      cleaned.flexDirection !== undefined ||
      cleaned.flexAlignItems !== undefined ||
      cleaned.flexJustifyContent !== undefined;
    if (action === "add" && cleaned.flexRatio === undefined) {
      if (isPlainDiv && !hasCustomFlexProps) {
        cleaned.flexRatio = 0;
        appliedFixes.push(`${nodePath}: 普通 div 容器自动补齐 flexRatio=0（避免默认 flex:1 拉伸）`);
      } else {
        warnings.push(
          `${nodePath}: 未显式指定 flexRatio（默认 1 会等比拉伸）；若为非拉伸容器建议显式设 flexRatio: 0`
        );
      }
    }
  }

  if (componentType === "GridPlus") {
    if (action === "add" && cleaned.isFinishGuide === undefined) {
      cleaned.isFinishGuide = true;
      appliedFixes.push(`${nodePath}: 补齐 isFinishGuide=true`);
    }
    if (Array.isArray(cleaned.columns)) {
      let colTypeFixed = false;
      let colMetaFixed = false;
      let colTransformFixed = false;
      let colTagFixed = false;
      cleaned.columns = cleaned.columns.map((col) => {
        if (!col || typeof col !== "object" || Array.isArray(col)) return col;
        const c = { ...(col as Record<string, unknown>) };
        if (!c.type) {
          c.type = "Varchar";
          colTypeFixed = true;
        }
        if (!c.fieldProperties) {
          c.fieldProperties = "Standard";
          colMetaFixed = true;
        }
        if (!c.joinType) {
          c.joinType = "general";
          colMetaFixed = true;
        }
        if (!c.controlType) {
          c.controlType = "string";
          colMetaFixed = true;
        }
        if (c.format === "tag") {
          c.cellRender = "tag";
          c.format = "none";
          colTagFixed = true;
        } else if (
          typeof c.transformCode === "string" &&
          c.transformCode.trim() &&
          (!c.format || c.format === "none")
        ) {
          c.format = "transform";
          colTransformFixed = true;
        }
        return c;
      });
      if (colTypeFixed) {
        appliedFixes.push(`${nodePath}: 为缺失 type 的表格列自动补齐 type="Varchar"`);
      }
      if (colMetaFixed) {
        appliedFixes.push(
          `${nodePath}: 为表格列补齐缺省隐藏元数据（fieldProperties="Standard", joinType="general", controlType="string"）以保障排序/筛选正常`
        );
      }
      if (colTransformFixed) {
        appliedFixes.push(`${nodePath}: 检测到列已配 transformCode，自动补齐 format="transform"`);
      }
      if (colTagFixed) {
        appliedFixes.push(`${nodePath}: 将废弃列属性 format="tag" 自动转换为 cellRender="tag", format="none"`);
      }
    }
  }

  if (componentType === "FormItemContainer") {
    for (const illegal of ["gap", "style"]) {
      if (cleaned[illegal] !== undefined) {
        delete cleaned[illegal];
        appliedFixes.push(`${nodePath}: FormItemContainer 不支持持久化 "${illegal}"，已自动剥离`);
      }
    }
  }

  return { props: cleaned, appliedFixes, warnings };
}

/**
 * 轻量 JS 表达式/函数语法检查（只做语法解析，不执行代码）
 */
function checkJsSyntaxInProps(
  value: unknown,
  pathPrefix: string,
  errors: string[],
  warnings: string[]
): void {
  if (!value || typeof value !== "object") return;

  if (Array.isArray(value)) {
    value.forEach((item, idx) => checkJsSyntaxInProps(item, `${pathPrefix}[${idx}]`, errors, warnings));
    return;
  }

  const obj = value as Record<string, unknown>;
  const exprType = obj._type ?? obj.type;

  if (exprType === "JSExpression" && typeof obj.value === "string" && obj.value.trim()) {
    const code = obj.value.trim();
    try {
      // Oasis JSExpression 的 value 是函数体（需含 return），兼容纯表达式写法
      // eslint-disable-next-line no-new-func
      new Function(code);
    } catch {
      try {
        // eslint-disable-next-line no-new-func
        new Function(`return (${code});`);
      } catch (err: any) {
        errors.push(`${pathPrefix} (JSExpression) 语法错误: ${err?.message || err}`);
      }
    }
    if (/\bgetFormFields(?:\?\.)?\s*\(/.test(code)) {
      warnings.push(
        `${pathPrefix} (JSExpression) 调用了 getFormFields()，运行态可能无法触发响应式更新；表单字段联动建议改读 context.form?.data（或 context[formAlias]?.data）`
      );
    }
    return;
  }

  if (exprType === "JSFunction" && typeof obj.value === "string" && obj.value.trim()) {
    try {
      // eslint-disable-next-line no-new-func
      new Function(`return (${obj.value});`);
    } catch (err: any) {
      errors.push(`${pathPrefix} (JSFunction) 语法错误: ${err?.message || err}`);
    }
    return;
  }

  for (const [k, v] of Object.entries(obj)) {
    if (k === "events" && Array.isArray(v)) {
      v.forEach((ev, idx) => {
        if (ev && typeof ev === "object" && typeof (ev as any).code === "string") {
          const code = String((ev as any).code).trim();
          if (code) {
            try {
              // 支持异步事件函数体（常见 await context.xxx）
              // eslint-disable-next-line no-new-func
              new Function(`return (async () => {\n${code}\n});`);
            } catch (err: any) {
              errors.push(`${pathPrefix}.events[${idx}].code 语法错误: ${err?.message || err}`);
            }
          }
        }
      });
      continue;
    }
    checkJsSyntaxInProps(v, `${pathPrefix}.${k}`, errors, warnings);
  }
}

/**
 * 编译并静态校验一棵声明式嵌套树（apply_ui_tree 入口）
 */
export function compileDeclarativeTree(
  nodes: DeclarativeTreeNode[],
  options: {
    knownComponents?: Set<string>;
    existingRootBmName?: string;
    rootProps?: Record<string, unknown>;
  } = {}
): CompileTreeResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const appliedFixes: string[] = [];
  const seenIds = new Set<string>();
  const seenAliases = new Map<string, string>();
  const boundBeRefs: Array<{ label: string; beName: string }> = [];
  let totalNodes = 0;

  const knownSet = options.knownComponents;

  const isValidType = (t: string): boolean => {
    if (knownSet && knownSet.size > 0) return knownSet.has(t);
    return isKnownComponentType(t);
  };

  const suggestSimilarType = (t: string): string => {
    const pool = knownSet ? Array.from(knownSet) : listBuiltInComponents();
    const lower = t.toLowerCase();
    const matches = pool.filter((n) => n.toLowerCase().includes(lower)).slice(0, 5);
    return matches.length > 0 ? `（相近组件: ${matches.join(", ")}）` : "";
  };

  const walk = (node: DeclarativeTreeNode, nodePath: string): DeclarativeTreeNode => {
    totalNodes++;
    const label = node.id ? `${node.type}(${node.id})` : `${node.type}@${nodePath}`;

    // 1. 组件类型校验
    if (!node.type || typeof node.type !== "string") {
      errors.push(`${nodePath}: 缺少合法组件类型 type`);
      return node;
    }
    if (!isValidType(node.type)) {
      errors.push(`${label}: 未知组件类型 "${node.type}"${suggestSimilarType(node.type)}`);
    }

    // 2. 临时 ID 去重
    if (node.id) {
      if (seenIds.has(node.id)) {
        errors.push(`${label}: 临时 id "${node.id}" 重复`);
      } else {
        seenIds.add(node.id);
      }
    }

    // 3. 叶子节点不可嵌套 children / slots
    const hasChildren = Array.isArray(node.children) && node.children.length > 0;
    const hasSlots = node.slots && Object.keys(node.slots).length > 0;
    if (KNOWN_LEAF_COMPONENTS.has(node.type) && (hasChildren || hasSlots)) {
      errors.push(`${label}: "${node.type}" 是叶子组件，不允许包含 children 或 slots`);
    }

    // 4. 确定性 Props 规范化
    const norm = normalizeComponentProps(node.type, "add", node.props, label);
    appliedFixes.push(...norm.appliedFixes);
    warnings.push(...norm.warnings);
    const normalizedProps = norm.props || {};

    // 5. 关键静态枚举校验（仅校验字面量字符串，放行 JSExpression）
    const enumRules = ENUM_CONSTRAINTS[node.type];
    if (enumRules) {
      for (const [propKey, allowed] of Object.entries(enumRules)) {
        const val = normalizedProps[propKey];
        if (typeof val === "string" && val.length > 0 && !allowed.includes(val)) {
          errors.push(
            `${label}.props.${propKey}: 非法枚举值 "${val}"，允许值: ${allowed.map((x) => `"${x}"`).join(" | ")}`
          );
        }
      }
    }

    // 6. Tab / Collapse key 唯一性校验
    if (node.type === "Tab" && Array.isArray(normalizedProps.tabItem)) {
      const keys = new Set<string>();
      for (const item of normalizedProps.tabItem as Array<Record<string, unknown>>) {
        const k = typeof item?.key === "string" ? item.key.trim() : "";
        if (!k) {
          errors.push(`${label}.props.tabItem: 存在空的 tabItem.key`);
        } else if (keys.has(k)) {
          errors.push(`${label}.props.tabItem: 存在重复的 tabItem.key "${k}"`);
        } else {
          keys.add(k);
        }
      }
    }
    if (node.type === "Collapse" && Array.isArray(normalizedProps.collapseItem)) {
      const keys = new Set<string>();
      for (const item of normalizedProps.collapseItem as Array<Record<string, unknown>>) {
        const k = typeof item?.key === "string" ? item.key.trim() : "";
        if (!k) {
          errors.push(`${label}.props.collapseItem: 存在空的 collapseItem.key`);
        } else if (keys.has(k)) {
          errors.push(`${label}.props.collapseItem: 存在重复的 collapseItem.key "${k}"`);
        } else {
          keys.add(k);
        }
      }
    }

    // 7. 同页 alias 冲突提醒
    if (typeof normalizedProps.alias === "string" && normalizedProps.alias.trim()) {
      const alias = normalizedProps.alias.trim();
      const prev = seenAliases.get(alias);
      if (prev) {
        warnings.push(`${label}: alias "${alias}" 与 ${prev} 重复，可能导致 context.${alias} 互相覆盖`);
      } else {
        seenAliases.set(alias, label);
      }
    }

    // 8. JS 表达式/事件语法校验
    checkJsSyntaxInProps(normalizedProps, `${label}.props`, errors, warnings);

    // 8.5 跨节点硬约束收集与校验
    if (node.type === "GridPlus") {
      const meta = normalizedProps.metaData as Record<string, unknown> | undefined;
      const beName = typeof meta?.beName === "string" ? meta.beName.trim() : "";
      if (beName) {
        boundBeRefs.push({ label, beName });
        const cols = normalizedProps.columns;
        if (!Array.isArray(cols) || cols.length === 0) {
          errors.push(`${label}: 绑定了 metaData.beName="${beName}" 但未配置 columns 列定义`);
        } else {
          const invalidCol = cols.find(
            (c) =>
              c &&
              typeof c === "object" &&
              (c as any).columnType !== "operation" &&
              !(c as any).fieldName
          );
          if (invalidCol) {
            errors.push(`${label}.props.columns: 存在缺少 fieldName 的数据列`);
          }
        }
      }

      if (normalizedProps.quickFilterFields !== undefined) {
        warnings.push(
          `${label}.props.quickFilterFields 应配置在 customerProperty.quickFilterFields 下，而非顶层属性`
        );
      }

      const customerProp = normalizedProps.customerProperty;
      if (
        customerProp &&
        typeof customerProp === "object" &&
        !Array.isArray(customerProp) &&
        (customerProp as Record<string, unknown>).quickFilterFields !== undefined
      ) {
        const qf = (customerProp as Record<string, unknown>).quickFilterFields;
        if (!Array.isArray(qf)) {
          errors.push(
            `${label}.props.customerProperty.quickFilterFields 必须为 GridPlusFilter[] 数组（不支持变量表达式）`
          );
        } else {
          qf.forEach((item, idx) => {
            if (
              !item ||
              typeof item !== "object" ||
              Array.isArray(item) ||
              typeof (item as Record<string, unknown>).fieldName !== "string" ||
              !(item as Record<string, unknown>).fieldName?.toString().trim()
            ) {
              errors.push(
                `${label}.props.customerProperty.quickFilterFields[${idx}]: 缺少非空字符串 fieldName`
              );
            }
          });
        }
      }

      if (
        customerProp &&
        typeof customerProp === "object" &&
        !Array.isArray(customerProp) &&
        (customerProp as Record<string, unknown>).enableMultiSort !== undefined &&
        typeof (customerProp as Record<string, unknown>).enableMultiSort !== "boolean"
      ) {
        errors.push(
          `${label}.props.customerProperty.enableMultiSort 必须为布尔值（默认 false，不支持变量表达式）`
        );
      }

      if (
        customerProp &&
        typeof customerProp === "object" &&
        !Array.isArray(customerProp) &&
        (customerProp as Record<string, unknown>).exportFields !== undefined
      ) {
        warnings.push(
          `${label}.props.customerProperty.exportFields 应配置在顶层 props.exportFields 下，而非 customerProperty 内`
        );
      }

      if (normalizedProps.exportFields !== undefined) {
        const ef = normalizedProps.exportFields;
        if (!Array.isArray(ef)) {
          errors.push(
            `${label}.props.exportFields 必须为 ExportFieldConfig[] 数组（不支持变量表达式）`
          );
        } else {
          ef.forEach((item, idx) => {
            if (
              !item ||
              typeof item !== "object" ||
              Array.isArray(item) ||
              typeof (item as Record<string, unknown>).fieldName !== "string" ||
              !(item as Record<string, unknown>).fieldName?.toString().trim()
            ) {
              errors.push(
                `${label}.props.exportFields[${idx}]: 缺少非空字符串 fieldName`
              );
              return;
            }
            const record = item as Record<string, unknown>;
            if (record.desc !== undefined && typeof record.desc !== "string") {
              errors.push(`${label}.props.exportFields[${idx}].desc 必须为字符串`);
            }
            if (record.messageCode !== undefined && typeof record.messageCode !== "string") {
              errors.push(`${label}.props.exportFields[${idx}].messageCode 必须为字符串`);
            }
          });
        }
      }
    }

    if (node.type === "Form") {
      const beName =
        typeof normalizedProps.beName === "string" ? normalizedProps.beName.trim() : "";
      if (beName) {
        boundBeRefs.push({ label, beName });
      }
    }

    // 9. 递归处理 children 与 slots
    const compiledChildren = hasChildren
      ? node.children!.map((child, idx) => walk(child, `${nodePath}.children[${idx}]`))
      : undefined;

    let compiledSlots: Record<string, DeclarativeTreeNode[]> | undefined;
    if (hasSlots) {
      compiledSlots = {};
      for (const [slotName, slotChildren] of Object.entries(node.slots!)) {
        compiledSlots[slotName] = (slotChildren || []).map((child, idx) =>
          walk(child, `${nodePath}.slots.${slotName}[${idx}]`)
        );
      }
    }

    // 9.5 Dialog.footerContent submit 按钮的 formAlias 与内部 Form.alias 对齐校验
    if (node.type === "Dialog" && Array.isArray(normalizedProps.footerContent)) {
      const collectFormAliases = (list?: DeclarativeTreeNode[], acc = new Set<string>()) => {
        if (!list) return acc;
        for (const item of list) {
          if (item.type === "Form" && typeof item.props?.alias === "string" && item.props.alias.trim()) {
            acc.add(item.props.alias.trim());
          }
          collectFormAliases(item.children, acc);
          if (item.slots) {
            for (const sc of Object.values(item.slots)) {
              collectFormAliases(sc, acc);
            }
          }
        }
        return acc;
      };
      const innerFormAliases = collectFormAliases(compiledChildren);
      for (const btn of normalizedProps.footerContent as Array<Record<string, unknown>>) {
        if (btn?.buttonBehavior === "submit" && typeof btn?.formAlias === "string" && btn.formAlias.trim()) {
          const targetAlias = btn.formAlias.trim();
          if (innerFormAliases.size > 0 && !innerFormAliases.has(targetAlias)) {
            errors.push(
              `${label}.props.footerContent: 提交按钮 formAlias="${targetAlias}" 与弹窗内 Form.alias (${Array.from(innerFormAliases).join(", ")}) 不一致`
            );
          }
        }
      }
    }

    return {
      ...(node.id ? { id: node.id } : {}),
      type: node.type,
      props: normalizedProps,
      ...(compiledChildren ? { children: compiledChildren } : {}),
      ...(compiledSlots ? { slots: compiledSlots } : {}),
    };
  };

  const compiledNodes = nodes.map((n, idx) => walk(n, `nodes[${idx}]`));

  // 9.5 校验 rootProps 中的脚本与 PageRoot 生命周期事件（仅支持 onLoad）
  if (options.rootProps && typeof options.rootProps === "object") {
    checkJsSyntaxInProps(options.rootProps, "rootProps", errors, warnings);
    const rootEvents = options.rootProps.events;
    if (Array.isArray(rootEvents)) {
      rootEvents.forEach((ev, idx) => {
        if (ev && typeof ev === "object" && typeof (ev as any).trigger === "string") {
          const trigger = String((ev as any).trigger).trim();
          if (trigger && trigger !== "onLoad") {
            errors.push(`rootProps.events[${idx}].trigger 仅支持 "onLoad"（当前值: "${trigger}"）`);
          }
        }
      });
    }
  }

  // 10. 页面级跨节点硬约束：存在 BE 绑定时，ROOT.bmName 必须非空
  const effectiveBmName =
    (typeof options.rootProps?.bmName === "string" && options.rootProps.bmName.trim()) ||
    (typeof options.existingRootBmName === "string" && options.existingRootBmName.trim()) ||
    "";
  if (boundBeRefs.length > 0 && !effectiveBmName) {
    const refText = boundBeRefs.map((r) => `${r.label}(beName="${r.beName}")`).join("、");
    errors.push(
      `页面级硬约束缺失: 检测到 ${refText} 绑定了业务实体 (BE)，但页面根节点 ROOT 尚未配置 bmName（将导致运行时接口 /com/{bm}/{be}/searchList 无法加载数据）。请先通过 inspect_be 确认所属业务模型 bmName，并在 apply_ui_tree 中传入 rootProps: { bmName: "..." }。`
    );
  }

  return {
    ok: errors.length === 0,
    compiledNodes,
    errors,
    warnings,
    appliedFixes,
    totalNodes,
  };
}
