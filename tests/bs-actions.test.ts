import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { inspectBs, saveBsAction, testBsAction } from "../src/bridge/bs-actions.js";
import { allOasisTools } from "../src/tools/oasis-editor-tools.js";
import { parseSkillFrontmatter } from "../src/studio/skill-store.js";
import type { PageBridge, PageFetchResult } from "../src/bridge/page-bridge.js";

interface RecordedFetch {
  url: string;
  method: string;
  headers?: Record<string, string>;
  body?: any;
}

function createMockSession(handler: (req: RecordedFetch) => PageFetchResult) {
  const calls: RecordedFetch[] = [];
  const close = vi.fn();
  const mockBridge = {
    connection: { close },
    evaluate: vi.fn().mockResolvedValue({
      url: "https://sit.example.com/admin/#/dashboard",
      isLoginPage: false,
      authToken: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZG1pbiJ9.sig",
      apiBase: "https://sit.example.com/admin/api",
    }),
    fetch: vi.fn(async (req: any) => {
      const record: RecordedFetch = {
        url: req.url,
        method: req.method || "GET",
        headers: req.headers,
        body: req.body,
      };
      calls.push(record);
      return handler(record);
    }),
  } as unknown as PageBridge;

  const deps = {
    listTabs: vi.fn().mockResolvedValue([
      {
        id: "tab-admin-1",
        url: "https://sit.example.com/admin/#/dashboard",
        title: "Oasis Admin",
      },
    ]),
    connectTab: vi.fn().mockResolvedValue(mockBridge),
  };

  return { calls, deps, close };
}

