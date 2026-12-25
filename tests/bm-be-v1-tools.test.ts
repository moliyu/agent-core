import { describe, it, expect, vi } from "vitest";
import { syncTableMetadata } from "../src/bridge/table-sync-actions.js";
import { ensureBe } from "../src/bridge/be-actions.js";
import { ensureBm } from "../src/bridge/bm-actions.js";
import { allOasisTools } from "../src/tools/oasis-editor-tools.js";

type MockFetchHandler = (req: {
  url: string;
  method?: string;
  body?: unknown;
}) => Promise<{ ok: boolean; status: number; data: unknown }> | { ok: boolean; status: number; data: unknown };

function createMockSessionDeps(handler: MockFetchHandler) {
  const calls: Array<{ url: string; method: string; body: any }> = [];
  const bridge = {
    connection: { close: vi.fn() },
    evaluate: vi.fn(async () => ({
      url: "https://oasis.local/ide/editor",
      isLoginPage: false,
      appCode: "demoapp",
      authToken: "header.payload.sig",
    })),
    fetch: vi.fn(async (req: any) => {
      const method = String(req.method ?? "GET").toUpperCase();
      calls.push({ url: req.url, method, body: req.body });
      return await handler({ url: req.url, method, body: req.body });
    }),
  } as any;

  return {
    calls,
    bridge,
    deps: {
      listTabs: async () => [
        { id: "ide-1", url: "https://oasis.local/ide/editor", title: "IDE", isPreview: false },
      ],
      connectTab: async () => bridge,
    },
  };
}

function parseTzParams(url: string): Record<string, any> {
  const idx = url.indexOf("tzParams=");
  if (idx === -1) return {};
  const raw = url.slice(idx + "tzParams=".length).split("&")[0];
  return JSON.parse(decodeURIComponent(raw));
}

describe("bm-be V1 MCP tool registration", () => {
  it("registers sync_table_metadata, ensure_be and ensure_bm as offline tools", () => {
    for (const name of ["sync_table_metadata", "ensure_be", "ensure_bm"]) {
      const tool = allOasisTools.find((t) => t.name === name);
      expect(tool, `missing tool ${name}`).toBeDefined();
      expect(tool!.executionMode).toBe("offline");
      expect(tool!.requiresEditor).toBe(false);
    }

    const syncTool = allOasisTools.find((t) => t.name === "sync_table_metadata")!;
    expect(() => syncTool.parameters.parse({ tableNames: [] })).toThrow();
    const parsedSync = syncTool.parameters.parse({ tableNames: ["TZ_DEMO_ORDER"], fullRebuild: false });
    expect("fullRebuild" in parsedSync).toBe(false);
    expect(parsedSync.confirmI18nDdl).toBeUndefined();

    const bmTool = allOasisTools.find((t) => t.name === "ensure_bm")!;
    const parsedBm = bmTool.parameters.parse({ bmName: "OrderBM", classId: "ignored" });
    expect("classId" in parsedBm).toBe(false);
  });
});

