import {
  execFile,
  spawn,
  type ChildProcess,
  type ChildProcessByStdio,
  type ExecFileOptions,
  type SpawnOptions,
  type SpawnOptionsWithStdioTuple,
  type StdioNull,
  type StdioPipe,
} from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const WINDOWS_EXT_PRIORITY: Record<string, number> = {
  ".exe": 0,
  ".com": 1,
  ".cmd": 2,
  ".bat": 3,
};

const DEFAULT_WINDOWS_PATHEXT = [".exe", ".com", ".cmd", ".bat"];

function isWindowsPath(filePath: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(filePath) || filePath.includes("\\");
}

function isPathLike(binary: string): boolean {
  return binary.includes("/") || binary.includes("\\") || /^[A-Za-z]:/.test(binary);
}

function getLowerExtension(filePath: string): string {
  const ext = isWindowsPath(filePath)
    ? path.win32.extname(filePath)
    : path.extname(filePath);
  return ext.toLowerCase();
}

function getWindowsExtensionRank(filePath: string): number {
  const ext = getLowerExtension(filePath);
  if (!ext) return 5;
  if (ext in WINDOWS_EXT_PRIORITY) {
    return WINDOWS_EXT_PRIORITY[ext];
  }
  return 4;
}

function getEnvCaseInsensitive(
  env: NodeJS.ProcessEnv | undefined,
  key: string
): string | undefined {
  if (!env) return undefined;
  if (env[key] !== undefined) return env[key];
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === lower && v !== undefined) {
      return v;
    }
  }
  return undefined;
}

function defaultFileExists(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function resolveRelativeToCmdDir(cmdFilePath: string, rawTarget: string): string {
  const cleaned = rawTarget.trim().replace(/^"(.*)"$/, "$1");
  const useWin32 = isWindowsPath(cmdFilePath);
  const pathMod = useWin32 ? path.win32 : path;
  const cmdDir = pathMod.dirname(cmdFilePath);

  const dp0Match = cleaned.match(/^(?:%~dp0|%dp0%)(.*)$/i);
  if (dp0Match) {
    const rest = dp0Match[1].replace(/^[\\/]+/, "");
    const normalizedRest = useWin32 ? rest : rest.replace(/\\/g, "/");
    return pathMod.resolve(cmdDir, normalizedRest);
  }

  if (useWin32) {
    return path.win32.isAbsolute(cleaned)
      ? path.win32.normalize(cleaned)
      : path.win32.resolve(cmdDir, cleaned);
  }

  const normalized = cleaned.replace(/\\/g, "/");
  return path.isAbsolute(normalized)
    ? path.normalize(normalized)
    : path.resolve(cmdDir, normalized);
}

/**
 * 从 Windows `where` 返回的多个候选路径中按可执行优先级挑选最佳路径：
 * `.exe` > `.com` > `.cmd` > `.bat` > 其他后缀 > 无后缀（避开 npm 同目录 POSIX shell shim）。
 */
export function pickBestWindowsBinaryPath(candidates: string[]): string | undefined {
  const cleaned = candidates
    .map((c) => c.trim())
    .filter((c) => c.length > 0);
  if (cleaned.length === 0) return undefined;

  let best = cleaned[0];
  let bestRank = getWindowsExtensionRank(best);
  for (let i = 1; i < cleaned.length; i++) {
    const candidate = cleaned[i];
    const rank = getWindowsExtensionRank(candidate);
    if (rank < bestRank) {
      best = candidate;
      bestRank = rank;
    }
  }
  return best;
}

export interface ParseNpmCmdShimOptions {
  readFile?: (filePath: string) => string;
  exists?: (filePath: string) => boolean;
  nodeExecPath?: string;
}

export interface ParsedCmdShim {
  command: string;
  prefixArgs: string[];
}

/**
 * 解析 npm / pnpm / yarn / mise 等在 Windows 上生成的 `.cmd` shim：
 * - 若指向 Node JS 入口脚本（`.js`/`.mjs`/`.cjs`），返回 `{ command: process.execPath, prefixArgs: [...flags, scriptPath] }`；
 * - 若直接调用本机 `.exe`/`.com`，返回 `{ command: exePath, prefixArgs: [] }`；
 * - 其他非标准批处理返回 `null`。
 */
export function parseNpmCmdShim(
  cmdFilePath: string,
  readFileOrOptions?: ((filePath: string) => string) | ParseNpmCmdShimOptions
): ParsedCmdShim | null {
  const opts: ParseNpmCmdShimOptions =
    typeof readFileOrOptions === "function"
      ? { readFile: readFileOrOptions }
      : readFileOrOptions || {};

  const hasCustomReadFile = typeof opts.readFile === "function";
  const readFileFn = opts.readFile ?? ((p: string) => fs.readFileSync(p, "utf-8"));
  const existsFn =
    opts.exists ?? (hasCustomReadFile ? () => true : defaultFileExists);
  const nodeExecPath = opts.nodeExecPath || process.execPath;

  let content: string;
  try {
    content = readFileFn(cmdFilePath);
  } catch {
    return null;
  }
  if (!content || typeof content !== "string") return null;

  // 1. 匹配标准 Node shim：
  //    `"%_prog%" "%dp0%\node_modules\...\codex.js" %*`
  //    `"%~dp0\node.exe" "%~dp0\node_modules\...\cli.js" %*`
  //    `node "%~dp0\...\bin.mjs" %*`
  const nodeShimRe =
    /(?:^|[&|])\s*@?(?:"(?:%_prog%|%~dp0[\\/]?node\.exe|%dp0%[\\/]?node\.exe|node(?:\.exe)?)"|node(?:\.exe)?)\s+((?:--?[A-Za-z0-9._=-]+\s+)*)(?:"([^"\r\n]+\.(?:m|c)?js)"|([^\s"&|<>\r\n]+\.(?:m|c)?js))\s+%\*/gim;

  let match: RegExpExecArray | null;
  while ((match = nodeShimRe.exec(content)) !== null) {
    const rawFlags = (match[1] || "").trim();
    const rawScript = (match[2] || match[3] || "").trim();
    if (!rawScript) continue;
    const resolvedScript = resolveRelativeToCmdDir(cmdFilePath, rawScript);
    if (!existsFn(resolvedScript)) continue;
    const extraFlags = rawFlags ? rawFlags.split(/\s+/).filter(Boolean) : [];
    return {
      command: nodeExecPath,
      prefixArgs: [...extraFlags, resolvedScript],
    };
  }

  // 2. 匹配直接透传给真实 `.exe` / `.com` 的 `.cmd` 包装脚本：
  //    `"%dp0%\node_modules\@openai\codex\vendor\...\codex.exe" %*`
  //    `"%~dp0\codex.exe" %*`
  const exeShimRe =
    /(?:^|[&|])\s*@?(?:"([^"\r\n]+\.(?:exe|com))"|([^\s"&|<>\r\n]+\.(?:exe|com)))\s+%\*\s*$/gim;

  while ((match = exeShimRe.exec(content)) !== null) {
    const rawExe = (match[1] || match[2] || "").trim();
    if (!rawExe) continue;
    const resolvedExe = resolveRelativeToCmdDir(cmdFilePath, rawExe);
    if (!existsFn(resolvedExe)) continue;
    return {
      command: resolvedExe,
      prefixArgs: [],
    };
  }

  return null;
}

