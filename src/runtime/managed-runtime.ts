import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export const PACKAGE_NAME = "@moliyu/agent-core";
export const MANAGED_RUNTIME_DIR_NAME = ".oasis-agent-core";
export const DEFAULT_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000; // 12h
export const DEFAULT_LOCK_TTL_MS = 10 * 60 * 1000; // 10m
export const DEFAULT_REGISTRY = "https://registry.npmjs.org";

export interface ManagedRuntimeState {
  currentVersion: string;
  previousVersion?: string;
  autoUpdate?: boolean;
  lastCheckedAt?: string;
  lastUpdatedAt?: string;
  /** 后台静默更新完成、等待下次重启客户端后通知用户的版本 */
  pendingNoticeFromVersion?: string;
  pendingNoticeToVersion?: string;
}

export interface ManagedRuntimePaths {
  baseDir: string;
  releasesDir: string;
  launcherPath: string;
  statePath: string;
  lockPath: string;
}

export interface InstallManagedRuntimeOptions {
  baseDir?: string;
  targetVersion?: string;
  registry?: string;
  /** 仅用于测试或离线安装：直接指定已打包的包目录或 tgz 路径，跳过 npm registry 查询 */
  packageSpec?: string;
  /** 是否标记为“后台待生效更新” */
  isBackgroundUpdate?: boolean;
  /** 安装完成后需要保留的正在运行版本号（防清理误删） */
  keepRunningVersion?: string;
}

export interface InstallManagedRuntimeResult {
  version: string;
  previousVersion?: string;
  changed: boolean;
  launcherPath: string;
  releaseDir: string;
}

export interface BackgroundAutoUpdateOptions {
  baseDir?: string;
  registry?: string;
  checkIntervalMs?: number;
  /** 强制允许即使不在托管目录运行（主要用于单元测试） */
  allowNonManaged?: boolean;
  /** 仅用于测试：注入版本获取函数 */
  fetchLatestVersion?: () => Promise<string | null>;
  /** 仅用于测试：注入安装函数 */
  installVersion?: (version: string) => Promise<InstallManagedRuntimeResult>;
  /** 后台下载完成、待重启生效时的回调 */
  onUpdateReady?: (info: { fromVersion: string; toVersion: string }) => void;
  /** 仅提示不自动下载模式（autoUpdate === false）发现新版本时的回调 */
  onUpdateAvailable?: (info: { fromVersion: string; toVersion: string }) => void;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let cachedPkgVersion: string | null = null;

/**
 * 读取当前正在运行的 @moliyu/agent-core 的真实版本号
 */
export function getCurrentPackageVersion(): string {
  if (cachedPkgVersion) return cachedPkgVersion;
  const candidates = [
    path.resolve(__dirname, "../../package.json"),
    path.resolve(__dirname, "../../../package.json"),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        const pkg = JSON.parse(fs.readFileSync(candidate, "utf-8"));
        if (typeof pkg?.version === "string" && pkg.version.trim()) {
          const v: string = pkg.version.trim();
          cachedPkgVersion = v;
          return v;
        }
      }
    } catch {
      // ignore
    }
  }
  return "0.0.0";
}

/**
 * 语义化版本比较：a > b 返回 1，a < b 返回 -1，相等返回 0
 */
