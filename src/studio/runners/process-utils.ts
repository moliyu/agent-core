import { execFile, ChildProcess } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export async function probeBinary(
  binaryName: string,
  versionArgs: string[] = ["--version"],
  timeoutMs = 4000
): Promise<{ installed: boolean; version?: string; binaryPath?: string; error?: string }> {
  let binaryPath: string | undefined;
  try {
    const whichCmd = process.platform === "win32" ? "where" : "which";
    const { stdout } = await execFileAsync(whichCmd, [binaryName], { timeout: timeoutMs });
    binaryPath = stdout.trim().split(/\r?\n/)[0]?.trim() || undefined;
  } catch {
    return { installed: false };
  }

  try {
    const { stdout, stderr } = await execFileAsync(binaryPath || binaryName, versionArgs, {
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
 * 优雅终止子进程组：SIGINT -> 2s -> SIGTERM -> 2s -> SIGKILL
 */
export function terminateProcessGroup(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid || child.exitCode !== null) return;

  const sendSignal = (sig: NodeJS.Signals) => {
    try {
      if (process.platform !== "win32") {
        process.kill(-pid, sig);
      } else {
        child.kill(sig);
      }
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
