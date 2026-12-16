import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, afterEach } from "vitest";
import {
  buildWindowsSpawnSpec,
  escapeCmdArg,
  parseNpmCmdShim,
  pickBestWindowsBinaryPath,
} from "../src/studio/runners/process-utils.js";

const tmpDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("pickBestWindowsBinaryPath", () => {
  it("picks .cmd over extensionless POSIX shim from npm global directory", () => {
    const picked = pickBestWindowsBinaryPath([
      "C:\\Users\\alice\\AppData\\Roaming\\npm\\codex",
      "C:\\Users\\alice\\AppData\\Roaming\\npm\\codex.cmd",
    ]);
    expect(picked).toBe("C:\\Users\\alice\\AppData\\Roaming\\npm\\codex.cmd");
  });

  it("prioritizes .exe > .com > .cmd > .bat > other > extensionless", () => {
    expect(
      pickBestWindowsBinaryPath([
        "C:\\npm\\claude",
        "C:\\npm\\claude.ps1",
        "C:\\npm\\claude.bat",
        "C:\\npm\\claude.cmd",
        "C:\\bin\\claude.com",
        "C:\\bin\\claude.EXE",
      ])
    ).toBe("C:\\bin\\claude.EXE");

    expect(
      pickBestWindowsBinaryPath([
        "C:\\npm\\tool",
        "C:\\npm\\tool.bat",
        "C:\\npm\\tool.cmd",
        "C:\\npm\\tool.com",
      ])
    ).toBe("C:\\npm\\tool.com");

    expect(
      pickBestWindowsBinaryPath([
        "C:\\npm\\tool",
        "C:\\npm\\tool.ps1",
        "C:\\npm\\tool.bat",
      ])
    ).toBe("C:\\npm\\tool.bat");
  });

  it("preserves earlier PATH entry when extension priority ties", () => {
    expect(
      pickBestWindowsBinaryPath([
        "C:\\first\\codex.cmd",
        "C:\\second\\codex.CMD",
      ])
    ).toBe("C:\\first\\codex.cmd");
  });

  it("returns undefined for empty or whitespace-only candidates", () => {
    expect(pickBestWindowsBinaryPath([])).toBeUndefined();
    expect(pickBestWindowsBinaryPath(["", "   "])).toBeUndefined();
  });
});

