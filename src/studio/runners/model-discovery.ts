import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { EngineModelListResult, EngineModelOption } from "../types.js";

const execFileAsync = promisify(execFile);

export const DEFAULT_MODEL_DISCOVERY_TIMEOUT_MS = 4000;
export const AGY_MODEL_DISCOVERY_TIMEOUT_MS = 12_000;
export const DEFAULT_MODEL_CACHE_TTL_MS = 30_000;

export const CLAUDE_PUBLIC_MODEL_ALIASES: EngineModelOption[] = [
  { id: "sonnet", label: "Claude Sonnet (sonnet)", description: "Claude Code 官方通用别名，均衡速度与质量" },
  { id: "opus", label: "Claude Opus (opus)", description: "Claude Code 官方通用别名，复杂架构与深度推理" },
  { id: "haiku", label: "Claude Haiku (haiku)", description: "Claude Code 官方通用别名，极速轻量响应" },
];

const ANSI_ESCAPE_RE = /\x1b(?:\[[0-9;]*[a-zA-Z]|\][^\x07]*(?:\x07|\x1b\\))/g;
const SPINNER_PREFIX_RE = /^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏|/\\-]\s+/;

function stripAnsi(input: string): string {
  return input.replace(ANSI_ESCAPE_RE, "");
}

export function createCliDefaultModelOption(
  description: string,
  configuredDefault?: string
): EngineModelOption {
  const trimmed = configuredDefault?.trim();
  return {
    id: "",
    label: trimmed ? `CLI 默认模型 (${trimmed})` : "CLI 默认模型",
    description: trimmed ? `${description}（当前默认: ${trimmed}）` : description,
    default: true,
  };
}

/**
 * 解析 `agy models` 标准输出（兼容 ANSI 转义符、\r 进度旋转器与空行）。
 * 典型行格式：`<model-id>   <Display Name>`
 */
export function parseAgyModelsOutput(stdout: string): EngineModelOption[] {
  const results: EngineModelOption[] = [];
  const seen = new Set<string>();

  for (const rawLine of (stdout || "").split("\n")) {
    const segments = rawLine.split("\r").map((s) => stripAnsi(s).trim()).filter(Boolean);
    const line = segments[segments.length - 1] || "";
    if (!line) continue;
    if (SPINNER_PREFIX_RE.test(line)) continue;
    if (/fetching available models/i.test(line)) continue;
    if (/^(model|id)\s+(name|label|description)/i.test(line)) continue;
    if (/^[-=─]+$/.test(line)) continue;

    const match = line.match(/^([A-Za-z0-9][A-Za-z0-9._:/-]*)(?:\t+|\s{2,})(.+)$/);
    if (!match) continue;

    const id = match[1].trim();
    const label = match[2].trim();
    if (!id || !label || seen.has(id)) continue;
    seen.add(id);
    results.push({ id, label });
  }

  return results;
}

export interface PiDefaultModelHint {
  defaultProvider?: string;
  defaultModel?: string;
}

export function resolvePiDefaultModelId(hint?: PiDefaultModelHint): string | undefined {
  const model = hint?.defaultModel?.trim();
  if (!model) return undefined;
  const provider = hint?.defaultProvider?.trim();
  if (provider && !model.startsWith(`${provider}/`)) {
    return `${provider}/${model}`;
  }
  return model;
}

/**
 * 解析 `pi --list-models` 表格输出：
 * `provider  model  context  max-out  thinking  images`
 */
export function parsePiModelsOutput(
  stdout: string,
  defaultHint?: PiDefaultModelHint
): EngineModelOption[] {
  const results: EngineModelOption[] = [];
  const seen = new Set<string>();
  const defaultId = resolvePiDefaultModelId(defaultHint);

  for (const rawLine of (stdout || "").split(/\r?\n/)) {
    const line = stripAnsi(rawLine).trim();
    if (!line) continue;
    if (/^[-=─]+$/.test(line)) continue;

    const cols = line.split(/\s+/);
    if (cols.length < 2) continue;

    const provider = cols[0];
    const model = cols[1];
    if (
      provider.toLowerCase() === "provider" &&
      model.toLowerCase() === "model"
    ) {
      continue;
    }
    if (!/^[A-Za-z0-9._-]+$/.test(provider)) continue;
    if (!/^[A-Za-z0-9._:/-]+$/.test(model)) continue;

    const id = model.startsWith(`${provider}/`) ? model : `${provider}/${model}`;
    if (seen.has(id)) continue;
    seen.add(id);

    const context = cols[2];
    const maxOut = cols[3];
    const thinking = cols[4];
    const descParts: string[] = [];
    if (context && context !== "-") descParts.push(`上下文 ${context}`);
    if (maxOut && maxOut !== "-") descParts.push(`最大输出 ${maxOut}`);
    if (thinking?.toLowerCase() === "yes") descParts.push("支持思考");

    const isDefault = Boolean(defaultId && id === defaultId);
    results.push({
      id,
      label: isDefault ? `${id} (当前默认)` : id,
      description: descParts.length > 0 ? descParts.join(" · ") : undefined,
    });
  }

  return results;
}

