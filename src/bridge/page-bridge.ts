import type { ICdpConnection } from "../cdp/cdp-client.js";
import { CdpTransport } from "./cdp-transport.js";
import type { INetworkMonitor, PageTransport } from "./page-transport.js";

export interface EvaluateOptions {
  timeoutMs?: number;
  awaitPromise?: boolean;
  returnByValue?: boolean;
}

export interface PageFetchOptions {
  url: string;
  method?: "GET" | "POST" | "PUT" | "DELETE" | "PATCH";
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
}

export interface PageFetchResult {
  ok: boolean;
  status: number;
  statusText: string;
  url: string;
  headers: Record<string, string>;
  data: unknown;
  truncated?: boolean;
}

const MAX_FETCH_TEXT_CHARS = 30000;

function isPageTransport(value: ICdpConnection | PageTransport): value is PageTransport {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    typeof (value as PageTransport).evaluate === "function" &&
    typeof (value as PageTransport).getNetworkMonitor === "function"
  );
}

function createTransportConnectionShim(transport: PageTransport): ICdpConnection {
  return {
    send: async <T = any>(method: string, params?: Record<string, any>): Promise<T> => {
      if (method === "Page.navigate" && typeof params?.url === "string") {
        await transport.navigate(params.url);
        return {} as T;
      }
      if (method === "Page.reload") {
        await transport.reload(Boolean(params?.ignoreCache));
        return {} as T;
      }
      if (method === "Page.bringToFront") {
        await transport.activate();
        return {} as T;
      }
      if (method === "Input.dispatchMouseEvent" && params?.type === "mousePressed") {
        if (typeof params.x === "number" && typeof params.y === "number") {
          await transport.dispatchClick(params.x, params.y);
        }
        return {} as T;
      }
      if (method === "Input.dispatchMouseEvent" && params?.type === "mouseReleased") {
        return {} as T;
      }
      throw new Error(`当前传输层 (${transport.kind}) 不支持直接调用 CDP 方法: ${method}`);
    },
    on: () => () => {},
    close: () => {
      transport.close();
    },
  };
}

export class PageBridge {
  public readonly transport: PageTransport;
  public readonly connection: ICdpConnection;
  public readonly networkMonitor: INetworkMonitor;
  private readonly _targetUrl?: string;
  private readonly _targetId?: string;

  constructor(
    connectionOrTransport: ICdpConnection | PageTransport,
    targetUrl?: string,
    targetId?: string
  ) {
    if (isPageTransport(connectionOrTransport)) {
      this.transport = connectionOrTransport;
      this.connection =
        connectionOrTransport instanceof CdpTransport
          ? connectionOrTransport.connection
          : createTransportConnectionShim(connectionOrTransport);
      this._targetUrl = targetUrl;
      this._targetId = targetId;
    } else {
      const cdpTransport = new CdpTransport(connectionOrTransport, targetUrl, targetId);
      this.transport = cdpTransport;
      this.connection = connectionOrTransport;
      this._targetUrl = targetUrl;
      this._targetId = targetId;
    }
    this.networkMonitor = this.transport.getNetworkMonitor();
  }

  public get targetUrl(): string | undefined {
    return this.transport.targetUrl ?? this._targetUrl;
  }

  public get targetId(): string | undefined {
    return this.transport.targetId ?? this._targetId;
  }

  /**
   * 启用必要的传输域（CDP 为 Runtime/Page/Network；Studio Bridge 为代理网络监控）
   */
  public async init(): Promise<void> {
    await this.transport.init();
  }

  /**
   * 将当前标签页切换到前台激活状态
   */
  public async activate(): Promise<void> {
    await this.transport.activate();
  }

  /**
   * 在目标页面的主执行上下文中执行原生 JavaScript 表达式
   */
  public async evaluate<T = any>(expression: string, options: EvaluateOptions = {}): Promise<T> {
    return this.transport.evaluate<T>(expression, options);
  }

