import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import zlib from "node:zlib";
import { promisify } from "node:util";
import type { ProxyNetworkMonitor } from "../bridge/proxy-network-monitor.js";
import { buildStudioBridgeScript } from "./bridge-script.js";
import type { StudioCookieJar } from "./cookie-jar.js";
import type { StudioSlotId } from "./types.js";

const gunzip = promisify(zlib.gunzip);
const inflate = promisify(zlib.inflate);
const brotliDecompress = promisify(zlib.brotliDecompress);

const MAX_CAPTURE_BODY_BYTES = 256 * 1024;
export const STUDIO_UPSTREAM_PREFIX = "/__studio_upstream__/";

export function encodeUpstreamOrigin(origin: string): string {
  const parsed = new URL(origin);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`不支持的上游协议: ${parsed.protocol}`);
  }
  return Buffer.from(parsed.origin, "utf-8").toString("base64url");
}

export function decodeUpstreamOrigin(encoded: string): URL | null {
  if (!encoded || encoded.length > 512) return null;
  try {
    const raw = Buffer.from(encoded, "base64url").toString("utf-8");
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.origin !== raw) return null;
    return parsed;
  } catch {
    return null;
  }
}

export interface ParsedTunnelRequest {
  upstreamOrigin: URL;
  upstreamPath: string;
}

export function parseUpstreamTunnelPath(reqUrl: string): ParsedTunnelRequest | null {
  if (!reqUrl.startsWith(STUDIO_UPSTREAM_PREFIX)) return null;
  const afterPrefix = reqUrl.slice(STUDIO_UPSTREAM_PREFIX.length);
  const sepIdx = afterPrefix.search(/[/?]/);
  const encoded = sepIdx === -1 ? afterPrefix : afterPrefix.slice(0, sepIdx);
  const rest = sepIdx === -1 ? "/" : afterPrefix.slice(sepIdx);
  const upstreamPath = rest.startsWith("/") ? rest : `/${rest}`;
  const upstreamOrigin = decodeUpstreamOrigin(encoded);
  if (!upstreamOrigin) return null;
  return { upstreamOrigin, upstreamPath };
}

