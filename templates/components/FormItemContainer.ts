/**
 * FormItemContainer 表单字段区容器组件
 *
 * @description
 * Form 模板内置的等宽分栏容器（并非 `Form` 下唯一子容器）。其自身在属性系统中没有任何持久化可配置属性
 * （`propertyConfigs` 为空数组），运行时会自动读取最近父级 `Form` 的 `columns` 配置：
 * 当 `columns > 1` 时，直接子项会以 `display: grid; gridTemplateColumns: repeat(columns, minmax(0, 1fr))` 排版。
 *
 * @usageGuidelines
 * - **无持久化可配置属性**：props 必须为空对象 `{}`，**严禁**配置 `gap`、`style` 等属性；
 * - **⚠️ 多列无间距陷阱**：`FormItemContainer` 搭配 `Form.columns > 1` 时底层 CSS Grid 默认 `column-gap: 0`（左右两列控件会紧贴在一起）；
 * - **推荐做法（有间距的多列/弹窗表单）**：在 `Form`（`columns: "1"`）下直接放一个 **`Container`**（`display: "block"`, `flexRatio: 0`, `style: { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", columnGap: "16px", rowGap: "12px", width: "100%" }`），再把字段控件放入该 `Container`，即可同时获得等宽分栏与舒适的行列间距；
 * - 两条路径中的字段控件均处于同一 `FormContext` 中，自动继承 `Form.labelWidth` 并参与校验与提交。
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface FormItemContainerProps {}

export const formItemContainerPresets = {
  /** 标准空配置（唯一合法写法） */
  default: (): FormItemContainerProps => ({}),
};
