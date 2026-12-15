import type {
  NetworkDetailResult,
  NetworkListOptions,
  NetworkRequestEntry,
} from "./network-monitor.js";
import type { INetworkMonitor, NetworkListEntry } from "./page-transport.js";

const MAX_RESPONSE_BODY_CHARS = 20000;

interface StoredProxyEntry extends NetworkRequestEntry {
  responseBody?: string;
  base64Encoded?: boolean;
  bodyTruncated?: boolean;
}

/**
 * 反向代理层网络抓包缓冲器（Studio 无 CDP 模式下替代 CDP NetworkMonitor）
 */
export class ProxyNetworkMonitor implements INetworkMonitor {
  private entries = new Map<string, StoredProxyEntry>();
  private order: string[] = [];
  private seq = 0;

  constructor(private readonly maxEntries = 200) {}

  public async start(): Promise<void> {
    // 代理层抓包随代理服务常驻，无需额外握手
  }

  public stop(): void {
    // no-op
  }

  public clear(): void {
    this.entries.clear();
    this.order = [];
  }

  public nextRequestId(prefix = "proxy"): string {
    this.seq += 1;
    return `${prefix}-${Date.now()}-${this.seq}`;
  }

  public recordRequest(params: {
    requestId?: string;
    url: string;
    method: string;
    resourceType?: string;
    requestHeaders?: Record<string, string>;
    postData?: string;
  }): string {
    const requestId = params.requestId || this.nextRequestId();
    const entry: StoredProxyEntry = {
      requestId,
      url: params.url,
      method: (params.method || "GET").toUpperCase(),
      resourceType: params.resourceType || "Fetch",
      timestamp: Date.now(),
      finished: false,
      requestHeaders: params.requestHeaders,
      postData: params.postData,
    };

    if (!this.entries.has(requestId)) {
      this.order.push(requestId);
    }
    this.entries.set(requestId, entry);
    this.evictIfNeeded();
    return requestId;
  }

  public recordResponse(
    requestId: string,
    params: {
      status?: number;
      statusText?: string;
      mimeType?: string;
      responseHeaders?: Record<string, string>;
      responseBody?: string;
      base64Encoded?: boolean;
      encodedDataLength?: number;
    }
  ): void {
    const entry = this.entries.get(requestId);
    if (!entry) return;

    entry.status = params.status;
    entry.statusText = params.statusText;
    entry.mimeType = params.mimeType;
    entry.responseHeaders = params.responseHeaders;
    entry.encodedDataLength = params.encodedDataLength;
    entry.finished = true;
    entry.durationMs = Date.now() - entry.timestamp;

    if (typeof params.responseBody === "string") {
      if (params.responseBody.length > MAX_RESPONSE_BODY_CHARS) {
        entry.responseBody = params.responseBody.slice(0, MAX_RESPONSE_BODY_CHARS);
        entry.bodyTruncated = true;
      } else {
        entry.responseBody = params.responseBody;
      }
      entry.base64Encoded = Boolean(params.base64Encoded);
    }
  }

  public recordFailure(requestId: string, errorText: string): void {
    const entry = this.entries.get(requestId);
    if (!entry) return;

    entry.finished = true;
    entry.failed = true;
    entry.errorText = errorText;
    entry.durationMs = Date.now() - entry.timestamp;
  }

  public listEntries(options: NetworkListOptions = {}): NetworkListEntry[] {
    const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
    const urlFilter = options.urlFilter?.toLowerCase();
    const methodFilter = options.method?.toUpperCase();

    const matched: StoredProxyEntry[] = [];
    for (let i = this.order.length - 1; i >= 0; i--) {
      const entry = this.entries.get(this.order[i]);
      if (!entry) continue;
      if (urlFilter && !entry.url.toLowerCase().includes(urlFilter)) continue;
      if (methodFilter && entry.method !== methodFilter) continue;
      matched.push(entry);
      if (matched.length >= limit) break;
    }

    return matched.map((e) => ({
      requestId: e.requestId,
      method: e.method,
      url: e.url,
      resourceType: e.resourceType,
      status: e.status,
      finished: e.finished,
      ...(e.failed ? { failed: true, errorText: e.errorText } : {}),
      ...(e.durationMs !== undefined ? { durationMs: e.durationMs } : {}),
      hasPostData: Boolean(e.postData),
      timestamp: new Date(e.timestamp).toISOString(),
    }));
  }

  public async getEntryDetail(requestId: string): Promise<NetworkDetailResult> {
    const entry = this.entries.get(requestId);
    if (!entry) {
      throw new Error(
        `未找到 requestId=${requestId} 的网络请求记录（可能已被环形缓冲区淘汰或尚未捕获）`
      );
    }

    return {
      requestId: entry.requestId,
      url: entry.url,
      method: entry.method,
      resourceType: entry.resourceType,
      timestamp: entry.timestamp,
      status: entry.status,
      statusText: entry.statusText,
      mimeType: entry.mimeType,
      durationMs: entry.durationMs,
      finished: entry.finished,
      failed: entry.failed,
      errorText: entry.errorText,
      postData: entry.postData,
      requestHeaders: entry.requestHeaders,
      responseHeaders: entry.responseHeaders,
      encodedDataLength: entry.encodedDataLength,
      responseBody: entry.responseBody,
      base64Encoded: entry.base64Encoded,
      bodyTruncated: entry.bodyTruncated,
    };
  }

  private evictIfNeeded(): void {
    while (this.order.length > this.maxEntries) {
      const oldestId = this.order.shift();
      if (oldestId) {
        this.entries.delete(oldestId);
      }
    }
  }
}
