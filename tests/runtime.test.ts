import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import {
  compareSemver,
  getManagedRuntimePaths,
  getReleaseEntryPath,
  scheduleBackgroundAutoUpdate,
  writeLauncherScript,
  writeManagedRuntimeState,
} from "../src/runtime/managed-runtime.js";
import {
  buildManagedMcpSpec,
  configureAiClient,
  detectAiClients,
  upsertCodexTomlMcpConfig,
  upsertJsonMcpConfig,
} from "../src/cli/client-config.js";
import {
  readWorkspaceTemplateVersion,
  runInit,
  syncWorkspaceTemplatesIfNeeded,
  TEMPLATE_VERSION_FILE,
} from "../src/cli/init.js";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe("Managed Runtime & Auto Update", () => {
  it("compares semver versions accurately", () => {
    expect(compareSemver("0.1.10", "0.1.8")).toBe(1);
    expect(compareSemver("0.1.8", "0.1.10")).toBe(-1);
    expect(compareSemver("v0.1.8", "0.1.8")).toBe(0);
    expect(compareSemver("1.0.0", "0.99.99")).toBe(1);
    expect(compareSemver("0.2.0-beta.1", "0.1.9")).toBe(1);
  });

  it("launcher.mjs routes execution based on state.json pointer", () => {
    const baseDir = createTempDir("oasis-runtime-test-");
    const launcherPath = writeLauncherScript(baseDir);

    // Create two fake release entries
    for (const ver of ["0.1.8", "0.1.9"]) {
      const entryPath = getReleaseEntryPath(baseDir, ver);
      fs.mkdirSync(path.dirname(entryPath), { recursive: true });
      fs.writeFileSync(entryPath, `console.log("RUNNING_VERSION=${ver}");\n`, "utf-8");
    }

    writeManagedRuntimeState({ currentVersion: "0.1.8" }, baseDir);
    const run1 = spawnSync(process.execPath, [launcherPath], { encoding: "utf-8" });
    expect(run1.status).toBe(0);
    expect(run1.stdout.trim()).toBe("RUNNING_VERSION=0.1.8");

    // Switch pointer atomically to 0.1.9
    writeManagedRuntimeState({ currentVersion: "0.1.9", previousVersion: "0.1.8" }, baseDir);
    const run2 = spawnSync(process.execPath, [launcherPath], { encoding: "utf-8" });
    expect(run2.status).toBe(0);
    expect(run2.stdout.trim()).toBe("RUNNING_VERSION=0.1.9");
  });

  it("scheduleBackgroundAutoUpdate triggers onUpdateReady, respects throttle and autoUpdate=false", async () => {
    const baseDir = createTempDir("oasis-bg-update-");
    writeManagedRuntimeState({ currentVersion: "0.1.8", autoUpdate: true }, baseDir);

    let readyInfo: { fromVersion: string; toVersion: string } | null = null;
    await scheduleBackgroundAutoUpdate({
      baseDir,
      allowNonManaged: true,
      fetchLatestVersion: async () => "9.9.9",
      installVersion: async (ver) => ({
        version: ver,
        previousVersion: "0.1.8",
        changed: true,
        launcherPath: getManagedRuntimePaths(baseDir).launcherPath,
        releaseDir: path.join(baseDir, "releases", ver),
      }),
      onUpdateReady: (info) => {
        readyInfo = info;
      },
    });

    expect(readyInfo).not.toBeNull();
    expect(readyInfo!.toVersion).toBe("9.9.9");

    // Within throttle interval, should not fetch again
    let fetchedSecondTime = false;
    await scheduleBackgroundAutoUpdate({
      baseDir,
      allowNonManaged: true,
      checkIntervalMs: 60_000,
      fetchLatestVersion: async () => {
        fetchedSecondTime = true;
        return "9.9.10";
      },
    });
    expect(fetchedSecondTime).toBe(false);

    // When autoUpdate is false, should only call onUpdateAvailable and never install
    writeManagedRuntimeState({ currentVersion: "0.1.8", autoUpdate: false }, baseDir);
    let availableInfo: { fromVersion: string; toVersion: string } | null = null;
    let installedWhenDisabled = false;
    await scheduleBackgroundAutoUpdate({
      baseDir,
      allowNonManaged: true,
      checkIntervalMs: 0,
      fetchLatestVersion: async () => "9.9.10",
      installVersion: async () => {
        installedWhenDisabled = true;
        throw new Error("should not install");
      },
      onUpdateAvailable: (info) => {
        availableInfo = info;
      },
    });
    expect(installedWhenDisabled).toBe(false);
    expect(availableInfo).not.toBeNull();
    expect(availableInfo!.toVersion).toBe("9.9.10");
  });
});

