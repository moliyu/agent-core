import type { EventItem, ExpressionValue, MessageValue, StyleProps } from "./types.js";
import type { FormValidationRule } from "./Form.js";

/** PopoverInput 弹出方向 */
export type PopoverInputPlacement =
  | "bottomLeft"
  | "bottom"
  | "bottomRight"
  | "topLeft"
  | "top"
  | "topRight";

/**
 * PopoverInput 弹出输入框表单组件
 *
 * @description
 * 只读触发输入框 + 可自由编排内容的弹出面板容器（`isCanvas: true`），底部内置确认按钮。
 * 适合需要点击输入框弹出自定义表单/选择器/组合录入区，并在确认后回写字段值的场景（源码: `components/popover-input/index.tsx`）。
 *
 * @usageGuidelines
 * - **画布容器（`isCanvas: true`）**：**优先直接往 `children` 放入弹层内容**（尤其是位于初始关闭的 `Dialog`/`Drawer` 内时，默认 `PopoverContainer` 槽位尚未挂载，直接挂 `children` 最稳）；
 * - **设计态展开**：`designOpen` 默认 `true`（仅 IDE 设计态生效），方便直接在画布中编辑弹层内部组件；
 * - **确认与关闭**：点击弹层底部确认按钮触发 `onConfirm`，`params[0]` 为 `{ value, close }`，返回 `false` 可阻止弹框自动关闭；
 * - **Page Context 能力**：配置 `alias` 后会发布 `context[alias]`，暴露 `onOpenPopover()` 与 `onHidePopover()` 方法。
 */
export interface PopoverInputProps {
  /** 编辑器节点内部标识，保留原有值即可 */
  id?: string;
  /** Page Context 别名（暴露 `{ onOpenPopover, onHidePopover }`） */
  alias?: string;
  /** 表单项标签文案 */
  displayName?: MessageValue<string>;
  /** 是否开启标签提示气泡，默认: false */
  labelTooltipEnabled?: ExpressionValue<boolean>;
  /** 标签提示文案 */
  labelTooltip?: MessageValue<string>;
  /** 标签宽度覆盖（为空时继承所属 Form 的 `labelWidth`） */
  labelWidth?: ExpressionValue<string>;
  /** 绑定的表单字段名（字面量字符串） */
  fieldName?: string;
  /** 是否必填，默认: false */
  required?: ExpressionValue<boolean>;
  /** 字段级校验规则 */
  rules?: FormValidationRule[];
  /** 是否包裹 Form.Item，默认: true */
  isNeedFormItem?: ExpressionValue<boolean>;
  /** 是否仅展示态，默认: false */
  displayOnly?: ExpressionValue<boolean>;
  /** 展示态渲染方式，默认: "formItem" */
  displayOnlyType?: ExpressionValue<"text" | "formItem">;
  /** 是否禁用，默认: false */
  disabled?: ExpressionValue<boolean>;
  /** 是否只读，默认: false */
  readOnly?: ExpressionValue<boolean>;
  /** 默认值（无默认值时直接省略或传 `""`，严禁传 `null`） */
  defaultValue?: ExpressionValue<string>;
  /** 输入框占位提示文本 */
  placeholder?: MessageValue<string>;
  /** 弹出框标题 */
  popoverTitle?: MessageValue<string>;
  /** 弹框底部确认按钮文案，默认: "确定" */
  confirmText?: MessageValue<string>;
  /** 是否禁用确认按钮，默认: false */
  confirmDisabled?: ExpressionValue<boolean>;
  /** 弹框弹出位置，默认: "bottomLeft" */
  placement?: ExpressionValue<PopoverInputPlacement>;
  /** 弹框宽度（CSS 宽度值，如 `"360px"`） */
  popoverWidth?: ExpressionValue<string>;
  /** IDE 设计态是否默认展开弹框以便编排内部组件，默认: true */
  designOpen?: boolean;
  visible?: ExpressionValue<boolean>;
  hidden?: ExpressionValue<boolean>;
  className?: ExpressionValue<string>;
  style?: ExpressionValue<StyleProps>;
  formItemClassName?: ExpressionValue<string>;
  formItemStyle?: StyleProps;
  /**
   * 交互事件：
   * - `onConfirm`: `params[0]` 为 `{ value, close }`；返回 `false` 可阻止关闭弹框
   * - `onOpenChange`: `params[0]` 为 `open: boolean`
   */
  events?: EventItem<"onConfirm" | "onOpenChange">[];
}

export const popoverInputPresets = {
  /** 标准弹出输入框 */
  standard: (
    fieldName: string,
    displayName: string,
    popoverTitle: string = "",
    popoverWidth: string = "360px"
  ): PopoverInputProps => ({
    fieldName,
    displayName,
    popoverTitle,
    popoverWidth,
    placement: "bottomLeft",
    placeholder: `请点击输入${displayName}`,
  }),
};
