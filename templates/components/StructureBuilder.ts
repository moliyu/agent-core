import type { EventItem, ExpressionValue, JSFunction, MessageValue, StyleProps } from "./types.js";

/** StructureBuilder 列定义 */
export interface StructureBuilderColumn {
  key?: string;
  title?: MessageValue;
  dataIndex?: string;
  width?: number | string;
  /** 是否开启行内编辑，支持布尔值或 `({ rowData, value }) => boolean` */
  editable?: ExpressionValue<boolean> | JSFunction;
  /** 仅在开启行内编辑时生效：在列标题后显示红色 `*` 必填提示（仅作提示，不做必填校验） */
  required?: ExpressionValue<boolean>;
  /** 编辑器类型或按行返回编辑器类型的函数 */
  editor?: ExpressionValue<string> | JSFunction;
  /** 编辑器属性；`transform` 编辑器的 `transformCode` 与 `availableOptions` 支持 `({ rowData, value }) => ...` 动态函数 */
  editorProps?: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * StructureBuilder 结构化行数据编辑器组件
 *
 * @description
 * 展示并编辑可选择、可展开的结构化表格或树形行数据；非空 `alias` 发布 `getVisibleRowData()`、`getTreeData()`、`addRow()`、`addChildRow()`、`updateRow()`、`removeRow()`、`getSelectedRows()` 等（源码: `component-schemas-v2/StructureBuilder/index.ts`）。
 */
export interface StructureBuilderProps {
  alias?: string;
  mode?: ExpressionValue<"table" | "tree">;
  rowKey?: ExpressionValue<string>;
  selectable?: unknown;
  size?: ExpressionValue<"small" | "middle" | "large">;
  /** 统一控制所有行内编辑控件的尺寸，默认: "small" */
  editorSize?: ExpressionValue<"small" | "middle" | "large">;
  rowClassName?: unknown;
  headerStyle?: unknown;
  dataSource?: Array<Record<string, unknown>>;
  columns?: StructureBuilderColumn[];
  tree?: unknown;
  action?: {
    title?: MessageValue;
    width?: number;
    minWidth?: number;
    fixed?: "none" | "left" | "right";
    visibleActions?: number;
    rowActionButtons?: Array<{
      title?: MessageValue;
      show?: ExpressionValue<boolean>;
      disabled?: ExpressionValue<boolean>;
      tooltip?: MessageValue;
      theme?: "primary" | "success" | "info" | "warning" | "danger" | "default";
      variant?: "solid" | "filled" | "outlined" | "dashed" | "link" | "text";
      buttonSize?: "small" | "middle" | "large";
      iconName?: string;
      event?: { events: EventItem<"onClick">[] };
      children?: Array<{ title?: MessageValue; actionType?: string }>;
    }>;
  };
  events?: EventItem[];
  visible?: ExpressionValue<boolean>;
  hidden?: ExpressionValue<boolean>;
  className?: ExpressionValue<string>;
  style?: ExpressionValue<StyleProps>;
}

export const structureBuilderPresets = {
  /** 树形结构编辑表格 */
  treeEditor: (alias: string): StructureBuilderProps => ({
    alias,
    mode: "tree",
    rowKey: "id",
    size: "middle",
  }),
};
