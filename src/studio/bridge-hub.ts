import crypto from "node:crypto";
import type { WebSocket } from "ws";
import type { BrowserTabSummary } from "../bridge/cdp-tabs.js";
import { PageBridge } from "../bridge/page-bridge.js";
import type { BrowserSessionProvider } from "../bridge/page-transport.js";
import { ProxyNetworkMonitor } from "../bridge/proxy-network-monitor.js";
import {
  StudioBridgeRpcInvoker,
  StudioBridgeTransport,
} from "../bridge/studio-bridge-transport.js";
import type {
  PickedElementInfo,
  StudioSlotId,
  StudioSlotSnapshot,
} from "./types.js";

interface PendingRpc {
  resolve: (value: any) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
  slotId: string;
}

export interface StudioConsoleErrorEntry {
  message: string;
  source?: string;
  ts: number;
}

const MAX_CONSOLE_ERRORS_PER_SLOT = 20;

interface SlotRecord {
  slotId: StudioSlotId;
  token: string;
  targetUrl: string;
  proxyPort: number;
  ws: WebSocket | null;
  connected: boolean;
  currentUrl?: string;
  title?: string;
  bridgeReady: boolean;
  pickerActive: boolean;
  updatedAt: number;
  networkMonitor: ProxyNetworkMonitor;
  consoleErrors: StudioConsoleErrorEntry[];
}

export interface StudioBridgeHubCallbacks {
  onSlotStateChange?: (snapshots: StudioSlotSnapshot[]) => void;
  onActivateSlot?: (slotId: StudioSlotId) => void;
  onOpenSlotUrl?: (slotId: StudioSlotId, url: string) => Promise<void> | void;
  onElementPicked?: (slotId: StudioSlotId, element: PickedElementInfo) => void;
  onPickerStateChange?: (slotId: StudioSlotId, active: boolean, reason?: string) => void;
}

/**
 * 管理内嵌 iframe（IDE / App）的 studio-bridge.js WebSocket 连接、RPC 调度与 BrowserSessionProvider 实现
 */
export class StudioBridgeHub implements StudioBridgeRpcInvoker, BrowserSessionProvider {
  public readonly kind = "studio" as const;
  private slots = new Map<StudioSlotId, SlotRecord>();
  private pending = new Map<string, PendingRpc>();
  private connectWaiters = new Map<StudioSlotId, Set<() => void>>();
  private rpcSeq = 0;

  constructor(private readonly callbacks: StudioBridgeHubCallbacks = {}) {}

  public registerSlot(slotId: StudioSlotId, proxyPort: number, targetUrl = ""): string {
    const token = crypto.randomBytes(16).toString("hex");
    const existing = this.slots.get(slotId);
    const record: SlotRecord = {
      slotId,
      token,
      targetUrl,
      proxyPort,
      ws: existing?.ws ?? null,
      connected: existing?.connected ?? false,
      currentUrl: existing?.currentUrl,
      title: existing?.title,
      bridgeReady: existing?.bridgeReady ?? false,
      pickerActive: existing?.pickerActive ?? false,
      updatedAt: Date.now(),
      networkMonitor: existing?.networkMonitor ?? new ProxyNetworkMonitor(),
      consoleErrors: existing?.consoleErrors ?? [],
    };
    this.slots.set(slotId, record);
    return token;
  }

  public getSlotToken(slotId: StudioSlotId): string | undefined {
    return this.slots.get(slotId)?.token;
  }

  public getNetworkMonitor(slotId: StudioSlotId): ProxyNetworkMonitor {
    const slot = this.slots.get(slotId);
    if (!slot) {
      throw new Error(`未注册的 Studio 槽位: ${slotId}`);
    }
    return slot.networkMonitor;
  }

  public recordConsoleError(
    slotId: StudioSlotId,
    entry: { message: string; source?: string; ts?: number }
  ): void {
    const slot = this.slots.get(slotId);
    if (!slot) return;
    const message = String(entry.message || "").replace(/\s+/g, " ").trim();
    if (!message) return;
    slot.consoleErrors.push({
      message: message.length > 300 ? `${message.slice(0, 297)}...` : message,
      source: entry.source ? String(entry.source).slice(0, 120) : undefined,
      ts: typeof entry.ts === "number" ? entry.ts : Date.now(),
    });
    if (slot.consoleErrors.length > MAX_CONSOLE_ERRORS_PER_SLOT) {
      slot.consoleErrors.splice(0, slot.consoleErrors.length - MAX_CONSOLE_ERRORS_PER_SLOT);
    }
  }