describe("parseNpmCmdShim", () => {
  it("parses standard npm global .cmd shim (%_prog% + %dp0%)", () => {
    const npmCmd = [
      "@ECHO off",
      "GOTO start",
      ":find_dp0",
      "SET dp0=%~dp0",
      "EXIT /b",
      ":start",
      "SETLOCAL",
      "CALL :find_dp0",
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ") ELSE (",
      '  SET "_prog=node"',
      "  SET PATHEXT=%PATHEXT:;.JS;=;%",
      ")",
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
    ].join("\r\n");

    const parsed = parseNpmCmdShim(
      "C:\\Users\\alice\\AppData\\Roaming\\npm\\codex.cmd",
      {
        readFile: () => npmCmd,
        nodeExecPath: "C:\\Program Files\\nodejs\\node.exe",
      }
    );

    expect(parsed).toEqual({
      command: "C:\\Program Files\\nodejs\\node.exe",
      prefixArgs: [
        "C:\\Users\\alice\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js",
      ],
    });
  });

  it("parses legacy npm / yarn %~dp0 shim", () => {
    const legacyCmd = [
      '@IF EXIST "%~dp0\\node.exe" (',
      '  "%~dp0\\node.exe"  "%~dp0\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*',
      ") ELSE (",
      "  @SETLOCAL",
      "  @SET PATHEXT=%PATHEXT:;.JS;=;%",
      '  node  "%~dp0\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*',
      ")",
    ].join("\r\n");

    const parsed = parseNpmCmdShim(
      "C:\\Users\\alice\\AppData\\Roaming\\npm\\claude.cmd",
      {
        readFile: () => legacyCmd,
        nodeExecPath: "C:\\nodejs\\node.exe",
      }
    );

    expect(parsed).toEqual({
      command: "C:\\nodejs\\node.exe",
      prefixArgs: [
        "C:\\Users\\alice\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js",
      ],
    });
  });

  it("parses pnpm .cmd shim with extra node flags and .mjs entry", () => {
    const pnpmCmd = [
      "@ECHO off",
      "SETLOCAL",
      "SET dp0=%~dp0",
      'SET "_prog=node"',
      '"%_prog%" --no-warnings "%dp0%\\global\\5\\node_modules\\@mariozechner\\pi-coding-agent\\dist\\cli.mjs" %*',
    ].join("\r\n");

    const parsed = parseNpmCmdShim(
      "C:\\Users\\alice\\AppData\\Local\\pnpm\\pi.cmd",
      {
        readFile: () => pnpmCmd,
        nodeExecPath: "C:\\nodejs\\node.exe",
      }
    );

    expect(parsed).toEqual({
      command: "C:\\nodejs\\node.exe",
      prefixArgs: [
        "--no-warnings",
        "C:\\Users\\alice\\AppData\\Local\\pnpm\\global\\5\\node_modules\\@mariozechner\\pi-coding-agent\\dist\\cli.mjs",
      ],
    });
  });

  it("parses .cmd shim that directly invokes a native .exe", () => {
    const exeCmd = [
      "@echo off",
      "SET dp0=%~dp0",
      '"%dp0%\\node_modules\\@openai\\codex\\vendor\\x86_64-pc-windows-msvc\\codex\\codex.exe" %*',
    ].join("\r\n");

    const parsed = parseNpmCmdShim(
      "C:\\Users\\alice\\AppData\\Roaming\\npm\\codex.cmd",
      () => exeCmd
    );

    expect(parsed).toEqual({
      command:
        "C:\\Users\\alice\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\vendor\\x86_64-pc-windows-msvc\\codex\\codex.exe",
      prefixArgs: [],
    });
  });

  it("returns null for non-standard batch scripts", () => {
    const customBat = [
      "@echo off",
      "echo custom tool wrapper",
      "python -m my_tool %1 %2",
    ].join("\r\n");

    const parsed = parseNpmCmdShim("C:\\tools\\custom.cmd", () => customBat);
    expect(parsed).toBeNull();
  });

  it("returns null when target JS script does not exist on disk", () => {
    const dir = createTempDir("win32-shim-missing-");
    const cmdPath = path.join(dir, "codex.cmd");
    fs.writeFileSync(
      cmdPath,
      'endLocal & "%_prog%" "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n',
      "utf-8"
    );
    expect(parseNpmCmdShim(cmdPath)).toBeNull();
  });
});

