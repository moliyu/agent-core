import type { EventItem, ExpressionValue, MessageValue, StyleProps } from "./types.js";
import type { FormValidationRule } from "./Form.js";

/**
 * AvatarUpload 可裁剪头像上传表单组件
 *
 * @description
 * 支持图片上传与弹窗裁剪的头像/证件照表单控件，支持固定比例、固定尺寸与自由裁剪模式（源码: `components/avatar-upload/propertyConfigs.ts`）。
 *
 * @usageGuidelines
 * - 放置在 `Form` 内使用，通过 `fieldName` 绑定字段名；
 * - 文件存储规则默认 `ruleCode: "TZComFileRule"`、`typeCode: "TZComFileType"`；
 * - `cropMode` 为 `"fixedRatio"` 时生效 `cropRatioWidth`/`cropRatioHeight`，为 `"fixedSize"` 时生效 `cropWidth`/`cropHeight`。
 */
export interface AvatarUploadProps {
  /** 表单项标签文案 */
  displayName?: MessageValue<string>;
  labelTooltipEnabled?: ExpressionValue<boolean>;
  labelTooltip?: MessageValue<string>;
  labelWidth?: ExpressionValue<string>;
  /** 绑定的表单字段名（字面量字符串） */
  fieldName?: string;
  required?: ExpressionValue<boolean>;
  rules?: FormValidationRule[];
  isNeedFormItem?: ExpressionValue<boolean>;
  disabled?: ExpressionValue<boolean>;
  readOnly?: ExpressionValue<boolean>;
  defaultValue?: ExpressionValue<string>;
  /** 文件存储规则编码，默认: "TZComFileRule" */
  ruleCode?: ExpressionValue<string>;
  /** 文件存储类型编码，默认: "TZComFileType" */
  typeCode?: ExpressionValue<string>;
  /** 裁剪模式，默认: "fixedRatio" */
  cropMode?: ExpressionValue<"fixedRatio" | "fixedSize" | "custom">;
  /** 固定比例裁剪宽比（cropMode="fixedRatio" 时生效），默认: 1 */
  cropRatioWidth?: ExpressionValue<number>;
  /** 固定比例裁剪高比（cropMode="fixedRatio" 时生效），默认: 1 */
  cropRatioHeight?: ExpressionValue<number>;
  /** 固定尺寸裁剪输出宽度 px（cropMode="fixedSize" 时生效），默认: 295 */
  cropWidth?: ExpressionValue<number>;
  /** 固定尺寸裁剪输出高度 px（cropMode="fixedSize" 时生效），默认: 413 */
  cropHeight?: ExpressionValue<number>;
  /** 展示区域照片宽度 px，默认: 160 */
  photoWidth?: ExpressionValue<number>;
  /** 展示区域照片高度 px，默认: 224 */
  photoHeight?: ExpressionValue<number>;
  /** 空态占位图标，默认: "antd.UserOutlined" */
  placeholderIcon?: ExpressionValue<string>;
  /** 空态占位文案，默认: "暂无照片" */
  placeholderText?: MessageValue<string>;
  visible?: ExpressionValue<boolean>;
  hidden?: ExpressionValue<boolean>;
  className?: ExpressionValue<string>;
  style?: ExpressionValue<StyleProps>;
  formItemClassName?: ExpressionValue<string>;
  formItemStyle?: StyleProps;
  /** 值变更事件 */
  events?: EventItem<"onChange">[];
}

export const avatarUploadPresets = {
  /** 标准正方形头像上传 */
  squareAvatar: (fieldName: string, displayName: string = "头像"): AvatarUploadProps => ({
    fieldName,
    displayName,
    cropMode: "fixedRatio",
    cropRatioWidth: 1,
    cropRatioHeight: 1,
    photoWidth: 120,
    photoHeight: 120,
  }),
};
