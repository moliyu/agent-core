import type { EvaluateOptions } from "./page-bridge.js";
import type { INetworkMonitor, PageTransport } from "./page-transport.js";
import { ProxyNetworkMonitor } from "./proxy-network-monitor.js";

export interface StudioBridgeRpcInvoker {
  callSlot<T = any>(
    slotId: string,
    method: "eval" | "navigate" | "reload" | "back" | "dispatchClick",
    params?: Record<string, unknown>,
    timeoutMs?: number
  ): Promise<T>;
  getSlotInfo(slotId: string): { url?: string; title?: string; connected: boolean } | undefined;
  activateSlot(slotId: string): void;
}

/**
 * Studio 无 CDP 传输层：通过 studio-bridge.js WebSocket RPC 操控内嵌 iframe 页面
 */
export class StudioBridgeTransport implements PageTransport {
  public readonly kind = "studio-bridge" as const;
  private readonly networkMonitor: ProxyNetworkMonitor;

  constructor(
    private readonly invoker: StudioBridgeRpcInvoker,
    public readonly slotId: string,
    networkMonitor?: ProxyNetworkMonitor
  ) {
    this.networkMonitor = networkMonitor ?? new ProxyNetworkMonitor();
  }

  public get targetId(): string {
    return this.slotId;
  }

  public get targetUrl(): string | undefined {
    return this.invoker.getSlotInfo(this.slotId)?.url;
  }

  public async init(): Promise<void> {
    await this.networkMonitor.start();
  }

  public async activate(): Promise<void> {
    this.invoker.activateSlot(this.slotId);
  }

  public async evaluate<T = any>(
    expression: string,
    options: EvaluateOptions = {}
  ): Promise<T> {
    const { timeoutMs = 10000, awaitPromise = true } = options;
    return await this.invoker.callSlot<T>(
      this.slotId,
      "eval",
      { expression, awaitPromise, timeoutMs },
      timeoutMs + 2000
    );
  }

  public async reload(ignoreCache = false): Promise<void> {
    await this.invoker.callSlot(this.slotId, "reload", { ignoreCache }, 5000);
  }

  public async navigate(url: string): Promise<void> {
    await this.invoker.callSlot(this.slotId, "navigate", { url }, 5000);
  }

  public async dispatchClick(x: number, y: number): Promise<void> {
    await this.invoker.callSlot(this.slotId, "dispatchClick", { x, y }, 5000);
  }

  public getNetworkMonitor(): INetworkMonitor {
    return this.networkMonitor;
  }

  public close(): void {
    // Studio 内嵌 iframe 保持常驻 WebSocket 连接，不在此处断开
  }
}
