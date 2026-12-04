import type { EventItem, ExpressionValue, StyleProps } from "./types.js";

/**
 * WeChatLogin 微信扫码/公众号授权登录组件
 *
 * @description
 * 支持 PC 端微信扫码登录（`qr`）、微信客户端内公众号 OAuth 授权登录（`oauth`）及自动识别模式（`auto`）（源码: `components/wechat/index.tsx`）。
 */
export interface WeChatLoginProps {
  /** 登录模式，默认: "auto" */
  mode?: ExpressionValue<"auto" | "qr" | "oauth">;
  /** 站点名称 */
  siteName?: ExpressionValue<string>;
  /** 扫码登录认证提供方编码 */
  qrProviderCode?: ExpressionValue<string>;
  /** 公众号 OAuth 认证提供方编码 */
  oauthProviderCode?: ExpressionValue<string>;
  /** 登录成功后的回跳地址 */
  redirectUrl?: ExpressionValue<string>;
  /** 微信授权回调地址 */
  wechatRedirectUri?: ExpressionValue<string>;
  /** 微信二维码主题样式，默认: "black" */
  qrStyle?: ExpressionValue<"black" | "white">;
  /** 自定义二维码 iframe 样式表 URL */
  qrHref?: ExpressionValue<string>;
  visible?: ExpressionValue<boolean>;
  hidden?: ExpressionValue<boolean>;
  className?: ExpressionValue<string>;
  style?: ExpressionValue<StyleProps>;
  /** 登录生命周期事件 */
  events?: EventItem<"onSuccess" | "onCodeLoginBefore" | "onCodeLoginSuccess" | "onError">[];
}

export const weChatLoginPresets = {
  /** 自动适配扫码/公众号登录 */
  auto: (): WeChatLoginProps => ({
    mode: "auto",
    qrStyle: "black",
  }),
};
