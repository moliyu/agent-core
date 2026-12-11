import { describe, it, expect, vi } from "vitest";
import {
  addMessageInfo,
  buildTzParamsUrl,
  connectAdminApiSession,
  extractCreatedId,
  extractRows,
  INSPECT_ADMIN_SESSION_SCRIPT,
  isBusinessError,
  isUnauthorizedResponse,
} from "../src/bridge/oasis-admin-client.js";
import { findLoginRedirectTab } from "../src/bridge/cdp-tabs.js";
import { createPrompt } from "../src/bridge/prompt-actions.js";
import { deleteMenu } from "../src/bridge/menu-actions.js";
import type { PageBridge, PageFetchResult } from "../src/bridge/page-bridge.js";

function makeResp(partial: Partial<PageFetchResult>): PageFetchResult {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    url: "https://example.com/admin/api/test",
    headers: {},
    data: { code: 0 },
    ...partial,
  };
}

describe("oasis-admin-client", () => {
  it("detects 401 unauthorized responses across HTTP status and business code", () => {
    expect(isUnauthorizedResponse(makeResp({ ok: false, status: 401, data: {} }))).toBe(true);
    expect(isUnauthorizedResponse(makeResp({ ok: true, status: 200, data: { code: 401 } }))).toBe(true);
    expect(isUnauthorizedResponse(makeResp({ ok: true, status: 200, data: { code: "401" } }))).toBe(true);
    expect(isUnauthorizedResponse(makeResp({ ok: true, status: 200, data: { code: 0 } }))).toBe(false);
    expect(isUnauthorizedResponse(makeResp({ ok: false, status: 500, data: { code: 500 } }))).toBe(false);
  });

  it("detects HTTP errors and HTTP 200 non-zero business error codes", () => {
    expect(isBusinessError(makeResp({ ok: false, status: 500, data: { code: 0 } }))).toBe(true);
    expect(isBusinessError(makeResp({ ok: true, status: 200, data: { code: 500, message: "fail" } }))).toBe(true);
    expect(isBusinessError(makeResp({ ok: true, status: 200, data: { code: "ERR_DUP" } }))).toBe(true);
    expect(isBusinessError(makeResp({ ok: true, status: 200, data: { code: 0 } }))).toBe(false);
    expect(isBusinessError(makeResp({ ok: true, status: 200, data: { code: "0" } }))).toBe(false);
    expect(isBusinessError(makeResp({ ok: true, status: 200, data: { root: [] } }))).toBe(false);
  });

  it("builds tzParams URL with optional order parameter", () => {
    const urlDefault = buildTzParamsUrl(
      "/com/TZMigration/TZMigrationProject/searchList",
      { "Name-operator": "01", "Name-value": "Demo" },
      "Id,Name",
      50
    );
    const parsedDefault = JSON.parse(
      new URL(`https://example.com${urlDefault}`).searchParams.get("tzParams") || "{}"
    );
    expect(parsedDefault).toMatchObject({
      resultFld: "Id,Name",
      sort: {},
      condition: { "Name-operator": "01", "Name-value": "Demo" },
      limit: 50,
      page: 1,
      resultCount: true,
    });

    const urlOrdered = buildTzParamsUrl(
      "/com/TZMigration/TZMigrationProject/searchList",
      {},
      "Id,Name",
      20,
      { UpdateTime: "DESC" }
    );
    const parsedOrdered = JSON.parse(
      new URL(`https://example.com${urlOrdered}`).searchParams.get("tzParams") || "{}"
    );
    expect(parsedOrdered.sort).toEqual({ UpdateTime: "DESC" });
  });

  it("extracts rows and created IDs across common Oasis payload shapes", () => {
    expect(extractRows([{ Id: "1" }])).toEqual([{ Id: "1" }]);
    expect(extractRows({ data: { root: [{ Id: "2" }] } })).toEqual([{ Id: "2" }]);
    expect(extractRows({ data: { rows: [{ Id: "3" }] } })).toEqual([{ Id: "3" }]);
    expect(extractRows({ data: { data: [{ Id: "4" }] } })).toEqual([{ Id: "4" }]);
    expect(extractRows({ list: [{ Id: "5" }] })).toEqual([{ Id: "5" }]);
    expect(extractRows(null)).toEqual([]);

    expect(extractCreatedId({ data: { Id: " C-1 " } })).toBe("C-1");
    expect(extractCreatedId({ data: { data: { id: 42 } } })).toBe("42");
    expect(extractCreatedId({ Id: "TOP-9" })).toBe("TOP-9");
    expect(extractCreatedId({ data: {} })).toBe("");
  });

  it("sends TZMessageInfo addObj payload via addMessageInfo", async () => {
    const calls: Array<{ path: string; method?: string; body?: any }> = [];
    const apiFetch = vi.fn(async (apiPath: string, method?: "GET" | "POST", body?: unknown) => {
      calls.push({ path: apiPath, method, body });
      return makeResp({ data: { code: 0 } });
    });

    await addMessageInfo(apiFetch, {
      collectionId: "COL-100",
      language: "zh-CN",
      messageCode: "Title",
      messageDesc: "标题",
      tagCode: "Order.Title",
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe("/system/TZMessageCollection/TZMessageCollection/COL-100/TZMessageInfo/addObj");
    expect(calls[0].method).toBe("POST");
    expect(calls[0].body).toEqual({
      dataset: "",
      data: {
        "CollectionId-value": "COL-100",
        "Lanuage-value": "zh-CN",
        "MessageCode-value": "Title",
        "MessageDesc-value": "标题",
        "TagCode-value": "Order.Title",
        "ActiveFlg-value": "Y",
      },
    });
  });

  it("auto-opens tab, enforces visible password login check, and sets Content-Type on POST", async () => {
    expect(INSPECT_ADMIN_SESSION_SCRIPT).toContain("getComputedStyle");
    expect(INSPECT_ADMIN_SESSION_SCRIPT).toContain("getBoundingClientRect");

    const fetchCalls: any[] = [];
    const closeSpy = vi.fn();
    let listCallCount = 0;

    const openTab = vi.fn(async () => "new-tab-1");
    const listTabs = vi.fn(async () => {
      listCallCount += 1;
      if (listCallCount === 1) return [];
      return [{ id: "new-tab-1", url: "https://sit.example.com/admin/#/home", title: "Admin" }];
    });
    const connectTab = vi.fn(
      async () =>
        ({
          connection: { close: closeSpy },
          evaluate: vi.fn(async () => ({
            url: "https://sit.example.com/admin/#/home",
            isLoginPage: false,
            authToken: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.signature12345",
            apiBase: "https://sit.example.com/admin/api",
          })),
          fetch: vi.fn(async (req: any) => {
            fetchCalls.push(req);
            return makeResp({ data: { code: 0 } });
          }),
        }) as unknown as PageBridge
    );

    const conn = await connectAdminApiSession(
      { adminUrl: "https://sit.example.com/admin/#/" },
      { listTabs, openTab, connectTab }
    );
    expect(conn.ok).toBe(true);
    expect(openTab).toHaveBeenCalledWith(9222, "https://sit.example.com/admin/#/");

    if (conn.ok) {
      await conn.apiFetch("/com/TZMigration/TZMigrationProject/addObj", "POST", { data: {} });
      expect(fetchCalls[0].headers["Content-Type"]).toBe("application/json");
      expect(fetchCalls[0].headers["Authorization"]).toMatch(/^Bearer eyJ/);
      conn.pageBridge.connection.close();
      expect(closeSpy).toHaveBeenCalled();
    }
  });

  it("returns need_login when createPrompt write API returns 401 and throws on HTTP 200 business error", async () => {
    const makeMockBridge = (addPromptResp: PageFetchResult) =>
      ({
        connection: { close: vi.fn() },
        evaluate: vi.fn(async () => ({
          url: "https://ide.example.com/",
          isLoginPage: false,
          authToken: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.signature12345",
          apiBase: "https://sit.example.com/admin/api",
        })),
        fetch: vi.fn(async (req: { url: string; method?: string }) => {
          if (req.url.includes("/prompt/TZPrompt/TZPrompt/searchList")) {
            return makeResp({ data: { root: [] } });
          }
          if (req.url.includes("/metadata/TZMetaBE/TZMetaBE/searchList")) {
            return makeResp({ data: { root: [{ Id: "BE-1", Name: "OrderBE" }] } });
          }
          if (req.url.includes("/TZMetaField/searchList")) {
            return makeResp({
              data: {
                root: [
                  { Id: "F-1", Name: "Id", Type: "string" },
                  { Id: "F-2", Name: "Name", Type: "string" },
                ],
              },
            });
          }
          if (req.url.includes("/prompt/TZPrompt/TZPrompt/addObj")) {
            return addPromptResp;
          }
          return makeResp({ data: { code: 0 } });
        }),
      }) as unknown as PageBridge;

    const tabs = [{ id: "ide-1", url: "https://ide.example.com/", title: "IDE" }];

    const unauthRes = await createPrompt(
      { name: "OrderPrompt", beName: "OrderBE", labelField: "Name", ensureMessages: false },
      {
        listTabs: async () => tabs,
        connectTab: async () => makeMockBridge(makeResp({ ok: false, status: 401, data: { code: 401 } })),
      }
    );
    expect(unauthRes.success).toBe(false);
    expect(unauthRes.status).toBe("need_login");

    await expect(
      createPrompt(
        { name: "OrderPrompt", beName: "OrderBE", labelField: "Name", ensureMessages: false },
        {
          listTabs: async () => tabs,
          connectTab: async () =>
            makeMockBridge(makeResp({ ok: true, status: 200, data: { code: 500, message: "duplicate prompt" } })),
        }
      )
    ).rejects.toThrow(/创建 Prompt「OrderPrompt」失败/);
  });

  it("reuses findLoginRedirectTab in deleteMenu instead of reporting need_app_tab", async () => {
    const tabs = [
      { id: "ide-1", url: "https://ide.example.com/", title: "IDE" },
      { id: "login-1", url: "https://sit.example.com/admin/#/login", title: "Login" },
    ];
    expect(findLoginRedirectTab(tabs, { editorUrl: "https://ide.example.com/" })?.id).toBe("login-1");

    const openTab = vi.fn();
    const res = await deleteMenu(
      {
        title: "测试菜单",
        previewUrl: "https://sit.example.com/app/demo?ac=demo",
        editorUrl: "https://ide.example.com/",
      },
      {
        listTabs: async () => tabs,
        openTab,
        connectTab: async () =>
          ({
            connection: { close: vi.fn() },
            evaluate: vi.fn(async () => ({
              url: "https://sit.example.com/admin/#/login",
              isLoginPage: true,
              appCode: "",
              authToken: "",
            })),
          }) as unknown as PageBridge,
      }
    );

    expect(openTab).not.toHaveBeenCalled();
    expect(res.success).toBe(false);
    expect(res.status).toBe("need_login");
  });
});
