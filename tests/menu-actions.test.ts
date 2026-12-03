import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  mountMenu,
  deleteMenu,
  pickCandidateAppTab,
  generateShortMessageCode,
  generateMenuPath,
  buildAppPageUrl,
  flattenMenuNodes,
} from "../src/bridge/menu-actions.js";

function createMockAppBridge(handlers: {
  appState: { url: string; isLoginPage: boolean; appCode: string; authToken: string };
  onFetch?: (opts: { url: string; method?: string; headers?: Record<string, string>; body?: any }) => Promise<any>;
}) {
  return {
    connection: { close: vi.fn() },
    evaluate: vi.fn(async () => handlers.appState),
    fetch: vi.fn(async (opts: any) => {
      if (handlers.onFetch) return handlers.onFetch(opts);
      return { ok: true, status: 200, data: {} };
    }),
    reload: vi.fn(async () => {}),
    navigate: vi.fn(async () => {}),
  } as any;
}

describe("menu-actions (mount_menu)", () => {
  it("helper utilities generate valid short codes, paths and flatten trees", () => {
    const code = generateShortMessageCode("Menu");
    expect(code.length).toBeLessThanOrEqual(20);
    expect(/^[A-Za-z0-9]+$/.test(code)).toBe(true);

    expect(generateMenuPath("测试人员管理")).toMatch(/^\/page-[a-z0-9]+$/);
    expect(generateMenuPath("Version Release")).toMatch(/^\/version-release-[a-z0-9]+$/);
    expect(
      buildAppPageUrl(
        "https://sitsprint18.tranzvision.com.cn/app/demoapp/dashboard?ac=demoapp",
        "/test-person",
        "demoapp"
      )
    ).toBe("https://sitsprint18.tranzvision.com.cn/app/test-person?ac=demoapp");
    expect(
      buildAppPageUrl(
        "https://ecrm.example.com/crm/home",
        "/crm/leads",
        "crmapp"
      )
    ).toBe("https://ecrm.example.com/crm/leads?ac=crmapp");
    expect(
      buildAppPageUrl(
        "https://sitsprint18.tranzvision.com.cn/admin/#/dashboard",
        "/page-fzrpy",
        "demoapp"
      )
    ).toBeUndefined();
    expect(
      buildAppPageUrl(
        "https://custom-host.example.com/console/#/home",
        "/page-fzrpy",
        "demoapp"
      )
    ).toBeUndefined();

    const flat = flattenMenuNodes([
      { id: "1", children: [{ id: "2", children: [{ id: "3" }] }] },
      { id: "4" },
    ]);
    expect(flat.map((n) => n.id)).toEqual(["1", "2", "3", "4"]);
  });

  it("pickCandidateAppTab skips IDE, preview, hash-routed 1.0/admin, and blank tabs", () => {
    const tabs = [
      { id: "ide-1", url: "https://sitsprint18ide.tranzvision.com.cn/", isPreview: false },
      { id: "prev-1", url: "https://sitsprint18ide.tranzvision.com.cn/preview", isPreview: true },
      { id: "adm-1", url: "https://sitsprint18.tranzvision.com.cn/admin/#/dashboard", isPreview: false },
      { id: "v1-1", url: "https://custom.example.com/console/#/legacy-app", isPreview: false },
      { id: "blank-1", url: "chrome://newtab/", isPreview: false },
      { id: "app-1", url: "https://sitsprint18.tranzvision.com.cn/app/customer-codex", isPreview: false },
    ];
    expect(
      pickCandidateAppTab(tabs, { editorUrl: "https://sitsprint18ide.tranzvision.com.cn/" })?.id
    ).toBe("app-1");
  });

  it("returns need_app_tab immediately without calling backend APIs when preview.url is empty and no app tab is open", async () => {
    const connectTab = vi.fn();
    const res = await mountMenu(
      {
        pageId: "0-000testpage001",
        title: "测试人员管理",
        editorUrl: "https://sitsprint18ide.tranzvision.com.cn/",
      },
      {
        listTabs: async () => [
          { id: "ide-1", url: "https://sitsprint18ide.tranzvision.com.cn/", isPreview: false },
        ],
        connectTab,
      }
    );

    expect(res.success).toBe(false);
    expect(res.status).toBe("need_app_tab");
    expect(connectTab).not.toHaveBeenCalled();
  });

  it("returns need_login immediately when app tab is on login page", async () => {
    const mockBridge = createMockAppBridge({
      appState: {
        url: "https://sitsprint18.tranzvision.com.cn/admin/#/login",
        isLoginPage: true,
        appCode: "",
        authToken: "",
      },
    });

    const res = await mountMenu(
      {
        pageId: "0-000testpage001",
        title: "测试人员管理",
        previewUrl: "https://sitsprint18.tranzvision.com.cn/app/demoapp/dashboard?ac=demoapp",
      },
      {
        listTabs: async () => [
          {
            id: "app-1",
            url: "https://sitsprint18.tranzvision.com.cn/app/demoapp/dashboard?ac=demoapp",
            isPreview: false,
          },
        ],
        connectTab: async () => mockBridge,
      }
    );

    expect(res.success).toBe(false);
    expect(res.status).toBe("need_login");
    expect(mockBridge.fetch).not.toHaveBeenCalled();
  });

  it("returns already_mounted idempotently when pageId already exists in menu tree", async () => {
    const mockBridge = createMockAppBridge({
      appState: {
        url: "https://sitsprint18.tranzvision.com.cn/app/demoapp/dashboard?ac=demoapp",
        isLoginPage: false,
        appCode: "demoapp",
        authToken: "eyJaaa.eyJbbb.ccc",
      },
      onFetch: async ({ url }) => {
        if (url.includes("/site/app/demoapp/menu")) {
          return {
            ok: true,
            status: 200,
            data: [{ id: "node-1", treeId: "tree-001", pagesId: "0-000testpage001", title: "测试人员管理", type: "ITEM" }],
          };
        }
        if (url.includes("/menuNodesTree")) {
          return {
            ok: true,
            status: 200,
            data: {
              root: [{ Id: "node-1", TreeId: "tree-001", ParentId: "0", Type: "1", Title: "测试人员管理", PagesId: "0-000testpage001", Path: "/test-person" }],
            },
          };
        }
        if (url.includes("/infra/menu/refresh/tree-001")) {
          return { ok: true, status: 200, data: { code: "0" } };
        }
        return { ok: true, status: 200, data: {} };
      },
    });

    const res = await mountMenu(
      { pageId: "0-000testpage001", title: "测试人员管理", reload: false, navigate: false },
      {
        listTabs: async () => [
          { id: "app-1", url: "https://sitsprint18.tranzvision.com.cn/app/demoapp/dashboard", isPreview: false },
        ],
        connectTab: async () => mockBridge,
      }
    );

    expect(res.success).toBe(true);
    expect(res.status).toBe("already_mounted");
    expect(res.treeId).toBe("tree-001");
    expect(res.menuTitle).toBe("测试人员管理");
    expect(mockBridge.fetch.mock.calls.some((c: any[]) => c[0].method === "POST")).toBe(false);
  });

  it("mounts page under a new parent directory, creates messages, refreshes cache, and reloads", async () => {
    const postCalls: Array<{ url: string; body: any; auth?: string }> = [];
    const mockBridge = createMockAppBridge({
      appState: {
        url: "https://sitsprint18.tranzvision.com.cn/app/demoapp/dashboard?ac=demoapp",
        isLoginPage: false,
        appCode: "demoapp",
        authToken: "eyJaaa.eyJbbb.ccc",
      },
      onFetch: async ({ url, method, headers, body }) => {
        if (method === "POST") {
          postCalls.push({ url, body, auth: headers?.Authorization });
        }
        if (url.includes("/site/app/demoapp/menu")) {
          return { ok: true, status: 200, data: [] };
        }
        if (url.includes("/site/apps")) {
          return { ok: true, status: 200, data: [{ code: "demoapp", name: "演示应用" }] };
        }
        if (url.includes("/TZMenuTree/searchList")) {
          return { ok: true, status: 200, data: { root: [{ Id: "tree-demo", Name: "演示应用", Type: "application" }] } };
        }
        if (url.includes("/menuNodesTree")) {
          return { ok: true, status: 200, data: { root: [] } };
        }
        if (url.includes("/TZMessageCollection/searchList")) {
          return { ok: true, status: 200, data: { root: [{ Id: "coll-999", CollectionCode: "TZMenuMsgInfo" }] } };
        }
        if (url.includes("/TZMessageInfo/addObj")) {
          return { ok: true, status: 200, data: { code: "0" } };
        }
        if (url.includes("/TZMenuNode/addObj")) {
          const isDir = body?.data?.["Type-value"] === "0";
          return { ok: true, status: 200, data: { data: { Id: isDir ? "dir-100" : "item-200" } } };
        }
        if (url.includes("/infra/menu/refresh/tree-demo")) {
          return { ok: true, status: 200, data: { code: "0" } };
        }
        return { ok: true, status: 200, data: {} };
      },
    });

    const res = await mountMenu(
      {
        pageId: "0-000new123",
        title: "测试人员管理",
        parentMenu: "测试目录",
        reload: false,
        navigate: false,
      },
      {
        listTabs: async () => [
          { id: "app-1", url: "https://sitsprint18.tranzvision.com.cn/app/demoapp/dashboard", isPreview: false },
        ],
        connectTab: async () => mockBridge,
      }
    );

    expect(res.success).toBe(true);
    expect(res.status).toBe("mounted");
    expect(res.appCode).toBe("demoapp");
    expect(res.treeId).toBe("tree-demo");
    expect(res.parentId).toBe("dir-100");
    expect(res.parentMenu).toBe("测试目录");
    expect(postCalls.length).toBe(4); // dir msg + dir node + item msg + item node
    expect(postCalls[0].auth).toBe("Bearer eyJaaa.eyJbbb.ccc");
    expect(postCalls[3].body.data["PagesId-value"]).toBe("0-000new123");
    expect(postCalls[3].body.data["ParentId-value"]).toBe("dir-100");
    expect(postCalls[3].body.data["Icon-value"]).toBe("center");
  });

  it("auto-remembers preview.url into oasis.config.json when empty", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oasis-mount-test-"));
    const cfgPath = path.join(tmpDir, "oasis.config.json");
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({ port: 9222, editor: { url: "" }, preview: { auto: true, url: "" } }, null, 2),
      "utf-8"
    );
    try {
      const mockBridge = createMockAppBridge({
        appState: {
          url: "https://sitsprint18.tranzvision.com.cn/app/demoapp/dashboard?ac=demoapp",
          isLoginPage: false,
          appCode: "demoapp",
          authToken: "eyJaaa.eyJbbb.ccc",
        },
        onFetch: async ({ url }) => {
          if (url.includes("/site/app/demoapp/menu")) {
            return {
              ok: true,
              status: 200,
              data: [{ id: "node-1", treeId: "tree-001", pagesId: "0-000testpage001", title: "测试人员管理", type: "ITEM" }],
            };
          }
          if (url.includes("/menuNodesTree")) {
            return { ok: true, status: 200, data: { root: [] } };
          }
          return { ok: true, status: 200, data: { code: "0" } };
        },
      });

      const res = await mountMenu(
        {
          pageId: "0-000testpage001",
          title: "测试人员管理",
          reload: false,
          navigate: false,
          workspaceConfigPath: cfgPath,
        },
        {
          listTabs: async () => [
            { id: "app-1", url: "https://sitsprint18.tranzvision.com.cn/app/demoapp/dashboard?ac=demoapp", isPreview: false },
          ],
          connectTab: async () => mockBridge,
        }
      );

      expect(res.success).toBe(true);
      expect(res.savedPreviewUrl).toBe("https://sitsprint18.tranzvision.com.cn/app/demoapp/dashboard?ac=demoapp");
      const savedCfg = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
      expect(savedCfg.preview.url).toBe("https://sitsprint18.tranzvision.com.cn/app/demoapp/dashboard?ac=demoapp");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("returns need_login (not need_app_tab) when opening preview.url redirects to /admin/#/login", async () => {
    let tabOpened = false;
    const mockBridge = createMockAppBridge({
      appState: {
        url: "https://sitsprint18.tranzvision.com.cn/admin/#/login",
        isLoginPage: true,
        appCode: "",
        authToken: "",
      },
    });

    const res = await mountMenu(
      {
        pageId: "0-000testpage001",
        title: "人员信息测试",
        previewUrl: "https://sitsprint18.tranzvision.com.cn/app/demoapp/dashboard?ac=demoapp",
        editorUrl: "https://sitsprint18ide.tranzvision.com.cn/",
      },
      {
        listTabs: async () =>
          tabOpened
            ? [
                { id: "ide-1", url: "https://sitsprint18ide.tranzvision.com.cn/", isPreview: false },
                { id: "login-1", url: "https://sitsprint18.tranzvision.com.cn/admin/#/login", isPreview: false },
              ]
            : [{ id: "ide-1", url: "https://sitsprint18ide.tranzvision.com.cn/", isPreview: false }],
        openTab: async () => {
          tabOpened = true;
          return "login-1";
        },
        connectTab: async () => mockBridge,
      }
    );

    expect(tabOpened).toBe(true);
    expect(res.success).toBe(false);
    expect(res.status).toBe("need_login");
    expect(res.targetId).toBe("login-1");
  });

  it("deleteMenu requires confirmation before deleting and blocks non-empty catalog unless recursive=true", async () => {
    const deleteCalls: string[] = [];
    const mockBridge = createMockAppBridge({
      appState: {
        url: "https://sitsprint18.tranzvision.com.cn/app/demoapp/dashboard?ac=demoapp",
        isLoginPage: false,
        appCode: "demoapp",
        authToken: "eyJaaa.eyJbbb.ccc",
      },
      onFetch: async ({ url, method }) => {
        if (url.includes("/site/app/demoapp/menu")) {
          return { ok: true, status: 200, data: [{ id: "dir-1", treeId: "tree-1", title: "测试目录", type: "CATALOG" }] };
        }
        if (url.includes("/menuNodesTree")) {
          return {
            ok: true,
            status: 200,
            data: {
              root: [
                {
                  Id: "dir-1",
                  TreeId: "tree-1",
                  ParentId: "0",
                  Type: "0",
                  Title: "测试目录",
                  children: [
                    {
                      Id: "item-1",
                      TreeId: "tree-1",
                      ParentId: "dir-1",
                      Type: "1",
                      Title: "临时菜单",
                      PagesId: "0-000tmp001",
                      Path: "/tmp-page",
                    },
                  ],
                },
              ],
            },
          };
        }
        if (method === "POST" && url.includes("/deleteObj/")) {
          deleteCalls.push(url);
          return { ok: true, status: 200, data: { code: "0" } };
        }
        return { ok: true, status: 200, data: { code: "0" } };
      },
    });

    const deps = {
      listTabs: async () => [
        { id: "app-1", url: "https://sitsprint18.tranzvision.com.cn/app/demoapp/dashboard?ac=demoapp", isPreview: false },
      ],
      connectTab: async () => mockBridge,
    };

    // 1. 删除非空目录默认拦截
    const blocked = await deleteMenu({ title: "测试目录", reload: false }, deps);
    expect(blocked.success).toBe(false);
    expect(blocked.status).toBe("has_children");
    expect(deleteCalls).toHaveLength(0);

    // 2. 不传 confirm 仅预览待删清单，不调用 deleteObj
    const preview = await deleteMenu({ title: "测试目录", recursive: true, reload: false }, deps);
    expect(preview.success).toBe(false);
    expect(preview.status).toBe("confirmation_required");
    expect(preview.targets?.map((t) => t.id)).toEqual(["item-1", "dir-1"]);
    expect(deleteCalls).toHaveLength(0);

    // 3. confirm=true 时按子先父后顺序执行删除并刷新缓存
    const deleted = await deleteMenu({ title: "测试目录", recursive: true, confirm: true, reload: false }, deps);
    expect(deleted.success).toBe(true);
    expect(deleted.status).toBe("deleted");
    expect(deleted.deletedCount).toBe(2);
    expect(deleteCalls).toEqual([
      "/admin/api/menu/TZMenuTree/TZMenuTree/tree-1/TZMenuNode/deleteObj/item-1",
      "/admin/api/menu/TZMenuTree/TZMenuTree/tree-1/TZMenuNode/deleteObj/dir-1",
    ]);
  });
});