  public getRecentConsoleErrors(
    slotId: StudioSlotId,
    limit = 3
  ): StudioConsoleErrorEntry[] {
    const slot = this.slots.get(slotId);
    if (!slot || limit <= 0) return [];
    return slot.consoleErrors.slice(-limit).map((e) => ({ ...e }));
  }

  public setSlotTargetUrl(slotId: StudioSlotId, targetUrl: string): void {
    const slot = this.slots.get(slotId);
    if (!slot) return;
    slot.targetUrl = targetUrl;
    slot.updatedAt = Date.now();
    this.notifyStateChange();
  }

  public validateSlotConnection(slotId: string, token: string): slotId is StudioSlotId {
    if (slotId !== "ide" && slotId !== "app") return false;
    const slot = this.slots.get(slotId);
    return Boolean(slot && slot.token === token);
  }

  public attachSocket(slotId: StudioSlotId, ws: WebSocket): void {
    const slot = this.slots.get(slotId);
    if (!slot) {
      ws.close();
      return;
    }

    // 若存在旧连接，先关闭旧连接（避免新连接被旧连接 close 事件误标离线）
    const prev = slot.ws;
    slot.ws = ws;
    slot.connected = true;
    slot.updatedAt = Date.now();
    if (prev && prev !== ws) {
      try {
        prev.close();
      } catch {
        // ignore
      }
    }

    ws.on("message", (raw) => {
      let msg: any;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }

      if (msg?.type === "state") {
        slot.currentUrl = typeof msg.url === "string" ? msg.url : slot.currentUrl;
        slot.title = typeof msg.title === "string" ? msg.title : slot.title;
        slot.bridgeReady = Boolean(msg.bridgeReady);
        slot.updatedAt = Date.now();
        this.notifyStateChange();
        return;
      }

      if (msg?.type === "console_error" && typeof msg.message === "string") {
        this.recordConsoleError(slotId, {
          message: msg.message,
          source: typeof msg.source === "string" ? msg.source : undefined,
          ts: typeof msg.ts === "number" ? msg.ts : Date.now(),
        });
        return;
      }

      if (msg?.type === "element_picked" && msg.element && typeof msg.element === "object") {
        slot.pickerActive = false;
        slot.updatedAt = Date.now();
        const rawEl = msg.element as Record<string, any>;
        const rectRaw = rawEl.rect && typeof rawEl.rect === "object" ? rawEl.rect : {};
        const element: PickedElementInfo = {
          slotId,
          ...(typeof rawEl.nodeId === "string" && rawEl.nodeId.trim()
            ? { nodeId: rawEl.nodeId.trim() }
            : {}),
          ...(typeof rawEl.componentName === "string" && rawEl.componentName.trim()
            ? { componentName: rawEl.componentName.trim() }
            : {}),
          tagName: typeof rawEl.tagName === "string" && rawEl.tagName.trim()
            ? rawEl.tagName.trim().toLowerCase()
            : "div",
          ...(typeof rawEl.text === "string" && rawEl.text.trim()
            ? { text: rawEl.text.trim().slice(0, 60) }
            : {}),
          selector: typeof rawEl.selector === "string" ? rawEl.selector.slice(0, 200) : "",
          ...(typeof rawEl.parentNodeId === "string" && rawEl.parentNodeId.trim()
            ? { parentNodeId: rawEl.parentNodeId.trim() }
            : {}),
          ...(typeof rawEl.parentComponentName === "string" && rawEl.parentComponentName.trim()
            ? { parentComponentName: rawEl.parentComponentName.trim() }
            : {}),
          rect: {
            x: Number.isFinite(Number(rectRaw.x)) ? Math.round(Number(rectRaw.x)) : 0,
            y: Number.isFinite(Number(rectRaw.y)) ? Math.round(Number(rectRaw.y)) : 0,
            width: Number.isFinite(Number(rectRaw.width)) ? Math.round(Number(rectRaw.width)) : 0,
            height: Number.isFinite(Number(rectRaw.height)) ? Math.round(Number(rectRaw.height)) : 0,
          },
          url: typeof rawEl.url === "string" ? rawEl.url : slot.currentUrl || slot.targetUrl || "",
          pickedAt: typeof rawEl.pickedAt === "number" ? rawEl.pickedAt : Date.now(),
        };
        this.callbacks.onElementPicked?.(slotId, element);
        this.callbacks.onPickerStateChange?.(slotId, false, "picked");
        this.notifyStateChange();
        return;
      }

      if (msg?.type === "picker_state") {
        const nextActive = Boolean(msg.active);
        const reason = typeof msg.reason === "string" ? msg.reason : undefined;
        slot.pickerActive = nextActive;
        slot.updatedAt = Date.now();
        this.callbacks.onPickerStateChange?.(slotId, nextActive, reason);
        this.notifyStateChange();
        return;
      }

      if (msg?.type === "rpc_result" && typeof msg.id === "string") {
        const req = this.pending.get(msg.id);
        if (!req) return;
        clearTimeout(req.timer);
        this.pending.delete(msg.id);
        if (msg.ok) {
          req.resolve(msg.value);
        } else {
          req.reject(new Error(`页面脚本执行抛出异常: ${msg.error || "未知错误"}`));
        }
      }
    });

