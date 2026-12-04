import type { EventItem, ExpressionValue, StyleProps } from "./types.js";

/**
 * EventPrediction 事件预测与历史行为联动分析组件
 *
 * @description
 * 左侧展示历史行为泳道分析，右侧展示未来事件概率时间轴，支持按日/周/月切换时间粒度并发布查询范围至 `context[alias]`（源码: `components/event-prediction/property.ts`）。
 *
 * @usageGuidelines
 * - `alias` 发布 `{ startDate, endDate, granularity, asOfDate, lanes }` 到 Page Context；
 * - 在 `onQueryRangeChange` 事件中读取 `params[0]` 调用外部查询并回填 `eventData`；
 * - `lanes` 可通过 `laneSource: "api"`（配合 `laneCatalogUrl`）或 `"static"`（配合 `laneCatalogData`）加载泳道目录。
 */
export interface EventPredictionProps {
  /** Page Context 别名，默认: "eventPrediction" */
  alias?: string;
  /** 左侧历史行为区标题，默认: "历史行为联动分析" */
  historyTitle?: ExpressionValue<string>;
  /** 右侧未来预测区标题，默认: "未来事件概率时间轴" */
  predictionTitle?: ExpressionValue<string>;
  /** 左侧历史区宽度（px 或 %），默认: "60%" */
  historyWidth?: ExpressionValue<string>;
  /** 业务基准日期（YYYY-MM-DD），留空取当天 */
  asOfDate?: ExpressionValue<string>;
  /** 是否处于加载中状态，默认: false */
  loading?: ExpressionValue<boolean>;
  /** 悬停节点是否自动展开详情，默认: true */
  hoverExpand?: ExpressionValue<boolean>;
  /** 单条泳道高度 px（最小 120），默认: 153 */
  laneHeight?: ExpressionValue<number>;
  /** 未来预测期数，默认: 3 */
  predictionPeriodCount?: ExpressionValue<number>;
  /** 按日粒度展示的历史天数，默认: 14 */
  historyDayCount?: ExpressionValue<number>;
  /** 按周粒度展示的历史周数，默认: 6 */
  historyWeekCount?: ExpressionValue<number>;
  /** 按月粒度展示的历史月数，默认: 3 */
  historyMonthCount?: ExpressionValue<number>;
  /** 泳道目录来源，默认: "api" */
  laneSource?: ExpressionValue<"api" | "static">;
  /** 泳道目录接口 URL（laneSource="api" 时生效） */
  laneCatalogUrl?: ExpressionValue<string>;
  /** 静态泳道目录数据（laneSource="static" 时生效） */
  laneCatalogData?: ExpressionValue<Array<Record<string, unknown>>>;
  /** 已配置的泳道列表 */
  lanes?: ExpressionValue<Array<Record<string, unknown>>>;
  /** 事件与预测方案数据列表 */
  eventData?: ExpressionValue<Array<Record<string, unknown>>>;
  visible?: ExpressionValue<boolean>;
  hidden?: ExpressionValue<boolean>;
  className?: ExpressionValue<string>;
  style?: ExpressionValue<StyleProps>;
  /**
   * 交互事件：
   * - `onEventClick`: `params` 为 `[event, plan]`
   * - `onPredictionRouteClick`: `params` 为 `[plan]`
   * - `onQueryRangeChange`: `params[0]` 为 `{ startDate, endDate, granularity, asOfDate }`
   */
  events?: EventItem<"onEventClick" | "onPredictionRouteClick" | "onQueryRangeChange">[];
}