describe("syncTableMetadata", () => {
  it("rejects empty tableNames and unconfirmed enableI18nColumns before connecting", async () => {
    const listTabs = vi.fn();
    await expect(syncTableMetadata({ tableNames: [] }, { listTabs })).rejects.toThrow("tableNames");
    await expect(
      syncTableMetadata(
        {
          tableNames: ["TZ_DEMO"],
          enableI18nColumns: [{ tableName: "TZ_DEMO", columnName: "NAME" }],
        },
        { listTabs }
      )
    ).rejects.toThrow("confirmI18nDdl");
    expect(listTabs).not.toHaveBeenCalled();
  });

  it("handles ApiResponse code OK, polls to SUCCESS with fullRebuild=true, and returns TZTable/TZColumn summaries", async () => {
    let pollCount = 0;
    const { calls, deps } = createMockSessionDeps(({ url, method }) => {
      if (url.endsWith("/table/sync/create") && method === "POST") {
        return { ok: true, status: 200, data: { code: "OK", data: { taskId: "task-1" } } };
      }
      if (url.endsWith("/table/sync/progress/task-1")) {
        pollCount += 1;
        const status = pollCount === 1 ? "PENDING" : pollCount === 2 ? "RUNNING" : "SUCCESS";
        return {
          ok: true,
          status: 200,
          data: {
            code: "OK",
            data: {
              taskId: "task-1",
              status,
              progress: status === "SUCCESS" ? 100 : 50,
              totalCount: 1,
              successCount: status === "SUCCESS" ? 1 : 0,
              failedCount: 0,
            },
          },
        };
      }
      if (url.includes("/com/TZTable/TZTable/searchList")) {
        return {
          ok: true,
          status: 200,
          data: {
            code: "0",
            root: [{ Id: "tbl-1", Name: "TZ_DEMO", DataSource: "main", ActiveFlg: "Y", Desc: "Demo" }],
          },
        };
      }
      if (url.includes("/com/TZTable/TZTable/tbl-1/TZColumn/searchList")) {
        return {
          ok: true,
          status: 200,
          data: {
            code: "0",
            root: [
              { Id: "col-1", Name: "ID", DataType: "VARCHAR", Textlen: 64, NotNull: "Y", SupportI18n: "N" },
              { Id: "col-2", Name: "NAME", DataType: "VARCHAR", Textlen: 128, NotNull: "N", SupportI18n: "N" },
            ],
          },
        };
      }
      return { ok: false, status: 404, data: { msg: url } };
    });

    const res = await syncTableMetadata(
      { tableNames: ["TZ_DEMO"] },
      { ...deps, sleep: async () => {} }
    );

    expect(res.success).toBe(true);
    expect(res.status).toBe("synced");
    expect(res.fullRebuild).toBe(true);
    expect(res.taskId).toBe("task-1");
    expect(pollCount).toBe(3);
    expect(res.tables?.[0]).toMatchObject({
      id: "tbl-1",
      name: "TZ_DEMO",
      columnCount: 2,
      i18nColumnCount: 0,
    });

    const createCall = calls.find((c) => c.url.endsWith("/table/sync/create"))!;
    expect(createCall.body).toEqual({
      dataSource: "main",
      fullRebuild: true,
      tableNames: ["TZ_DEMO"],
    });
  });

  it("enables SupportI18n only when confirmI18nDdl is true", async () => {
    const { calls, deps } = createMockSessionDeps(({ url }) => {
      if (url.endsWith("/table/sync/create")) {
        return { ok: true, status: 200, data: { code: "OK", data: { taskId: "task-i18n" } } };
      }
      if (url.endsWith("/table/sync/progress/task-i18n")) {
        return { ok: true, status: 200, data: { code: "OK", data: { taskId: "task-i18n", status: "SUCCESS", progress: 100 } } };
      }
      if (url.includes("/com/TZTable/TZTable/searchList")) {
        return { ok: true, status: 200, data: { code: "0", root: [{ Id: "tbl-1", Name: "TZ_DEMO", DataSource: "main" }] } };
      }
      if (url.includes("/TZColumn/searchList")) {
        return { ok: true, status: 200, data: { code: "0", root: [{ Id: "col-2", Name: "NAME", DataType: "VARCHAR", SupportI18n: "N" }] } };
      }
      if (url.includes("/TZColumn/updateObj/col-2")) {
        return { ok: true, status: 200, data: { code: "0" } };
      }
      return { ok: false, status: 404, data: {} };
    });

    const res = await syncTableMetadata(
      {
        tableNames: ["TZ_DEMO"],
        enableI18nColumns: [{ tableName: "TZ_DEMO", columnName: "NAME" }],
        confirmI18nDdl: true,
      },
      { ...deps, sleep: async () => {} }
    );

    expect(res.success).toBe(true);
    expect(res.i18nChanges).toEqual([
      { tableName: "TZ_DEMO", columnName: "NAME", columnId: "col-2", status: "enabled" },
    ]);
    expect(res.tables?.[0].i18nColumnCount).toBe(1);
    const updCall = calls.find((c) => c.url.includes("/TZColumn/updateObj/col-2"))!;
    expect(updCall.body).toEqual({
      dataset: "",
      data: { "Id-value": "col-2", "SupportI18n-value": "Y" },
    });
  });

  it("returns failed status on FAILED, cancels on timeout, and maps 401 to need_login", async () => {
    const failedDeps = createMockSessionDeps(({ url }) => {
      if (url.endsWith("/table/sync/create")) {
        return { ok: true, status: 200, data: { code: "OK", data: { taskId: "task-f" } } };
      }
      return {
        ok: true,
        status: 200,
        data: {
          code: "OK",
          data: {
            taskId: "task-f",
            status: "FAILED",
            errorMessage: "部分表同步失败: 成功 0, 失败 1",
            failedTables: [
              {
                tableName: "TZ_DEMO_FAIL",
                errorMessage: "constraint [TZ_INDEX_COLUMN.UK_TZ_INDEX_COLUMN_INDEX_COLUMN]",
              },
            ],
          },
        },
      };
    });
    const failedRes = await syncTableMetadata({ tableNames: ["TZ_DEMO_FAIL"] }, { ...failedDeps.deps, sleep: async () => {} });
    expect(failedRes.success).toBe(false);
    expect(failedRes.status).toBe("failed");
    expect(failedRes.message).toContain("部分表同步失败");
    expect(failedRes.message).toContain("TZ_DEMO_FAIL");
    expect(failedRes.message).toContain("UK_TZ_INDEX_COLUMN_INDEX_COLUMN");

    let clock = 0;
    const timeoutMock = createMockSessionDeps(({ url }) => {
      if (url.endsWith("/table/sync/create")) {
        return { ok: true, status: 200, data: { code: "OK", data: { taskId: "task-t" } } };
      }
      if (url.endsWith("/table/sync/cancel/task-t")) {
        return { ok: true, status: 200, data: { code: "OK", data: { cancelled: true } } };
      }
      clock += 500;
      return { ok: true, status: 200, data: { code: "OK", data: { taskId: "task-t", status: "RUNNING", progress: 20 } } };
    });
    const timeoutRes = await syncTableMetadata(
      { tableNames: ["TZ_SLOW"], timeoutMs: 200, pollIntervalMs: 0 },
      { ...timeoutMock.deps, sleep: async () => {}, now: () => clock }
    );
    expect(timeoutRes.success).toBe(false);
    expect(timeoutRes.status).toBe("timeout");
    expect(timeoutRes.cancelledOnTimeout).toBe(true);
    expect(timeoutMock.calls.some((c) => c.url.endsWith("/table/sync/cancel/task-t"))).toBe(true);

    const authMock = createMockSessionDeps(() => ({ ok: false, status: 401, data: { msg: "unauthorized" } }));
    const authRes = await syncTableMetadata({ tableNames: ["TZ_DEMO"] }, authMock.deps);
    expect(authRes.success).toBe(false);
    expect(authRes.status).toBe("need_login");
  });
});

