import fs from "node:fs";
import path from "node:path";
import * as p from "@clack/prompts";
import {
  buildManagedMcpSpec,
  configureAiClient,
  detectAiClients,
  SupportedClientId,
} from "./client-config.js";
import { runInit } from "./init.js";
import {
  getCurrentPackageVersion,
  installOrUpgradeManagedRuntime,
  readManagedRuntimeState,
} from "../runtime/managed-runtime.js";
import { findChromeExecutable } from "../cdp/chrome-finder.js";

export interface SetupOptions {
  targetDir?: string;
  editorUrl?: string;
  port?: number;
  urlMatch?: string;
  yes?: boolean;
  clients?: SupportedClientId[];
  registry?: string;
}

function isInteractiveTty(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

export async function runSetup(options: SetupOptions = {}): Promise<void> {
  const pkgVersion = getCurrentPackageVersion();
  const nonInteractive = Boolean(options.yes) || !isInteractiveTty();

  if (!nonInteractive) {
    p.intro(`Oasis Agent Core 一键配置向导 (v${pkgVersion})`);
  } else {
    console.log(`\n🚀 Oasis Agent Core 一键配置向导 (v${pkgVersion})`);
  }

  // 1. 安装或更新私有托管运行时 (~/.oasis-agent-core/)
  let launcherPath: string;
  let installedVersion = pkgVersion;

  if (!nonInteractive) {
    const s = p.spinner();
    s.start("正在准备本地托管运行时 (~/.oasis-agent-core/)...");
    try {
      const res = await installOrUpgradeManagedRuntime({
        registry: options.registry,
      });
      launcherPath = res.launcherPath;
      installedVersion = res.version;
      s.stop(
        res.changed
          ? `托管运行时已就绪: v${res.version} (${res.launcherPath})`
          : `托管运行时已是最新: v${res.version}`
      );
    } catch (err: any) {
      s.stop(`托管运行时安装失败: ${err?.message || err}`);
      p.cancel("请检查网络或 npm 镜像源后重试。");
      process.exit(1);
    }
  } else {
    console.log("[agent-core] 正在准备本地托管运行时 (~/.oasis-agent-core/)...");
    const res = await installOrUpgradeManagedRuntime({
      registry: options.registry,
    });
    launcherPath = res.launcherPath;
    installedVersion = res.version;
    console.log(`[agent-core] 托管运行时已就绪: v${res.version} (${res.launcherPath})`);
  }

  // 2. 确定工作区目录与可选 IDE 地址
  let targetDir = path.resolve(options.targetDir || process.cwd());
  let editorUrl = options.editorUrl?.trim() || "";

  if (!nonInteractive) {
    if (!options.targetDir) {
      const dirInput = await p.text({
        message: "请选择 Oasis 工作区目录（不存在将自动创建）",
        initialValue: targetDir,
        validate: (val) => (!val?.trim() ? "工作区目录不能为空" : undefined),
      });
      if (p.isCancel(dirInput)) {
        p.cancel("已取消配置。");
        process.exit(0);
      }
      targetDir = path.resolve(String(dirInput).trim());
    }

    const existingConfigPath = path.join(targetDir, "oasis.config.json");
    if (!fs.existsSync(existingConfigPath) && !options.editorUrl) {
      const urlInput = await p.text({
        message: "Oasis IDE 地址（可选，直接回车跳过，后续打开浏览器后也会自动记住）",
        placeholder: "例如: https://ide.example.com/",
        defaultValue: "",
      });
      if (p.isCancel(urlInput)) {
        p.cancel("已取消配置。");
        process.exit(0);
      }
      editorUrl = String(urlInput || "").trim();
    }
  }

  const alreadyInitialized = fs.existsSync(path.join(targetDir, "oasis.config.json"));
  runInit({
    targetDir,
    port: options.port,
    urlMatch: options.urlMatch,
    editorUrl: editorUrl || undefined,
    overwriteAssets: alreadyInitialized,
    silent: true,
  });

  if (!nonInteractive) {
    p.log.success(
      alreadyInitialized
        ? `已刷新工作区规范与 Skills（已保留 oasis.config.json）: ${targetDir}`
        : `已初始化工作区: ${targetDir}`
    );
  } else {
    console.log(
      alreadyInitialized
        ? `[agent-core] 已刷新工作区规范与 Skills（已保留 oasis.config.json）: ${targetDir}`
        : `[agent-core] 已初始化工作区: ${targetDir}`
    );
  }

  // 3. 探测本机 AI 客户端并由用户勾选需要写入 MCP 的客户端
  const clients = detectAiClients();
  let selectedClientIds: SupportedClientId[] = [];

  if (options.clients && options.clients.length > 0) {
    selectedClientIds = options.clients;
  } else if (!nonInteractive) {
    const detectedIds = clients.filter((c) => c.detected).map((c) => c.id);
    const chosen = await p.multiselect({
      message: "请勾选要写入 oasis-editor MCP 配置的 AI 客户端（空格勾选，a 全选，回车确认）",
      options: clients.map((c) => ({
        value: c.id,
        label: c.name,
        hint: c.detected
          ? c.configured
            ? "已检测到 · 已配置，勾选将更新为托管运行时"
            : "已检测到 · 未配置"
          : "未检测到，仍可手动勾选写入",
      })),
      initialValues: detectedIds,
      required: false,
    });
    if (p.isCancel(chosen)) {
      p.cancel("已取消写入客户端配置（托管运行时与工作区已就绪）。");
      process.exit(0);
    }
    selectedClientIds = (chosen as SupportedClientId[]) || [];
  } else {
    selectedClientIds = clients.filter((c) => c.detected).map((c) => c.id);
  }

  const mcpSpec = buildManagedMcpSpec(launcherPath);
  const configuredNames: string[] = [];

  if (selectedClientIds.length > 0) {
    for (const clientId of selectedClientIds) {
      const res = configureAiClient(clientId, mcpSpec);
      if (res.success) {
        configuredNames.push(res.name);
        if (!nonInteractive) {
          p.log.success(`${res.name}: ${res.message}`);
        } else {
          console.log(`[agent-core] ✅ ${res.name}: ${res.message}`);
        }
      } else {
        if (!nonInteractive) {
          p.log.warn(`${res.name}: 写入失败 (${res.message})`);
        } else {
          console.warn(`[agent-core] ⚠️ ${res.name}: 写入失败 (${res.message})`);
        }
      }
    }
  } else {
    const manualSnippet = JSON.stringify(
      { mcpServers: { "oasis-editor": mcpSpec } },
      null,
      2
    );
    if (!nonInteractive) {
      p.note(manualSnippet, "未勾选任何客户端，可随时手动粘贴以下 MCP 配置");
    } else {
      console.log("[agent-core] 未检测到支持的 AI 客户端，可手动配置以下 MCP:\n" + manualSnippet);
    }
  }

  // 4. 浏览器环境快速预检
  const chromeProbe = findChromeExecutable();
  const state = readManagedRuntimeState();
  const autoUpdateLabel = state?.autoUpdate === false ? "已关闭" : "已开启（后台静默更新，重启生效）";

  const summaryLines = [
    `运行时版本: v${installedVersion}（免全局安装 · 自动更新: ${autoUpdateLabel}）`,
    `工作区目录: ${targetDir}`,
    `已配置客户端: ${configuredNames.length > 0 ? configuredNames.join("、") : "无（手动配置）"}`,
    `调试浏览器: ${chromeProbe ? `✅ ${chromeProbe.executablePath}` : "⚠️ 未自动探测到 Chrome/Edge，请确认已安装"}`,
    "",
    "接下来：",
    `1. 重启已配置的 AI 客户端，并打开工作区目录 ${targetDir}`,
    "2. 直接发送自然语言需求（或输入 $start），AI 会自动启动调试浏览器并开始搭页面",
  ];

  if (!nonInteractive) {
    p.note(summaryLines.join("\n"), "配置完成");
    p.outro("祝使用愉快！遇到环境问题可随时运行 npx -y @moliyu/agent-core doctor 体检。");
  } else {
    console.log("\n" + summaryLines.join("\n") + "\n");
  }
}
