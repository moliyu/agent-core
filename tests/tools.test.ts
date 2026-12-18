import { describe, it, expect, vi } from "vitest";
import {
  allOasisTools,
  deletePageTool,
  openBlankCanvasTool,
  openPageTool,
  resolveToolExecutionMode,
  sanitizeEditorProps,
  formatEvaluateOutput,
  findMatchingBrowserTab,
  isBlankTabUrl,
} from "../src/tools/oasis-editor-tools.js";

describe("oasis-editor-tools tests", () => {
  it("should define all standard oasis tools with zod schemas", () => {
    const names = allOasisTools.map((t) => t.name);
    expect(names).toContain("launch_browser");
    expect(names).toContain("inspect_ui_tree");
    expect(names).toContain("edit_ui_tree");
    expect(names).toContain("batch_edit_ui_tree");
    expect(names).toContain("save_page");
    expect(names).toContain("mount_menu");
    expect(names).toContain("open_page");
    expect(names).toContain("inspect_be");
    expect(names).toContain("get_ui_components");
    expect(names).toContain("get_component_def");
    expect(names).toContain("click_ui_element");
    expect(names).toContain("open_blank_canvas");
    expect(names).toContain("inspect_network");
    expect(names).toContain("page_fetch");
    expect(names).toContain("evaluate_browser");
    expect(names).toContain("inspect_page");
    expect(names).toContain("interact_page");
  });

  it("should validate tool arguments with zod", () => {
    const inspectTool = allOasisTools.find((t) => t.name === "inspect_ui_tree")!;
    const valid = inspectTool.parameters.safeParse({ mode: "snapshot" });
    expect(valid.success).toBe(true);

    const validOutline = inspectTool.parameters.safeParse({ mode: "outline" });
    expect(validOutline.success).toBe(true);

    const invalid = inspectTool.parameters.safeParse({ mode: "invalid_mode" });
    expect(invalid.success).toBe(false);

    const editTool = allOasisTools.find((t) => t.name === "edit_ui_tree")!;
    const validUpdate = editTool.parameters.safeParse({
      action: "update",
      nodeId: "node_123",
      props: { text: "新标题" },
    });
    expect(validUpdate.success).toBe(true);

    const saveTool = allOasisTools.find((t) => t.name === "save_page")!;
    expect(saveTool.parameters.safeParse({}).success).toBe(true);
    expect(saveTool.parameters.safeParse({ name: "版本发布清单", saveAs: true }).success).toBe(true);

    const getDefTool = allOasisTools.find((t) => t.name === "get_component_def")!;
    expect(getDefTool.parameters.safeParse({ componentType: "Button" }).success).toBe(true);
    expect(getDefTool.parameters.safeParse({ componentTypes: ["GridPlus", "Form"] }).success).toBe(true);
    expect(getDefTool.parameters.safeParse({ detail: "invalid" }).success).toBe(false);

    const networkTool = allOasisTools.find((t) => t.name === "inspect_network")!;
    expect(networkTool.parameters.safeParse({ action: "list", method: "POST" }).success).toBe(true);
    expect(networkTool.parameters.safeParse({ action: "detail", requestId: "req-1" }).success).toBe(true);

    const fetchTool = allOasisTools.find((t) => t.name === "page_fetch")!;
    expect(fetchTool.parameters.safeParse({ url: "/com/bm/be", method: "POST", body: { a: 1 } }).success).toBe(true);
    expect(fetchTool.parameters.safeParse({ url: "" }).success).toBe(false);

    const launchTool = allOasisTools.find((t) => t.name === "launch_browser")!;
    expect(launchTool.requiresEditor).toBe(false);
    expect(launchTool.parameters.safeParse({}).success).toBe(true);
    expect(launchTool.parameters.safeParse({ url: "https://example.com", newTab: true }).success).toBe(true);

    const evalTool = allOasisTools.find((t) => t.name === "evaluate_browser")!;
    expect(evalTool.requiresPageOnly).toBe(true);
    expect(evalTool.parameters.safeParse({ expression: "document.title" }).success).toBe(true);
    expect(
      evalTool.parameters.safeParse({
        expression: "location.href",
        urlMatch: "/app/",
        maxOutputChars: 2000,
      }).success
    ).toBe(true);
    expect(evalTool.parameters.safeParse({ expression: "" }).success).toBe(false);

    const inspectPage = allOasisTools.find((t) => t.name === "inspect_page")!;
    expect(inspectPage.requiresPageOnly).toBe(true);
    expect(inspectPage.parameters.safeParse({}).success).toBe(true);
    expect(inspectPage.parameters.safeParse({ urlMatch: "/app/", textFilter: "新增", maxItems: 20 }).success).toBe(true);

    const interactPage = allOasisTools.find((t) => t.name === "interact_page")!;
    expect(interactPage.requiresPageOnly).toBe(true);
    expect(interactPage.parameters.safeParse({ action: "click", text: "编辑", rowText: "v1.2.0" }).success).toBe(true);
    expect(interactPage.parameters.safeParse({ action: "fill", label: "版本", value: "v1.4.0", inDialog: true }).success).toBe(true);
    expect(interactPage.parameters.safeParse({ action: "select", label: "状态", value: "已发布", inDialog: true }).success).toBe(true);
    expect(interactPage.parameters.safeParse({ action: "wait_for_text", text: "版本发布清单" }).success).toBe(true);
    expect(interactPage.parameters.safeParse({ action: "invalid" }).success).toBe(false);
  });

  it("should format and truncate evaluate_browser output safely", () => {
    expect(formatEvaluateOutput({ ok: true, count: 3 })).toEqual({
      result: { ok: true, count: 3 },
    });
    const longStr = "x".repeat(1200);
    const truncated = formatEvaluateOutput(longStr, 500);
    expect(truncated.truncated).toBe(true);
    expect(truncated.totalChars).toBe(1200);
    expect(String(truncated.result)).toContain("输出已截断");
  });

  it("should sanitize null props on add and update", () => {
    expect(
      sanitizeEditorProps("add", {
        type: "number",
        displayName: "年龄",
        defaultValue: null,
        placeholder: null,
        min: null,
      })
    ).toEqual({
      type: "number",
      displayName: "年龄",
    });

    expect(
      sanitizeEditorProps("update", {
        defaultValue: null,
        placeholder: null,
        min: null,
        labelWidth: null,
        displayName: "年龄",
      })
    ).toEqual({
      defaultValue: "",
      placeholder: "",
      displayName: "年龄",
    });
  });

  it("should execute batch_edit_ui_tree actions sequentially with tempId resolution", async () => {
    const batchTool = allOasisTools.find((t) => t.name === "batch_edit_ui_tree")!;
    let seq = 0;
    const mockEditor = {
      addComponent: vi.fn(async (input: any) => {
        seq++;
        return { nodeId: `real_${seq}`, node: { props: input.props } };
      }),
      setNodeProps: vi.fn(async (nodeId: string, patch: any) => ({ nodeId, props: patch })),
      moveNode: vi.fn(async (input: any) => input),
      deleteNode: vi.fn(async (nodeId: string) => ({ nodeId })),
    } as any;

    const parsed = batchTool.parameters.parse({
      actions: [
        {
          action: "add",
          tempId: "$box",
          componentType: "Container",
          parentId: "ROOT",
          props: { flexRatio: 0, defaultValue: null },
        },
        {
          action: "add",
          tempId: "$title",
          componentType: "Text",
          parentId: "$box",
          props: { text: "版本发布清单" },
        },
        {
          action: "update",
          nodeId: "$title",
          props: { text: "版本发布清单 v2", placeholder: null },
        },
      ],
    });

    const res = await batchTool.execute(mockEditor, parsed);
    expect(res.batch).toBe(true);
    expect(res.total).toBe(3);
    expect(res.succeeded).toBe(3);
    expect(res.idMap).toEqual({ $box: "real_1", $title: "real_2" });

    expect(mockEditor.addComponent).toHaveBeenNthCalledWith(1, {
      componentType: "Container",
      parentId: "ROOT",
      index: undefined,
      props: { flexRatio: 0 },
    });
    expect(mockEditor.addComponent).toHaveBeenNthCalledWith(2, {
      componentType: "Text",
      parentId: "real_1",
      index: undefined,
      props: { text: "版本发布清单" },
    });
    expect(mockEditor.setNodeProps).toHaveBeenCalledWith("real_2", {
      text: "版本发布清单 v2",
      placeholder: "",
    });
  });

  it("should execute inspect_page and interact_page via pageBridge", async () => {
    const inspectPage = allOasisTools.find((t) => t.name === "inspect_page")!;
    const interactPage = allOasisTools.find((t) => t.name === "interact_page")!;

    let waitCalls = 0;
    const mockPageBridge: any = {
      targetId: "tab-app-1",
      targetUrl: "https://example.com/app/demoapp/list?ac=demoapp",
      evaluate: vi.fn(async (expr: string) => {
        if (expr.includes("isLoginPage")) {
          return {
            url: "https://example.com/app/demoapp/list?ac=demoapp",
            title: "版本发布清单",
            appCode: "demoapp",
            isLoginPage: false,
            isBlank: false,
            errors: [],
            dialogs: [],
            headings: ["版本发布清单"],
            tables: [{ headers: ["版本", "状态"], rowCount: 2, sampleRows: [] }],
            interactive: { buttons: [{ text: "新增版本", disabled: false, inDialog: false }], menuItems: [], inputs: [] },
            textPreview: "版本发布清单",
          };
        }
        if (expr.includes("HTMLTextAreaElement.prototype")) {
          return { ok: true, matchedLabel: "版本" };
        }
        if (expr.includes("ant-select-item-option")) {
          return { ok: true, selected: "已发布" };
        }
        if (expr.includes("clickableSelector")) {
          return { ok: true, matchedText: "编辑" };
        }
        waitCalls += 1;
        return waitCalls >= 2;
      }),
    };

    const snap = await inspectPage.execute(
      null as any,
      inspectPage.parameters.parse({ urlMatch: "demoapp" }),
      { pageBridge: mockPageBridge }
    );
    expect(snap.targetId).toBe("tab-app-1");
    expect(snap.appCode).toBe("demoapp");
    expect(snap.isLoginPage).toBe(false);
    expect(snap.tables[0].rowCount).toBe(2);

    const clickRes = await interactPage.execute(
      null as any,
      interactPage.parameters.parse({ action: "click", text: "编辑", rowText: "v1.2.0" }),
      { pageBridge: mockPageBridge }
    );
    expect(clickRes.success).toBe(true);
    expect(clickRes.matchedText).toBe("编辑");

    const fillRes = await interactPage.execute(
      null as any,
      interactPage.parameters.parse({ action: "fill", label: "版本", value: "v1.4.0", inDialog: true }),
      { pageBridge: mockPageBridge }
    );
    expect(fillRes.success).toBe(true);
    expect(fillRes.value).toBe("v1.4.0");

    const selectRes = await interactPage.execute(
      null as any,
      interactPage.parameters.parse({ action: "select", label: "状态", value: "已发布", inDialog: true }),
      { pageBridge: mockPageBridge }
    );
    expect(selectRes.success).toBe(true);
    expect(selectRes.selected).toBe("已发布");

    const waitRes = await interactPage.execute(
      null as any,
      interactPage.parameters.parse({ action: "wait_for_text", text: "v1.4.0", timeoutMs: 2000 }),
      { pageBridge: mockPageBridge }
    );
    expect(waitRes.success).toBe(true);
    expect(waitCalls).toBe(2);

    await expect(
      interactPage.execute(
        null as any,
        interactPage.parameters.parse({ action: "click" }),
        { pageBridge: mockPageBridge }
      )
    ).rejects.toThrow(/text 或 selector/);
  });

  it("should match existing browser tabs to avoid opening duplicate tabs", () => {
    expect(isBlankTabUrl("about:blank")).toBe(true);
    expect(isBlankTabUrl("chrome://newtab/")).toBe(true);
    expect(isBlankTabUrl("edge://newtab/")).toBe(true);
    expect(isBlankTabUrl("https://example.com/")).toBe(false);

    const tabs = [
      { id: "ide-1", url: "https://sitsprint18ide.tranzvision.com.cn/", isPreview: false },
      { id: "preview-1", url: "https://sitsprint18ide.tranzvision.com.cn/preview", isPreview: true },
      { id: "admin-1", url: "https://sitsprint18.tranzvision.com.cn/admin/#/dashboard", isPreview: false },
      { id: "app-1", url: "https://sitsprint18.tranzvision.com.cn/app/customer-codex", isPreview: false },
      { id: "blank-1", url: "chrome://newtab/", isPreview: false },
    ];

    // 1. newTab=true 复用同 URL 管理端页，不重复打开
    expect(
      findMatchingBrowserTab(tabs, "https://sitsprint18.tranzvision.com.cn/admin/#/dashboard", {
        newTab: true,
        isIdeTarget: false,
      })?.id
    ).toBe("admin-1");

    // 2. newTab=true 复用已跳转子路由的同源 /app/ 业务应用页
    expect(
      findMatchingBrowserTab(
        tabs,
        "https://sitsprint18.tranzvision.com.cn/app/demoapp/dashboard?ac=demoapp",
        { newTab: true, isIdeTarget: false }
      )?.id
    ).toBe("app-1");

    // 3. newTab=true 对不存在的外部站点返回 undefined（允许新建 1 个标签页）
    expect(
      findMatchingBrowserTab(tabs, "https://other.example.com/dashboard", {
        newTab: true,
        isIdeTarget: false,
      })
    ).toBeUndefined();

    // 4. IDE 目标页复用 IDE 标签页，不误选 /preview
    expect(
      findMatchingBrowserTab(
        [tabs[1], tabs[0]],
        "https://sitsprint18ide.tranzvision.com.cn/",
        { newTab: false, isIdeTarget: true }
      )?.id
    ).toBe("ide-1");

    // 5. 仅剩 chrome://newtab/ 时，IDE 目标页复用空白页而不新开标签
    expect(
      findMatchingBrowserTab([tabs[4]], "https://sitsprint18ide.tranzvision.com.cn/", {
        newTab: false,
        isIdeTarget: true,
      })?.id
    ).toBe("blank-1");
  });

  it("should auto-fill missing GridPlus globalOperationConfig and rowOperationConfig button defaults", () => {
    const sanitized = sanitizeEditorProps("add", {
      alias: "testGrid",
      globalOperationConfig: {
        quantity: 5,
        buttons: [{ operationType: "add", buttonName: "新增", theme: "primary" }],
      },
      rowOperationConfig: {
        quantity: 2,
        buttons: [{ operationType: "update", buttonName: "编辑", deleteTip: null }],
      },
    }) as any;

    const gBtn = sanitized.globalOperationConfig.buttons[0];
    expect(gBtn.operationType).toBe("add");
    expect(gBtn.buttonName).toBe("新增");
    expect(gBtn.loadingMode).toBe("none");
    expect(gBtn.importTemplates).toEqual([]);
    expect(gBtn.additionalParameters).toEqual({});
    expect(gBtn.iconPosition).toBe("start");

    expect(sanitized.rowOperationConfig.show).toBe(true);
    const rBtn = sanitized.rowOperationConfig.buttons[0];
    expect(rBtn.operationType).toBe("update");
    expect(rBtn.deleteTip).toBe("");
    expect(rBtn.loadingMode).toBe("none");
    expect(rBtn.event).toEqual({});
  });

  it("should execute inspect_be for fields and transform options", async () => {
    const inspectBe = allOasisTools.find((t) => t.name === "inspect_be")!;
    const mockEditor = {
      pageBridge: {
        evaluate: vi.fn(async (expr: string) => {
          expect(expr).toContain("TZTestPerson");
          expect(expr).toContain("PERSON_GENDER");
          return {
            beName: "TZTestPerson",
            fieldCount: 2,
            fields: [
              { name: "Name", displayName: "姓名", type: "Varchar" },
              { name: "Gender", displayName: "性别", type: "Varchar", transformCode: "PERSON_GENDER" },
            ],
            transformCode: "PERSON_GENDER",
            transformOptions: [{ code: "M", label: "男" }],
          };
        }),
      },
    } as any;

    const res = await inspectBe.execute(
      mockEditor,
      inspectBe.parameters.parse({ beName: "TZTestPerson", transformCode: "PERSON_GENDER" })
    );
    expect(res.beName).toBe("TZTestPerson");
    expect(res.fieldCount).toBe(2);
    expect(res.transformOptions).toEqual([{ code: "M", label: "男" }]);
  });

  it("should fall back to live IDE getComponentMetadata in get_component_def for newer components not in static catalog", async () => {
    const getDef = allOasisTools.find((t) => t.name === "get_component_def")!;
    const mockLiveEditor = {
      getComponentMetadata: vi.fn(async (name: string) => ({
        components: [
          {
            type: name,
            displayName: name,
            isCanvas: false,
            packageDirName: "ui-components-common",
            propertyConfigs: [
              {
                items: [
                  { name: "bmName", valueType: "string", defaultValue: "", inputType: "BM" },
                  {
                    name: "selectionMode",
                    valueType: "string",
                    defaultValue: "single",
                    inputType: "Select",
                    inputDetails: {
                      select: {
                        options: [
                          { label: "single", value: "single" },
                          { label: "multiple", value: "multiple" },
                        ],
                      },
                    },
                  },
                ],
              },
            ],
          },
        ],
      })),
    } as any;

    const res = await getDef.execute(
      null as any,
      getDef.parameters.parse({ componentTypes: ["Button", "FutureCustomWidget"] }),
      {
        workspace: { getComponentsDir: () => "/nonexistent" } as any,
        getLiveEditor: async () => mockLiveEditor,
      }
    );

    expect(res.count).toBe(2);
    expect(res.definitions.Button).toBeTruthy();
    expect(res.definitions.FutureCustomWidget).toContain("[Live IDE Metadata] FutureCustomWidget");
    expect(res.definitions.FutureCustomWidget).toContain('selectionMode?: "single" | "multiple"');
    expect(res.liveFallbackComponents).toEqual(["FutureCustomWidget"]);
    expect(mockLiveEditor.getComponentMetadata).toHaveBeenCalledTimes(1);
    expect(mockLiveEditor.getComponentMetadata).toHaveBeenCalledWith("FutureCustomWidget");
  });

  it("inspect_be clamps large limit without throwing and supports offset pagination", async () => {
    const inspectBe = allOasisTools.find((t) => t.name === "inspect_be")!;
    const inspectNetwork = allOasisTools.find((t) => t.name === "inspect_network")!;
    const inspectPage = allOasisTools.find((t) => t.name === "inspect_page")!;

    // 不再因为 limit/maxItems > 100 触发 Zod 报错
    expect(inspectBe.parameters.parse({ limit: 800 })).toMatchObject({ limit: 800, offset: 0 });
    expect(inspectNetwork.parameters.parse({ limit: 300 })).toMatchObject({ limit: 300 });
    expect(inspectPage.parameters.parse({ maxItems: 500 })).toMatchObject({ maxItems: 500 });

    const allBms = Array.from({ length: 520 }, (_, i) => ({
      Name: `BM_${String(i + 1).padStart(3, "0")}`,
      Module: "MOD",
      Comments: `模型 ${i + 1}`,
    }));

    const mockEditor = {
      pageBridge: {
        evaluate: async (script: string) => {
          const fakeWindow = {
            __OASIS_UI_EDITOR_BRIDGE__: {
              getAvailability: () => ({ ok: true }),
              request: async () => ({ ok: true, data: { root: allBms } }),
            },
          };
          const fn = new Function("window", `return (${script});`);
          return await fn(fakeWindow);
        },
      },
    } as any;

    const firstPage = await inspectBe.execute(
      mockEditor,
      inspectBe.parameters.parse({ limit: 800 })
    );
    expect(firstPage.totalBusinessModels).toBe(520);
    expect(firstPage.returnedCount).toBe(500);
    expect(firstPage.businessModels).toHaveLength(500);
    expect(firstPage.truncated).toBe(true);
    expect(firstPage.nextOffset).toBe(500);
    expect(firstPage.bmHint).toContain("offset: 500");

    const secondPage = await inspectBe.execute(
      mockEditor,
      inspectBe.parameters.parse({ limit: 100, offset: 500 })
    );
    expect(secondPage.totalBusinessModels).toBe(520);
    expect(secondPage.offset).toBe(500);
    expect(secondPage.returnedCount).toBe(20);
    expect(secondPage.businessModels).toHaveLength(20);
    expect(secondPage.businessModels[0].name).toBe("BM_501");
    expect(secondPage.truncated).toBeUndefined();
    expect(secondPage.nextOffset).toBeUndefined();
  });

  it("inspect_be extracts isPrimary, primaryBeName and parentBeName from BM summary links", async () => {
    const inspectBe = allOasisTools.find((t) => t.name === "inspect_be")!;
    const mockEditor = {
      pageBridge: {
        evaluate: async (script: string) => {
          const fakeWindow = {
            __OASIS_UI_EDITOR_BRIDGE__: {
              getAvailability: () => ({ ok: true }),
              request: async () => ({
                ok: true,
                data: [
                  { id: "1", name: "Order", displayName: "订单", link: null },
                  { id: "2", name: "OrderItem", displayName: "订单明细", link: "Order/OrderItem" },
                ],
              }),
            },
          };
          const fn = new Function("window", `return (${script});`);
          return await fn(fakeWindow);
        },
      },
    } as any;

    const res = await inspectBe.execute(mockEditor, inspectBe.parameters.parse({ bmName: "Order" }));
    expect(res.primaryBeName).toBe("Order");
    expect(res.entities).toEqual([
      { id: "1", name: "Order", displayName: "订单", isPrimary: true, link: null },
      {
        id: "2",
        name: "OrderItem",
        displayName: "订单明细",
        isPrimary: false,
        link: "Order/OrderItem",
        parentBeName: "Order",
      },
    ]);
  });

  it("declares explicit executionMode for all tools and routes lifecycle tools via tool.execute", async () => {
    for (const tool of allOasisTools) {
      expect(tool.executionMode).toBeDefined();
    }

    expect(resolveToolExecutionMode(openBlankCanvasTool)).toBe("ide_lifecycle");
    expect(resolveToolExecutionMode(openPageTool)).toBe("ide_lifecycle");
    expect(resolveToolExecutionMode(deletePageTool)).toBe("ide_lifecycle");
    expect(resolveToolExecutionMode(allOasisTools.find((t) => t.name === "save_page")!)).toBe("editor_mutation");
    expect(resolveToolExecutionMode(allOasisTools.find((t) => t.name === "apply_ui_tree")!)).toBe("editor_mutation");
    expect(resolveToolExecutionMode(allOasisTools.find((t) => t.name === "inspect_ui_tree")!)).toBe("editor_read");
    expect(resolveToolExecutionMode(allOasisTools.find((t) => t.name === "inspect_page")!)).toBe("page");
    expect(resolveToolExecutionMode(allOasisTools.find((t) => t.name === "launch_browser")!)).toBe("offline");

    const fakeWorkspace = {
      rootDir: "/tmp/fake-ws",
      config: {
        port: 9222,
        urlMatch: "oasis",
        editor: { url: "https://default-ide.example.com/" },
        preview: { auto: false },
      },
    } as any;

    const saveLastTargetId = vi.fn();
    const onEditorReady = vi.fn();
    const getOrInitPageBridge = vi.fn(async () => ({
      targetId: "tab-lifecycle-1",
      targetUrl: "https://custom-ide.example.com/",
      connection: { send: vi.fn(async () => ({})) },
      evaluate: vi.fn(async (expr: string) => {
        if (expr.includes("bridgeReady")) {
          return { href: "https://custom-ide.example.com/", bridgeReady: true };
        }
        if (expr.includes("delete") || expr.includes("/pages/page?")) {
          return {
            ok: true,
            status: "confirmation_required",
            pageId: "P-99",
            name: "测试页",
            device: "default",
            message: "请确认删除",
          };
        }
        if (expr.includes("currentName")) {
          return { currentName: "测试页", nodeCount: 3 };
        }
        if (expr.includes("/lock?rid=")) {
          return true;
        }
        if (expr.includes("getAvailability()")) {
          return { ok: true, data: { available: true } };
        }
        if (expr.includes("getSnapshot()")) {
          return {
            ok: true,
            data: {
              selectedNodeId: "ROOT",
              serializedNodes: {
                ROOT: { type: { resolvedName: "Page" }, props: {}, nodes: [] },
              },
            },
          };
        }
        return {};
      }),
      waitForFunction: vi.fn(async () => true),
      callWindowMethod: vi.fn(async (path: string) => {
        if (path.endsWith(".getAvailability")) {
          return { ok: true, data: { available: true } };
        }
        if (path.endsWith(".getSnapshot")) {
          return {
            ok: true,
            data: {
              selectedNodeId: "ROOT",
              serializedNodes: {
                ROOT: { type: { resolvedName: "Page" }, props: {}, nodes: [] },
              },
            },
          };
        }
        return { ok: true, data: {} };
      }),
    })) as any;

    const delRes = await deletePageTool.execute(
      null as any,
      { name: "测试页", device: "default", confirm: false, editorUrl: "https://custom-ide.example.com/" },
      { workspace: fakeWorkspace, getOrInitPageBridge, saveLastTargetId }
    );
    expect(getOrInitPageBridge).toHaveBeenCalledWith(undefined, "https://custom-ide.example.com/");
    expect(saveLastTargetId).toHaveBeenCalledWith("tab-lifecycle-1", "https://custom-ide.example.com/");
    expect(delRes.status).toBe("confirmation_required");

    const openRes = await openPageTool.execute(
      null as any,
      { name: "测试页", device: "default", autoLock: true, editorUrl: "https://custom-ide.example.com/" },
      { workspace: fakeWorkspace, getOrInitPageBridge, onEditorReady, saveLastTargetId }
    );
    expect(openRes.success).toBe(true);
    expect(onEditorReady).toHaveBeenCalledTimes(1);
    expect(openRes.outline).toContain("ROOT (Page)");

    // 校验 open_blank_canvas 与 open_page 在缺少 PageBridge 上下文时清晰报错（确保走统一 tool.execute）
    await expect(
      openBlankCanvasTool.execute(null as any, {}, { workspace: fakeWorkspace })
    ).rejects.toThrow(/PageBridge/);
    await expect(
      openPageTool.execute(null as any, { name: "Demo" }, { workspace: fakeWorkspace })
    ).rejects.toThrow(/PageBridge/);
  });

  // >100ms: openPageTool.execute 使用默认 300ms 重载轮询间隔，不修改产品默认行为
  it("open_page schema defaults reload to false and forwards reload=true to openExistingPage", async () => {
    const parsedDefault = openPageTool.parameters.parse({ name: "自动上传" });
    expect(parsedDefault.reload).toBe(false);
    const parsedReload = openPageTool.parameters.parse({ name: "自动上传", reload: true });
    expect(parsedReload.reload).toBe(true);

    const reloadFn = vi.fn(async () => {});
    const pageBridge = {
      targetId: "tab-reload-1",
      targetUrl: "https://ide.example.com/",
      reload: reloadFn,
      evaluate: vi.fn(async (expr: string) => {
        if (expr.includes("getAvailability")) {
          return { href: "https://ide.example.com/", bridgeReady: true };
        }
        if (expr.includes("tz-page-root") && expr.includes("hasPageTree")) {
          return {
            stale: false,
            sessionOk: true,
            hasPageRoot: true,
            pageName: "自动上传",
            nodeCount: 4,
            hasPageTree: true,
          };
        }
        if (expr.includes("__AGENT_CORE_RELOAD_TOKEN__")) {
          return true;
        }
        if (expr.includes("currentName")) {
          return { currentName: "自动上传", nodeCount: 3 };
        }
        if (expr.includes("/lock?rid=")) {
          return true;
        }
        return {};
      }),
      waitForFunction: vi.fn(async () => true),
      callWindowMethod: vi.fn(async (path: string) => {
        if (path.endsWith(".getAvailability")) {
          return { ok: true, data: { available: true } };
        }
        if (path.endsWith(".getSnapshot")) {
          return {
            ok: true,
            data: {
              selectedNodeId: "ROOT",
              serializedNodes: {
                ROOT: { type: { resolvedName: "Page" }, props: {}, nodes: [] },
              },
            },
          };
        }
        return { ok: true, data: {} };
      }),
    } as any;

    const res = await openPageTool.execute(
      null as any,
      { name: "自动上传", device: "default", autoLock: false, reload: true },
      { pageBridge }
    );
    expect(reloadFn).toHaveBeenCalledWith(true);
    expect(res.reloaded).toBe(true);
    expect(res.success).toBe(true);
  });
});
