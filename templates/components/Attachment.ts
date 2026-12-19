import type { ExpressionValue, MessageValue, StyleProps } from "./types.js";

/**
 * Attachment BE 业务附件组件
 *
 * @description
 * 新标准 BE 业务附件组件，强依赖后端 `TZ_BE_ATTACHMENT_CONFIG` 配置（运行时调用 `/com/{bm}/{be}/attachmentConfigs`），支持文本列表与图片卡片两种视图及预览、下载、编辑、删除按钮显隐（源码: `components/attachment/propertyConfigs.ts`）。
 *
 * @usageGuidelines
 * - 新标准 BE 附件组件，强依赖后端 `TZ_BE_ATTACHMENT_CONFIG` 配置（运行时必调 `GET /com/{bm}/{be}/attachmentConfigs`）；
 * - 选型前须通过 `inspect_be({ listAttachmentReady: true })` 或 `inspect_be({ bmName, beName, includeAttachmentConfigs: true })` 查询可用配置，**禁止**使用 `page_fetch` 裸猜 `/com/.../attachmentConfigs`；
 * - 需配置 `bmName`、`beName` 及关联记录 `recordId`（子 BE 需额外配置 `parentBeName` 与 `parentId`）；
 * - 可通过 `uploadButtonText` 自定义上传按钮文案，`readOnly: true` 切换为只读展示；
 * - 通过 `showPreview`/`showDownload`/`showEdit`/`showRemove` 精细控制操作按钮显隐。
 */
export interface AttachmentProps {
  /** Page Context 别名，默认: "attachment" */
  alias?: string;
  /** 区域标题文案 */
  title?: MessageValue<string>;
  /** 上传按钮自定义文案 */
  uploadButtonText?: MessageValue<string>;
  /** 业务模块名（BM） */
  bmName?: string;
  /** 业务实体名（BE） */
  beName?: string;
  /** 子 BE 对应的父业务实体名 */
  parentBeName?: string;
  /** 父记录 ID（子 BE 时生效） */
  parentId?: ExpressionValue<string>;
  /** 关联业务记录 ID */
  recordId?: ExpressionValue<string>;
  /** 数据集名称 */
  dataset?: ExpressionValue<string>;
  /** 附件配置编码 */
  attachmentConfigCode?: ExpressionValue<string>;
  /** 允许上传的附件类型白名单 */
  allowedAttachmentTypes?: unknown[];
  /** 最大上传数量，默认: 20 */
  maxCount?: ExpressionValue<number>;
  /** 附件列表展示形式，默认: "text" */
  listType?: ExpressionValue<"text" | "picture-card">;
  /** 是否只读模式，默认: false */
  readOnly?: ExpressionValue<boolean>;
  /** 是否显示预览按钮，默认: true */
  showPreview?: ExpressionValue<boolean>;
  /** 是否显示下载按钮，默认: true */
  showDownload?: ExpressionValue<boolean>;
  /** 是否显示编辑按钮，默认: true */
  showEdit?: ExpressionValue<boolean>;
  /** 是否显示删除按钮，默认: true */
  showRemove?: ExpressionValue<boolean>;
  width?: ExpressionValue<string>;
  height?: ExpressionValue<string>;
  minHeight?: ExpressionValue<string>;
  visible?: ExpressionValue<boolean>;
  hidden?: ExpressionValue<boolean>;
  className?: ExpressionValue<string>;
  style?: ExpressionValue<StyleProps>;
}

export const attachmentPresets = {
  /** 标准 BE 记录附件列表 */
  standard: (bmName: string, beName: string, recordIdExpr: string): AttachmentProps => ({
    alias: "attachment",
    bmName,
    beName,
    recordId: { _type: "JSExpression", value: recordIdExpr, defaultValue: "" },
    listType: "text",
    maxCount: 20,
    readOnly: false,
  }),
};
