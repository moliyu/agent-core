import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { mountMenu } from "../src/bridge/menu-actions.js";
import { generateQuickRefMarkdown } from "../src/knowledge/component-catalog.js";
import { allOasisTools } from "../src/tools/oasis-editor-tools.js";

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

function tz(url: string) {
  return JSON.parse(decodeURIComponent(url.split("tzParams=")[1]));
}

describe("inspect_be promptSearch contract", () => {
  it("sends page:1 and limit on all three promptSearch calls", async () => {
    const urls: string[] = [];
    const request = async (req: any) => {
      urls.push(req.url);
      if (req.url.includes("business-entities/field")) return { ok: true, data: [{ name: "Name" }] };
      return { ok: true, data: { root: [], total: 0 } };
    };
    await runInspect(request, { beName: "TZTestPerson" });
    const prompts = urls.filter((u) => u.includes("promptSearch"));
    expect(prompts.map((u) => u.split("promptSearch/")[1].split("?")[0]).sort()).toEqual([
      "DatasetConfiguration",
      "FilterConfiguration",
      "TZMetaBMBEConfigPrompt",
    ]);
    for (const u of prompts) expect(tz(u)).toMatchObject({ page: 1, limit: 50 });
  });

  it("returns warnings instead of silently swallowing errors", async () => {
    const request = async (req: any) => {
      if (req.url.includes("business-entities/field")) return { ok: true, data: [] };
      if (req.url.includes("business-entities/dataset")) return { ok: false, status: 404 };
      if (req.url.includes("DatasetConfiguration")) throw new Error("boom");
      if (req.url.includes("TZMetaBMBEConfigPrompt") || req.url.includes("TZBENamePrompt")) {
        return { ok: false, status: 500, data: { msg: "bad" } };
      }
      return { ok: true, data: { root: [] } };
    };
    const res = await runInspect(request, { beName: "X" });
    expect(res.warnings.join("\n")).toContain("Dataset 列表 查询失败（boom）");
    expect(res.warnings.join("\n")).toContain("BE/BM 映射查询 查询失败（HTTP 500");
  });

  it("omits warnings on clean results and flags truncation when total > rows", async () => {
    const clean = await runInspect(async () => ({ ok: true, data: { root: [{ Name: "A" }], total: 1 } }), {});
    expect(clean.warnings).toBeUndefined();
    expect(clean.truncated).toBeUndefined();

    const rows = Array.from({ length: 3 }, (_, i) => ({ Name: `BM_${i}` }));
    const res = await runInspect(async () => ({ ok: true, data: { root: rows, total: 9 } }), {});
    expect(res.truncated).toBe(true);
    expect(res.warnings).toContain("BM 列表已截断（返回 3 / 总计 9，受后端 maxPrompt/limit 限制）");
  });
});

describe("mount_menu refresh failure", () => {
  it.each([
    ["throws", () => Promise.reject(new Error("net down")), "net down"],
    ["HTTP 500", () => Promise.resolve({ ok: false, status: 500, data: { msg: "x" } }), "HTTP 500"],
  ])("still succeeds with warnings when refresh %s", async (_n, refresh, expected) => {
    const bridge = {
      connection: { close: vi.fn() },
      evaluate: vi.fn(async () => ({
        url: "https://h/app/demoapp/dashboard?ac=demoapp",
        isLoginPage: false,
        appCode: "demoapp",
        authToken: "a.b.c",
      })),
      fetch: vi.fn(async ({ url }: any) => {
        if (url.includes("/site/app/demoapp/menu"))
          return { ok: true, status: 200, data: [{ id: "n1", treeId: "tree-001", pagesId: "P1", title: "T", type: "ITEM" }] };
        if (url.includes("/menuNodesTree"))
          return { ok: true, status: 200, data: { root: [{ Id: "n1", TreeId: "tree-001", ParentId: "0", Type: "1", Title: "T", PagesId: "P1", Path: "/t" }] } };
        if (url.includes("/infra/menu/refresh/")) return refresh();
        return { ok: true, status: 200, data: {} };
      }),
      reload: vi.fn(async () => {}),
      navigate: vi.fn(async () => {}),
    } as any;
    const res = await mountMenu(
      { pageId: "P1", title: "T", reload: false, navigate: false },
      {
        listTabs: async () => [{ id: "app-1", url: "https://h/app/demoapp/dashboard", isPreview: false }],
        connectTab: async () => bridge,
      }
    );
    expect(res.success).toBe(true);
    expect(res.status).toBe("already_mounted");
    expect(res.warnings?.[0]).toContain("菜单缓存刷新失败");
    expect(res.warnings?.[0]).toContain(expected);
  });
});

describe("contract docs", () => {
  it("quick ref carries corrected field matrix, BS notes and request pointer", () => {
    const md = generateQuickRefMarkdown();
    expect(md).toContain("MReference");
    expect(md).toContain("可排序");
    expect(md).toContain("Vertical");
    expect(md).toContain("BS:{bsName}:{actionCode}");
    expect(md).toContain("isOpen=true");
    expect(md).toContain("DATA_AND_API §1.3");
    expect(md).not.toContain("`Calculated`/`MReference` 不可排序筛选");
  });

  it("DATA_AND_API.md has §1.3 red lines with paired operator rule", () => {
    const md = fs.readFileSync(path.resolve(__dirname, "../templates/components/DATA_AND_API.md"), "utf8");
    expect(md).toContain("### 1.3 后端查询与写入契约红线");
    expect(md).toContain("updateByBeField");
    expect(md).toContain('"Name-operator": "07"');
    expect(md).toContain("page: 1");
  });
});
