import { describe, it, expect, vi } from "vitest";
import {
  allOasisTools,
  sanitizeEditorProps,
  formatEvaluateOutput,
} from "../src/tools/oasis-editor-tools.js";

describe("oasis-editor-tools tests", () => {
  it("should define all standard oasis tools with zod schemas", () => {
    const names = allOasisTools.map((t) => t.name);
    expect(names).toContain("launch_browser");
    expect(names).toContain("inspect_ui_tree");
    expect(names).toContain("edit_ui_tree");
    expect(names).toContain("batch_edit_ui_tree");
    expect(names).toContain("save_page");
    expect(names).toContain("get_ui_components");
    expect(names).toContain("get_component_def");
    expect(names).toContain("click_ui_element");
    expect(names).toContain("open_blank_canvas");
    expect(names).toContain("inspect_network");
    expect(names).toContain("page_fetch");
    expect(names).toContain("evaluate_browser");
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
    expect(getDefTool.parameters.safeParse({}).success).toBe(false);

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
});
