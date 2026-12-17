import { describe, it, expect, vi } from "vitest";
import { OasisEditorBridge } from "../src/bridge/oasis-editor-bridge.js";
import {
  getComponentContract,
  listBuiltInComponents,
  searchBuiltInComponents,
} from "../src/knowledge/component-catalog.js";
import {
  compileDeclarativeTree,
  normalizeComponentProps,
} from "../src/bridge/tree-compiler.js";
import {
  applyUiTreeTool,
  batchEditUiTreeTool,
  getComponentDefTool,
} from "../src/tools/oasis-editor-tools.js";

describe("Built-in Component Catalog & Batch get_component_def", () => {
  it("lists all built-in components and generates significantly smaller compact contracts without losing fields", () => {
    const all = listBuiltInComponents();
    expect(all.length).toBeGreaterThan(100);
    expect(all).toContain("GridPlus");
    expect(all).toContain("Form");
    expect(all).toContain("Tab");

    const fullForm = getComponentContract("Form", { detail: "full" });
    const compactForm = getComponentContract("Form", { detail: "compact" });
    expect(fullForm.found).toBe(true);
    expect(compactForm.found).toBe(true);
    expect(compactForm.code!.length).toBeLessThan(fullForm.code!.length * 0.75);
    // All critical props and enums are preserved in compact mode
    expect(compactForm.code).toContain("datasetFields?: FormDatasetFields[];");
    expect(compactForm.code).toContain("labelWidth?: ExpressionValue<string>;");
    expect(compactForm.code).toContain('"horizontal" | "vertical" | "inline"');
  });

  it("supports batch componentTypes lookup and keyword search via get_component_def", async () => {
    const batchRes = await getComponentDefTool.execute(null as any, {
      componentTypes: ["Form", "Dialog", "Tab"],
    });
    expect(batchRes.count).toBe(3);
    expect(Object.keys(batchRes.definitions)).toEqual(["Form", "Dialog", "Tab"]);
    expect(batchRes.definitions.Tab).toContain("tabItem?: TabItemConfig[];");

    const queryRes = await getComponentDefTool.execute(null as any, {
      query: "Upload",
    });
    expect(queryRes.matches.length).toBeGreaterThan(0);
    expect(queryRes.matches).toContain("FileUpload");

    expect(searchBuiltInComponents("grid")).toContain("GridPlus");
  });

  it("exposes PageRoot.events (onLoad) and runtime-globals pageAlias/router.remove contracts", () => {
    const compactRoot = getComponentContract("PageRoot", { detail: "compact" });
    const fullRoot = getComponentContract("PageRoot", { detail: "full" });
    expect(compactRoot.found).toBe(true);
    expect(compactRoot.code).toContain('events?: EventItem<"onLoad">[];');
    expect(compactRoot.code).toContain("pageAlias.publish");
    expect(fullRoot.found).toBe(true);
    expect(fullRoot.code).toContain("host === 'App'");

    const globals = getComponentContract("runtime-globals", { detail: "full" });
    expect(globals.found).toBe(true);
    expect(globals.code).toContain("export interface OasisPageAlias");
    expect(globals.code).toContain("pageAlias: OasisPageAlias;");
    expect(globals.code).toContain('export type PageAliasTiming = "onActivate" | "immediate";');
    expect(globals.code).toContain("unpublish:");
    expect(globals.code).toContain("invoke:");
    expect(globals.code).toContain("has:");
    expect(globals.code).toContain("list:");
    expect(globals.code).toContain("remove: () => void;");
  });

  it("exposes GridPlus customerProperty.quickFilterFields and exportFields whitelist in compact/full contracts", async () => {
    const compactGrid = getComponentContract("GridPlus", { detail: "compact" });
    const fullGrid = getComponentContract("GridPlus", { detail: "full" });
    expect(compactGrid.found).toBe(true);
    expect(compactGrid.code).toContain("quickFilterFields?: GridPlusFilter[];");
    expect(compactGrid.code).toContain("enableMultiSort?: boolean;");
    expect(compactGrid.code).toContain("export interface ExportFieldConfig");
    expect(compactGrid.code).toContain("exportFields?: ExportFieldConfig[];");
    expect(compactGrid.code).toContain("enableInlineGlobalFilter");
    expect(compactGrid.code).toContain("Popover");
    expect(fullGrid.found).toBe(true);
    expect(fullGrid.code).toContain("exportFields?: ExportFieldConfig[];");
    expect(fullGrid.code).toContain("白名单");
    expect(fullGrid.code).toContain("Calculated");
    expect(fullGrid.code).toContain("MReference");
    expect(fullGrid.code).toContain("双栏");
    expect(fullGrid.code).not.toContain("自动展示全量可用 BE 字段");

    const defRes = await getComponentDefTool.execute(null as any, {
      componentTypes: ["GridPlus"],
    });
    expect(defRes.definitions.GridPlus).toContain("quickFilterFields?: GridPlusFilter[];");
    expect(defRes.definitions.GridPlus).toContain("exportFields?: ExportFieldConfig[];");
    expect(defRes.definitions.GridPlus).toContain("enableMultiSort?: boolean;");

    const runtimeCtx = getComponentContract("runtime-context", { detail: "full" });
    expect(runtimeCtx.found).toBe(true);
    expect(runtimeCtx.code).toContain("enableMultiSort?: boolean;");
    expect(runtimeCtx.code).toContain('filterType?: "inline" | "advance" | "quick" | "config";');
  });

  it("exposes Input multiLanguageImmediateSave in compact/full contracts and get_component_def", async () => {
    const compactInput = getComponentContract("Input", { detail: "compact" });
    const fullInput = getComponentContract("Input", { detail: "full" });
    expect(compactInput.found).toBe(true);
    expect(compactInput.code).toContain("multiLanguageImmediateSave?: ExpressionValue<boolean>;");
    expect(compactInput.code).toContain("updateByBeField");
    expect(compactInput.code).toContain("i18nData");
    expect(fullInput.found).toBe(true);
    expect(fullInput.code).toContain("multiLanguageImmediateSave?: ExpressionValue<boolean>;");
    expect(fullInput.code).toContain("setFieldsValue");

    const defRes = await getComponentDefTool.execute(null as any, {
      componentTypes: ["Input"],
    });
    expect(defRes.definitions.Input).toContain("multiLanguageImmediateSave?: ExpressionValue<boolean>;");
  });
});

