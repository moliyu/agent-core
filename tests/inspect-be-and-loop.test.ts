import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, afterEach } from "vitest";
import { getComponentContract } from "../src/knowledge/component-catalog.js";
import { allOasisTools, resolveToolExecutionMode } from "../src/tools/oasis-editor-tools.js";
import { STUDIO_MCP_INSTRUCTIONS, StudioMcpHttpHandler } from "../src/studio/mcp-http.js";
import { MCP_SERVER_INSTRUCTIONS } from "../src/mcp/server.js";
import { StudioApprovalGate } from "../src/studio/approval-gate.js";
import { StudioBridgeHub } from "../src/studio/bridge-hub.js";
import { StudioServer, resolveStudioTurnTimeoutMs } from "../src/studio/server.js";
import { EngineRegistry } from "../src/studio/runners/engine-registry.js";
import type { AgentRunRequest, AgentRunner, StudioAgentEvent } from "../src/studio/types.js";

const inspectBe = allOasisTools.find((t) => t.name === "inspect_be")!;
const getUiComponents = allOasisTools.find((t) => t.name === "get_ui_components")!;
const getComponentDef = allOasisTools.find((t) => t.name === "get_component_def")!;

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

describe("1. inspect_be V1 zero-backend-change upgrade", () => {
  it("supports beKeyword + onlyChildBe via TZMetaBMBEConfigPrompt with cap 50 and fallback to TZBENamePrompt", async () => {
    const urls: string[] = [];
    const res = await runInspect(
      async (req) => {
        urls.push(req.url);
        if (req.url.includes("TZMetaBMBEConfigPrompt")) {
          return {
            ok: true,
            data: {
              total: 1,
              root: [
                {
                  Id: "1",
                  BMName: "TZOrderBM",
                  BEName: "TZOrderFile",
                  ParentBeName: "TZOrder",
                  beComments: "订单附件",
                },
              ],
            },
          };
        }
        return { ok: false, status: 404 };
      },
      { beKeyword: "File", onlyChildBe: true, limit: 120 }
    );

    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("promptSearch/TZMetaBMBEConfigPrompt");
    const tz = parseTzParams(urls[0]);
    expect(tz.limit).toBe(50);
    expect(tz.condition["BEName-operator"]).toBe("07");
    expect(tz.condition["BEName-value"]).toBe("File");
    expect(tz.condition["ParentBeName-operator"]).toBe("12");
    expect(res.total).toBe(1);
    expect(res.items).toEqual([
      {
        bmName: "TZOrderBM",
        beName: "TZOrderFile",
        parentBeName: "TZOrder",
        beComments: "订单附件",
        isChild: true,
      },
    ]);
    expect(String(res.nextStepHint)).toContain("inspect_be");

    // Chinese keyword uses beComments-operator:"07"
    const zhUrls: string[] = [];
    await runInspect(
      async (req) => {
        zhUrls.push(req.url);
        return { ok: true, data: { total: 0, root: [] } };
      },
      { beKeyword: "附件" }
    );
    const zhTz = parseTzParams(zhUrls[0]);
    expect(zhTz.condition["beComments-operator"]).toBe("07");
    expect(zhTz.condition["beComments-value"]).toBe("附件");

    // Fallback to TZBENamePrompt when TZMetaBMBEConfigPrompt fails
    const fbUrls: string[] = [];
    const fbRes = await runInspect(
      async (req) => {
        fbUrls.push(req.url);
        if (req.url.includes("TZMetaBMBEConfigPrompt")) {
          return { ok: false, status: 404, data: { msg: "not found" } };
        }
        return {
          ok: true,
          data: {
            total: 1,
            root: [{ BMName: "BM_A", BEName: "BE_File", ParentBeName: "BE_Main" }],
          },
        };
      },
      { beKeyword: "File", onlyChildBe: true }
    );
    expect(fbUrls.some((u) => u.includes("TZBENamePrompt"))).toBe(true);
    expect(fbRes.items[0]).toMatchObject({
      bmName: "BM_A",
      beName: "BE_File",
      parentBeName: "BE_Main",
      isChild: true,
    });
  });

  it("supports bmNames batch query (cap 10) via TZMetaBMBEConfigPrompt and falls back to /business-entities/summary", async () => {
    const tooMany = Array.from({ length: 11 }, (_, i) => `BM_${i}`);
    await expect(runInspect(async () => ({ ok: true, data: {} }), { bmNames: tooMany })).rejects.toThrow(
      /10.*beKeyword/i
    );

    const urls: string[] = [];
    const batchRes = await runInspect(
      async (req) => {
        urls.push(req.url);
        return {
          ok: true,
          data: {
            root: [
              { BMName: "BM1", BEName: "Order", ParentBeName: "", beComments: "订单" },
              { BMName: "BM1", BEName: "OrderFile", ParentBeName: "Order", beComments: "订单附件" },
              { BMName: "BM2", BEName: "Lead", ParentBeName: "", beComments: "线索" },
            ],
          },
        };
      },
      { bmNames: ["BM1", "BM2"] }
    );

    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("TZMetaBMBEConfigPrompt");
    const tz = parseTzParams(urls[0]);
    expect(tz.condition["BMName-operator"]).toBe("10");
    expect(tz.condition["BMName-value"]).toEqual(["BM1", "BM2"]);
    expect(batchRes.byBm.BM1).toHaveLength(2);
    expect(batchRes.byBm.BM1[0].isPrimary).toBe(true);
    expect(batchRes.byBm.BM1[1]).toMatchObject({
      beName: "OrderFile",
      parentBeName: "Order",
      isPrimary: false,
    });
    expect(batchRes.byBm.BM2).toHaveLength(1);

    // Fallback to /business-entities/summary
    const fbUrls: string[] = [];
    const fbRes = await runInspect(
      async (req) => {
        fbUrls.push(req.url);
        if (req.url.includes("TZMetaBMBEConfigPrompt")) {
          return { ok: false, status: 500 };
        }
        if (req.url.includes("businessModule=BM1")) {
          return { ok: true, data: [{ name: "Order", displayName: "订单", link: null }] };
        }
        return {
          ok: true,
          data: [{ name: "LeadFile", displayName: "线索附件", link: "Lead/LeadFile" }],
        };
      },
      { bmNames: ["BM1", "BM2"] }
    );
    expect(fbUrls.filter((u) => u.includes("/business-entities/summary"))).toHaveLength(2);
    expect(fbRes.byBm.BM1[0]).toMatchObject({ beName: "Order", isPrimary: true });
    expect(fbRes.byBm.BM2[0]).toMatchObject({
      beName: "LeadFile",
      parentBeName: "Lead",
      isPrimary: false,
    });
  });

  it("supports listAttachmentReady with graceful 403 fallback to File child BE search", async () => {
    const okRes = await runInspect(
      async (req) => {
        expect(req.url).toContain("/com/TZMetaBE/TZBeAttachmentConfig/searchList");
        expect(parseTzParams(req.url).limit).toBe(50);
        return {
          ok: true,
          data: {
            total: 1,
            root: [{ Id: "c1", BeName: "TZContract", Code: "CONTRACT_DOC", Name: "合同附件", MaxCount: 10 }],
          },
        };
      },
      { listAttachmentReady: true, limit: 99 }
    );
    expect(okRes.fallback).toBe(false);
    expect(okRes.attachmentConfigs).toHaveLength(1);
    expect(okRes.attachmentConfigs[0]).toMatchObject({ beName: "TZContract", code: "CONTRACT_DOC" });

    // 403 fallback
    const fbUrls: string[] = [];
    const fbRes = await runInspect(
      async (req) => {
        fbUrls.push(req.url);
        if (req.url.includes("TZBeAttachmentConfig/searchList")) {
          return { ok: false, status: 403, data: { msg: "forbidden" } };
        }
        return {
          ok: true,
          data: {
            total: 1,
            root: [{ BMName: "TZCaseBM", BEName: "TZCaseFile", ParentBeName: "TZCase", beComments: "案件文件" }],
          },
        };
      },
      { listAttachmentReady: true }
    );
    expect(fbRes.fallback).toBe(true);
    expect(fbRes.attachmentConfigs).toEqual([]);
    expect(fbRes.childFileBes).toHaveLength(1);
    expect(String(fbRes.nextStepHint)).toContain("MultipleUpload");
  });

  it("supports includeAttachmentConfigs only with bmName + beName and degrades gracefully on 403/404", async () => {
    await expect(
      runInspect(async () => ({ ok: true, data: [] }), { includeAttachmentConfigs: true })
    ).rejects.toThrow(/bmName.*beName/i);

    const urls: string[] = [];
    const primaryRes = await runInspect(
      async (req) => {
        urls.push(req.url);
        if (req.url.includes("/attachmentConfigs")) {
          return { ok: true, data: [{ code: "MAIN_ATT", name: "主附件" }] };
        }
        if (req.url.includes("/business-entities/field")) return { ok: true, data: [{ name: "Id" }] };
        if (req.url.includes("/business-entities/dataset")) return { ok: true, data: [] };
        return { ok: true, data: { root: [] } };
      },
      { bmName: "OrderBM", beName: "Order", includeAttachmentConfigs: true }
    );
    expect(urls.some((u) => u === "/com/OrderBM/Order/attachmentConfigs")).toBe(true);
    expect(primaryRes.attachmentConfigs).toEqual([{ code: "MAIN_ATT", name: "主附件" }]);

    // Child BE with parentBeName + 404 graceful degrade
    const childUrls: string[] = [];
    const childRes = await runInspect(
      async (req) => {
        childUrls.push(req.url);
        if (req.url.includes("/attachmentConfigs")) {
          return { ok: false, status: 404, data: { msg: "not configured" } };
        }
        if (req.url.includes("/business-entities/field")) return { ok: true, data: [{ name: "Id" }] };
        if (req.url.includes("/business-entities/dataset")) return { ok: true, data: [] };
        return { ok: true, data: { root: [] } };
      },
      { bmName: "OrderBM", beName: "OrderItem", parentBeName: "Order", includeAttachmentConfigs: true }
    );
    expect(childUrls.some((u) => u === "/com/OrderBM/Order/OrderItem/attachmentConfigs")).toBe(true);
    expect(childRes.attachmentConfigs).toEqual([]);
    expect(childRes.attachmentConfigNote).toBeTruthy();
  });

  it("upgrades BM list mode to TZBMNamePrompt with default limit 20, hard cap 80, condition pushdown and anti-N+1 hint", async () => {
    const urls: string[] = [];
    const rows = Array.from({ length: 80 }, (_, i) => ({
      Id: String(i),
      Name: `BM_${i}`,
      PrimaryBEName: `BE_${i}`,
      Module: "CRM",
      Comments: `业务模型 ${i}`,
    }));
    const res = await runInspect(
      async (req) => {
        urls.push(req.url);
        return { ok: true, data: { total: 210, root: rows } };
      },
      { limit: 500 }
    );
    expect(urls[0]).toContain("promptSearch/TZBMNamePrompt");
    expect(parseTzParams(urls[0]).limit).toBe(80);
    expect(res.returnedCount).toBe(80);
    expect(res.totalBusinessModels).toBe(210);
    expect(res.businessModels[0]).toMatchObject({
      name: "BM_0",
      primaryBeName: "BE_0",
      comments: "业务模型 0",
    });
    expect(String(res.bmHint)).toContain("beKeyword");
    expect(String(res.bmHint)).toContain("onlyChildBe");
    expect(String(res.bmHint)).toContain("listAttachmentReady");
  });

  it("lightweights beName mode: prefers /business-entities/dataset and uses TZMetaBMBEConfigPrompt for owningBms", async () => {
    const urls: string[] = [];
    const res = await runInspect(
      async (req) => {
        urls.push(req.url);
        if (req.url.includes("/business-entities/field")) return { ok: true, data: [{ name: "Name" }] };
        if (req.url.includes("/business-entities/dataset")) {
          return { ok: true, data: [{ id: "d1", name: "DefaultDS", displayName: "默认数据集" }] };
        }
        if (req.url.includes("TZMetaBMBEConfigPrompt")) {
          return {
            ok: true,
            data: {
              root: [{ BMName: "OrderBM", BEName: "OrderItem", ParentBeName: "Order" }],
            },
          };
        }
        return { ok: true, data: { root: [] } };
      },
      { beName: "OrderItem" }
    );

    expect(urls.some((u) => u.includes("/business-entities/dataset?businessName=OrderItem"))).toBe(true);
    expect(urls.some((u) => u.includes("DatasetConfiguration"))).toBe(false);
    expect(urls.some((u) => u.includes("BmConfiguration"))).toBe(false);
    expect(urls.some((u) => u.includes("TZMetaBMBEConfigPrompt"))).toBe(true);
    expect(res.datasets).toEqual([{ id: "d1", name: "DefaultDS", displayName: "默认数据集" }]);
    expect(res.owningBms).toEqual([{ bmName: "OrderBM", parentBeName: "Order", isPrimary: false }]);
    expect(res.suggestedBmNames).toEqual(["OrderBM"]);
  });

  it("client-filters beKeyword + onlyChildBe across bounded pages when promptSearch ignores condition (incl. TZBENamePrompt fallback & cap warning)", async () => {
    const allRows = [
      ...Array.from({ length: 50 }, (_, i) => ({
        BMName: `OrgBM_${i}`,
        BEName: `OrgEntity_${i}`,
        ParentBeName: i % 3 === 0 ? `OrgParent_${i}` : "",
        beComments: `组织实体 ${i}`,
      })),
      { BMName: "TzPerformanceYear", BEName: "TzMainFile", ParentBeName: "", beComments: "主文件实体（无父BE）" },
      { BMName: "TzPerformanceYear", BEName: "TzPerformanceFile", ParentBeName: "TzPerformanceBu", beComments: "绩效附件" },
      { BMName: "TzAuditBM", BEName: "TzAuditDoc", ParentBeName: "TzAudit", beComments: "Audit File Attachment" },
      { BMName: "FileArchiveBM", BEName: "ArchiveItem", ParentBeName: "ArchiveMain", beComments: "归档明细" },
      ...Array.from({ length: 16 }, (_, i) => ({
        BMName: `TailBM_${i}`,
        BEName: `TailEntity_${i}`,
        ParentBeName: "",
        beComments: `尾部实体 ${i}`,
      })),
    ];

    const serveUnfiltered = (urls: string[]) => async (req: any) => {
      urls.push(req.url);
      if (req.url.includes("TZMetaBMBEConfigPrompt")) {
        const tz = parseTzParams(req.url);
        const start = (tz.page - 1) * tz.limit;
        return {
          ok: true,
          data: { total: allRows.length, root: allRows.slice(start, start + tz.limit) },
        };
      }
      return { ok: false, status: 404 };
    };

    // Page 1 slice (offset 0, limit 2): finds all 3 matching child BEs across pages, slices first 2
    const urls1: string[] = [];
    const res1 = await runInspect(serveUnfiltered(urls1), { beKeyword: "file", onlyChildBe: true, limit: 2, offset: 0 });
    expect(parseTzParams(urls1[0]).condition).toMatchObject({
      "BEName-operator": "07",
      "BEName-value": "file",
      "ParentBeName-operator": "12",
    });
    expect(res1.total).toBe(3);
    expect(res1.returnedCount).toBe(2);
    expect(res1.truncated).toBe(true);
    expect(res1.nextOffset).toBe(2);
    expect(res1.items.map((x: any) => x.beName)).toEqual(["TzPerformanceFile", "TzAuditDoc"]);
    expect(res1.items.every((x: any) => Boolean(x.parentBeName))).toBe(true);

    // Page 2 slice (offset 2, limit 2): returns 3rd matching child BE (matched via bmName)
    const urls2: string[] = [];
    const res2 = await runInspect(serveUnfiltered(urls2), { beKeyword: "file", onlyChildBe: true, limit: 2, offset: 2 });
    expect(res2.total).toBe(3);
    expect(res2.offset).toBe(2);
    expect(res2.returnedCount).toBe(1);
    expect(res2.truncated).toBeUndefined();
    expect(res2.items.map((x: any) => x.beName)).toEqual(["ArchiveItem"]);

    // Fallback to TZBENamePrompt when TZMetaBMBEConfigPrompt fails and TZBENamePrompt also ignores condition
    const fbRes = await runInspect(
      async (req) => {
        if (req.url.includes("TZMetaBMBEConfigPrompt")) return { ok: false, status: 500 };
        return {
          ok: true,
          data: {
            total: 3,
            root: [
              { BMName: "BM_X", BEName: "MainBe", ParentBeName: "", beComments: "主实体" },
              { BMName: "BM_X", BEName: "MainFile", ParentBeName: "", beComments: "主文件" },
              { BMName: "BM_X", BEName: "ChildFile", ParentBeName: "MainBe", beComments: "子文件" },
            ],
          },
        };
      },
      { beKeyword: "File", onlyChildBe: true }
    );
    expect(fbRes.source).toBe("TZBENamePrompt");
    expect(fbRes.total).toBe(1);
    expect(fbRes.items.map((x: any) => x.beName)).toEqual(["ChildFile"]);

    // Bounded scan cap warning when unfiltered dataset exceeds scan cap
    const capUrls: string[] = [];
    const capRes = await runInspect(
      async (req) => {
        capUrls.push(req.url);
        const tz = parseTzParams(req.url);
        const start = (tz.page - 1) * tz.limit;
        const pageRows = Array.from({ length: tz.limit }, (_, i) => ({
          BMName: `HugeBM_${start + i}`,
          BEName: `HugeBe_${start + i}`,
          ParentBeName: "",
          beComments: "无关",
        }));
        return { ok: true, data: { total: 1200, root: pageRows } };
      },
      { beKeyword: "File", onlyChildBe: true }
    );
    expect(capUrls.length).toBeLessThanOrEqual(10);
    expect(capRes.total).toBe(0);
    expect(capRes.truncated).toBe(true);
    expect((capRes.warnings || []).join("\n")).toContain("上限");
  });

  it("client-filters listAttachmentReady fallback when TZMetaBMBEConfigPrompt ignores condition", async () => {
    const res = await runInspect(
      async (req) => {
        if (req.url.includes("TZBeAttachmentConfig/searchList")) {
          return { ok: false, status: 403, data: { msg: "forbidden" } };
        }
        const tz = parseTzParams(req.url);
        const rows =
          tz.page === 1
            ? Array.from({ length: 50 }, (_, i) => ({
                BMName: `Org_${i}`,
                BEName: `OrgMain_${i}`,
                ParentBeName: "",
              }))
            : [
                { BMName: "TzPerformanceYear", BEName: "TzPerformanceFile", ParentBeName: "TzPerformanceBu", beComments: "附件" },
                { BMName: "TzPerformanceYear", BEName: "TzPerformanceMainFile", ParentBeName: "", beComments: "主文件" },
              ];
        return { ok: true, data: { total: 52, root: rows } };
      },
      { listAttachmentReady: true }
    );
    expect(res.fallback).toBe(true);
    expect(res.total).toBe(1);
    expect(res.childFileBes.map((x: any) => x.beName)).toEqual(["TzPerformanceFile"]);
  });

  it("falls back to standalone File/附件 BEs when listAttachmentReady child-BE fallback returns 0 items", async () => {
    const promptConditions: Array<Record<string, any>> = [];
    const res = await runInspect(
      async (req) => {
        if (req.url.includes("TZBeAttachmentConfig/searchList")) {
          return { ok: false, status: 403, data: { msg: "forbidden" } };
        }
        if (req.url.includes("TZMetaBMBEConfigPrompt")) {
          const tz = parseTzParams(req.url);
          promptConditions.push(tz.condition || {});
          return {
            ok: true,
            data: {
              total: 3,
              root: [
                { BMName: "TzOrgBM", BEName: "TzOrgMain", ParentBeName: "", beComments: "组织主表" },
                { BMName: "TzPerformanceYear", BEName: "TzPerformanceFile", ParentBeName: "", beComments: "绩效文件" },
                { BMName: "TzContractBM", BEName: "TzContractDoc", ParentBeName: "", beComments: "合同附件" },
              ],
            },
          };
        }
        return { ok: false, status: 404 };
      },
      { listAttachmentReady: true }
    );

    expect(promptConditions.length).toBeGreaterThanOrEqual(2);
    expect(promptConditions[0]["ParentBeName-operator"]).toBe("12");
    expect(promptConditions[1]["ParentBeName-operator"]).toBeUndefined();
    expect(promptConditions[1]["BEName-value"]).toBe("File");

    expect(res.fallback).toBe(true);
    expect(res.childFileBes).toEqual([]);
    expect(res.standaloneFileBes).toEqual([
      {
        bmName: "TzPerformanceYear",
        beName: "TzPerformanceFile",
        parentBeName: null,
        beComments: "绩效文件",
        isChild: false,
      },
      {
        bmName: "TzContractBM",
        beName: "TzContractDoc",
        parentBeName: null,
        beComments: "合同附件",
        isChild: false,
      },
    ]);
    expect(res.total).toBe(2);
    expect(res.returnedCount).toBe(2);
    expect(String(res.nextStepHint)).toContain("standaloneFileBes");
  });

  it("client-filters bmNames batch mode and degrades missing BMs to /business-entities/summary when promptSearch ignores condition", async () => {
    const summaryCalls: string[] = [];
    const res = await runInspect(
      async (req) => {
        if (req.url.includes("TZMetaBMBEConfigPrompt")) {
          const tz = parseTzParams(req.url);
          if (tz.page === 1) {
            return {
              ok: true,
              data: {
                total: 4,
                root: [
                  { BMName: "UnrelatedBM1", BEName: "Noise1", ParentBeName: "" },
                  { BMName: "bm1", BEName: "OrderMain", ParentBeName: "", beComments: "订单" },
                  { BMName: "UnrelatedBM2", BEName: "Noise2", ParentBeName: "Noise1" },
                  { BMName: "BM1", BEName: "OrderFile", ParentBeName: "OrderMain", beComments: "订单附件" },
                ],
              },
            };
          }
          return { ok: true, data: { total: 4, root: [] } };
        }
        if (req.url.includes("/business-entities/summary")) {
          summaryCalls.push(req.url);
          return {
            ok: true,
            data: [
              { name: "LeadMain", displayName: "线索", link: null },
              { name: "LeadFile", displayName: "线索附件", link: "LeadMain/LeadFile" },
            ],
          };
        }
        return { ok: false, status: 404 };
      },
      { bmNames: ["BM1", "BM2"] }
    );

    expect(Object.keys(res.byBm).sort()).toEqual(["BM1", "BM2"]);
    expect(res.byBm.UnrelatedBM1).toBeUndefined();
    expect(res.byBm.UnrelatedBM2).toBeUndefined();
    expect(res.byBm.BM1.map((x: any) => x.beName)).toEqual(["OrderMain", "OrderFile"]);
    expect(summaryCalls).toEqual(["/business-entities/summary?businessModule=BM2"]);
    expect(res.byBm.BM2.map((x: any) => x.beName)).toEqual(["LeadMain", "LeadFile"]);
  });

  it("client-filters owningBms in beName detail mode when TZMetaBMBEConfigPrompt ignores BEName condition", async () => {
    const res = await runInspect(
      async (req) => {
        if (req.url.includes("/business-entities/field")) return { ok: true, data: [{ name: "Id" }] };
        if (req.url.includes("/business-entities/dataset")) return { ok: true, data: [] };
        if (req.url.includes("TZMetaBMBEConfigPrompt")) {
          const tz = parseTzParams(req.url);
          if (tz.page === 1) {
            return {
              ok: true,
              data: {
                total: 52,
                root: Array.from({ length: 50 }, (_, i) => ({
                  BMName: `OtherBM_${i}`,
                  BEName: `OtherBe_${i}`,
                  ParentBeName: "",
                })),
              },
            };
          }
          return {
            ok: true,
            data: {
              total: 52,
              root: [
                { BMName: "TzPerformanceYear", BEName: "TzPerformanceFile", ParentBeName: "TzPerformanceBu" },
                { BMName: "NoiseBM", BEName: "TzPerformanceFileExtra", ParentBeName: "" },
              ],
            },
          };
        }
        return { ok: true, data: { root: [] } };
      },
      { beName: "TzPerformanceFile" }
    );

    expect(res.owningBms).toEqual([
      { bmName: "TzPerformanceYear", parentBeName: "TzPerformanceBu", isPrimary: false },
    ]);
    expect(res.suggestedBmNames).toEqual(["TzPerformanceYear"]);
  });

  it("client-filters BM list mode across bounded pages when TZBMNamePrompt ignores keyword condition and keeps limit cap 80", async () => {
    const allBms = [
      ...Array.from({ length: 80 }, (_, i) => ({
        Name: `OrgBM_${i}`,
        PrimaryBEName: `OrgBE_${i}`,
        Module: "ORG",
        Comments: `组织模型 ${i}`,
      })),
      { Name: "TzPerformanceYear", PrimaryBEName: "TzPerformanceYear", Module: "HR", Comments: "绩效年度" },
      { Name: "TzBonusPlan", PrimaryBEName: "TzPerfTarget", Module: "HR", Comments: "奖金方案" },
      { Name: "TzEvalSummary", PrimaryBEName: "TzEvalMain", Module: "PERF_MOD", Comments: "考核汇总" },
      { Name: "TzReviewDoc", PrimaryBEName: "TzReview", Module: "OA", Comments: "Perf 评审单" },
      ...Array.from({ length: 10 }, (_, i) => ({
        Name: `OtherBM_${i}`,
        PrimaryBEName: `OtherBE_${i}`,
        Module: "CRM",
        Comments: `其他 ${i}`,
      })),
    ];

    const serveBms = async (req: any) => {
      const tz = parseTzParams(req.url);
      const start = (tz.page - 1) * tz.limit;
      return {
        ok: true,
        data: { total: allBms.length, root: allBms.slice(start, start + tz.limit) },
      };
    };

    const res = await runInspect(serveBms, { keyword: "perf", limit: 2, offset: 0 });
    expect(res.totalBusinessModels).toBe(4);
    expect(res.returnedCount).toBe(2);
    expect(res.truncated).toBe(true);
    expect(res.nextOffset).toBe(2);
    expect(res.businessModels.map((x: any) => x.name)).toEqual(["TzPerformanceYear", "TzBonusPlan"]);

    const resPage2 = await runInspect(serveBms, { keyword: "perf", limit: 200, offset: 2 });
    expect(resPage2.totalBusinessModels).toBe(4);
    expect(resPage2.offset).toBe(2);
    expect(resPage2.returnedCount).toBe(2);
    expect(resPage2.truncated).toBeUndefined();
    expect(resPage2.businessModels.map((x: any) => x.name)).toEqual(["TzEvalSummary", "TzReviewDoc"]);
  });
});

