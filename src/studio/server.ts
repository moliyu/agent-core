import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import { setActiveBrowserSessionProvider } from "../bridge/page-transport.js";
import { WorkspaceContext } from "../workspace/context.js";
import { StudioApprovalGate } from "./approval-gate.js";
import { StudioBridgeHub } from "./bridge-hub.js";
import {
  appendAttachmentsToPrompt,
  buildStudioContextSnapshot,
  injectInvokedSkillToPrompt,
  parseSlashSkillInvocation,
  prependStudioContext,
} from "./context-snapshot.js";
import { StudioCookieJar } from "./cookie-jar.js";
import { StudioEnvironmentStore, resolveStudioHomeDir } from "./env-store.js";
import { SkillStoreError, StudioSkillStore } from "./skill-store.js";
import { StudioMcpHttpHandler } from "./mcp-http.js";
import {
  STUDIO_UPSTREAM_PREFIX,
  StudioReverseProxy,
  encodeUpstreamOrigin,
  getSlotCookiePrefix,
} from "./reverse-proxy.js";
import {
  createDefaultEngineRegistry,
  EngineRegistry,
} from "./runners/index.js";
import { StudioSessionStore } from "./session-store.js";
import {
  appendTextDelta,
  appendThinkingDelta,
  applyToolResult,
  applyToolStart,
} from "./timeline.js";
import type {
  AgentEngineId,
  AgentProbeResult,
  AgentRunner,
  AttachmentRef,
  PermissionProfile,
  PersistedChatMessage,
  PickedElementInfo,
  StudioAgentEvent,
  StudioSessionRecord,
  StudioSlotId,
} from "./types.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface StudioServerOptions {
  host?: string;
  port?: number;
  idePort?: number;
  appPort?: number;
  ideUrl?: string;
  appUrl?: string;
  workspaceDir?: string;
  staticUiDir?: string;
  envStorePath?: string;
  sessionsDir?: string;
  attachmentsDir?: string;
  cookiesDir?: string;
  engineRegistry?: EngineRegistry;
  runners?: Record<AgentEngineId, AgentRunner>;
  /** 单轮墙钟超时（毫秒），0 表示禁用；默认读 OASIS_STUDIO_TURN_TIMEOUT_MS 或 240000ms */
  turnTimeoutMs?: number;
}

export interface StudioStartResult {
  host: string;
  port: number;
  idePort: number;
  appPort: number;
  studioUrl: string;
  ideProxyUrl: string;
  appProxyUrl: string;
  mcpUrl: string;
  mcpToken: string;
  authToken: string;
  workspaceDir: string;
  envStorePath: string;
  sessionsDir: string;
}

export function resolveDefaultStudioWorkspaceDir(): string {
  return path.join(resolveStudioHomeDir(), "workspace");
}

export function resolveStudioWorkspaceDir(
  explicitDir?: string,
  baseCwd: string = process.cwd()
): string {
  const trimmed = typeof explicitDir === "string" ? explicitDir.trim() : "";
  if (trimmed) {
    return path.resolve(baseCwd, trimmed);
  }
  return resolveDefaultStudioWorkspaceDir();
}

export const DEFAULT_STUDIO_TURN_TIMEOUT_MS = 240_000;

export function resolveStudioTurnTimeoutMs(
  envValue: string | undefined = process.env.OASIS_STUDIO_TURN_TIMEOUT_MS
): number {
  if (envValue === undefined || envValue.trim() === "") {
    return DEFAULT_STUDIO_TURN_TIMEOUT_MS;
  }
  const parsed = Number(envValue.trim());
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_STUDIO_TURN_TIMEOUT_MS;
  }
  return Math.floor(parsed);
}

interface ActiveTurn {
  turnId: string;
  sessionId: string;
  abortController: AbortController;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

export function resolveSlotNavigateUrl(
  rawInput: string,
  targetUrl: string,
  proxyPort: number
): string | null {
  const trimmed = (rawInput || "").trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith("javascript:") ||
    lower.startsWith("data:") ||
    lower.startsWith("blob:")
  ) {
    return null;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return null;
    }
    if (targetUrl) {
      try {
        const targetOrigin = new URL(targetUrl).origin.toLowerCase();
        if (parsed.origin.toLowerCase() === targetOrigin) {
          return `${parsed.pathname}${parsed.search}${parsed.hash}`;
        }
      } catch {
        // ignore invalid targetUrl
      }
    }
    const hostLower = parsed.hostname.toLowerCase();
    const isLocalHost =
      hostLower === "localhost" ||
      hostLower === "127.0.0.1" ||
      hostLower === "[::1]" ||
      hostLower.endsWith(".localhost");
    if (isLocalHost && parsed.port === String(proxyPort)) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
    const encoded = encodeUpstreamOrigin(parsed.origin);
    return `${STUDIO_UPSTREAM_PREFIX}${encoded}${parsed.pathname}${parsed.search}${parsed.hash}`;
  }
  if (trimmed.startsWith("/") || trimmed.startsWith("#")) {
    return trimmed;
  }
  return `/${trimmed}`;
}

export function isLoopbackHost(host: string): boolean {
  const h = (host || "").trim().toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "::1";
}

export function isAllowedLocalHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) return true;
  const hostname = hostHeader.replace(/:\d+$/, "").trim().toLowerCase();
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]" ||
    hostname === "::1" ||
    hostname.endsWith(".localhost")
  );
}

export function timingSafeTokenEqual(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, "utf-8");
  const b = Buffer.from(expected, "utf-8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function isJsonContentType(header: string | string[] | undefined): boolean {
  const raw = Array.isArray(header) ? header[0] : header;
  if (typeof raw !== "string") return false;
  const mediaType = raw.split(";")[0].trim().toLowerCase();
  return mediaType === "application/json";
}

function hasRequestBody(req: http.IncomingMessage): boolean {
  const contentLength = req.headers["content-length"];
  if (contentLength !== undefined) {
    const val = Array.isArray(contentLength) ? contentLength[0] : contentLength;
    const parsed = Number(String(val).trim());
    if (!Number.isFinite(parsed) || parsed > 0) return true;
  }
  if (req.headers["transfer-encoding"] !== undefined) {
    return true;
  }
  return false;
}

export function isAllowedStudioOrigin(
  req: http.IncomingMessage,
  listenHost: string,
  boundPort: number
): { ok: true } | { ok: false; reason: string } {
  const secFetchSiteRaw = req.headers["sec-fetch-site"];
  const secFetchSite = (
    Array.isArray(secFetchSiteRaw) ? secFetchSiteRaw[0] : secFetchSiteRaw || ""
  )
    .trim()
    .toLowerCase();
  if (secFetchSite === "cross-site") {
    return { ok: false, reason: "Forbidden: cross-site request blocked" };
  }

  if (req.headers.origin !== undefined) {
    const originRaw = (
      Array.isArray(req.headers.origin) ? req.headers.origin[0] : req.headers.origin
    ).trim();
    if (!originRaw || originRaw.toLowerCase() === "null") {
      return { ok: false, reason: "Forbidden: untrusted Origin header" };
    }
    let parsedOrigin: URL;
    try {
      parsedOrigin = new URL(originRaw);
    } catch {
      return { ok: false, reason: "Forbidden: invalid Origin header" };
    }
    const normalized = parsedOrigin.origin.toLowerCase();
    if (isLoopbackHost(listenHost)) {
      const allowed = new Set([
        `http://127.0.0.1:${boundPort}`,
        `http://localhost:${boundPort}`,
        `http://[::1]:${boundPort}`,
      ]);
      if (!allowed.has(normalized)) {
        return { ok: false, reason: "Forbidden: untrusted Origin header" };
      }
    } else {
      const reqHost = (req.headers.host || "").trim().toLowerCase();
      if (!reqHost) {
        return { ok: false, reason: "Forbidden: missing Host header for Origin check" };
      }
      if (normalized !== `http://${reqHost}` && normalized !== `https://${reqHost}`) {
        return { ok: false, reason: "Forbidden: untrusted Origin header" };
      }
    }
  }

  return { ok: true };
}

