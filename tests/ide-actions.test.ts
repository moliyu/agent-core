import { describe, it, expect, vi } from "vitest";
import { ensureIdeReady, savePage } from "../src/bridge/ide-actions.js";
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
});
