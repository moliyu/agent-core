import { describe, it, expect, vi } from "vitest";
import {
  ensureIdeReady,
  openBlankCanvas,
  openExistingPage,
  savePage,
  deletePage,
  parseMetadataVersionMismatch,
  waitForCanvasReveal,
  isFatalCdpError,
  buildConfirmDialogAcceptScript,
  OPEN_PAGE_CONFIRM_KEYWORDS,
} from "../src/bridge/ide-actions.js";
import { PageBridge } from "../src/bridge/page-bridge.js";

function createMockPageBridge(handlers: {
  onSend?: (method: string, params?: any) => Promise<any>;
  onEvaluate: (expr: string) => Promise<any>;
  onWaitForFunction?: () => Promise<any>;
  onReload?: (ignoreCache?: boolean) => Promise<void>;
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
    reload: vi.fn(handlers.onReload ?? (async () => {})),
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
    expect(bridge.reload).not.toHaveBeenCalled();
    expect(res.message).toContain("reload: true");
  });

  it("openExistingPage forces server reload when target page is already open and reload=true", async () => {
    let reloaded = false;
    let reloadPollCount = 0;
    let lockCalled = false;
    const bridge = createMockPageBridge({
      onReload: async () => {
        reloaded = true;
      },
      onEvaluate: async (expr: string) => {
        if (expr.includes("getAvailability")) {
          return { href: "https://sitsprint18ide.tranzvision.com.cn/", bridgeReady: true };
        }
        if (expr.includes("tz-page-root") && expr.includes("hasPageTree")) {
          reloadPollCount++;
          if (reloadPollCount === 1) {
            return {
              stale: false,
              sessionOk: false,
              hasPageRoot: false,
              pageName: "",
              nodeCount: 0,
              hasPageTree: false,
            };
          }
          return {
            stale: false,
            sessionOk: true,
            hasPageRoot: true,
            pageName: "自动上传",
            nodeCount: 5,
            hasPageTree: true,
          };
        }
        if (expr.includes("__AGENT_CORE_RELOAD_TOKEN__")) {
          return true;
        }
        if (expr.includes("currentName")) {
          return { currentName: "自动上传", nodeCount: 3 };
        }
        if (expr.includes("serializedNodes") && expr.includes("hiddenNodes")) {
          return { snapshotAvailable: true, nodeCount: 5, hiddenNodes: [] };
        }
        if (expr.includes("/lock?rid=")) {
          lockCalled = true;
          return true;
        }
        return {};
      },
    });

    const res = await openExistingPage(bridge, {
      name: "自动上传",
      reload: true,
      pollIntervalMs: 5,
      timeoutMs: 1000,
    });
    expect(reloaded).toBe(true);
    expect(bridge.reload).toHaveBeenCalledWith(true);
    expect(res.success).toBe(true);
    expect(res.reloaded).toBe(true);
    expect(res.name).toBe("自动上传");
    expect(res.nodeCount).toBe(5);
    expect(res.locked).toBe(true);
    expect(lockCalled).toBe(true);
    expect(res.message).toContain("已从服务端重新加载");
  });

  it("openExistingPage falls back to page list open flow when reload=true lands on welcome page", async () => {
    let reloaded = false;
    let clickedTree = false;
    const bridge = createMockPageBridge({
      onReload: async () => {
        reloaded = true;
      },
      onEvaluate: async (expr: string) => {
        if (expr.includes("getAvailability")) {
          return { href: "https://sitsprint18ide.tranzvision.com.cn/", bridgeReady: true };
        }
        if (expr.includes("tz-page-root") && expr.includes("hasPageTree")) {
          return {
            stale: false,
            sessionOk: false,
            hasPageRoot: false,
            pageName: "",
            nodeCount: 0,
            hasPageTree: true,
          };
        }
        if (expr.includes("__AGENT_CORE_RELOAD_TOKEN__")) {
          return true;
        }
        if (expr.includes("currentName")) {
          return { currentName: "自动上传", nodeCount: 3 };
        }
        if (expr.includes("PageList_wrapper")) {
          clickedTree = true;
          return { ok: true, matched: "自动上传" };
        }
        if (expr.includes("hasPageTree")) {
          return true;
        }
        if (expr.includes("role=\"dialog\"") || expr.includes("p-confirm-dialog")) {
          return { clicked: false };
        }
        if (expr.includes("matched:")) {
          return { matched: clickedTree, nodeCount: 6 };
        }
        if (expr.includes("serializedNodes") && expr.includes("hiddenNodes")) {
          return { snapshotAvailable: true, nodeCount: 6, hiddenNodes: [] };
        }
        if (expr.includes("/lock?rid=")) {
          return true;
        }
        return {};
      },
    });

    const res = await openExistingPage(bridge, {
      name: "自动上传",
      reload: true,
      pollIntervalMs: 5,
      timeoutMs: 1000,
    });
    expect(reloaded).toBe(true);
    expect(bridge.reload).toHaveBeenCalledWith(true);
    expect(clickedTree).toBe(true);
    expect(res.success).toBe(true);
    expect(res.reloaded).toBe(true);
    expect(res.nodeCount).toBe(6);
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

interface MockButtonSpec {
  text?: string;
  ariaLabel?: string;
  classes?: string[];
  visible?: boolean;
  disabled?: boolean;
  inFooter?: boolean;
  onClick?: () => void;
}

interface MockDialogSpec {
  classes?: string[];
  role?: string;
  text: string;
  visible?: boolean;
  hasInput?: boolean;
  buttons: MockButtonSpec[];
}

function createMockConfirmDom(initialDialogs: MockDialogSpec[]) {
  const makeBtn = (spec: MockButtonSpec) => {
    const classes = spec.classes ?? [];
    const btn: any = {
      innerText: spec.text ?? "",
      textContent: spec.text ?? "",
      disabled: Boolean(spec.disabled),
      className: classes.join(" "),
      classList: { contains: (c: string) => classes.includes(c) },
      getAttribute: (name: string) => {
        if (name === "aria-label") return spec.ariaLabel ?? null;
        if (name === "aria-disabled") return spec.disabled ? "true" : null;
        return null;
      },
      getBoundingClientRect: () =>
        spec.visible === false ? { width: 0, height: 0 } : { width: 80, height: 32 },
      click: vi.fn(() => {
        spec.onClick?.();
      }),
    };
    return btn;
  };

  const buildDialogNode = (spec: MockDialogSpec) => {
    const classes = spec.classes ?? [];
    const allButtons = spec.buttons.map((b) => ({ spec: b, node: makeBtn(b) }));
    const footerButtons = allButtons.filter((b) => b.spec.inFooter !== false).map((b) => b.node);
    const footer = {
      querySelectorAll: (sel: string) => (sel === "button" ? footerButtons : []),
    };
    const dlg: any = {
      className: classes.join(" "),
      classList: { contains: (c: string) => classes.includes(c) },
      innerText: spec.text,
      textContent: spec.text,
      getAttribute: (name: string) => (name === "role" ? spec.role ?? null : null),
      getBoundingClientRect: () =>
        spec.visible === false ? { width: 0, height: 0 } : { width: 420, height: 180 },
      querySelector: (sel: string) => {
        if (sel.includes("input") && spec.hasInput) return {};
        if (sel === ".p-dialog-footer") return footer;
        return null;
      },
      querySelectorAll: (sel: string) => {
        if (sel === ".p-confirm-dialog-accept") {
          return allButtons
            .filter((b) => (b.spec.classes ?? []).includes("p-confirm-dialog-accept"))
            .map((b) => b.node);
        }
        if (sel === "button") {
          return allButtons.map((b) => b.node);
        }
        return [];
      },
      _buttons: allButtons.map((b) => b.node),
    };
    return dlg;
  };

  let dialogs = initialDialogs.map(buildDialogNode);

  const doc = {
    querySelectorAll: (sel: string) => {
      if (sel.includes("p-confirm-dialog") || sel.includes("p-dialog")) {
        return dialogs;
      }
      return [];
    },
  };
  const win = {
    getComputedStyle: () => ({ visibility: "visible", display: "block", opacity: "1" }),
  };

  return {
    window: win,
    document: doc,
    getDialogs: () => dialogs,
    setDialogs: (next: MockDialogSpec[]) => {
      dialogs = next.map(buildDialogNode);
    },
    evalScript: (expr: string) => {
      const fn = new Function("window", "document", `return (${expr});`);
      return fn(win, doc);
    },
  };
}

describe("confirm dialog handling in openExistingPage and openBlankCanvas", () => {
  it("matches footer button text (是/确定/Yes/OK) without accept class or aria-label and ignores unrelated dialogs", () => {
    for (const label of ["是", "确定", "Yes", "OK"]) {
      let clicked = false;
      const dom = createMockConfirmDom([
        {
          classes: ["p-dialog"],
          role: "dialog",
          text: "确认 即将载入所选页面。这会替换编辑器内的所有组件。确定要载入吗？",
          buttons: [
            { text: "否", inFooter: true },
            {
              text: label,
              inFooter: true,
              onClick: () => {
                clicked = true;
              },
            },
          ],
        },
      ]);

      const res = dom.evalScript(
        buildConfirmDialogAcceptScript({ keywords: OPEN_PAGE_CONFIRM_KEYWORDS })
      );
      expect(res.found).toBe(true);
      expect(res.clicked).toBe(true);
      expect(res.matchedBy).toBe("button-text");
      expect(res.buttonText).toBe(label);
      expect(clicked).toBe(true);
    }

    // 非目标 .p-dialog（带表单输入或正文无关）不得误点
    let unrelatedClicked = false;
    let formDialogClicked = false;
    const unrelatedDom = createMockConfirmDom([
      {
        classes: ["p-dialog"],
        role: "dialog",
        text: "关于 Oasis Studio 当前版本 2.0",
        buttons: [
          {
            text: "确定",
            inFooter: true,
            onClick: () => {
              unrelatedClicked = true;
            },
          },
        ],
      },
      {
        classes: ["p-dialog"],
        role: "dialog",
        text: "保存新页面 即将覆盖目标名称",
        hasInput: true,
        buttons: [
          {
            text: "确定",
            inFooter: true,
            onClick: () => {
              formDialogClicked = true;
            },
          },
        ],
      },
    ]);

    const ignoredRes = unrelatedDom.evalScript(
      buildConfirmDialogAcceptScript({ keywords: OPEN_PAGE_CONFIRM_KEYWORDS })
    );
    expect(ignoredRes).toEqual({ found: false, clicked: false });
    expect(unrelatedClicked).toBe(false);
    expect(formDialogClicked).toBe(false);
  });

  it("openExistingPage clicks async confirm dialog appearing after dblclick and avoids duplicate clicks in cooldown", async () => {
    let pollTick = 0;
    let confirmClicks = 0;
    let pageLoaded = false;
    const dom = createMockConfirmDom([]);

    const bridge = createMockPageBridge({
      onEvaluate: async (expr: string) => {
        if (expr.includes("getAvailability")) {
          return { href: "https://ide.example.com/", bridgeReady: true };
        }
        if (expr.includes("currentName")) {
          return { currentName: "旧页面", nodeCount: 8 };
        }
        if (expr.includes("hasPageTree")) {
          return true;
        }
        if (expr.includes('new MouseEvent("dblclick"')) {
          return { ok: true, matched: "目标页面" };
        }
        if (expr.includes("acceptLabelRe")) {
          pollTick += 1;
          // 模拟 dblclick 后异步拉取 page.data 超过 400ms，第 3 轮轮询时弹窗才挂载
          if (pollTick === 3) {
            dom.setDialogs([
              {
                classes: ["p-dialog", "p-confirm-dialog"],
                role: "alertdialog",
                text: "确认 即将载入所选页面。这会替换编辑器内的所有组件。确定要载入吗？ 否 是",
                buttons: [
                  { text: "否", inFooter: true },
                  {
                    text: "是",
                    inFooter: true,
                    onClick: () => {
                      confirmClicks += 1;
                    },
                  },
                ],
              },
            ]);
          } else if (pollTick === 5) {
            // 弹窗在点击后第 4 轮仍处于卸载动画中（测试冷却期防抖），第 5 轮卸载并加载完成
            dom.setDialogs([]);
            pageLoaded = true;
          }
          return dom.evalScript(expr);
        }
        if (expr.includes("matched:") && expr.includes("serializedNodes")) {
          return { matched: pageLoaded, nodeCount: pageLoaded ? 18 : 8 };
        }
        if (expr.includes("hiddenNodes")) {
          return { snapshotAvailable: true, nodeCount: 18, hiddenNodes: [] };
        }
        if (expr.includes("/lock?rid=")) {
          return true;
        }
        return {};
      },
    });

    const res = await openExistingPage(bridge, {
      name: "目标页面",
      pollIntervalMs: 5,
      timeoutMs: 2000,
      confirmCooldownMs: 500,
    });

    expect(res.success).toBe(true);
    expect(res.name).toBe("目标页面");
    expect(res.nodeCount).toBe(18);
    expect(confirmClicks).toBe(1);
    expect(res.confirmedDialogs?.length).toBe(1);
    expect(res.confirmedDialogs?.[0]).toContain("即将载入所选页面");
  });

  it("openExistingPage handles sequential two-layer confirm dialogs (lock warning then replace warning) even on reused DOM node", async () => {
    let pollTick = 0;
    let lockDialogClicks = 0;
    let replaceDialogClicks = 0;
    let pageLoaded = false;
    const dom = createMockConfirmDom([]);

    const bridge = createMockPageBridge({
      onEvaluate: async (expr: string) => {
        if (expr.includes("getAvailability")) {
          return { href: "https://ide.example.com/", bridgeReady: true };
        }
        if (expr.includes("currentName")) {
          return { currentName: "旧页面", nodeCount: 10 };
        }
        if (expr.includes("hasPageTree")) {
          return true;
        }
        if (expr.includes('new MouseEvent("dblclick"')) {
          return { ok: true, matched: "协作页面" };
        }
        if (expr.includes("acceptLabelRe")) {
          pollTick += 1;
          if (pollTick === 2) {
            // 第一层：他人锁定提示弹窗
            dom.setDialogs([
              {
                classes: ["p-dialog", "p-confirm-dialog"],
                role: "alertdialog",
                text: "提示 该页面正被 张三 锁定，确定要继续载入吗？ 否 是",
                buttons: [
                  { text: "否", inFooter: true },
                  {
                    text: "是",
                    ariaLabel: "是",
                    inFooter: true,
                    onClick: () => {
                      lockDialogClicks += 1;
                      // 模拟 PrimeReact 单例 ConfirmDialog 原地更新内容为第二层弹窗
                      const reused = dom.getDialogs()[0];
                      reused.innerText =
                        "确认 即将载入所选页面。这会替换编辑器内的所有组件。确定要载入吗？ 否 是";
                      reused.textContent = reused.innerText;
                      const acceptBtn = reused._buttons[1];
                      acceptBtn.click = vi.fn(() => {
                        replaceDialogClicks += 1;
                        dom.setDialogs([]);
                        pageLoaded = true;
                      });
                    },
                  },
                ],
              },
            ]);
          }
          return dom.evalScript(expr);
        }
        if (expr.includes("matched:") && expr.includes("serializedNodes")) {
          return { matched: pageLoaded, nodeCount: pageLoaded ? 24 : 10 };
        }
        if (expr.includes("hiddenNodes")) {
          return { snapshotAvailable: true, nodeCount: 24, hiddenNodes: [] };
        }
        if (expr.includes("/lock?rid=")) {
          return true;
        }
        return {};
      },
    });

    const res = await openExistingPage(bridge, {
      name: "协作页面",
      pollIntervalMs: 5,
      timeoutMs: 2000,
      confirmCooldownMs: 500,
    });

    expect(res.success).toBe(true);
    expect(res.nodeCount).toBe(24);
    expect(lockDialogClicks).toBe(1);
    expect(replaceDialogClicks).toBe(1);
    expect(res.confirmedDialogs?.length).toBe(2);
    expect(res.confirmedDialogs?.[0]).toContain("锁定");
    expect(res.confirmedDialogs?.[1]).toContain("即将载入所选页面");
  });

  it("openBlankCanvas polls and clicks delayed workspace-discard confirm dialog before clicking 新建空白页面", async () => {
    let confirmPollTick = 0;
    let discardClicked = false;
    let opPanelVisible = false;
    let bridgeAvailable = false;
    const dom = createMockConfirmDom([]);

    const bridge = createMockPageBridge({
      onEvaluate: async (expr: string) => {
        if (expr.includes("avail && avail.ok") && expr.includes("location.href")) {
          return { href: "https://ide.example.com/", bridgeReady: true };
        }
        if (expr.includes('=== "新建空白页面"') && expr.includes("r.width > 0")) {
          return opPanelVisible;
        }
        if (expr.includes("menubar_projectMenu__6e2_s")) {
          return { success: true };
        }
        if (expr.includes('=== "开始工作"')) {
          return { success: true };
        }
        if (expr.includes("acceptLabelRe")) {
          confirmPollTick += 1;
          // 模拟点击「开始工作」后延迟弹出的丢弃旧工作空间确认框
          if (confirmPollTick === 3 && !discardClicked) {
            dom.setDialogs([
              {
                classes: ["p-dialog", "menubar_confirmDialogCreateWorkspace__JoEGY"],
                role: "dialog",
                text: "确认 创建工作空间会丢弃旧的工作空间，确定继续吗？ 取消 确定",
                buttons: [
                  { text: "取消", inFooter: true },
                  {
                    text: "确定",
                    inFooter: true,
                    onClick: () => {
                      discardClicked = true;
                      dom.setDialogs([]);
                      opPanelVisible = true;
                    },
                  },
                ],
              },
            ]);
          }
          return dom.evalScript(expr);
        }
        if (expr.includes("WorkspaceOperationPanel_operation__g5JIE")) {
          return { success: true, x: 100, y: 200 };
        }
        if (expr.includes("b.getAvailability()") && expr.includes("nodeCount")) {
          return { available: bridgeAvailable, nodeCount: bridgeAvailable ? 1 : 0 };
        }
        return {};
      },
      onSend: async (method: string) => {
        if (method === "Input.dispatchMouseEvent") {
          bridgeAvailable = true;
        }
        return {};
      },
    });

    const res = await openBlankCanvas(bridge, {
      pollIntervalMs: 5,
      timeoutMs: 2000,
      confirmCooldownMs: 500,
    });

    expect(res.success).toBe(true);
    expect(discardClicked).toBe(true);
    expect(res.nodeCount).toBe(1);
    expect(res.confirmedDialogs?.length).toBe(1);
    expect(res.confirmedDialogs?.[0]).toContain("工作空间");
  });

  it("openExistingPage rejects immediately when CDP disconnects during load polling", async () => {
    const bridge = createMockPageBridge({
      onEvaluate: async (expr: string) => {
        if (expr.includes("getAvailability")) {
          return { href: "https://ide.example.com/", bridgeReady: true };
        }
        if (expr.includes("currentName")) {
          return { currentName: "旧页面", nodeCount: 5 };
        }
        if (expr.includes("hasPageTree")) {
          return true;
        }
        if (expr.includes('new MouseEvent("dblclick"')) {
          return { ok: true, matched: "断连页" };
        }
        if (expr.includes("acceptLabelRe")) {
          throw new Error("WebSocket is not open: readyState 3 (CLOSED)");
        }
        return {};
      },
    });

    await expect(
      openExistingPage(bridge, { name: "断连页", pollIntervalMs: 5, timeoutMs: 2000 })
    ).rejects.toThrow(/WebSocket is not open/i);
  });

  it("openExistingPage double-clicks inner .p-treenode-content instead of outer li[role=treeitem] in nested PrimeReact tree", async () => {
    let outerDblClicks = 0;
    let innerDblClicks = 0;
    let pageLoaded = false;

    const innerContent: any = {
      tagName: "DIV",
      className: "p-treenode-content",
      innerText: "PageA",
      textContent: "PageA",
      getBoundingClientRect: () => ({ width: 180, height: 28 }),
      scrollIntoView: vi.fn(),
      matches: (sel: string) => sel === ".p-treenode-content",
      querySelector: () => null,
      dispatchEvent: vi.fn((ev: any) => {
        if (ev?.type === "dblclick") {
          innerDblClicks += 1;
          pageLoaded = true;
        }
        return true;
      }),
    };

    const outerTreeItem: any = {
      tagName: "LI",
      className: "p-treenode",
      innerText: "PageA",
      textContent: "PageA",
      getBoundingClientRect: () => ({ width: 200, height: 30 }),
      scrollIntoView: vi.fn(),
      matches: (sel: string) => sel === '[role="treeitem"]',
      querySelector: (sel: string) => (sel === ".p-treenode-content" ? innerContent : null),
      dispatchEvent: vi.fn((ev: any) => {
        if (ev?.type === "dblclick") {
          outerDblClicks += 1;
        }
        return true;
      }),
    };

    const treeContainer: any = {
      getBoundingClientRect: () => ({ width: 260, height: 500 }),
      querySelectorAll: (sel: string) => {
        if (sel === "input") return [];
        const parts = sel.split(",").map((s) => s.trim());
        const out: any[] = [];
        // 模拟真实 DOM 文档序：外层 li[role="treeitem"] 永远排在内层 .p-treenode-content 前面
        if (parts.includes('[role="treeitem"]')) out.push(outerTreeItem);
        if (parts.includes(".p-treenode-content")) out.push(innerContent);
        return out;
      },
    };

    const mockDocument = {
      querySelectorAll: (sel: string) => {
        if (sel.includes("PageList_wrapper") || sel.includes("pageTreeWrapper")) {
          return [treeContainer];
        }
        return [];
      },
    };
    const mockWindow = {
      HTMLInputElement: { prototype: {} },
    };
    class MockMouseEvent {
      type: string;
      bubbles: boolean;
      cancelable: boolean;
      constructor(type: string, init?: { bubbles?: boolean; cancelable?: boolean }) {
        this.type = type;
        this.bubbles = Boolean(init?.bubbles);
        this.cancelable = Boolean(init?.cancelable);
      }
    }

    const bridge = createMockPageBridge({
      onEvaluate: async (expr: string) => {
        if (expr.includes("getAvailability")) {
          return { href: "https://ide.example.com/", bridgeReady: true };
        }
        if (expr.includes("currentName")) {
          return { currentName: "OtherPage", nodeCount: 4 };
        }
        if (expr.includes("hasPageTree")) {
          return true;
        }
        if (expr.includes('new MouseEvent("dblclick"')) {
          const fn = new Function("window", "document", "MouseEvent", `return (${expr});`);
          return await fn(mockWindow, mockDocument, MockMouseEvent);
        }
        if (expr.includes("acceptLabelRe")) {
          return { found: false, clicked: false };
        }
        if (expr.includes("matched:") && expr.includes("serializedNodes")) {
          return { matched: pageLoaded, nodeCount: pageLoaded ? 12 : 4 };
        }
        if (expr.includes("hiddenNodes")) {
          return { snapshotAvailable: true, nodeCount: 12, hiddenNodes: [] };
        }
        if (expr.includes("/lock?rid=")) {
          return true;
        }
        return {};
      },
    });

    const res = await openExistingPage(bridge, {
      name: "PageA",
      pollIntervalMs: 5,
      timeoutMs: 80,
      autoLock: false,
    });

    expect(res.success).toBe(true);
    expect(res.name).toBe("PageA");
    expect(res.nodeCount).toBe(12);
    expect(innerDblClicks).toBe(1);
    expect(outerDblClicks).toBe(0);
  });

  it("openExistingPage falls back to [role=treeitem] when .p-treenode-content is absent and drills down if child exists", async () => {
    let fallbackDblClicks = 0;
    let pageLoaded = false;

    const fallbackItem: any = {
      tagName: "LI",
      innerText: "FallbackPage",
      getBoundingClientRect: () => ({ width: 200, height: 30 }),
      scrollIntoView: vi.fn(),
      matches: () => false,
      querySelector: () => null,
      dispatchEvent: vi.fn((ev: any) => {
        if (ev?.type === "dblclick") {
          fallbackDblClicks += 1;
          pageLoaded = true;
        }
        return true;
      }),
    };

    const treeContainer: any = {
      getBoundingClientRect: () => ({ width: 260, height: 500 }),
      querySelectorAll: (sel: string) => {
        if (sel === "input") return [];
        if (sel === ".p-treenode-content") return [];
        if (sel.includes('[role="treeitem"]')) return [fallbackItem];
        return [];
      },
    };

    const mockDocument = {
      querySelectorAll: (sel: string) => {
        if (sel.includes("PageList_wrapper") || sel.includes("pageTreeWrapper")) {
          return [treeContainer];
        }
        return [];
      },
    };
    const mockWindow = { HTMLInputElement: { prototype: {} } };
    class MockMouseEvent {
      type: string;
      constructor(type: string) {
        this.type = type;
      }
    }

    const bridge = createMockPageBridge({
      onEvaluate: async (expr: string) => {
        if (expr.includes("getAvailability")) {
          return { href: "https://ide.example.com/", bridgeReady: true };
        }
        if (expr.includes("currentName")) {
          return { currentName: "OtherPage", nodeCount: 4 };
        }
        if (expr.includes("hasPageTree")) {
          return true;
        }
        if (expr.includes('new MouseEvent("dblclick"')) {
          const fn = new Function("window", "document", "MouseEvent", `return (${expr});`);
          return await fn(mockWindow, mockDocument, MockMouseEvent);
        }
        if (expr.includes("acceptLabelRe")) {
          return { found: false, clicked: false };
        }
        if (expr.includes("matched:") && expr.includes("serializedNodes")) {
          return { matched: pageLoaded, nodeCount: pageLoaded ? 6 : 4 };
        }
        if (expr.includes("hiddenNodes")) {
          return { snapshotAvailable: true, nodeCount: 6, hiddenNodes: [] };
        }
        return {};
      },
    });

    const res = await openExistingPage(bridge, {
      name: "FallbackPage",
      pollIntervalMs: 5,
      timeoutMs: 80,
      autoLock: false,
    });

    expect(res.success).toBe(true);
    expect(res.name).toBe("FallbackPage");
    expect(fallbackDblClicks).toBe(1);
  });
});
