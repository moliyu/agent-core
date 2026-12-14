import type { EventItem, ExpressionValue } from "./types.js";

/**
 * PageRoot 页面根节点组件
 *
 * @description
 * 作为整个页面的根节点（节点 ID 固定为 `"ROOT"`），承载页面级业务模块锚点（`bmName`）、
 * 作用域样式（`css`）、默认 BE 上下文、变更日志配置与页面加载生命周期事件（`events` -> `onLoad`）（源码: `ui-components-common/src/client/components/page-root/index.tsx`）。
 *
 * @usageGuidelines
 * - **不可插入/删除**：每个画布自带唯一的 `ROOT` 节点，只能通过 `apply_ui_tree({ rootProps: { ... } })` 或 `edit_ui_tree(action: "update", nodeId: "ROOT", ...)` 修改其属性；
 * - **业务模块锚点**：页面中有 `GridPlus` 或 BE 绑定 `Form` 时，应先将 `ROOT.bmName` 对齐到对应的 BM；
 * - **页面加载事件 `events` (`onLoad`)**：仅在 App 运行时（`host === 'App'`）页面挂载完成后触发一次，IDE 画布编辑态不会触发；常用于列表页发布跨页刷新别名，供详情页/子页保存关闭后自动刷新列表：
 *   ```json
 *   {
 *     "events": [
 *       {
 *         "trigger": "onLoad",
 *         "code": "pageAlias.publish('order.list.refresh', () => { context.orderGrid?.refreshGrid(); });"
 *       }
 *     ]
 *   }
 *   ```
 *   注意：`pageAlias.publish` 的回调务必使用箭头函数在调用时动态读取 `context.<gridAlias>`，避免提前捕获旧闭包；
 * - **作用域样式 `css`**：仅写页面内 CSS 规则文本（不支持 `JSExpression`），更新时注意保留已有规则；
 * - **异步任务与变更日志入口**：脚本中可调用 `context.asyncTask.openTaskList({ sourceBeName?, recordId? }, { onClose? })`、`context.asyncTask.openTaskProgress(taskId, { onClose?: (task?) => ... })`，以及 `context.auditTrail.openChangeLog({ beName, recordId, parentBeName?, dataset?, subtitle? }, { onClose? })`（业务模块均自动取 `ROOT.bmName`，`onClose` 均支持异步函数，其中 `openTaskProgress` 的 `onClose` 回传当前已查询到的任务详情）。
 */
export interface PageRootProps {
  /** 页面业务模块（BM）锚点，发布为 `context.meta.bmName` */
  bmName?: string;
  /** 页面作用域 CSS 声明源码（自动包裹在 `.unique-page-root-*` 下） */
  css?: string;
  /** 是否开启页面级脏表单状态追踪，默认: false */
  enableValidFormStatus?: boolean;
  /** 静态模拟数据字典（发布为 `context.mock`） */
  mock?: Record<string, string>;
  /** 是否开启实体变更日志入口，默认: false */
  enableChangeLog?: boolean;
  /** 页面默认父业务实体，发布为 `context.meta.parentBeName` */
  parentBeName?: string;
  /** 页面默认业务实体，发布为 `context.meta.beName` */
  beName?: string;
  /** 变更日志目标记录 ID */
  recordId?: ExpressionValue<string>;
  /** 变更日志数据集 */
  dataset?: ExpressionValue<string>;
  /** 变更日志抽屉副标题 */
  changeLogSubtitle?: ExpressionValue<string>;
  /**
   * 页面级生命周期事件列表（仅支持 `onLoad` 触发器；仅在 App 运行时 `host === 'App'` 生效，IDE 画布编辑态不会触发）。
   * 典型用法：在列表页发布跨页方法别名，如
   * `[{ trigger: "onLoad", code: "pageAlias.publish('order.list.refresh', () => { context.orderGrid?.refreshGrid(); });" }]`
   */
  events?: EventItem<"onLoad">[];
}
