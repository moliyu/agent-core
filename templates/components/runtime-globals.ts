/**
 * Oasis 变量/JS 编辑器左侧「函数/常量」全局运行时定义
 *
 * 对应源码：
 * - `oasis-tools/src/components/major-window/property-list/configurators/advanced/function-metadata/`
 * - `base/src/client/script/index.ts` (`RuntimeScriptType`)
 *
 * 在 `JSExpression`、`JSFunction`、事件 `code` 及 `ServiceData.customFunction` 中均可直接访问下列全局对象与函数。
 */

/** 轻提示消息级别 */
export type MessageLevel = "info" | "success" | "warning" | "error" | "loading";

/** 确认框配置参数（对应 Ant Design `ModalFuncProps` 核心字段） */
export interface ConfirmOptions {
  title?: string;
  content?: string;
  okText?: string;
  cancelText?: string;
  okButtonProps?: { loading?: boolean; disabled?: boolean; [key: string]: unknown };
  onOk?: () => void | Promise<void>;
  onCancel?: () => void;
  [key: string]: unknown;
}

/** 确认框 (`confirm`) */
export interface OasisConfirm {
  showConfirm: (options: ConfirmOptions) => void;
  closeConfirm: () => void;
  updateConfirm: (options: ConfirmOptions) => void;
}

/** 环境变量 (`env`) */
export interface OasisEnv {
  NEXT_PUBLIC_LOGIN_URL?: string;
  APP_CODE?: string;
  [key: string]: string | undefined;
}

/** Excel 导出列定义 */
export interface ExcelColumn {
  label: string;
  key: string;
  width?: number;
}

/** Excel 导出选项 */
export interface ExportExcelOptions {
  /** Excel 表头 */
  header: ExcelColumn[];
  /** Excel 表格数据 */
  data: unknown[];
  /** 导出的 Excel 文件名称 */
  filename?: string;
  /** 要合并的单元格 */
  merges?: string[];
  /** 是否自动调整列宽，为 false 时使用表头列宽 */
  autoWidth?: boolean;
}

/** Excel 工具 (`excel`) */
export interface OasisExcel {
  excelJsonToExcel: (options: ExportExcelOptions) => void;
}

/** 工作流运行时 (`flow`) */
export interface OasisFlow {
  flows: Record<string, unknown>;
  currentFlow: Record<string, unknown> | null;
  checkBeforeExecuteFlow: (deploymentId: string, modelId: string) => unknown;
  start: (deploymentId: string, modelId: string, params?: Record<string, unknown>) => Promise<unknown>;
  commit: (instanceId: string, nodeInstanceId: string, params?: Record<string, unknown>) => Promise<unknown>;
  rollback: (instanceId: string, nodeInstanceId: string, params?: Record<string, unknown>) => Promise<unknown>;
  terminate: (instanceId: string, params?: Record<string, unknown>) => Promise<unknown>;
  retry: (instanceId: string, nodeInstanceId: string, params?: Record<string, unknown>) => Promise<unknown>;
  syncStartByDefId: (definitionId: string, params?: Record<string, unknown>) => Promise<unknown>;
  syncStart: (deploymentId: string, modelId: string, params?: Record<string, unknown>) => Promise<unknown>;
  syncCommit: (instanceId: string, nodeInstanceId: string, params?: Record<string, unknown>) => Promise<unknown>;
  syncRollback: (instanceId: string, nodeInstanceId: string, params?: Record<string, unknown>) => Promise<unknown>;
  syncTerminate: (instanceId: string, params?: Record<string, unknown>) => Promise<unknown>;
  syncRetry: (instanceId: string, nodeInstanceId: string, params?: Record<string, unknown>) => Promise<unknown>;
}

/** 工具包 (`lib`) */
export interface OasisLib {
  lodash: unknown;
  dayjs: unknown;
  downloadFile?: (fileId: string, fileName?: string) => void;
}