function readPiDefaultHint(settingsPath?: string): PiDefaultModelHint | undefined {
  const target = settingsPath || path.join(os.homedir(), ".pi", "agent", "settings.json");
  try {
    if (!fs.existsSync(target)) return undefined;
    const raw = JSON.parse(fs.readFileSync(target, "utf-8"));
    if (!raw || typeof raw !== "object") return undefined;
    const defaultProvider =
      typeof raw.defaultProvider === "string" ? raw.defaultProvider.trim() : undefined;
    const defaultModel =
      typeof raw.defaultModel === "string" ? raw.defaultModel.trim() : undefined;
    if (!defaultProvider && !defaultModel) return undefined;
    return { defaultProvider, defaultModel };
  } catch {
    return undefined;
  }
}

function parseTopLevelTomlModel(tomlContent: string): string | undefined {
  for (const rawLine of (tomlContent || "").split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    // 遇到第一个 [section] 停止扫描顶层配置，避免误读子 profile 的 model
    if (trimmed.startsWith("[")) break;
    const m = trimmed.match(/^model\s*=\s*(?:"([^"]+)"|'([^']+)')(?:\s*#.*)?$/);
    if (m) {
      const value = (m[1] || m[2] || "").trim();
      if (value) return value;
    }
  }
  return undefined;
}

export interface LoadCodexModelsOptions {
  codexDir?: string;
  cachePath?: string;
  configPath?: string;
}

export interface CodexModelsConfigResult extends EngineModelListResult {
  defaultModel: string;
  configuredDefault?: string;
}

/**
 * 从 `~/.codex/models_cache.json` 与 `~/.codex/config.toml` 动态读取 Codex 可用模型与默认模型。
 */
export function loadCodexModelsFromConfig(
  options: LoadCodexModelsOptions = {}
): CodexModelsConfigResult {
  const codexDir = options.codexDir || path.join(os.homedir(), ".codex");
  const cachePath = options.cachePath || path.join(codexDir, "models_cache.json");
  const configPath = options.configPath || path.join(codexDir, "config.toml");

  let configuredDefault: string | undefined;
  try {
    if (fs.existsSync(configPath)) {
      configuredDefault = parseTopLevelTomlModel(fs.readFileSync(configPath, "utf-8"));
    }
  } catch {
    configuredDefault = undefined;
  }

  const discovered: EngineModelOption[] = [];
  const seen = new Set<string>();

  try {
    if (fs.existsSync(cachePath)) {
      const parsed = JSON.parse(fs.readFileSync(cachePath, "utf-8"));
      const rawModels: unknown[] = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.models)
          ? parsed.models
          : [];

      const indexed = rawModels
        .map((item, idx) => ({ item: item as Record<string, unknown>, idx }))
        .filter(({ item }) => {
          if (!item || typeof item !== "object") return false;
          const slug =
            typeof item.slug === "string"
              ? item.slug.trim()
              : typeof item.id === "string"
                ? item.id.trim()
                : "";
          if (!slug) return false;
          if (typeof item.visibility === "string") {
            const vis = item.visibility.toLowerCase();
            if (vis === "hide" || vis === "hidden" || vis === "none") return false;
          }
          if (item.supported_in_api === false) return false;
          return true;
        })
        .sort((a, b) => {
          const pa = typeof a.item.priority === "number" ? a.item.priority : Number.MAX_SAFE_INTEGER;
          const pb = typeof b.item.priority === "number" ? b.item.priority : Number.MAX_SAFE_INTEGER;
          if (pa !== pb) return pa - pb;
          return a.idx - b.idx;
        });

      for (const { item } of indexed) {
        const slug = (
          typeof item.slug === "string" ? item.slug : String(item.id || "")
        ).trim();
        if (!slug || seen.has(slug)) continue;
        seen.add(slug);

        const displayName =
          typeof item.display_name === "string" && item.display_name.trim()
            ? item.display_name.trim()
            : typeof item.name === "string" && item.name.trim()
              ? item.name.trim()
              : slug;
        const isDefault = Boolean(configuredDefault && slug === configuredDefault);
        discovered.push({
          id: slug,
          label: isDefault ? `${displayName} (当前默认)` : displayName,
          description:
            typeof item.description === "string" && item.description.trim()
              ? item.description.trim()
              : undefined,
        });
      }
    }
  } catch {
    // 缓存文件不存在或损坏时优雅降级
  }

  if (configuredDefault && !seen.has(configuredDefault)) {
    discovered.unshift({
      id: configuredDefault,
      label: `${configuredDefault} (当前默认)`,
      description: "来自 ~/.codex/config.toml",
    });
  }

  const defaultOption = createCliDefaultModelOption(
    "使用 ~/.codex/config.toml 或账号默认模型",
    configuredDefault
  );

  return {
    models: [defaultOption, ...discovered],
    defaultModel: "",
    configuredDefault,
  };
}