  /**
   * 安全调用挂载在页面 window 上的某个方法
   */
  public async callWindowMethod<T = any>(
    methodPath: string,
    args: any[] = [],
    options: EvaluateOptions = {}
  ): Promise<T> {
    const serializedArgs = JSON.stringify(args);
    const expression = `
      (async function() {
        const parts = ${JSON.stringify(methodPath)}.split('.');
        let curr = window;
        let parent = window;
        for (let i = 0; i < parts.length; i++) {
          parent = curr;
          curr = curr[parts[i]];
          if (curr === undefined || curr === null) {
            throw new Error("方法路径未找到: window." + parts.slice(0, i + 1).join('.'));
          }
        }
        if (typeof curr !== 'function') {
          throw new Error("目标不是函数: window." + ${JSON.stringify(methodPath)});
        }
        return await curr.apply(parent, ${serializedArgs});
      })()
    `;

    return this.evaluate<T>(expression, options);
  }

  /**
   * 等待页面上的某个条件为真（例如等待 window.myApp 初始化完成）
   */
  public async waitForFunction(
    predicateExpression: string,
    options: { timeoutMs?: number; intervalMs?: number } = {}
  ): Promise<void> {
    const { timeoutMs = 10000, intervalMs = 200 } = options;
    const start = Date.now();

    while (Date.now() - start < timeoutMs) {
      try {
        const ok = await this.evaluate<boolean>(`Boolean(${predicateExpression})`, {
          timeoutMs: intervalMs * 2,
        });
        if (ok) return;
      } catch {
        // 等待中可能抛错，继续重试
      }
      await new Promise((r) => setTimeout(r, intervalMs));
    }

    throw new Error(`等待条件超时 (${timeoutMs}ms): ${predicateExpression}`);
  }

  /**
   * 刷新页面
   */
  public async reload(ignoreCache = false): Promise<void> {
    await this.transport.reload(ignoreCache);
  }

  /**
   * 导航到新地址
   */
  public async navigate(url: string): Promise<void> {
    await this.transport.navigate(url);
  }

  /**
   * 在指定坐标派发点击（CDP 走 Input.dispatchMouseEvent；Studio Bridge 走页面内 Pointer+Mouse+click）
   */
  public async dispatchClick(x: number, y: number): Promise<void> {
    await this.transport.dispatchClick(x, y);
  }

  /**
   * 关闭当前传输句柄
   */
  public close(): void {
    this.transport.close();
  }

  /**
   * 在当前页面上下文中发起 HTTP 请求（支持 GET / POST 等，自动携带页面 Cookie 与同源鉴权状态）
   */
  public async fetch(options: PageFetchOptions): Promise<PageFetchResult> {
    const method = (options.method || "GET").toUpperCase();
    const timeoutMs = options.timeoutMs ?? 15000;
    const headers: Record<string, string> = { ...(options.headers || {}) };

    let serializedBody: string | undefined;
    if (options.body !== undefined && options.body !== null && method !== "GET") {
      if (typeof options.body === "string") {
        serializedBody = options.body;
      } else {
        serializedBody = JSON.stringify(options.body);
        const hasContentType = Object.keys(headers).some(
          (k) => k.toLowerCase() === "content-type"
        );
        if (!hasContentType) {
          headers["Content-Type"] = "application/json";
        }
      }
    }

    const expression = `
      (async function() {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), ${timeoutMs});
        try {
          const resp = await fetch(${JSON.stringify(options.url)}, {
            method: ${JSON.stringify(method)},
            headers: ${JSON.stringify(headers)},
            ${serializedBody !== undefined ? `body: ${JSON.stringify(serializedBody)},` : ""}
            credentials: "include",
            signal: controller.signal
          });
          const respHeaders = {};
          resp.headers.forEach((v, k) => { respHeaders[k] = v; });
          const text = await resp.text();
          const contentType = (resp.headers.get("content-type") || "").toLowerCase();
          let data = text;
          let truncated = false;
          if (contentType.includes("application/json")) {
            try {
              data = JSON.parse(text);
            } catch {
              if (text.length > ${MAX_FETCH_TEXT_CHARS}) {
                data = text.slice(0, ${MAX_FETCH_TEXT_CHARS});
                truncated = true;
              }
            }
          } else if (text.length > ${MAX_FETCH_TEXT_CHARS}) {
            data = text.slice(0, ${MAX_FETCH_TEXT_CHARS});
            truncated = true;
          }
          return {
            ok: resp.ok,
            status: resp.status,
            statusText: resp.statusText,
            url: resp.url,
            headers: respHeaders,
            data,
            ...(truncated ? { truncated: true } : {})
          };
        } finally {
          clearTimeout(timer);
        }
      })()
    `;

    return this.evaluate<PageFetchResult>(expression, { timeoutMs: timeoutMs + 2000 });
  }
}
