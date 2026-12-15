import { spawn } from "node:child_process";
import { StudioServer } from "../studio/server.js";

export interface RunStudioOptions {
  host?: string;
  port?: number;
  idePort?: number;
  appPort?: number;
  ideUrl?: string;
  appUrl?: string;
  noOpen?: boolean;
  workspaceDir?: string;
}

function openSystemBrowser(url: string): void {
  try {
    if (process.platform === "darwin") {
      spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    } else if (process.platform === "win32") {
      spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
    } else {
      spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
    }
  } catch {
    // 忽略自动打开浏览器失败，用户可手动访问打印的 URL
  }
}

export async function runStudioCommand(options: RunStudioOptions = {}): Promise<StudioServer> {
  const server = new StudioServer({
    host: options.host || "127.0.0.1",
    port: options.port ?? 3800,
    idePort: options.idePort,
    appPort: options.appPort,
    ideUrl: options.ideUrl,
    appUrl: options.appUrl,
    workspaceDir: options.workspaceDir,
  });

  const info = await server.start();
  console.log("");
  console.log("🚀 Oasis Studio 本地工作台已启动");
  console.log(`   工作台地址: ${info.studioUrl} (listen ${info.host}:${info.port})`);
  console.log(`   工作区目录: ${info.workspaceDir}`);
  console.log(`   环境配置:   ${info.envStorePath}`);
  console.log(`   IDE 反向代理: ${info.ideProxyUrl}${options.ideUrl ? ` -> ${options.ideUrl}` : " (等待在顶部栏配置)"}`);
  console.log(`   App 反向代理: ${info.appProxyUrl}${options.appUrl ? ` -> ${options.appUrl}` : " (等待在顶部栏配置)"}`);
  console.log(`   内置 MCP:     ${info.mcpUrl} (Bearer Token 自动注入 CLI)`);
  console.log("   按 Ctrl+C 停止服务。");
  console.log("");

  if (!options.noOpen) {
    openSystemBrowser(info.studioUrl);
  }

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[agent-core studio] 收到 ${signal}，正在关闭服务与清理子进程...`);
    await server.stop();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  return server;
}
