import type { BrowserTabSummary } from "./cdp-tabs.js";
import type {
  NetworkDetailResult,
  NetworkListOptions,
} from "./network-monitor.js";
import type { EvaluateOptions, PageBridge } from "./page-bridge.js";

export interface NetworkListEntry {
  requestId: string;
  method: string;
  url: string;
  resourceType: string;
  status?: number;
  finished: boolean;
  failed?: boolean;
  errorText?: string;
  durationMs?: number;
  hasPostData: boolean;
  timestamp: string;
}

export interface INetworkMonitor {
  start(): Promise<void>;
  stop(): void;
  clear(): void;
  listEntries(options?: NetworkListOptions): NetworkListEntry[];
  getEntryDetail(requestId: string): Promise<NetworkDetailResult>;
}

export interface PageTransport {
  readonly kind: "cdp" | "studio-bridge";
  readonly targetId?: string;
  readonly targetUrl?: string;

  init(): Promise<void>;
  activate(): Promise<void>;
  evaluate<T = any>(expression: string, options?: EvaluateOptions): Promise<T>;
  reload(ignoreCache?: boolean): Promise<void>;
  navigate(url: string): Promise<void>;
  dispatchClick(x: number, y: number): Promise<void>;
  getNetworkMonitor(): INetworkMonitor;
  close(): void;
}

export interface BrowserSessionProvider {
  readonly kind: "cdp" | "studio";
  listTabs(): Promise<BrowserTabSummary[]>;
  openTab(
    url: string,
    options?: { slot?: "ide" | "app"; newTab?: boolean }
  ): Promise<BrowserTabSummary>;
  connectTab(targetId: string): Promise<PageBridge>;
  activateTab(targetId: string): Promise<void>;
}

let activeBrowserSessionProvider: BrowserSessionProvider | null = null;

export function setActiveBrowserSessionProvider(
  provider: BrowserSessionProvider | null
): void {
  activeBrowserSessionProvider = provider;
}

export function getActiveBrowserSessionProvider(): BrowserSessionProvider | null {
  return activeBrowserSessionProvider;
}
