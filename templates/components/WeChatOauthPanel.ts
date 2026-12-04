import type { ExpressionValue, StyleProps } from "./types.js";

/**
 * WeChatOauthPanel 微信公众号授权提示插槽容器
 *
 * @description
 * `WeChatLogin` 在公众号 OAuth 授权模式下的自定义提示内容容器（`isCanvas: true`），内部可自由放置文案、图标或加载指示器（源码: `components/wechat/WeChatOauthPanel.tsx`）。
 */
export interface WeChatOauthPanelProps {
  visible?: ExpressionValue<boolean>;
  hidden?: ExpressionValue<boolean>;
  className?: ExpressionValue<string>;
  style?: ExpressionValue<StyleProps>;
}