describe("2. DATA_AND_API package-direct read & MCP instructions convergence", () => {
  it("reads DATA_AND_API.md directly from package via get_ui_components and get_component_def", async () => {
    const viaCatalog = getComponentContract("DATA_AND_API");
    expect(viaCatalog.found).toBe(true);
    expect(viaCatalog.code).toContain("### 1.3 后端查询与写入契约红线");

    const viaUiTool = await getUiComponents.execute({} as any, { componentType: "DATA_AND_API" });
    expect(viaUiTool.content || viaUiTool.typescriptContract).toContain("### 1.3 后端查询与写入契约红线");

    const viaDefTool = await getComponentDef.execute(null as any, {
      componentType: "DATA_AND_API",
      detail: "compact",
    });
    expect(viaDefTool.code).toContain("### 1.3 后端查询与写入契约红线");
  });

  it("removes dangling DATA_AND_API.md §1.3 and adds convergence rules in MCP instructions", () => {
    for (const instructions of [STUDIO_MCP_INSTRUCTIONS, MCP_SERVER_INSTRUCTIONS]) {
      expect(instructions).not.toContain("DATA_AND_API.md §1.3");
      expect(instructions).toContain("DATA_AND_API");
      expect(instructions).toContain("beKeyword");
      expect(instructions).toContain("onlyChildBe");
      expect(instructions).toContain("listAttachmentReady");
    }
  });
});

