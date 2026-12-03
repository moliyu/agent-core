import fs from "node:fs";
import path from "node:path";
import { findChromeExecutable } from "../cdp/chrome-finder.js";
import { WorkspaceContext } from "../workspace/context.js";
import { detectAiClients } from "./client-config.js";
import { readWorkspaceTemplateVersion } from "./init.js";
import {
  compareSemver,
  fetchLatestNpmVersion,
  getCurrentPackageVersion,
  getManagedRuntimePaths,
  isRunningFromManagedRuntime,
  readManagedRuntimeState,
} from "../runtime/managed-runtime.js";

async function checkDebugPort(port: number): Promise<{ running: boolean; tabCount: number }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: controller.signal,
    });
    if (!resp.ok) return { running: false, tabCount: 0 };
    const list = (await resp.json()) as any[];
    const pages = Array.isArray(list) ? list.filter((x) => x?.type === "page") : [];
    return { running: true, tabCount: pages.length };
  } catch {
    return { running: false, tabCount: 0 };
  } finally {
    clearTimeout(timer);
  }
}

export async function runDoctor(options: { port?: number; registry?: string } = {}): Promise<void> {
  const currentVersion = getCurrentPackageVersion();
  const runtimePaths = getManagedRuntimePaths();
  const runtimeState = readManagedRuntimeState();
  const launcherExists = fs.existsSync(runtimePaths.launcherPath);
  const runningManaged = isRunningFromManagedRuntime();

  const workspace = WorkspaceContext.findAndLoad();
  const port = options.port ?? workspace.config.port;

  const [latestVersion, portStatus] = await Promise.all([
    fetchLatestNpmVersion({ registry: options.registry, timeoutMs: 3000 }),
    checkDebugPort(port),
  ]);

  const chromeProbe = findChromeExecutable();
  const clients = detectAiClients();
  const templateVer = workspace.isInitialized()
    ? readWorkspaceTemplateVersion(workspace.rootDir)
    : null;

  console.log(`\n🩺 Oasis Agent Core 环境体检\n`);

  // 1. Node & 版本
  const updateHint = latestVersion
    ? compareSemver(latestVersion, currentVersion) > 0
      ? `（发现新版 v${latestVersion}，可运行 npx -y @moliyu/agent-core@latest upgrade）`
      : "（已是最新）"
    : "（未能连接 npm 检查最新）";
  console.log(`1. 运行环境`);
  console.log(`   - Node.js: ${process.version}`);
  console.log(`   - 当前版本: v${currentVersion} ${updateHint}`);
  console.log(`   - 运行方式: ${runningManaged ? "私有托管运行时 (~/.oasis-agent-core)" : "外部/全局/npx 运行"}`);

  // 2. 托管运行时
  console.log(`\n2. 托管运行时 (${runtimePaths.baseDir})`);
  if (launcherExists && runtimeState?.currentVersion) {
    console.log(`   - 状态: ✅ 已安装 (当前指针: v${runtimeState.currentVersion})`);
    console.log(`   - 启动入口: ${runtimePaths.launcherPath}`);
    console.log(
      `   - 后台自动更新: ${runtimeState.autoUpdate === false ? "已关闭" : "已开启"}${
        runtimeState.lastCheckedAt ? ` (上次检查: ${runtimeState.lastCheckedAt})` : ""
      }`
    );
    if (runtimeState.lastUpdatedAt) {
      console.log(`   - 上次更新: ${runtimeState.lastUpdatedAt}`);
    }
  } else {
    console.log(`   - 状态: ⚠️ 尚未初始化（运行 npx -y @moliyu/agent-core@latest setup 一键安装）`);
  }

  // 3. 浏览器与调试端口
  console.log(`\n3. 浏览器与 CDP 调试端口 (${port})`);
  console.log(
    `   - 浏览器路径: ${chromeProbe ? `✅ ${chromeProbe.executablePath} (${chromeProbe.source})` : "❌ 未探测到 Chrome 或 Edge"}`
  );
  console.log(
    `   - 端口 ${port}: ${portStatus.running ? `✅ 运行中（共 ${portStatus.tabCount} 个页面标签）` : "⚪ 未启动（调用 launch_browser 时会自动拉起）"}`
  );

  // 4. 当前工作区
  console.log(`\n4. 当前工作区 (${workspace.rootDir})`);
  if (workspace.isInitialized()) {
    const tplStatus =
      templateVer && compareSemver(currentVersion, templateVer) <= 0
        ? `✅ v${templateVer} (已同步)`
        : `⚠️ ${templateVer ? `v${templateVer}` : "未记录"}（下次启动 MCP 或运行 agent-core update 将自动刷新）`;
    console.log(`   - 初始化状态: ✅ 已初始化 (${path.join(workspace.rootDir, "oasis.config.json")})`);
    console.log(`   - 模板版本: ${tplStatus}`);
    console.log(`   - editor.url: ${workspace.config.editor.url || "(未配置，首次进入 IDE 后自动记住)"}`);
    console.log(`   - preview.url: ${workspace.config.preview.url || "(未配置，首次挂载菜单后自动记住)"}`);
  } else {
    console.log(`   - 初始化状态: ⚠️ 当前目录未初始化（可运行 npx -y @moliyu/agent-core@latest setup）`);
  }

  // 5. AI 客户端 MCP 配置
  console.log(`\n5. AI 客户端 MCP 配置 (oasis-editor)`);
  for (const c of clients) {
    if (!c.detected && !c.configured) continue;
    const status = c.configured
      ? `✅ 已配置 (${c.currentCommand || c.configPath})`
      : `⚠️ 已检测到但未配置 (${c.configPath})`;
    console.log(`   - ${c.name}: ${status}`);
  }
  if (!clients.some((c) => c.detected || c.configured)) {
    console.log(`   - 未自动检测到支持的客户端，可运行 setup 手动勾选配置`);
  }
  console.log("");
}