describe("Workspace Template Auto-Sync", () => {
  it("auto-syncs workspace templates when package version is newer while preserving oasis.config.json", () => {
    const wsDir = createTempDir("oasis-sync-ws-");
    runInit({ targetDir: wsDir, silent: true, editorUrl: "https://custom.ide.example.com/" });

    // Overwrite AGENTS.md and downgrade recorded version
    fs.writeFileSync(path.join(wsDir, "AGENTS.md"), "# outdated", "utf-8");
    fs.writeFileSync(path.join(wsDir, TEMPLATE_VERSION_FILE), "0.1.0\n", "utf-8");

    const res = syncWorkspaceTemplatesIfNeeded(wsDir, "0.2.0");
    expect(res.synced).toBe(true);
    expect(res.fromVersion).toBe("0.1.0");
    expect(res.toVersion).toBe("0.2.0");

    // AGENTS.md refreshed, oasis.config.json preserved
    expect(fs.readFileSync(path.join(wsDir, "AGENTS.md"), "utf-8")).toContain("Oasis Low-Code Project Instructions");
    const cfg = JSON.parse(fs.readFileSync(path.join(wsDir, "oasis.config.json"), "utf-8"));
    expect(cfg.editor.url).toBe("https://custom.ide.example.com/");

    // Second call with same version skips sync
    const res2 = syncWorkspaceTemplatesIfNeeded(wsDir, readWorkspaceTemplateVersion(wsDir)!);
    expect(res2.synced).toBe(false);
  });
});

describe("AI Client MCP Auto-Detection & Safe Upsert", () => {
  it("merges JSON MCP configs without losing existing servers or keys", () => {
    const tmp = createTempDir("oasis-json-mcp-");
    const cfgPath = path.join(tmp, "mcp.json");
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        theme: "dark",
        mcpServers: {
          other: { command: "other-bin", args: ["--flag"] },
        },
      }),
      "utf-8"
    );

    const spec = buildManagedMcpSpec("/Users/test/.oasis-agent-core/launcher.mjs");
    upsertJsonMcpConfig(cfgPath, spec);

    const updated = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
    expect(updated.theme).toBe("dark");
    expect(updated.mcpServers.other).toEqual({ command: "other-bin", args: ["--flag"] });
    expect(updated.mcpServers["oasis-editor"]).toEqual(spec);
  });

  it("upserts Codex config.toml section without clobbering surrounding sections", () => {
    const tmp = createTempDir("oasis-toml-mcp-");
    const tomlPath = path.join(tmp, "config.toml");
    fs.writeFileSync(
      tomlPath,
      `model = "gpt-5"\n\n[mcp_servers.other]\ncommand = "foo"\nargs = ["bar"]\n\n[mcp_servers.oasis-editor]\ncommand = "agent-core"\nargs = ["mcp"]\n\n[features]\nfoo = true\n`,
      "utf-8"
    );

    const spec = buildManagedMcpSpec("/Users/test/.oasis-agent-core/launcher.mjs");
    upsertCodexTomlMcpConfig(tomlPath, spec);

    const content = fs.readFileSync(tomlPath, "utf-8");
    expect(content).toContain('model = "gpt-5"');
    expect(content).toContain('[mcp_servers.other]');
    expect(content).toContain('[features]');
    expect(content).toContain('command = "node"');
    expect(content).toContain('/Users/test/.oasis-agent-core/launcher.mjs');
    // Should not duplicate section
    expect(content.match(/\[mcp_servers\.oasis-editor\]/g)?.length).toBe(1);
  });

  it("detects installed clients and reports configured status accurately", () => {
    const fakeHome = createTempDir("oasis-home-");
    fs.mkdirSync(path.join(fakeHome, ".cursor"), { recursive: true });
    fs.mkdirSync(path.join(fakeHome, ".codex"), { recursive: true });

    const before = detectAiClients({
      homeDir: fakeHome,
      platform: "darwin",
      disableSystemProbe: true,
    });
    const cursorBefore = before.find((c) => c.id === "cursor")!;
    const codexBefore = before.find((c) => c.id === "codex")!;
    const piBefore = before.find((c) => c.id === "pi")!;
    expect(cursorBefore.detected).toBe(true);
    expect(cursorBefore.configured).toBe(false);
    expect(codexBefore.detected).toBe(true);
    expect(piBefore.detected).toBe(false);

    const spec = buildManagedMcpSpec("/tmp/launcher.mjs");
    const r1 = configureAiClient("cursor", spec, { homeDir: fakeHome, platform: "darwin" });
    const r2 = configureAiClient("codex", spec, { homeDir: fakeHome, platform: "darwin" });
    expect(r1.success).toBe(true);
    expect(r2.success).toBe(true);

    const after = detectAiClients({
      homeDir: fakeHome,
      platform: "darwin",
      disableSystemProbe: true,
    });
    expect(after.find((c) => c.id === "cursor")!.configured).toBe(true);
    expect(after.find((c) => c.id === "codex")!.configured).toBe(true);
    expect(after.find((c) => c.id === "codex")!.currentCommand).toContain("launcher.mjs");
  });
});