/** 国际化 (`locale`) */
export interface OasisLocale {
  /** 当前语言编码，2.10+ 标准为 `zh-CN` / `en` / `zh-TW`（旧环境或历史数据可能使用 `ZHS` / `ENG`，转换值查询做等值匹配需注意对齐） */
  current: string;
  /** 可选语言列表 */
  languages: Array<{ value: string; label: string }>;
  /** 切换语言 */
  change: (language: string) => Promise<void>;
  /** 读取多语言文案 */
  get?: (key: string) => string;
}

/** 动作执行 (`action`) */
export interface OasisAction {
  exec: (request: {
    actionCode: string;
    input?: Record<string, unknown>;
    [key: string]: unknown;
  }) => Promise<unknown>;
}

/** 网络请求参数 (`request`) */
export interface OasisRequestOptions {
  /** 请求路径（Oasis 业务接口省略 `/api` 前缀，如 `/com/{bm}/{be}/searchList`） */
  url: string;
  method?: "GET" | "POST" | "PUT" | "DELETE" | "PATCH" | string;
  params?: Record<string, unknown>;
  body?: unknown;
  headers?: Record<string, string>;
  [key: string]: unknown;
}

/** 网络请求 (`request`) */
export type OasisRequest = <T = any>(options: OasisRequestOptions) => Promise<T>;

/** 流式请求 (`streamRequest`) */
export interface OasisStreamRequest {
  loading: boolean;
  abort: () => void;
  get: (
    options: { url: string; params?: Record<string, unknown>; [key: string]: unknown },
    callbacks?: { onReceived?: (params: unknown) => void; [key: string]: unknown },
  ) => Promise<unknown>;
  post: (
    options: { url: string; body?: unknown; [key: string]: unknown },
    callbacks?: { onReceived?: (params: unknown) => void; [key: string]: unknown },
  ) => Promise<unknown>;
}

/** 提示消息 (`sendMessage`) */
export type OasisSendMessage = (content: string, level?: MessageLevel) => void;

/** 用户职位信息 */
export interface OasisUserPosition {
  positionId: string;
  positionName: string;
  buId: string;
  buName: string;
  buCode: string;
  characterId: string;
}

/** 登录用户信息 (`user`) */
export interface OasisUser {
  id: string;
  name: string;
  permissions: string[];
  roles: string[];
  language: string;
  avatar?: string | null;
  positions?: {
    primaryPosition?: OasisUserPosition;
    currentPosition?: OasisUserPosition;
    positions?: OasisUserPosition[];
  };
}

/** 站点资源项 */
export interface OasisSiteResource {
  contentType: string;
  fileId?: string;
  textContent?: string;
}

/** 站点配置 (`siteConfig`) */
export interface OasisSiteConfig {
  tenantId: string;
  siteId: string;
  name: string;
  siteName: string;
  sitePath: string;
  siteCookieDomain: string;
  characterType: string;
  siteEnable: string;
  resources: Partial<
    Record<
      | "LoginLogo"
      | "LoginBackground"
      | "LoginBrandContent"
      | "LoginBrandBackground"
      | "Copyright"
      | "CommonLogo"
      | "HeaderLogo"
      | "FooterLogo"
      | "MenuLogoExpanded"
      | "MenuLogoCollapsed"
      | "Favicon",
      OasisSiteResource
    >
  >;
}

/** 内置路由跳转 (`router`) */
export interface OasisRouter {
  /**
   * 跳转路由，添加到历史记录中
   * @param href 目标路径及查询参数
   * @param newTab 为 `true` 时在浏览器新标签页打开；默认 `false` 沿用 App 内部页签导航
   */
  push: (href: string, newTab?: boolean) => void;
  /** 跳转路由，替换当前历史记录 */
  replace: (href: string) => void;
  /** 回退 */
  back: () => void;
  /** 移除当前路由（关闭当前 App 页签，常与 `pageAlias.invoke(...)` 配合用于详情页提交后关闭并返回列表） */
  remove: () => void;
  /** 当前 URL 的查询参数 */
  searchParams: URLSearchParams;
  /** 当前 URL 的路径名（如 `/test/current`） */
  location: string;
  /** 根据查询参数构建完整 URL */
  buildUrl: (
    pathname: string,
    params: Record<string, unknown>,
    oriParams?: URLSearchParams,
    mergeStrategy?: "append" | "override",
  ) => string;
}

