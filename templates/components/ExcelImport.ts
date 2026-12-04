import type { ExpressionValue, StyleProps } from "./types.js";

/**
 * ExcelImport 独立 Excel 数据导入组件
 *
 * @description
 * 触发 BE 数据导入（支持下载导入模板、上传文件及异步进度查看）（源码: `components/excel/import/index.tsx`）。
 */
export interface ExcelImportProps {
  /** 目标业务实体名（BE） */
  beName?: string;
  /** 数据集名称 */
  dataset?: ExpressionValue<string>;
  /** 自定义导入接口 URL */
  importUrl?: ExpressionValue<string>;
  /** 默认导入模板编码 */
  defaultTemplateCode?: ExpressionValue<string>;
  /** 允许选择的导入模板编码列表 */
  limitTemplateCodes?: ExpressionValue<string[]>;
  /** 额外提交请求数据 */
  extraRequestData?: ExpressionValue<unknown>;
  /** 导入动态变量参数 */
  importVariable?: ExpressionValue<unknown>;
  visible?: ExpressionValue<boolean>;
  hidden?: ExpressionValue<boolean>;
  className?: ExpressionValue<string>;
  style?: ExpressionValue<StyleProps>;
}