describe("3. MultipleUpload & Attachment selection boundary docs", () => {
  it("documents MultipleUpload and Attachment backend dependencies clearly", () => {
    const multiFull = getComponentContract("MultipleUpload", { detail: "full" });
    const multiCompact = getComponentContract("MultipleUpload", { detail: "compact" });
    expect(multiFull.code).toContain("@usageGuidelines");
    expect(multiFull.code).toContain("不依赖");
    expect(multiFull.code).toContain("attachmentConfigs");
    expect(multiFull.code).toContain('beKeyword: "File"');
    expect(multiFull.code).toContain("onlyChildBe: true");
    expect(multiCompact.code).toContain("attachmentConfigs");

    const attFull = getComponentContract("Attachment", { detail: "full" });
    const attCompact = getComponentContract("Attachment", { detail: "compact" });
    expect(attFull.code).toContain("@usageGuidelines");
    expect(attFull.code).toContain("TZ_BE_ATTACHMENT_CONFIG");
    expect(attFull.code).toContain("listAttachmentReady");
    expect(attFull.code).toContain("includeAttachmentConfigs");
    expect(attFull.code).toContain("page_fetch");
    expect(attCompact.code).toContain("TZ_BE_ATTACHMENT_CONFIG");
  });
});

describe("4. Studio MCP per-turnId read-only budget circuit breaker & Server turn timeout", () => {
  const servers: StudioServer[] = [];
  const tempDirs: string[] = [];

  function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.stop();
    }
    while (tempDirs.length > 0) {
      try {
        fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  });

  async function createMcpHarness(opts: {
    getActiveTurnId: () => string | undefined;
    budgetConfig?: Record<string, number>;
    pageFetchResponse?: () => Promise<any>;
    editorReady?: boolean;
  }) {
    const wsDir = makeTempDir("studio-budget-ws-");
    const bridgeHub = new StudioBridgeHub();
    const approvalGate = new StudioApprovalGate(() => {}, 5000);
    const handler = new StudioMcpHttpHandler({
      workspaceDir: wsDir,
      mcpToken: "tok",
      bridgeHub,
      approvalGate,
      getActiveTurnId: opts.getActiveTurnId,
      budgetConfig: opts.budgetConfig,
    });

    // Stub bridgeHub so editor_read / page / editor_mutation calls execute fast in-memory
    (bridgeHub as any).activateSlot = () => {};
    (bridgeHub as any).waitForSlotConnected = async () => {
      if (opts.editorReady === false) {
        throw new Error("IDE bridge not ready (test stub)");
      }
    };
    (bridgeHub as any).createPageBridge = () => ({
      waitForFunction: async () => true,
      callWindowMethod: async () => ({ ok: true, data: { undone: true } }),
      evaluate: async (script: string) => {
        if (script.includes("__OASIS_UI_EDITOR_BRIDGE__")) {
          const fakeWindow = {
            __OASIS_UI_EDITOR_BRIDGE__: {
              getAvailability: () => ({ ok: true, available: true }),
              request: async () => ({ ok: true, data: { root: [], total: 0 } }),
              batchExecute: async () => ({ ok: true, applied: 1 }),
              updateProps: async () => ({ ok: true }),
              undo: async () => ({ ok: true }),
              getNodeTree: async () => ({ ROOT: { type: "PageRoot", props: {}, nodes: [] } }),
            },
          };
          return await new Function("window", `return (${script});`)(fakeWindow);
        }
        if (opts.pageFetchResponse) return await opts.pageFetchResponse();
        return { ok: true, available: true };
      },
      fetch: async () =>
        opts.pageFetchResponse ? await opts.pageFetchResponse() : { ok: true, status: 200, data: {} },
    });

    // Spin up a tiny local HTTP server wrapping handler
    const http = await import("node:http");
    const srv = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf-8");
        const parsed = raw ? JSON.parse(raw) : undefined;
        void handler.handleRequest(req, res, parsed);
      });
    });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const port = (srv.address() as any).port;
    const mcpUrl = `http://127.0.0.1:${port}/mcp`;

    const initResp = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: "Bearer tok",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "test", version: "1.0.0" },
        },
      }),
    });
    const sessionId = initResp.headers.get("mcp-session-id")!;
    let nextId = 2;

    const callTool = async (name: string, args: Record<string, any> = {}) => {
      const resp = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: "Bearer tok",
          "mcp-session-id": sessionId,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: nextId++,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      const text = await resp.text();
      // StreamableHTTP may return SSE ("data: {...}") or JSON
      const dataLine = text
        .split("\n")
        .find((l) => l.startsWith("data: "));
      const payload = JSON.parse(dataLine ? dataLine.slice(6) : text);
      return payload.result as { isError?: boolean; content: Array<{ type: string; text: string }> };
    };

    const close = async () => {
      await handler.closeAll();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    };

    return { callTool, close };
  }

  it("enforces duplicate warning/block, inspect_be budget, page_fetch streak, total read-only cap, write bypass/reset, and turnId reset", async () => {
    let activeTurnId = "turn-1";
    let fetchFail = true;
    const harness = await createMcpHarness({
      getActiveTurnId: () => activeTurnId,
      budgetConfig: {
        dupWarn: 2,
        dupBlock: 3,
        inspectBeWarn: 3,
        inspectBeBlock: 5,
        pageFetchFailWarn: 2,
        pageFetchFailBlock: 3,
        readOnlyWarn: 6,
        readOnlyBlock: 8,
      },
      pageFetchResponse: async () =>
        fetchFail ? { ok: false, status: 404, data: "Not Found" } : { ok: true, status: 200, data: {} },
    });

    try {
      // 1. Duplicate same-args (key order canonicalized): 1st ok, 2nd warns, 3rd blocks
      const d1 = await harness.callTool("get_component_def", { componentType: "Button", detail: "compact" });
      expect(d1.isError).toBeFalsy();
      expect(d1.content[0].text).not.toContain("[Studio 预算提醒]");

      const d2 = await harness.callTool("get_component_def", { detail: "compact", componentType: "Button" });
      expect(d2.isError).toBeFalsy();
      expect(d2.content[0].text).toContain("[Studio 预算提醒]");

      const d3 = await harness.callTool("get_component_def", { componentType: "Button", detail: "compact" });
      expect(d3.isError).toBe(true);

      // 2. New turnId resets all counters
      activeTurnId = "turn-2";
      const fresh = await harness.callTool("get_component_def", { componentType: "Button" });
      expect(fresh.isError).toBeFalsy();
      expect(fresh.content[0].text).not.toContain("[Studio 预算提醒]");

      // 3. inspect_be warn at 3, block at 5
      activeTurnId = "turn-3";
      for (let i = 1; i <= 4; i++) {
        const r = await harness.callTool("inspect_be", { keyword: `K${i}` });
        expect(r.isError).toBeFalsy();
        if (i >= 3) expect(r.content[0].text).toContain("[Studio 预算提醒]");
      }
      const blockedBe = await harness.callTool("inspect_be", { keyword: "K5" });
      expect(blockedBe.isError).toBe(true);

      // 4. Write operation (e.g. edit_ui_tree) is NEVER blocked and resets exploration counters
      const writeRes = await harness.callTool("edit_ui_tree", {
        action: "undo",
      });
      expect(writeRes.isError).toBeFalsy();
      expect(writeRes.content[0].text).not.toContain("预算");

      // After write reset, inspect_be works again in the same turn
      const afterWriteBe = await harness.callTool("inspect_be", { keyword: "AfterWrite" });
      expect(afterWriteBe.isError).toBeFalsy();

      // 5. page_fetch consecutive failure warn at 2, block at 3 (and success resets streak)
      activeTurnId = "turn-4";
      const pf1 = await harness.callTool("page_fetch", { url: "/com/A/B/attachmentConfigs" });
      expect(pf1.isError).toBeFalsy();
      const pf2 = await harness.callTool("page_fetch", { url: "/com/C/D/attachmentConfigs" });
      expect(pf2.isError).toBeFalsy();
      expect(pf2.content[0].text).toContain("[Studio 预算提醒]");
      // Success resets streak
      fetchFail = false;
      const pfOk = await harness.callTool("page_fetch", { url: "/com/OK/test" });
      expect(pfOk.isError).toBeFalsy();
      fetchFail = true;
      await harness.callTool("page_fetch", { url: "/com/X1/attachmentConfigs" });
      await harness.callTool("page_fetch", { url: "/com/X2/attachmentConfigs" });
      const pf3 = await harness.callTool("page_fetch", { url: "/com/X3/attachmentConfigs" });
      expect(pf3.isError).toBe(true);
      expect(pf3.content[0].text).toContain("inspect_be");

      // 6. Total read-only cap blocks at readOnlyBlock (8) while write still passes
      activeTurnId = "turn-5";
      for (let i = 1; i <= 7; i++) {
        const r = await harness.callTool("get_component_def", { query: `q${i}` });
        expect(r.isError).toBeFalsy();
        if (i >= 6) expect(r.content[0].text).toContain("[Studio 预算提醒]");
      }
      const blockedRo = await harness.callTool("get_component_def", { query: "q8" });
      expect(blockedRo.isError).toBe(true);
    } finally {
      await harness.close();
    }
  });

  it("supports configurable per-turn wall-clock timeout in StudioServer (and 0 to disable)", async () => {
    expect(resolveStudioTurnTimeoutMs(undefined)).toBe(240_000);
    expect(resolveStudioTurnTimeoutMs("0")).toBe(0);
    expect(resolveStudioTurnTimeoutMs("15000")).toBe(15_000);
    expect(resolveStudioTurnTimeoutMs("invalid")).toBe(240_000);

    let abortedByTimeout = false;
    const hangingRunner: AgentRunner = {
      id: "claude",
      displayName: "Mock",
      probe: async () => ({ id: "claude", name: "Mock", installed: true }),
      runTurn: async (req: AgentRunRequest, _emit: (ev: StudioAgentEvent) => void) => {
        await new Promise<void>((resolve) => {
          if (req.signal.aborted) {
            abortedByTimeout = true;
            resolve();
            return;
          }
          req.signal.addEventListener("abort", () => {
            abortedByTimeout = true;
            resolve();
          });
        });
        return {};
      },
    };

    const registry = new EngineRegistry();
    registry.register({
      id: "claude",
      label: "Mock",
      description: "Mock runner",
      models: [{ id: "m1", label: "M1", default: true }],
      defaultModel: "m1",
      supportsMcp: true,
      detect: async () => ({ installed: true }),
      createRunner: () => hangingRunner,
    });
    const envDir = makeTempDir("studio-timeout-env-");
    const sessionsDir = makeTempDir("studio-timeout-sess-");
    const server = new StudioServer({
      host: "127.0.0.1",
      port: 0,
      idePort: 0,
      appPort: 0,
      envStorePath: path.join(envDir, "environments.json"),
      sessionsDir,
      engineRegistry: registry,
      turnTimeoutMs: 60,
    });
    servers.push(server);
    const info = await server.start();

    const resp = await fetch(`http://127.0.0.1:${info.port}/api/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Studio-Token": server.getAuthToken(),
      },
      body: JSON.stringify({ prompt: "hello", engine: "claude", model: "m1" }),
    });
    expect(resp.status).toBe(202);

    // Wait up to 400ms for 60ms timeout to fire
    const deadline = Date.now() + 400;
    while (!abortedByTimeout && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(abortedByTimeout).toBe(true);
  });

  it("bypasses getOrInitEditor when get_ui_components requests built-in DATA_AND_API doc", async () => {
    expect(resolveToolExecutionMode(getUiComponents, { componentType: "DATA_AND_API" })).toBe("offline");
    expect(resolveToolExecutionMode(getUiComponents, {})).toBe("editor_read");

    const harness = await createMcpHarness({
      getActiveTurnId: () => "turn-builtin-doc",
      editorReady: false,
    });
    try {
      const res = await harness.callTool("get_ui_components", { componentType: "DATA_AND_API" });
      expect(res.isError).toBeFalsy();
      expect(res.content[0].text).toContain("builtin_doc");
      expect(res.content[0].text).toContain("/com");
    } finally {
      await harness.close();
    }
  });

  it("appends preBudget warnings to error text when a read-only tool throws in catch branch", async () => {
    let activeTurnId = "turn-err-dup";
    const harness = await createMcpHarness({
      getActiveTurnId: () => activeTurnId,
      editorReady: false,
      budgetConfig: {
        dupWarn: 2,
        dupBlock: 3,
        inspectBeWarn: 2,
        inspectBeBlock: 4,
      },
    });
    try {
      // Duplicate throwing calls: 2nd call should include preBudget warning in error text
      const dup1 = await harness.callTool("inspect_be", { keyword: "dupErr" });
      expect(dup1.isError).toBe(true);
      expect(dup1.content[0].text).not.toContain("[Studio 预算提醒]");

      const dup2 = await harness.callTool("inspect_be", { keyword: "dupErr" });
      expect(dup2.isError).toBe(true);
      expect(dup2.content[0].text).toContain("[Studio 预算提醒]");

      // Distinct inspect_be throwing calls reaching inspectBeWarn should include preBudget warning
      activeTurnId = "turn-err-be-warn";
      const be1 = await harness.callTool("inspect_be", { keyword: "errK1" });
      expect(be1.isError).toBe(true);
      expect(be1.content[0].text).not.toContain("[Studio 预算提醒]");

      const be2 = await harness.callTool("inspect_be", { keyword: "errK2" });
      expect(be2.isError).toBe(true);
      expect(be2.content[0].text).toContain("[Studio 预算提醒]");
    } finally {
      await harness.close();
    }
  });
});
