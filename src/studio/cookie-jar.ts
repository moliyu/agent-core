import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveStudioHomeDir } from "./env-store.js";

export interface StoredCookie {
  name: string;
  value: string;
  expiresAt?: number;
  httpOnly: boolean;
  path?: string;
  sameSite?: string;
  updatedAt: number;
}

export interface CookieBucketData {
  slotId: string;
  targetOrigin: string;
  updatedAt: number;
  cookies: StoredCookie[];
}

export interface StudioCookieJarOptions {
  /** 自定义持久化目录（默认 ${resolveStudioHomeDir()}/cookies） */
  cookiesDir?: string;
}

export function resolveDefaultCookiesDir(): string {
  return path.join(resolveStudioHomeDir(), "cookies");
}

function normalizeSlotId(slotId: string): string {
  const cleaned = String(slotId || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "_");
  return cleaned || "default";
}

export function normalizeTargetOrigin(targetOrigin: string): string {
  const trimmed = String(targetOrigin || "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.origin.toLowerCase();
    }
  } catch {
    // fallback below
  }
  return trimmed.toLowerCase().replace(/\/+$/, "");
}

function parseCookieHeaderPairs(header: string | undefined): Array<{ name: string; value: string }> {
  if (!header || !header.trim()) return [];
  const pairs: Array<{ name: string; value: string }> = [];
  for (const part of header.split(";")) {
    const item = part.trim();
    if (!item) continue;
    const eqIdx = item.indexOf("=");
    if (eqIdx <= 0) continue;
    const name = item.slice(0, eqIdx).trim();
    const value = item.slice(eqIdx + 1);
    if (!name) continue;
    pairs.push({ name, value });
  }
  return pairs;
}

interface ParsedSetCookie {
  name: string;
  value: string;
  delete: boolean;
  expiresAt?: number;
  httpOnly: boolean;
  path?: string;
  sameSite?: string;
}

function parseSetCookieHeader(raw: string, now: number): ParsedSetCookie | null {
  const parts = String(raw || "")
    .split(";")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;

  const first = parts[0];
  const eqIdx = first.indexOf("=");
  if (eqIdx <= 0) return null;

  const name = first.slice(0, eqIdx).trim();
  const value = first.slice(eqIdx + 1).trim();
  if (!name) return null;

  let httpOnly = false;
  let cookiePath: string | undefined;
  let sameSite: string | undefined;
  let hasMaxAge = false;
  let maxAgeMs: number | undefined;
  let expiresTs: number | undefined;

  for (let i = 1; i < parts.length; i++) {
    const attr = parts[i];
    const attrEq = attr.indexOf("=");
    const attrName = (attrEq === -1 ? attr : attr.slice(0, attrEq)).trim().toLowerCase();
    const attrVal = attrEq === -1 ? "" : attr.slice(attrEq + 1).trim();

    if (attrName === "httponly") {
      httpOnly = true;
    } else if (attrName === "path" && attrVal) {
      cookiePath = attrVal;
    } else if (attrName === "samesite" && attrVal) {
      sameSite = attrVal;
    } else if (attrName === "max-age" && attrVal !== "") {
      const parsed = Number(attrVal);
      if (Number.isFinite(parsed)) {
        hasMaxAge = true;
        maxAgeMs = parsed * 1000;
      }
    } else if (attrName === "expires" && attrVal) {
      const parsed = Date.parse(attrVal);
      if (Number.isFinite(parsed)) {
        expiresTs = parsed;
      }
    }
  }

  // RFC 6265: Max-Age takes precedence over Expires
  let expiresAt: number | undefined;
  let shouldDelete = false;
  if (hasMaxAge && maxAgeMs !== undefined) {
    if (maxAgeMs <= 0) {
      shouldDelete = true;
    } else {
      expiresAt = now + maxAgeMs;
    }
  } else if (expiresTs !== undefined) {
    if (expiresTs <= now) {
      shouldDelete = true;
    } else {
      expiresAt = expiresTs;
    }
  }

  if (value === "") {
    shouldDelete = true;
  }

  return {
    name,
    value,
    delete: shouldDelete,
    expiresAt,
    httpOnly,
    path: cookiePath,
    sameSite,
  };
}