describe("ensureBe", () => {
  it("creates BE, Join (with spec/constraint) BEFORE Field, and refreshes field cache then BE cache", async () => {
    const order: string[] = [];
    const { calls, deps } = createMockSessionDeps(({ url, method }) => {
      if (url.includes("/TZMetaBE/searchList")) return { ok: true, status: 200, data: { code: "0", root: [] } };
      if (url.endsWith("/TZMetaBE/addObj") && method === "POST") {
        order.push("be:add");
        return { ok: true, status: 200, data: { code: "0", data: { Id: "be-1" } } };
      }
      if (url.includes("/TZMetaJoin/searchList")) return { ok: true, status: 200, data: { code: "0", root: [] } };
      if (url.includes("/TZMetaJoin/addObj")) {
        order.push("join:add");
        return { ok: true, status: 200, data: { code: "0", data: { Id: "join-1" } } };
      }
      if (url.includes("/TZMetaJoinSpec/searchList")) return { ok: true, status: 200, data: { code: "0", root: [] } };
      if (url.includes("/TZMetaJoinSpec/addObj")) {
        order.push("spec:add");
        return { ok: true, status: 200, data: { code: "0", data: { Id: "spec-1" } } };
      }
      if (url.includes("/TZMetaJoinCnstr/searchList")) return { ok: true, status: 200, data: { code: "0", root: [] } };
      if (url.includes("/TZMetaJoinCnstr/addObj")) {
        order.push("cnstr:add");
        return { ok: true, status: 200, data: { code: "0", data: { Id: "cnstr-1" } } };
      }
      if (url.includes("/TZMetaField/searchList")) return { ok: true, status: 200, data: { code: "0", root: [] } };
      if (url.includes("/TZMetaField/addObj")) {
        order.push("field:add");
        return { ok: true, status: 200, data: { code: "0", data: { Id: "fld-1" } } };
      }
      if (url.includes("/TZMetaField/refreshCache")) {
        order.push("field:refresh");
        return { ok: true, status: 200, data: { code: "0" } };
      }
      if (url.includes("/TZMetaBE/refreshCache")) {
        order.push("be:refresh");
        return { ok: true, status: 200, data: { code: "0" } };
      }
      return { ok: false, status: 404, data: { url } };
    });

    const res = await ensureBe(
      {
        beName: "DemoOrder",
        tableName: "TZ_DEMO_ORDER",
        dataSource: "main",
        joins: [
          {
            name: "ByCustomer",
            table: "TZ_CUSTOMER",
            specs: [{ name: "ByCustomer", sourceField: "CustomerId", destinationColumn: "ID" }],
            constraints: [{ name: "ActiveOnly", destinationColumn: "ACTIVE_FLG", value: "Y" }],
          },
        ],
        fields: [
          {
            name: "CustomerName",
            join: "ByCustomer",
            column: "NAME",
            type: "Varchar",
          },
        ],
      },
      deps
    );

    expect(res.success).toBe(true);
    expect(res.beId).toBe("be-1");
    expect(order).toEqual(["be:add", "join:add", "spec:add", "cnstr:add", "field:add", "field:refresh", "be:refresh"]);
    expect(res.cacheRefreshed).toEqual({ fields: true, fieldCount: 1, be: true });

    const fieldAdd = calls.find((c) => c.url.includes("/TZMetaField/addObj"))!;
    expect(fieldAdd.body.data["FieldType-value"]).toBe("SReference");

    const fieldRefresh = calls.find((c) => c.url.includes("/TZMetaField/refreshCache"))!;
    expect(parseTzParams(fieldRefresh.url)).toEqual({ data: "fld-1" });
    const beRefresh = calls.find((c) => c.url.includes("/TZMetaBE/refreshCache"))!;
    expect(parseTzParams(beRefresh.url)).toEqual({ data: "DemoOrder" });
  });

  it("is idempotent, diffs only changed fields with ModificationNumber, and supports table/sys field generators", async () => {
    const { calls, deps } = createMockSessionDeps(({ url }) => {
      if (url.includes("/TZMetaBE/searchList")) {
        return {
          ok: true,
          status: 200,
          data: {
            code: "0",
            root: [{ Id: "be-1", Name: "DemoOrder", Table: "TZ_DEMO_ORDER", DataSource: "main", Comments: "old", ModificationNumber: 3 }],
          },
        };
      }
      if (url.includes("/TZMetaBE/updateObj/be-1")) return { ok: true, status: 200, data: { code: "0" } };
      if (url.includes("/TZMetaField/searchList")) {
        return {
          ok: true,
          status: 200,
          data: {
            code: "0",
            root: [
              { Id: "f-1", Name: "OrderNo", Column: "ORDER_NO", Type: "Varchar", TextLength: 64, ModificationNumber: 2 },
            ],
          },
        };
      }
      if (url.includes("/TZMetaField/getTableColumns")) {
        return {
          ok: true,
          status: 200,
          data: {
            root: 2,
            data: [
              { colName: "ORDER_NO", fieldName: "OrderNo", fieldType: "Varchar", controlType: null },
              { colName: "AMOUNT", fieldName: "Amount", fieldType: "Number", controlType: null },
            ],
          },
        };
      }
      if (url.includes("/TZMetaField/generatorFields")) return { ok: true, status: 200, data: { code: "0" } };
      if (url.endsWith("/TZMetaBE/generatedSysFields")) return { ok: true, status: 200, data: { code: "0" } };
      if (url.includes("/TZMetaField/updateObj/f-1")) return { ok: true, status: 200, data: { code: "0" } };
      if (url.includes("/TZMetaField/refreshCache")) return { ok: true, status: 200, data: { code: "0" } };
      if (url.includes("/TZMetaBE/refreshCache")) return { ok: false, status: 500, data: { msg: "cache boom" } };
      return { ok: false, status: 404, data: { url } };
    });

    const res = await ensureBe(
      {
        beName: "DemoOrder",
        comments: "old",
        syncColumnsFromTable: true,
        generateSysFields: true,
        fields: [{ name: "OrderNo", column: "ORDER_NO", textLength: 128 }],
      },
      deps
    );

    expect(res.success).toBe(true);
    expect(res.skipped).toEqual([
      { kind: "be", name: "DemoOrder", id: "be-1" },
      { kind: "sys_fields", name: "DemoOrder", id: "be-1" },
    ]);
    expect(res.updated).toEqual([
      { kind: "field", name: "OrderNo", id: "f-1", changedFields: ["TextLength"] },
    ]);
    expect(res.generatedColumns).toEqual(["AMOUNT"]);
    expect(res.cacheRefreshed).toEqual({ fields: true, fieldCount: 1, be: false });
    expect(res.warnings?.[0]).toContain("缓存刷新失败");

    const genCall = calls.find((c) => c.url.includes("/generatorFields"))!;
    expect(genCall.body.sysFields).toBe(false);
    expect(typeof genCall.body.tabFields).toBe("string");
    expect(JSON.parse(genCall.body.tabFields)).toEqual([
      { colName: "AMOUNT", fieldName: "Amount", fieldType: "Number", controlType: "string" },
    ]);

    const sysCall = calls.find((c) => c.url.endsWith("/generatedSysFields"))!;
    expect(sysCall.body).toEqual({ data: "be-1" });

    const updField = calls.find((c) => c.url.includes("/TZMetaField/updateObj/f-1"))!;
    expect(updField.body.data).toEqual({
      "Id-value": "f-1",
      "ModificationNumber-value": 2,
      "TextLength-value": 128,
    });
  });

  it("records sys_fields in created only when generatedSysFields adds new fields", async () => {
    let sysGenerated = false;
    const { deps } = createMockSessionDeps(({ url }) => {
      if (url.includes("/TZMetaBE/searchList")) {
        return { ok: true, status: 200, data: { code: "0", root: [{ Id: "be-1", Name: "DemoOrder", Table: "TZ_DEMO_ORDER" }] } };
      }
      if (url.includes("/TZMetaField/searchList")) {
        return {
          ok: true,
          status: 200,
          data: {
            code: "0",
            root: sysGenerated ? [{ Id: "f-id", Name: "Id" }, { Id: "f-crt", Name: "Created" }] : [],
          },
        };
      }
      if (url.endsWith("/TZMetaBE/generatedSysFields")) {
        sysGenerated = true;
        return { ok: true, status: 200, data: { code: "0" } };
      }
      if (url.includes("/TZMetaBE/refreshCache")) return { ok: true, status: 200, data: { code: "0" } };
      return { ok: false, status: 404, data: { url } };
    });

    const first = await ensureBe({ beName: "DemoOrder", generateSysFields: true }, deps);
    expect(first.created).toEqual([{ kind: "sys_fields", name: "DemoOrder", id: "be-1" }]);
    expect(first.skipped.some((s) => s.kind === "sys_fields")).toBe(false);

    const second = await ensureBe({ beName: "DemoOrder", generateSysFields: true }, deps);
    expect(second.created).toEqual([]);
    expect(second.skipped).toContainEqual({ kind: "sys_fields", name: "DemoOrder", id: "be-1" });
  });

  it("throws when creating a new BE without tableName", async () => {
    const { deps } = createMockSessionDeps(() => ({ ok: true, status: 200, data: { code: "0", root: [] } }));
    await expect(ensureBe({ beName: "MissingTableBe" }, deps)).rejects.toThrow("tableName");
  });
});