/** 浏览器原生路由跳转 (`nativeRouter`) */
export interface OasisNativeRouter {
  back: () => void;
  forward: () => void;
  refresh: () => void;
  push: (url: string) => void;
  replace: (url: string) => void;
  prefetch: (url: string) => void;
}

/** 页签管理 (`pageTag`) */
export interface OasisPageTag {
  /** 更新页签标题 */
  updateTitle: (title: string, path?: string) => void;
}

/** 跨页方法别名执行时机：默认 `onActivate`（目标页签切回可见时执行），可选 `immediate`（后台立即执行） */
export type PageAliasTiming = "onActivate" | "immediate";

/** 跨页方法别名本地多实例目标策略：`all`（默认，广播全部存活页签）| `latest`（仅最新注册页签） */
export type PageAliasTarget = "all" | "latest";

/** 跨页方法别名跨窗口范围：`all`（默认，当前 SPA + 按站点与应用隔离的同源 BroadcastChannel）| `local`（仅当前 SPA） */
export type PageAliasScope = "all" | "local";

/** 跨页方法别名调用元信息（作为 handler 第二参数传入） */
export interface PageAliasInvokeMeta {
  alias: string;
  fromPageId?: string;
  fromPath?: string;
  crossWindow: boolean;
  timing: PageAliasTiming;
}

/** 跨页方法别名处理函数（务必使用箭头函数在调用时动态读取 `context.<alias>`，避免捕获旧闭包） */
export type PageAliasHandler<TPayload = unknown, TResult = unknown> = (
  payload?: TPayload,
  meta?: PageAliasInvokeMeta,
) => TResult | Promise<TResult>;

/** `pageAlias.publish` 配置项 */
export interface PageAliasPublishOptions {
  /**
   * 目标页处于后台失活缓存态时的默认执行时机：
   * - `"onActivate"`（默认）：切回该页签且文档可见时执行
   * - `"immediate"`：在后台立即执行
   */
  timing?: PageAliasTiming;
  /** 延迟执行模式下，同一页签同一别名多次被调用时是否合并为最后一次 payload（默认 `true`） */
  coalesce?: boolean;
}

/** `pageAlias.invoke` 配置项 */
export interface PageAliasInvokeOptions {
  /** 覆盖发布端声明的执行时机 */
  timing?: PageAliasTiming;
  /** 本地命中多个存活页签时的目标策略：`"all"`（默认）| `"latest"`（仅最新注册页签） */
  target?: PageAliasTarget;
  /** 跨窗口透传范围：`"all"`（默认，当前 SPA + 同源 `BroadcastChannel`）| `"local"`（仅当前 SPA） */
  scope?: PageAliasScope;
}

/** `pageAlias.invoke` 单个本地目标执行明细 */
export interface PageAliasInvokeItemResult<T = unknown> {
  pageId: string;
  pageFullPath: string;
  status: "fulfilled" | "deferred" | "rejected";
  value?: T;
  error?: unknown;
}

