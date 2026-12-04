import type { ExpressionValue, StyleProps } from "./types.js";

/** ExcelExport 导出列定义 */
export interface ExcelExportColumn {
  fieldName?: ExpressionValue<string>;
  desc?: ExpressionValue<string>;
}

/**
 * ExcelExport 独立 Excel 数据导出组件
 *
 * @description
 * 触发 BE 数据异步导出（含字段选择、导出申请审核与进度下载抽屉），支持独立放置或配合表格上下文导出（源码: `components/excel/export/index.tsx`）。
 */
export interface ExcelExportProps {
  /** 导出文件名 */
  fileName?: ExpressionValue<string>;
  /** 自定义导出接口 URL */
  exportUrl?: ExpressionValue<string>;
  /** 数据集名称 */
  dataset?: ExpressionValue<string>;
  /** 查询条件（表达式/对象） */
  paramCondition?: ExpressionValue<unknown>;
  /** 排序条件（表达式/对象） */
  paramSort?: ExpressionValue<unknown>;
  /** 动态变量参数 */
  dynamicVariable?: ExpressionValue<unknown>;
  /** 选中的待导出数据行 */
  exportSelectData?: ExpressionValue<unknown>;
  /** 可导出列清单 */
  exportColumns?: ExpressionValue<ExcelExportColumn[]>;
  visible?: ExpressionValue<boolean>;
  hidden?: ExpressionValue<boolean>;
  className?: ExpressionValue<string>;
  style?: ExpressionValue<StyleProps>;
}
