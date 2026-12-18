import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildInvokedSkillBlock,
  injectInvokedSkillToPrompt,
  parseSlashSkillInvocation,
} from "../src/studio/context-snapshot.js";
import { EngineRegistry } from "../src/studio/runners/engine-registry.js";
import { StudioServer } from "../src/studio/server.js";
import {
  parseSkillFrontmatter,
  SkillStoreError,
  StudioSkillStore,
} from "../src/studio/skill-store.js";
import type { AgentRunRequest, AgentRunner, StudioAgentEvent } from "../src/studio/types.js";

const tempDirs: string[] = [];
const activeServers: StudioServer[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await srv.stop();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("StudioSkillStore", () => {
  it("supports create, list, update, delete and frontmatter parsing", () => {
    const wsDir = makeTempDir("studio-skill-ws-");
    const store = new StudioSkillStore(wsDir);

    expect(store.listSkills()).toEqual([]);

    const created = store.createSkill({
      id: "oasis-check",
      name: "oasis-check",
      description: "检查页面规范: 按钮与间距",
      body: "# 步骤\n1. 读取 UI 树\n2. 校验规范",
    });

    expect(created.id).toBe("oasis-check");
    expect(created.name).toBe("oasis-check");
    expect(created.description).toBe("检查页面规范: 按钮与间距");
    expect(created.extraFileCount).toBe(0);
    expect(fs.existsSync(created.filePath)).toBe(true);

    // 写入一个附属文件确认 extraFileCount 统计正确
    fs.mkdirSync(path.join(path.dirname(created.filePath), "scripts"), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(created.filePath), "scripts", "lint.sh"), "echo ok\n");

    const listed = store.listSkills();
    expect(listed).toHaveLength(1);
    expect(listed[0].extraFileCount).toBe(1);

    // 同名创建报 409
    expect(() =>
      store.createSkill({ id: "oasis-check", body: "dup" })
    ).toThrowError(SkillStoreError);
    try {
      store.createSkill({ id: "oasis-check", body: "dup" });
    } catch (err: any) {
      expect(err.statusCode).toBe(409);
    }

    // 直接传完整 content 创建
    const rawCreated = store.createSkill({
      id: "raw-skill",
      content: "---\nname: Custom Raw\ndescription: |\n  第一行\n  第二行\n---\n\n正文内容\n",
    });
    expect(rawCreated.name).toBe("Custom Raw");
    expect(rawCreated.description).toBe("第一行\n第二行");

    // 更新
    const updated = store.updateSkill(
      "oasis-check",
      "---\nname: oasis-check\ndescription: 更新后的简介\n---\n\n新正文\n"
    );
    expect(updated.description).toBe("更新后的简介");
    expect(updated.content).toContain("新正文");

    // 删除
    store.deleteSkill("oasis-check");
    expect(store.getSkill("oasis-check")).toBeNull();
    expect(store.listSkills().map((s) => s.id)).toEqual(["raw-skill"]);

    // 删除不存在的报 404
    try {
      store.deleteSkill("not-found");
      expect.unreachable();
    } catch (err: any) {
      expect(err).toBeInstanceOf(SkillStoreError);
      expect(err.statusCode).toBe(404);
    }
  });

  it("blocks path traversal and invalid skill IDs", () => {
    const wsDir = makeTempDir("studio-skill-sec-");
    const store = new StudioSkillStore(wsDir);

    const badIds = ["../escape", "..", ".", "a/b", "a\\b", "-leading-dash", ".hidden", "has space"];
    for (const badId of badIds) {
      expect(() => store.createSkill({ id: badId, body: "x" })).toThrowError(SkillStoreError);
      expect(() => store.updateSkill(badId, "x")).toThrowError(SkillStoreError);
      expect(() => store.deleteSkill(badId)).toThrowError(SkillStoreError);
    }

    expect(() =>
      store.importFromFiles({
        skillId: "safe-skill",
        files: [
          { relativePath: "SKILL.md", content: "---\nname: safe-skill\n---\n" },
          { relativePath: "../evil.txt", content: "boom" },
        ],
      })
    ).toThrowError(SkillStoreError);
  });

  it("imports single skill directory and batch skills directory with overwrite/skip", () => {
    const wsDir = makeTempDir("studio-skill-imp-ws-");
    const externalRoot = makeTempDir("studio-skill-ext-");
    const store = new StudioSkillStore(wsDir);

    // 构造外部老项目 skills 目录：skill-a（含附属文件与应跳过的 .git/node_modules）、skill-b
    const skillADir = path.join(externalRoot, "skill-a");
    fs.mkdirSync(path.join(skillADir, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(skillADir, ".git"), { recursive: true });
    fs.mkdirSync(path.join(skillADir, "node_modules", "pkg"), { recursive: true });
    fs.writeFileSync(
      path.join(skillADir, "SKILL.md"),
      "---\nname: skill-a\ndescription: 老项目 A\n---\n\n内容 A v1\n"
    );
    fs.writeFileSync(path.join(skillADir, "scripts", "run.sh"), "echo a\n");
    fs.writeFileSync(path.join(skillADir, ".git", "HEAD"), "ref: refs/heads/main\n");
    fs.writeFileSync(path.join(skillADir, "node_modules", "pkg", "index.js"), "module.exports={}");

    const skillBDir = path.join(externalRoot, "skill-b");
    fs.mkdirSync(skillBDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillBDir, "SKILL.md"),
      "---\nname: skill-b\ndescription: 老项目 B\n---\n\n内容 B\n"
    );

    // 1. 单个目录导入
    const singleRes = store.importFromPath(skillADir, false);
    expect(singleRes).toEqual({ imported: ["skill-a"], skipped: [] });
    const importedA = store.getSkill("skill-a");
    expect(importedA?.extraFileCount).toBe(1);
    expect(fs.existsSync(path.join(store.getSkillsRoot(), "skill-a", ".git"))).toBe(false);
    expect(fs.existsSync(path.join(store.getSkillsRoot(), "skill-a", "node_modules"))).toBe(false);

    // 2. 批量导入父目录（overwrite=false 跳过已存在的 skill-a，导入 skill-b）
    const batchSkip = store.importFromPath(externalRoot, false);
    expect(batchSkip.imported).toEqual(["skill-b"]);
    expect(batchSkip.skipped).toEqual(["skill-a"]);

    // 3. 更新外部 skill-a 并 overwrite=true 重新导入
    fs.writeFileSync(
      path.join(skillADir, "SKILL.md"),
      "---\nname: skill-a\ndescription: 老项目 A v2\n---\n\n内容 A v2\n"
    );
    const batchOverwrite = store.importFromPath(externalRoot, true);
    expect(batchOverwrite.imported.sort()).toEqual(["skill-a", "skill-b"]);
    expect(batchOverwrite.skipped).toEqual([]);
    expect(store.getSkill("skill-a")?.description).toBe("老项目 A v2");
  });

  it("imports skills from uploaded file list (single SKILL.md and folder)", () => {
    const wsDir = makeTempDir("studio-skill-files-ws-");
    const store = new StudioSkillStore(wsDir);

    // 单文件 SKILL.md（从 frontmatter 自动推断 ID）
    const single = store.importFromFiles({
      files: [
        {
          relativePath: "SKILL.md",
          content: "---\nname: uploaded-one\ndescription: 单文件上传\n---\n\n正文 1\n",
        },
      ],
    });
    expect(single).toEqual({ imported: ["uploaded-one"], skipped: [] });

    // 文件夹上传（含附属文件）
    const folder = store.importFromFiles({
      files: [
        {
          relativePath: "folder-skill/SKILL.md",
          content: "---\nname: folder-skill\ndescription: 文件夹上传\n---\n\n正文 2\n",
        },
        {
          relativePath: "folder-skill/references/spec.md",
          content: "# Spec\n",
        },
      ],
    });
    expect(folder).toEqual({ imported: ["folder-skill"], skipped: [] });
    expect(store.getSkill("folder-skill")?.extraFileCount).toBe(1);

    // 重复上传且 overwrite=false -> skipped
    const dup = store.importFromFiles(
      {
        files: [
          {
            relativePath: "folder-skill/SKILL.md",
            content: "---\nname: folder-skill\ndescription: 新描述\n---\n",
          },
        ],
      },
      false
    );
    expect(dup).toEqual({ imported: [], skipped: ["folder-skill"] });
  });

  it("parses frontmatter and slash skill invocation cleanly", () => {
    expect(
      parseSkillFrontmatter("---\nname: \"my-skill\"\ndescription: 'hello: world'\n---\nbody")
    ).toEqual({
      name: "my-skill",
      description: "hello: world",
    });

    expect(parseSlashSkillInvocation("/demo-rule 帮我检查页面")).toEqual({
      skillId: "demo-rule",
      restPrompt: "帮我检查页面",
    });
    expect(parseSlashSkillInvocation("/demo-rule")).toEqual({
      skillId: "demo-rule",
      restPrompt: "",
    });
    expect(parseSlashSkillInvocation("普通消息")).toBeNull();
    expect(parseSlashSkillInvocation("/../evil test")).toBeNull();

    const block = buildInvokedSkillBlock({
      id: "demo-rule",
      name: "demo-rule",
      description: "desc",
      content: "---\nname: demo-rule\n---\n\n规则正文",
      filePath: "/tmp/ws/.agents/skills/demo-rule/SKILL.md",
      extraFileCount: 0,
      updatedAt: 1,
    });
    expect(block).toContain('<invoked_skill name="demo-rule"');
    expect(block).toContain("规则正文");
    expect(injectInvokedSkillToPrompt("/demo-rule 检查", null)).toBe("/demo-rule 检查");
  });
});