/**
 * 按 (slotId, targetOrigin) 隔离的持久化 Cookie Jar。
 * 支持跨浏览器/跨 Studio 重启保留登录态（含 Session Cookie），并严格遵守登出删除与过期淘汰语义。
 */
export class StudioCookieJar {
  public readonly cookiesDir: string;
  private readonly buckets = new Map<string, Map<string, StoredCookie>>();

  constructor(options: StudioCookieJarOptions = {}) {
    this.cookiesDir = options.cookiesDir
      ? path.resolve(options.cookiesDir)
      : resolveDefaultCookiesDir();
  }

  private getBucketKey(slotId: string, targetOrigin: string): {
    slotId: string;
    targetOrigin: string;
    key: string;
    filePath: string;
  } | null {
    const normOrigin = normalizeTargetOrigin(targetOrigin);
    if (!normOrigin) return null;
    const normSlot = normalizeSlotId(slotId);
    const hash = crypto.createHash("sha256").update(normOrigin).digest("hex").slice(0, 16);
    const key = `${normSlot}-${hash}`;
    const filePath = path.join(this.cookiesDir, `${key}.json`);
    return { slotId: normSlot, targetOrigin: normOrigin, key, filePath };
  }

  private loadBucket(
    slotId: string,
    targetOrigin: string
  ): {
    meta: { slotId: string; targetOrigin: string; key: string; filePath: string };
    map: Map<string, StoredCookie>;
  } | null {
    const meta = this.getBucketKey(slotId, targetOrigin);
    if (!meta) return null;

    let map = this.buckets.get(meta.key);
    if (!map) {
      map = new Map<string, StoredCookie>();
      this.buckets.set(meta.key, map);
      try {
        if (fs.existsSync(meta.filePath)) {
          const raw = fs.readFileSync(meta.filePath, "utf-8");
          const parsed = JSON.parse(raw) as Partial<CookieBucketData>;
          if (Array.isArray(parsed?.cookies)) {
            for (const item of parsed.cookies) {
              if (!item || typeof item.name !== "string" || typeof item.value !== "string") {
                continue;
              }
              const name = item.name.trim();
              if (!name) continue;
              map.set(name, {
                name,
                value: item.value,
                expiresAt: typeof item.expiresAt === "number" ? item.expiresAt : undefined,
                httpOnly: Boolean(item.httpOnly),
                path: typeof item.path === "string" ? item.path : undefined,
                sameSite: typeof item.sameSite === "string" ? item.sameSite : undefined,
                updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : Date.now(),
              });
            }
          }
        }
      } catch {
        // 损坏文件按空桶处理，避免阻塞正常代理
      }
    }

    // 读取时自动剔除已过期 Cookie
    const now = Date.now();
    for (const [name, cookie] of map.entries()) {
      if (cookie.expiresAt !== undefined && cookie.expiresAt <= now) {
        map.delete(name);
      }
    }

    return { meta, map };
  }

