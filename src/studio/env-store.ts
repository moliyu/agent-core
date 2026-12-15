import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { StudioEnvironment, StudioEnvironmentStoreData } from "./types.js";

export interface StudioEnvironmentInput {
  name: string;
  ideUrl?: string;
  appUrl?: string;
  description?: string;
}

export interface StudioEnvironmentStoreOptions {
  /** 自定义落盘文件路径（默认 ~/.oasis-studio/environments.json） */
  storagePath?: string;
  /** 若启动时通过命令行或工作区配置传入了默认 URL，用于自动同步或创建「当前启动环境」 */
  startupIdeUrl?: string;
  startupAppUrl?: string;
}

export function resolveStudioHomeDir(): string {
  const fromEnv = typeof process.env.OASIS_STUDIO_HOME === "string" ? process.env.OASIS_STUDIO_HOME.trim() : "";
  if (fromEnv) {
    return path.resolve(fromEnv);
  }
  return path.join(os.homedir(), ".oasis-studio");
}

export function resolveDefaultEnvironmentStorePath(): string {
  return path.join(resolveStudioHomeDir(), "environments.json");
}

function normalizeUrl(url: unknown): string {
  return typeof url === "string" ? url.trim() : "";
}

/**
 * Apifox 风格的多环境持久化存储：
 * 负责读取/落盘 environments.json、维护 activeEnvId，并在启动时与 CLI 传入的 --ide-url / --app-url 同步。
 */
export class StudioEnvironmentStore {
  public readonly storagePath: string;
  private data: StudioEnvironmentStoreData;

  constructor(options: StudioEnvironmentStoreOptions = {}) {
    this.storagePath = options.storagePath || resolveDefaultEnvironmentStorePath();
    this.data = this.loadFromDisk();

    const ideUrl = normalizeUrl(options.startupIdeUrl);
    const appUrl = normalizeUrl(options.startupAppUrl);
    if (ideUrl || appUrl) {
      this.syncStartupEnvironment(ideUrl, appUrl);
    } else if (this.data.environments.length > 0 && !this.getActive()) {
      this.data.activeEnvId = this.data.environments[0].id;
      this.saveToDisk();
    }
  }

  private loadFromDisk(): StudioEnvironmentStoreData {
    try {
      if (!fs.existsSync(this.storagePath)) {
        return { activeEnvId: null, environments: [] };
      }
      const raw = fs.readFileSync(this.storagePath, "utf-8");
      const parsed = JSON.parse(raw);
      const envs: StudioEnvironment[] = Array.isArray(parsed?.environments)
        ? parsed.environments
            .filter((item: any) => item && typeof item.id === "string" && typeof item.name === "string")
            .map((item: any) => ({
              id: String(item.id),
              name: String(item.name).trim() || "未命名环境",
              ideUrl: normalizeUrl(item.ideUrl),
              appUrl: normalizeUrl(item.appUrl),
              description: typeof item.description === "string" ? item.description.trim() : undefined,
              updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : Date.now(),
            }))
        : [];
      const activeEnvId =
        typeof parsed?.activeEnvId === "string" && envs.some((e) => e.id === parsed.activeEnvId)
          ? parsed.activeEnvId
          : envs[0]?.id ?? null;
      return { activeEnvId, environments: envs };
    } catch {
      return { activeEnvId: null, environments: [] };
    }
  }

  private saveToDisk(): void {
    const dir = path.dirname(this.storagePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.storagePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), "utf-8");
    fs.renameSync(tmpPath, this.storagePath);
  }

  private syncStartupEnvironment(ideUrl: string, appUrl: string): void {
    // 1. 优先匹配已存在且 URL 一致的环境
    const exact = this.data.environments.find(
      (env) => env.ideUrl === ideUrl && (!appUrl || env.appUrl === appUrl)
    );
    if (exact) {
      if (appUrl && exact.appUrl !== appUrl) {
        exact.appUrl = appUrl;
        exact.updatedAt = Date.now();
      }
      this.data.activeEnvId = exact.id;
      this.saveToDisk();
      return;
    }

    // 2. 否则更新或创建默认「当前启动环境」
    const existingStartup = this.data.environments.find((env) => env.id === "default-startup");
    const now = Date.now();
    if (existingStartup) {
      existingStartup.ideUrl = ideUrl;
      existingStartup.appUrl = appUrl;
      existingStartup.updatedAt = now;
      this.data.activeEnvId = existingStartup.id;
    } else {
      const created: StudioEnvironment = {
        id: "default-startup",
        name: "当前启动环境",
        ideUrl,
        appUrl,
        description: "启动参数自动同步",
        updatedAt: now,
      };
      this.data.environments.unshift(created);
      this.data.activeEnvId = created.id;
    }
    this.saveToDisk();
  }

  public getSnapshot(): StudioEnvironmentStoreData {
    return {
      activeEnvId: this.data.activeEnvId,
      environments: this.data.environments.map((env) => ({ ...env })),
    };
  }

  public getById(id: string): StudioEnvironment | undefined {
    const found = this.data.environments.find((env) => env.id === id);
    return found ? { ...found } : undefined;
  }

  public getActive(): StudioEnvironment | undefined {
    if (!this.data.activeEnvId) return undefined;
    return this.getById(this.data.activeEnvId);
  }

  public create(
    input: StudioEnvironmentInput,
    options?: { activate?: boolean }
  ): StudioEnvironment {
    const name = String(input.name || "").trim();
    if (!name) {
      throw new Error("环境名称不能为空");
    }
    const env: StudioEnvironment = {
      id: `env-${crypto.randomBytes(5).toString("hex")}`,
      name,
      ideUrl: normalizeUrl(input.ideUrl),
      appUrl: normalizeUrl(input.appUrl),
      description:
        typeof input.description === "string" && input.description.trim()
          ? input.description.trim()
          : undefined,
      updatedAt: Date.now(),
    };
    this.data.environments.push(env);
    if (options?.activate || !this.data.activeEnvId) {
      this.data.activeEnvId = env.id;
    }
    this.saveToDisk();
    return { ...env };
  }

  public update(id: string, input: Partial<StudioEnvironmentInput>): StudioEnvironment | null {
    const target = this.data.environments.find((env) => env.id === id);
    if (!target) return null;
    if (input.name !== undefined) {
      const nextName = String(input.name).trim();
      if (!nextName) {
        throw new Error("环境名称不能为空");
      }
      target.name = nextName;
    }
    if (input.ideUrl !== undefined) {
      target.ideUrl = normalizeUrl(input.ideUrl);
    }
    if (input.appUrl !== undefined) {
      target.appUrl = normalizeUrl(input.appUrl);
    }
    if (input.description !== undefined) {
      const desc = String(input.description).trim();
      target.description = desc || undefined;
    }
    target.updatedAt = Date.now();
    this.saveToDisk();
    return { ...target };
  }

  public remove(id: string): boolean {
    const idx = this.data.environments.findIndex((env) => env.id === id);
    if (idx === -1) return false;
    this.data.environments.splice(idx, 1);
    if (this.data.activeEnvId === id) {
      this.data.activeEnvId = this.data.environments[0]?.id ?? null;
    }
    this.saveToDisk();
    return true;
  }

  public activate(id: string): StudioEnvironment | null {
    const target = this.data.environments.find((env) => env.id === id);
    if (!target) return null;
    this.data.activeEnvId = target.id;
    this.saveToDisk();
    return { ...target };
  }
}