/** `pageAlias.invoke` 聚合返回结果 */
export interface PageAliasInvokeResult<T = unknown> {
  /** 至少命中一个本地目标（立即执行成功或成功入队），或成功广播到同源其他窗口 */
  ok: boolean;
  /** 当前 SPA 内命中的存活注册数 */
  matchedCount: number;
  /** 当前 SPA 内立即执行并成功的数量 */
  invokedCount: number;
  /** 当前 SPA 内已排入 `onActivate` 待执行队列的数量 */
  deferredCount: number;
  /** 是否已向同源其他浏览器窗口/iframe 广播 */
  broadcasted: boolean;
  /** 便捷返回值：首个立即执行成功目标的返回值 */
  value?: T;
  /** 当前 SPA 内每个命中目标的执行明细 */
  results: PageAliasInvokeItemResult<T>[];
  /** 未命中或当前宿主不支持（如 IDE 画布态）时的原因码 */
  reason?: "not_found" | "not_supported";
}

/**
 * 跨页面脚本方法别名 (`pageAlias`)
 *
 * - 自动绑定当前页面 `pageId`，页签卸载时自动注销并清空待执行队列；
 * - 同源跨窗口通过按 `siteId + appCode` 隔离的 `BroadcastChannel` 透传；
 * - IDE 画布态为安全空操作（`invoke` 返回 `{ ok: false, reason: "not_supported", ... }`），绝不抛异常。
 */
export interface OasisPageAlias {
  /** 发布方法为别名，自动绑定当前页面 `pageId`，页面卸载时自动注销；返回手动注销函数 */
  publish: <TPayload = unknown, TResult = unknown>(
    alias: string,
    handler: PageAliasHandler<TPayload, TResult>,
    options?: PageAliasPublishOptions,
  ) => () => void;
  /** 注销当前页面发布的指定别名；不传参数时注销当前页面发布的全部别名 */
  unpublish: (alias?: string) => void;
  /**
   * 调用已发布的别名方法（单 `payload` + 可选 `options`）。
   * 注意：在 `.then(res => { ... })` 等非 `async` 回调中请直接同步调用 `pageAlias.invoke(...)`，切勿误写 `await`。
   */
  invoke: <TPayload = unknown, TResult = unknown>(
    alias: string,
    payload?: TPayload,
    options?: PageAliasInvokeOptions,
  ) => Promise<PageAliasInvokeResult<TResult>>;
  /** 检查当前 SPA 内是否存在该别名的存活注册 */
  has: (alias: string) => boolean;
  /** 列出当前 SPA 内已注册的别名列表（便于排障） */
  list: () => string[];
}

/** 进度/发送弹窗控制器 (`packagingProgress` / `engineProgress` / `send`) */
export interface OasisDialogController<TParams = unknown> {
  show: (params?: TParams) => void;
  close: () => void;
}

/**
 * Oasis 代码编辑器左侧「函数/常量」全量全局作用域类型
 */
export interface OasisRuntimeGlobals {
  /** 确认框 */
  confirm: OasisConfirm;
  /** 环境变量 */
  env: OasisEnv;
  /** Excel 工具 */
  excel: OasisExcel;
  /** 流 */
  flow: OasisFlow;
  /** 工具包 (`lodash` / `dayjs` / `downloadFile`) */
  lib: OasisLib;
  /** 国际化 */
  locale: OasisLocale;
  /** 动作执行入口 */
  action: OasisAction;
  /** 网络请求 */
  request: OasisRequest;
  /** 流式请求 */
  streamRequest: OasisStreamRequest;
  /** 提示消息 */
  sendMessage: OasisSendMessage;
  /** 登录用户 */
  user: OasisUser;
  /** 站点配置 */
  siteConfig?: OasisSiteConfig;
  /** 内置路由跳转 */
  router: OasisRouter;
  /** 浏览器跳转（Next/原生路由） */
  nativeRouter: OasisNativeRouter;
  /** 页签管理 */
  pageTag: OasisPageTag;
  /** 跨页方法别名 */
  pageAlias: OasisPageAlias;
  /** 打包进度弹窗控制器 */
  packagingProgress: OasisDialogController;
  /** 引擎进度弹窗控制器 */
  engineProgress: OasisDialogController;
  /** 发送弹窗控制器 */
  send: OasisDialogController;
}
