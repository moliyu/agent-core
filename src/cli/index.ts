import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runInit, runUpdate, syncWorkspaceTemplatesIfNeeded } from "./init.js";
import { runSetup } from "./setup.js";
import { runDoctor } from "./doctor.js";
import { SupportedClientId, ALL_CLIENT_META } from "./client-config.js";
import {
  getCurrentPackageVersion,
  installOrUpgradeManagedRuntime,
} from "../runtime/managed-runtime.js";
import { ChromeLauncher } from "../cdp/chrome-launcher.js";
import { WorkspaceContext } from "../workspace/context.js";
import { startMcpServer } from "../mcp/server.js";
import { runStudioCommand } from "./studio.js";

export function parseFlagValue(argv: string[], flagName: string): string | undefined {
  const prefix = `${flagName}=`;
  for (let i = 0; i < argv.length; i++) {
    const item = argv[i];
    if (item.startsWith(prefix)) {
      return item.slice(prefix.length);
    }
    if (item === flagName && i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
      return argv[i + 1];
    }
  }
  return undefined;
}

export async function runCli(argv: string[]): Promise<void> {
  const command = argv[2] || "mcp";

  // 参数解析辅助（同时兼容 --flag=val 与 --flag val）
  const getArgValue = (prefix: string): string | undefined => {
    const flagName = prefix.endsWith("=") ? prefix.slice(0, -1) : prefix;
    return parseFlagValue(argv, flagName);
  };

  const portVal = getArgValue("--port=");
  const port = portVal ? parseInt(portVal, 10) : undefined;
  const urlMatch = getArgValue("--url=");
  const registry = getArgValue("--registry=");

  if (command === "setup") {
    const targetDir = getArgValue("--dir=");
    const editorUrl = getArgValue("--editor-url=");
    const yes = argv.includes("--yes") || argv.includes("-y");
    const clientsRaw = getArgValue("--clients=");
    const validIds = new Set(ALL_CLIENT_META.map((c) => c.id));
    const clients = clientsRaw
      ? (clientsRaw
          .split(",")
          .map((s) => s.trim().toLowerCase())
          .filter((s): s is SupportedClientId => validIds.has(s as SupportedClientId)))
      : undefined;

    await runSetup({
      targetDir,
      editorUrl,
      port,
      urlMatch,
      yes,
      clients,
      registry,
    });
    return;
  }

  if (command === "upgrade") {
    try {
      const targetVersion = getArgValue("--version=");
      console.log(`[agent-core] 正在检查并升级托管运行时 (~/.oasis-agent-core/)...`);
      const res = await installOrUpgradeManagedRuntime({
        targetVersion,
        registry,
      });
      if (res.changed) {
        console.log(
          `[agent-core] ✅ 托管运行时已升级: v${res.previousVersion || "none"} -> v${res.version}`
        );
      } else {
        console.log(`[agent-core] ✅ 托管运行时已是最新版本: v${res.version}`);
      }

      const workspace = WorkspaceContext.findAndLoad();
      if (workspace.isInitialized()) {
        const synced = syncWorkspaceTemplatesIfNeeded(workspace.rootDir, res.version);
        if (synced.synced) {
          console.log(
            `[agent-core] ✅ 已同步当前工作区规范与 Skills 至 v${synced.toVersion}（保留 oasis.config.json）`
          );
        }
      }
      console.log(`[agent-core] 请重启 AI 客户端以加载最新 MCP 进程。`);
    } catch (err: any) {
      console.error(`[agent-core] 升级失败: ${err?.message || err}`);
      process.exit(1);
    }
    return;
  }

  if (command === "doctor") {
    await runDoctor({ port, registry });
    return;
  }

  if (command === "--version" || command === "-v" || command === "version") {
    console.log(getCurrentPackageVersion());
    return;
  }

  if (command === "init") {
    const extraArg = argv[3] && !argv[3].startsWith("--") ? argv[3] : undefined;
    if (extraArg) {
      console.error(
        `[agent-core] init 仅在当前工作目录初始化，不支持创建子目录 "${extraArg}"。请先 cd 到目标目录后再执行 agent-core init。`
      );
      process.exit(1);
    }
    const isUpdateFlag = argv.includes("--update") || argv.includes("-u");
    if (isUpdateFlag) {
      runUpdate();
    } else {
      runInit({ port, urlMatch });
    }
    return;
  }

  if (command === "update") {
    try {
      runUpdate();
    } catch (err: any) {
      console.error(`[agent-core] ${err?.message || err}`);
      process.exit(1);
    }
    return;
  }

  if (command === "launch-chrome") {
    const workspace = WorkspaceContext.findAndLoad();
    const effectivePort = port ?? workspace.config.port;
    const userDataDir = workspace.getUserDataDir();

    console.log(`[agent-core] 正在启动独立调试 Chrome (端口: ${effectivePort}, Profile: ${userDataDir})...`);
    const status = await ChromeLauncher.ensureRunning({
      port: effectivePort,
      userDataDir,
    });

    if (status.alreadyRunning) {
      console.log(`[agent-core] 独立 Chrome 实例已在运行中 (端口: ${effectivePort})。`);
    } else {
      console.log(`[agent-core] 独立 Chrome 启动成功！请在浏览器中打开 Oasis 编辑器页面。`);
    }
    return;
  }

  if (command === "studio") {
    const host = getArgValue("--host=");
    const ideUrl = getArgValue("--ide-url=");
    const appUrl = getArgValue("--app-url=");
    const idePortVal = getArgValue("--ide-port=");
    const appPortVal = getArgValue("--app-port=");
    const workspaceDir = getArgValue("--cwd=") ?? getArgValue("--dir=");
    const noOpen = argv.includes("--no-open");

    await runStudioCommand({
      host,
      port: port ?? 3800,
      idePort: idePortVal ? parseInt(idePortVal, 10) : undefined,
      appPort: appPortVal ? parseInt(appPortVal, 10) : undefined,
      ideUrl,
      appUrl,
      noOpen,
      workspaceDir,
    });
    return;
  }

  if (command === "mcp" || command === "start") {
    const workspace = WorkspaceContext.findAndLoad();
    const effectivePort = port ?? workspace.config.port;
    const effectiveMatch = urlMatch ?? workspace.config.urlMatch;

    await startMcpServer({
      port: effectivePort,
      urlMatch: effectiveMatch,
    });
    return;
  }

  if (command === "--help" || command === "-h" || command === "help") {
    console.log(`
Oasis Agent Core - Universal UI Editor Bridge & MCP Server

使用方式:
  agent-core <command> [options]

常用命令:
  setup             一键交互式配置向导（免全局安装：装托管运行时 + 初始化工作区 + 勾选写入客户端 MCP）
  upgrade           立即将本机托管运行时升级到最新版本，并同步当前工作区模板
  doctor            一键体检（Node、托管运行时版本、Chrome/9222、工作区与客户端 MCP 状态）
  init              在当前工作目录初始化工作区（生成 oasis.config.json, tsconfig.json 与组件规范目录）
  update            刷新当前工作区的内置规范与 Skills（AGENTS.md/.agents/skills/.trae/components），保留 oasis.config.json
  launch-chrome     拉起独立免弹窗调试 Chrome (指定用户 Profile，免除频繁登录)
  mcp               以当前工作区为上下文，启动标准 MCP (Model Context Protocol) 服务
  studio            启动本地一体化 Web 工作台（免 CDP 调试端口，内嵌 IDE/App 视图 + Codex/Claude Code/Agy/Pi 多引擎对话流）

通用选项:
  --port=<number>       指定端口 (mcp/chrome 默认 9222；studio 默认 3800)
  --host=<ip>           (studio) 指定监听地址 (默认 127.0.0.1，支持 0.0.0.0)
  --cwd=<dir>           (studio) 指定工作区目录（默认 ~/.oasis-studio/workspace；相对路径按当前目录解析）
  --ide-url=<url>       (studio) 指定内嵌 Oasis IDE 目标地址
  --app-url=<url>       (studio) 指定内嵌业务 App / 管理端目标地址
  --no-open             (studio) 启动后不自动打开系统浏览器
  --url=<string>        指定匹配的目标 Tab URL 关键字 (默认: "oasis")
  --dir=<path>          (setup) 指定目标工作区目录
  --editor-url=<url>    (setup) 指定 Oasis IDE 地址
  --clients=<list>      (setup) 非交互指定客户端，逗号分隔 (trae,trae-cn,codex,cursor,claude-code,windsurf,pi)
  --yes, -y             (setup) 非交互一键完成
  --registry=<url>      自定义 npm 镜像源地址
`);
    return;
  }

  console.error(`未知命令: "${command}"。请使用 --help 查看支持的命令。`);
  process.exit(1);
}

function resolveRealPathSafe(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

const isDirectExecution =
  Boolean(process.argv[1]) &&
  resolveRealPathSafe(process.argv[1]) === resolveRealPathSafe(fileURLToPath(import.meta.url));
if (isDirectExecution) {
  runCli(process.argv).catch((err) => {
    console.error("[agent-core 致命错误]:", err);
    process.exit(1);
  });
}
