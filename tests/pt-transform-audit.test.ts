import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, vi } from "vitest";
import { allOasisTools } from "../src/tools/oasis-editor-tools.js";
import { ensureTransforms, deleteTransforms } from "../src/bridge/transform-actions.js";
import { createPrompt } from "../src/bridge/prompt-actions.js";
import {
  extractCreatedId,
  extractRows,
  isBusinessError,
  isUnauthorizedResponse,
  unwrapJsonPayload,
} from "../src/bridge/oasis-admin-client.js";

const inspectBe = allOasisTools.find((t) => t.name === "inspect_be")!;

function runInspect(request: (req: any) => Promise<any>, args: Record<string, unknown>) {
  const editor = {
    pageBridge: {
      evaluate: async (script: string) => {
        const fakeWindow = {
          __OASIS_UI_EDITOR_BRIDGE__: { getAvailability: () => ({ ok: true }), request },
        };
        return await new Function("window", `return (${script});`)(fakeWindow);
      },
    },
  } as any;
  return inspectBe.execute(editor, inspectBe.parameters.parse(args));
}

function parseTzParams(url: string): Record<string, any> {
  const raw = url.split("tzParams=")[1];
  return JSON.parse(decodeURIComponent(raw));
}

function createMockPageBridge(options: {
  url?: string;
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
    isLoginPage: false,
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
  { id: "tab-ide", title: "IDE", url: "https://sitsprint18ide.tranzvision.com.cn/" },
];

describe("PT & Transform audit fixes (E1-E11)", () => {
  it("E1 & E2: uses operator 07 (LIKE) and 12 (IS NOT NULL) across all inspect_be promptSearch paths", async () => {
    // 1. beKeyword Chinese + fallback to TZBENamePrompt
    const zhFbUrls: string[] = [];
    await runInspect(
      async (req) => {
        zhFbUrls.push(req.url);
        if (req.url.includes("TZMetaBMBEConfigPrompt")) return { ok: false, status: 500 };
        return { ok: true, data: { total: 0, root: [] } };
      },
      { beKeyword: "订单", onlyChildBe: true }
    );
    expect(parseTzParams(zhFbUrls[0]).condition).toMatchObject({
      "beComments-operator": "07",
      "beComments-value": "订单",
      "ParentBeName-operator": "12",
      "ParentBeName-value": "",
    });
    expect(parseTzParams(zhFbUrls[1]).condition).toMatchObject({
      "BEName-operator": "07",
      "BEName-value": "订单",
      "ParentBeName-operator": "12",
      "ParentBeName-value": "",
    });

    // 2. listAttachmentReady 403 -> childFileBes (07 + 12) -> standaloneFileBes (07)
    const attUrls: string[] = [];
    await runInspect(
      async (req) => {
        attUrls.push(req.url);
        if (req.url.includes("TZBeAttachmentConfig/searchList")) return { ok: false, status: 403 };
        return { ok: true, data: { total: 0, root: [] } };
      },
      { listAttachmentReady: true }
    );
    const promptAttUrls = attUrls.filter((u) => u.includes("TZMetaBMBEConfigPrompt"));
    expect(parseTzParams(promptAttUrls[0]).condition).toMatchObject({
      "BEName-operator": "07",
      "BEName-value": "File",
      "ParentBeName-operator": "12",
      "ParentBeName-value": "",
    });
    expect(parseTzParams(promptAttUrls[1]).condition).toMatchObject({
      "BEName-operator": "07",
      "BEName-value": "File",
    });

    // 3. BM list keyword (English + fallback BmConfiguration, and Chinese)
    const bmEnUrls: string[] = [];
    await runInspect(
      async (req) => {
        bmEnUrls.push(req.url);
        if (req.url.includes("TZBMNamePrompt")) return { ok: false, status: 500 };
        return { ok: true, data: { total: 0, root: [] } };
      },
      { keyword: "Order" }
    );
    expect(parseTzParams(bmEnUrls[0]).condition).toMatchObject({
      "Name-operator": "07",
      "Name-value": "Order",
    });
    expect(parseTzParams(bmEnUrls[1]).condition).toMatchObject({
      "Name-operator": "07",
      "Name-value": "Order",
    });

    const bmZhUrls: string[] = [];
    await runInspect(
      async (req) => {
        bmZhUrls.push(req.url);
        return { ok: true, data: { total: 0, root: [] } };
      },
      { keyword: "订单" }
    );
    expect(parseTzParams(bmZhUrls[0]).condition).toMatchObject({
      "Comments-operator": "07",
      "Comments-value": "订单",
    });
  });

  it("E3: triggers parent TZTransformCollection updateObj after child writes/deletes and warns on full collection delete", async () => {
    const calls: Array<{ url: string; method: string; body?: any }> = [];
    const mockBridge = createMockPageBridge({
      onFetch: ({ url, method = "GET", body }) => {
        calls.push({ url, method, body });
        if (url.includes("/TZTransformCollection/searchList")) {
          return {
            ok: true,
            status: 200,
            data: {
              code: "0",
              data: {
                root: [
                  {
                    Id: "TF_1",
                    CollectionCode: "STATUS_CODE",
                    CollectionDesc: "状态",
                    Active: "Y",
                    ModificationNumber: 7,
                  },
                ],
              },
            },
          };
        }
        if (url.includes("/TF_1/TZTransformInfo/searchList")) {
          return { ok: true, status: 200, data: { code: "0", data: { root: [] } } };
        }
        if (url.includes("/TF_1/TZTransformLng/searchList")) {
          return { ok: true, status: 200, data: { code: "0", data: { root: [] } } };
        }
        if (url.includes("/TZTransformInfo/addObj") || url.includes("/TZTransformCollection/updateObj/TF_1")) {
          return { ok: true, status: 200, data: { code: "0", data: { Id: "OK" } } };
        }
        return { ok: false, status: 404, data: {} };
      },
    });

    const ensureRes = await ensureTransforms(
      { collectionCode: "STATUS_CODE", items: [{ value: "OPEN", label: "开启" }] },
      { listTabs: ideTabs, connectTab: async () => mockBridge }
    );
    expect(ensureRes.success).toBe(true);
    const updateCall = calls.find((c) => c.url.includes("/TZTransformCollection/updateObj/TF_1"));
    expect(updateCall).toBeDefined();
    expect(updateCall?.method).toBe("POST");
    expect(updateCall?.body?.data).toMatchObject({
      "Id-value": "TF_1",
      "ModificationNumber-value": "7",
      "CollectionCode-value": "STATUS_CODE",
    });

    // Partial delete triggers updateObj
    const delCalls: Array<{ url: string; method: string; body?: any }> = [];
    const partialDelBridge = createMockPageBridge({
      onFetch: ({ url, method = "GET", body }) => {
        delCalls.push({ url, method, body });
        if (url.includes("/TZTransformCollection/searchList")) {
          return {
            ok: true,
            status: 200,
            data: {
              code: "0",
              data: {
                root: [
                  {
                    Id: "TF_1",
                    CollectionCode: "STATUS_CODE",
                    CollectionDesc: "状态",
                    Active: "Y",
                    ModificationNumber: 8,
                  },
                ],
              },
            },
          };
        }
        if (url.includes("/TF_1/TZTransformInfo/searchList")) {
          return {
            ok: true,
            status: 200,
            data: { code: "0", data: { root: [{ Id: "I_1", TransformValue: "OPEN", TransformLabel: "开启" }] } },
          };
        }
        if (url.includes("/deleteObj/") || url.includes("/updateObj/TF_1")) {
          return { ok: true, status: 200, data: { code: "0" } };
        }
        return { ok: false, status: 404, data: {} };
      },
    });
    const partialRes = await deleteTransforms(
      { collectionCode: "STATUS_CODE", values: ["OPEN"], confirm: true },
      { listTabs: ideTabs, connectTab: async () => partialDelBridge }
    );
    expect(partialRes.success).toBe(true);
    expect(delCalls.some((c) => c.url.includes("/TZTransformCollection/updateObj/TF_1"))).toBe(true);

    // Full collection delete warns about beforeDeleteEntity Redis cache residue
    const fullDelBridge = createMockPageBridge({
      onFetch: ({ url }) => {
        if (url.includes("/TZTransformCollection/searchList")) {
          return {
            ok: true,
            status: 200,
            data: { code: "0", data: { root: [{ Id: "TF_1", CollectionCode: "STATUS_CODE" }] } },
          };
        }
        if (url.includes("/TF_1/TZTransformInfo/searchList")) {
          return {
            ok: true,
            status: 200,
            data: { code: "0", data: { root: [{ Id: "I_1", TransformValue: "OPEN", TransformLabel: "开启" }] } },
          };
        }
        if (url.includes("/deleteObj/")) return { ok: true, status: 200, data: { code: "0" } };
        return { ok: false, status: 404, data: {} };
      },
    });
    const fullRes = await deleteTransforms(
      { collectionCode: "STATUS_CODE", deleteCollection: true, confirm: true },
      { listTabs: ideTabs, connectTab: async () => fullDelBridge }
    );
    expect(fullRes.success).toBe(true);
    expect(fullRes.message).toMatch(/beforeDeleteEntity|Redis/);
  });

  it("E5: warns on first page when serverTotal === 100 (maxPrompt=100 cap)", async () => {
    const res = await runInspect(
      async (req) => {
        const tz = parseTzParams(req.url);
        const start = (tz.page - 1) * tz.limit;
        const remaining = Math.max(0, 100 - start);
        const count = Math.min(tz.limit, remaining);
        const rows = Array.from({ length: count }, (_, i) => ({
          BMName: `OrderBM_${start + i}`,
          BEName: `OrderEntity_${start + i}`,
          ParentBeName: "",
          beComments: "订单",
        }));
        return { ok: true, data: { total: 100, root: rows } };
      },
      { beKeyword: "Order", offset: 0, limit: 50 }
    );
    expect(res.truncated).toBe(true);
    expect((res.warnings || []).join("\n")).toContain("maxPrompt=100");
  });

  it("extractRows/extractCreatedId/isBusinessError handle stringified JSON responses", () => {
    const listStr = JSON.stringify({
      code: "0",
      data: { total: 1, root: [{ Id: "409554498158594", Name: "TZTestPerson" }] },
    });
    expect(extractRows(listStr)).toEqual([{ Id: "409554498158594", Name: "TZTestPerson" }]);
    expect(extractCreatedId(JSON.stringify({ code: "0", data: { Id: "PT_99" } }))).toBe("PT_99");
    expect(isBusinessError({ ok: true, status: 200, data: JSON.stringify({ code: "1012", msg: "err" }) })).toBe(true);
    expect(isBusinessError({ ok: true, status: 200, data: listStr })).toBe(false);
    expect(isUnauthorizedResponse({ ok: true, status: 200, data: JSON.stringify({ code: "401" }) })).toBe(true);
    expect(unwrapJsonPayload("plain text")).toBe("plain text");
  });

  it("E6: inspect_be(transformCode) checks response errors, filters null placeholders, and supports optional language", async () => {
    const urls: string[] = [];
    const okRes = await runInspect(
      async (req) => {
        urls.push(req.url);
        return {
          ok: true,
          data: [
            { value: null, label: null },
            { value: "1", label: "启用" },
          ],
        };
      },
      { transformCode: "STATUS", language: "zh-CN" }
    );
    expect(urls[0]).toBe("/system/TZTransform/transform/STATUS/zh-CN");
    expect(okRes.transformOptions).toEqual([{ value: "1", label: "启用" }]);

    // Default language stays ZHS for backward compatibility; error produces warning via checkResp
    const errUrls: string[] = [];
    const errRes = await runInspect(
      async (req) => {
        errUrls.push(req.url);
        return { ok: false, status: 500, data: { msg: "db error" } };
      },
      { transformCode: "BROKEN_TF" }
    );
    expect(errUrls[0]).toBe("/system/TZTransform/transform/BROKEN_TF/ZHS");
    expect((errRes.warnings || []).join("\n")).toContain("HTTP 500");
  });

  it("E7: createPrompt fetches PTBEName and writes nested promptTableName to TransformCode-value when controlType is prompt", async () => {
    const calls: Array<{ url: string; method: string; body?: any }> = [];
    const mockBridge = createMockPageBridge({
      onFetch: ({ url, method = "GET", body }) => {
        calls.push({ url, method, body });
        if (url.includes("/prompt/TZPrompt/TZPrompt/searchList")) {
          return { ok: true, status: 200, data: { data: { root: [] } } };
        }
        if (url.includes("/metadata/TZMetaBE/TZMetaBE/searchList")) {
          return { ok: true, status: 200, data: { data: { root: [{ Id: "BE_1", Name: "Order" }] } } };
        }
        if (url.includes("/BE_1/TZMetaField/searchList")) {
          return {
            ok: true,
            status: 200,
            data: {
              data: {
                root: [
                  { Id: "F_ID", Name: "Id", ControlType: "string", Type: "Varchar" },
                  { Id: "F_NAME", Name: "Name", ControlType: "string", Type: "Varchar" },
                  {
                    Id: "F_CUST",
                    Name: "CustomerId",
                    ControlType: "prompt",
                    PTBEName: "CustomerSelectPrompt",
                    TransformCode: "WRONG_TRANSFORM",
                    Type: "Varchar",
                  },
                  {
                    Id: "F_OWNER",
                    Name: "OwnerId",
                    ControlType: "prompt",
                    PTBEName: "DefaultOwnerPrompt",
                    Type: "Varchar",
                  },
                ],
              },
            },
          };
        }
        if (url.endsWith("/prompt/TZPrompt/TZPrompt/addObj")) {
          return { ok: true, status: 200, data: { data: { Id: "PT_1" } } };
        }
        if (url.includes("/TZPromptField/addObj")) {
          return { ok: true, status: 200, data: { data: { Id: "PTF_1" } } };
        }
        return { ok: true, status: 200, data: { data: { root: [] } } };
      },
    });

    const res = await createPrompt(
      {
        name: "OrderPrompt",
        beName: "Order",
        labelField: "Name",
        ensureMessages: false,
        fields: [
          { fieldName: "Name", display: true },
          { fieldName: "CustomerId", display: true },
          { fieldName: "OwnerId", display: true, promptTableName: "CustomOwnerPrompt" },
        ],
      },
      { listTabs: ideTabs, connectTab: async () => mockBridge }
    );
    expect(res.success).toBe(true);

    const metaFieldCall = calls.find((c) => c.url.includes("/BE_1/TZMetaField/searchList"));
    expect(parseTzParams(metaFieldCall!.url).resultFld).toContain("PTBEName");

    const fieldAdds = calls.filter((c) => c.url.includes("/TZPromptField/addObj"));
    const custAdd = fieldAdds.find((c) => c.body.data["FieldId-value"] === "F_CUST");
    const ownerAdd = fieldAdds.find((c) => c.body.data["FieldId-value"] === "F_OWNER");
    expect(custAdd?.body.data["TransformCode-value"]).toBe("CustomerSelectPrompt");
    expect(ownerAdd?.body.data["TransformCode-value"]).toBe("CustomOwnerPrompt");
  });

  it("E8: createPrompt rejects name conflict when existing Prompt is bound to a different BE", async () => {
    const mockBridge = createMockPageBridge({
      onFetch: ({ url }) => {
        if (url.includes("/prompt/TZPrompt/TZPrompt/searchList")) {
          return {
            ok: true,
            status: 200,
            data: {
              data: {
                root: [
                  {
                    Id: "PT_EXIST",
                    Name: "SharedPromptName",
                    BeName: "OtherEntity",
                    BeId: "BE_OTHER",
                    LabelFieldName: "Name",
                    ValueFieldName: "Id",
                  },
                ],
              },
            },
          };
        }
        return { ok: false, status: 404, data: {} };
      },
    });

    await expect(
      createPrompt(
        { name: "SharedPromptName", beName: "Order", labelField: "OrderName" },
        { listTabs: ideTabs, connectTab: async () => mockBridge }
      )
    ).rejects.toThrow(/OtherEntity.*Order|冲突/);
  });

  it("E9: inspect_be(beName) degrades to @PermissionFree /prompt/summary when TZPrompt/searchList returns 403", async () => {
    const urls: string[] = [];
    const res = await runInspect(
      async (req) => {
        urls.push(req.url);
        if (req.url.includes("/business-entities/field")) return { ok: true, data: [{ name: "Id" }] };
        if (req.url.includes("/business-entities/dataset")) return { ok: true, data: [] };
        if (req.url.includes("/prompt/TZPrompt/TZPrompt/searchList")) {
          return { ok: false, status: 403, data: { msg: "forbidden" } };
        }
        if (req.url === "/prompt/summary") {
          return {
            ok: true,
            data: [
              { id: "p1", name: "OrderPrompt", beName: "Order", labelFieldName: "OrderName", valueFieldName: "Id" },
              { id: "p2", name: "LeadPrompt", beName: "Lead", labelFieldName: "LeadName", valueFieldName: "Id" },
            ],
          };
        }
        return { ok: true, data: { root: [] } };
      },
      { bmName: "OrderBM", beName: "Order" }
    );
    expect(urls).toContain("/prompt/summary");
    expect(res.prompts).toEqual([
      { id: "p1", name: "OrderPrompt", labelFieldName: "OrderName", valueFieldName: "Id" },
    ]);
    expect(res.warnings).toBeUndefined();
  });

  it("E10: ensureTransforms deduplicates by value only and reports non-en languages in inspect mode", async () => {
    // 1. Dedupe by value regardless of parTransValue
    const addedInfo: any[] = [];
    const writeBridge = createMockPageBridge({
      onFetch: ({ url, body }) => {
        if (url.includes("/TZTransformCollection/searchList")) {
          return {
            ok: true,
            status: 200,
            data: { code: "0", data: { root: [{ Id: "TF_C", CollectionCode: "CITY", ModificationNumber: 1 }] } },
          };
        }
        if (url.includes("/TF_C/TZTransformInfo/searchList")) {
          return {
            ok: true,
            status: 200,
            data: { code: "0", data: { root: [{ Id: "I_1", TransformValue: "001", ParTransValue: "PROV_A" }] } },
          };
        }
        if (url.includes("/TF_C/TZTransformLng/searchList")) {
          return { ok: true, status: 200, data: { code: "0", data: { root: [] } } };
        }
        if (url.includes("/TZTransformInfo/addObj")) {
          addedInfo.push(body);
          return { ok: true, status: 200, data: { code: "0", data: { Id: "NEW" } } };
        }
        if (url.includes("/updateObj/TF_C")) {
          return { ok: true, status: 200, data: { code: "0" } };
        }
        return { ok: false, status: 404, data: {} };
      },
    });
    const writeRes = await ensureTransforms(
      {
        collectionCode: "CITY",
        items: [
          { value: "001", label: "重复值不同父级", parTransValue: "PROV_B" },
          { value: "002", label: "新城市", parTransValue: "PROV_B" },
        ],
      },
      { listTabs: ideTabs, connectTab: async () => writeBridge }
    );
    expect(writeRes.items).toEqual([
      { value: "001", label: "重复值不同父级", status: "existing" },
      { value: "002", label: "新城市", status: "created" },
    ]);
    expect(addedInfo).toHaveLength(1);

    // 2. Inspect mode hints non-en language records (e.g. ENG, zh-TW)
    const inspectBridge = createMockPageBridge({
      onFetch: ({ url }) => {
        if (url.includes("/TZTransformCollection/searchList")) {
          return {
            ok: true,
            status: 200,
            data: { code: "0", data: { root: [{ Id: "TF_C", CollectionCode: "CITY", CollectionDesc: "城市" }] } },
          };
        }
        if (url.includes("/TF_C/TZTransformInfo/searchList")) {
          return {
            ok: true,
            status: 200,
            data: { code: "0", data: { root: [{ Id: "I_1", TransformValue: "001", TransformLabel: "上海" }] } },
          };
        }
        if (url.includes("/TF_C/TZTransformLng/searchList")) {
          return {
            ok: true,
            status: 200,
            data: {
              code: "0",
              data: {
                root: [
                  { Id: "L_1", TransformValue: "001", TransformLabel: "Shanghai", Language: "en" },
                  { Id: "L_2", TransformValue: "001", TransformLabel: "上海(繁)", Language: "zh-TW" },
                  { Id: "L_3", TransformValue: "001", TransformLabel: "SH", Language: "ENG" },
                ],
              },
            },
          };
        }
        return { ok: false, status: 404, data: {} };
      },
    });
    const inspectRes = await ensureTransforms(
      { collectionCode: "CITY" },
      { listTabs: ideTabs, connectTab: async () => inspectBridge }
    );
    expect(inspectRes.success).toBe(true);
    expect(inspectRes.otherLanguages).toEqual(["ENG", "zh-TW"]);
    expect(inspectRes.message).toContain("zh-TW");
    expect(inspectRes.message).toContain("ENG");
  });

  it("E4 & E11: verifies DATA_AND_API.md, Prompt.ts, and runtime-globals.ts documentation fixes", () => {
    const dataApiMd = fs.readFileSync(
      path.resolve(__dirname, "../templates/components/DATA_AND_API.md"),
      "utf8"
    );
    expect(dataApiMd).toContain("`03`=GT、`04`=GE、`05`=LT、`06`=LE");
    expect(dataApiMd).toContain("`15`=");
    expect(dataApiMd).toContain("`16`=");
    expect(dataApiMd).not.toContain("未知码静默回退");
    expect(dataApiMd).toContain("PARM_ERROR");
    expect(dataApiMd).toContain("maxPrompt=100");
    expect(dataApiMd).toContain("PT_BENAME");
    expect(dataApiMd).toContain("TRANSFORM_CODE");
    expect(dataApiMd).toContain("transform-list");
    expect(dataApiMd).toContain("ORDER BY SORT");

    const promptTs = fs.readFileSync(
      path.resolve(__dirname, "../templates/components/Prompt.ts"),
      "utf8"
    );
    expect(promptTs).toContain('"initValue": "true"');
    expect(promptTs).toContain("<key>-operator");

    const runtimeGlobalsTs = fs.readFileSync(
      path.resolve(__dirname, "../templates/components/runtime-globals.ts"),
      "utf8"
    );
    expect(runtimeGlobalsTs).toContain("zh-CN");
    expect(runtimeGlobalsTs).toContain("ZHS");
  });
});
