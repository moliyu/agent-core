import { describe, it, expect, vi } from "vitest";
import { ensureTransforms, deleteTransforms } from "../src/bridge/transform-actions.js";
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
    url: options.url || "https://sitsprint18ide.tranzvision.com.cn/",
    isLoginPage: Boolean(options.isLoginPage),
    authToken: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZG1pbiJ9.sig",
    apiBase: options.apiBase ?? "https://sitsprint18.tranzvision.com.cn/admin/api",
  }));
  return {
    connection: { close },
    fetch,
    evaluate,
  } as any;
}

const ideTabs = async () => [
  {
    id: "tab-ide",
    title: "IDE",
    url: "https://sitsprint18ide.tranzvision.com.cn/",
  },
];

describe("ensureTransforms & deleteTransforms", () => {
  it("searches transform collections by keyword via IDE tab directly", async () => {
    const requestedUrls: string[] = [];
    const mockBridge = createMockPageBridge({
      onFetch: ({ url }) => {
        requestedUrls.push(url);
        return {
          ok: true,
          status: 200,
          data: {
            code: "0",
            data: [
              { id: "1", code: "PERSON_GENDER", name: "性别" },
              { id: "2", code: "ORDER_STATUS", name: "订单状态" },
              { id: "3", code: "ORDER_TYPE", name: "订单类型" },
            ],
          },
        };
      },
    });

    const res = await ensureTransforms(
      { keyword: "订单", editorUrl: "https://sitsprint18ide.tranzvision.com.cn/" },
      { listTabs: ideTabs, connectTab: async () => mockBridge }
    );

    expect(res.success).toBe(true);
    expect(res.status).toBe("searched");
    expect(res.totalCollections).toBe(2);
    expect(res.collections?.map((c) => c.code)).toEqual(["ORDER_STATUS", "ORDER_TYPE"]);
    expect(requestedUrls[0]).toBe("https://sitsprint18.tranzvision.com.cn/admin/api/transform/summary");
  });

  it("creates transform collection, idempotently writes TZTransformInfo and optional English TZTransformLng", async () => {
    const calls: Array<{ url: string; method: string; body?: any }> = [];
    const mockBridge = createMockPageBridge({
      onFetch: ({ url, method = "GET", body }) => {
        calls.push({ url, method, body });
        if (url.includes("/TZTransformCollection/searchList")) {
          return { ok: true, status: 200, data: { code: "0", data: { root: [] } } };
        }
        if (url.endsWith("/TZTransformCollection/addObj")) {
          return { ok: true, status: 200, data: { code: "0", data: { Id: "TF_100" } } };
        }
        if (url.includes("/TF_100/TZTransformInfo/searchList")) {
          return {
            ok: true,
            status: 200,
            data: { code: "0", data: { root: [{ Id: "I_1", TransformValue: "DRAFT", ParTransValue: "" }] } },
          };
        }
        if (url.includes("/TF_100/TZTransformLng/searchList")) {
          return { ok: true, status: 200, data: { code: "0", data: { root: [] } } };
        }
        if (url.includes("/TZTransformInfo/addObj") || url.includes("/TZTransformLng/addObj")) {
          return { ok: true, status: 200, data: { code: "0", data: { Id: "NEW_ID" } } };
        }
        return { ok: false, status: 404, data: {} };
      },
    });

    const res = await ensureTransforms(
      {
        collectionCode: "ORDER_STATUS",
        collectionDesc: "订单状态",
        items: [
          { value: "DRAFT", label: "草稿", enLabel: "Draft" },
          { value: "PAID", label: "已支付", longLabel: "订单已支付", enLabel: "Paid", sort: 2 },
        ],
      },
      { listTabs: ideTabs, connectTab: async () => mockBridge }
    );

    expect(res.success).toBe(true);
    expect(res.status).toBe("ensured");
    expect(res.createdCollection).toBe(true);
    expect(res.collectionId).toBe("TF_100");
    expect(res.items).toEqual([
      { value: "DRAFT", label: "草稿", status: "existing", createdEn: true },
      { value: "PAID", label: "已支付", status: "created", createdEn: true },
    ]);

    const infoAdds = calls.filter((c) => c.url.includes("/TZTransformInfo/addObj"));
    expect(infoAdds).toHaveLength(1);
    expect(infoAdds[0].body.data).toMatchObject({
      "CollectionId-value": "TF_100",
      "TransformValue-value": "PAID",
      "TransformLabel-value": "已支付",
      "TransformLongLabel-value": "订单已支付",
      "Sort-value": "2",
      "Active-value": "Y",
    });

    const lngAdds = calls.filter((c) => c.url.includes("/TZTransformLng/addObj"));
    expect(lngAdds).toHaveLength(2);
    expect(lngAdds[1].body.data).toMatchObject({
      "TransformValue-value": "PAID",
      "TransformLabel-value": "Paid",
      "Language-value": "en",
    });
  });

  it("requires confirmation before deleting transform items or collection", async () => {
    const deletedUrls: string[] = [];
    const makeBridge = () =>
      createMockPageBridge({
        onFetch: ({ url }) => {
          if (url.includes("/TZTransformCollection/searchList")) {
            return {
              ok: true,
              status: 200,
              data: { code: "0", data: { root: [{ Id: "TF_DEL", CollectionCode: "TEMP_TF" }] } },
            };
          }
          if (url.includes("/TF_DEL/TZTransformInfo/searchList")) {
            return {
              ok: true,
              status: 200,
              data: {
                code: "0",
                data: {
                  root: [
                    { Id: "I_10", TransformValue: "A", TransformLabel: "甲" },
                    { Id: "I_11", TransformValue: "B", TransformLabel: "乙" },
                  ],
                },
              },
            };
          }
          if (url.includes("/deleteObj/")) {
            deletedUrls.push(url);
            return { ok: true, status: 200, data: { code: "0" } };
          }
          return { ok: false, status: 404, data: {} };
        },
      });

    // Step 1: preview
    const preview = await deleteTransforms(
      { collectionCode: "TEMP_TF", deleteCollection: true },
      { listTabs: ideTabs, connectTab: async () => makeBridge() }
    );
    expect(preview.success).toBe(false);
    expect(preview.status).toBe("confirmation_required");
    expect(preview.targets).toHaveLength(2);
    expect(deletedUrls).toHaveLength(0);

    // Step 2: confirm
    const confirmed = await deleteTransforms(
      { collectionCode: "TEMP_TF", deleteCollection: true, confirm: true },
      { listTabs: ideTabs, connectTab: async () => makeBridge() }
    );
    expect(confirmed.success).toBe(true);
    expect(confirmed.status).toBe("deleted");
    expect(confirmed.deletedCount).toBe(2);
    expect(confirmed.deletedCollection).toBe(true);
    expect(deletedUrls).toEqual([
      "https://sitsprint18.tranzvision.com.cn/admin/api/system/TZTransform/TZTransformCollection/TZTransformCollection/TF_DEL/TZTransformInfo/deleteObj/I_10",
      "https://sitsprint18.tranzvision.com.cn/admin/api/system/TZTransform/TZTransformCollection/TZTransformCollection/TF_DEL/TZTransformInfo/deleteObj/I_11",
      "https://sitsprint18.tranzvision.com.cn/admin/api/system/TZTransform/TZTransformCollection/TZTransformCollection/deleteObj/TF_DEL",
    ]);
  });

  it("registers ensure_transforms and delete_transforms in allOasisTools", () => {
    const ensureTool = allOasisTools.find((t) => t.name === "ensure_transforms");
    const deleteTool = allOasisTools.find((t) => t.name === "delete_transforms");
    expect(ensureTool).toBeDefined();
    expect(ensureTool?.requiresEditor).toBe(false);
    expect(deleteTool).toBeDefined();
    expect(deleteTool?.requiresEditor).toBe(false);
  });
});