function getOrderedWindowsExtensions(env?: NodeJS.ProcessEnv): string[] {
  const raw = getEnvCaseInsensitive(env, "PATHEXT");
  const parsed = raw
    ? raw
        .split(";")
        .map((s) => s.trim().toLowerCase())
        .filter((s) => s.startsWith(".") && s.length > 1)
    : [];
  const merged = Array.from(new Set([...DEFAULT_WINDOWS_PATHEXT, ...parsed]));
  return merged.sort((a, b) => {
    const ra = a in WINDOWS_EXT_PRIORITY ? WINDOWS_EXT_PRIORITY[a] : 4;
    const rb = b in WINDOWS_EXT_PRIORITY ? WINDOWS_EXT_PRIORITY[b] : 4;
    return ra - rb;
  });
}

export interface WindowsSpawnSpecOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  nodeExecPath?: string;
  exists?: (filePath: string) => boolean;
  readFile?: (filePath: string) => string;
}

export interface SpawnSpec {
  command: string;
  args: string[];
  shell: boolean;
  windowsVerbatimArguments?: boolean;
}

/**
 * 在 Windows 上同步按 `PATH` + `PATHEXT`（优先 `.exe` > `.com` > `.cmd` > `.bat`）解析真实可执行文件路径。
 */
export function resolveWindowsBinary(
  binary: string,
  options: WindowsSpawnSpecOptions = {}
): string {
  const env = options.env ?? process.env;
  const existsFn = options.exists ?? defaultFileExists;
  const extensions = getOrderedWindowsExtensions(env);

  if (isPathLike(binary)) {
    const ext = getLowerExtension(binary);
    if (ext) {
      return binary;
    }
    for (const candidateExt of extensions) {
      const candidate = `${binary}${candidateExt}`;
      if (existsFn(candidate)) {
        return candidate;
      }
    }
    return binary;
  }

  const rawPath = getEnvCaseInsensitive(env, "PATH") || "";
  if (!rawPath) return binary;

  const pathDirs = rawPath
    .split(";")
    .map((dir) => dir.trim().replace(/^"(.*)"$/, "$1"))
    .filter((dir) => dir.length > 0);

  const hasExt = Boolean(getLowerExtension(binary));
  let noExtFallback: string | undefined;

  for (const dir of pathDirs) {
    const joiner = isWindowsPath(dir) ? path.win32.join : path.join;
    if (hasExt) {
      const candidate = joiner(dir, binary);
      if (existsFn(candidate)) {
        return candidate;
      }
      continue;
    }

    for (const candidateExt of extensions) {
      const candidate = joiner(dir, `${binary}${candidateExt}`);
      if (existsFn(candidate)) {
        return candidate;
      }
    }

    if (!noExtFallback) {
      const bareCandidate = joiner(dir, binary);
      if (existsFn(bareCandidate)) {
        noExtFallback = bareCandidate;
      }
    }
  }

  return noExtFallback || binary;
}