export function injectStudioTokenMeta(html: string, token: string): string {
  const metaTag = `<meta name="oasis-studio-token" content="${token}" />`;
  if (/<\/head>/i.test(html)) {
    return html.replace(/<\/head>/i, `    ${metaTag}\n  </head>`);
  }
  return `${metaTag}\n${html}`;
}

async function findAvailablePort(
  preferredPort: number,
  host: string,
  exclude: Set<number> = new Set(),
  maxAttempts = 30
): Promise<number> {
  if (preferredPort === 0) return 0;
  for (let offset = 0; offset < maxAttempts; offset++) {
    const candidate = preferredPort + offset;
    if (exclude.has(candidate)) continue;
    const free = await new Promise<boolean>((resolve) => {
      const tester = net.createServer();
      tester.once("error", () => resolve(false));
      tester.once("listening", () => {
        tester.close(() => resolve(true));
      });
      tester.listen(candidate, host);
    });
    if (free) return candidate;
  }
  throw new Error(`无法在 ${host} 上找到可用端口（起始端口 ${preferredPort}）`);
}

const ALLOWED_IMAGE_MIME_TO_EXT: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

const EXT_TO_IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10MB
const MAX_ATTACHMENT_BODY_BYTES = 16 * 1024 * 1024; // 16MB JSON body cap

function isSafeAttachmentId(id: string): boolean {
  return /^[a-zA-Z0-9_-]{1,80}$/.test(id);
}

function sanitizePickedElements(raw: unknown): PickedElementInfo[] {
  if (!Array.isArray(raw)) return [];
  const out: PickedElementInfo[] = [];
  for (const item of raw.slice(0, 12)) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, any>;
    const rectRaw = obj.rect && typeof obj.rect === "object" ? obj.rect : {};
    const slotId: StudioSlotId | undefined =
      obj.slotId === "ide" || obj.slotId === "app" ? obj.slotId : undefined;
    out.push({
      ...(slotId ? { slotId } : {}),
      ...(typeof obj.nodeId === "string" && obj.nodeId.trim()
        ? { nodeId: obj.nodeId.trim().slice(0, 80) }
        : {}),
      ...(typeof obj.componentName === "string" && obj.componentName.trim()
        ? { componentName: obj.componentName.trim().slice(0, 80) }
        : {}),
      tagName:
        typeof obj.tagName === "string" && obj.tagName.trim()
          ? obj.tagName.trim().toLowerCase().slice(0, 40)
          : "div",
      ...(typeof obj.text === "string" && obj.text.trim()
        ? { text: obj.text.trim().slice(0, 60) }
        : {}),
      selector: typeof obj.selector === "string" ? obj.selector.slice(0, 200) : "",
      ...(typeof obj.parentNodeId === "string" && obj.parentNodeId.trim()
        ? { parentNodeId: obj.parentNodeId.trim().slice(0, 80) }
        : {}),
      ...(typeof obj.parentComponentName === "string" && obj.parentComponentName.trim()
        ? { parentComponentName: obj.parentComponentName.trim().slice(0, 80) }
        : {}),
      rect: {
        x: Number.isFinite(Number(rectRaw.x)) ? Math.round(Number(rectRaw.x)) : 0,
        y: Number.isFinite(Number(rectRaw.y)) ? Math.round(Number(rectRaw.y)) : 0,
        width: Number.isFinite(Number(rectRaw.width)) ? Math.round(Number(rectRaw.width)) : 0,
        height: Number.isFinite(Number(rectRaw.height)) ? Math.round(Number(rectRaw.height)) : 0,
      },
      url: typeof obj.url === "string" ? obj.url.slice(0, 500) : "",
      ...(typeof obj.pickedAt === "number" ? { pickedAt: obj.pickedAt } : {}),
    });
  }
  return out;
}

function sanitizeAttachments(raw: unknown): AttachmentRef[] {
  if (!Array.isArray(raw)) return [];
  const out: AttachmentRef[] = [];
  for (const item of raw.slice(0, 10)) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, any>;
    const id = typeof obj.id === "string" ? obj.id.trim() : "";
    const filePath = typeof obj.path === "string" ? obj.path.trim() : "";
    const mimeType = typeof obj.mimeType === "string" ? obj.mimeType.trim().toLowerCase() : "";
    if (!id || !filePath || !ALLOWED_IMAGE_MIME_TO_EXT[mimeType]) continue;
    const name =
      typeof obj.name === "string" && obj.name.trim()
        ? obj.name.trim().slice(0, 120)
        : path.basename(filePath);
    const size = Number.isFinite(Number(obj.size)) ? Math.max(0, Math.round(Number(obj.size))) : 0;
    out.push({
      id,
      name,
      path: filePath,
      mimeType,
      size,
      url: `/api/attachments/${id}`,
    });
  }
  return out;
}