export function compareSemver(a: string, b: string): number {
  const parse = (v: string) => {
    const clean = v.trim().replace(/^v/i, "").split("-")[0];
    const parts = clean.split(".").map((p) => parseInt(p, 10) || 0);
    return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
  };
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

export function getManagedRuntimePaths(baseDir?: string): ManagedRuntimePaths {
  const root = path.resolve(baseDir || path.join(os.homedir(), MANAGED_RUNTIME_DIR_NAME));
  return {
    baseDir: root,
    releasesDir: path.join(root, "releases"),
    launcherPath: path.join(root, "launcher.mjs"),
    statePath: path.join(root, "state.json"),
    lockPath: path.join(root, "update.lock"),
  };
}

export function getReleaseEntryPath(baseDir: string, version: string): string {
  const paths = getManagedRuntimePaths(baseDir);
  return path.join(
    paths.releasesDir,
    version,
    "node_modules",
    "@moliyu",
    "agent-core",
    "dist",
    "bin.js"
  );
}

/**
 * 判断当前进程是否是从 ~/.oasis-agent-core 私有托管目录启动的
 */
export function isRunningFromManagedRuntime(baseDir?: string): boolean {
  const paths = getManagedRuntimePaths(baseDir);
  const currentFile = path.resolve(__filename);
  const rel = path.relative(paths.releasesDir, currentFile);
  return Boolean(rel && !rel.startsWith("..") && !path.isAbsolute(rel));
}

export function readManagedRuntimeState(baseDir?: string): ManagedRuntimeState | null {
  const paths = getManagedRuntimePaths(baseDir);
  try {
    if (!fs.existsSync(paths.statePath)) return null;
    const raw = JSON.parse(fs.readFileSync(paths.statePath, "utf-8"));
    if (raw && typeof raw === "object") {
      return raw as ManagedRuntimeState;
    }
  } catch {
    // ignore corrupt state
  }
  return null;
}

export function writeManagedRuntimeState(state: ManagedRuntimeState, baseDir?: string): void {
  const paths = getManagedRuntimePaths(baseDir);
  fs.mkdirSync(paths.baseDir, { recursive: true });
  const tmpPath = `${paths.statePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), "utf-8");
  fs.renameSync(tmpPath, paths.statePath);
}

/**
 * 生成跨平台薄引导脚本 ~/.oasis-agent-core/launcher.mjs
 * 客户端 MCP 永远指向此固定文件，实际执行版本由 state.json 原子指针决定。
 */
export function writeLauncherScript(baseDir?: string): string {
  const paths = getManagedRuntimePaths(baseDir);
  fs.mkdirSync(paths.baseDir, { recursive: true });

  const launcherContent = `#!/usr/bin/env node
// Auto-generated by @moliyu/agent-core managed runtime. Do not edit manually.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const statePath = path.join(__dirname, "state.json");
const releasesDir = path.join(__dirname, "releases");

function resolveEntryForVersion(version) {
  if (!version) return null;
  const entry = path.join(
    releasesDir,
    version,
    "node_modules",
    "@moliyu",
    "agent-core",
    "dist",
    "bin.js"
  );
  return fs.existsSync(entry) ? entry : null;
}

let entry = null;
try {
  if (fs.existsSync(statePath)) {
    const state = JSON.parse(fs.readFileSync(statePath, "utf-8"));
    entry = resolveEntryForVersion(state?.currentVersion) || resolveEntryForVersion(state?.previousVersion);
  }
} catch {
  // fallback to directory scan
}

if (!entry && fs.existsSync(releasesDir)) {
  const dirs = fs.readdirSync(releasesDir).filter((d) => !d.startsWith(".")).sort().reverse();
  for (const d of dirs) {
    const candidate = resolveEntryForVersion(d);
    if (candidate) {
      entry = candidate;
      break;
    }
  }
}

if (!entry) {
  console.error("[oasis-agent-core] 未找到托管运行时文件，请重新运行: npx -y @moliyu/agent-core@latest setup");
  process.exit(1);
}

await import(pathToFileURL(entry).href);
`;

  const tmpPath = `${paths.launcherPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, launcherContent, { encoding: "utf-8", mode: 0o755 });
  fs.renameSync(tmpPath, paths.launcherPath);
  return paths.launcherPath;
}

/**
 * 查询 npm registry 获取最新版本号（默认 5 秒超时，失败返回 null）
 */
export async function fetchLatestNpmVersion(
  options: { registry?: string; timeoutMs?: number } = {}
): Promise<string | null> {
  const registry = (
    options.registry ||
    process.env.npm_config_registry ||
    DEFAULT_REGISTRY
  ).replace(/\/+$/, "");
  const timeoutMs = options.timeoutMs ?? 5000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`${registry}/${encodeURIComponent(PACKAGE_NAME)}/latest`, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as { version?: unknown };
    return typeof data?.version === "string" && data.version.trim() ? data.version.trim() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function acquireUpdateLock(lockPath: string, ttlMs = DEFAULT_LOCK_TTL_MS): boolean {
  try {
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    if (fs.existsSync(lockPath)) {
      const stat = fs.statSync(lockPath);
      if (Date.now() - stat.mtimeMs < ttlMs) {
        return false;
      }
      fs.rmSync(lockPath, { force: true });
    }
    fs.writeFileSync(
      lockPath,
      JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }),
      { flag: "wx" }
    );
    return true;
  } catch {
    return false;
  }
}

function releaseUpdateLock(lockPath: string): void {
  try {
    fs.rmSync(lockPath, { force: true });
  } catch {
    // ignore
  }
}