export function rewriteUrlToTunnel(rawUrl: string, proxyOrigin: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return rawUrl;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return rawUrl;
  }
  if (parsed.origin.toLowerCase() === proxyOrigin.toLowerCase()) {
    return rawUrl;
  }
  const encoded = encodeUpstreamOrigin(parsed.origin);
  const match = rawUrl.match(/^https?:\/\/[^/?#]+(.*)$/i);
  const rest = match ? match[1] : `${parsed.pathname}${parsed.search}${parsed.hash}`;
  return `${proxyOrigin}${STUDIO_UPSTREAM_PREFIX}${encoded}${rest}`;
}

export function rewriteRuntimeEnvJs(jsContent: string, proxyOrigin: string): string {
  return jsContent.replace(
    /(['"])(https?:\/\/[^'"\\\r\n]+)\1/gi,
    (_full, quote: string, url: string) => {
      const rewritten = rewriteUrlToTunnel(url, proxyOrigin);
      return `${quote}${rewritten}${quote}`;
    }
  );
}

export function rewriteRuntimeEnvInHtml(html: string, proxyOrigin: string): string {
  if (!html.includes("window.__RUNTIME_ENV__")) return html;
  const marker = /window\.__RUNTIME_ENV__\s*=\s*\{/g;
  let result = "";
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = marker.exec(html)) !== null) {
    const objStart = match.index + match[0].length - 1;
    let depth = 0;
    let inQuote: string | null = null;
    let escaped = false;
    let objEnd = -1;

    for (let i = objStart; i < html.length; i++) {
      const ch = html[i];
      if (inQuote) {
        if (escaped) {
          escaped = false;
          continue;
        }
        if (ch === "\\") {
          escaped = true;
          continue;
        }
        if (ch === inQuote) {
          inQuote = null;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        // Handle escaped quote inside Next.js RSC stringified JS (e.g. \"key\":\"val\")
        if (i > objStart && html[i - 1] === "\\") {
          continue;
        }
        inQuote = ch;
        continue;
      }
      if (ch === "{") {
        depth++;
      } else if (ch === "}") {
        depth--;
        if (depth === 0) {
          objEnd = i;
          break;
        }
      }
    }

    if (objEnd === -1) break;

    const objSlice = html.slice(objStart, objEnd + 1);
    let deltaBytes = 0;
    const rewrittenSlice = objSlice.replace(
      /(\\*['"])(https?:\/\/[^'"\\\r\n]+)\1/gi,
      (_full, quote: string, url: string) => {
        const rewritten = rewriteUrlToTunnel(url, proxyOrigin);
        if (rewritten !== url) {
          deltaBytes +=
            Buffer.byteLength(rewritten, "utf-8") - Buffer.byteLength(url, "utf-8");
        }
        return `${quote}${rewritten}${quote}`;
      }
    );

    let prefixSegment = html.slice(lastIndex, match.index);
    if (deltaBytes !== 0) {
      // Next.js RSC Flight text chunk header: <rowId>:T<hexByteLen>,<payload>
      // Rewriting URLs inside the serialized payload changes its UTF-8 byte length;
      // if the hex length prefix is not updated, React's Flight parser truncates the chunk
      // and aborts hydration (blank page).
      const rscHeaderMatch = prefixSegment.match(
        /([0-9a-f]+):T([0-9a-f]+),((?:\s|\\[nrt])*)$/i
      );
      if (rscHeaderMatch) {
        const oldLen = parseInt(rscHeaderMatch[2], 16);
        const newLen = oldLen + deltaBytes;
        if (Number.isFinite(newLen) && newLen >= 0) {
          prefixSegment =
            prefixSegment.slice(0, prefixSegment.length - rscHeaderMatch[0].length) +
            `${rscHeaderMatch[1]}:T${newLen.toString(16)},${rscHeaderMatch[3]}`;
        }
      }
    }

    result += prefixSegment + html.slice(match.index, objStart) + rewrittenSlice;
    lastIndex = objEnd + 1;
    marker.lastIndex = objEnd + 1;
  }

  return lastIndex === 0 ? html : result + html.slice(lastIndex);
}

function isRuntimeEnvRequest(urlPath: string): boolean {
  const pathname = urlPath.split("?")[0].split("#")[0];
  return (
    pathname === "/runtime-env.js" ||
    pathname.endsWith("/runtime-env.js") ||
    pathname === "/config/config.js" ||
    pathname.endsWith("/config/config.js")
  );
}

export function getSlotCookiePrefix(slotId: string): string {
  return `__studio_${slotId}__`;
}

export function rewriteSetCookieHeader(rawCookie: string, cookiePrefix = ""): string {
  const parts = rawCookie.split(";").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return rawCookie;

  let firstPart = parts[0];
  if (cookiePrefix) {
    const eqIdx = firstPart.indexOf("=");
    if (eqIdx > 0) {
      const name = firstPart.slice(0, eqIdx).trim();
      const value = firstPart.slice(eqIdx + 1);
      if (name && !name.startsWith(cookiePrefix)) {
        firstPart = `${cookiePrefix}${name}=${value}`;
      }
    }
  }

  const kept: string[] = [firstPart];
  let hasSameSite = false;
  let hasPath = false;

  for (let i = 1; i < parts.length; i++) {
    const part = parts[i];
    const lower = part.toLowerCase();
    if (lower.startsWith("domain=")) continue;
    if (lower === "secure") continue;
    if (lower.startsWith("path=")) {
      hasPath = true;
      kept.push("Path=/");
      continue;
    }
    if (lower.startsWith("samesite=")) {
      const val = lower.slice("samesite=".length).trim();
      hasSameSite = true;
      kept.push(val === "none" ? "SameSite=Lax" : part);
      continue;
    }
    kept.push(part);
  }

  if (!hasPath) {
    kept.push("Path=/");
  }
  if (!hasSameSite) {
    kept.push("SameSite=Lax");
  }

  return kept.join("; ");
}

export function rewriteOutgoingCookieHeader(
  rawCookieHeader: string | string[] | undefined,
  cookiePrefix: string
): string | undefined {
  if (!rawCookieHeader) return undefined;
  const raw = Array.isArray(rawCookieHeader) ? rawCookieHeader.join("; ") : rawCookieHeader;
  if (!raw.trim()) return undefined;

  const kept: string[] = [];
  for (const part of raw.split(";")) {
    const item = part.trim();
    if (!item) continue;
    const eqIdx = item.indexOf("=");
    if (eqIdx <= 0) continue;
    const name = item.slice(0, eqIdx).trim();
    const value = item.slice(eqIdx + 1);
    if (!cookiePrefix) {
      kept.push(`${name}=${value}`);
      continue;
    }
    if (name.startsWith(cookiePrefix)) {
      const origName = name.slice(cookiePrefix.length);
      if (origName) {
        kept.push(`${origName}=${value}`);
      }
    }
  }

  return kept.length > 0 ? kept.join("; ") : undefined;
}

export function rewriteCspHeader(csp: string, studioPort: number): string {
  const directives = csp
    .split(";")
    .map((d) => d.trim())
    .filter(Boolean);

  const rewritten: string[] = [];
  for (const dir of directives) {
    const lower = dir.toLowerCase();
    if (lower.startsWith("frame-ancestors")) {
      continue;
    }
    if (lower.startsWith("connect-src")) {
      rewritten.push(
        `${dir} ws://localhost:${studioPort} ws://127.0.0.1:${studioPort} ws: wss:`
      );
      continue;
    }
    if (lower.startsWith("script-src")) {
      let next = dir;
      if (!lower.includes("'unsafe-eval'")) next += " 'unsafe-eval'";
      if (!lower.includes("'unsafe-inline'")) next += " 'unsafe-inline'";
      rewritten.push(next);
      continue;
    }
    rewritten.push(dir);
  }

  return rewritten.join("; ");
}

export function rewriteLocationHeader(
  location: string,
  upstreamOrigin: string,
  proxyOrigin: string,
  primaryTargetOrigin?: string
): string {
  if (!location) return location;
  const primaryRaw = primaryTargetOrigin || upstreamOrigin;
  let primaryUrl: URL | null = null;
  try {
    primaryUrl = new URL(primaryRaw);
  } catch {
    primaryUrl = null;
  }
  const primaryOrigin = primaryRaw.toLowerCase();
  try {
    const resolved = new URL(location, upstreamOrigin);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
      return location;
    }
    const isSameHostHttpsDowngrade = Boolean(
      primaryUrl &&
        primaryUrl.protocol === "https:" &&
        resolved.protocol === "http:" &&
        resolved.host.toLowerCase() === primaryUrl.host.toLowerCase()
    );
    if (resolved.origin.toLowerCase() === primaryOrigin || isSameHostHttpsDowngrade) {
      return `${proxyOrigin}${resolved.pathname}${resolved.search}${resolved.hash}`;
    }
    const encoded = encodeUpstreamOrigin(resolved.origin);
    return `${proxyOrigin}${STUDIO_UPSTREAM_PREFIX}${encoded}${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    // keep relative or unparseable locations as-is
  }
  return location;
}

export async function decompressBody(
  buf: Buffer,
  contentEncoding?: string
): Promise<Buffer> {
  const enc = (contentEncoding || "").toLowerCase().trim();
  if (!enc || enc === "identity") return buf;
  try {
    if (enc.includes("br")) return await brotliDecompress(buf);
    if (enc.includes("gzip")) return await gunzip(buf);
    if (enc.includes("deflate")) return await inflate(buf);
  } catch {
    // 若上游声明了编码但内容本身未压缩，直接返回原缓冲
  }
  return buf;
}

export function injectBridgeIntoHtml(html: string): string {
  const tag = `<script src="/__studio_bridge__.js"></script>`;
  if (html.includes("/__studio_bridge__.js")) return html;

  const headOpenMatch = html.match(/<head\b[^>]*>/i);
  if (headOpenMatch && headOpenMatch.index !== undefined) {
    const insertAt = headOpenMatch.index + headOpenMatch[0].length;
    return `${html.slice(0, insertAt)}${tag}${html.slice(insertAt)}`;
  }
  const headCloseIdx = html.search(/<\/head>/i);
  if (headCloseIdx !== -1) {
    return `${html.slice(0, headCloseIdx)}${tag}${html.slice(headCloseIdx)}`;
  }
  const bodyOpenMatch = html.match(/<body\b[^>]*>/i);
  if (bodyOpenMatch && bodyOpenMatch.index !== undefined) {
    const insertAt = bodyOpenMatch.index + bodyOpenMatch[0].length;
    return `${html.slice(0, insertAt)}${tag}${html.slice(insertAt)}`;
  }
  return `${tag}\n${html}`;
}

function shouldCaptureNetwork(
  method: string,
  urlPath: string,
  reqHeaders: http.IncomingHttpHeaders,
  respContentType: string
): boolean {
  const upperMethod = method.toUpperCase();
  if (upperMethod !== "GET" && upperMethod !== "HEAD" && upperMethod !== "OPTIONS") {
    return true;
  }
  const lowerPath = urlPath.toLowerCase();
  if (
    lowerPath.includes("/api/") ||
    lowerPath.includes("/admin/") ||
    lowerPath.includes("/graphql")
  ) {
    return true;
  }
  const xrw = String(reqHeaders["x-requested-with"] || "").toLowerCase();
  if (xrw === "xmlhttprequest") return true;
  const secFetchMode = String(reqHeaders["sec-fetch-mode"] || "").toLowerCase();
  const secFetchDest = String(reqHeaders["sec-fetch-dest"] || "").toLowerCase();
  if (secFetchDest === "empty" && (secFetchMode === "cors" || secFetchMode === "same-origin")) {
    return true;
  }
  if (respContentType.toLowerCase().includes("application/json")) {
    return true;
  }
  return false;
}

export interface StudioReverseProxyOptions {
  slotId: StudioSlotId;
  host: string;
  port: number;
  studioPort: number;
  slotToken: string;
  targetUrl?: string;
  networkMonitor: ProxyNetworkMonitor;
  cookieJar?: StudioCookieJar;
}

export class StudioReverseProxy {
  private server: http.Server | null = null;
  private targetUrlObj: URL | null = null;
  private boundPort: number;
  private bridgeScript = "";
  private readonly cookiePrefix: string;

  constructor(private readonly options: StudioReverseProxyOptions) {
    this.boundPort = options.port;
    this.cookiePrefix = getSlotCookiePrefix(options.slotId);
    if (options.targetUrl) {
      this.setTargetUrl(options.targetUrl);
    } else {
      this.rebuildBridgeScript();
    }
  }

  private rebuildBridgeScript(): void {
    this.bridgeScript = buildStudioBridgeScript({
      studioPort: this.options.studioPort,
      slotId: this.options.slotId,
      slotToken: this.options.slotToken,
      upstreamOrigin: this.targetUrlObj ? this.targetUrlObj.origin : "",
    });
  }

  public get port(): number {
    return this.boundPort;
  }

  public get targetUrl(): string {
    return this.targetUrlObj ? this.targetUrlObj.toString() : "";
  }

  public setTargetUrl(rawUrl: string): void {
    const trimmed = (rawUrl || "").trim();
    if (!trimmed) {
      this.targetUrlObj = null;
      this.rebuildBridgeScript();
      return;
    }
    const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
    const parsed = new URL(normalized);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`不支持的反代目标协议: ${parsed.protocol}`);
    }
    this.targetUrlObj = parsed;
    this.rebuildBridgeScript();
  }

  public async start(): Promise<number> {
    if (this.server) return this.boundPort;

    const server = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });

    server.on("upgrade", (req, socket, head) => {
      this.handleUpgrade(req, socket as net.Socket, head);
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.boundPort, this.options.host, () => {
        server.off("error", reject);
        const addr = server.address();
        if (addr && typeof addr === "object") {
          this.boundPort = addr.port;
        }
        resolve();
      });
    });

    this.server = server;
    return this.boundPort;
  }

  public async stop(): Promise<void> {
    const s = this.server;
    this.server = null;
    if (!s) return;
    await new Promise<void>((resolve) => {
      s.close(() => resolve());
      s.closeAllConnections?.();
    });
  }

  private renderPlaceholderPage(): string {
    const label = this.options.slotId === "ide" ? "Oasis IDE" : "业务/管理端";
    return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Oasis Studio - ${label} 等待配置</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #0d1117; color: #e6edf3; display: flex; align-items: center; justify-content: center; min-height: 100vh; }
    .card { max-width: 440px; padding: 24px; border: 1px solid #30363d; border-radius: 8px; background: #161b22; }
    h1 { font-size: 16px; margin: 0 0 8px 0; font-weight: 600; }
    p { font-size: 14px; line-height: 1.5; color: #8b949e; margin: 0; }
  </style>
  <script src="/__studio_bridge__.js"></script>
</head>
<body>
  <div class="card">
    <h1>${label} 尚未配置目标地址</h1>
    <p>请在工作台顶部环境栏输入目标 URL（支持本地 Vite 如 http://localhost:5173 或线上 HTTPS SIT/DEV 地址）并点击应用。</p>
  </div>
</body>
</html>`;
  }

  private async handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    const reqUrl = req.url || "/";
    if (reqUrl === "/__studio_bridge__.js" || reqUrl.startsWith("/__studio_bridge__.js?")) {
      res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
      });
      res.end(this.bridgeScript);
      return;
    }

    if (!this.targetUrlObj) {
      const html = this.renderPlaceholderPage();
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(html);
      return;
    }

    let upstream = this.targetUrlObj;
    let forwardPath = reqUrl;
    const isTunnelRequest = reqUrl.startsWith(STUDIO_UPSTREAM_PREFIX);

    if (isTunnelRequest) {
      const parsedTunnel = parseUpstreamTunnelPath(reqUrl);
      if (!parsedTunnel) {
        res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("无效的 Studio 上游隧道目标");
        return;
      }
      upstream = parsedTunnel.upstreamOrigin;
      forwardPath = parsedTunnel.upstreamPath;
    } else if (
      (req.method === "GET" || req.method === "HEAD") &&
      (reqUrl === "/" || reqUrl.startsWith("/?")) &&
      ((this.targetUrlObj.pathname && this.targetUrlObj.pathname !== "/") ||
        (reqUrl === "/" && Boolean(this.targetUrlObj.search)))
    ) {
      // 当目标 URL 带子路径（如 https://host/app）时，访问反代根路径自动重定向到目标子路径
      const targetEntryPath = `${this.targetUrlObj.pathname}${this.targetUrlObj.search}${this.targetUrlObj.hash}`;
      res.writeHead(302, {
        Location: targetEntryPath,
        "Cache-Control": "no-store",
      });
      res.end();
      return;
    }

    const isHttps = upstream.protocol === "https:";
    const upstreamPort = upstream.port ? parseInt(upstream.port, 10) : isHttps ? 443 : 80;
    const proxyHostHeader =
      req.headers.host || `localhost:${this.boundPort}`;
    const proxyOrigin = `http://${proxyHostHeader}`;
    const primaryTargetOrigin = this.targetUrlObj.origin;

    // 缓冲请求体以便转发和代理抓包
    const reqChunks: Buffer[] = [];
    let reqBodyBytes = 0;
    await new Promise<void>((resolve, reject) => {
      req.on("data", (chunk: Buffer) => {
        reqChunks.push(chunk);
        reqBodyBytes += chunk.length;
      });
      req.on("end", () => resolve());
      req.on("error", reject);
    }).catch(() => {});
    const reqBody = reqChunks.length > 0 ? Buffer.concat(reqChunks) : undefined;

    const outHeaders: http.OutgoingHttpHeaders = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (value === undefined) continue;
      const lower = key.toLowerCase();
      if (lower === "connection" || lower === "keep-alive" || lower === "proxy-connection") {
        continue;
      }
      if (lower === "host") {
        outHeaders["host"] = upstream.host;
        continue;
      }
      if (lower === "origin") {
        outHeaders["origin"] = upstream.origin;
        continue;
      }
      if (lower === "referer" && typeof value === "string") {
        try {
          const refUrl = new URL(value);
          const refTunnel = parseUpstreamTunnelPath(`${refUrl.pathname}${refUrl.search}`);
          if (refTunnel && refTunnel.upstreamOrigin.origin === upstream.origin) {
            outHeaders["referer"] = `${upstream.origin}${refTunnel.upstreamPath}`;
          } else {
            outHeaders["referer"] = `${upstream.origin}${refUrl.pathname}${refUrl.search}`;
          }
        } catch {
          outHeaders["referer"] = upstream.origin + "/";
        }
        continue;
      }
      if (lower === "cookie") {
        continue;
      }
      outHeaders[key] = value;
    }
    const strippedBrowserCookies = rewriteOutgoingCookieHeader(
      req.headers.cookie,
      this.cookiePrefix
    );
    const outgoingCookie = this.options.cookieJar
      ? this.options.cookieJar.mergeOutgoingCookieHeader(
          this.options.slotId,
          primaryTargetOrigin,
          strippedBrowserCookies
        )
      : strippedBrowserCookies;
    if (outgoingCookie) {
      outHeaders["cookie"] = outgoingCookie;
    }
    if (reqBody) {
      outHeaders["content-length"] = String(reqBody.length);
    }

    const fullUpstreamUrl = `${upstream.origin}${forwardPath}`;
    const method = (req.method || "GET").toUpperCase();
    const flatReqHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(outHeaders)) {
      if (typeof v === "string") flatReqHeaders[k] = v;
      else if (Array.isArray(v)) flatReqHeaders[k] = v.join(", ");
    }

    const transportModule = isHttps ? https : http;
    const proxyReq = transportModule.request(
      {
        hostname: upstream.hostname,
        port: upstreamPort,
        path: forwardPath,
        method,
        headers: outHeaders,
        ...(isHttps ? { rejectUnauthorized: false } : {}),
      },
      (proxyRes) => {
        const statusCode = proxyRes.statusCode || 502;
        const statusMessage = proxyRes.statusMessage || "";
        const contentType = String(proxyRes.headers["content-type"] || "");
        const contentEncoding = String(proxyRes.headers["content-encoding"] || "");
        const isHtml = contentType.toLowerCase().includes("text/html");
        const isRuntimeEnvJs =
          !isHtml && statusCode >= 200 && statusCode < 300 && isRuntimeEnvRequest(forwardPath);
        const shouldRewriteBody = isHtml || isRuntimeEnvJs;
        const captureNet =
          !shouldRewriteBody && shouldCaptureNetwork(method, forwardPath, req.headers, contentType);

        let monitorReqId: string | undefined;
        if (captureNet) {
          monitorReqId = this.options.networkMonitor.recordRequest({
            url: fullUpstreamUrl,
            method,
            resourceType: String(req.headers["x-requested-with"] || "").toLowerCase() === "xmlhttprequest"
              ? "XHR"
              : "Fetch",
            requestHeaders: flatReqHeaders,
            postData:
              reqBody && reqBodyBytes <= MAX_CAPTURE_BODY_BYTES
                ? reqBody.toString("utf-8")
                : undefined,
          });
        }

        const respHeaders: http.OutgoingHttpHeaders = {};
        const flatRespHeaders: Record<string, string> = {};
        const responseTouchedCookieNames = new Set<string>();

        for (const [key, value] of Object.entries(proxyRes.headers)) {
          if (value === undefined) continue;
          const lower = key.toLowerCase();
          if (lower === "x-frame-options") continue;
          if (lower === "transfer-encoding" && shouldRewriteBody) continue;
          if (lower === "content-encoding" && shouldRewriteBody) continue;
          if (lower === "content-length" && shouldRewriteBody) continue;
          if (isRuntimeEnvJs && (lower === "etag" || lower === "last-modified")) continue;

          if (lower === "set-cookie") {
            const list = Array.isArray(value) ? value : [value];
            if (this.options.cookieJar) {
              const touched = this.options.cookieJar.ingestSetCookieHeaders(
                this.options.slotId,
                primaryTargetOrigin,
                list
              );
              for (const name of touched) {
                responseTouchedCookieNames.add(name);
              }
            }
            const rewritten = list.map((c) => rewriteSetCookieHeader(c, this.cookiePrefix));
            respHeaders["set-cookie"] = rewritten;
            flatRespHeaders["set-cookie"] = rewritten.join("; ");
            continue;
          }
          if (lower === "content-security-policy" || lower === "content-security-policy-report-only") {
            const raw = Array.isArray(value) ? value.join("; ") : value;
            const rewritten = rewriteCspHeader(raw, this.options.studioPort);
            respHeaders[key] = rewritten;
            flatRespHeaders[lower] = rewritten;
            continue;
          }
          if (lower === "location" && typeof value === "string") {
            const rewritten = rewriteLocationHeader(
              value,
              upstream.origin,
              proxyOrigin,
              primaryTargetOrigin
            );
            respHeaders["location"] = rewritten;
            flatRespHeaders["location"] = rewritten;
            continue;
          }

          respHeaders[key] = value;
          flatRespHeaders[lower] = Array.isArray(value) ? value.join(", ") : String(value);
        }

        if (isHtml && this.options.cookieJar) {
          const syncHeaders = this.options.cookieJar.getBrowserSyncSetCookieHeaders(
            this.options.slotId,
            primaryTargetOrigin,
            strippedBrowserCookies,
            this.cookiePrefix,
            responseTouchedCookieNames
          );
          if (syncHeaders.length > 0) {
            const existing = respHeaders["set-cookie"];
            const existingList = Array.isArray(existing)
              ? existing
              : typeof existing === "string"
                ? [existing]
                : [];
            const combined = [...existingList, ...syncHeaders];
            respHeaders["set-cookie"] = combined;
            flatRespHeaders["set-cookie"] = combined.join("; ");
          }
        }

        if (shouldRewriteBody) {
          const chunks: Buffer[] = [];
          proxyRes.on("data", (chunk: Buffer) => chunks.push(chunk));
          proxyRes.on("end", async () => {
            try {
              const rawBuf = Buffer.concat(chunks);
              const decoded = await decompressBody(rawBuf, contentEncoding);
              const text = decoded.toString("utf-8");
              let transformed: string;
              if (isHtml) {
                const envRewritten = rewriteRuntimeEnvInHtml(text, proxyOrigin);
                transformed = injectBridgeIntoHtml(envRewritten);
              } else {
                transformed = rewriteRuntimeEnvJs(text, proxyOrigin);
                respHeaders["cache-control"] = "no-store";
              }
              const outBuf = Buffer.from(transformed, "utf-8");
              respHeaders["content-length"] = String(outBuf.length);
              res.writeHead(statusCode, statusMessage, respHeaders);
              res.end(outBuf);
            } catch (err: any) {
              if (!res.headersSent) {
                res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
              }
              res.end(`Studio 反代处理响应失败: ${err?.message || err}`);
            }
          });
          return;
        }

        res.writeHead(statusCode, statusMessage, respHeaders);
        if (captureNet && monitorReqId) {
          const capturedChunks: Buffer[] = [];
          let capturedBytes = 0;
          proxyRes.on("data", (chunk: Buffer) => {
            if (capturedBytes < MAX_CAPTURE_BODY_BYTES) {
              capturedChunks.push(chunk);
              capturedBytes += chunk.length;
            }
          });
          proxyRes.on("end", async () => {
            try {
              const rawBuf = Buffer.concat(capturedChunks);
              const decoded = await decompressBody(rawBuf, contentEncoding);
              this.options.networkMonitor.recordResponse(monitorReqId!, {
                status: statusCode,
                statusText: statusMessage,
                mimeType: contentType.split(";")[0]?.trim(),
                responseHeaders: flatRespHeaders,
                responseBody: decoded.toString("utf-8"),
                encodedDataLength: rawBuf.length,
              });
            } catch {
              this.options.networkMonitor.recordResponse(monitorReqId!, {
                status: statusCode,
                statusText: statusMessage,
                mimeType: contentType.split(";")[0]?.trim(),
                responseHeaders: flatRespHeaders,
              });
            }
          });
        }
        proxyRes.pipe(res);
      }
    );

    proxyReq.on("error", (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { "Content-Type": "text/html; charset=utf-8" });
        res.end(
          `<!doctype html><html><head><meta charset="utf-8"><script src="/__studio_bridge__.js"></script></head><body style="background:#0d1117;color:#e6edf3;font-family:sans-serif;padding:24px;"><h3>无法连接到上游目标 ${upstream.origin}</h3><p style="color:#8b949e">${err.message}</p></body></html>`
        );
      } else {
        res.end();
      }
    });

    if (reqBody && reqBody.length > 0) {
      proxyReq.write(reqBody);
    }
    proxyReq.end();
  }

  private handleUpgrade(
    req: http.IncomingMessage,
    clientSocket: net.Socket,
    head: Buffer
  ): void {
    if (!this.targetUrlObj) {
      clientSocket.destroy();
      return;
    }

    const upstream = this.targetUrlObj;
    const isHttps = upstream.protocol === "https:";
    const upstreamPort = upstream.port ? parseInt(upstream.port, 10) : isHttps ? 443 : 80;

    const connectOpts = {
      host: upstream.hostname,
      port: upstreamPort,
    };

    const upstreamSocket = isHttps
      ? tls.connect({ ...connectOpts, servername: upstream.hostname, rejectUnauthorized: false })
      : net.connect(connectOpts);

    const onError = () => {
      try {
        clientSocket.destroy();
      } catch {}
      try {
        upstreamSocket.destroy();
      } catch {}
    };

    clientSocket.on("error", onError);
    upstreamSocket.on("error", onError);

    upstreamSocket.on("connect", () => {
      const strippedBrowserCookies = rewriteOutgoingCookieHeader(
        req.headers.cookie,
        this.cookiePrefix
      );
      const outgoingCookie = this.options.cookieJar
        ? this.options.cookieJar.mergeOutgoingCookieHeader(
            this.options.slotId,
            upstream.origin,
            strippedBrowserCookies
          )
        : strippedBrowserCookies;

      const lines: string[] = [`${req.method || "GET"} ${req.url || "/"} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i];
        const value = req.rawHeaders[i + 1];
        const lower = name.toLowerCase();
        if (lower === "host") {
          lines.push(`Host: ${upstream.host}`);
        } else if (lower === "origin") {
          lines.push(`Origin: ${upstream.origin}`);
        } else if (lower === "cookie") {
          continue;
        } else {
          lines.push(`${name}: ${value}`);
        }
      }
      if (outgoingCookie) {
        lines.push(`Cookie: ${outgoingCookie}`);
      }
      lines.push("", "");
      upstreamSocket.write(lines.join("\r\n"));
      if (head && head.length > 0) {
        upstreamSocket.write(head);
      }
      upstreamSocket.pipe(clientSocket);
      clientSocket.pipe(upstreamSocket);
    });
  }
}