/**
 * 为 `cmd.exe /d /s /c` 兜底场景转义命令路径与参数，防止 `< > | & ^ % ! ( ) "` 与换行符被 cmd.exe 破坏。
 */
export function escapeCmdCommand(command: string): string {
  return command.replace(/([()[\]{}^=;!'+,`~&|<>%\s"])/g, "^$1");
}

export function escapeCmdArg(arg: string): string {
  // cmd.exe 命令行无法承载裸换行符，将其折叠为空格防止命令被截断或注入新行
  let escaped = arg.replace(/\r?\n|\r/g, " ");
  // 按 MSVC CommandLineToArgvW 规则转义反斜杠与双引号
  escaped = escaped.replace(/(\\*)"/g, '$1$1\\"');
  escaped = `"${escaped.replace(/(\\*)$/, "$1$1")}"`;
  // 使用 cmd.exe 的 `^` 转义所有元字符（含外层双引号），使 cmd.exe 原样透传给目标批处理
  escaped = escaped.replace(/([()\][%!^"`<>&|;, *?])/g, "^$1");
  return escaped;
}

/**
 * 构造跨平台安全的子进程启动规格：
 * - 非 Windows（macOS/Linux）：原样透传 `{ command: binary, args, shell: false }`；
 * - Windows：
 *   1. 按 `PATH` + `PATHEXT` 解析真实路径（优先 `.exe` > `.com` > `.cmd` > `.bat`）；
 *   2. `.exe`/`.com` 直接 `shell: false` 启动；
 *   3. `.cmd`/`.bat` 优先通过 `parseNpmCmdShim` 解包为 `node.exe <script>` 或真实 `.exe`（`shell: false`，彻底避开 `cmd.exe` 8191 限制与元字符转义问题）；
 *   4. 非标准 `.cmd`/`.bat` 安全兜底 `cmd.exe /d /s /c` + `windowsVerbatimArguments: true` + 元字符转义。
 */
export function buildWindowsSpawnSpec(
  binary: string,
  args: string[],
  options: WindowsSpawnSpecOptions = {}
): SpawnSpec {
  const platform = options.platform ?? process.platform;
  if (platform !== "win32") {
    return {
      command: binary,
      args,
      shell: false,
    };
  }

  const env = options.env ?? process.env;
  const resolved = resolveWindowsBinary(binary, { ...options, env });
  const ext = getLowerExtension(resolved);

  if (ext === ".exe" || ext === ".com") {
    return {
      command: resolved,
      args,
      shell: false,
    };
  }

  if (ext === ".cmd" || ext === ".bat") {
    const shim = parseNpmCmdShim(resolved, {
      readFile: options.readFile,
      exists: options.exists,
      nodeExecPath: options.nodeExecPath,
    });
    if (shim) {
      return {
        command: shim.command,
        args: [...shim.prefixArgs, ...args],
        shell: false,
      };
    }

    const comspec = getEnvCaseInsensitive(env, "ComSpec") || "cmd.exe";
    const cmdLine = [escapeCmdCommand(resolved), ...args.map(escapeCmdArg)].join(" ");
    return {
      command: comspec,
      args: ["/d", "/s", "/c", `"${cmdLine}"`],
      shell: false,
      windowsVerbatimArguments: true,
    };
  }

  return {
    command: resolved,
    args,
    shell: false,
  };
}

export function spawnCli(
  binary: string,
  args: string[],
  options: SpawnOptionsWithStdioTuple<StdioNull, StdioPipe, StdioPipe>
): ChildProcessByStdio<null, Readable, Readable>;
export function spawnCli(
  binary: string,
  args: string[],
  options: SpawnOptionsWithStdioTuple<StdioPipe, StdioPipe, StdioPipe>
): ChildProcessByStdio<Writable, Readable, Readable>;
export function spawnCli(
  binary: string,
  args: string[],
  options?: SpawnOptions
): ChildProcess;
export function spawnCli(
  binary: string,
  args: string[],
  options: SpawnOptions = {}
): ChildProcess {
  const spec = buildWindowsSpawnSpec(binary, args, {
    env: options.env,
  });
  return spawn(spec.command, spec.args, {
    ...options,
    shell: options.shell ?? spec.shell,
    ...(spec.windowsVerbatimArguments !== undefined
      ? { windowsVerbatimArguments: spec.windowsVerbatimArguments }
      : {}),
  });
}

export async function execCli(
  binary: string,
  args: string[],
  options: ExecFileOptions = {}
): Promise<{ stdout: string; stderr: string }> {
  const spec = buildWindowsSpawnSpec(binary, args, {
    env: options.env,
  });
  const result = await execFileAsync(spec.command, spec.args, {
    ...options,
    encoding: "utf8",
    ...(spec.shell ? { shell: true } : {}),
    ...(spec.windowsVerbatimArguments !== undefined
      ? { windowsVerbatimArguments: spec.windowsVerbatimArguments }
      : {}),
  });
  return {
    stdout: String(result.stdout ?? ""),
    stderr: String(result.stderr ?? ""),
  };
}

export async function probeBinary(
  binaryName: string,
  versionArgs: string[] = ["--version"],
  timeoutMs = 4000
): Promise<{ installed: boolean; version?: string; binaryPath?: string; error?: string }> {
  let binaryPath: string | undefined;
  try {
    if (process.platform === "win32" && isPathLike(binaryName)) {
      const resolved = resolveWindowsBinary(binaryName);
      if (!defaultFileExists(resolved)) {
        return { installed: false };
      }
      binaryPath = resolved;
    } else {
      const whichCmd = process.platform === "win32" ? "where" : "which";
      const { stdout } = await execFileAsync(whichCmd, [binaryName], { timeout: timeoutMs });
      const lines = stdout
        .trim()
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      binaryPath =
        process.platform === "win32"
          ? pickBestWindowsBinaryPath(lines)
          : lines[0] || undefined;
    }
  } catch {
    return { installed: false };
  }

  try {
    const { stdout, stderr } = await execCli(binaryPath || binaryName, versionArgs, {
      timeout: timeoutMs,
    });
    const combined = `${stdout}\n${stderr}`.trim();
    const versionLine =
      combined
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l && !l.startsWith("WARNING:")) || combined;
    return {
      installed: true,
      version: versionLine,
      binaryPath,
    };
  } catch (err: any) {
    return {
      installed: Boolean(binaryPath),
      binaryPath,
      error: err?.message || String(err),
    };
  }
}

/**
 * 优雅终止子进程组：
 * - macOS / Linux：SIGINT -> 2s -> SIGTERM -> 2s -> SIGKILL
 * - Windows：child.kill() + 兜底 `taskkill /pid <pid> /T /F` 清理整棵进程树
 */
export function terminateProcessGroup(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid || child.exitCode !== null) return;

  if (process.platform === "win32") {
    try {
      child.kill();
    } catch {
      // already exited
    }
    try {
      execFile(
        "taskkill",
        ["/pid", String(pid), "/T", "/F"],
        { windowsHide: true },
        () => {
          // ignore taskkill error when process already exited
        }
      );
    } catch {
      // ignore
    }
    return;
  }

  const sendSignal = (sig: NodeJS.Signals) => {
    try {
      process.kill(-pid, sig);
    } catch {
      try {
        child.kill(sig);
      } catch {
        // already exited
      }
    }
  };

  sendSignal("SIGINT");
  const t1 = setTimeout(() => {
    if (child.exitCode === null) sendSignal("SIGTERM");
  }, 2000);
  const t2 = setTimeout(() => {
    if (child.exitCode === null) sendSignal("SIGKILL");
  }, 4000);

  t1.unref();
  t2.unref();
  child.once("exit", () => {
    clearTimeout(t1);
    clearTimeout(t2);
  });
}

export function createNdjsonLineBuffer(onLine: (line: string) => void): {
  push: (chunk: Buffer | string) => void;
  flush: () => void;
} {
  let buf = "";
  return {
    push(chunk) {
      buf += typeof chunk === "string" ? chunk : chunk.toString("utf-8");
      let idx: number;
      while ((idx = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line) onLine(line);
      }
    },
    flush() {
      const rest = buf.trim();
      buf = "";
      if (rest) onLine(rest);
    },
  };
}