export interface LoadClaudeModelsOptions {
  claudeDir?: string;
  settingsPath?: string;
}

export interface ClaudeModelsConfigResult extends EngineModelListResult {
  defaultModel: string;
  configuredDefault?: string;
}

/**
 * 读取 `~/.claude/settings.json` 的 `model` 字段并合并官方公开通用别名（sonnet/opus/haiku）。
 */
export function loadClaudeModelsFromConfig(
  options: LoadClaudeModelsOptions = {}
): ClaudeModelsConfigResult {
  const claudeDir = options.claudeDir || path.join(os.homedir(), ".claude");
  const settingsPath = options.settingsPath || path.join(claudeDir, "settings.json");

  let configuredDefault: string | undefined;
  try {
    if (fs.existsSync(settingsPath)) {
      const raw = JSON.parse(fs.readFileSync(settingsPath, "utf-8"));
      if (raw && typeof raw === "object" && typeof raw.model === "string") {
        const trimmed = raw.model.trim();
        if (trimmed) configuredDefault = trimmed;
      }
    }
  } catch {
    configuredDefault = undefined;
  }

  const defaultOption = createCliDefaultModelOption(
    "使用 Claude Code 默认配置",
    configuredDefault
  );

  const aliases = CLAUDE_PUBLIC_MODEL_ALIASES.map((opt) => ({
    ...opt,
    label:
      configuredDefault && opt.id === configuredDefault
        ? `${opt.label} (当前默认)`
        : opt.label,
  }));

  const models: EngineModelOption[] = [defaultOption];
  if (
    configuredDefault &&
    !aliases.some((a) => a.id === configuredDefault)
  ) {
    models.push({
      id: configuredDefault,
      label: `${configuredDefault} (当前默认)`,
      description: "来自 ~/.claude/settings.json",
    });
  }
  models.push(...aliases);

  return {
    models,
    defaultModel: "",
    configuredDefault,
  };
}

export async function discoverAgyModels(options?: {
  binary?: string;
  timeoutMs?: number;
}): Promise<EngineModelListResult> {
  const binary = options?.binary || "agy";
  const timeoutMs = options?.timeoutMs ?? AGY_MODEL_DISCOVERY_TIMEOUT_MS;
  const defaultOption = createCliDefaultModelOption("使用 Agy CLI 默认模型");

  try {
    const { stdout } = await execFileAsync(binary, ["models"], {
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
    });
    const parsed = parseAgyModelsOutput(stdout);
    return {
      models: [defaultOption, ...parsed],
      defaultModel: "",
    };
  } catch {
    return {
      models: [defaultOption],
      defaultModel: "",
    };
  }
}

export async function discoverPiModels(options?: {
  binary?: string;
  timeoutMs?: number;
  settingsPath?: string;
}): Promise<EngineModelListResult> {
  const binary = options?.binary || "pi";
  const timeoutMs = options?.timeoutMs ?? DEFAULT_MODEL_DISCOVERY_TIMEOUT_MS;
  const defaultHint = readPiDefaultHint(options?.settingsPath);
  const configuredDefault = resolvePiDefaultModelId(defaultHint);
  const defaultOption = createCliDefaultModelOption(
    "使用 ~/.pi/agent/settings.json 默认模型",
    configuredDefault
  );

  try {
    const { stdout } = await execFileAsync(binary, ["--list-models"], {
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
    });
    const parsed = parsePiModelsOutput(stdout, defaultHint);
    return {
      models: [defaultOption, ...parsed],
      defaultModel: "",
    };
  } catch {
    return {
      models: [defaultOption],
      defaultModel: "",
    };
  }
}

/**
 * 为异步模型探测函数包装短 TTL 内存缓存（默认 30s），支持 `{ force: true }` 强制刷新。
 */
export function createCachedModelLister(
  fetcher: () => Promise<EngineModelListResult>,
  ttlMs: number = DEFAULT_MODEL_CACHE_TTL_MS
): (options?: { force?: boolean }) => Promise<EngineModelListResult> {
  let cached: { value: EngineModelListResult; expiresAt: number } | null = null;
  let inflight: Promise<EngineModelListResult> | null = null;

  return async (options?: { force?: boolean }): Promise<EngineModelListResult> => {
    const now = Date.now();
    if (!options?.force && cached && now < cached.expiresAt) {
      return cached.value;
    }
    if (!options?.force && inflight) {
      return inflight;
    }
    const run = fetcher().then((result) => {
      cached = { value: result, expiresAt: Date.now() + ttlMs };
      inflight = null;
      return result;
    }).catch((err) => {
      inflight = null;
      throw err;
    });
    inflight = run;
    return run;
  };
}