describe("buildWindowsSpawnSpec", () => {
  it("resolves codex.cmd over extensionless codex in PATH and unwraps to node.exe with shell: false", () => {
    const binDir = createTempDir("win32-path-npm-");
    const jsEntry = path.join(binDir, "node_modules", "@openai", "codex", "bin", "codex.js");
    fs.mkdirSync(path.dirname(jsEntry), { recursive: true });
    fs.writeFileSync(jsEntry, "console.log('ok');\n", "utf-8");
    // 同目录同时存在无后缀 POSIX shim 与 .cmd
    fs.writeFileSync(path.join(binDir, "codex"), "#!/bin/sh\nnode codex.js \"$@\"\n", "utf-8");
    fs.writeFileSync(
      path.join(binDir, "codex.cmd"),
      [
        "@ECHO off",
        "SET dp0=%~dp0",
        'endLocal & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
      ].join("\r\n"),
      "utf-8"
    );

    const multilinePrompt = "<studio_context>\npage=home & tab=1 | mode=\"edit\"\n</studio_context>\n请修改标题";
    const spec = buildWindowsSpawnSpec("codex", ["exec", "--json", multilinePrompt], {
      platform: "win32",
      env: { Path: binDir, PATHEXT: ".COM;.EXE;.BAT;.CMD" },
      nodeExecPath: "C:\\Program Files\\nodejs\\node.exe",
    });

    expect(spec.shell).toBe(false);
    expect(spec.windowsVerbatimArguments).toBeUndefined();
    expect(spec.command).toBe("C:\\Program Files\\nodejs\\node.exe");
    expect(spec.args).toEqual([jsEntry, "exec", "--json", multilinePrompt]);
  });

  it("prefers .exe over .cmd and extensionless shim in the same PATH directory", () => {
    const binDir = createTempDir("win32-path-exe-");
    fs.writeFileSync(path.join(binDir, "claude"), "#!/bin/sh\n", "utf-8");
    fs.writeFileSync(path.join(binDir, "claude.cmd"), "@echo off\r\n", "utf-8");
    const exePath = path.join(binDir, "claude.exe");
    fs.writeFileSync(exePath, "MZ", "utf-8");

    const spec = buildWindowsSpawnSpec("claude", ["-p", "<studio_context>hi</studio_context>"], {
      platform: "win32",
      env: { PATH: `"${binDir}"`, PATHEXT: ".BAT;.CMD;.EXE" },
    });

    expect(spec).toEqual({
      command: exePath,
      args: ["-p", "<studio_context>hi</studio_context>"],
      shell: false,
    });
  });

  it("safely escapes cmd.exe metacharacters and newlines for non-standard .cmd fallback", () => {
    const binDir = createTempDir("win32-path-fallback-");
    const cmdPath = path.join(binDir, "custom-cli.cmd");
    fs.writeFileSync(cmdPath, "@echo off\r\necho custom\r\n", "utf-8");

    const dangerousPrompt =
      '<studio_context>\nrun a & b | c > out.txt %PATH% !SECRET! (x) ^ "quoted"\n</studio_context>';
    const spec = buildWindowsSpawnSpec("custom-cli", ["-p", dangerousPrompt], {
      platform: "win32",
      env: {
        PATH: binDir,
        ComSpec: "C:\\Windows\\System32\\cmd.exe",
      },
    });

    expect(spec.command).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(spec.shell).toBe(false);
    expect(spec.windowsVerbatimArguments).toBe(true);
    expect(spec.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);

    const cmdLine = spec.args[3];
    // 不得残留裸换行符
    expect(cmdLine).not.toMatch(/[\r\n]/);
    // 所有关键 cmd.exe 元字符均已用 `^` 转义，避免被当成重定向或命令拼接
    expect(cmdLine).toContain("^<studio_context^>");
    expect(cmdLine).toContain("^</studio_context^>");
    expect(cmdLine).toContain("^&");
    expect(cmdLine).toContain("^|");
    expect(cmdLine).toContain("^>");
    expect(cmdLine).toContain("^%PATH^%");
    expect(cmdLine).toContain("^!SECRET^!");
    expect(cmdLine).toContain("^(x^)");
    expect(cmdLine).toContain("\\^\"quoted\\^\"");
  });

  it("escapeCmdArg handles trailing backslashes and empty strings safely", () => {
    expect(escapeCmdArg("")).toBe('^"^"');
    expect(escapeCmdArg("C:\\path\\")).toBe('^"C:\\path\\\\^"');
  });

  it("passes through unchanged on macOS and Linux", () => {
    const args = ["exec", "--json", "<studio_context>\nhello & world\n</studio_context>"];
    expect(
      buildWindowsSpawnSpec("codex", args, { platform: "darwin" })
    ).toEqual({
      command: "codex",
      args,
      shell: false,
    });

    expect(
      buildWindowsSpawnSpec("codex", args, { platform: "linux" })
    ).toEqual({
      command: "codex",
      args,
      shell: false,
    });
  });
});
