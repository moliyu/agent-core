import { describe, it, expect, vi } from "vitest";
import { createPrompt } from "../src/bridge/prompt-actions.js";
import { allOasisTools } from "../src/tools/oasis-editor-tools.js";

function createMockPageBridge(options: {
  url?: string;
  isLoginPage?: boolean;
  onFetch: (req: { url: string; method?: string; body?: any }) => {
    ok: boolean;
    status: number;
    data: any;
  };
}) {
  const close = vi.fn();
  const fetch = vi.fn(async (req: any) => options.onFetch(req));
  const evaluate = vi.fn(async () => ({
    url: options.url || "https://sitsprint18.tranzvision.com.cn/admin/#/system-config/prompt",
    isLoginPage: Boolean(options.isLoginPage),
    authToken: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZG1pbiJ9.sig",
  }));
  return {
    connection: { close },
    fetch,
    evaluate,
  } as any;
}

describe("createPrompt & create_prompt tool", () => {
  it("creates Prompt, ensures BE message collection & missing field messages, and binds TagCode without cache refresh", async () => {
    const calls: Array<{ url: string; method: string; body?: any }> = [];
    const mockBridge = createMockPageBridge({
      onFetch: ({ url, method = "GET", body }) => {
        calls.push({ url, method, body });
        if (url.includes("/prompt/TZPrompt/TZPrompt/searchList")) {
          return { ok: true, status: 200, data: { data: { root: [] } } };
        }
        if (url.includes("/metadata/TZMetaBE/TZMetaBE/searchList")) {
          return {
            ok: true,
            status: 200,
            data: { data: { root: [{ Id: "BE_100", Name: "Order", Comments: "订单" }] } },
          };
        }
        if (url.includes("/metadata/TZMetaBE/TZMetaBE/BE_100/TZMetaField/searchList")) {
          return {
            ok: true,
            status: 200,
            data: {
              data: {
                root: [
                  { Id: "F_ID", Name: "Id", Comments: "主键", ControlType: "string", Type: "Varchar" },
                  { Id: "F_NAME", Name: "OrderName", Comments: "订单名称", ControlType: "string", Type: "Varchar" },
                  {
                    Id: "F_STATUS",
                    Name: "Status",
                    Comments: "状态",
                    ControlType: "string",
                    TransformCode: "ORDER_STATUS",
                    Type: "Varchar",
                  },
                ],
              },
            },
          };
        }
        if (url.includes("/system/TZMessageCollection/TZMessageCollection/searchList")) {
          return { ok: true, status: 200, data: { data: { root: [] } } };
        }
        if (url.endsWith("/system/TZMessageCollection/TZMessageCollection/addObj")) {
          return { ok: true, status: 200, data: { data: { Id: "COL_1" } } };
        }
        if (url.includes("/system/TZMessageCollection/TZMessageCollection/COL_1/TZMessageInfo/searchList")) {
          return {
            ok: true,
            status: 200,
            data: {
              data: {
                root: [{ Id: "M_1", MessageCode: "OrderName", TagCode: "Order.OrderName", Lanuage: "zh-CN" }],
              },
            },
          };
        }
        if (url.includes("/TZMessageInfo/addObj")) {
          return { ok: true, status: 200, data: { data: { Id: "M_NEW" } } };
        }
        if (url.endsWith("/prompt/TZPrompt/TZPrompt/addObj")) {
          return { ok: true, status: 200, data: { data: { Id: "PT_999" } } };
        }
        if (url.endsWith("/prompt/TZPrompt/TZPrompt/PT_999/TZPromptField/addObj")) {
          return { ok: true, status: 200, data: { data: { Id: "PTF_1" } } };
        }
        return { ok: false, status: 404, data: {} };
      },
    });

    const res = await createPrompt(
      {
        name: "OrderSelectPrompt",
        beName: "Order",
        labelField: "OrderName",
        fields: [
          { fieldName: "OrderName", display: true, searchable: true },
          { fieldName: "Status", displayName: "订单状态", display: true, searchable: false },
        ],
        comments: "订单选择弹窗",
      },
      {
        listTabs: async () => [
          {
            id: "tab-admin",
            title: "Prompt管理",
            url: "https://sitsprint18.tranzvision.com.cn/admin/#/system-config/prompt",
          },
        ],
        connectTab: async () => mockBridge,
      }
    );

    expect(res.success).toBe(true);
    expect(res.status).toBe("created");
    expect(res.promptId).toBe("PT_999");
    expect(res.createdMessageCollection).toBe("Order");
    // OrderName 已存在，只补齐 Id 和 Status
    expect(res.ensuredMessages).toEqual(["Order.Id", "Order.Status"]);
    expect(res.fields?.map((f) => f.fieldName)).toEqual(["Id", "OrderName", "Status"]);
    expect(res.fields?.[0]).toMatchObject({
      fieldName: "Id",
      fieldId: "F_ID",
      tagCode: "Order.Id",
      display: false,
      searchable: false,
    });
    expect(res.fields?.[2]).toMatchObject({
      fieldName: "Status",
      fieldId: "F_STATUS",
      tagCode: "Order.Status",
      transformCode: "ORDER_STATUS",
      display: true,
      searchable: false,
    });

    // 验证 Prompt 主记录传的是 FieldId 而不是字段名
    const promptAdd = calls.find((c) => c.url.endsWith("/prompt/TZPrompt/TZPrompt/addObj"));
    expect(promptAdd?.body?.data).toMatchObject({
      "Name-value": "OrderSelectPrompt",
      "BeId-value": "BE_100",
      "LabelField-value": "F_NAME",
      "ValueField-value": "F_ID",
      "Comments-value": "订单选择弹窗",
    });

    // 验证 TZPromptField 使用 TagCode 且 DisplayName 为空字符串
    const fieldAdds = calls.filter((c) => c.url.includes("/TZPromptField/addObj"));
    expect(fieldAdds).toHaveLength(3);
    expect(fieldAdds[1].body.data).toMatchObject({
      "PromptId-value": "PT_999",
      "FieldId-value": "F_NAME",
      "TagCode-value": "Order.OrderName",
      "DisplayName-value": "",
      "DisplayFlg-value": "Y",
      "SearchFlg-value": "Y",
    });

    // 不调用任何刷新缓存接口
    expect(calls.some((c) => /refresh|cache/i.test(c.url))).toBe(false);
    expect(mockBridge.connection.close).toHaveBeenCalledTimes(1);
  });

  it("returns already_exists idempotently when Prompt with the same name already exists", async () => {
    const calls: string[] = [];
    const mockBridge = createMockPageBridge({
      onFetch: ({ url }) => {
        calls.push(url);
        return {
          ok: true,
          status: 200,
          data: {
            data: {
              root: [
                {
                  Id: "PT_EXIST",
                  Name: "ExistingPrompt",
                  BeName: "Order",
                  BeId: "BE_100",
                  LabelFieldName: "OrderName",
                  ValueFieldName: "Id",
                },
              ],
            },
          },
        };
      },
    });

    const res = await createPrompt(
      { name: "ExistingPrompt", beName: "Order", labelField: "OrderName" },
      {
        listTabs: async () => [
          { id: "tab-admin", title: "Admin", url: "https://example.com/admin/#/system-config/prompt" },
        ],
        connectTab: async () => mockBridge,
      }
    );

    expect(res.success).toBe(true);
    expect(res.status).toBe("already_exists");
    expect(res.promptId).toBe("PT_EXIST");
    expect(calls).toHaveLength(1);
  });

  it("returns need_admin_tab when no admin/app tab is open and no URL is configured", async () => {
    const res = await createPrompt(
      { name: "NewPrompt", beName: "Order", labelField: "OrderName" },
      {
        listTabs: async () => [
          { id: "tab-ide", title: "IDE", url: "https://sitsprint18ide.tranzvision.com.cn/ui-editor" },
        ],
      }
    );

    expect(res.success).toBe(false);
    expect(res.status).toBe("need_admin_tab");
  });

  it("returns need_login when target tab is on login page", async () => {
    const mockBridge = createMockPageBridge({
      url: "https://sitsprint18.tranzvision.com.cn/admin/#/login",
      isLoginPage: true,
      onFetch: () => ({ ok: true, status: 200, data: {} }),
    });

    const res = await createPrompt(
      { name: "NewPrompt", beName: "Order", labelField: "OrderName" },
      {
        listTabs: async () => [
          { id: "tab-admin", title: "Login", url: "https://sitsprint18.tranzvision.com.cn/admin/#/login" },
        ],
        connectTab: async () => mockBridge,
      }
    );

    expect(res.success).toBe(false);
    expect(res.status).toBe("need_login");
  });

  it("registers create_prompt in allOasisTools", () => {
    const tool = allOasisTools.find((t) => t.name === "create_prompt");
    expect(tool).toBeDefined();
    expect(tool?.requiresEditor).toBe(false);
  });
});
