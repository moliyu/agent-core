import { describe, it, expect, vi } from "vitest";
import { PageBridge } from "../src/bridge/page-bridge.js";
import { CdpTransport } from "../src/bridge/cdp-transport.js";
import { ProxyNetworkMonitor } from "../src/bridge/proxy-network-monitor.js";
import {
  StudioBridgeTransport,
  type StudioBridgeRpcInvoker,
} from "../src/bridge/studio-bridge-transport.js";
import type { BrowserSessionProvider } from "../src/bridge/page-transport.js";
import { launchBrowserTool } from "../src/tools/oasis-editor-tools.js";
import { WorkspaceContext } from "../src/workspace/context.js";

describe("PageTransport & StudioBridgeTransport", () => {
  it("CdpTransport delegates evaluate, navigate, dispatchClick and close to ICdpConnection", async () => {
    const send = vi.fn(async (method: string) => {
      if (method === "Runtime.evaluate") return { result: { type: "number", value: 42 } };
      return {};
    });
    const close = vi.fn();
    const conn = { send, on: vi.fn(() => () => {}), close };

    const transport = new CdpTransport(conn, "https://ide.example.com/", "tab-1");
    const bridge = new PageBridge(transport);

    expect(bridge.targetId).toBe("tab-1");
    expect(bridge.targetUrl).toBe("https://ide.example.com/");
    expect(await bridge.evaluate<number>("21 * 2")).toBe(42);
    await bridge.navigate("https://ide.example.com/canvas");
    expect(send).toHaveBeenCalledWith("Page.navigate", {
      url: "https://ide.example.com/canvas",
    });

    await bridge.dispatchClick(100, 200);
    expect(send).toHaveBeenCalledWith("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: 100,
      y: 200,
      button: "left",
      clickCount: 1,
    });
    expect(send).toHaveBeenCalledWith("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: 100,
      y: 200,
      button: "left",
      clickCount: 1,
    });

    bridge.close();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("StudioBridgeTransport routes eval, navigate, reload, dispatchClick via RPC and keeps close safe", async () => {
    const callSlot = vi.fn(async (_slotId: string, method: string, params?: any) => {
      if (method === "eval") return { ok: true, expr: params.expression };
      return { ok: true };
    });
    const activateSlot = vi.fn();
    const invoker: StudioBridgeRpcInvoker = {
      callSlot,
      activateSlot,
      getSlotInfo: () => ({ url: "http://ide.localhost:3801/pages", connected: true }),
    };

    const monitor = new ProxyNetworkMonitor();
    const transport = new StudioBridgeTransport(invoker, "ide", monitor);
    const bridge = new PageBridge(transport);

    expect(bridge.targetId).toBe("ide");
    expect(bridge.targetUrl).toBe("http://ide.localhost:3801/pages");

    const res = await bridge.evaluate("window.title");
    expect(res).toEqual({ ok: true, expr: "window.title" });

    await bridge.navigate("http://ide.localhost:3801/home");
    expect(callSlot).toHaveBeenCalledWith(
      "ide",
      "navigate",
      { url: "http://ide.localhost:3801/home" },
      5000
    );

    await bridge.dispatchClick(50, 80);
    expect(callSlot).toHaveBeenCalledWith("ide", "dispatchClick", { x: 50, y: 80 }, 5000);

    await bridge.activate();
    expect(activateSlot).toHaveBeenCalledWith("ide");

    // close() should be a safe no-op on persistent Studio bridge
    expect(() => bridge.connection.close()).not.toThrow();
  });

  it("ProxyNetworkMonitor records, filters, evicts and returns response bodies", async () => {
    const monitor = new ProxyNetworkMonitor(2);
    const id1 = monitor.recordRequest({
      url: "https://sit.example.com/admin/api/users",
      method: "GET",
    });
    monitor.recordResponse(id1, { status: 200, responseBody: '{"ok":true}' });

    const id2 = monitor.recordRequest({
      url: "https://sit.example.com/admin/api/pages",
      method: "POST",
      postData: '{"name":"demo"}',
    });
    monitor.recordResponse(id2, { status: 201, responseBody: '{"id":"p-1"}' });

    const id3 = monitor.recordRequest({
      url: "https://sit.example.com/admin/api/menus",
      method: "POST",
    });
    monitor.recordFailure(id3, "ECONNRESET");

    // id1 evicted because maxEntries=2
    const all = monitor.listEntries({ limit: 10 });
    expect(all.length).toBe(2);
    expect(all[0].requestId).toBe(id3);
    expect(all[0].failed).toBe(true);
    expect(all[1].requestId).toBe(id2);
    expect(all[1].hasPostData).toBe(true);

    const detail = await monitor.getEntryDetail(id2);
    expect(detail.responseBody).toBe('{"id":"p-1"}');
    expect(detail.postData).toBe('{"name":"demo"}');

    await expect(monitor.getEntryDetail(id1)).rejects.toThrow(/未找到/);
    monitor.clear();
    expect(monitor.listEntries()).toHaveLength(0);
  });

  it("launch_browser uses Studio BrowserSessionProvider instead of launching Chrome", async () => {
    const openTab = vi.fn(async (url: string, opts?: any) => ({
      id: `studio-${opts?.slot || "ide"}`,
      title: "Studio IDE",
      url,
      isPreview: opts?.slot === "app",
    }));
    const activateTab = vi.fn(async () => {});
    const listTabs = vi.fn(async () => [
      { id: "studio-ide", title: "Studio IDE", url: "http://127.0.0.1:5173", isPreview: false },
    ]);

    const provider: BrowserSessionProvider = {
      kind: "studio",
      openTab,
      activateTab,
      listTabs,
      connectTab: vi.fn(),
    };

    const res = await launchBrowserTool.execute(
      null as any,
      { url: "http://127.0.0.1:5173", newTab: false },
      { workspace: WorkspaceContext.findAndLoad(), sessionProvider: provider }
    );

    expect(res.status).toBe("studio_embedded");
    expect(res.slot).toBe("ide");
    expect(openTab).toHaveBeenCalledWith("http://127.0.0.1:5173", {
      slot: "ide",
      newTab: false,
    });
    expect(activateTab).toHaveBeenCalledWith("studio-ide");
  });
});