describe("StudioServer Skills REST API & Slash Skill Prompt Injection", () => {
  it("exposes /api/skills* endpoints and injects <invoked_skill> on /<skill-id> chat send", async () => {
    const tmpRoot = makeTempDir("studio-skill-srv-");
    const wsDir = path.join(tmpRoot, "workspace");
    const externalDir = path.join(tmpRoot, "old-skills");
    fs.mkdirSync(path.join(externalDir, "legacy-rule"), { recursive: true });
    fs.writeFileSync(
      path.join(externalDir, "legacy-rule", "SKILL.md"),
      "---\nname: legacy-rule\ndescription: 老项目导入规范\n---\n\n必须先检查根节点。\n"
    );

    let capturedPrompt = "";
    const fakeRunner: AgentRunner = {
      id: "codex",
      displayName: "Codex Fake",
      async probe() {
        return { id: "codex", name: "Codex Fake", installed: true };
      },
      async runTurn(req: AgentRunRequest, onEvent: (ev: StudioAgentEvent) => void) {
        capturedPrompt = req.prompt;
        onEvent({ type: "text_delta", sessionId: req.sessionId, text: "已按 Skill 执行" });
        onEvent({ type: "turn_complete", sessionId: req.sessionId, status: "ok", durationMs: 5 });
        return {};
      },
    };

    const registry = new EngineRegistry();
    registry.register({
      id: "codex",
      label: "Codex Fake",
      description: "Fake runner",
      models: [{ id: "gpt-test", label: "gpt-test", default: true }],
      defaultModel: "gpt-test",
      supportsMcp: true,
      detect: async () => ({ installed: true }),
      createRunner: () => fakeRunner,
    });

    const server = new StudioServer({
      host: "127.0.0.1",
      port: 0,
      idePort: 0,
      appPort: 0,
      workspaceDir: wsDir,
      envStorePath: path.join(tmpRoot, "envs.json"),
      sessionsDir: path.join(tmpRoot, "sessions"),
      attachmentsDir: path.join(tmpRoot, "attachments"),
      engineRegistry: registry,
    });
    activeServers.push(server);
    const started = await server.start();
    const base = started.studioUrl;
    const authHeaders = { "X-Studio-Token": server.getAuthToken() };

    // 1. GET /api/skills -> 空列表
    const list1 = await fetch(`${base}/api/skills`, { headers: authHeaders }).then((r) => r.json());
    expect(list1.skills).toEqual([]);

    // 2. POST /api/skills -> 创建
    const createResp = await fetch(`${base}/api/skills`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({
        id: "demo-rule",
        description: "测试规则",
        body: "请执行 Demo 规则检查。",
      }),
    });
    expect(createResp.status).toBe(201);
    const createData = await createResp.json();
    expect(createData.skill.id).toBe("demo-rule");
    expect(createData.skills).toHaveLength(1);

    // 3. PUT /api/skills/:id -> 更新
    const putResp = await fetch(`${base}/api/skills/demo-rule`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({
        content: "---\nname: demo-rule\ndescription: 更新测试规则\n---\n\n请严格执行 V2 规则。\n",
      }),
    });
    expect(putResp.status).toBe(200);
    const putData = await putResp.json();
    expect(putData.skill.description).toBe("更新测试规则");

    // 4. POST /api/skills/import-path -> 本地导入
    const impPathResp = await fetch(`${base}/api/skills/import-path`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({ sourcePath: externalDir, overwrite: false }),
    });
    expect(impPathResp.status).toBe(200);
    const impPathData = await impPathResp.json();
    expect(impPathData.imported).toEqual(["legacy-rule"]);

    // 5. POST /api/skills/import-files -> 上传导入
    const impFilesResp = await fetch(`${base}/api/skills/import-files`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({
        files: [
          {
            relativePath: "upload-rule/SKILL.md",
            content: "---\nname: upload-rule\ndescription: 上传规则\n---\n\n上传内容\n",
          },
        ],
      }),
    });
    expect(impFilesResp.status).toBe(200);
    const impFilesData = await impFilesResp.json();
    expect(impFilesData.imported).toEqual(["upload-rule"]);
    expect(impFilesData.skills).toHaveLength(3);

    // 6. POST /api/chat/send 触发 /demo-rule -> runner 收到 <invoked_skill>，会话记录保留原样
    const sendResp = await fetch(`${base}/api/chat/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({
        prompt: "/demo-rule 帮我检查页面",
        engine: "codex",
      }),
    });
    expect(sendResp.status).toBe(202);
    const sendData = await sendResp.json();

    // 等待 fakeRunner 执行完成
    await new Promise((r) => setTimeout(r, 80));
    expect(capturedPrompt).toContain('<invoked_skill name="demo-rule"');
    expect(capturedPrompt).toContain("请严格执行 V2 规则。");
    expect(capturedPrompt).toContain("/demo-rule 帮我检查页面");

    const sessResp = await fetch(`${base}/api/sessions/${encodeURIComponent(sendData.sessionId)}`, {
      headers: authHeaders,
    });
    const sessData = await sessResp.json();
    const userMsg = sessData.session.messages.find((m: any) => m.role === "user");
    expect(userMsg.text).toBe("/demo-rule 帮我检查页面");
    expect(userMsg.text).not.toContain("<invoked_skill");

    // 7. DELETE /api/skills/:id
    const delResp = await fetch(`${base}/api/skills/upload-rule`, {
      method: "DELETE",
      headers: authHeaders,
    });
    expect(delResp.status).toBe(200);
    const delData = await delResp.json();
    expect(delData.skills.map((s: any) => s.id).sort()).toEqual(["demo-rule", "legacy-rule"]);
  });
});
