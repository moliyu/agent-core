import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

export type SupportedClientId =
  | "codex"
  | "claude-code"
  | "cursor"
  | "trae"
  | "trae-cn"
  | "windsurf"
  | "pi";

export interface McpServerCommandSpec {
  command: string;
  args: string[];
}

export interface DetectedClientInfo {
  id: SupportedClientId;
  name: string;
  configPath: string;
  detected: boolean;
  configured: boolean;
  currentCommand?: string;
}

export interface ClientWriteResult {
  id: SupportedClientId;
  name: string;
  configPath: string;
  success: boolean;
  message: string;
}

export interface ClientConfigEnv {
  homeDir?: string;
  platform?: NodeJS.Platform;
  appDataDir?: string;
  /** 仅用于测试：跳过 PATH 二进制探测与 /Applications 检测 */
  disableSystemProbe?: boolean;
}

function commandExistsInPath(cmd: string): boolean {
  const probe = process.platform === "win32" ? "where" : "which";
  const res = spawnSync(probe, [cmd], { stdio: "ignore" });
  return res.status === 0;
}

function getClientConfigPath(id: SupportedClientId, env: ClientConfigEnv = {}): string {
  const home = env.homeDir || os.homedir();
  const platform = env.platform || process.platform;
  const appData =
    env.appDataDir || process.env.APPDATA || path.join(home, "AppData", "Roaming");

  switch (id) {
    case "codex":
      return path.join(home, ".codex", "config.toml");
    case "claude-code":
      return path.join(home, ".claude.json");
    case "cursor":
      return path.join(home, ".cursor", "mcp.json");
    case "trae":
      if (platform === "darwin") {
        return path.join(home, "Library", "Application Support", "Trae", "User", "mcp.json");
      }
      if (platform === "win32") {
        return path.join(appData, "Trae", "User", "mcp.json");
      }
      return path.join(home, ".config", "Trae", "User", "mcp.json");
    case "trae-cn":
      if (platform === "darwin") {
        return path.join(home, "Library", "Application Support", "Trae CN", "User", "mcp.json");
      }
      if (platform === "win32") {
        return path.join(appData, "Trae CN", "User", "mcp.json");
      }
      return path.join(home, ".config", "Trae CN", "User", "mcp.json");
    case "windsurf":
      return path.join(home, ".codeium", "windsurf", "mcp_config.json");
    case "pi":
      return path.join(home, ".pi", "agent", "mcp.json");
  }
}

function isClientDetected(
  id: SupportedClientId,
  configPath: string,
  env: ClientConfigEnv = {}
): boolean {
  const home = env.homeDir || os.homedir();
  const platform = env.platform || process.platform;

  if (fs.existsSync(configPath) || fs.existsSync(path.dirname(configPath))) {
    return true;
  }

  if (id === "claude-code" && fs.existsSync(path.join(home, ".claude"))) {
    return true;
  }
  if (id === "pi" && fs.existsSync(path.join(home, ".pi"))) {
    return true;
  }
  if (id === "trae" && fs.existsSync(path.dirname(path.dirname(configPath)))) {
    return true;
  }
  if (id === "trae-cn" && fs.existsSync(path.dirname(path.dirname(configPath)))) {
    return true;
  }

  if (env.disableSystemProbe) {
    return false;
  }

  if (id === "codex" && commandExistsInPath("codex")) return true;
  if (id === "claude-code" && commandExistsInPath("claude")) return true;

  if (platform === "darwin") {
    if (id === "cursor" && fs.existsSync("/Applications/Cursor.app")) return true;
    if (id === "trae" && fs.existsSync("/Applications/Trae.app")) return true;
    if (id === "trae-cn" && fs.existsSync("/Applications/Trae CN.app")) return true;
    if (id === "windsurf" && fs.existsSync("/Applications/Windsurf.app")) return true;
  }

  return false;
}

function readJsonMcpEntry(
  configPath: string,
  serverName = "oasis-editor"
): { configured: boolean; currentCommand?: string } {
  try {
    if (!fs.existsSync(configPath)) return { configured: false };
    const parsed = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    const entry = parsed?.mcpServers?.[serverName];
    if (entry && typeof entry === "object") {
      const cmd = [entry.command, ...(Array.isArray(entry.args) ? entry.args : [])]
        .filter(Boolean)
        .join(" ");
      return { configured: true, currentCommand: cmd || undefined };
    }
  } catch {
    // ignore parse error
  }
  return { configured: false };
}

function readCodexTomlEntry(
  configPath: string,
  serverName = "oasis-editor"
): { configured: boolean; currentCommand?: string } {
  try {
    if (!fs.existsSync(configPath)) return { configured: false };
    const lines = fs.readFileSync(configPath, "utf-8").split(/\r?\n/);
    const headerRe = new RegExp(`^\\s*\\[mcp_servers\\.(?:"${serverName}"|${serverName})\\]\\s*$`);
    const nextSectionRe = /^\s*\[/;
    const startIdx = lines.findIndex((line) => headerRe.test(line));
    if (startIdx === -1) return { configured: false };
    let endIdx = startIdx + 1;
    while (endIdx < lines.length && !nextSectionRe.test(lines[endIdx])) {
      endIdx++;
    }
    const sectionText = lines.slice(startIdx, endIdx).join("\n");
    const cmdMatch = sectionText.match(/^\s*command\s*=\s*"([^"]+)"/m);
    const argsMatch = sectionText.match(/^\s*args\s*=\s*\[([^\]]*)\]/m);
    const cmd = cmdMatch?.[1] || "";
    const args = argsMatch?.[1]
      ? argsMatch[1]
          .split(",")
          .map((s) => s.trim().replace(/^"|"$/g, ""))
          .filter(Boolean)
      : [];
    return {
      configured: true,
      currentCommand: [cmd, ...args].filter(Boolean).join(" ") || undefined,
    };
  } catch {
    return { configured: false };
  }
}

