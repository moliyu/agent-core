import type { EventItem, ExpressionValue, StyleProps } from "./types.js";

/**
 * BusinessRenderer 业务表单渲染器组件
 *
 * @description
 * 渲染 `BusinessConfigurator` 产出的业务设计结果，支持 `edit` / `preview` / `readOnly` 模式及分步表单与保存提交事件（源码: `component-schemas-v2/BusinessRenderer/index.ts`）。
 */
export interface BusinessRendererProps {
  viewMode?: ExpressionValue<"edit" | "preview" | "readOnly">;
  /** 是否显示整表阅读预览入口（不校验、不保存当前答案），默认: false */
  readingPreviewEnabled?: ExpressionValue<boolean>;
  /** 阅读预览页签与滚动区域顶部的吸顶距离（px），默认: 0 */
  readingPreviewStickyTop?: ExpressionValue<number>;
  /** 阅读预览返回栏与滚动区域底部的吸底距离（px），默认: 0 */
  readingPreviewStickyBottom?: ExpressionValue<number>;
  defaultCanvasJson?: unknown;
  contextValues?: unknown;
  paginationStepMode?: ExpressionValue<boolean>;
  paginatedFormInstanceState?: unknown;
  saveFormValues?: unknown;
  currentPage?: ExpressionValue<string>;
  paginationStepSavePageStudioEvents?: EventItem[];
  paginationStepSubmitPageStudioEvents?: EventItem[];
  saveEnabled?: ExpressionValue<boolean>;
  saveStudioEvents?: EventItem[];
  formValues?: unknown;
  studioEvents?: EventItem[];
  visible?: ExpressionValue<boolean>;
  hidden?: ExpressionValue<boolean>;
  className?: ExpressionValue<string>;
  style?: ExpressionValue<StyleProps>;
}

export const businessRendererPresets = {
  /** 只读详情渲染模式 */
  readOnly: (): BusinessRendererProps => ({
    viewMode: "readOnly",
    saveEnabled: false,
  }),
};
