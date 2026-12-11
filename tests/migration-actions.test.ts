import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { manageMigrationProject } from "../src/bridge/migration-actions.js";
import {
  PENDING_MIGRATION_FILE,
  readPendingMigrationItems,
  stagePendingMigrationItem,
} from "../src/bridge/migration-staging.js";
import { allOasisTools } from "../src/tools/oasis-editor-tools.js";
import { WorkspaceContext } from "../src/workspace/context.js";

vi.mock("../src/bridge/ide-actions.js", () => ({
  openBlankCanvas: vi.fn(),
  openExistingPage: vi.fn(),
  ensureIdeReady: vi.fn(),
  deletePage: vi.fn(),
  savePage: vi.fn(async () => ({
    success: true,
    id: "0-page-staged-1",
    name: "订单管理页",
    message: "saved",
  })),
}));

vi.mock("../src/bridge/menu-actions.js", () => ({
  isHashRoutedAppUrl: (url?: string) => Boolean(url && url.includes("#/")),
  deleteMenu: vi.fn(),
  mountMenu: vi.fn(async () => ({
    success: true,
    status: "mounted",
    menuId: "MENU_STAGED_1",
    menuTitle: "订单管理",
    message: "mounted",
  })),
}));

vi.mock("../src/bridge/prompt-actions.js", () => ({
  createPrompt: vi.fn(async () => ({
    success: true,
    status: "created",
    promptId: "PT_STAGED_1",
    name: "OrderPrompt",
    message: "created",
  })),
}));

vi.mock("../src/bridge/message-actions.js", () => ({
  deleteMessages: vi.fn(),
  ensureMessages: vi.fn(async () => ({
    success: true,
    status: "ensured",
    collectionId: "MSG_STAGED_1",
    collectionCode: "TZOrder",
    message: "ensured",
  })),
}));

vi.mock("../src/bridge/transform-actions.js", () => ({
  deleteTransforms: vi.fn(),
  ensureTransforms: vi.fn(async () => ({
    success: true,
    status: "ensured",
    collectionId: "TF_STAGED_1",
    collectionCode: "ORDER_STATUS",
    message: "ensured",
  })),
}));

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