export const ALL_CLIENT_META: Array<{ id: SupportedClientId; name: string }> = [
  { id: "trae", name: "Trae" },
  { id: "trae-cn", name: "Trae CN" },
  { id: "codex", name: "Codex" },
  { id: "cursor", name: "Cursor" },
  { id: "claude-code", name: "Claude Code" },
  { id: "windsurf", name: "Windsurf" },
  { id: "pi", name: "Pi" },
];

/**
 * 探测本机支持的所有 AI 客户端安装与 oasis-editor MCP 配置状态
 */
export function detectAiClients(env: ClientConfigEnv = {}): DetectedClientInfo[] {
  return ALL_CLIENT_META.map(({ id, name }) => {
    const configPath = getClientConfigPath(id, env);
    const detected = isClientDetected(id, configPath, env);
    const status =
      id === "codex" ? readCodexTomlEntry(configPath) : readJsonMcpEntry(configPath);
    return {
      id,
      name,
      configPath,
      detected,
      configured: status.configured,
      currentCommand: status.currentCommand,
    };
  });
}

function escapeTomlString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/**
 * 安全增量更新 JSON MCP 配置文件（完整保留原文件中其他字段与其他 MCP Server）
 */
export function upsertJsonMcpConfig(
  configPath: string,
  spec: McpServerCommandSpec,
  serverName = "oasis-editor"
): void {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  let root: Record<string, any> = {};
  if (fs.existsSync(configPath)) {
    const raw = fs.readFileSync(configPath, "utf-8").trim();
    if (raw) {
      root = JSON.parse(raw);
      if (!root || typeof root !== "object" || Array.isArray(root)) {
        throw new Error(`配置文件不是合法 JSON 对象: ${configPath}`);
      }
    }
  }
  const existingServers =
    root.mcpServers && typeof root.mcpServers === "object" && !Array.isArray(root.mcpServers)
      ? root.mcpServers
      : {};
  root.mcpServers = {
    ...existingServers,
    [serverName]: {
      command: spec.command,
      args: spec.args,
    },
  };
  fs.writeFileSync(configPath, JSON.stringify(root, null, 2) + "\n", "utf-8");
}

/**
 * 安全增量更新 Codex ~/.codex/config.toml 的 [mcp_servers.oasis-editor] 段
 */
export function upsertCodexTomlMcpConfig(
  configPath: string,
  spec: McpServerCommandSpec,
  serverName = "oasis-editor"
): void {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const argsLiteral = spec.args.map((a) => `"${escapeTomlString(a)}"`).join(", ");
  const newBlock = `[mcp_servers.${serverName}]\ncommand = "${escapeTomlString(spec.command)}"\nargs = [${argsLiteral}]\n`;

  let content = fs.existsSync(configPath) ? fs.readFileSync(configPath, "utf-8") : "";
  const lines = content.split(/\r?\n/);
  const headerRe = new RegExp(`^\\s*\\[mcp_servers\\.(?:"${serverName}"|${serverName})\\]\\s*$`);
  const nextSectionRe = /^\s*\[/;

  const startIdx = lines.findIndex((line) => headerRe.test(line));
  if (startIdx !== -1) {
    let endIdx = startIdx + 1;
    while (endIdx < lines.length && !nextSectionRe.test(lines[endIdx])) {
      endIdx++;
    }
    const before = lines.slice(0, startIdx).join("\n").replace(/\n*$/, "");
    const after = lines.slice(endIdx).join("\n").replace(/^\n*/, "");
    const parts = [before, newBlock.trimEnd(), after].filter((p) => p.length > 0);
    content = parts.join("\n\n") + "\n";
  } else {
    const trimmed = content.trimEnd();
    content = trimmed ? `${trimmed}\n\n${newBlock}` : newBlock;
  }

  fs.writeFileSync(configPath, content, "utf-8");
}

/**
 * 为指定客户端写入 oasis-editor MCP 配置
 */
export function configureAiClient(
  id: SupportedClientId,
  spec: McpServerCommandSpec,
  env: ClientConfigEnv = {}
): ClientWriteResult {
  const meta = ALL_CLIENT_META.find((c) => c.id === id);
  const name = meta?.name || id;
  const configPath = getClientConfigPath(id, env);

  try {
    if (id === "codex") {
      // 优先写 config.toml（跨平台稳定且便于测试）；仅在未指定 custom homeDir 且文件不存在但 codex CLI 可用时也可直接写 config.toml
      upsertCodexTomlMcpConfig(configPath, spec);
    } else {
      upsertJsonMcpConfig(configPath, spec);
    }
    return {
      id,
      name,
      configPath,
      success: true,
      message: `已写入 ${configPath}`,
    };
  } catch (err: any) {
    return {
      id,
      name,
      configPath,
      success: false,
      message: err?.message || String(err),
    };
  }
}

/**
 * 构造托管运行时对应的 MCP 启动命令配置
 */
export function buildManagedMcpSpec(launcherPath: string): McpServerCommandSpec {
  return {
    command: "node",
    args: [launcherPath, "mcp"],
  };
}
