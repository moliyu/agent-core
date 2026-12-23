import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  BE_HOOK_FUNCTIONS,
  inspectAction,
  saveAction,
  testAction,
} from "../src/bridge/groovy-actions.js";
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

describe("Unified BS & BE Groovy tools and oasis-groovy skill", () => {
  it("registers inspect_action, save_action, test_action and ships progressive oasis-groovy skill", () => {
    const names = new Set(allOasisTools.map((t) => t.name));
    expect(names.has("inspect_action")).toBe(true);
    expect(names.has("save_action")).toBe(true);
    expect(names.has("test_action")).toBe(true);
    expect(names.has("inspect_bs")).toBe(false);
    expect(names.has("save_bs_action")).toBe(false);
    expect(names.has("test_bs_action")).toBe(false);
    expect(BE_HOOK_FUNCTIONS).toHaveLength(25);

    const skillDir = path.resolve(process.cwd(), "templates/skills/oasis-groovy");
    const skillPath = path.join(skillDir, "SKILL.md");
    const bsRefPath = path.join(skillDir, "references/bs-templates.md");
    const beRefPath = path.join(skillDir, "references/be-templates.md");
    expect(fs.existsSync(skillPath)).toBe(true);
    expect(fs.existsSync(bsRefPath)).toBe(true);
    expect(fs.existsSync(beRefPath)).toBe(true);
    expect(fs.existsSync(path.resolve(process.cwd(), "templates/skills/oasis-bs-groovy"))).toBe(false);

    const raw = fs.readFileSync(skillPath, "utf-8");
    const fm = parseSkillFrontmatter(raw);
    expect(fm.name).toBe("oasis-groovy");
    expect(fm.description).toContain("Groovy");
    expect(raw).toContain("sqlQuery");
    expect(raw).toContain("MapHanderByName");
    expect(raw).toContain("references/bs-templates.md");
    expect(raw).toContain("references/be-templates.md");
  });

  it("inspect_action(scope=bs) fetches service, actions, params, artifact code with UTF-8 Accept header", async () => {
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

    const res = await inspectAction(
      { scope: "bs", bsName: "EventEngineService", includeCode: true },
      deps
    );
    expect(res.success).toBe(true);
    expect(res.scope).toBe("bs");
    expect(res.found).toBe(true);
    expect(res.service?.description).toBe("事件引擎服务");
    expect(res.actions).toHaveLength(1);
    expect(res.actions?.[0].params?.input[0].paramName).toBe("eventCode");
    expect(res.actions?.[0].artifact?.codeContent).toContain("执行调用成功");
    expect(res.actions?.[0].artifact?.version).toBe(3);
    expect(calls.every((c) => c.headers?.Accept === "application/json, text/plain, */*")).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("inspect_action(scope=bs) supports keyword search across BusService and BusAction", async () => {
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
                BusType: "BUS",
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

    const res = await inspectAction({ scope: "bs", keyword: "Event", page: 1, limit: 10 }, deps);
    expect(res.success).toBe(true);
    expect(res.services).toHaveLength(1);
    expect(res.matchedActions).toHaveLength(1);
    expect(res.totalServices).toBe(1);
  });

  it("save_action(scope=bs) rejects invalid actionCode and refuses to overwrite source actions", async () => {
    await expect(
      saveAction({ scope: "bs", bsName: "DemoBs", actionCode: "bad_code", codeContent: "return [:]" })
    ).rejects.toThrow("actionCode");

    await expect(
      saveAction({ scope: "bs", bsName: "DemoBs", actionCode: "okCode", codeContent: "   " })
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
            root: [{ Id: "act-src", BusId: "bs-1", ActionCode: "initTenant", ActionLevel: "source" }],
          },
        };
      }
      return { ok: false, status: 404, data: {} };
    });

    await expect(
      saveAction(
        { scope: "bs", bsName: "TenantBSService", actionCode: "initTenant", codeContent: "return [ok: true]" },
        deps
      )
    ).rejects.toThrow("拒绝覆盖");
  });

  it("save_action(scope=bs) updates script action without ActionCode-value/ActionLevel-value, syncs params, and nudges cache", async () => {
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

    const res = await saveAction(
      {
        scope: "bs",
        bsName: "SmokeBs",
        actionCode: "ping",
        bsDescription: "新描述",
        actionDesc: "v2",
        codeContent: "return [ver: 2]",
        params: {
          input: [
            { paramName: "msg", dataType: "String", isRequire: "Y", sequence: 1, paramDesc: "new" },
            { paramName: "flag", dataType: "boolean", isRequire: "N", sequence: 2 },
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

    const actUpdates = calls.filter((c) => c.url.includes("/com/BusAction/BusAction/updateObj/act-1"));
    expect(actUpdates.length).toBeGreaterThanOrEqual(2);
    for (const u of actUpdates) {
      expect(u.body?.data).not.toHaveProperty("ActionCode-value");
      expect(u.body?.data).not.toHaveProperty("ActionLevel-value");
    }

    const artUpdate = calls.find((c) =>
      c.url.includes("/com/DynamicCodeArtifact/DynamicCodeArtifact/updateObj/art-1")
    );
    expect(artUpdate?.body?.data).not.toHaveProperty("Code-value");
    expect(artUpdate?.body?.data?.["ModificationNumber-value"]).toBe(1);
  });

  it("save_action(scope=bs) attaches warnings for sqlQuery/package/class and allows existing hyphenated actionCode", async () => {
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

    const warnedRes = await saveAction(
      {
        scope: "bs",
        bsName: "leads-service",
        actionCode: "create-inquiry",
        codeContent:
          "package demo.pkg\npublic class DemoAction {\n  def run() { return sqlQuery.findAll() }\n}",
      },
      deps
    );
    expect(warnedRes.success).toBe(true);
    expect(warnedRes.warnings).toHaveLength(2);
    expect(warnedRes.warnings?.[0]).toContain("sqlQuery");
    expect(warnedRes.warnings?.[1]).toContain("package/class");

    await expect(
      saveAction(
        {
          scope: "bs",
          bsName: "leads-service",
          actionCode: "new-inquiry",
          codeContent: "return [v: 1]",
        },
        deps
      )
    ).rejects.toThrow("actionCode");
    expect(calls.some((c) => c.url.includes("/BusAction/addObj"))).toBe(false);
  });

  it("test_action(scope=bs) unwraps result and surfaces server errors verbatim", async () => {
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
          data: { code: "OK", msg: "OK", data: { ok: true, echo: req.body?.msg } },
        };
      }
      return { ok: false, status: 404, data: {} };
    });

    const okRes = await testAction(
      { scope: "bs", bsName: "SmokeBs", actionCode: "ping", params: { msg: "hello" } },
      deps
    );
    expect(okRes.success).toBe(true);
    expect(okRes.result).toEqual({ ok: true, echo: "hello" });
    expect(calls[0].headers?.Accept).toBe("application/json, text/plain, */*");

    const errRes = await testAction(
      { scope: "bs", bsName: "SmokeBs", actionCode: "ping", params: { triggerImportError: true } },
      deps
    );
    expect(errRes.success).toBe(false);
    expect(errRes.errorCode).toBe("30101");
    expect(errRes.errorMessage).toContain("HAS_IMPORT_ERROR");
  });

  it("inspect_action(scope=be) resolves TZMetaBE beId and loads BE Hook/Other actions and code", async () => {
    const { calls, deps } = createMockSession((req) => {
      if (req.url.includes("/metadata/TZMetaBE/TZMetaBE/searchList")) {
        return {
          ok: true,
          status: 200,
          data: { root: [{ Id: "be-100", Name: "DemoOrder" }], total: 1 },
        };
      }
      if (req.url.includes("/com/BusAction/BusAction/searchList")) {
        return {
          ok: true,
          status: 200,
          data: {
            root: [
              {
                Id: "act-hook-1",
                BusId: "be-100",
                BusType: "BE",
                BeActionType: "Hook",
                ActionCode: "afterUpdateEntity",
                ActionDesc: "更新后审计",
                ActionLevel: "script",
                ArtifactId: "art-hook-1",
                IsOpen: "N",
                SupportStream: "N",
                StreamTypeKey: "type",
                ModificationNumber: 2,
              },
            ],
            total: 1,
          },
        };
      }
      if (req.url.includes("/BusAction/act-hook-1/BusActionParam/searchList")) {
        return { ok: true, status: 200, data: { root: [] } };
      }
      if (req.url.includes("/com/DynamicCodeArtifact/DynamicCodeArtifact/searchObj/art-hook-1")) {
        return {
          ok: true,
          status: 200,
          data: {
            Id: "art-hook-1",
            Code: "DemoOrder-afterUpdateEntity",
            DisplayName: "更新后审计",
            ContentType: "GROOVY",
            CodeContent: "intFunParmBean.setAfterRsMap(intFunParmBean.getRunRsMap())",
            Version: 2,
            ModificationNumber: 2,
          },
        };
      }
      return { ok: false, status: 404, data: {} };
    });

    const res = await inspectAction(
      { scope: "be", beName: "DemoOrder", beActionType: "Hook", includeCode: true },
      deps
    );
    expect(res.success).toBe(true);
    expect(res.scope).toBe("be");
    expect(res.entity).toEqual({ id: "be-100", name: "DemoOrder" });
    expect(res.actions).toHaveLength(1);
    expect(res.actions?.[0].beActionType).toBe("Hook");
    expect(res.actions?.[0].artifact?.codeContent).toContain("setAfterRsMap");
    expect(calls.some((c) => c.url.includes("BeActionType-value"))).toBe(true);
  });

  it("save_action(scope=be, Hook) enforces 25-hook whitelist, rejects params, uses reversed creation order, and warns on missing setAfterRsMap", async () => {
    await expect(
      saveAction({
        scope: "be",
        beName: "DemoOrder",
        beActionType: "Hook",
        actionCode: "notAValidHook",
        codeContent: "return",
      })
    ).rejects.toThrow("BE_HOOK_FUNCTION");

    await expect(
      saveAction({
        scope: "be",
        beName: "DemoOrder",
        beActionType: "Hook",
        actionCode: "beforeInsertEntity",
        codeContent: "return",
        params: { input: [{ paramName: "x" }] },
      })
    ).rejects.toThrow("不支持 params");

    let artifactVersion = 1;
    const { calls, deps } = createMockSession((req) => {
      if (req.url.includes("/metadata/TZMetaBE/TZMetaBE/searchList")) {
        return { ok: true, status: 200, data: { root: [{ Id: "be-100", Name: "DemoOrder" }] } };
      }
      if (req.url.includes("/com/BusAction/BusAction/searchList")) {
        return { ok: true, status: 200, data: { root: [] } };
      }
      if (req.url.includes("/com/BusAction/BusAction/addObj")) {
        return { ok: true, status: 200, data: { Id: "act-hook-new", modificationNum: 1 } };
      }
      if (req.url.includes("/com/BusAction/BusAction/searchObj/act-hook-new")) {
        return {
          ok: true,
          status: 200,
          data: {
            Id: "act-hook-new",
            BusId: "be-100",
            BusType: "BE",
            BeActionType: "Hook",
            ActionCode: "afterInsertEntity",
            ActionLevel: "script",
            ArtifactId: "art-auto-99",
            IsOpen: "N",
            SupportStream: "N",
            StreamTypeKey: "type",
            ModificationNumber: 2,
          },
        };
      }
      if (req.url.includes("/com/DynamicCodeArtifact/DynamicCodeArtifact/searchObj/art-auto-99")) {
        return {
          ok: true,
          status: 200,
          data: {
            Id: "art-auto-99",
            Code: "DemoOrder-afterInsertEntity",
            DisplayName: "DemoOrder-afterInsertEntity",
            ContentType: "GROOVY",
            CodeContent: "intFunParmBean.setAfterRsMap(intFunParmBean.getRunRsMap());",
            Version: artifactVersion,
            ModificationNumber: artifactVersion,
          },
        };
      }
      if (req.url.includes("/com/DynamicCodeArtifact/DynamicCodeArtifact/updateObj/art-auto-99")) {
        artifactVersion = 2;
        return { ok: true, status: 200, data: { modificationNum: 2 } };
      }
      return { ok: false, status: 404, data: {} };
    });

    const res = await saveAction(
      {
        scope: "be",
        beName: "DemoOrder",
        beActionType: "Hook",
        actionCode: "afterInsertEntity",
        isOpen: "Y", // 应被强制覆盖为 'N'
        codeContent: 'def x = paramMap?.id\nlog.info("done")',
      },
      deps
    );

    expect(res.success).toBe(true);
    expect(res.status).toBe("created");
    expect(res.artifactId).toBe("art-auto-99");
    expect(res.artifactVersion).toBe(2);

    // 验证反转新建顺序：先 BusAction/addObj -> 再 BusAction/searchObj -> 再 DynamicCodeArtifact/updateObj，且无 DynamicCodeArtifact/addObj
    const addActIdx = calls.findIndex((c) => c.url.includes("/com/BusAction/BusAction/addObj"));
    const fetchActIdx = calls.findIndex((c) =>
      c.url.includes("/com/BusAction/BusAction/searchObj/act-hook-new")
    );
    const updArtIdx = calls.findIndex((c) =>
      c.url.includes("/com/DynamicCodeArtifact/DynamicCodeArtifact/updateObj/art-auto-99")
    );
    expect(addActIdx).toBeGreaterThan(-1);
    expect(fetchActIdx).toBeGreaterThan(addActIdx);
    expect(updArtIdx).toBeGreaterThan(fetchActIdx);
    expect(calls.some((c) => c.url.includes("/DynamicCodeArtifact/addObj"))).toBe(false);

    // 验证 Hook 强制 IsOpen='N'、SupportStream='N'、StreamTypeKey='type' 且更新工件不传 Code-value
    expect(calls[addActIdx].body?.data?.["IsOpen-value"]).toBe("N");
    expect(calls[addActIdx].body?.data?.["SupportStream-value"]).toBe("N");
    expect(calls[addActIdx].body?.data?.["StreamTypeKey-value"]).toBe("type");
    expect(calls[addActIdx].body?.data).not.toHaveProperty("ArtifactId-value");
    expect(calls[updArtIdx].body?.data).not.toHaveProperty("Code-value");

    // 验证 after* 漏 setAfterRsMap 与误用 paramMap 均产生非阻断软警告
    expect(res.warnings?.some((w) => w.includes("setAfterRsMap"))).toBe(true);
    expect(res.warnings?.some((w) => w.includes("paramMap"))).toBe(true);
  });

  it("save_action(scope=be, Other) guards source override with allowOverrideSource, warns on tx-less writes, and nudges cache on param change", async () => {
    const createSourceMock = () =>
      createMockSession((req) => {
        if (req.url.includes("/metadata/TZMetaBE/TZMetaBE/searchList")) {
          return { ok: true, status: 200, data: { root: [{ Id: "be-200", Name: "DemoOrder" }] } };
        }
        if (req.url.includes("/com/BusAction/BusAction/searchList")) {
          return {
            ok: true,
            status: 200,
            data: {
              root: [
                {
                  Id: "act-src-be",
                  BusId: "be-200",
                  BusType: "BE",
                  BeActionType: "Other",
                  ActionCode: "cancelOrder",
                  ActionDesc: "取消订单",
                  ActionLevel: "source",
                  ArtifactId: "",
                  IsOpen: "Y",
                  SupportStream: "N",
                  StreamTypeKey: "type",
                  ModificationNumber: 3,
                },
              ],
            },
          };
        }
        if (req.url.includes("/com/DynamicCodeArtifact/DynamicCodeArtifact/addObj")) {
          return { ok: true, status: 200, data: { Id: "art-ov-1" } };
        }
        if (req.url.includes("/com/BusAction/BusAction/updateObj/act-src-be")) {
          return { ok: true, status: 200, data: { modificationNum: 4 } };
        }
        if (req.url.includes("/BusAction/act-src-be/BusActionParam/searchList")) {
          return { ok: true, status: 200, data: { root: [] } };
        }
        if (req.url.includes("/BusAction/act-src-be/BusActionParam/addObj")) {
          return { ok: true, status: 200, data: { Id: "p-be-1" } };
        }
        return { ok: false, status: 404, data: {} };
      });

    // 默认 allowOverrideSource=false 拒绝覆盖 source 动作
    await expect(
      saveAction(
        {
          scope: "be",
          beName: "DemoOrder",
          beActionType: "Other",
          actionCode: "cancelOrder",
          codeContent: 'mh.updateEntityById("DemoOrder", id, null, [:])\nreturn [ok: true]',
        },
        createSourceMock().deps
      )
    ).rejects.toThrow("allowOverrideSource");

    // 显式 allowOverrideSource=true 允许挂接脚本覆盖源码
    const mock = createSourceMock();
    const res = await saveAction(
      {
        scope: "be",
        beName: "DemoOrder",
        beActionType: "Other",
        actionCode: "cancelOrder",
        allowOverrideSource: true,
        codeContent:
          'def x = intFunParmBean.getBeId()\nmh.updateEntityById("DemoOrder", x, null, ["Status-value": "Cancelled"])\nreturn [ok: true]',
        params: {
          input: [{ paramName: "Id", dataType: "String", isRequire: "Y" }],
        },
      },
      mock.deps
    );

    expect(res.success).toBe(true);
    expect(res.status).toBe("updated");
    expect(res.artifactId).toBe("art-ov-1");
    expect(res.paramsSync).toEqual({ added: 1, updated: 0, deleted: 0, unchanged: 0 });
    expect(res.cacheRefresh?.nudged).toBe(true);
    expect(res.warnings?.some((w) => w.includes("JpaTransactionManager"))).toBe(true);
    expect(res.warnings?.some((w) => w.includes("intFunParmBean"))).toBe(true);

    const actUpdates = mock.calls.filter((c) =>
      c.url.includes("/com/BusAction/BusAction/updateObj/act-src-be")
    );
    expect(actUpdates.length).toBeGreaterThanOrEqual(2);
    for (const u of actUpdates) {
      expect(u.body?.data).not.toHaveProperty("ActionCode-value");
      expect(u.body?.data).not.toHaveProperty("ActionLevel-value");
    }
  });

  it("test_action(scope=be) rejects Hook with CRUD guidance and executes Other via /com/be/{be}/action-execute/{code}", async () => {
    const { calls, deps } = createMockSession((req) => {
      if (req.url.includes("/com/be/DemoOrder/action-execute/cancelOrder")) {
        return {
          ok: true,
          status: 200,
          data: { code: "0", msg: "", data: { ok: true, status: "Cancelled", id: req.body?.Id } },
        };
      }
      return { ok: false, status: 404, data: {} };
    });

    const hookRes = await testAction(
      { scope: "be", beName: "DemoOrder", actionCode: "afterUpdateEntity" },
      deps
    );
    expect(hookRes.success).toBe(false);
    expect(hookRes.status).toBe("error");
    expect(hookRes.errorCode).toBe("BE_HOOK_DIRECT_EXECUTION_FORBIDDEN");
    expect(hookRes.nextStepHint).toContain("updateObj");
    expect(calls).toHaveLength(0);

    const otherRes = await testAction(
      {
        scope: "be",
        beName: "DemoOrder",
        beActionType: "Other",
        actionCode: "cancelOrder",
        params: { Id: "ord-1" },
      },
      deps
    );
    expect(otherRes.success).toBe(true);
    expect(otherRes.result).toEqual({ ok: true, status: "Cancelled", id: "ord-1" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("/com/be/DemoOrder/action-execute/cancelOrder");
    expect(calls[0].headers?.Accept).toBe("application/json, text/plain, */*");
  });
});