describe("Deterministic Props Compiler & Tree Validator", () => {
  it("applies deterministic fixes with explicit appliedFixes and warns without mutating ambiguous flexRatio", () => {
    const formNorm = normalizeComponentProps("Form", "add", {
      alias: "myForm",
      layout: "vertical",
      BEResultFields: ["Name"],
      placeholder: null,
    });
    expect(formNorm.props?.isFinishGuide).toBe(true);
    expect(formNorm.props?.type).toBe("be");
    expect(formNorm.props?.labelWidth).toBe("auto");
    expect(formNorm.props?.BEResultFields).toBeUndefined();
    expect(formNorm.props?.placeholder).toBeUndefined();
    expect(formNorm.appliedFixes.some((f) => f.includes('labelWidth="auto"'))).toBe(true);

    const containerNorm = normalizeComponentProps("Container", "add", {
      width: "300px",
    });
    expect(containerNorm.props?.widthType).toBe("fixed");
    expect(containerNorm.props?.flexRatio).toBe(0);
    expect(containerNorm.appliedFixes.some((f) => f.includes("flexRatio=0"))).toBe(true);

    const flexContainerNorm = normalizeComponentProps("Container", "add", {
      display: "flex",
      flexDirection: "row",
    });
    expect(flexContainerNorm.props?.flexRatio).toBeUndefined();
    expect(flexContainerNorm.warnings.some((w) => w.includes("flexRatio"))).toBe(true);

    const gridNorm = normalizeComponentProps("GridPlus", "add", {
      alias: "g1",
      columns: [
        { field: "Status", title: "状态", format: "tag" },
        { fieldName: "Gender", displayName: "性别", transformCode: "PERSON_GENDER" },
      ],
    });
    expect(gridNorm.props?.isFinishGuide).toBe(true);
    expect((gridNorm.props?.columns as any)[0]).toMatchObject({
      type: "Varchar",
      fieldProperties: "Standard",
      joinType: "general",
      controlType: "string",
      cellRender: "tag",
      format: "none",
    });
    expect((gridNorm.props?.columns as any)[1]).toMatchObject({
      type: "Varchar",
      fieldProperties: "Standard",
      joinType: "general",
      controlType: "string",
      transformCode: "PERSON_GENDER",
      format: "transform",
    });

    const ficNorm = normalizeComponentProps("FormItemContainer", "add", {
      gap: "12px",
      style: { padding: "8px" },
    });
    expect(ficNorm.props?.gap).toBeUndefined();
    expect(ficNorm.props?.style).toBeUndefined();
  });

  it("blocks invalid component types, leaf children, invalid enums, duplicate tab keys, and bad JS syntax", () => {
    const bad = compileDeclarativeTree([
      {
        type: "NotARealComponent",
        props: {},
      },
      {
        type: "Text",
        props: { text: "hi" },
        children: [{ type: "Button", props: { label: "nested" } }],
      },
      {
        type: "Form",
        props: {
          layout: "grid-invalid",
          events: [{ name: "afterToSubmit", code: "if (true { console.log(1) }" }],
        },
      },
      {
        type: "Tab",
        props: {
          tabItem: [
            { key: "k1", label: "一" },
            { key: "k1", label: "二" },
          ],
        },
      },
    ]);

    expect(bad.ok).toBe(false);
    expect(bad.errors.some((e) => e.includes("未知组件类型"))).toBe(true);
    expect(bad.errors.some((e) => e.includes("叶子组件"))).toBe(true);
    expect(bad.errors.some((e) => e.includes("非法枚举值"))).toBe(true);
    expect(bad.errors.some((e) => e.includes("语法错误"))).toBe(true);
    expect(bad.errors.some((e) => e.includes("重复的 tabItem.key"))).toBe(true);
  });

  it("compiles a valid nested tree with Tab slots cleanly", () => {
    const res = compileDeclarativeTree([
      {
        id: "$rootBox",
        type: "Container",
        props: { flexDirection: "column", flexRatio: 0 },
        children: [
          {
            id: "$tabs",
            type: "Tab",
            props: {
              alias: "detailTabs",
              defaultTabActiveKey: "base",
              tabItem: [
                { key: "base", label: "基本信息" },
                { key: "log", label: "变更日志" },
              ],
            },
            slots: {
              base: [{ type: "Form", props: { alias: "baseForm", layout: "vertical" } }],
              log: [{ type: "Text", props: { text: "日志内容" } }],
            },
          },
        ],
      },
    ]);
    expect(res.ok).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.totalNodes).toBe(4);
    expect(res.appliedFixes.some((f) => f.includes('labelWidth="auto"'))).toBe(true);
  });
});

