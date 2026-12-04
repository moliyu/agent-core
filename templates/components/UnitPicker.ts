import type { EventItem, ExpressionValue, MessageValue, StyleProps } from "./types.js";

/** UnitPicker 弹窗外观配置 */
export interface UnitPickerDialogConfig {
  /** 弹窗标题 */
  title?: MessageValue<string>;
  /** 弹窗宽度（SizeUnit，如 `"900px"` / `"70vw"`） */
  width?: ExpressionValue<string>;
  /** 「树 + 表格」两栏区域的高度上限（SizeUnit，默认 `"540px"`） */
  panelsHeight?: ExpressionValue<string>;
  /** 左侧树宽度 px，默认: 220 */
  treeWidth?: ExpressionValue<number>;
  /** 是否显示右侧已选面板，默认: true */
  showSelectedPanel?: ExpressionValue<boolean>;
  /** 重新打开弹窗时是否记住上次激活页签，默认: false */
  rememberActiveTab?: ExpressionValue<boolean>;
}

/**
 * UnitPicker 组织/人员通用选择弹窗组件
 *
 * @description
 * 纯弹窗形态的 Unit 选择器（无自带触发区、不直接读写表单值），业务页签与数据源由平台配置表 `O_UNIT_PICKER_CONFIG` 驱动，
 * 通过 `context[alias].openDialog({ type, value, allowUnitTypes, allowPersonTypes })` 唤起，结果经 `onConfirm` 事件或 `getValue()`/`getSelectedItems()` 读取（源码: `components/unit-picker/property/propertyConfigs.ts`）。
 *
 * @usageGuidelines
 * - `bmName` 留空时自动回退页面 `ROOT.bmName`；
 * - 必须配置页面唯一的 `alias`，业务按钮通过 `context[alias].openDialog(...)` 唤起；
 * - `selectionMode` 决定返回值形状：`"single"` 返回单个对象或 `null`，`"multiple"` 返回数组（空选为 `[]`）。
 */
export interface UnitPickerProps {
  /** 业务模块名（BM），留空时自动回退页面 `meta.bmName` */
  bmName?: string;
  /** Page Context 别名（暴露 `openDialog`/`closeDialog`/`clearValue`/`getValue`/`getSelectedItems`/`isDialogVisible`） */
  alias?: string;
  /** 选择模式，默认: "single" */
  selectionMode?: ExpressionValue<"single" | "multiple">;
  /** 多选模式下的最大可选数量（selectionMode="multiple" 时生效），默认: 20 */
  maxCount?: ExpressionValue<number>;
  /** 树根节点图标（如 `"antd.ApartmentOutlined"`） */
  treeRootIcon?: ExpressionValue<string>;
  /** 树普通节点图标 */
  treeNodeIcon?: ExpressionValue<string>;
  /** 弹窗标题、宽高、已选面板等外观配置 */
  dialogProps?: UnitPickerDialogConfig;
  visible?: ExpressionValue<boolean>;
  hidden?: ExpressionValue<boolean>;
  className?: ExpressionValue<string>;
  style?: ExpressionValue<StyleProps>;
  /**
   * 交互与请求拦截事件：
   * - `onConfirm`: `params[0]` 为选中项（单选对象或 `null`，多选数组）
   * - `onTabChange`: `params` 为 `[unitType, personType]`
   * - `onTreeNodeSelect` / `onTreeNodeDeselect`: `params[0]` 为树节点对象
   * - `onBeforeTableRequest` / `onBeforeTreeRequest`: `params[0]` 为 `{ tzParams, unitType, personType }`，可返回 `{ tzParams }` 合并请求参数
   */
  events?: EventItem<
    | "onConfirm"
    | "onCancel"
    | "onRemove"
    | "onClear"
    | "onTabChange"
    | "onTreeNodeSelect"
    | "onTreeNodeDeselect"
    | "onBeforeTableRequest"
    | "onBeforeTreeRequest"
  >[];
}

export const unitPickerPresets = {
  /** 多选人员/部门弹窗 */
  multiple: (alias: string = "unitPicker", title: string = "选择人员"): UnitPickerProps => ({
    alias,
    selectionMode: "multiple",
    maxCount: 20,
    dialogProps: {
      title,
      width: "960px",
      treeWidth: 220,
      showSelectedPanel: true,
    },
  }),
};