    ws.on("close", () => {
      if (slot.ws !== ws) return;
      const wasPickerActive = slot.pickerActive;
      slot.ws = null;
      slot.connected = false;
      slot.bridgeReady = false;
      slot.pickerActive = false;
      slot.updatedAt = Date.now();
      this.rejectPendingForSlot(slotId, `Studio 内嵌页面 (${slotId}) 连接已断开`);
      if (wasPickerActive) {
        this.callbacks.onPickerStateChange?.(slotId, false, "disconnected");
      }
      this.notifyStateChange();
    });

    ws.on("error", () => {
      // handled by close
    });

    this.notifyStateChange();
    const waiters = this.connectWaiters.get(slotId);
    if (waiters && waiters.size > 0) {
      this.connectWaiters.delete(slotId);
      for (const resolve of waiters) {
        try {
          resolve();
        } catch {
          // ignore
        }
      }
    }
  }

  /**
   * 等待指定槽位的内嵌页面建立 studio-bridge.js WebSocket 连接（兼容冷启动或刚切环境时的 iframe 重载）。
   */
  public async waitForSlotConnected(
    slotId: StudioSlotId,
    timeoutMs = 12000
  ): Promise<boolean> {
    const slot = this.slots.get(slotId);
    if (!slot) return false;
    if (slot.ws && slot.ws.readyState === 1 && slot.connected) {
      return true;
    }
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const set = this.connectWaiters.get(slotId);
        if (set) {
          set.delete(onConnect);
          if (set.size === 0) this.connectWaiters.delete(slotId);
        }
        resolve(ok);
      };
      const onConnect = () => done(true);
      const timer = setTimeout(() => done(false), Math.max(200, timeoutMs));
      timer.unref?.();
      let set = this.connectWaiters.get(slotId);
      if (!set) {
        set = new Set();
        this.connectWaiters.set(slotId, set);
      }
      set.add(onConnect);
    });
  }

  public getSlotInfo(
    slotId: string
  ): { url?: string; title?: string; connected: boolean } | undefined {
    if (slotId !== "ide" && slotId !== "app") return undefined;
    const slot = this.slots.get(slotId);
    if (!slot) return undefined;
    return {
      url: slot.currentUrl || slot.targetUrl || undefined,
      title: slot.title,
      connected: slot.connected,
    };
  }

  public getSnapshots(): StudioSlotSnapshot[] {
    return Array.from(this.slots.values()).map((s) => ({
      slotId: s.slotId,
      targetUrl: s.targetUrl,
      proxyPort: s.proxyPort,
      connected: s.connected,
      currentUrl: s.currentUrl,
      title: s.title,
      bridgeReady: s.bridgeReady,
      pickerActive: s.pickerActive,
      updatedAt: s.updatedAt,
    }));
  }

  public activateSlot(slotId: string): void {
    if (slotId === "ide" || slotId === "app") {
      this.callbacks.onActivateSlot?.(slotId);
    }
  }

  public async callSlot<T = any>(
    slotId: string,
    method:
      | "eval"
      | "navigate"
      | "reload"
      | "back"
      | "dispatchClick"
      | "studio_start_picker"
      | "studio_stop_picker",
    params: Record<string, unknown> = {},
    timeoutMs = 12000
  ): Promise<T> {
    const slot = this.slots.get(slotId as StudioSlotId);
    if (!slot || !slot.ws || slot.ws.readyState !== 1) {
      throw new Error(
        `Studio 内嵌视图 [${slotId}] 尚未建立 Bridge 连接。请确认右侧已加载对应页面（可检查顶部环境 URL 配置）。`
      );
    }

    const id = `rpc-${++this.rpcSeq}-${Date.now()}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Studio Bridge RPC [${slotId}.${method}] 执行超时 (${timeoutMs}ms)`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer, slotId });
      try {
        slot.ws!.send(JSON.stringify({ type: "rpc", id, method, params }));
      } catch (err: any) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error(`发送 Studio Bridge RPC 失败: ${err?.message || err}`));
      }
    });
  }

  public createPageBridge(slotId: StudioSlotId): PageBridge {
    const slot = this.slots.get(slotId);
    if (!slot) {
      throw new Error(`未找到 Studio 槽位: ${slotId}`);
    }
    const transport = new StudioBridgeTransport(this, slotId, slot.networkMonitor);
    return new PageBridge(transport, slot.currentUrl || slot.targetUrl, `studio-${slotId}`);
  }

  // --- BrowserSessionProvider ---

  public async listTabs(): Promise<BrowserTabSummary[]> {
    const tabs: BrowserTabSummary[] = [];
    for (const slot of this.slots.values()) {
      const effectiveUrl = slot.currentUrl || slot.targetUrl || `http://${slot.slotId}.localhost:${slot.proxyPort}/`;
      tabs.push({
        id: `studio-${slot.slotId}`,
        title: slot.title || (slot.slotId === "ide" ? "Studio IDE" : "Studio App"),
        url: effectiveUrl,
        isPreview: slot.slotId === "app",
      });
    }
    return tabs;
  }

  public async openTab(
    url: string,
    options?: { slot?: "ide" | "app"; newTab?: boolean }
  ): Promise<BrowserTabSummary> {
    const slotId: StudioSlotId = options?.slot ?? (options?.newTab ? "app" : "ide");
    const slot = this.slots.get(slotId);
    if (!slot) {
      throw new Error(`未注册的 Studio 槽位: ${slotId}`);
    }
    if (url && url !== "about:blank") {
      await this.callbacks.onOpenSlotUrl?.(slotId, url);
    }
    this.callbacks.onActivateSlot?.(slotId);
    return {
      id: `studio-${slotId}`,
      title: slot.title || (slotId === "ide" ? "Studio IDE" : "Studio App"),
      url: slot.currentUrl || slot.targetUrl || url,
      isPreview: slotId === "app",
    };
  }

  public async connectTab(targetId: string): Promise<PageBridge> {
    const slotId = this.resolveSlotId(targetId);
    return this.createPageBridge(slotId);
  }

  public async activateTab(targetId: string): Promise<void> {
    const slotId = this.resolveSlotId(targetId);
    this.activateSlot(slotId);
  }

  public resolveSlotId(targetIdOrSlot?: string): StudioSlotId {
    if (!targetIdOrSlot) return "ide";
    if (targetIdOrSlot === "app" || targetIdOrSlot === "studio-app") return "app";
    return "ide";
  }

  public closeAll(): void {
    for (const req of this.pending.values()) {
      clearTimeout(req.timer);
      req.reject(new Error("Studio Server 已关闭"));
    }
    this.pending.clear();
    for (const slot of this.slots.values()) {
      try {
        slot.ws?.close();
      } catch {
        // ignore
      }
      slot.ws = null;
      slot.connected = false;
      slot.bridgeReady = false;
    }
  }

  private rejectPendingForSlot(slotId: string, reason: string): void {
    for (const [id, req] of this.pending.entries()) {
      if (req.slotId === slotId) {
        clearTimeout(req.timer);
        this.pending.delete(id);
        req.reject(new Error(reason));
      }
    }
  }

  private notifyStateChange(): void {
    this.callbacks.onSlotStateChange?.(this.getSnapshots());
  }
}