function runNpmInstall(
  cwd: string,
  spec: string,
  registry?: string
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
    const args = [
      "install",
      "--no-audit",
      "--no-fund",
      "--omit=dev",
      "--prefer-online",
      spec,
    ];
    if (registry) {
      args.push(`--registry=${registry}`);
    }
    const child = spawn(npmCmd, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      shell: process.platform === "win32",
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error(`npm install 失败 (exit ${code}): ${(stderr || stdout).trim().slice(-400)}`));
      }
    });
  });
}

function cleanupOldReleases(
  releasesDir: string,
  keepVersions: Set<string>
): void {
  try {
    if (!fs.existsSync(releasesDir)) return;
    const entries = fs
      .readdirSync(releasesDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith("."))
      .map((e) => e.name)
      .sort((a, b) => compareSemver(b, a));

    // 保留所有明确指定的版本，加上最多 2 个最新版本
    const retained = new Set<string>(keepVersions);
    for (const v of entries) {
      if (retained.size >= Math.max(2, keepVersions.size)) break;
      retained.add(v);
    }

    for (const v of entries) {
      if (!retained.has(v)) {
        fs.rmSync(path.join(releasesDir, v), { recursive: true, force: true });
      }
    }
  } catch {
    // ignore cleanup failure
  }
}

/**
 * 安装或升级私有托管运行时到 ~/.oasis-agent-core/releases/<version>/，并原子更新指针与 launcher.mjs
 */
