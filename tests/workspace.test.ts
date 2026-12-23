import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { runInit, runUpdate } from "../src/cli/init.js";
import { WorkspaceContext } from "../src/workspace/context.js";

describe("Workspace & CLI Init", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oasis-workspace-test-"));
  });

  afterEach(() => {
    if (fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("should initialize a complete oasis workspace structure", () => {
    const res = runInit({ targetDir: tmpDir, port: 9333 });
    expect(res.targetDir).toBe(tmpDir);

    expect(fs.existsSync(path.join(tmpDir, "oasis.config.json"))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, ".gitignore"))).toBe(true);
    const gitignore = fs.readFileSync(path.join(tmpDir, ".gitignore"), "utf-8");
    expect(gitignore).toContain(".oasis-pending-migration.json");
    expect(fs.existsSync(path.join(tmpDir, "QUICKREF.md"))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, "components"))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, "tsconfig.json"))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, "AGENTS.md"))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, ".agents/skills/oasis-blank-canvas/SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, ".agents/skills/oasis-groovy/SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, ".agents/skills/oasis-groovy/references/bs-templates.md"))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, ".agents/skills/oasis-groovy/references/be-templates.md"))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, ".trae/rules/oasis.md"))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, ".trae/skills/start/SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, ".trae/skills/preview/SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, ".trae/skills/oasis-blank-canvas/SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, ".trae/skills/oasis-groovy/SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, ".trae/skills/oasis-groovy/references/bs-templates.md"))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, ".trae/skills/oasis-groovy/references/be-templates.md"))).toBe(true);

    const quickRef = fs.readFileSync(path.join(tmpDir, "QUICKREF.md"), "utf-8");
    expect(quickRef.trim().length).toBeGreaterThan(0);

    const traeRule = fs.readFileSync(path.join(tmpDir, ".trae/rules/oasis.md"), "utf-8");
    expect(traeRule.trim().length).toBeGreaterThan(0);

    const config = JSON.parse(fs.readFileSync(path.join(tmpDir, "oasis.config.json"), "utf-8"));
    expect(config.port).toBe(9333);
    expect(config.urlMatch).toBeUndefined();
    expect(config.editor).toEqual({
      url: "",
      username: "",
      password: "",
    });
    expect(config.preview).toEqual({
      auto: false,
      url: "",
      defaultApp: "",
      adminUrl: "",
    });
    expect(config.userDataDir).toBeUndefined();

    const ws = WorkspaceContext.findAndLoad(tmpDir);
    expect(ws.isInitialized()).toBe(true);
    expect(ws.config.port).toBe(9333);
    expect(ws.config.editor.url).toBe("");
    expect(ws.config.preview.auto).toBe(false);
    expect(ws.config.preview.url).toBe("");
    expect(ws.getComponentsDir()).toBe(path.join(tmpDir, "components"));
    expect(ws.getUserDataDir()).toBe(path.join(os.homedir(), ".oasis-agent-profile"));
  });

  it("should detect uninitialized workspace, avoid creating dirs, and provide init prompt", () => {
    const ws = WorkspaceContext.findAndLoad(tmpDir);
    expect(ws.isInitialized()).toBe(false);
    expect(ws.getUninitializedErrorMessage()).toContain("agent-core init");

    const compDir = ws.getComponentsDir();
    const presetsDir = ws.getPresetsDir();
    expect(fs.existsSync(compDir)).toBe(false);
    expect(fs.existsSync(presetsDir)).toBe(false);
  });

  it("should use startDir as workspace root and not walk up to parent oasis.config.json", () => {
    fs.writeFileSync(
      path.join(tmpDir, "oasis.config.json"),
      JSON.stringify({ port: 9999 }),
      "utf-8"
    );
    const childDir = path.join(tmpDir, "nested-project");
    fs.mkdirSync(childDir, { recursive: true });

    const ws = WorkspaceContext.findAndLoad(childDir);
    expect(ws.rootDir).toBe(childDir);
    expect(ws.config.port).toBe(9222);
    expect(ws.getUserDataDir()).toBe(path.join(os.homedir(), ".oasis-agent-profile"));
  });

  it("should always fix userDataDir to ~/.oasis-agent-profile even if config specifies one", () => {
    fs.writeFileSync(
      path.join(tmpDir, "oasis.config.json"),
      JSON.stringify({ userDataDir: "/tmp/custom-ignored-profile" }),
      "utf-8"
    );
    const ws = WorkspaceContext.findAndLoad(tmpDir);
    expect(ws.getUserDataDir()).toBe(path.join(os.homedir(), ".oasis-agent-profile"));
  });

  it("runUpdate refreshes AGENTS.md and skills while preserving oasis.config.json", () => {
    expect(() => runUpdate({ targetDir: tmpDir, silent: true })).toThrow(/尚未初始化/);

    runInit({ targetDir: tmpDir, silent: true });
    const configPath = path.join(tmpDir, "oasis.config.json");
    const agentsPath = path.join(tmpDir, "AGENTS.md");
    const previewSkillPath = path.join(tmpDir, ".agents/skills/preview/SKILL.md");
    const traeRulePath = path.join(tmpDir, ".trae/rules/oasis.md");
    const traePreviewSkillPath = path.join(tmpDir, ".trae/skills/preview/SKILL.md");

    const customConfig = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    customConfig.editor.url = "https://custom-ide.example.com/";
    customConfig.preview.auto = true;
    fs.writeFileSync(configPath, JSON.stringify(customConfig, null, 2), "utf-8");
    fs.writeFileSync(agentsPath, "# stale agents", "utf-8");
    fs.writeFileSync(previewSkillPath, "# stale skill", "utf-8");
    fs.writeFileSync(traeRulePath, "# stale trae rule", "utf-8");
    fs.writeFileSync(traePreviewSkillPath, "# stale trae skill", "utf-8");

    // 模拟旧版遗留的已废弃内置目录 oasis-bs-groovy 与用户自定义技能
    fs.mkdirSync(path.join(tmpDir, ".agents/skills/oasis-bs-groovy"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".agents/skills/oasis-bs-groovy/SKILL.md"), "# old\n");
    fs.mkdirSync(path.join(tmpDir, ".trae/skills/oasis-bs-groovy"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".trae/skills/oasis-bs-groovy/SKILL.md"), "# old\n");
    fs.mkdirSync(path.join(tmpDir, ".agents/skills/custom-user-skill"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, ".agents/skills/custom-user-skill/SKILL.md"), "# keep\n");

    runUpdate({ targetDir: tmpDir, silent: true });

    expect(fs.existsSync(path.join(tmpDir, ".agents/skills/oasis-bs-groovy"))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, ".trae/skills/oasis-bs-groovy"))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, ".agents/skills/custom-user-skill/SKILL.md"))).toBe(true);

    const updatedConfig = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    expect(updatedConfig.editor.url).toBe("https://custom-ide.example.com/");
    expect(updatedConfig.preview.auto).toBe(true);
    const refreshedAgents = fs.readFileSync(agentsPath, "utf-8").trim();
    const refreshedPreviewSkill = fs.readFileSync(previewSkillPath, "utf-8").trim();
    const refreshedTraeRule = fs.readFileSync(traeRulePath, "utf-8").trim();
    const refreshedTraePreviewSkill = fs.readFileSync(traePreviewSkillPath, "utf-8").trim();
    expect(refreshedAgents.length).toBeGreaterThan(0);
    expect(refreshedAgents).not.toBe("# stale agents");
    expect(refreshedPreviewSkill.length).toBeGreaterThan(0);
    expect(refreshedPreviewSkill).not.toBe("# stale skill");
    expect(refreshedTraeRule.length).toBeGreaterThan(0);
    expect(refreshedTraeRule).not.toBe("# stale trae rule");
    expect(refreshedTraePreviewSkill.length).toBeGreaterThan(0);
    expect(refreshedTraePreviewSkill).not.toBe("# stale trae skill");
  });
});