describe("ensureBm", () => {
  it("creates Link, BM, primary and child BMEntity, and refreshes Link cache BEFORE BM cache", async () => {
    const order: string[] = [];
    const { calls, deps } = createMockSessionDeps(({ url, method }) => {
      if (url.includes("/TZMetaLink/searchList")) return { ok: true, status: 200, data: { code: "0", root: [] } };
      if (url.endsWith("/TZMetaLink/addObj") && method === "POST") {
        order.push("link:add");
        return { ok: true, status: 200, data: { code: "0", data: { Id: "lnk-1" } } };
      }
      if (url.includes("/TZMetaBM/searchList")) return { ok: true, status: 200, data: { code: "0", root: [] } };
      if (url.endsWith("/TZMetaBM/addObj") && method === "POST") {
        order.push("bm:add");
        return { ok: true, status: 200, data: { code: "0", data: { Id: "bm-1" } } };
      }
      if (url.includes("/TZMetaBMEntity/searchList")) return { ok: true, status: 200, data: { code: "0", root: [] } };
      if (url.includes("/TZMetaBMEntity/addObj")) {
        order.push("entity:add");
        return { ok: true, status: 200, data: { code: "0", data: { Id: `ent-${order.length}` } } };
      }
      if (url.includes("/TZMetaLink/refreshCache")) {
        order.push("link:refresh");
        return { ok: true, status: 200, data: { code: "0" } };
      }
      if (url.includes("/TZMetaBM/refreshCache")) {
        order.push("bm:refresh");
        return { ok: true, status: 200, data: { code: "0" } };
      }
      return { ok: false, status: 404, data: { url } };
    });

    const res = await ensureBm(
      {
        bmName: "OrderBM",
        primaryBeName: "DemoOrder",
        module: "Sales",
        links: [
          {
            name: "OrderToLine",
            parentBeName: "DemoOrder",
            childBeName: "DemoOrderLine",
            sourceFieldName: "Id",
            destFieldName: "OrderId",
          },
        ],
        childEntities: [{ beName: "DemoOrderLine", linkName: "OrderToLine" }],
      },
      deps
    );

    expect(res.success).toBe(true);
    expect(res.bmId).toBe("bm-1");
    expect(order).toEqual(["link:add", "bm:add", "entity:add", "entity:add", "link:refresh", "bm:refresh"]);
    expect(res.cacheRefreshed).toEqual({
      links: true,
      linkNames: ["OrderToLine"],
      bm: true,
      refreshOrder: ["link", "bm"],
    });
    const bmSearchCall = calls.find((c) => c.url.includes("/TZMetaBM/searchList"))!;
    expect(String(parseTzParams(bmSearchCall.url).resultFld)).not.toContain("ClassId");
    const bmAddCall = calls.find((c) => c.url.endsWith("/bm/TZMetaBM/TZMetaBM/addObj"))!;
    expect(bmAddCall).toBeDefined();
    expect("ClassId-value" in bmAddCall.body.data).toBe(false);
    expect(parseTzParams(calls.find((c) => c.url.includes("/TZMetaLink/refreshCache"))!.url)).toEqual({
      data: "OrderToLine",
    });
    expect(parseTzParams(calls.find((c) => c.url.includes("/TZMetaBM/refreshCache"))!.url)).toEqual({
      data: "OrderBM",
    });
  });

  it("diffs existing items with ModificationNumber and records cache refresh warnings", async () => {
    const { calls, deps } = createMockSessionDeps(({ url }) => {
      if (url.includes("/TZMetaLink/searchList")) {
        return {
          ok: true,
          status: 200,
          data: {
            code: "0",
            root: [{ Id: "lnk-1", Name: "OrderToLine", ParentBEName: "DemoOrder", ChildBEName: "DemoOrderLine", Active: "Y", ModificationNumber: 1 }],
          },
        };
      }
      if (url.includes("/TZMetaBM/searchList")) {
        return {
          ok: true,
          status: 200,
          data: {
            code: "0",
            root: [{ Id: "bm-1", Name: "OrderBM", PrimaryBEName: "DemoOrder", Comments: "old", ModificationNumber: 4 }],
          },
        };
      }
      if (url.includes("/TZMetaBM/updateObj/bm-1")) return { ok: true, status: 200, data: { code: "0" } };
      if (url.includes("/TZMetaBMEntity/searchList")) {
        return {
          ok: true,
          status: 200,
          data: {
            code: "0",
            root: [
              { Id: "ent-1", BEName: "DemoOrder", LinkName: "", Active: "Y" },
              { Id: "ent-2", BEName: "DemoOrderLine", LinkName: "OrderToLine", Active: "Y" },
            ],
          },
        };
      }
      if (url.includes("/TZMetaLink/refreshCache")) return { ok: false, status: 500, data: { msg: "link err" } };
      if (url.includes("/TZMetaBM/refreshCache")) return { ok: true, status: 200, data: { code: "0" } };
      return { ok: false, status: 404, data: { url } };
    });

    const res = await ensureBm(
      {
        bmName: "OrderBM",
        comments: "new",
        links: [{ name: "OrderToLine", parentBeName: "DemoOrder", childBeName: "DemoOrderLine" }],
        childEntities: [{ beName: "DemoOrderLine", linkName: "OrderToLine" }],
      },
      deps
    );

    expect(res.success).toBe(true);
    expect(res.updated).toEqual([{ kind: "bm", name: "OrderBM", id: "bm-1", changedFields: ["Comments"] }]);
    expect(res.skipped.length).toBe(3);
    expect(res.cacheRefreshed.links).toBe(false);
    expect(res.cacheRefreshed.bm).toBe(true);
    expect(res.warnings?.[0]).toContain("Link（OrderToLine）缓存刷新失败");
    expect(calls.find((c) => c.url.includes("/TZMetaBM/updateObj/bm-1"))!.body.data).toEqual({
      "Id-value": "bm-1",
      "ModificationNumber-value": 4,
      "Comments-value": "new",
    });
  });

  it("prechecks TZMetaBM and primaryBeName before creating TZMetaLink to avoid orphan links", async () => {
    const missingPrimary = createMockSessionDeps(({ url }) => {
      if (url.includes("/TZMetaBM/searchList")) return { ok: true, status: 200, data: { code: "0", root: [] } };
      if (url.includes("/TZMetaLink/addObj")) return { ok: true, status: 200, data: { code: "0", data: { Id: "lnk-orphan" } } };
      return { ok: false, status: 404, data: { url } };
    });
    await expect(
      ensureBm(
        {
          bmName: "NewBM",
          links: [{ name: "L1", parentBeName: "P", childBeName: "C" }],
        },
        missingPrimary.deps
      )
    ).rejects.toThrow("primaryBeName");
    expect(missingPrimary.calls.some((c) => c.url.includes("/TZMetaLink/addObj"))).toBe(false);

    const bmSearchFail = createMockSessionDeps(({ url }) => {
      if (url.includes("/TZMetaBM/searchList")) return { ok: false, status: 500, data: { code: "1012", msg: "boom" } };
      if (url.includes("/TZMetaLink/addObj")) return { ok: true, status: 200, data: { code: "0", data: { Id: "lnk-orphan" } } };
      return { ok: false, status: 404, data: { url } };
    });
    await expect(
      ensureBm(
        {
          bmName: "NewBM",
          primaryBeName: "P",
          links: [{ name: "L1", parentBeName: "P", childBeName: "C" }],
        },
        bmSearchFail.deps
      )
    ).rejects.toThrow("查询 BM「NewBM」失败");
    expect(bmSearchFail.calls.some((c) => c.url.includes("/TZMetaLink/addObj"))).toBe(false);
  });

  it("throws when creating a new BM without primaryBeName", async () => {
    const { deps } = createMockSessionDeps(() => ({ ok: true, status: 200, data: { code: "0", root: [] } }));
    await expect(ensureBm({ bmName: "NewBM" }, deps)).rejects.toThrow("primaryBeName");
  });
});