describe("manageMigrationProject & pending migration staging", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oasis-migration-test-"));
  });

  afterEach(() => {
    if (fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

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

  it("idempotently adds MESSAGE, PROMPT, TRANSFORM, REACT_PAGE, MENU items directly", async () => {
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

  it("stages pending items locally with type+configId deduplication and skip option", () => {
    const first = stagePendingMigrationItem(
      tmpDir,
      { type: "msg", configId: "MSG_1", label: "旧名称", sourceTool: "ensure_messages" },
      {
        defaultTarget: { projectName: "表单同步配置" },
        now: () => "2026-01-01T00:00:00.000Z",
      }
    );
    expect(first.staged).toBe(true);
    expect(first.isNew).toBe(true);
    expect(first.totalPending).toBe(1);
    expect(first.defaultTarget).toEqual({ projectName: "表单同步配置" });
    expect(fs.existsSync(path.join(tmpDir, PENDING_MIGRATION_FILE))).toBe(true);

    // 同 type+configId（含别名规范化）更新而不重复
    const updated = stagePendingMigrationItem(
      tmpDir,
      { type: "MESSAGE", configId: "MSG_1", label: "新名称", sourceTool: "ensure_messages" },
      { now: () => "2026-01-01T01:00:00.000Z" }
    );
    expect(updated.staged).toBe(true);
    expect(updated.isNew).toBe(false);
    expect(updated.totalPending).toBe(1);
    expect(updated.item).toEqual({
      type: "MESSAGE",
      configId: "MSG_1",
      label: "新名称",
      sourceTool: "ensure_messages",
      updatedAt: "2026-01-01T01:00:00.000Z",
    });

    // stage=false 跳过暂存
    const skipped = stagePendingMigrationItem(
      tmpDir,
      { type: "REACT_PAGE", configId: "PAGE_TMP", label: "临时测试页", sourceTool: "save_page" },
      { stage: false }
    );
    expect(skipped.staged).toBe(false);
    expect(skipped.totalPending).toBe(1);
    expect(readPendingMigrationItems(tmpDir)).toHaveLength(1);
  });

  it("supports list_pending, remove_pending, and clear_pending without touching browser", async () => {
    const listTabsSpy = vi.fn(ideTabs);
    const connectTabSpy = vi.fn();

    stagePendingMigrationItem(tmpDir, {
      type: "REACT_PAGE",
      configId: "PAGE_1",
      label: "正式页",
      sourceTool: "save_page",
    });
    stagePendingMigrationItem(tmpDir, {
      type: "REACT_PAGE",
      configId: "PAGE_TMP",
      label: "测试页",
      sourceTool: "save_page",
    });
    stagePendingMigrationItem(tmpDir, {
      type: "MENU",
      configId: "MENU_1",
      label: "正式菜单",
      sourceTool: "mount_menu",
    });

    // list_pending
    const listed = await manageMigrationProject(
      {
        action: "list_pending",
        workspaceRoot: tmpDir,
        defaultProjectName: "表单同步配置",
      },
      { listTabs: listTabsSpy, connectTab: connectTabSpy }
    );
    expect(listed.success).toBe(true);
    expect(listed.status).toBe("pending_listed");
    expect(listed.pendingCount).toBe(3);
    expect(listed.countsByType).toEqual({ REACT_PAGE: 2, MENU: 1 });
    expect(listed.defaultTarget).toEqual({ projectName: "表单同步配置" });

    // remove_pending 缺参校验
    const badRemove = await manageMigrationProject(
      { action: "remove_pending", workspaceRoot: tmpDir },
      { listTabs: listTabsSpy, connectTab: connectTabSpy }
    );
    expect(badRemove.success).toBe(false);
    expect(badRemove.status).toBe("invalid_params");

    // remove_pending 剔除测试页
    const removed = await manageMigrationProject(
      { action: "remove_pending", configIds: ["PAGE_TMP"], workspaceRoot: tmpDir },
      { listTabs: listTabsSpy, connectTab: connectTabSpy }
    );
    expect(removed.success).toBe(true);
    expect(removed.status).toBe("pending_removed");
    expect(removed.removedCount).toBe(1);
    expect(removed.pendingCount).toBe(2);

    // clear_pending 按类型清空 MENU
    const clearedMenu = await manageMigrationProject(
      { action: "clear_pending", filterType: "MENU", workspaceRoot: tmpDir },
      { listTabs: listTabsSpy, connectTab: connectTabSpy }
    );
    expect(clearedMenu.success).toBe(true);
    expect(clearedMenu.status).toBe("pending_cleared");
    expect(clearedMenu.removedCount).toBe(1);
    expect(clearedMenu.pendingCount).toBe(1);

    // clear_pending 全清空并删除暂存文件
    const clearedAll = await manageMigrationProject(
      { action: "clear_pending", workspaceRoot: tmpDir },
      { listTabs: listTabsSpy, connectTab: connectTabSpy }
    );
    expect(clearedAll.success).toBe(true);
    expect(clearedAll.pendingCount).toBe(0);
    expect(fs.existsSync(path.join(tmpDir, PENDING_MIGRATION_FILE))).toBe(false);

    // 全程零浏览器连接
    expect(listTabsSpy).not.toHaveBeenCalled();
    expect(connectTabSpy).not.toHaveBeenCalled();
  });

  it("sync_pending falls back to default project, honors excludeConfigIds, and cleans synced items", async () => {
    stagePendingMigrationItem(tmpDir, {
      type: "MESSAGE",
      configId: "MSG_1",
      label: "OrderMsg",
      sourceTool: "ensure_messages",
    });
    stagePendingMigrationItem(tmpDir, {
      type: "REACT_PAGE",
      configId: "PAGE_1",
      label: "订单列表",
      sourceTool: "save_page",
    });
    stagePendingMigrationItem(tmpDir, {
      type: "REACT_PAGE",
      configId: "PAGE_SKIP",
      label: "临时测试页",
      sourceTool: "save_page",
    });

    // 未指定项目且无默认项目时返回 missing_project 且不发请求
    const listTabsSpy = vi.fn(ideTabs);
    const missingProject = await manageMigrationProject(
      { action: "sync_pending", workspaceRoot: tmpDir },
      { listTabs: listTabsSpy }
    );
    expect(missingProject.success).toBe(false);
    expect(missingProject.status).toBe("missing_project");
    expect(listTabsSpy).not.toHaveBeenCalled();
    expect(readPendingMigrationItems(tmpDir)).toHaveLength(3);

    // 使用默认项目回退 + usePending: true + excludeConfigIds
    const addCalls: any[] = [];
    const mockBridge = createMockPageBridge({
      onFetch: ({ url, method = "GET", body }) => {
        if (url.includes("/TZMigrationProject/searchList")) {
          return { ok: true, status: 200, data: { code: "0", data: { root: SAMPLE_PROJECTS } } };
        }
        if (url.includes("/520466248826882/TZMigrationConfig/searchList")) {
          return {
            ok: true,
            status: 200,
            data: {
              code: "0",
              data: {
                root: [{ Id: "EXIST_MSG", ProjectId: "520466248826882", Type: "MESSAGE", ConfigId: "MSG_1" }],
              },
            },
          };
        }
        if (method === "POST" && url.includes("/520466248826882/TZMigrationConfig/addObj")) {
          addCalls.push(body);
          return { ok: true, status: 200, data: { code: "0", data: { Id: "REC_PAGE_1" } } };
        }
        return { ok: false, status: 404, data: {} };
      },
    });

    const synced = await manageMigrationProject(
      {
        usePending: true,
        excludeConfigIds: ["PAGE_SKIP"],
        workspaceRoot: tmpDir,
        defaultProjectName: "AsyncTask",
      },
      { listTabs: ideTabs, connectTab: async () => mockBridge }
    );

    expect(synced.success).toBe(true);
    expect(synced.status).toBe("synced_pending");
    expect(synced.project?.id).toBe("520466248826882");
    expect(synced.addedCount).toBe(1);
    expect(synced.existingCount).toBe(1);
    expect(synced.excludedCount).toBe(1);
    expect(synced.remainingPendingCount).toBe(1);
    expect(addCalls).toHaveLength(1);
    expect(readPendingMigrationItems(tmpDir).map((i) => i.configId)).toEqual(["PAGE_SKIP"]);
  });

  it("sync_pending retains failed items for retry while removing succeeded/existing items", async () => {
    stagePendingMigrationItem(tmpDir, {
      type: "MESSAGE",
      configId: "MSG_EXIST",
      label: "已存在消息",
      sourceTool: "ensure_messages",
    });
    stagePendingMigrationItem(tmpDir, {
      type: "PROMPT",
      configId: "PT_FAIL",
      label: "失败Prompt",
      sourceTool: "create_prompt",
    });
    stagePendingMigrationItem(tmpDir, {
      type: "TRANSFORM",
      configId: "TF_OK",
      label: "成功转换值",
      sourceTool: "ensure_transforms",
    });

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
                root: [{ Id: "EX_1", ProjectId: "524033208680450", Type: "MESSAGE", ConfigId: "MSG_EXIST" }],
              },
            },
          };
        }
        if (method === "POST" && url.includes("/524033208680450/TZMigrationConfig/addObj")) {
          if (body?.data?.["ConfigId-value"] === "PT_FAIL") {
            return { ok: false, status: 500, data: { code: "500", message: "server busy" } };
          }
          return { ok: true, status: 200, data: { code: "0", data: { Id: "REC_TF_OK" } } };
        }
        return { ok: false, status: 404, data: {} };
      },
    });

    const partial = await manageMigrationProject(
      {
        action: "sync_pending",
        projectId: "524033208680450",
        workspaceRoot: tmpDir,
      },
      { listTabs: ideTabs, connectTab: async () => mockBridge }
    );

    expect(partial.success).toBe(false);
    expect(partial.status).toBe("partial_failed");
    expect(partial.addedCount).toBe(1);
    expect(partial.existingCount).toBe(1);
    expect(partial.failedCount).toBe(1);
    expect(partial.remainingPendingCount).toBe(1);
    expect(partial.items?.find((i) => i.configId === "PT_FAIL")?.status).toBe("failed");

    // 仅失败项留在本地清单，可直接重试
    expect(readPendingMigrationItems(tmpDir).map((i) => i.configId)).toEqual(["PT_FAIL"]);
  });

  it("handles corrupted pending JSON gracefully and retains unsynced items on mid-batch 401", async () => {
    const filePath = path.join(tmpDir, PENDING_MIGRATION_FILE);
    fs.writeFileSync(filePath, "{broken json", "utf-8");

    // 损坏 JSON 容错读取返回空数组，不抛异常
    expect(readPendingMigrationItems(tmpDir)).toEqual([]);

    // sync_pending 在清单为空时零网络返回 pending_empty
    const listTabsSpy = vi.fn(ideTabs);
    const emptyRes = await manageMigrationProject(
      { action: "sync_pending", workspaceRoot: tmpDir, defaultProjectId: "524033208680450" },
      { listTabs: listTabsSpy }
    );
    expect(emptyRes.success).toBe(true);
    expect(emptyRes.status).toBe("pending_empty");
    expect(listTabsSpy).not.toHaveBeenCalled();

    // 重新暂存 3 项，覆盖损坏文件并无残留 .tmp 文件
    stagePendingMigrationItem(tmpDir, {
      type: "MESSAGE",
      configId: "MSG_OK",
      label: "成功消息",
      sourceTool: "ensure_messages",
    });
    stagePendingMigrationItem(tmpDir, {
      type: "PROMPT",
      configId: "PT_401",
      label: "鉴权过期Prompt",
      sourceTool: "create_prompt",
    });
    stagePendingMigrationItem(tmpDir, {
      type: "MENU",
      configId: "MENU_AFTER_401",
      label: "后续菜单",
      sourceTool: "mount_menu",
    });
    expect(fs.readdirSync(tmpDir).filter((f) => f.endsWith(".tmp"))).toEqual([]);

    const mockBridge = createMockPageBridge({
      onFetch: ({ url, method = "GET", body }) => {
        if (url.includes("/TZMigrationProject/searchList")) {
          return { ok: true, status: 200, data: { code: "0", data: { root: SAMPLE_PROJECTS } } };
        }
        if (url.includes("/524033208680450/TZMigrationConfig/searchList")) {
          return { ok: true, status: 200, data: { code: "0", data: { root: [] } } };
        }
        if (method === "POST" && url.includes("/524033208680450/TZMigrationConfig/addObj")) {
          if (body?.data?.["ConfigId-value"] === "PT_401") {
            return { ok: false, status: 401, data: { code: "401", message: "unauthorized" } };
          }
          return { ok: true, status: 200, data: { code: "0", data: { Id: "REC_MSG_OK" } } };
        }
        return { ok: false, status: 404, data: {} };
      },
    });

    const expired = await manageMigrationProject(
      { action: "sync_pending", projectId: "524033208680450", workspaceRoot: tmpDir },
      { listTabs: ideTabs, connectTab: async () => mockBridge }
    );
    expect(expired.success).toBe(false);
    expect(expired.status).toBe("need_login");
    expect(expired.addedCount).toBe(1);
    expect(expired.remainingPendingCount).toBe(2);
    expect(readPendingMigrationItems(tmpDir).map((i) => i.configId)).toEqual([
      "PT_401",
      "MENU_AFTER_401",
    ]);
  });

  it("all 5 write tools stage locally without issuing remote migration requests even when default migration project is set", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      const workspace = new WorkspaceContext(tmpDir, {
        migration: { projectId: "524033208680450", projectName: "表单同步配置" },
      });
      const mockEditor = { pageBridge: {} } as any;

      // 检查 5 个写工具 schema：不再包含 migrationProject，支持 stageForMigration
      for (const toolName of [
        "save_page",
        "mount_menu",
        "create_prompt",
        "ensure_messages",
        "ensure_transforms",
      ]) {
        const tool = allOasisTools.find((t) => t.name === toolName)!;
        expect(tool).toBeDefined();
        const shape = (tool.parameters as any).shape;
        expect(shape.migrationProject).toBeUndefined();
        expect(shape.stageForMigration).toBeDefined();
      }

      // 依次执行 5 个写工具，验证仅本地暂存且返回 pendingMigration 摘要，不触发任何远端迁移请求
      const saveRes = await allOasisTools
        .find((t) => t.name === "save_page")!
        .execute(mockEditor, { name: "订单管理页" }, { workspace });
      expect(saveRes.pendingMigration).toMatchObject({
        staged: true,
        isNew: true,
        totalPending: 1,
        defaultTarget: { projectId: "524033208680450", projectName: "表单同步配置" },
      });
      expect(saveRes.migration).toBeUndefined();

      const mountRes = await allOasisTools
        .find((t) => t.name === "mount_menu")!
        .execute(mockEditor, { pageId: "0-page-staged-1", title: "订单管理" }, { workspace });
      expect(mountRes).toMatchObject({
        success: true,
        menuId: "MENU_STAGED_1",
        pendingMigration: { staged: true, totalPending: 2 },
      });

      const promptRes = await allOasisTools
        .find((t) => t.name === "create_prompt")!
        .execute(mockEditor, { name: "OrderPrompt", beName: "TZOrder" }, { workspace });
      expect(promptRes.pendingMigration).toMatchObject({ staged: true, totalPending: 3 });

      const msgRes = await allOasisTools
        .find((t) => t.name === "ensure_messages")!
        .execute(
          mockEditor,
          { collectionCode: "TZOrder", items: [{ code: "Title", zhCN: "订单" }] },
          { workspace }
        );
      expect(msgRes.pendingMigration).toMatchObject({ staged: true, totalPending: 4 });

      const tfRes = await allOasisTools
        .find((t) => t.name === "ensure_transforms")!
        .execute(
          mockEditor,
          { collectionCode: "ORDER_STATUS", items: [{ value: "OPEN", zhLabel: "打开" }] },
          { workspace }
        );
      expect(tfRes.pendingMigration).toMatchObject({ staged: true, totalPending: 5 });

      // 验证 stageForMigration=false 跳过暂存
      const skipRes = await allOasisTools
        .find((t) => t.name === "save_page")!
        .execute(mockEditor, { name: "临时测试页", stageForMigration: false }, { workspace });
      expect(skipRes.pendingMigration).toMatchObject({ staged: false, totalPending: 5 });

      // 验证 manage_migration_project({ action: "list_pending" }) 读出全部 5 项且全程零网络调用
      const migTool = allOasisTools.find((t) => t.name === "manage_migration_project")!;
      expect(migTool.requiresEditor).toBe(false);
      expect(migTool.parameters.safeParse({ action: "list_pending" }).success).toBe(true);
      expect(migTool.parameters.safeParse({ action: "remove_pending", configIds: ["A"] }).success).toBe(true);
      expect(migTool.parameters.safeParse({ action: "clear_pending" }).success).toBe(true);
      expect(
        migTool.parameters.safeParse({ action: "sync_pending", excludeConfigIds: ["B"] }).success
      ).toBe(true);

      const listRes = await migTool.execute(mockEditor, { action: "list_pending" }, { workspace });
      expect(listRes.success).toBe(true);
      expect(listRes.status).toBe("pending_listed");
      expect(listRes.pendingCount).toBe(5);
      expect(listRes.pendingItems.map((i: any) => `${i.type}:${i.configId}:${i.sourceTool}`)).toEqual([
        "REACT_PAGE:0-page-staged-1:save_page",
        "MENU:MENU_STAGED_1:mount_menu",
        "PROMPT:PT_STAGED_1:create_prompt",
        "MESSAGE:MSG_STAGED_1:ensure_messages",
        "TRANSFORM:TF_STAGED_1:ensure_transforms",
      ]);

      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
