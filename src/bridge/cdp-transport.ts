import type { ICdpConnection } from "../cdp/cdp-client.js";
import { NetworkMonitor } from "./network-monitor.js";
import type { EvaluateOptions } from "./page-bridge.js";
import type { INetworkMonitor, PageTransport } from "./page-transport.js";

export class CdpTransport implements PageTransport {
  public readonly kind = "cdp" as const;
  public readonly networkMonitor: NetworkMonitor;

  constructor(
    public readonly connection: ICdpConnection,
    public readonly targetUrl?: string,
    public readonly targetId?: string
  ) {
    this.networkMonitor = new NetworkMonitor(connection);
  }

  public async init(): Promise<void> {
    await this.connection.send("Runtime.enable");
    await this.connection.send("Page.enable");
    await this.networkMonitor.start();
  }

  public async activate(): Promise<void> {
    await this.connection.send("Page.bringToFront").catch(() => {});
  }

  public async evaluate<T = any>(
    expression: string,
    options: EvaluateOptions = {}
  ): Promise<T> {
    const { timeoutMs = 10000, awaitPromise = true, returnByValue = true } = options;

    const res = await this.connection.send<{
      result: {
        type: string;
        value?: any;
        description?: string;
        objectId?: string;
      };
      exceptionDetails?: {
        text: string;
        exception?: { description?: string; value?: any };
      };
    }>(
      "Runtime.evaluate",
      {
        expression,
        returnByValue,
        awaitPromise,
        timeout: timeoutMs,
      },
      timeoutMs + 2000
    );

    if (res.exceptionDetails) {
      const desc =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.exception?.value ||
        res.exceptionDetails.text;
      throw new Error(`页面脚本执行抛出异常: ${desc}`);
    }

    return res.result?.value;
  }

  public async reload(ignoreCache = false): Promise<void> {
    await this.connection.send("Page.reload", { ignoreCache });
  }

  public async navigate(url: string): Promise<void> {
    await this.connection.send("Page.navigate", { url });
  }

  public async dispatchClick(x: number, y: number): Promise<void> {
    await this.connection.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: "left",
      clickCount: 1,
    });
    await this.connection.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button: "left",
      clickCount: 1,
    });
  }

  public getNetworkMonitor(): INetworkMonitor {
    return this.networkMonitor;
  }

  public close(): void {
    this.connection.close();
  }
}