export async function installOrUpgradeManagedRuntime(
  options: InstallManagedRuntimeOptions = {}
): Promise<InstallManagedRuntimeResult> {
  const paths = getManagedRuntimePaths(options.baseDir);
  fs.mkdirSync(paths.releasesDir, { recursive: true });

  if (!acquireUpdateLock(paths.lockPath)) {
    throw new Error("另一个更新进程正在运行中，请稍后再试。");
  }

  try {
    const existingState = readManagedRuntimeState(paths.baseDir);
    const previousVersion = existingState?.currentVersion;

    let targetVersion = options.targetVersion?.trim();
    if (!targetVersion && !options.packageSpec) {
      targetVersion =
        (await fetchLatestNpmVersion({ registry: options.registry })) ||
        getCurrentPackageVersion();
    }

    const spec =
      options.packageSpec || `${PACKAGE_NAME}@${targetVersion || "latest"}`;

    // 若目标版本已完整存在于 releases/<version> 且不是自定义 packageSpec，直接复用并切换指针
    if (
      targetVersion &&
      !options.packageSpec &&
      fs.existsSync(getReleaseEntryPath(paths.baseDir, targetVersion))
    ) {
      const launcherPath = writeLauncherScript(paths.baseDir);
      const changed = previousVersion !== targetVersion;
      const nowIso = new Date().toISOString();
      writeManagedRuntimeState(
        {
          ...(existingState || {}),
          currentVersion: targetVersion,
          previousVersion: changed ? previousVersion : existingState?.previousVersion,
          autoUpdate: existingState?.autoUpdate ?? true,
          lastCheckedAt: nowIso,
          lastUpdatedAt: changed ? nowIso : existingState?.lastUpdatedAt || nowIso,
          ...(options.isBackgroundUpdate && changed
            ? {
                pendingNoticeFromVersion: previousVersion,
                pendingNoticeToVersion: targetVersion,
              }
            : {}),
        },
        paths.baseDir
      );
      return {
        version: targetVersion,
        previousVersion,
        changed,
        launcherPath,
        releaseDir: path.join(paths.releasesDir, targetVersion),
      };
    }

    // 先在临时 staging 目录完成安装，成功后原子重命名到 releases/<installedVersion>
    const stagingDir = path.join(paths.releasesDir, `.staging-${process.pid}-${Date.now()}`);
    fs.mkdirSync(stagingDir, { recursive: true });
    try {
      fs.writeFileSync(
        path.join(stagingDir, "package.json"),
        JSON.stringify({ name: "oasis-agent-core-runtime", private: true }, null, 2),
        "utf-8"
      );

      await runNpmInstall(stagingDir, spec, options.registry);

      const installedPkgJsonPath = path.join(
        stagingDir,
        "node_modules",
        "@moliyu",
        "agent-core",
        "package.json"
      );
      const installedBinPath = path.join(
        stagingDir,
        "node_modules",
        "@moliyu",
        "agent-core",
        "dist",
        "bin.js"
      );
      if (!fs.existsSync(installedPkgJsonPath) || !fs.existsSync(installedBinPath)) {
        throw new Error("安装完成但未找到 @moliyu/agent-core/dist/bin.js");
      }

      const installedPkg = JSON.parse(fs.readFileSync(installedPkgJsonPath, "utf-8"));
      const installedVersion = String(installedPkg.version || targetVersion || getCurrentPackageVersion()).trim();
      const finalReleaseDir = path.join(paths.releasesDir, installedVersion);

      if (fs.existsSync(finalReleaseDir)) {
        fs.rmSync(stagingDir, { recursive: true, force: true });
      } else {
        fs.renameSync(stagingDir, finalReleaseDir);
      }

      const launcherPath = writeLauncherScript(paths.baseDir);
      const changed = previousVersion !== installedVersion;
      const nowIso = new Date().toISOString();

      writeManagedRuntimeState(
        {
          ...(existingState || {}),
          currentVersion: installedVersion,
          previousVersion: changed ? previousVersion : existingState?.previousVersion,
          autoUpdate: existingState?.autoUpdate ?? true,
          lastCheckedAt: nowIso,
          lastUpdatedAt: nowIso,
          ...(options.isBackgroundUpdate && changed
            ? {
                pendingNoticeFromVersion: previousVersion,
                pendingNoticeToVersion: installedVersion,
              }
            : {}),
        },
        paths.baseDir
      );

      const keep = new Set<string>([installedVersion]);
      if (previousVersion) keep.add(previousVersion);
      if (options.keepRunningVersion) keep.add(options.keepRunningVersion);
      cleanupOldReleases(paths.releasesDir, keep);

      return {
        version: installedVersion,
        previousVersion,
        changed,
        launcherPath,
        releaseDir: finalReleaseDir,
      };
    } catch (err) {
      try {
        fs.rmSync(stagingDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
      throw err;
    }
  } finally {
    releaseUpdateLock(paths.lockPath);
  }
}

/**
 * MCP 启动后在后台静默检查更新（非阻塞、12h 节流、仅托管运行时触发、失败静默降级）。
 */
export function scheduleBackgroundAutoUpdate(
  options: BackgroundAutoUpdateOptions = {}
): Promise<void> {
  const paths = getManagedRuntimePaths(options.baseDir);

  if (!options.allowNonManaged && !isRunningFromManagedRuntime(paths.baseDir)) {
    return Promise.resolve();
  }

  const envDisabled =
    process.env.OASIS_AUTO_UPDATE === "false" || process.env.OASIS_AUTO_UPDATE === "0";
  const currentVersion = getCurrentPackageVersion();
  const state = readManagedRuntimeState(paths.baseDir);
  const autoUpdateEnabled = !envDisabled && state?.autoUpdate !== false;
  const checkIntervalMs = options.checkIntervalMs ?? DEFAULT_CHECK_INTERVAL_MS;

  if (state?.lastCheckedAt) {
    const lastMs = Date.parse(state.lastCheckedAt);
    if (!Number.isNaN(lastMs) && Date.now() - lastMs < checkIntervalMs) {
      return Promise.resolve();
    }
  }

  return (async () => {
    try {
      const latest = options.fetchLatestVersion
        ? await options.fetchLatestVersion()
        : await fetchLatestNpmVersion({ registry: options.registry, timeoutMs: 5000 });

      // 记录本次检查时间
      const refreshedState = readManagedRuntimeState(paths.baseDir);
      if (refreshedState) {
        writeManagedRuntimeState(
          {
            ...refreshedState,
            lastCheckedAt: new Date().toISOString(),
          },
          paths.baseDir
        );
      }

      if (!latest || compareSemver(latest, currentVersion) <= 0) {
        return;
      }

      if (!autoUpdateEnabled) {
        options.onUpdateAvailable?.({ fromVersion: currentVersion, toVersion: latest });
        return;
      }

      const installRes = options.installVersion
        ? await options.installVersion(latest)
        : await installOrUpgradeManagedRuntime({
            baseDir: paths.baseDir,
            targetVersion: latest,
            registry: options.registry,
            isBackgroundUpdate: true,
            keepRunningVersion: currentVersion,
          });

      if (installRes.changed || compareSemver(installRes.version, currentVersion) > 0) {
        options.onUpdateReady?.({
          fromVersion: currentVersion,
          toVersion: installRes.version,
        });
      }
    } catch {
      // 后台检查/更新失败绝不影响正常 MCP 运行
    }
  })();
}