async function readJsonBody(
  req: http.IncomingMessage,
  maxBytes = 2 * 1024 * 1024,
  opts?: { allowEmptyWithoutContentType?: boolean }
): Promise<any> {
  const hasCt = req.headers["content-type"] !== undefined;
  if (hasCt) {
    if (!isJsonContentType(req.headers["content-type"])) {
      const err: any = new Error("Unsupported Media Type: Content-Type must be application/json");
      err.statusCode = 415;
      throw err;
    }
  } else if (!hasRequestBody(req) && opts?.allowEmptyWithoutContentType) {
    return {};
  } else {
    const err: any = new Error("Unsupported Media Type: Content-Type must be application/json");
    err.statusCode = 415;
    throw err;
  }

  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    total += buf.length;
    if (total > maxBytes) {
      const err: any = new Error("请求体过大");
      err.statusCode = 413;
      throw err;
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf-8").trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

export class StudioServer {
  private readonly host: string;
  private readonly workspaceDir: string;
  private readonly staticUiDir: string;
  private readonly authToken: string;
  private readonly mcpToken: string;
  private readonly engineRegistry: EngineRegistry;
  private readonly envStore: StudioEnvironmentStore;
  private readonly cookieJar: StudioCookieJar;
  private readonly sessionStore: StudioSessionStore;
  private readonly skillStore: StudioSkillStore;
  private readonly attachmentsDir: string;

  private httpServer: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private uiClients = new Set<WebSocket>();
  private sseClients = new Set<http.ServerResponse>();

  private bridgeHub: StudioBridgeHub;
  private approvalGate: StudioApprovalGate;
  private mcpHandler: StudioMcpHttpHandler;
  private ideProxy: StudioReverseProxy | null = null;
  private appProxy: StudioReverseProxy | null = null;

  private boundPort = 3800;
  private boundIdePort = 3801;
  private boundAppPort = 3802;
  private activeSlot: StudioSlotId = "ide";
  private ideUrl: string;
  private appUrl: string;

  private sessionId: string = `sess-${crypto.randomBytes(6).toString("hex")}`;
  private engineSessionIds = new Map<AgentEngineId, string>();
  private activeTurn: ActiveTurn | null = null;
  private cachedEngines: AgentProbeResult[] | null = null;

  constructor(private readonly options: StudioServerOptions = {}) {
    this.host = (options.host || "127.0.0.1").trim();
    this.workspaceDir = resolveStudioWorkspaceDir(options.workspaceDir);
    fs.mkdirSync(this.workspaceDir, { recursive: true });
    const workspace = WorkspaceContext.findAndLoad(this.workspaceDir);
    const startupIdeUrl = options.ideUrl ?? workspace.config.editor.url ?? "";
    const startupAppUrl = options.appUrl ?? workspace.config.preview?.url ?? "";
    this.envStore = new StudioEnvironmentStore({
      storagePath: options.envStorePath,
      startupIdeUrl: startupIdeUrl || undefined,
      startupAppUrl: startupAppUrl || undefined,
    });
    this.cookieJar = new StudioCookieJar({
      cookiesDir: options.cookiesDir,
    });
    const activeEnv = this.envStore.getActive();
    this.ideUrl = activeEnv?.ideUrl ?? startupIdeUrl;
    this.appUrl = activeEnv?.appUrl ?? startupAppUrl;
    this.staticUiDir =
      options.staticUiDir || path.resolve(__dirname, "..", "studio-ui");
    this.authToken = crypto.randomBytes(32).toString("hex");
    this.mcpToken = crypto.randomBytes(32).toString("hex");

    if (options.engineRegistry) {
      this.engineRegistry = options.engineRegistry;
    } else if (options.runners) {
      const reg = new EngineRegistry();
      for (const [id, runner] of Object.entries(options.runners)) {
        reg.register({
          id,
          label: runner.displayName,
          description: runner.displayName,
          models: [],
          defaultModel: "",
          supportsMcp: true,
          detect: async () => {
            const p = await runner.probe();
            return {
              installed: p.installed,
              version: p.version,
              binaryPath: p.binaryPath,
              error: p.error,
            };
          },
          createRunner: () => runner,
        });
      }
      this.engineRegistry = reg;
    } else {
      this.engineRegistry = createDefaultEngineRegistry();
    }

    const defaultEngine = this.engineRegistry.list()[0]?.id || "codex";
    this.sessionStore = new StudioSessionStore({
      sessionsDir: options.sessionsDir,
      defaultEngine,
    });
    this.skillStore = new StudioSkillStore(this.workspaceDir);
    this.attachmentsDir = options.attachmentsDir
      ? path.resolve(options.attachmentsDir)
      : path.join(resolveStudioHomeDir(), "attachments");
    const recentSession = this.sessionStore.getMostRecentSession();
    if (recentSession) {
      this.sessionId = recentSession.id;
      this.restoreEngineSessionsFromRecord(recentSession);
    } else {
      const initialSession = this.sessionStore.createSession({ engine: defaultEngine });
      this.sessionId = initialSession.id;
    }

    this.approvalGate = new StudioApprovalGate((ev) => {
      this.broadcastUi({ type: "agent_event", event: ev });
    });

    this.bridgeHub = new StudioBridgeHub({
      onSlotStateChange: () => {
        this.broadcastState();
      },
      onActivateSlot: (slotId) => {
        this.activeSlot = slotId;
        this.broadcastState();
      },
      onOpenSlotUrl: async (slotId, url) => {
        await this.updateSlotTarget(slotId, url);
      },
      onElementPicked: (slotId, element) => {
        this.broadcastUi({ type: "element_picked", slotId, element });
        this.broadcastSse("element_picked", { slotId, element });
      },
      onPickerStateChange: (slotId, active, reason) => {
        this.broadcastUi({ type: "picker_state", slotId, active, reason });
        this.broadcastSse("picker_state", { slotId, active, reason });
      },
    });

    this.mcpHandler = new StudioMcpHttpHandler({
      workspaceDir: this.workspaceDir,
      mcpToken: this.mcpToken,
      authToken: this.authToken,
      bridgeHub: this.bridgeHub,
      approvalGate: this.approvalGate,
      getActiveSessionId: () => this.activeTurn?.sessionId || this.sessionId,
      getActiveTurnId: () => this.activeTurn?.turnId,
      onToolActivity: (act) => {
        this.broadcastUi({ type: "mcp_activity", activity: act });
      },
    });
  }

  public async start(): Promise<StudioStartResult> {
    const usedPorts = new Set<number>();
    const preferredMain = this.options.port ?? 3800;
    this.boundPort = await findAvailablePort(preferredMain, this.host, usedPorts);
    if (this.boundPort > 0) usedPorts.add(this.boundPort);

    const preferredIde = this.options.idePort ?? (this.boundPort > 0 ? this.boundPort + 1 : 0);
    this.boundIdePort = await findAvailablePort(preferredIde, this.host, usedPorts);
    if (this.boundIdePort > 0) usedPorts.add(this.boundIdePort);

    const preferredApp =
      this.options.appPort ?? (this.boundIdePort > 0 ? this.boundIdePort + 1 : 0);
    this.boundAppPort = await findAvailablePort(preferredApp, this.host, usedPorts);
    if (this.boundAppPort > 0) usedPorts.add(this.boundAppPort);

    // 1. 启动主 HTTP + WS 服务
    const httpServer = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });
    const wss = new WebSocketServer({ noServer: true });

    httpServer.on("upgrade", (req, socket, head) => {
      const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
      if (reqUrl.pathname === "/ws/bridge") {
        const slot = reqUrl.searchParams.get("slot") || "";
        const token = reqUrl.searchParams.get("token") || "";
        if (!this.bridgeHub.validateSlotConnection(slot, token)) {
          socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
          socket.destroy();
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          this.bridgeHub.attachSocket(slot, ws);
        });
        return;
      }

      if (reqUrl.pathname === "/ws/ui") {
        if (isLoopbackHost(this.host) && !isAllowedLocalHostHeader(req.headers.host)) {
          socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
          socket.destroy();
          return;
        }
        const originCheck = isAllowedStudioOrigin(req, this.host, this.boundPort);
        if (!originCheck.ok) {
          socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
          socket.destroy();
          return;
        }
        const headerToken = Array.isArray(req.headers["x-studio-token"])
          ? req.headers["x-studio-token"][0]
          : req.headers["x-studio-token"] || "";
        const queryToken = reqUrl.searchParams.get("token") || "";
        if (
          !timingSafeTokenEqual(headerToken.trim(), this.authToken) &&
          !timingSafeTokenEqual(queryToken.trim(), this.authToken)
        ) {
          socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
          socket.destroy();
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          this.attachUiSocket(ws);
        });
        return;
      }

      socket.destroy();
    });

    await new Promise<void>((resolve, reject) => {
      httpServer.once("error", reject);
      httpServer.listen(this.boundPort, this.host, () => {
        httpServer.off("error", reject);
        const addr = httpServer.address();
        if (addr && typeof addr === "object") {
          this.boundPort = addr.port;
        }
        resolve();
      });
    });

    this.httpServer = httpServer;
    this.wss = wss;

    // 2. 注册并启动 IDE / App 反向代理
    const ideToken = this.bridgeHub.registerSlot("ide", this.boundIdePort, this.ideUrl);
    const appToken = this.bridgeHub.registerSlot("app", this.boundAppPort, this.appUrl);

    this.ideProxy = new StudioReverseProxy({
      slotId: "ide",
      host: this.host,
      port: this.boundIdePort,
      studioPort: this.boundPort,
      slotToken: ideToken,
      targetUrl: this.ideUrl,
      networkMonitor: this.bridgeHub.getNetworkMonitor("ide"),
      cookieJar: this.cookieJar,
    });
    this.boundIdePort = await this.ideProxy.start();
    this.bridgeHub.registerSlot("ide", this.boundIdePort, this.ideUrl);

    this.appProxy = new StudioReverseProxy({
      slotId: "app",
      host: this.host,
      port: this.boundAppPort,
      studioPort: this.boundPort,
      slotToken: appToken,
      targetUrl: this.appUrl,
      networkMonitor: this.bridgeHub.getNetworkMonitor("app"),
      cookieJar: this.cookieJar,
    });
    this.boundAppPort = await this.appProxy.start();
    this.bridgeHub.registerSlot("app", this.boundAppPort, this.appUrl);

    // 重新同步正确的 slotToken 到 proxy（确保 port=0 分配后 token 保持一致）
    // registerSlot 复用 existing 时保持相同网络监听，这里我们需要确保 token 一致：
    // 由于上面第一次 registerSlot 已创建 token 并传给 proxy，第二次无需重生成 token，直接更新 port 即可。
    // 修正：在 proxy.start() 之后仅在 port 变化时更新 snapshot 的 proxyPort。
    this.syncProxyTokens(ideToken, appToken);

    // 注册全局活跃 BrowserSessionProvider，使所有离线/Admin 工具自动走 Studio 内嵌通道
    setActiveBrowserSessionProvider(this.bridgeHub);

    // 后台预探测 CLI 可用性
    void this.probeEngines().catch(() => {});

    const displayHost = this.host === "0.0.0.0" ? "localhost" : this.host === "127.0.0.1" ? "localhost" : this.host;
    return {
      host: this.host,
      port: this.boundPort,
      idePort: this.boundIdePort,
      appPort: this.boundAppPort,
      studioUrl: `http://${displayHost}:${this.boundPort}`,
      ideProxyUrl: `http://localhost:${this.boundIdePort}`,
      appProxyUrl: `http://localhost:${this.boundAppPort}`,
      mcpUrl: `http://127.0.0.1:${this.boundPort}/mcp`,
      mcpToken: this.mcpToken,
      authToken: this.authToken,
      workspaceDir: this.workspaceDir,
      envStorePath: this.envStore.storagePath,
      sessionsDir: this.sessionStore.sessionsDir,
    };
  }

  private restoreEngineSessionsFromRecord(record: StudioSessionRecord): void {
    this.engineSessionIds.clear();
    if (record.engineSessionIds) {
      for (const [eng, sid] of Object.entries(record.engineSessionIds)) {
        if (sid) this.engineSessionIds.set(eng, sid);
      }
    }
    if (record.engineSessionId && !this.engineSessionIds.has(record.engine)) {
      this.engineSessionIds.set(record.engine, record.engineSessionId);
    }
  }

  private createAndActivateNewSession(engine?: AgentEngineId, model?: string): StudioSessionRecord {
    if (this.activeTurn) {
      this.activeTurn.abortController.abort();
      this.activeTurn = null;
    }
    this.approvalGate.abortAll("已新建会话");
    const defaultEngine = engine?.trim() || this.engineRegistry.list()[0]?.id || "codex";
    const created = this.sessionStore.createSession({
      engine: defaultEngine,
      model: model?.trim() || undefined,
    });
    this.sessionId = created.id;
    this.engineSessionIds.clear();
    this.broadcastState();
    return created;
  }

  private syncProxyTokens(ideToken: string, appToken: string): void {
    // 保持 bridgeHub 的 slot token 与 proxy 内联脚本一致
    const hubAny = this.bridgeHub as any;
    const ideSlot = hubAny.slots?.get("ide");
    if (ideSlot) {
      ideSlot.token = ideToken;
      ideSlot.proxyPort = this.boundIdePort;
    }
    const appSlot = hubAny.slots?.get("app");
    if (appSlot) {
      appSlot.token = appToken;
      appSlot.proxyPort = this.boundAppPort;
    }
  }

  public getAuthToken(): string {
    return this.authToken;
  }

  public getBridgeHub(): StudioBridgeHub {
    return this.bridgeHub;
  }

  public getApprovalGate(): StudioApprovalGate {
    return this.approvalGate;
  }

  public getStatePayload() {
    const envSnap = this.envStore.getSnapshot();
    const fallbackEngines: AgentProbeResult[] = this.engineRegistry.list().map((d) => ({
      id: d.id,
      name: d.label,
      label: d.label,
      description: d.description,
      models: d.models,
      defaultModel: d.defaultModel,
      supportsMcp: d.supportsMcp,
      mcpModeDescription: d.mcpModeDescription,
      installed: false,
    }));
    return {
      host: this.host,
      port: this.boundPort,
      idePort: this.boundIdePort,
      appPort: this.boundAppPort,
      ideUrl: this.ideUrl,
      appUrl: this.appUrl,
      activeEnvId: envSnap.activeEnvId,
      environments: envSnap.environments,
      activeSlot: this.activeSlot,
      workspaceDir: this.workspaceDir,
      sessionId: this.sessionId,
      sessions: this.sessionStore.listSummaries(),
      running: Boolean(this.activeTurn),
      slots: this.bridgeHub.getSnapshots(),
      engines: this.cachedEngines || fallbackEngines,
      pendingApprovals: this.approvalGate.listPending(),
    };
  }

  public getSessionStore(): StudioSessionStore {
    return this.sessionStore;
  }

  public async probeEngines(force = false): Promise<AgentProbeResult[]> {
    if (!force && this.cachedEngines) return this.cachedEngines;
    const res = await this.engineRegistry.probeAll({ force });
    this.cachedEngines = res;
    this.broadcastState();
    return res;
  }

  public getEnvironmentStore(): StudioEnvironmentStore {
    return this.envStore;
  }

  public getEngineRegistry(): EngineRegistry {
    return this.engineRegistry;
  }

  public async updateSlotTarget(slotId: StudioSlotId, url: string): Promise<void> {
    const trimmed = (url || "").trim();
    if (slotId === "ide") {
      this.ideUrl = trimmed;
      this.ideProxy?.setTargetUrl(trimmed);
      this.bridgeHub.setSlotTargetUrl("ide", trimmed);
    } else {
      this.appUrl = trimmed;
      this.appProxy?.setTargetUrl(trimmed);
      this.bridgeHub.setSlotTargetUrl("app", trimmed);
    }
    this.broadcastUi({ type: "reload_slot", slotId });
    this.broadcastState();
  }

  private async applyEnvironmentTargets(ideUrl: string, appUrl: string): Promise<void> {
    const nextIde = (ideUrl || "").trim();
    const nextApp = (appUrl || "").trim();
    const ideChanged = nextIde !== this.ideUrl;
    const appChanged = nextApp !== this.appUrl;

    this.ideUrl = nextIde;
    this.ideProxy?.setTargetUrl(nextIde);
    this.bridgeHub.setSlotTargetUrl("ide", nextIde);

    this.appUrl = nextApp;
    this.appProxy?.setTargetUrl(nextApp);
    this.bridgeHub.setSlotTargetUrl("app", nextApp);

    if (ideChanged) {
      this.broadcastUi({ type: "reload_slot", slotId: "ide" });
    }
    if (appChanged) {
      this.broadcastUi({ type: "reload_slot", slotId: "app" });
    }
    this.broadcastState();
  }

  public async stop(): Promise<void> {
    if (this.activeTurn) {
      this.activeTurn.abortController.abort();
      this.activeTurn = null;
    }
    this.approvalGate.abortAll("Studio Server 正在关闭");
    this.bridgeHub.closeAll();
    setActiveBrowserSessionProvider(null);

    for (const ws of this.uiClients) {
      try {
        ws.close();
      } catch {}
    }
    this.uiClients.clear();

    for (const sseRes of this.sseClients) {
      try {
        sseRes.end();
      } catch {}
    }
    this.sseClients.clear();

    await this.mcpHandler.closeAll();
    await this.ideProxy?.stop();
    await this.appProxy?.stop();
    this.ideProxy = null;
    this.appProxy = null;

    if (this.wss) {
      this.wss.close();
      this.wss = null;
    }
    if (this.httpServer) {
      const s = this.httpServer;
      this.httpServer = null;
      await new Promise<void>((resolve) => {
        s.close(() => resolve());
        s.closeAllConnections?.();
      });
    }
  }

  private attachUiSocket(ws: WebSocket): void {
    this.uiClients.add(ws);
    try {
      ws.send(JSON.stringify({ type: "studio_state", state: this.getStatePayload() }));
    } catch {}
    ws.on("close", () => {
      this.uiClients.delete(ws);
    });
    ws.on("error", () => {
      this.uiClients.delete(ws);
    });
  }

  private broadcastUi(payload: Record<string, unknown>): void {
    const data = JSON.stringify(payload);
    for (const ws of this.uiClients) {
      if (ws.readyState === 1) {
        try {
          ws.send(data);
        } catch {}
      }
    }
  }

  private broadcastSse(event: string, data: unknown): void {
    if (this.sseClients.size === 0) return;
    const chunk = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of this.sseClients) {
      try {
        res.write(chunk);
      } catch {
        this.sseClients.delete(res);
      }
    }
  }

  private broadcastState(): void {
    this.broadcastUi({ type: "studio_state", state: this.getStatePayload() });
  }

  private async handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    // 仅当监听回环地址时校验 Host，支持 --host 0.0.0.0 放开访问
    if (isLoopbackHost(this.host) && !isAllowedLocalHostHeader(req.headers.host)) {
      sendJson(res, 403, { error: "Forbidden host header" });
      return;
    }

    const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = reqUrl.pathname;
    const method = (req.method || "GET").toUpperCase();

    // 1. 内置 Streamable HTTP MCP 端点
    if (pathname === "/mcp") {
      const originCheck = isAllowedStudioOrigin(req, this.host, this.boundPort);
      if (!originCheck.ok) {
        sendJson(res, 403, { error: originCheck.reason });
        return;
      }
      if (!this.mcpHandler.isAuthorizedRequest(req)) {
        sendJson(res, 401, { error: "Unauthorized: invalid Studio MCP token" });
        return;
      }
      if (method === "POST" && !isJsonContentType(req.headers["content-type"])) {
        sendJson(res, 415, {
          error: "Unsupported Media Type: Content-Type must be application/json",
        });
        return;
      }
      try {
        const parsedBody = method === "POST" ? await readJsonBody(req) : undefined;
        await this.mcpHandler.handleRequest(req, res, parsedBody);
      } catch (err: any) {
        if (!res.headersSent) {
          const status = typeof err?.statusCode === "number" ? err.statusCode : 500;
          sendJson(res, status, { error: err?.message || String(err) });
        }
      }
      return;
    }

    // 2. Studio REST API
    if (pathname.startsWith("/api/")) {
      const originCheck = isAllowedStudioOrigin(req, this.host, this.boundPort);
      if (!originCheck.ok) {
        sendJson(res, 403, { error: originCheck.reason });
        return;
      }

      const allowQueryToken =
        method === "GET" &&
        (pathname === "/api/events" ||
          pathname === "/api/chat/events" ||
          /^\/api\/attachments\/[^/]+$/.test(pathname));
      const headerTokenRaw = Array.isArray(req.headers["x-studio-token"])
        ? req.headers["x-studio-token"][0]
        : req.headers["x-studio-token"] || "";
      const headerOk = timingSafeTokenEqual(headerTokenRaw.trim(), this.authToken);
      const queryOk =
        allowQueryToken &&
        timingSafeTokenEqual((reqUrl.searchParams.get("token") || "").trim(), this.authToken);
      if (!headerOk && !queryOk) {
        sendJson(res, 401, { error: "Unauthorized: invalid or missing X-Studio-Token" });
        return;
      }

      if (
        (method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE") &&
        (req.headers["content-type"] !== undefined || hasRequestBody(req)) &&
        !isJsonContentType(req.headers["content-type"])
      ) {
        sendJson(res, 415, {
          error: "Unsupported Media Type: Content-Type must be application/json",
        });
        return;
      }

      await this.handleApiRequest(method, pathname, reqUrl, req, res);
      return;
    }

    // 3. 静态前端产物 (dist/studio-ui/)
    this.serveStaticUi(pathname, res);
  }

  private async handleApiRequest(
    method: string,
    pathname: string,
    reqUrl: URL,
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    try {
      if (method === "GET" && pathname === "/api/state") {
        if (reqUrl.searchParams.get("refresh") === "1") {
          await this.probeEngines(true);
        }
        sendJson(res, 200, this.getStatePayload());
        return;
      }

      if (method === "GET" && pathname === "/api/engines") {
        const refresh = reqUrl.searchParams.get("refresh") === "1";
        const engines = await this.probeEngines(refresh);
        sendJson(res, 200, { engines });
        return;
      }

      if (method === "POST" && pathname === "/api/engines/refresh") {
        const engines = await this.probeEngines(true);
        sendJson(res, 200, { ok: true, engines, state: this.getStatePayload() });
        return;
      }

      if (method === "GET" && pathname === "/api/skills") {
        sendJson(res, 200, {
          skills: this.skillStore.listSkills(),
          skillsDir: this.skillStore.getSkillsRoot(),
        });
        return;
      }

      if (method === "POST" && pathname === "/api/skills") {
        const body = await readJsonBody(req);
        try {
          const created = this.skillStore.createSkill({
            id: body.id,
            name: body.name,
            description: body.description,
            body: body.body,
            content: body.content,
          });
          const skills = this.skillStore.listSkills();
          this.broadcastUi({ type: "skills_updated", skills });
          sendJson(res, 201, { skill: created, skills });
        } catch (err: any) {
          const status = err instanceof SkillStoreError ? err.statusCode : 400;
          sendJson(res, status, { error: err?.message || String(err) });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/skills/import-path") {
        const body = await readJsonBody(req);
        try {
          const result = this.skillStore.importFromPath(
            typeof body.sourcePath === "string" ? body.sourcePath : "",
            Boolean(body.overwrite)
          );
          const skills = this.skillStore.listSkills();
          this.broadcastUi({ type: "skills_updated", skills });
          sendJson(res, 200, { ok: true, ...result, skills });
        } catch (err: any) {
          const status = err instanceof SkillStoreError ? err.statusCode : 400;
          sendJson(res, status, { error: err?.message || String(err) });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/skills/import-files") {
        const body = await readJsonBody(req, MAX_ATTACHMENT_BODY_BYTES);
        try {
          const result = this.skillStore.importFromFiles(
            {
              skillId: typeof body.skillId === "string" ? body.skillId : undefined,
              files: Array.isArray(body.files) ? body.files : [],
            },
            Boolean(body.overwrite)
          );
          const skills = this.skillStore.listSkills();
          this.broadcastUi({ type: "skills_updated", skills });
          sendJson(res, 200, { ok: true, ...result, skills });
        } catch (err: any) {
          const status =
            err instanceof SkillStoreError
              ? err.statusCode
              : err?.statusCode === 413
                ? 413
                : 400;
          sendJson(res, status, { error: err?.message || String(err) });
        }
        return;
      }

      const skillItemMatch = pathname.match(/^\/api\/skills\/([^/]+)$/);
      if (skillItemMatch) {
        const skillId = decodeURIComponent(skillItemMatch[1]);
        if (method === "PUT") {
          const body = await readJsonBody(req);
          try {
            const updated = this.skillStore.updateSkill(skillId, body.content);
            const skills = this.skillStore.listSkills();
            this.broadcastUi({ type: "skills_updated", skills });
            sendJson(res, 200, { skill: updated, skills });
          } catch (err: any) {
            const status = err instanceof SkillStoreError ? err.statusCode : 400;
            sendJson(res, status, { error: err?.message || String(err) });
          }
          return;
        }
        if (method === "DELETE") {
          try {
            this.skillStore.deleteSkill(skillId);
            const skills = this.skillStore.listSkills();
            this.broadcastUi({ type: "skills_updated", skills });
            sendJson(res, 200, { ok: true, deletedId: skillId, skills });
          } catch (err: any) {
            const status = err instanceof SkillStoreError ? err.statusCode : 400;
            sendJson(res, status, { error: err?.message || String(err) });
          }
          return;
        }
      }

      if (method === "GET" && pathname === "/api/environments") {
        sendJson(res, 200, this.envStore.getSnapshot());
        return;
      }

      if (method === "POST" && pathname === "/api/environments") {
        const body = await readJsonBody(req);
        try {
          const activate = Boolean(body.activate);
          const created = this.envStore.create(
            {
              name: body.name,
              ideUrl: body.ideUrl,
              appUrl: body.appUrl,
              description: body.description,
            },
            { activate }
          );
          if (activate || this.envStore.getSnapshot().activeEnvId === created.id) {
            await this.applyEnvironmentTargets(created.ideUrl, created.appUrl);
          } else {
            this.broadcastState();
          }
          sendJson(res, 201, {
            environment: created,
            ...this.envStore.getSnapshot(),
            state: this.getStatePayload(),
          });
        } catch (err: any) {
          sendJson(res, 400, { error: err?.message || String(err) });
        }
        return;
      }

      const envActivateMatch = pathname.match(/^\/api\/environments\/([^/]+)\/activate$/);
      if (method === "POST" && envActivateMatch) {
        const envId = decodeURIComponent(envActivateMatch[1]);
        const activated = this.envStore.activate(envId);
        if (!activated) {
          sendJson(res, 404, { error: `未找到环境: ${envId}` });
          return;
        }
        await this.applyEnvironmentTargets(activated.ideUrl, activated.appUrl);
        sendJson(res, 200, {
          ok: true,
          environment: activated,
          ...this.envStore.getSnapshot(),
          state: this.getStatePayload(),
        });
        return;
      }

      const envItemMatch = pathname.match(/^\/api\/environments\/([^/]+)$/);
      if (envItemMatch) {
        const envId = decodeURIComponent(envItemMatch[1]);
        if (method === "PUT") {
          const body = await readJsonBody(req);
          try {
            const updated = this.envStore.update(envId, {
              name: body.name,
              ideUrl: body.ideUrl,
              appUrl: body.appUrl,
              description: body.description,
            });
            if (!updated) {
              sendJson(res, 404, { error: `未找到环境: ${envId}` });
              return;
            }
            if (this.envStore.getSnapshot().activeEnvId === updated.id) {
              await this.applyEnvironmentTargets(updated.ideUrl, updated.appUrl);
            } else {
              this.broadcastState();
            }
            sendJson(res, 200, {
              environment: updated,
              ...this.envStore.getSnapshot(),
              state: this.getStatePayload(),
            });
          } catch (err: any) {
            sendJson(res, 400, { error: err?.message || String(err) });
          }
          return;
        }
        if (method === "DELETE") {
          const prevActive = this.envStore.getSnapshot().activeEnvId;
          const removed = this.envStore.remove(envId);
          if (!removed) {
            sendJson(res, 404, { error: `未找到环境: ${envId}` });
            return;
          }
          const nextActive = this.envStore.getActive();
          if (prevActive === envId && nextActive) {
            await this.applyEnvironmentTargets(nextActive.ideUrl, nextActive.appUrl);
          } else {
            this.broadcastState();
          }
          sendJson(res, 200, {
            ok: true,
            ...this.envStore.getSnapshot(),
            state: this.getStatePayload(),
          });
          return;
        }
      }

      if (method === "POST" && pathname === "/api/config") {
        const body = await readJsonBody(req);
        if (typeof body.ideUrl === "string") {
          await this.updateSlotTarget("ide", body.ideUrl);
        }
        if (typeof body.appUrl === "string") {
          await this.updateSlotTarget("app", body.appUrl);
        }
        const active = this.envStore.getActive();
        if (active) {
          this.envStore.update(active.id, {
            ideUrl: this.ideUrl,
            appUrl: this.appUrl,
          });
        }
        this.broadcastState();
        sendJson(res, 200, { ok: true, state: this.getStatePayload() });
        return;
      }

      const slotActivateMatch = pathname.match(/^\/api\/slots\/(ide|app)\/activate$/);
      if (method === "POST" && slotActivateMatch) {
        this.activeSlot = slotActivateMatch[1] as StudioSlotId;
        this.broadcastState();
        sendJson(res, 200, { ok: true, activeSlot: this.activeSlot });
        return;
      }

      const slotClearCookiesMatch = pathname.match(/^\/api\/slots\/(ide|app)\/clear-cookies$/);
      if (method === "POST" && slotClearCookiesMatch) {
        const slotId = slotClearCookiesMatch[1] as StudioSlotId;
        const targetUrl =
          slotId === "ide"
            ? this.ideProxy?.targetUrl || this.ideUrl
            : this.appProxy?.targetUrl || this.appUrl;
        let targetOrigin = "";
        if (targetUrl) {
          try {
            targetOrigin = new URL(targetUrl).origin;
          } catch {
            targetOrigin = targetUrl;
          }
        }
        const clearedNames = targetOrigin
          ? this.cookieJar.clearBucket(slotId, targetOrigin)
          : [];
        if (clearedNames.length > 0) {
          const prefix = getSlotCookiePrefix(slotId);
          res.setHeader(
            "Set-Cookie",
            clearedNames.map(
              (name) => `${prefix}${name}=; Path=/; Max-Age=0; SameSite=Lax`
            )
          );
        }
        sendJson(res, 200, {
          ok: true,
          slotId,
          targetOrigin,
          clearedCount: clearedNames.length,
        });
        return;
      }

      if (method === "GET" && (pathname === "/api/events" || pathname === "/api/chat/events")) {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });
        res.write(`event: ready\ndata: ${JSON.stringify({ ok: true })}\n\n`);
        this.sseClients.add(res);
        req.on("close", () => {
          this.sseClients.delete(res);
        });
        return;
      }

      if (method === "POST" && pathname === "/api/attachments") {
        let body: any;
        try {
          body = await readJsonBody(req, MAX_ATTACHMENT_BODY_BYTES);
        } catch (err: any) {
          const status =
            err?.statusCode === 413 || err?.statusCode === 415 ? err.statusCode : 400;
          sendJson(res, status, { error: err?.message || "解析附件请求失败" });
          return;
        }
        const mimeType =
          typeof body.mimeType === "string" ? body.mimeType.trim().toLowerCase() : "";
        const ext = ALLOWED_IMAGE_MIME_TO_EXT[mimeType];
        if (!ext) {
          sendJson(res, 400, {
            error: `不支持的图片类型: ${mimeType || "未知"}（仅允许 image/png, image/jpeg, image/webp, image/gif）`,
          });
          return;
        }
        const rawBase64 = typeof body.dataBase64 === "string" ? body.dataBase64.trim() : "";
        const cleanBase64 = rawBase64.replace(/^data:[^;]+;base64,/i, "").replace(/\s+/g, "");
        if (!cleanBase64) {
          sendJson(res, 400, { error: "图片内容不能为空" });
          return;
        }
        const buf = Buffer.from(cleanBase64, "base64");
        if (buf.length === 0) {
          sendJson(res, 400, { error: "无效的 Base64 图片数据" });
          return;
        }
        if (buf.length > MAX_ATTACHMENT_BYTES) {
          sendJson(res, 413, { error: "图片大小超过 10MB 上限" });
          return;
        }
        const id = `att-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
        const rawName = typeof body.name === "string" ? body.name.trim() : "";
        const safeName = (rawName ? path.basename(rawName) : `image${ext}`).slice(0, 120);
        fs.mkdirSync(this.attachmentsDir, { recursive: true });
        const absPath = path.join(this.attachmentsDir, `${id}${ext}`);
        fs.writeFileSync(absPath, buf);
        const ref: AttachmentRef = {
          id,
          name: safeName,
          path: absPath,
          mimeType,
          size: buf.length,
          url: `/api/attachments/${id}`,
        };
        sendJson(res, 201, ref);
        return;
      }

      const attachmentGetMatch = pathname.match(/^\/api\/attachments\/([^/]+)$/);
      if (method === "GET" && attachmentGetMatch) {
        const attId = decodeURIComponent(attachmentGetMatch[1]);
        if (!isSafeAttachmentId(attId)) {
          sendJson(res, 400, { error: "非法的附件 ID" });
          return;
        }
        let foundPath: string | null = null;
        let foundMime = "application/octet-stream";
        for (const [ext, mime] of Object.entries(EXT_TO_IMAGE_MIME)) {
          const candidate = path.join(this.attachmentsDir, `${attId}${ext}`);
          if (fs.existsSync(candidate)) {
            foundPath = candidate;
            foundMime = mime;
            break;
          }
        }
        if (!foundPath) {
          sendJson(res, 404, { error: "未找到附件" });
          return;
        }
        res.writeHead(200, {
          "Content-Type": foundMime,
          "Cache-Control": "private, max-age=3600",
        });
        fs.createReadStream(foundPath).pipe(res);
        return;
      }

      const slotPickerMatch = pathname.match(/^\/api\/slots\/(ide|app)\/picker$/);
      if (method === "POST" && slotPickerMatch) {
        const slotId = slotPickerMatch[1] as StudioSlotId;
        const body = await readJsonBody(req, 2 * 1024 * 1024, {
          allowEmptyWithoutContentType: true,
        });
        const active = Boolean(body.active);
        try {
          await this.bridgeHub.callSlot(
            slotId,
            active ? "studio_start_picker" : "studio_stop_picker",
            {},
            5000
          );
          this.broadcastUi({ type: "picker_state", slotId, active, reason: active ? "started" : "stopped" });
          this.broadcastSse("picker_state", { slotId, active, reason: active ? "started" : "stopped" });
          sendJson(res, 200, { ok: true, slotId, active });
        } catch (err: any) {
          if (!active) {
            this.broadcastUi({ type: "picker_state", slotId, active: false, reason: "stopped" });
            this.broadcastSse("picker_state", { slotId, active: false, reason: "stopped" });
            sendJson(res, 200, { ok: true, slotId, active: false });
            return;
          }
          sendJson(res, 409, {
            ok: false,
            slotId,
            active: false,
            error: err?.message || "Bridge 未连接，无法开启元素拾取",
          });
        }
        return;
      }

      const slotReloadMatch = pathname.match(/^\/api\/slots\/(ide|app)\/reload$/);
      if (method === "POST" && slotReloadMatch) {
        const slotId = slotReloadMatch[1] as StudioSlotId;
        this.broadcastUi({ type: "reload_slot", slotId });
        sendJson(res, 200, { ok: true, slotId });
        return;
      }

      const slotNavigateMatch = pathname.match(/^\/api\/slots\/(ide|app)\/navigate$/);
      if (method === "POST" && slotNavigateMatch) {
        const slotId = slotNavigateMatch[1] as StudioSlotId;
        const body = await readJsonBody(req);
        const action =
          typeof body.action === "string" && body.action
            ? body.action
            : typeof body.url === "string" && body.url.trim()
              ? "goto"
              : "reload";

        if (action === "back") {
          try {
            await this.bridgeHub.callSlot(slotId, "back", {}, 5000);
            sendJson(res, 200, { ok: true, slotId, action: "back", via: "bridge" });
          } catch (err: any) {
            sendJson(res, 409, {
              ok: false,
              slotId,
              action: "back",
              error: err?.message || "Bridge 未连接，无法执行后退",
            });
          }
          return;
        }

        if (action === "reload") {
          try {
            await this.bridgeHub.callSlot(slotId, "reload", {}, 5000);
            sendJson(res, 200, { ok: true, slotId, action: "reload", via: "bridge" });
          } catch {
            this.broadcastUi({ type: "reload_slot", slotId });
            sendJson(res, 200, { ok: true, slotId, action: "reload", via: "iframe" });
          }
          return;
        }

        if (action === "goto") {
          const targetUrl = slotId === "ide" ? this.ideUrl : this.appUrl;
          const proxyPort = slotId === "ide" ? this.boundIdePort : this.boundAppPort;
          const resolvedPath = resolveSlotNavigateUrl(
            typeof body.url === "string" ? body.url : "",
            targetUrl,
            proxyPort
          );
          if (!resolvedPath) {
            sendJson(res, 400, { error: "无效的跳转路径或 URL" });
            return;
          }
          try {
            await this.bridgeHub.callSlot(slotId, "navigate", { url: resolvedPath }, 5000);
            sendJson(res, 200, {
              ok: true,
              slotId,
              action: "goto",
              url: resolvedPath,
              via: "bridge",
            });
          } catch {
            sendJson(res, 200, {
              ok: true,
              slotId,
              action: "goto",
              url: resolvedPath,
              via: "iframe",
            });
          }
          return;
        }

        sendJson(res, 400, { error: `不支持的导航动作: ${action}` });
        return;
      }

      const approvalMatch = pathname.match(/^\/api\/approvals\/([^/]+)$/);
      if (method === "POST" && approvalMatch) {
        const approvalId = decodeURIComponent(approvalMatch[1]);
        const body = await readJsonBody(req);
        const resolved = this.approvalGate.resolveApproval(
          approvalId,
          Boolean(body.approved),
          typeof body.reason === "string" ? body.reason : undefined
        );
        if (!resolved) {
          sendJson(res, 404, { error: "未找到待审批操作或已过期" });
          return;
        }
        this.broadcastState();
        sendJson(res, 200, { ok: true, approvalId, approved: Boolean(body.approved) });
        return;
      }

      if (method === "GET" && pathname === "/api/sessions") {
        sendJson(res, 200, {
          activeSessionId: this.sessionId,
          sessions: this.sessionStore.listSummaries(),
        });
        return;
      }

      if (method === "POST" && pathname === "/api/sessions/new") {
        const body = await readJsonBody(req, 2 * 1024 * 1024, {
          allowEmptyWithoutContentType: true,
        });
        const created = this.createAndActivateNewSession(
          typeof body.engine === "string" ? body.engine : undefined,
          typeof body.model === "string" ? body.model : undefined
        );
        sendJson(res, 201, {
          ok: true,
          sessionId: created.id,
          session: created,
          activeSessionId: this.sessionId,
          sessions: this.sessionStore.listSummaries(),
        });
        return;
      }

      const sessionItemMatch = pathname.match(/^\/api\/sessions\/([^/]+)$/);
      if (sessionItemMatch) {
        const targetId = decodeURIComponent(sessionItemMatch[1]);
        if (method === "GET") {
          const session = this.sessionStore.getSession(targetId);
          if (!session) {
            sendJson(res, 404, { error: `未找到会话: ${targetId}` });
            return;
          }
          if (!this.activeTurn) {
            this.sessionId = session.id;
            this.restoreEngineSessionsFromRecord(session);
            this.broadcastState();
          }
          sendJson(res, 200, {
            session,
            activeSessionId: this.sessionId,
            sessions: this.sessionStore.listSummaries(),
          });
          return;
        }
        if (method === "DELETE") {
          if (this.activeTurn?.sessionId === targetId) {
            this.activeTurn.abortController.abort();
            this.activeTurn = null;
            this.approvalGate.abortAll("当前会话已删除");
          }
          const deleted = this.sessionStore.deleteSession(targetId);
          if (!deleted) {
            sendJson(res, 404, { error: `未找到会话: ${targetId}` });
            return;
          }
          if (this.sessionId === targetId) {
            const next = this.sessionStore.getMostRecentSession();
            if (next) {
              this.sessionId = next.id;
              this.restoreEngineSessionsFromRecord(next);
            } else {
              const fallback = this.sessionStore.createSession({
                engine: this.engineRegistry.list()[0]?.id || "codex",
              });
              this.sessionId = fallback.id;
              this.engineSessionIds.clear();
            }
          }
          this.broadcastState();
          sendJson(res, 200, {
            ok: true,
            deletedId: targetId,
            activeSessionId: this.sessionId,
            activeSession: this.sessionStore.getSession(this.sessionId),
            sessions: this.sessionStore.listSummaries(),
          });
          return;
        }
      }

      if (method === "POST" && pathname === "/api/chat/stop") {
        if (this.activeTurn) {
          this.activeTurn.abortController.abort();
          this.approvalGate.abortAll("用户已停止当前任务");
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "POST" && pathname === "/api/chat/reset") {
        const created = this.createAndActivateNewSession();
        sendJson(res, 200, {
          ok: true,
          sessionId: created.id,
          session: created,
          sessions: this.sessionStore.listSummaries(),
        });
        return;
      }

      if (method === "POST" && (pathname === "/api/chat/send" || pathname === "/api/chat")) {
        if (this.activeTurn) {
          sendJson(res, 409, { error: "当前已有对话正在执行，请等待完成或先点击停止" });
          return;
        }
        const body = await readJsonBody(req);
        const pickedElements = sanitizePickedElements(body.pickedElements);
        const attachments = sanitizeAttachments(body.attachments);
        const rawPrompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
        const prompt = rawPrompt || (attachments.length > 0 ? "请查看附带的图片" : "");
        if (!prompt) {
          sendJson(res, 400, { error: "prompt 不能为空" });
          return;
        }

        const requestedEngine: AgentEngineId =
          typeof body.engine === "string" && body.engine.trim()
            ? body.engine.trim()
            : this.engineRegistry.list()[0]?.id || "codex";
        const runner = this.engineRegistry.getRunner(requestedEngine);
        if (!runner) {
          sendJson(res, 400, { error: `不支持的引擎: ${requestedEngine}` });
          return;
        }
        const engine = requestedEngine;
        const engineDescriptor = this.engineRegistry.get(engine);
        const engineLabel = engineDescriptor?.label || runner.displayName || engine;

        const permissionProfile: PermissionProfile =
          body.permissionProfile === "safe" || body.permissionProfile === "full-auto"
            ? body.permissionProfile
            : "workspace-write";
        const model =
          typeof body.model === "string" && body.model.trim() ? body.model.trim() : undefined;

        const sessionId =
          typeof body.sessionId === "string" && body.sessionId.trim()
            ? body.sessionId.trim()
            : this.sessionId;
        const switchingSession = sessionId !== this.sessionId;
        this.sessionId = sessionId;
        const sessionRecord = this.sessionStore.ensureSession(sessionId, { engine, model });
        if (switchingSession) {
          this.restoreEngineSessionsFromRecord(sessionRecord);
        }
        this.sessionStore.updateSessionMeta(sessionId, { engine, model });
        // 持久化仅保存用户原始提问与芯片/附件引用，绝不混入 <studio_context>
        this.sessionStore.appendMessage(sessionId, {
          id: `user-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
          role: "user",
          text: prompt,
          ...(pickedElements.length > 0 ? { pickedElements } : {}),
          ...(attachments.length > 0 ? { attachments } : {}),
          createdAt: Date.now(),
        });

        const abortController = new AbortController();
        const turnId = `turn-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
        this.activeTurn = { turnId, sessionId, abortController };
        this.broadcastState();

        const turnTimeoutMs =
          typeof this.options.turnTimeoutMs === "number" && Number.isFinite(this.options.turnTimeoutMs) && this.options.turnTimeoutMs >= 0
            ? Math.floor(this.options.turnTimeoutMs)
            : resolveStudioTurnTimeoutMs();
        let turnTimer: ReturnType<typeof setTimeout> | null = null;
        if (turnTimeoutMs > 0) {
          turnTimer = setTimeout(() => {
            if (abortController.signal.aborted) return;
            abortController.abort();
            const secs = Math.max(1, Math.round(turnTimeoutMs / 1000));
            const timeoutMsg = `本轮执行已超过单轮超时上限（${secs}s），已自动中止。请缩小任务范围或继续下一步操作。`;
            this.sessionStore.appendMessage(sessionId, {
              id: `err-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
              role: "error",
              text: timeoutMsg,
              createdAt: Date.now(),
            });
            this.broadcastUi({
              type: "agent_event",
              event: {
                type: "error",
                sessionId,
                code: "turn_timeout",
                message: timeoutMsg,
                recoverable: true,
              },
            });
          }, turnTimeoutMs);
          abortController.signal.addEventListener(
            "abort",
            () => {
              if (turnTimer) {
                clearTimeout(turnTimer);
                turnTimer = null;
              }
            },
            { once: true }
          );
        }

        const mcpUrl = `http://127.0.0.1:${this.boundPort}/mcp`;
        const engineSessionId =
          this.engineSessionIds.get(engine) ||
          sessionRecord.engineSessionIds?.[engine] ||
          (sessionRecord.engine === engine ? sessionRecord.engineSessionId : undefined);
        const slotAtSend = this.activeSlot;

        let assistantMsg: PersistedChatMessage | null = null;
        const ensureAssistantRecord = (): PersistedChatMessage => {
          if (!assistantMsg) {
            assistantMsg = {
              id: `asst-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
              role: "assistant",
              text: "",
              thinking: "",
              tools: [],
              blocks: [],
              status: "streaming",
              engine,
              engineLabel,
              model,
              createdAt: Date.now(),
            };
          }
          return assistantMsg;
        };

        void (async () => {
          const contextBlock = await buildStudioContextSnapshot({
            activeSlot: slotAtSend,
            bridgeHub: this.bridgeHub,
            pickedElements,
          }).catch(() => "");
          const slashMatch = parseSlashSkillInvocation(prompt);
          const invokedSkill = slashMatch ? this.skillStore.getSkill(slashMatch.skillId) : null;
          const promptWithSkill = injectInvokedSkillToPrompt(prompt, invokedSkill);
          const promptWithContext = prependStudioContext(promptWithSkill, contextBlock);
          const runnerPrompt = appendAttachmentsToPrompt(promptWithContext, attachments);

          return await runner.runTurn(
            {
              sessionId,
              engineSessionId,
              prompt: runnerPrompt,
              cwd: this.workspaceDir,
              model,
              ...(attachments.length > 0 ? { attachments } : {}),
              mcpEndpoint: { url: mcpUrl, token: this.mcpToken },
              permissionProfile,
              signal: abortController.signal,
            },
            (ev: StudioAgentEvent) => {
              if (ev.type === "session_init") {
                if (ev.engineSessionId) {
                  this.engineSessionIds.set(engine, ev.engineSessionId);
                }
                this.sessionStore.updateSessionMeta(sessionId, {
                  engine,
                  model: ev.model || model,
                  engineSessionId: ev.engineSessionId,
                });
                if (ev.model && assistantMsg) {
                  assistantMsg.model = ev.model;
                }
              } else if (ev.type === "thinking_delta") {
                assistantMsg = appendThinkingDelta(ensureAssistantRecord(), ev.text);
              } else if (ev.type === "text_delta") {
                assistantMsg = appendTextDelta(ensureAssistantRecord(), ev.text);
              } else if (ev.type === "tool_start") {
                assistantMsg = applyToolStart(ensureAssistantRecord(), ev);
              } else if (ev.type === "tool_result") {
                assistantMsg = applyToolResult(ensureAssistantRecord(), ev);
                this.sessionStore.upsertMessage(sessionId, assistantMsg);
              } else if (ev.type === "error") {
                this.sessionStore.appendMessage(sessionId, {
                  id: `err-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
                  role: "error",
                  text: String(ev.message || "执行出错"),
                  createdAt: Date.now(),
                });
              } else if (ev.type === "turn_complete") {
                if (ev.engineSessionId) {
                  this.engineSessionIds.set(engine, ev.engineSessionId);
                  this.sessionStore.updateSessionMeta(sessionId, {
                    engine,
                    engineSessionId: ev.engineSessionId,
                  });
                }
                if (assistantMsg) {
                  assistantMsg.status = ev.status === "ok" ? "done" : ev.status;
                  assistantMsg.durationMs = ev.durationMs;
                  this.sessionStore.upsertMessage(sessionId, assistantMsg);
                }
              }

              this.broadcastUi({ type: "agent_event", event: ev });
            }
          );
        })()
          .then((resTurn) => {
            if (resTurn?.engineSessionId) {
              this.engineSessionIds.set(engine, resTurn.engineSessionId);
              this.sessionStore.updateSessionMeta(sessionId, {
                engine,
                engineSessionId: resTurn.engineSessionId,
              });
            }
          })
          .catch((err) => {
            const errMsg = err?.message || String(err);
            this.sessionStore.appendMessage(sessionId, {
              id: `err-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
              role: "error",
              text: errMsg,
              createdAt: Date.now(),
            });
            this.broadcastUi({
              type: "agent_event",
              event: {
                type: "error",
                sessionId,
                code: "runner_exception",
                message: errMsg,
                recoverable: true,
              },
            });
          })
          .finally(() => {
            if (turnTimer) {
              clearTimeout(turnTimer);
              turnTimer = null;
            }
            if (assistantMsg && assistantMsg.status === "streaming") {
              assistantMsg.status = abortController.signal.aborted ? "aborted" : "done";
              this.sessionStore.upsertMessage(sessionId, assistantMsg);
            }
            if (this.activeTurn?.abortController === abortController) {
              this.activeTurn = null;
            }
            this.broadcastState();
          });

        sendJson(res, 202, { accepted: true, sessionId, engine, model });
        return;
      }

      sendJson(res, 404, { error: `未知 API 路由: ${method} ${pathname}` });
    } catch (err: any) {
      const status = typeof err?.statusCode === "number" ? err.statusCode : 500;
      sendJson(res, status, { error: err?.message || String(err) });
    }
  }

  private serveStaticUi(pathname: string, res: http.ServerResponse): void {
    const safeRel = path.normalize(pathname === "/" ? "/index.html" : pathname).replace(/^(\.\.[/\\])+/, "");
    let filePath = path.join(this.staticUiDir, safeRel);

    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(this.staticUiDir, "index.html");
    }

    if (!fs.existsSync(filePath)) {
      res.writeHead(503, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        `<!doctype html><html><body style="font-family:sans-serif;padding:24px;background:#0d1117;color:#e6edf3;"><h2>Oasis Studio UI 尚未构建</h2><p>请先在仓库根目录运行 <code>npm run build</code> 构建前端产物至 <code>dist/studio-ui/</code>。</p></body></html>`
      );
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";
    if (ext === ".html") {
      const html = fs.readFileSync(filePath, "utf-8");
      const injected = injectStudioTokenMeta(html, this.authToken);
      res.writeHead(200, {
        "Content-Type": contentType,
        "Cache-Control": "no-store",
      });
      res.end(injected);
      return;
    }
    res.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": "public, max-age=3600",
    });
    fs.createReadStream(filePath).pipe(res);
  }
}