describe("apply_ui_tree & Slim batch_edit_ui_tree", () => {
  it("apply_ui_tree delegates compiled tree and returns slim outline + appliedFixes", async () => {
    const mockEditor = {
      applyDeclarativeTree: vi.fn().mockResolvedValue({
        createdCount: 2,
        idMap: { $form: "node_form_1" },
        serializedNodes: {
          ROOT: { type: { resolvedName: "PageRoot" }, nodes: ["node_form_1"], props: {} },
          node_form_1: { type: { resolvedName: "Form" }, nodes: [], props: { alias: "f1" } },
        },
        selectedNodeId: "node_form_1",
      }),
    } as any;

    const out = await applyUiTreeTool.execute(mockEditor, {
      parentId: "ROOT",
      nodes: [{ id: "$form", type: "Form", props: { alias: "f1", layout: "vertical" } }],
    });

    expect(mockEditor.applyDeclarativeTree).toHaveBeenCalledTimes(1);
    expect(out.success).toBe(true);
    expect(out.idMap).toEqual({ $form: "node_form_1" });
    expect(out.appliedFixes.some((f: string) => f.includes('labelWidth="auto"'))).toBe(true);
    expect(out.outline).toContain("node_form_1 (Form)");
  });

  it("batch_edit_ui_tree omits heavy node payloads and returns slim summary + outline", async () => {
    const mockEditor = {
      addComponent: vi.fn().mockResolvedValue({
        nodeId: "n1",
        node: {
          nodeId: "n1",
          type: "Text",
          props: { hugePayload: "x".repeat(5000) },
          metadata: { extra: "y".repeat(5000) },
        },
      }),
      getSnapshot: vi.fn().mockResolvedValue({
        selectedNodeId: "n1",
        serializedNodes: {
          ROOT: { type: { resolvedName: "PageRoot" }, nodes: ["n1"], props: {} },
          n1: { type: { resolvedName: "Text" }, nodes: [], props: { text: "Hello" } },
        },
      }),
    } as any;

    const out = await batchEditUiTreeTool.execute(mockEditor, {
      actions: [{ action: "add", tempId: "$t", componentType: "Text", parentId: "ROOT", props: { text: "Hello" } }],
    });

    const serialized = JSON.stringify(out);
    expect(serialized).not.toContain("hugePayload");
    expect(out.summary).toEqual([{ index: 0, action: "add", nodeId: "n1", componentType: "Text" }]);
    expect(out.outline).toContain("n1 (Text)");
  });

  it("compiles and executes Dialog(showButton: false) containing multi-tab slots by temporarily opening overlay", async () => {
    const nodes = [
      {
        id: "$dlg",
        type: "Dialog",
        props: { alias: "detailDlg", title: "员工弹窗", showButton: false },
        children: [
          {
            id: "$tab",
            type: "Tab",
            props: {
              alias: "dlgTabs",
              defaultTabActiveKey: "base",
              tabItem: [
                { key: "base", label: "基础信息" },
                { key: "extra", label: "扩展信息" },
              ],
            },
            slots: {
              base: [{ type: "Form", props: { alias: "f1", layout: "vertical" } }],
              extra: [{ type: "Text", props: { text: "扩展内容" } }],
            },
          },
        ],
      },
    ];

    const compiled = compileDeclarativeTree(nodes);
    expect(compiled.ok).toBe(true);
    expect(compiled.totalNodes).toBe(4);
    expect(compiled.appliedFixes.some((f) => f.includes('labelWidth="auto"'))).toBe(true);

    // Simulate browser-side __OASIS_UI_EDITOR_BRIDGE__ with lazy Dialog + lazy Tab slots
    const calls: string[] = [];
    let dlgOpened = false;
    let tabSlot0Mounted = false;
    let tabSlot1Mounted = false;
    let dlgShowButton = false;
    const createdByParent: Record<string, string[]> = {};
    let seq = 0;

    const fakeBridge = {
      getAvailability: () => ({ ok: true }),
      addComponent: async ({ componentType, parentId, props }: any) => {
        const id = `${componentType}_${++seq}`;
        calls.push(`add:${componentType}@${parentId}`);
        if (componentType === "Dialog") dlgShowButton = props?.showButton !== false;
        createdByParent[parentId] = [...(createdByParent[parentId] || []), id];
        if (componentType === "Tab" && dlgOpened) tabSlot0Mounted = true;
        return { ok: true, data: { nodeId: id, node: { linkedNodes: {} } } };
      },
      setNodeProps: async (nodeId: string, patch: any) => {
        calls.push(`setProps:${nodeId}:${JSON.stringify(patch)}`);
        if (nodeId.startsWith("Dialog_") && patch.showButton !== undefined) {
          dlgShowButton = patch.showButton;
        }
        return { ok: true };
      },
      getNode: async (nodeId: string) => {
        if (nodeId.startsWith("Tab_")) {
          const linkedNodes: Record<string, string> = {};
          if (tabSlot0Mounted) linkedNodes["0"] = "slot_base";
          if (tabSlot1Mounted) linkedNodes["1"] = "slot_extra";
          return { ok: true, data: { linkedNodes } };
        }
        return { ok: true, data: { linkedNodes: {}, childIds: [] } };
      },
      clickNodeElementByText: async ({ nodeId, text }: any) => {
        calls.push(`click:${nodeId}:${text}`);
        if (nodeId.startsWith("Dialog_") && text === "Open" && dlgShowButton) {
          dlgOpened = true;
          return { ok: true };
        }
        if (nodeId.startsWith("Tab_") && dlgOpened && text === "扩展信息") {
          tabSlot1Mounted = true;
          return { ok: true };
        }
        if (nodeId.startsWith("Tab_") && dlgOpened && text === "基础信息") {
          return { ok: true };
        }
        return { ok: false };
      },
      getSnapshot: async () => ({ ok: true, data: { serializedNodes: {}, selectedNodeId: undefined } }),
      undo: async () => ({ ok: true }),
    };

    const mockPageBridge = {
      evaluate: async (script: string) => {
        const fn = new Function("window", "document", `return (${script});`);
        const fakeDoc = {
          querySelectorAll: (sel: string) => {
            if (sel === ".ant-modal-content" && dlgOpened) {
              return [{ getBoundingClientRect: () => ({ width: 500, height: 300 }) }];
            }
            if (sel === ".ant-modal-close" && dlgOpened) {
              return [
                {
                  getBoundingClientRect: () => ({ width: 20, height: 20 }),
                  click: () => {
                    dlgOpened = false;
                    calls.push("close:modal");
                  },
                },
              ];
            }
            return [];
          },
        };
        return await fn({ __OASIS_UI_EDITOR_BRIDGE__: fakeBridge }, fakeDoc);
      },
    } as any;

    const editor = new OasisEditorBridge(mockPageBridge);
    const res = await editor.applyDeclarativeTree({
      parentId: "ROOT",
      nodes: compiled.compiledNodes,
    });

    expect(res.createdCount).toBe(4);
    expect(dlgShowButton).toBe(false);
    expect(dlgOpened).toBe(false);
    expect(createdByParent["slot_base"]).toEqual(["Form_3"]);
    expect(createdByParent["slot_extra"]).toEqual(["Text_4"]);
    expect(calls).toContain('setProps:Dialog_1:{"showButton":true}');
    expect(calls).toContain("click:Dialog_1:Open");
    expect(calls).toContain("click:Tab_2:扩展信息");
    expect(calls).toContain("close:modal");
    expect(calls).toContain('setProps:Dialog_1:{"showButton":false}');
  });

  it("blocks BE-bound GridPlus/Form when ROOT.bmName is missing, and passes when rootProps.bmName is supplied", () => {
    const gridNodes = [
      {
        id: "$grid",
        type: "GridPlus",
        props: {
          alias: "personGrid",
          metaData: { beName: "TZTestPerson" },
          columns: [{ fieldName: "Name", displayName: "姓名" }],
        },
      },
    ];

    const missingBm = compileDeclarativeTree(gridNodes);
    expect(missingBm.ok).toBe(false);
    expect(missingBm.errors.some((e) => e.includes("ROOT 尚未配置 bmName"))).toBe(true);

    const withRootProps = compileDeclarativeTree(gridNodes, {
      rootProps: { bmName: "TZTestPerson" },
    });
    expect(withRootProps.ok).toBe(true);

    const withExistingRootBm = compileDeclarativeTree(gridNodes, {
      existingRootBmName: "TZTestPerson",
    });
    expect(withExistingRootBm.ok).toBe(true);

    const badDialogSubmit = compileDeclarativeTree([
      {
        type: "Dialog",
        props: {
          alias: "d1",
          footerContent: [{ label: "保存", buttonBehavior: "submit", formAlias: "wrongForm" }],
        },
        children: [{ type: "Form", props: { alias: "realForm", layout: "vertical" } }],
      },
    ]);
    expect(badDialogSubmit.ok).toBe(false);
    expect(badDialogSubmit.errors.some((e) => e.includes("formAlias"))).toBe(true);
  });

  it("handles Bridge instance replacement on every addComponent/setNodeProps (betecjide v1.7.0 behavior)", async () => {
    const win: any = {};
    let generation = 0;
    let seq = 0;
    const added: string[] = [];

    const mountFreshBridge = () => {
      const myGen = ++generation;
      const isCurrent = () => myGen === generation;
      win.__OASIS_UI_EDITOR_BRIDGE__ = {
        getAvailability: () =>
          isCurrent()
            ? { ok: true, data: { available: true } }
            : { ok: false, code: "NOT_READY", message: "UI editor bridge is not active" },
        setNodeProps: async (_nodeId: string, _patch: any) => {
          if (!isCurrent()) return { ok: false, code: "NOT_READY" };
          mountFreshBridge();
          return { ok: true };
        },
        addComponent: async ({ componentType }: any) => {
          if (!isCurrent()) return { ok: false, code: "NOT_READY", message: "UI editor bridge is not active" };
          const id = `${componentType}_${++seq}`;
          added.push(id);
          mountFreshBridge();
          return { ok: true, data: { nodeId: id, node: { linkedNodes: {} } } };
        },
        getSnapshot: async () =>
          isCurrent()
            ? { ok: true, data: { serializedNodes: {}, selectedNodeId: "Text_2" } }
            : { ok: false, code: "NOT_READY" },
        undo: async () => ({ ok: true }),
      };
    };
    mountFreshBridge();

    const mockPageBridge = {
      evaluate: async (script: string) => {
        const fn = new Function("window", "document", `return (${script});`);
        return await fn(win, { querySelectorAll: () => [] });
      },
    } as any;

    const editor = new OasisEditorBridge(mockPageBridge);
    const res = await editor.applyDeclarativeTree({
      parentId: "ROOT",
      rootProps: { bmName: "OJourneyDefinitionModel" },
      nodes: [
        {
          type: "Container",
          props: { display: "block", flexRatio: 0 },
          children: [{ type: "Text", props: { text: "客户旅程" } }],
        },
      ],
    });

    expect(res.createdCount).toBe(2);
    expect(added).toEqual(["Container_1", "Text_2"]);
    expect(generation).toBeGreaterThan(3);
  });

  it("apply_ui_tree merges live IDE listComponents so environment-specific components like FlexContainer are allowed", async () => {
    const mockEditor = {
      listComponents: vi.fn().mockResolvedValue({
        components: [{ name: "FlexContainer" }, { name: "Text" }],
      }),
      applyDeclarativeTree: vi.fn().mockResolvedValue({
        createdCount: 1,
        idMap: {},
        serializedNodes: {
          ROOT: { type: { resolvedName: "PageRoot" }, nodes: ["fc_1"], props: {} },
          fc_1: { type: { resolvedName: "FlexContainer" }, nodes: [], props: {} },
        },
      }),
    } as any;

    const out = await applyUiTreeTool.execute(mockEditor, {
      parentId: "ROOT",
      nodes: [{ type: "FlexContainer", props: {} }],
    });
    expect(out.success).toBe(true);
    expect(mockEditor.applyDeclarativeTree).toHaveBeenCalledTimes(1);
  });

  it("warns when _type JSExpression calls getFormFields() and validates function-body syntax", () => {
    const withGetFormFields = compileDeclarativeTree([
      {
        type: "PopoverInput",
        props: {
          fieldName: "code",
          displayName: "编码",
          disabled: {
            _type: "JSExpression",
            value: "const data = context.form?.getFormFields?.() || {};\nreturn !data.programId;",
            defaultValue: true,
          },
        },
      },
    ]);
    expect(withGetFormFields.ok).toBe(true);
    expect(withGetFormFields.warnings.some((w) => w.includes("getFormFields") && w.includes("context.form?.data"))).toBe(true);

    const withReactiveData = compileDeclarativeTree([
      {
        type: "PopoverInput",
        props: {
          fieldName: "code",
          displayName: "编码",
          disabled: {
            _type: "JSExpression",
            value: "const data = context.form?.data || {};\nreturn !data.programId;",
            defaultValue: true,
          },
        },
      },
    ]);
    expect(withReactiveData.ok).toBe(true);
    expect(withReactiveData.warnings).toEqual([]);

    const badSyntax = compileDeclarativeTree([
      {
        type: "Text",
        props: {
          text: {
            _type: "JSExpression",
            value: "return (;",
          },
        },
      },
    ]);
    expect(badSyntax.ok).toBe(false);
    expect(badSyntax.errors.some((e) => e.includes("JSExpression") && e.includes("语法错误"))).toBe(true);
  });

  it("auto-fills menuId and clears parentMenuId for GridPlus global menu buttons while preserving child parentMenuId", () => {
    const res = compileDeclarativeTree(
      [
        {
          type: "GridPlus",
          props: {
            metaData: { beName: "Order" },
            columns: [{ fieldName: "Name", displayName: "名称" }],
            globalOperationConfig: {
              quantity: 3,
              buttons: [
                { operationType: "menu", buttonName: "更多操作", parentMenuId: "should-be-cleared" },
                { operationType: "menu", buttonName: "导入导出", menuId: "menu-io" },
                { operationType: "export", buttonName: "导出", parentMenuId: "menu-io" },
              ],
            },
          },
        },
      ],
      { rootProps: { bmName: "OrderBM" } }
    );
    expect(res.ok).toBe(true);
    const gridProps = (res.compiledNodes[0] as any).props;
    const buttons = gridProps.globalOperationConfig.buttons;
    expect(typeof buttons[0].menuId).toBe("string");
    expect(buttons[0].menuId.length).toBeGreaterThan(8);
    expect(buttons[0].parentMenuId).toBe("");
    expect(buttons[1].menuId).toBe("menu-io");
    expect(buttons[1].parentMenuId).toBe("");
    expect(buttons[2].parentMenuId).toBe("menu-io");
  });

  it("validates rootProps.events trigger and JS syntax (including PageRoot.onLoad and non-async await pitfall)", () => {
    const validOnLoad = compileDeclarativeTree(
      [{ type: "Text", props: { text: "列表页" } }],
      {
        rootProps: {
          bmName: "OrderBM",
          events: [
            {
              trigger: "onLoad",
              code: "pageAlias.publish('order.list.refresh', () => { context.orderGrid?.refreshGrid(); });",
            },
          ],
        },
      }
    );
    expect(validOnLoad.ok).toBe(true);
    expect(validOnLoad.errors).toEqual([]);

    const invalidTrigger = compileDeclarativeTree(
      [{ type: "Text", props: { text: "列表页" } }],
      {
        rootProps: {
          events: [{ trigger: "onClick", code: "pageAlias.publish('a', () => {});" }],
        },
      }
    );
    expect(invalidTrigger.ok).toBe(false);
    expect(invalidTrigger.errors.some((e) => e.includes('仅支持 "onLoad"'))).toBe(true);

    const invalidRootCode = compileDeclarativeTree(
      [{ type: "Text", props: { text: "列表页" } }],
      {
        rootProps: {
          events: [
            {
              trigger: "onLoad",
              code: "Promise.resolve().then((res) => { await pageAlias.invoke('order.list.refresh'); router.remove(); });",
            },
          ],
        },
      }
    );
    expect(invalidRootCode.ok).toBe(false);
    expect(invalidRootCode.errors.some((e) => e.includes("rootProps.events[0].code 语法错误"))).toBe(true);
  });

  it("validates GridPlus customerProperty.quickFilterFields structure and warns on top-level placement", () => {
    const validQuickFilter = compileDeclarativeTree(
      [
        {
          type: "GridPlus",
          props: {
            alias: "orderGrid",
            metaData: { beName: "Order" },
            columns: [{ fieldName: "OrderNo", displayName: "订单号" }],
            customerProperty: {
              enableInlineGlobalFilter: false,
              quickFilterFields: [
                {
                  fieldName: "OrderNo",
                  controlType: "string",
                  defaultOperator: "LIKE",
                  operators: ["LIKE", "EQ"],
                },
              ],
            },
          },
        },
      ],
      { rootProps: { bmName: "OrderBM" } }
    );
    expect(validQuickFilter.ok).toBe(true);
    expect(validQuickFilter.errors).toEqual([]);
    expect(validQuickFilter.warnings).toEqual([]);
    expect(
      ((validQuickFilter.compiledNodes[0] as any).props.customerProperty.quickFilterFields as any[])[0].fieldName
    ).toBe("OrderNo");

    const topLevelMisplaced = compileDeclarativeTree(
      [
        {
          type: "GridPlus",
          props: {
            alias: "orderGrid",
            metaData: { beName: "Order" },
            columns: [{ fieldName: "OrderNo", displayName: "订单号" }],
            quickFilterFields: [{ fieldName: "OrderNo", controlType: "string" }],
          },
        },
      ],
      { rootProps: { bmName: "OrderBM" } }
    );
    expect(topLevelMisplaced.ok).toBe(true);
    expect(
      topLevelMisplaced.warnings.some((w) => w.includes("customerProperty.quickFilterFields"))
    ).toBe(true);

    const invalidNotArray = compileDeclarativeTree(
      [
        {
          type: "GridPlus",
          props: {
            alias: "orderGrid",
            metaData: { beName: "Order" },
            columns: [{ fieldName: "OrderNo", displayName: "订单号" }],
            customerProperty: {
              quickFilterFields: { _type: "JSExpression", value: "return [];" },
            },
          },
        },
      ],
      { rootProps: { bmName: "OrderBM" } }
    );
    expect(invalidNotArray.ok).toBe(false);
    expect(
      invalidNotArray.errors.some((e) => e.includes("customerProperty.quickFilterFields") && e.includes("数组"))
    ).toBe(true);

    const missingFieldName = compileDeclarativeTree(
      [
        {
          type: "GridPlus",
          props: {
            alias: "orderGrid",
            metaData: { beName: "Order" },
            columns: [{ fieldName: "OrderNo", displayName: "订单号" }],
            customerProperty: {
              quickFilterFields: [{ controlType: "string" }],
            },
          },
        },
      ],
      { rootProps: { bmName: "OrderBM" } }
    );
    expect(missingFieldName.ok).toBe(false);
    expect(
      missingFieldName.errors.some((e) => e.includes("quickFilterFields[0]") && e.includes("fieldName"))
    ).toBe(true);
  });

  it("validates GridPlus customerProperty.enableMultiSort as boolean and keeps default off", () => {
    const grid = (customerProperty?: unknown) =>
      compileDeclarativeTree(
        [
          {
            type: "GridPlus",
            props: {
              alias: "orderGrid",
              metaData: { beName: "Order" },
              columns: [{ fieldName: "OrderNo", displayName: "订单号" }],
              ...(customerProperty === undefined ? {} : { customerProperty }),
            },
          },
        ],
        { rootProps: { bmName: "OrderBM" } }
      );

    const enabled = grid({ enableMultiSort: true });
    expect(enabled.ok).toBe(true);
    expect(((enabled.compiledNodes[0] as any).props.customerProperty).enableMultiSort).toBe(true);

    const disabled = grid({ enableMultiSort: false });
    expect(disabled.ok).toBe(true);
    expect(((disabled.compiledNodes[0] as any).props.customerProperty).enableMultiSort).toBe(false);

    const omitted = grid({ enableInlineGlobalFilter: false });
    expect(omitted.ok).toBe(true);
    expect(((omitted.compiledNodes[0] as any).props.customerProperty).enableMultiSort).toBeUndefined();

    const invalid = grid({ enableMultiSort: "true" });
    expect(invalid.ok).toBe(false);
    expect(invalid.errors.some((e) => e.includes("customerProperty.enableMultiSort") && e.includes("布尔"))).toBe(true);

    const expr = grid({ enableMultiSort: { _type: "JSExpression", value: "return true;" } });
    expect(expr.ok).toBe(false);
  });

  it("validates GridPlus exportFields whitelist structure and warns on customerProperty placement", () => {
    const validWhitelist = compileDeclarativeTree(
      [
        {
          type: "GridPlus",
          props: {
            alias: "orderGrid",
            metaData: { beName: "Order" },
            columns: [{ fieldName: "OrderNo", displayName: "订单号" }],
            exportFields: [
              { fieldName: "OrderNo", desc: "订单号", messageCode: "Order.OrderNo" },
              { fieldName: "Remark" },
              { fieldName: "TotalAmount", desc: "", messageCode: "" },
            ],
          },
        },
      ],
      { rootProps: { bmName: "OrderBM" } }
    );
    expect(validWhitelist.ok).toBe(true);
    expect(validWhitelist.errors).toEqual([]);
    expect(validWhitelist.warnings).toEqual([]);
    expect(((validWhitelist.compiledNodes[0] as any).props.exportFields as any[])[0].fieldName).toBe(
      "OrderNo"
    );

    const validEmptyWhitelist = compileDeclarativeTree(
      [
        {
          type: "GridPlus",
          props: {
            alias: "orderGrid",
            metaData: { beName: "Order" },
            columns: [{ fieldName: "OrderNo", displayName: "订单号" }],
            exportFields: [],
          },
        },
      ],
      { rootProps: { bmName: "OrderBM" } }
    );
    expect(validEmptyWhitelist.ok).toBe(true);
    expect(validEmptyWhitelist.errors).toEqual([]);
    expect(validEmptyWhitelist.warnings).toEqual([]);

    const nestedMisplaced = compileDeclarativeTree(
      [
        {
          type: "GridPlus",
          props: {
            alias: "orderGrid",
            metaData: { beName: "Order" },
            columns: [{ fieldName: "OrderNo", displayName: "订单号" }],
            customerProperty: {
              exportFields: [{ fieldName: "OrderNo" }],
            },
          },
        },
      ],
      { rootProps: { bmName: "OrderBM" } }
    );
    expect(nestedMisplaced.ok).toBe(true);
    expect(
      nestedMisplaced.warnings.some((w) => w.includes("customerProperty.exportFields"))
    ).toBe(true);

    const invalidNotArray = compileDeclarativeTree(
      [
        {
          type: "GridPlus",
          props: {
            alias: "orderGrid",
            metaData: { beName: "Order" },
            columns: [{ fieldName: "OrderNo", displayName: "订单号" }],
            exportFields: { _type: "JSExpression", value: "return [];" },
          },
        },
      ],
      { rootProps: { bmName: "OrderBM" } }
    );
    expect(invalidNotArray.ok).toBe(false);
    expect(
      invalidNotArray.errors.some((e) => e.includes("props.exportFields") && e.includes("数组"))
    ).toBe(true);

    const missingFieldName = compileDeclarativeTree(
      [
        {
          type: "GridPlus",
          props: {
            alias: "orderGrid",
            metaData: { beName: "Order" },
            columns: [{ fieldName: "OrderNo", displayName: "订单号" }],
            exportFields: [{ fieldName: "   ", desc: "空白" }, { desc: "无字段名" }],
          },
        },
      ],
      { rootProps: { bmName: "OrderBM" } }
    );
    expect(missingFieldName.ok).toBe(false);
    expect(
      missingFieldName.errors.some((e) => e.includes("exportFields[0]") && e.includes("fieldName"))
    ).toBe(true);
    expect(
      missingFieldName.errors.some((e) => e.includes("exportFields[1]") && e.includes("fieldName"))
    ).toBe(true);

    const invalidOptionalTypes = compileDeclarativeTree(
      [
        {
          type: "GridPlus",
          props: {
            alias: "orderGrid",
            metaData: { beName: "Order" },
            columns: [{ fieldName: "OrderNo", displayName: "订单号" }],
            exportFields: [{ fieldName: "OrderNo", desc: 123, messageCode: true }],
          },
        },
      ],
      { rootProps: { bmName: "OrderBM" } }
    );
    expect(invalidOptionalTypes.ok).toBe(false);
    expect(
      invalidOptionalTypes.errors.some((e) => e.includes("exportFields[0].desc"))
    ).toBe(true);
    expect(
      invalidOptionalTypes.errors.some((e) => e.includes("exportFields[0].messageCode"))
    ).toBe(true);
  });
});
