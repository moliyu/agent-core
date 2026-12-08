import { describe, it, expect, vi } from "vitest";
import { ensureMessages, deleteMessages } from "../src/bridge/message-actions.js";
import { allOasisTools } from "../src/tools/oasis-editor-tools.js";

function createMockPageBridge(options: {
  url?: string;
  isLoginPage?: boolean;
  apiBase?: string;
  onFetch: (req: { url: string; method?: string; body?: any }) => {
    ok: boolean;
    status: number;
    data: any;
  };
}) {
  const close = vi.fn();
  const fetch = vi.fn(async (req: any) => options.onFetch(req));
  const evaluate = vi.fn(async () => ({
    url: options.url || "https://sitsprint18.tranzvision.com.cn/admin/#/system-config/message",
    isLoginPage: Boolean(options.isLoginPage),
    authToken: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZG1pbiJ9.sig",
    apiBase: options.apiBase ?? "",
  }));
  return {
    connection: { close },
    fetch,
    evaluate,
  } as any;
}

const adminTabs = async () => [
  {
    id: "tab-admin",
    title: "消息集合管理",
    url: "https://sitsprint18.tranzvision.com.cn/admin/#/system-config/message",
  },
];

describe("ensureMessages & deleteMessages", () => {
  it("inspects BM message collections and detects mounted special common BE", async () => {
    const mockBridge = createMockPageBridge({
      onFetch: ({ url, body }) => {
        if (url.includes("/getAllCollection") && body?.bm === "OrderBM") {
          return {
            ok: true,
            status: 200,
            data: {
              data: {
                Order: { Order: "订单", Name: "订单名称" },
                common: { add: "新增", save: "保存", cancel: "取消" },
              },
            },
          };
        }
        return { ok: false, status: 404, data: {} };
      },
    });

    const res = await ensureMessages(
      { bmName: "OrderBM" },
      { listTabs: adminTabs, connectTab: async () => mockBridge }
    );

    expect(res.success).toBe(true);
    expect(res.status).toBe("inspected");
    expect(res.collections?.Order?.Name).toBe("订单名称");
    expect(res.collections?.common?.add).toBe("新增");
    expect(mockBridge.connection.close).toHaveBeenCalledTimes(1);
  });

  it("creates collection with self-reference label and idempotently writes zh-CN & en entries without cache refresh", async () => {
    const calls: Array<{ url: string; method: string; body?: any }> = [];
    const mockBridge = createMockPageBridge({
      onFetch: ({ url, method = "GET", body }) => {
        calls.push({ url, method, body });
        if (url.includes("/system/TZMessageCollection/TZMessageCollection/searchList")) {
          return { ok: true, status: 200, data: { data: { root: [] } } };
        }
        if (url.endsWith("/system/TZMessageCollection/TZMessageCollection/addObj")) {
          return { ok: true, status: 200, data: { data: { Id: "COL_99" } } };
        }
        if (url.includes("/COL_99/TZMessageInfo/searchList")) {
          return {
            ok: true,
            status: 200,
            data: {
              data: {
                root: [
                  {
                    Id: "M_EXIST",
                    MessageCode: "PageTitle",
                    TagCode: "Order.PageTitle",
                    Lanuage: "zh-CN",
                    MessageDesc: "订单管理",
                  },
                ],
              },
            },
          };
        }
        if (url.includes("/COL_99/TZMessageInfo/addObj")) {
          return { ok: true, status: 200, data: { data: { Id: "M_NEW" } } };
        }
        return { ok: false, status: 404, data: {} };
      },
    });

    const res = await ensureMessages(
      {
        collectionCode: "Order",
        collectionDesc: "订单",
        items: [
          { code: "PageTitle", zhCN: "订单管理", en: "Order Management" },
          { code: "SubmitBtn", zhCN: "提交订单", en: "Submit Order" },
        ],
      },
      { listTabs: adminTabs, connectTab: async () => mockBridge }
    );

    expect(res.success).toBe(true);
    expect(res.status).toBe("ensured");
    expect(res.createdCollection).toBe(true);
    expect(res.collectionId).toBe("COL_99");
    expect(res.items).toEqual([
      {
        code: "PageTitle",
        tagCode: "Order.PageTitle",
        propValue: { _type: "MessageCollection", value: "Order.PageTitle" },
        createdLanguages: ["en"],
        existingLanguages: ["zh-CN"],
      },
      {
        code: "SubmitBtn",
        tagCode: "Order.SubmitBtn",
        propValue: { _type: "MessageCollection", value: "Order.SubmitBtn" },
        createdLanguages: ["zh-CN", "en"],
        existingLanguages: [],
      },
    ]);

    // 确认写了自引用分组词条 + 缺失的 3 条语言记录，共 4 次 TZMessageInfo/addObj
    const infoAdds = calls.filter((c) => c.url.includes("/TZMessageInfo/addObj"));
    expect(infoAdds).toHaveLength(4);
    expect(infoAdds[0].body.data).toMatchObject({
      "MessageCode-value": "Order",
      "MessageDesc-value": "订单",
      "TagCode-value": "Order.Order",
      "Lanuage-value": "zh-CN",
    });
    expect(calls.some((c) => /refresh|cache/i.test(c.url))).toBe(false);
  });

  it("works directly via IDE tab using extracted apiBase without needing an admin tab", async () => {
    const requestedUrls: string[] = [];
    const mockBridge = createMockPageBridge({
      url: "https://sitsprint18ide.tranzvision.com.cn/",
      apiBase: "https://sitsprint18.tranzvision.com.cn/admin/api",
      onFetch: ({ url }) => {
        requestedUrls.push(url);
        return {
          ok: true,
          status: 200,
          data: { data: { TZTestPerson: { TestMessageCollection: "测试消息集合" } } },
        };
      },
    });

    const res = await ensureMessages(
      { bmName: "TZTestPerson", editorUrl: "https://sitsprint18ide.tranzvision.com.cn/" },
      {
        listTabs: async () => [
          { id: "tab-ide", title: "IDE", url: "https://sitsprint18ide.tranzvision.com.cn/" },
        ],
        connectTab: async () => mockBridge,
      }
    );

    expect(res.success).toBe(true);
    expect(res.targetId).toBe("tab-ide");
    expect(res.collections?.TZTestPerson?.TestMessageCollection).toBe("测试消息集合");
    expect(requestedUrls[0]).toBe(
      "https://sitsprint18.tranzvision.com.cn/admin/api/system/TZMessageCollection/TZMessageCollection/getAllCollection"
    );
  });

  it("requires confirmation before deleting message codes and deletes all matched language rows on confirm=true", async () => {
    const deletedCalls: Array<{ url: string; body: any }> = [];
    const makeBridge = () =>
      createMockPageBridge({
        onFetch: ({ url, body }) => {
          if (url.includes("/TZMessageCollection/searchList")) {
            return { ok: true, status: 200, data: { data: { root: [{ Id: "COL_1", CollectionCode: "Order" }] } } };
          }
          if (url.includes("/COL_1/TZMessageInfo/searchList")) {
            return {
              ok: true,
              status: 200,
              data: {
                data: {
                  root: [
                    { Id: "M_1", MessageCode: "SubmitBtn", TagCode: "Order.SubmitBtn", Lanuage: "zh-CN", MessageDesc: "提交" },
                    { Id: "M_2", MessageCode: "SubmitBtn", TagCode: "Order.SubmitBtn", Lanuage: "en", MessageDesc: "Submit" },
                    { Id: "M_3", MessageCode: "KeepMe", TagCode: "Order.KeepMe", Lanuage: "zh-CN", MessageDesc: "保留" },
                  ],
                },
              },
            };
          }
          if (url.includes("/deleteMessageInfo")) {
            deletedCalls.push({ url, body });
            return { ok: true, status: 200, data: { code: "0" } };
          }
          return { ok: false, status: 404, data: {} };
        },
      });

    // Step 1: 预览确认
    const preview = await deleteMessages(
      { collectionCode: "Order", codes: ["SubmitBtn"] },
      { listTabs: adminTabs, connectTab: async () => makeBridge() }
    );
    expect(preview.success).toBe(false);
    expect(preview.status).toBe("confirmation_required");
    expect(preview.targets).toHaveLength(2);
    expect(deletedCalls).toHaveLength(0);

    // Step 2: confirm=true 执行删除
    const confirmed = await deleteMessages(
      { collectionCode: "Order", codes: ["SubmitBtn"], confirm: true },
      { listTabs: adminTabs, connectTab: async () => makeBridge() }
    );
    expect(confirmed.success).toBe(true);
    expect(confirmed.status).toBe("deleted");
    expect(confirmed.deletedCount).toBe(2);
    expect(confirmed.deletedCollection).toBe(false);
    expect(deletedCalls).toEqual([
      {
        url: "/admin/api/system/TZMessageCollection/TZMessageCollection/COL_1/TZMessageInfo/deleteMessageInfo",
        body: { data: "M_1", dataset: "" },
      },
      {
        url: "/admin/api/system/TZMessageCollection/TZMessageCollection/COL_1/TZMessageInfo/deleteMessageInfo",
        body: { data: "M_2", dataset: "" },
      },
    ]);
  });

  it("deletes child entries first then collection when deleteCollection=true and confirm=true", async () => {
    const deletedCalls: Array<{ url: string; body: any }> = [];
    const mockBridge = createMockPageBridge({
      onFetch: ({ url, body }) => {
        if (url.includes("/TZMessageCollection/searchList")) {
          return { ok: true, status: 200, data: { data: { root: [{ Id: "COL_DEL", CollectionCode: "TempMsg" }] } } };
        }
        if (url.includes("/COL_DEL/TZMessageInfo/searchList")) {
          return {
            ok: true,
            status: 200,
            data: {
              data: {
                root: [
                  { Id: "M_10", MessageCode: "Title", TagCode: "TempMsg.Title", Lanuage: "zh-CN", MessageDesc: "标题" },
                ],
              },
            },
          };
        }
        if (url.includes("/deleteMessageInfo") || url.includes("/deleteMessageCollection")) {
          deletedCalls.push({ url, body });
          return { ok: true, status: 200, data: { code: "0" } };
        }
        return { ok: false, status: 404, data: {} };
      },
    });

    const res = await deleteMessages(
      { collectionCode: "TempMsg", deleteCollection: true, confirm: true },
      { listTabs: adminTabs, connectTab: async () => mockBridge }
    );

    expect(res.success).toBe(true);
    expect(res.status).toBe("deleted");
    expect(res.deletedCount).toBe(1);
    expect(res.deletedCollection).toBe(true);
    expect(deletedCalls).toEqual([
      {
        url: "/admin/api/system/TZMessageCollection/TZMessageCollection/COL_DEL/TZMessageInfo/deleteMessageInfo",
        body: { data: "M_10", dataset: "" },
      },
      {
        url: "/admin/api/system/TZMessageCollection/TZMessageCollection/deleteMessageCollection",
        body: { data: "COL_DEL", dataset: "" },
      },
    ]);
  });

  it("registers ensure_messages and delete_messages in allOasisTools", () => {
    const ensureTool = allOasisTools.find((t) => t.name === "ensure_messages");
    const deleteTool = allOasisTools.find((t) => t.name === "delete_messages");
    expect(ensureTool).toBeDefined();
    expect(ensureTool?.requiresEditor).toBe(false);
    expect(deleteTool).toBeDefined();
    expect(deleteTool?.requiresEditor).toBe(false);
  });
});
