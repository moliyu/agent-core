import type { ExpressionValue, MessageValue, StyleProps } from "./types.js";
import type { FormValidationRule } from "./Form.js";

/**
 * FormItem 自定义表单项包装容器
 *
 * @description
 * 可自由嵌套自定义子控件的表单项容器（`isCanvas: true`），负责字段名绑定、校验规则、标签宽度继承及隐藏/禁用/只读态计算（源码: `components/form-item/index.tsx`）。
 */
export interface FormItemProps {
  /** 表单项标签文案 */
  displayName?: MessageValue<string>;
  labelTooltipEnabled?: ExpressionValue<boolean>;
  labelTooltip?: MessageValue<string>;
  labelWidth?: ExpressionValue<string>;
  /** 绑定的表单字段名 */
  fieldName?: string;
  required?: ExpressionValue<boolean>;
  rules?: FormValidationRule[];
  isNeedFormItem?: ExpressionValue<boolean>;
  disabled?: ExpressionValue<boolean>;
  readOnly?: ExpressionValue<boolean>;
  /** 容器最小高度，默认: "100px" */
  minHeight?: ExpressionValue<string>;
  visible?: ExpressionValue<boolean>;
  hidden?: ExpressionValue<boolean>;
  className?: ExpressionValue<string>;
  style?: ExpressionValue<StyleProps>;
}