describe("BS Groovy tools & skill", () => {
  it("registers inspect_bs, save_bs_action, test_bs_action and ships valid oasis-bs-groovy SKILL.md", () => {
    const names = new Set(allOasisTools.map((t) => t.name));
    expect(names.has("inspect_bs")).toBe(true);
    expect(names.has("save_bs_action")).toBe(true);
    expect(names.has("test_bs_action")).toBe(true);

    const skillPath = path.resolve(process.cwd(), "templates/skills/oasis-bs-groovy/SKILL.md");
    expect(fs.existsSync(skillPath)).toBe(true);
    const raw = fs.readFileSync(skillPath, "utf-8");
    const fm = parseSkillFrontmatter(raw);
    expect(fm.name).toBe("oasis-bs-groovy");
    expect(fm.description).toContain("Groovy");
    expect(raw).toContain("sqlQuery");
    expect(raw).toContain("MapHanderByName");
  });

  it("inspect_bs fetches service, actions, params, artifact code with UTF-8 Accept header and stringified JSON unwrap", async () => {
    const { calls, deps, close } = createMockSession((req) => {
      if (req.url.includes("/com/BusService/BusService/searchList")) {
        return {
          ok: true,
          status: 200,
          data: JSON.stringify({
            root: [
              {
                Id: "bs-1",
                Name: "EventEngineService",
                BusClass: "TzBsActionBase",
                Description: "事件引擎服务",
                ModificationNumber: 1,
              },
            ],
            total: 1,
          }),
        };
      }
      if (req.url.includes("/com/BusAction/BusAction/searchList")) {
        return {
          ok: true,
          status: 200,
          data: {
            root: [
              {
                Id: "act-1",
                BusId: "bs-1",
                BusType: "BUS",
                BeActionType: "Other",
                ActionCode: "collectAndSendEvent",
                ActionDesc: "采集并发送事件",
                ActionLevel: "script",
                ArtifactId: "art-1",
                IsOpen: "Y",
                SupportStream: "N",
                StreamTypeKey: "type",
                ModificationNumber: 2,
              },
            ],
            total: 1,
          },
        };
      }
      if (req.url.includes("/BusAction/act-1/BusActionParam/searchList")) {
        return {
          ok: true,
          status: 200,
          data: {
            root: [
              {
                Id: "p-1",
                ActionId: "act-1",
                ParamName: "eventCode",
                ParamType: "input",
                DataType: "String",
                IsRequire: "Y",
                Sequence: 1,
                ParamDesc: "事件编码",
              },
            ],
          },
        };
      }
      if (req.url.includes("/com/DynamicCodeArtifact/DynamicCodeArtifact/searchObj/art-1")) {
        return {
          ok: true,
          status: 200,
          data: JSON.stringify({
            Id: "art-1",
            Code: "EventEngineService_collectAndSendEvent",
            DisplayName: "事件发送",
            ContentType: "GROOVY",
            CodeContent: 'return [desc: "执行调用成功"]',
            Version: 3,
            ModificationNumber: 4,
          }),
        };
      }
      return { ok: false, status: 404, data: {} };
    });

    const res = await inspectBs({ bsName: "EventEngineService", includeCode: true }, deps);
    expect(res.success).toBe(true);
    expect(res.found).toBe(true);
    expect(res.service?.description).toBe("事件引擎服务");
    expect(res.actions).toHaveLength(1);
    expect(res.actions?.[0].params?.input[0].paramName).toBe("eventCode");
    expect(res.actions?.[0].artifact?.codeContent).toContain("执行调用成功");
    expect(res.actions?.[0].artifact?.version).toBe(3);
    expect(calls.every((c) => c.headers?.Accept === "application/json, text/plain, */*")).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("inspect_bs supports keyword search across BusService and BusAction", async () => {
    const { deps } = createMockSession((req) => {
      if (req.url.includes("/com/BusService/BusService/searchList")) {
        return {
          ok: true,
          status: 200,
          data: {
            root: [{ Id: "bs-1", Name: "EventEngineService", BusClass: "TzBsActionBase", Description: "事件" }],
            total: 1,
          },
        };
      }
      if (req.url.includes("/com/BusAction/BusAction/searchList")) {
        return {
          ok: true,
          status: 200,
          data: {
            root: [
              {
                Id: "act-1",
                BusId: "bs-1",
                ActionCode: "collectAndSendEvent",
                ActionDesc: "事件",
                ActionLevel: "script",
                ArtifactId: "art-1",
                IsOpen: "N",
                SupportStream: "N",
              },
            ],
            total: 1,
          },
        };
      }
      return { ok: false, status: 404, data: {} };
    });

    const res = await inspectBs({ keyword: "Event", page: 1, limit: 10 }, deps);
    expect(res.success).toBe(true);
    expect(res.services).toHaveLength(1);
    expect(res.matchedActions).toHaveLength(1);
    expect(res.totalServices).toBe(1);
  });

  it("save_bs_action rejects invalid actionCode and refuses to overwrite source actions", async () => {
    await expect(
      saveBsAction({ bsName: "DemoBs", actionCode: "bad_code", codeContent: "return [:]" })
    ).rejects.toThrow("actionCode");

    await expect(
      saveBsAction({ bsName: "DemoBs", actionCode: "okCode", codeContent: "   " })
    ).rejects.toThrow("codeContent");

    const { deps } = createMockSession((req) => {
      if (req.url.includes("/com/BusService/BusService/searchList")) {
        return {
          ok: true,
          status: 200,
          data: { root: [{ Id: "bs-1", Name: "TenantBSService", BusClass: "TenantBSService" }] },
        };
      }
      if (req.url.includes("/com/BusAction/BusAction/searchList")) {
        return {
          ok: true,
          status: 200,
          data: {
            root: [
              {
                Id: "act-src",
                BusId: "bs-1",
                ActionCode: "initTenant",
                ActionLevel: "source",
              },
            ],
          },
        };
      }
      return { ok: false, status: 404, data: {} };
    });

    await expect(
      saveBsAction(
        { bsName: "TenantBSService", actionCode: "initTenant", codeContent: "return [ok: true]" },
        deps
      )
    ).rejects.toThrow("拒绝覆盖");
  });

  it("save_bs_action updates script action without ActionCode-value/ActionLevel-value, syncs params, and nudges cache", async () => {
    let artifactVersion = 1;
    const { calls, deps } = createMockSession((req) => {
      if (req.url.includes("/com/BusService/BusService/searchList")) {
        return {
          ok: true,
          status: 200,
          data: {
            root: [
              {
                Id: "bs-1",
                Name: "SmokeBs",
                BusClass: "TzBsActionBase",
                Description: "旧描述",
                ModificationNumber: 1,
              },
            ],
          },
        };
      }
      if (req.url.includes("/com/BusService/BusService/updateObj/bs-1")) {
        return { ok: true, status: 200, data: { modificationNum: 2 } };
      }
      if (req.url.includes("/com/BusAction/BusAction/searchList")) {
        return {
          ok: true,
          status: 200,
          data: {
            root: [
              {
                Id: "act-1",
                BusId: "bs-1",
                BusType: "BUS",
                BeActionType: "Other",
                ActionCode: "ping",
                ActionDesc: "v1",
                ActionLevel: "script",
                ArtifactId: "art-1",
                IsOpen: "N",
                SupportStream: "N",
                StreamTypeKey: "type",
                ModificationNumber: 5,
              },
            ],
          },
        };
      }
      if (req.url.includes("/com/DynamicCodeArtifact/DynamicCodeArtifact/searchObj/art-1")) {
        return {
          ok: true,
          status: 200,
          data: {
            Id: "art-1",
            Code: "SmokeBs_ping",
            DisplayName: "ping",
            ContentType: "GROOVY",
            CodeContent: artifactVersion === 1 ? "return [ver: 1]" : "return [ver: 2]",
            Version: artifactVersion,
            ModificationNumber: artifactVersion,
          },
        };
      }
      if (req.url.includes("/com/DynamicCodeArtifact/DynamicCodeArtifact/updateObj/art-1")) {
        artifactVersion = 2;
        return { ok: true, status: 200, data: { modificationNum: 2 } };
      }
      if (req.url.includes("/com/BusAction/BusAction/updateObj/act-1")) {
        return { ok: true, status: 200, data: { modificationNum: 6 } };
      }
      if (req.url.includes("/BusAction/act-1/BusActionParam/searchList")) {
        return {
          ok: true,
          status: 200,
          data: {
            root: [
              {
                Id: "p-old",
                ActionId: "act-1",
                ParamName: "obsoleteParam",
                ParamType: "input",
                DataType: "String",
                IsRequire: "N",
                Sequence: 1,
                ParamDesc: "",
                ModificationNumber: 1,
              },
              {
                Id: "p-keep",
                ActionId: "act-1",
                ParamName: "msg",
                ParamType: "input",
                DataType: "String",
                IsRequire: "N",
                Sequence: 2,
                ParamDesc: "old",
                ModificationNumber: 1,
              },
            ],
          },
        };
      }
      if (
        req.url.includes("/BusActionParam/deleteObj/p-old") ||
        req.url.includes("/BusActionParam/updateObj/p-keep") ||
        req.url.includes("/BusActionParam/addObj")
      ) {
        return { ok: true, status: 200, data: { Id: "p-new" } };
      }
      return { ok: false, status: 404, data: {} };
    });

    const res = await saveBsAction(
      {
        bsName: "SmokeBs",
        actionCode: "ping",
        bsDescription: "新描述",
        actionDesc: "v2",
        codeContent: "return [ver: 2]",
        params: {
          input: [
            { paramName: "msg", dataType: "String", isRequire: "Y", sequence: 1, paramDesc: "new" },
            { paramName: "flag", dataType: "Boolean", isRequire: "N", sequence: 2 },
          ],
        },
      },
      deps
    );

    expect(res.success).toBe(true);
    expect(res.status).toBe("updated");
    expect(res.bsUpdated).toBe(true);
    expect(res.artifactVersion).toBe(2);
    expect(res.paramsSync).toEqual({ added: 1, updated: 1, deleted: 1, unchanged: 0 });
    expect(res.cacheRefresh?.nudged).toBe(true);

    // 验证所有 BusAction updateObj 调用绝不携带 ActionCode-value 与 ActionLevel-value
    const actUpdates = calls.filter((c) => c.url.includes("/com/BusAction/BusAction/updateObj/act-1"));
    expect(actUpdates.length).toBeGreaterThanOrEqual(2); // 一次改 ActionDesc + 一次改完 BS/Param 后缓存补刀
    for (const u of actUpdates) {
      expect(u.body?.data).not.toHaveProperty("ActionCode-value");
      expect(u.body?.data).not.toHaveProperty("ActionLevel-value");
    }

    // 验证更新 DynamicCodeArtifact 不携带 Code-value 且携带 ModificationNumber-value
    const artUpdate = calls.find((c) =>
      c.url.includes("/com/DynamicCodeArtifact/DynamicCodeArtifact/updateObj/art-1")
    );
    expect(artUpdate?.body?.data).not.toHaveProperty("Code-value");
    expect(artUpdate?.body?.data?.["ModificationNumber-value"]).toBe(1);
  });

  it("test_bs_action returns unwrapped result on success and surfaces server import/runtime errors verbatim", async () => {
    const { calls, deps } = createMockSession((req) => {
      if (req.url.includes("/com/bus/SmokeBs/action-execute/ping")) {
        if (req.body?.triggerImportError) {
          return {
            ok: false,
            status: 500,
            data: JSON.stringify({
              code: "30101",
              msg: "exception.HAS_IMPORT_ERROR:cn.com.tranzvision.oasis.common.data.dao.SqlQuery",
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          data: {
            code: "OK",
            msg: "OK",
            data: { ok: true, ver: 1, echo: req.body?.msg },
          },
        };
      }
      return { ok: false, status: 404, data: {} };
    });

    const okRes = await testBsAction(
      { bsName: "SmokeBs", actionCode: "ping", params: { msg: "hello" } },
      deps
    );
    expect(okRes.success).toBe(true);
    expect(okRes.result).toEqual({ ok: true, ver: 1, echo: "hello" });
    expect(calls[0].headers?.Accept).toBe("application/json, text/plain, */*");

    const errRes = await testBsAction(
      { bsName: "SmokeBs", actionCode: "ping", params: { triggerImportError: true } },
      deps
    );
    expect(errRes.success).toBe(false);
    expect(errRes.status).toBe("error");
    expect(errRes.errorCode).toBe("30101");
    expect(errRes.errorMessage).toContain("HAS_IMPORT_ERROR");
  });

  it("save_bs_action attaches non-blocking warnings for sqlQuery or top-level package/class and omits warnings for clean scripts", async () => {
    const createDeps = () =>
      createMockSession((req) => {
        if (req.url.includes("/com/BusService/BusService/searchList")) {
          return {
            ok: true,
            status: 200,
            data: { root: [{ Id: "bs-1", Name: "DemoBs", BusClass: "TzBsActionBase" }] },
          };
        }
        if (req.url.includes("/com/BusAction/BusAction/searchList")) {
          return { ok: true, status: 200, data: { root: [] } };
        }
        if (req.url.includes("/com/DynamicCodeArtifact/DynamicCodeArtifact/addObj")) {
          return { ok: true, status: 200, data: { Id: "art-new" } };
        }
        if (req.url.includes("/com/BusAction/BusAction/addObj")) {
          return { ok: true, status: 200, data: { Id: "act-new", modificationNum: 1 } };
        }
        return { ok: false, status: 404, data: {} };
      });

    const cleanRes = await saveBsAction(
      {
        bsName: "DemoBs",
        actionCode: "cleanAction",
        codeContent:
          "import cn.com.tranzvision.oasis.util.SpringApplicationContext\ndef mh = SpringApplicationContext.getBean(MapHanderByName.class)\nreturn [ok: true]",
      },
      createDeps().deps
    );
    expect(cleanRes.success).toBe(true);
    expect(cleanRes.warnings).toBeUndefined();

    const warnedRes = await saveBsAction(
      {
        bsName: "DemoBs",
        actionCode: "warnedAction",
        codeContent:
          "package demo.pkg\npublic class DemoAction {\n  def run() { return sqlQuery.findAll() }\n}",
      },
      createDeps().deps
    );
    expect(warnedRes.success).toBe(true);
    expect(warnedRes.warnings).toHaveLength(2);
    expect(warnedRes.warnings?.[0]).toContain("sqlQuery");
    expect(warnedRes.warnings?.[1]).toContain("package/class");
  });

  it("save_bs_action allows updating existing hyphenated actionCode while rejecting hyphen on new action creation", async () => {
    const { calls, deps } = createMockSession((req) => {
      if (req.url.includes("/com/BusService/BusService/searchList")) {
        return {
          ok: true,
          status: 200,
          data: { root: [{ Id: "bs-legacy", Name: "leads-service", BusClass: "TzBsActionBase" }] },
        };
      }
      if (req.url.includes("/com/BusAction/BusAction/searchList")) {
        if (req.url.includes("create-inquiry")) {
          return {
            ok: true,
            status: 200,
            data: {
              root: [
                {
                  Id: "act-legacy",
                  BusId: "bs-legacy",
                  BusType: "BUS",
                  BeActionType: "Other",
                  ActionCode: "create-inquiry",
                  ActionDesc: "legacy",
                  ActionLevel: "script",
                  ArtifactId: "art-legacy",
                  IsOpen: "Y",
                  SupportStream: "N",
                  StreamTypeKey: "type",
                  ModificationNumber: 1,
                },
              ],
            },
          };
        }
        return { ok: true, status: 200, data: { root: [] } };
      }
      if (req.url.includes("/com/DynamicCodeArtifact/DynamicCodeArtifact/searchObj/art-legacy")) {
        return {
          ok: true,
          status: 200,
          data: {
            Id: "art-legacy",
            Code: "leads-service_create-inquiry",
            DisplayName: "create-inquiry",
            ContentType: "GROOVY",
            CodeContent: "return [v: 1]",
            Version: 1,
            ModificationNumber: 1,
          },
        };
      }
      if (req.url.includes("/com/DynamicCodeArtifact/DynamicCodeArtifact/updateObj/art-legacy")) {
        return { ok: true, status: 200, data: { modificationNum: 2 } };
      }
      return { ok: false, status: 404, data: {} };
    });

    // 更新已存在的含 '-' 存量动作：放行不阻断
    const updateRes = await saveBsAction(
      {
        bsName: "leads-service",
        actionCode: "create-inquiry",
        codeContent: "return [v: 2]",
      },
      deps
    );
    expect(updateRes.success).toBe(true);
    expect(updateRes.status).toBe("updated");
    expect(updateRes.actionId).toBe("act-legacy");

    // 新建含 '-' 的动作：仍按 ^[A-Za-z0-9]+$ 校验拒绝
    await expect(
      saveBsAction(
        {
          bsName: "leads-service",
          actionCode: "new-inquiry",
          codeContent: "return [v: 1]",
        },
        deps
      )
    ).rejects.toThrow("actionCode");

    expect(calls.some((c) => c.url.includes("/BusAction/addObj"))).toBe(false);
    expect(calls.some((c) => c.url.includes("/DynamicCodeArtifact/addObj"))).toBe(false);
  });
});
