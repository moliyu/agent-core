import { describe, it, expect, vi } from "vitest";
import {
  ensureIdeReady,
  openExistingPage,
  savePage,
  deletePage,
  parseMetadataVersionMismatch,
  waitForCanvasReveal,
  isFatalCdpError,
} from "../src/bridge/ide-actions.js";
import { PageBridge } from "../src/bridge/page-bridge.js";

function createMockPageBridge(handlers: {
  onSend?: (method: string, params?: any) => Promise<any>;
  onEvaluate: (expr: string) => Promise<any>;
  onWaitForFunction?: () => Promise<any>;
}) {
  return {
    connection: {
      send: vi.fn(async (method: string, params?: any) => {
        if (handlers.onSend) return handlers.onSend(method, params);
        return {};
      }),
    },
    evaluate: vi.fn(handlers.onEvaluate),
    waitForFunction: vi.fn(handlers.onWaitForFunction ?? (async () => true)),
  } as any;
}

describe("ensureIdeReady", () => {
  it("returns immediately when bridge is already available", async () => {
    const bridge = createMockPageBridge({
      onEvaluate: async () => ({
        href: "https://ide.example.com/designer",
        bridgeReady: true,
      }),
    });

    const res = await ensureIdeReady(bridge, {});
    expect(res).toEqual({
      navigated: false,
      loggedIn: false,
      bridgeReady: true,
      currentUrl: "https://ide.example.com/designer",
    });
    expect(bridge.connection.send).not.toHaveBeenCalled();
  });

  it("throws when on about:blank without editorUrl", async () => {
    const bridge = createMockPageBridge({
      onEvaluate: async () => ({
        href: "about:blank",
        bridgeReady: false,
      }),
    });

    await expect(ensureIdeReady(bridge, {})).rejects.toThrow(/editor\.url/);
  });

  it("throws when on login page without credentials", async () => {
    let callIdx = 0;
    const bridge = createMockPageBridge({
      onEvaluate: async () => {
        callIdx++;
        if (callIdx === 1) {
          return { href: "https://ide.example.com/login", bridgeReady: false };
        }
        if (callIdx === 2) {
          return true;
        }
        return {
          isLoginPage: true,
          hasCaptcha: false,
          href: "https://ide.example.com/login",
        };
      },
    });

    await expect(
      ensureIdeReady(bridge, { editorUrl: "https://ide.example.com/" })
    ).rejects.toThrow(/editor\.username \/ editor\.password/);
  });

  it("stops and prompts user when login page has captcha", async () => {
    let callIdx = 0;
    const bridge = createMockPageBridge({
      onEvaluate: async () => {
        callIdx++;
        if (callIdx === 1) {
          return { href: "https://ide.example.com/login", bridgeReady: false };
        }
        if (callIdx === 2) {
          return true;
        }
        return {
          isLoginPage: true,
          hasCaptcha: true,
          href: "https://ide.example.com/login",
        };
      },
    });

    await expect(
      ensureIdeReady(bridge, {
        editorUrl: "https://ide.example.com/",
        editorUsername: "admin",
        editorPassword: "secret",
      })
    ).rejects.toThrow(/验证码/);
  });

  it("navigates from about:blank and auto-logs in when credentials are configured", async () => {
    let stage = 0;
    const bridge = createMockPageBridge({
      onEvaluate: async (expr: string) => {
        if (expr.includes("avail && avail.ok")) {
          if (stage === 0) {
            return { href: "about:blank", bridgeReady: false };
          }
          return { href: "https://ide.example.com/workspace", bridgeReady: false };
        }
        if (expr.includes("menubar_projectMenu__6e2_s")) {
          return true;
        }
        if (expr.includes("hasCaptcha")) {
          return {
            isLoginPage: true,
            hasCaptcha: false,
            href: "https://ide.example.com/login",
          };
        }
        if (expr.includes("setReactValue")) {
          stage = 1;
          return { ok: true };
        }
        if (expr.includes("stillLogin")) {
          return {
            stillLogin: false,
            errorMsg: "",
            hasTwoFactor: false,
            href: "https://ide.example.com/workspace",
          };
        }
        return {};
      },
    });

    const res = await ensureIdeReady(bridge, {
      editorUrl: "https://ide.example.com/",
      editorUsername: "admin",
      editorPassword: "secret",
    });

    expect(bridge.connection.send).toHaveBeenCalledWith("Page.navigate", {
      url: "https://ide.example.com/",
    });
    expect(res).toEqual({
      navigated: true,
      loggedIn: true,
      bridgeReady: false,
      currentUrl: "https://ide.example.com/workspace",
    });
  });

  it("PageBridge.activate sends Page.bringToFront and ignores failures", async () => {
    const sendOk = vi.fn(async () => ({}));
    const bridgeOk = new PageBridge({ send: sendOk } as any);
    await bridgeOk.activate();
    expect(sendOk).toHaveBeenCalledWith("Page.bringToFront");

    const sendFail = vi.fn(async () => {
      throw new Error("not supported");
    });
    const bridgeFail = new PageBridge({ send: sendFail } as any);
    await expect(bridgeFail.activate()).resolves.toBeUndefined();
  });

  it("savePage auto-renames when duplicate page name error appears", async () => {
    let submittedNames: string[] = [];
    let pollCount = 0;

    const bridge = createMockPageBridge({
      onEvaluate: async (expr: string) => {
        if (expr.includes("b.getSession")) {
          return { hasBridge: true, pageId: "", pageName: "" };
        }
        if (expr.includes('new MouseEvent("contextmenu"')) {
          return { ok: true, items: ["保存新页面"] };
        }
        if (expr.includes("保存新页面")) {
          return { ok: true, mode: "saveAs" };
        }
        if (expr.includes('Boolean(document.getElementById("saveAsPage.name"))')) {
          return true;
        }
        if (expr.includes("HTMLInputElement.prototype")) {
          const match = expr.match(/proto\.set\.call\(nameInput,\s*("[^"]+")\)/);
          if (match) submittedNames.push(JSON.parse(match[1]));
          return { ok: true };
        }
        if (expr.includes("duplicateError")) {
          pollCount += 1;
          if (pollCount === 1) {
            return {
              pageId: "",
              pageName: "",
              dialogOpen: true,
              duplicateError: true,
            };
          }
          const latest = submittedNames[submittedNames.length - 1];
          return {
            pageId: "page-renamed-1",
            pageName: latest,
            dialogOpen: false,
            duplicateError: false,
          };
        }
        return {};
      },
    });

    const res = await savePage(bridge, { name: "版本发布清单" });
    expect(submittedNames.length).toBe(2);
    expect(submittedNames[0]).toBe("版本发布清单");
    expect(submittedNames[1]).toMatch(/^版本发布清单_/);
    expect(res.success).toBe(true);
    expect(res.id).toBe("page-renamed-1");
    expect(res.name).toBe(submittedNames[1]);
    expect(res.saveAs).toBe(true);
  });

  it("savePage auto-renames immediately when save button is disabled due to duplicate name", async () => {
    let submittedNames: string[] = [];

    const bridge = createMockPageBridge({
      onEvaluate: async (expr: string) => {
        if (expr.includes("b.getSession")) {
          return { hasBridge: true, pageId: "", pageName: "" };
        }
        if (expr.includes('new MouseEvent("contextmenu"')) {
          return { ok: true, items: ["保存新页面"] };
        }
        if (expr.includes("保存新页面")) {
          return { ok: true, mode: "saveAs" };
        }
        if (expr.includes('Boolean(document.getElementById("saveAsPage.name"))')) {
          return true;
        }
        if (expr.includes("HTMLInputElement.prototype")) {
          const match = expr.match(/proto\.set\.call\(nameInput,\s*("[^"]+")\)/);
          const candidate = match ? JSON.parse(match[1]) : "";
          submittedNames.push(candidate);
          if (submittedNames.length === 1) {
            return { ok: false, duplicateError: true };
          }
          return { ok: true };
        }
        if (expr.includes("duplicateError")) {
          const latest = submittedNames[submittedNames.length - 1];
          return {
            pageId: "page-renamed-2",
            pageName: latest,
            dialogOpen: false,
            duplicateError: false,
          };
        }
        return {};
      },
    });

    const res = await savePage(bridge, { name: "版本发布清单" });
    expect(submittedNames.length).toBe(2);
    expect(submittedNames[0]).toBe("版本发布清单");
    expect(submittedNames[1]).toMatch(/^版本发布清单_/);
    expect(res.success).toBe(true);
    expect(res.id).toBe("page-renamed-2");
    expect(res.name).toBe(submittedNames[1]);
  });

  it("savePage falls back to networkMonitor POST response when session page.id is empty", async () => {
    const bridge = createMockPageBridge({
      onEvaluate: async (expr: string) => {
        if (expr.includes("b.getSession")) {
          return { hasBridge: true, pageId: "", pageName: "" };
        }
        if (expr.includes('new MouseEvent("contextmenu"')) {
          return { ok: true, items: ["保存新页面"] };
        }
        if (expr.includes("保存新页面")) {
          return { ok: true, mode: "saveAs" };
        }
        if (expr.includes('Boolean(document.getElementById("saveAsPage.name"))')) {
          return true;
        }
        if (expr.includes("HTMLInputElement.prototype")) {
          return { ok: true };
        }
        if (expr.includes("duplicateError")) {
          return {
            pageId: "",
            pageName: "",
            dialogOpen: false,
            duplicateError: false,
          };
        }
        return {};
      },
    });
    bridge.networkMonitor = {
      listEntries: vi.fn(() => [
        {
          requestId: "req-save-1",
          method: "POST",
          url: "https://sitsprint18.tranzvision.com.cn/admin/api/pages/save",
          finished: true,
        },
      ]),
      getEntryDetail: vi.fn(async () => ({
        responseBody: JSON.stringify({ code: "0", data: { id: "0-000testpage001" } }),
      })),
    };

    const res = await savePage(bridge, { name: "版本发布" });
    expect(res.success).toBe(true);
    expect(res.id).toBe("0-000testpage001");
    expect(res.name).toBe("版本发布");
  });

  it("parseMetadataVersionMismatch extracts remote and local version numbers", () => {
    expect(
      parseMetadataVersionMismatch('已保存的页面 "" 的元数据版本 (7) 和当前版本 (5) 不一致')
    ).toEqual({ remoteVersion: 7, localVersion: 5 });
    expect(
      parseMetadataVersionMismatch('已保存的页面 "TodoTaskCenter" 的元数据版本（12）和当前版本（9）不一致')
    ).toEqual({ remoteVersion: 12, localVersion: 9 });
    expect(parseMetadataVersionMismatch("普通校验错误")).toBeNull();
  });

  it("savePage clicks save button in update dialog and auto-syncs metadata version mismatch", async () => {
    let syncedToVersion: number | null = null;
    let saveAttempt = 0;

    const bridge = createMockPageBridge({
      onEvaluate: async (expr: string) => {
        if (expr.includes("b.getSession") && expr.includes("hasBridge")) {
          return { hasBridge: true, pageId: "", pageName: "TodoTaskCenter" };
        }
        if (expr.includes('new MouseEvent("contextmenu"')) {
          return { ok: true, items: ["保存此页面", "另存为新页面"] };
        }
        if (expr.includes("保存此页面") && expr.includes("preferSaveAs")) {
          saveAttempt += 1;
          return { ok: true, mode: "save" };
        }
        if (expr.includes("saveBtnReady")) {
          return { toastError: "", dialogPresent: true, saveBtnReady: true, dialogError: "" };
        }
        if (expr.includes("ui_editor.savedNodes") && expr.includes("location.reload")) {
          const m = expr.match(/rootMeta\.version\s*=\s*(\d+)/);
          syncedToVersion = m ? Number(m[1]) : null;
          return { ok: true };
        }
        if (expr.includes('document.querySelector(".tz-page-root")') && expr.includes("getSession")) {
          return true;
        }
        if (expr.includes("dialogError") && expr.includes("保存此页面")) {
          if (saveAttempt === 1) {
            return {
              pageId: "",
              pageName: "TodoTaskCenter",
              dialogOpen: true,
              dialogError: '已保存的页面 "" 的元数据版本 (7) 和当前版本 (5) 不一致',
            };
          }
          return {
            pageId: "0-000todotask001",
            pageName: "TodoTaskCenter",
            dialogOpen: false,
            dialogError: "",
          };
        }
        return {};
      },
    });

    const res = await savePage(bridge, {});
    expect(saveAttempt).toBe(2);
    expect(syncedToVersion).toBe(7);
    expect(res.success).toBe(true);
    expect(res.id).toBe("0-000todotask001");
    expect(res.name).toBe("TodoTaskCenter");
    expect(res.saveAs).toBe(false);
    expect(res.metadataSynced).toEqual({ from: 5, to: 7 });
  });

  it("savePage fails immediately with dialog error when autoSyncMetadataVersion is false", async () => {
    const bridge = createMockPageBridge({
      onEvaluate: async (expr: string) => {
        if (expr.includes("b.getSession") && expr.includes("hasBridge")) {
          return { hasBridge: true, pageId: "", pageName: "TodoTaskCenter" };
        }
        if (expr.includes('new MouseEvent("contextmenu"')) {
          return { ok: true, items: ["保存此页面", "另存为新页面"] };
        }
        if (expr.includes("保存此页面") && expr.includes("preferSaveAs")) {
          return { ok: true, mode: "save" };
        }
        if (expr.includes("saveBtnReady")) {
          return { toastError: "", dialogPresent: true, saveBtnReady: true, dialogError: "" };
        }
        if (expr.includes("dialogError") && expr.includes("保存此页面")) {
          return {
            pageId: "",
            pageName: "TodoTaskCenter",
            dialogOpen: true,
            dialogError: '已保存的页面 "" 的元数据版本 (7) 和当前版本 (5) 不一致',
          };
        }
        return {};
      },
    });

    await expect(
      savePage(bridge, { autoSyncMetadataVersion: false })
    ).rejects.toThrow(/元数据版本 \(7\) 和当前版本 \(5\) 不一致/);
  });

  it("savePage saveAs surfaces validation errors immediately and never treats static dialog text as duplicate", async () => {
    const evaluatedScripts: string[] = [];
    const bridge = createMockPageBridge({
      onEvaluate: async (expr: string) => {
        evaluatedScripts.push(expr);
        if (expr.includes("b.getSession") && expr.includes("hasBridge")) {
          return { hasBridge: true, pageId: "", pageName: "" };
        }
        if (expr.includes('new MouseEvent("contextmenu"')) {
          return { ok: true, items: ["保存新页面"] };
        }
        if (expr.includes("保存新页面")) {
          return { ok: true, mode: "saveAs" };
        }
        if (expr.includes('Boolean(document.getElementById("saveAsPage.name"))')) {
          return true;
        }
        if (expr.includes("HTMLInputElement.prototype")) {
          return { ok: true };
        }
        if (expr.includes("duplicateError")) {
          return {
            pageId: "",
            pageName: "",
            dialogOpen: true,
            duplicateError: false,
            dialogError: "页面中有 2 个属性未通过数据校验，请检查。",
            validationDetail:
              'There are 2 properties in the page that do not pass validation: ["GridPlus(PfUdIZ294K).globalOperationConfig","GridPlus(PfUdIZ294K).rowOperationConfig"]',
          };
        }
        return {};
      },
    });

    await expect(savePage(bridge, { name: "测试人员管理" })).rejects.toThrow(
      /保存新页面失败：页面中有 2 个属性未通过数据校验.*GridPlus\(PfUdIZ294K\)\.globalOperationConfig/
    );
    expect(evaluatedScripts.some((s) => s.includes("不能覆盖已有页面"))).toBe(false);
  });

  it("savePage auto-locks and retries when IDE shows unlocked page toast error", async () => {
    let attempt = 0;
    let lockCalled = false;
    const bridge = createMockPageBridge({
      onEvaluate: async (expr: string) => {
        if (expr.includes("b.getSession") && expr.includes("hasBridge")) {
          return { hasBridge: true, pageId: "", pageName: "版本发布清单", pageDevice: "default" };
        }
        if (expr.includes('new MouseEvent("contextmenu"')) {
          return { ok: true, items: ["保存此页面"] };
        }
        if (expr.includes("保存此页面") && expr.includes("preferSaveAs")) {
          attempt += 1;
          return { ok: true, mode: "save" };
        }
        if (expr.includes("saveBtnReady")) {
          if (attempt === 1) {
            return {
              toastError: "页面锁定错误 页面并未被锁定，无法保存。请先锁定页面。",
              dialogPresent: false,
              saveBtnReady: false,
              dialogError: "",
            };
          }
          return { toastError: "", dialogPresent: true, saveBtnReady: true, dialogError: "" };
        }
        if (expr.includes("/lock?rid=") && expr.includes('method: "PUT"')) {
          lockCalled = true;
          return { ok: true };
        }
        if (expr.includes('document.querySelector(".tz-page-root")') && expr.includes("getSession")) {
          return true;
        }
        if (expr.includes("dialogError") && expr.includes("保存此页面")) {
          return { pageId: "0-000locked001", pageName: "版本发布清单", dialogOpen: false, dialogError: "" };
        }
        return {};
      },
    });

    const res = await savePage(bridge, {});
    expect(lockCalled).toBe(true);
    expect(attempt).toBe(2);
    expect(res.success).toBe(true);
    expect(res.autoLocked).toBe(true);
    expect(res.id).toBe("0-000locked001");
  });

  it("openExistingPage returns immediately and locks when target page is already open", async () => {
    let lockCalled = false;
    const bridge = createMockPageBridge({
      onEvaluate: async (expr: string) => {
        if (expr.includes("getAvailability")) {
          return { href: "https://sitsprint18ide.tranzvision.com.cn/", bridgeReady: true };
        }
        if (expr.includes("currentName")) {
          return { currentName: "测试人员管理", nodeCount: 12 };
        }
        if (expr.includes("/lock?rid=")) {
          lockCalled = true;
          return true;
        }
        return {};
      },
    });

    const res = await openExistingPage(bridge, { name: "测试人员管理" });
    expect(res.success).toBe(true);
    expect(res.name).toBe("测试人员管理");
    expect(res.nodeCount).toBe(12);
    expect(res.locked).toBe(true);
    expect(lockCalled).toBe(true);
  });

  it("deletePage returns confirmation_required when confirm is not true and does not call DELETE", async () => {
    const reqCalls: Array<{ url: string; method: string }> = [];
    const win: any = {
      __OASIS_UI_EDITOR_BRIDGE__: {
        getAvailability: () => ({ ok: true, data: { available: true } }),
        request: async ({ url, method }: any) => {
          reqCalls.push({ url, method });
          if (method === "GET" && url.startsWith("/pages/page?")) {
            return {
              ok: true,
              data: {
                id: "0-000tmp001",
                name: "临时测试页",
                device: "default",
                data: JSON.stringify({ lockOwnerFullName: "张三" }),
              },
            };
          }
          return { ok: true };
        },
      },
    };
    const bridge = createMockPageBridge({
      onEvaluate: async (expr: string) => {
        if (expr.includes("bridgeReady")) {
          return { href: "https://betecjide.tranzvision.com.cn/", bridgeReady: true };
        }
        const fn = new Function("window", `return (${expr});`);
        return await fn(win);
      },
    });

    const preview = await deletePage(bridge, { name: "临时测试页" });
    expect(preview.success).toBe(false);
    expect(preview.status).toBe("confirmation_required");
    expect(preview.pageId).toBe("0-000tmp001");
    expect(preview.lockOwner).toBe("张三");
    expect(preview.message).toContain("confirm: true");
    expect(reqCalls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("deletePage deletes when confirm=true and auto-locks on unlocked page error", async () => {
    const reqCalls: Array<{ url: string; method: string }> = [];
    let deleteCount = 0;
    const win: any = {
      __OASIS_UI_EDITOR_BRIDGE__: {
        getAvailability: () => ({ ok: true, data: { available: true } }),
        request: async ({ url, method }: any) => {
          reqCalls.push({ url, method });
          if (method === "GET" && url.startsWith("/pages/page?")) {
            return {
              ok: true,
              data: { id: "0-000tmp002", name: "临时测试页2", device: "default", data: {} },
            };
          }
          if (method === "DELETE") {
            deleteCount += 1;
            if (deleteCount === 1) {
              return { ok: false, message: "页面未锁定，请先锁定后再删除" };
            }
            return { ok: true };
          }
          if (method === "PUT" && url.includes("/lock?")) {
            return { ok: true };
          }
          return { ok: true };
        },
      },
    };
    const bridge = createMockPageBridge({
      onEvaluate: async (expr: string) => {
        if (expr.includes("bridgeReady")) {
          return { href: "https://betecjide.tranzvision.com.cn/", bridgeReady: true };
        }
        const fn = new Function("window", `return (${expr});`);
        return await fn(win);
      },
    });

    const res = await deletePage(bridge, { name: "临时测试页2", confirm: true });
    expect(res.success).toBe(true);
    expect(res.status).toBe("deleted");
    expect(res.autoLocked).toBe(true);
    expect(reqCalls.map((c) => c.method)).toEqual(["GET", "DELETE", "PUT", "DELETE"]);
  });

  it("waitForCanvasReveal waits until IDE asyncDeserialize finishes revealing hidden nodes", async () => {
    let pollCount = 0;
    const bridge = createMockPageBridge({
      onEvaluate: async (expr: string) => {
        if (expr.includes("hiddenNodes")) {
          pollCount += 1;
          if (pollCount === 1) {
            return {
              snapshotAvailable: true,
              nodeCount: 20,
              hiddenNodes: [
                { id: "tabPane2", type: "Container" },
                { id: "collapsePane1", type: "Container" },
              ],
            };
          }
          if (pollCount === 2) {
            return {
              snapshotAvailable: true,
              nodeCount: 20,
              hiddenNodes: [{ id: "collapsePane1", type: "Container" }],
            };
          }
          return { snapshotAvailable: true, nodeCount: 20, hiddenNodes: [] };
        }
        return {};
      },
    });

    const state = await waitForCanvasReveal(bridge, { timeoutMs: 2000, intervalMs: 20, stableMs: 200 });
    expect(state.snapshotAvailable).toBe(true);
    expect(state.ready).toBe(true);
    expect(state.nodeCount).toBe(20);
    expect(state.hiddenNodes).toEqual([]);
    expect(pollCount).toBe(3);
  });

  it("savePage blocks saving when unexpected hidden nodes remain compared to server page", async () => {
    let contextMenuOpened = false;
    const bridge = createMockPageBridge({
      onEvaluate: async (expr: string) => {
        if (expr.includes("b.getSession") && expr.includes("hasBridge")) {
          return { hasBridge: true, pageId: "0-001", pageName: "详情页", pageDevice: "default" };
        }
        if (expr.includes("hiddenNodes")) {
          return {
            snapshotAvailable: true,
            nodeCount: 15,
            hiddenNodes: [
              { id: "collapseBody1", type: "Container", alias: "collapsedSection" },
              { id: "tabPane2", type: "Container" },
            ],
          };
        }
        if (expr.includes("/pages/page?name=")) {
          // 服务端原本没有 hidden: true 节点
          return [];
        }
        if (expr.includes('new MouseEvent("contextmenu"')) {
          contextMenuOpened = true;
          return { ok: true, items: ["保存此页面"] };
        }
        return {};
      },
    });

    await expect(savePage(bridge, {})).rejects.toThrow(/保存已拦截.*异常隐藏状态.*Container\(collapseBody1/);
    expect(contextMenuOpened).toBe(false);
  });

  it("savePage allows saving when hidden nodes already existed on server or allowHiddenNodes is true", async () => {
    const bridge = createMockPageBridge({
      onEvaluate: async (expr: string) => {
        if (expr.includes("b.getSession") && expr.includes("hasBridge")) {
          return { hasBridge: true, pageId: "0-001", pageName: "详情页", pageDevice: "default" };
        }
        if (expr.includes("hiddenNodes")) {
          return {
            snapshotAvailable: true,
            nodeCount: 15,
            hiddenNodes: [{ id: "legacyHidden1", type: "Container" }],
          };
        }
        if (expr.includes("/pages/page?name=")) {
          // 服务端原本就已包含该 hidden 节点
          return ["legacyHidden1"];
        }
        if (expr.includes('new MouseEvent("contextmenu"')) {
          return { ok: true, items: ["保存此页面"] };
        }
        if (expr.includes("保存此页面") && expr.includes("preferSaveAs")) {
          return { ok: true, mode: "save" };
        }
        if (expr.includes("saveBtnReady")) {
          return { toastError: "", dialogPresent: true, saveBtnReady: true, dialogError: "" };
        }
        if (expr.includes("dialogError") && expr.includes("保存此页面")) {
          return { pageId: "0-001", pageName: "详情页", dialogOpen: false, dialogError: "" };
        }
        return {};
      },
    });

    const res = await savePage(bridge, {});
    expect(res.success).toBe(true);
    expect(res.id).toBe("0-001");
  });

  it("isFatalCdpError identifies CDP transport disconnects and ignores normal script errors", () => {
    expect(isFatalCdpError(new Error("WebSocket is not open: readyState 3 (CLOSED)"))).toBe(true);
    expect(isFatalCdpError(new Error("Target closed"))).toBe(true);
    expect(isFatalCdpError(new Error("Session closed. Most likely the page has been closed."))).toBe(true);
    expect(isFatalCdpError(new Error("CDP connection closed"))).toBe(true);
    expect(isFatalCdpError(new Error("Execution context was destroyed (detached)"))).toBe(true);
    expect(isFatalCdpError(new Error("Cannot read properties of undefined"))).toBe(false);
  });

  // savePage 轮询间隔为 400ms，因此本用例耗时略高于 100ms
  it("savePage (saveAs) rejects instead of returning success when CDP disconnects during save polling", async () => {
    const bridge = createMockPageBridge({
      onEvaluate: async (expr: string) => {
        if (expr.includes("b.getSession") && expr.includes("hasBridge")) {
          return { hasBridge: true, pageId: "", pageName: "", pageDevice: "default" };
        }
        if (expr.includes("hiddenNodes")) {
          return { snapshotAvailable: true, nodeCount: 5, hiddenNodes: [] };
        }
        if (expr.includes('new MouseEvent("contextmenu"')) {
          return { ok: true, items: ["保存新页面"] };
        }
        if (expr.includes("保存新页面")) {
          return { ok: true, mode: "saveAs" };
        }
        if (expr.includes("HTMLInputElement.prototype")) {
          return { ok: true, duplicateError: false };
        }
        if (expr.includes("validationDetail")) {
          throw new Error("WebSocket is not open: readyState 3 (CLOSED)");
        }
        return {};
      },
    });

    await expect(savePage(bridge, { name: "断连测试页", saveAs: true })).rejects.toThrow(
      /WebSocket is not open/i
    );
  });

  // savePage 更新模式轮询间隔为 350ms，因此本用例耗时略高于 100ms
  it("savePage (update) rejects instead of returning success when CDP disconnects during save polling", async () => {
    const bridge = createMockPageBridge({
      onEvaluate: async (expr: string) => {
        if (expr.includes("b.getSession") && expr.includes("hasBridge")) {
          return { hasBridge: true, pageId: "0-001", pageName: "详情页", pageDevice: "default" };
        }
        if (expr.includes("hiddenNodes")) {
          return { snapshotAvailable: true, nodeCount: 5, hiddenNodes: [] };
        }
        if (expr.includes('new MouseEvent("contextmenu"')) {
          return { ok: true, items: ["保存此页面"] };
        }
        if (expr.includes("保存此页面") && expr.includes("preferSaveAs")) {
          return { ok: true, mode: "save" };
        }
        if (expr.includes("saveBtnReady")) {
          return { toastError: "", dialogPresent: true, saveBtnReady: true, dialogError: "" };
        }
        if (expr.includes("dialogError") && expr.includes("保存此页面")) {
          throw new Error("Target closed");
        }
        return {};
      },
    });

    await expect(savePage(bridge, {})).rejects.toThrow(/Target closed/i);
  });
});
