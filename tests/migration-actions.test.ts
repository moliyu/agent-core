import { describe, it, expect, vi } from "vitest";
import {
  manageMigrationProject,
  tryAutoAddToMigrationProject,
} from "../src/bridge/migration-actions.js";
import { allOasisTools } from "../src/tools/oasis-editor-tools.js";

function createMockPageBridge(options: {
  url?: string;
  isLoginPage?: boolean;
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
    isLoginPage: Boolean(options.isLoginPage),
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
  {
    id: "tab-ide",
    title: "IDE",
    url: "https://sitsprint18ide.tranzvision.com.cn/",
  },
];

const SAMPLE_PROJECTS = [
  {
    Id: "524033208680450",
    Name: "表单同步配置",
    Status: "INIT",
    Description: "表单与消息集合",
    AutoAddMessage: "Y",
    AutoAddLink: "Y",
    AutoAddMenu: "Y",
  },
  {
    Id: "520466248826882",
    Name: "AsyncTask",
    Status: "READY",
    Description: "异步任务迁移",
    AutoAddMessage: "Y",
    AutoAddLink: "Y",
    AutoAddMenu: "N",
  },
  {
    Id: "517749138849794",
    Name: "应用合并整理",
    Status: "INIT",
    Description: "",
    AutoAddMessage: "N",
    AutoAddLink: "N",
    AutoAddMenu: "Y",
  },
];

describe("manageMigrationProject & tryAutoAddToMigrationProject", () => {
  it("lists and filters migration projects via IDE tab directly", async () => {
    const requestedUrls: string[] = [];
    const mockBridge = createMockPageBridge({
      onFetch: ({ url }) => {
        requestedUrls.push(url);
        return {
          ok: true,
          status: 200,
          data: { code: "0", data: { root: SAMPLE_PROJECTS, totalCount: SAMPLE_PROJECTS.length } },
        };
      },
    });

    const res = await manageMigrationProject(
      { keyword: "异步", editorUrl: "https://sitsprint18ide.tranzvision.com.cn/" },
      { listTabs: ideTabs, connectTab: async () => mockBridge }
    );

    expect(res.success).toBe(true);
    expect(res.status).toBe("listed");
    expect(res.totalProjects).toBe(1);
    expect(res.projects?.[0]).toMatchObject({
      id: "520466248826882",
      name: "AsyncTask",
      autoAddMessage: true,
      autoAddMenu: false,
    });
    expect(requestedUrls[0]).toContain(
      "https://sitsprint18.tranzvision.com.cn/admin/api/com/TZMigration/TZMigrationProject/searchList"
    );
  });

  it("inspects existing configs of a migration project with type counts and filter", async () => {
    const mockBridge = createMockPageBridge({
      onFetch: ({ url }) => {
        if (url.includes("/TZMigrationProject/searchList")) {
          return { ok: true, status: 200, data: { code: "0", data: { root: SAMPLE_PROJECTS } } };
        }
        if (url.includes("/524033208680450/TZMigrationConfig/searchList")) {
          return {
            ok: true,
            status: 200,
            data: {
              code: "0",
              data: {
                totalCount: 3,
                root: [
                  { Id: "C1", ProjectId: "524033208680450", Type: "REACT_PAGE", ConfigId: "0-000ecpspi2002" },
                  { Id: "C2", ProjectId: "524033208680450", Type: "MESSAGE", ConfigId: "769404070917181440" },
                  { Id: "C3", ProjectId: "524033208680450", Type: "PROMPT", ConfigId: "152110595375106" },
                ],
              },
            },
          };
        }
        return { ok: false, status: 404, data: {} };
      },
    });

    const res = await manageMigrationProject(
      { projectName: "表单同步配置", filterType: "MESSAGE" },
      { listTabs: ideTabs, connectTab: async () => mockBridge }
    );

    expect(res.success).toBe(true);
    expect(res.status).toBe("inspected");
    expect(res.project?.id).toBe("524033208680450");
    expect(res.countsByType).toEqual({ REACT_PAGE: 1, MESSAGE: 1, PROMPT: 1 });
    expect(res.configs).toEqual([
      { id: "C2", projectId: "524033208680450", type: "MESSAGE", configId: "769404070917181440" },
    ]);
  });

  it("idempotently adds MESSAGE, PROMPT, TRANSFORM, REACT_PAGE, MENU items to a migration project", async () => {
    const addCalls: Array<{ url: string; body: any }> = [];
    const mockBridge = createMockPageBridge({
      onFetch: ({ url, method = "GET", body }) => {
        if (url.includes("/TZMigrationProject/searchList")) {
          return { ok: true, status: 200, data: { code: "0", data: { root: SAMPLE_PROJECTS } } };
        }
        if (url.includes("/524033208680450/TZMigrationConfig/searchList")) {
          return {
            ok: true,
            status: 200,
            data: {
              code: "0",
              data: {
                root: [
                  { Id: "EXIST_1", ProjectId: "524033208680450", Type: "MESSAGE", ConfigId: "MSG_1" },
                ],
              },
            },
          };
        }
        if (method === "POST" && url.endsWith("/524033208680450/TZMigrationConfig/addObj")) {
          addCalls.push({ url, body });
          return { ok: true, status: 200, data: { code: "0", data: { Id: `REC_${addCalls.length}` } } };
        }
        return { ok: false, status: 404, data: {} };
      },
    });

    const res = await manageMigrationProject(
      {
        projectName: "表单同步",
        items: [
          { type: "message", configId: "MSG_1", label: "TZTestPerson" },
          { type: "pt", configId: "PT_1", label: "PersonPrompt" },
          { type: "TRANSFORM", configId: "TF_1", label: "ORDER_STATUS" },
          { type: "REACT_PAGE", configId: "0-page-1", label: "人员管理" },
          { type: "MENU", configId: "MENU_1", label: "人员管理菜单" },
        ],
      },
      { listTabs: ideTabs, connectTab: async () => mockBridge }
    );

    expect(res.success).toBe(true);
    expect(res.status).toBe("added");
    expect(res.items).toEqual([
      { type: "MESSAGE", configId: "MSG_1", label: "TZTestPerson", status: "existing", recordId: "EXIST_1" },
      { type: "PROMPT", configId: "PT_1", label: "PersonPrompt", status: "added", recordId: "REC_1" },
      { type: "TRANSFORM", configId: "TF_1", label: "ORDER_STATUS", status: "added", recordId: "REC_2" },
      { type: "REACT_PAGE", configId: "0-page-1", label: "人员管理", status: "added", recordId: "REC_3" },
      { type: "MENU", configId: "MENU_1", label: "人员管理菜单", status: "added", recordId: "REC_4" },
    ]);

    expect(addCalls).toHaveLength(4);
    expect(addCalls[0].body).toEqual({
      dataset: "",
      data: {
        "ProjectId-value": "524033208680450",
        "Type-value": "PROMPT",
        "ConfigId-value": "PT_1",
      },
    });
    expect(addCalls[3].body).toEqual({
      dataset: "",
      data: {
        "ProjectId-value": "524033208680450",
        "Type-value": "MENU",
        "ConfigId-value": "MENU_1",
      },
    });
  });

  it("handles ambiguous or missing migration projects cleanly", async () => {
    const makeBridge = () =>
      createMockPageBridge({
        onFetch: ({ url }) => {
          if (url.includes("/TZMigrationProject/searchList")) {
            return {
              ok: true,
              status: 200,
              data: {
                code: "0",
                data: {
                  root: [
                    { Id: "1", Name: "迭代一配置" },
                    { Id: "2", Name: "迭代二配置" },
                  ],
                },
              },
            };
          }
          return { ok: false, status: 404, data: {} };
        },
      });

    const ambiguous = await manageMigrationProject(
      { projectName: "迭代" },
      { listTabs: ideTabs, connectTab: async () => makeBridge() }
    );
    expect(ambiguous.success).toBe(false);
    expect(ambiguous.status).toBe("ambiguous_project");

    const missing = await manageMigrationProject(
      { projectName: "不存在的项目" },
      { listTabs: ideTabs, connectTab: async () => makeBridge() }
    );
    expect(missing.success).toBe(false);
    expect(missing.status).toBe("not_found");
  });

  it("tryAutoAddToMigrationProject skips when unconfigured and adds when default or explicit project is set", async () => {
    const skipped = await tryAutoAddToMigrationProject(
      {},
      [{ type: "MESSAGE", configId: "MSG_1" }],
      {}
    );
    expect(skipped).toBeUndefined();

    const addCalls: any[] = [];
    const mockBridge = createMockPageBridge({
      onFetch: ({ url, method = "GET", body }) => {
        if (url.includes("/TZMigrationProject/searchList")) {
          return { ok: true, status: 200, data: { code: "0", data: { root: SAMPLE_PROJECTS } } };
        }
        if (url.includes("/520466248826882/TZMigrationConfig/searchList")) {
          return { ok: true, status: 200, data: { code: "0", data: { root: [] } } };
        }
        if (method === "POST" && url.includes("/520466248826882/TZMigrationConfig/addObj")) {
          addCalls.push(body);
          return { ok: true, status: 200, data: { code: "0", data: { Id: "NEW_99" } } };
        }
        return { ok: false, status: 404, data: {} };
      },
    });

    const summary = await tryAutoAddToMigrationProject(
      { defaultProjectName: "AsyncTask" },
      [{ type: "REACT_PAGE", configId: "0-page-9", label: "异步测试页" }],
      {},
      { listTabs: ideTabs, connectTab: async () => mockBridge }
    );

    expect(summary?.attempted).toBe(true);
    expect(summary?.success).toBe(true);
    expect(summary?.projectId).toBe("520466248826882");
    expect(summary?.addedCount).toBe(1);
    expect(addCalls).toHaveLength(1);
  });

  it("registers manage_migration_project in allOasisTools", () => {
    const tool = allOasisTools.find((t) => t.name === "manage_migration_project");
    expect(tool).toBeDefined();
    expect(tool?.requiresEditor).toBe(false);
  });
});