  private saveBucket(
    meta: { slotId: string; targetOrigin: string; filePath: string },
    map: Map<string, StoredCookie>
  ): void {
    fs.mkdirSync(this.cookiesDir, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(this.cookiesDir, 0o700);
    } catch {
      // ignore chmod failures on non-POSIX filesystems
    }

    const payload: CookieBucketData = {
      slotId: meta.slotId,
      targetOrigin: meta.targetOrigin,
      updatedAt: Date.now(),
      cookies: Array.from(map.values()),
    };

    const tmpPath = `${meta.filePath}.${process.pid}.${Date.now()}.${crypto
      .randomBytes(4)
      .toString("hex")}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), {
      encoding: "utf-8",
      mode: 0o600,
    });
    try {
      fs.chmodSync(tmpPath, 0o600);
    } catch {
      // ignore chmod failures on non-POSIX filesystems
    }
    fs.renameSync(tmpPath, meta.filePath);
  }

  public ingestSetCookieHeaders(
    slotId: string,
    targetOrigin: string,
    setCookieHeaders: string | string[] | undefined
  ): string[] {
    if (!setCookieHeaders) return [];
    const list = Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders];
    if (list.length === 0) return [];

    const loaded = this.loadBucket(slotId, targetOrigin);
    if (!loaded) return [];

    const { meta, map } = loaded;
    const now = Date.now();
    const touchedNames: string[] = [];
    let mutated = false;

    for (const raw of list) {
      const parsed = parseSetCookieHeader(raw, now);
      if (!parsed) continue;
      touchedNames.push(parsed.name);

      if (parsed.delete) {
        if (map.delete(parsed.name)) {
          mutated = true;
        }
      } else {
        map.set(parsed.name, {
          name: parsed.name,
          value: parsed.value,
          expiresAt: parsed.expiresAt,
          httpOnly: parsed.httpOnly,
          path: parsed.path,
          sameSite: parsed.sameSite,
          updatedAt: now,
        });
        mutated = true;
      }
    }

    if (mutated) {
      this.saveBucket(meta, map);
    }
    return touchedNames;
  }

  public getCookies(slotId: string, targetOrigin: string): StoredCookie[] {
    const loaded = this.loadBucket(slotId, targetOrigin);
    if (!loaded) return [];
    return Array.from(loaded.map.values()).map((c) => ({ ...c }));
  }

  public mergeOutgoingCookieHeader(
    slotId: string,
    targetOrigin: string,
    browserCookieHeader: string | undefined
  ): string | undefined {
    const merged = new Map<string, string>();
    const stored = this.getCookies(slotId, targetOrigin);
    for (const cookie of stored) {
      merged.set(cookie.name, cookie.value);
    }

    // 浏览器显式携带的同名 Cookie 优先
    for (const { name, value } of parseCookieHeaderPairs(browserCookieHeader)) {
      merged.set(name, value);
    }

    if (merged.size === 0) return undefined;
    return Array.from(merged.entries())
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
  }

  public getBrowserSyncSetCookieHeaders(
    slotId: string,
    targetOrigin: string,
    browserCookieHeader: string | undefined,
    cookiePrefix: string,
    excludeNames?: ReadonlySet<string>
  ): string[] {
    const stored = this.getCookies(slotId, targetOrigin);
    if (stored.length === 0) return [];

    const browserPresent = new Set<string>();
    for (const { name } of parseCookieHeaderPairs(browserCookieHeader)) {
      if (cookiePrefix && name.startsWith(cookiePrefix)) {
        const orig = name.slice(cookiePrefix.length);
        if (orig) browserPresent.add(orig);
      } else if (!name.startsWith("__studio_")) {
        browserPresent.add(name);
      }
    }

    const headers: string[] = [];
    for (const cookie of stored) {
      if (browserPresent.has(cookie.name)) continue;
      if (excludeNames?.has(cookie.name)) continue;

      const prefixedName =
        cookiePrefix && !cookie.name.startsWith(cookiePrefix)
          ? `${cookiePrefix}${cookie.name}`
          : cookie.name;
      const parts = [`${prefixedName}=${cookie.value}`, "Path=/", "SameSite=Lax"];
      if (cookie.httpOnly) {
        parts.push("HttpOnly");
      }
      if (cookie.expiresAt !== undefined) {
        parts.push(`Expires=${new Date(cookie.expiresAt).toUTCString()}`);
      }
      headers.push(parts.join("; "));
    }

    return headers;
  }

  public clearBucket(slotId: string, targetOrigin: string): string[] {
    const meta = this.getBucketKey(slotId, targetOrigin);
    if (!meta) return [];

    const loaded = this.loadBucket(slotId, targetOrigin);
    const clearedNames = loaded ? Array.from(loaded.map.keys()) : [];

    this.buckets.delete(meta.key);
    try {
      if (fs.existsSync(meta.filePath)) {
        fs.unlinkSync(meta.filePath);
      }
    } catch {
      // ignore unlink error
    }
    return clearedNames;
  }
}
