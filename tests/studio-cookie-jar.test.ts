import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, afterEach } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { ProxyNetworkMonitor } from "../src/bridge/proxy-network-monitor.js";
import { StudioCookieJar } from "../src/studio/cookie-jar.js";
import {
  STUDIO_UPSTREAM_PREFIX,
  StudioReverseProxy,
  encodeUpstreamOrigin,
  getSlotCookiePrefix,
} from "../src/studio/reverse-proxy.js";
import { StudioServer } from "../src/studio/server.js";

function listenServer(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      const addr = server.address();
      resolve(addr && typeof addr === "object" ? addr.port : 0);
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}

describe("StudioCookieJar", () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  const tempDirs: string[] = [];

  function makeTempDir(prefix = "studio-cookie-jar-test-"): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
    while (tempDirs.length > 0) {
      const d = tempDirs.pop()!;
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  });

  it("persists Session and Max-Age cookies to disk with 0600/0700 perms and reloads across instances", () => {
    const cookiesDir = path.join(makeTempDir(), "cookies");
    const jar1 = new StudioCookieJar({ cookiesDir });
    const origin = "https://sitsprint19ide.tranzvision.com.cn";

    jar1.ingestSetCookieHeaders("ide", origin, [
      "JSESSIONID=sess_abc; Path=/; HttpOnly",
      "csrf_token=tok_xyz; Path=/; Max-Age=3600; SameSite=Lax",
    ]);

    expect(fs.existsSync(cookiesDir)).toBe(true);
    const files = fs.readdirSync(cookiesDir).filter((f) => f.endsWith(".json"));
    expect(files.length).toBe(1);
    expect(files[0].startsWith("ide-")).toBe(true);

    if (process.platform !== "win32") {
      const dirMode = fs.statSync(cookiesDir).mode & 0o777;
      const fileMode = fs.statSync(path.join(cookiesDir, files[0])).mode & 0o777;
      expect(dirMode).toBe(0o700);
      expect(fileMode).toBe(0o600);
    }

    // Reload with a brand-new StudioCookieJar instance
    const jar2 = new StudioCookieJar({ cookiesDir });
    const loaded = jar2.getCookies("ide", origin);
    expect(loaded.length).toBe(2);

    const jsid = loaded.find((c) => c.name === "JSESSIONID");
    expect(jsid).toBeDefined();
    expect(jsid!.value).toBe("sess_abc");
    expect(jsid!.httpOnly).toBe(true);
    expect(jsid!.expiresAt).toBeUndefined();

    const csrf = loaded.find((c) => c.name === "csrf_token");
    expect(csrf).toBeDefined();
    expect(csrf!.value).toBe("tok_xyz");
    expect(csrf!.httpOnly).toBe(false);
    expect(typeof csrf!.expiresAt).toBe("number");
    expect(csrf!.expiresAt!).toBeGreaterThan(Date.now());
  });

  it("honors OASIS_STUDIO_HOME when cookiesDir is omitted", () => {
    const fakeHome = makeTempDir("studio-home-override-");
    const prevHome = process.env.OASIS_STUDIO_HOME;
    process.env.OASIS_STUDIO_HOME = fakeHome;
    cleanups.push(() => {
      if (prevHome === undefined) {
        delete process.env.OASIS_STUDIO_HOME;
      } else {
        process.env.OASIS_STUDIO_HOME = prevHome;
      }
    });

    const jar = new StudioCookieJar();
    expect(jar.cookiesDir).toBe(path.join(fakeHome, "cookies"));
    jar.ingestSetCookieHeaders("ide", "https://env.example.com", "sid=123; HttpOnly");
    expect(fs.readdirSync(jar.cookiesDir).length).toBe(1);
  });

  it("deletes cookies immediately on Max-Age<=0, past Expires, or empty value, and prunes expired on read", () => {
    const cookiesDir = path.join(makeTempDir(), "cookies");
    const jar1 = new StudioCookieJar({ cookiesDir });
    const origin = "https://env-a.example.com";

    jar1.ingestSetCookieHeaders("ide", origin, [
      "a=1; HttpOnly",
      "b=2",
      "c=3",
      "d=4; Max-Age=3600",
    ]);
    expect(jar1.getCookies("ide", origin).map((c) => c.name).sort()).toEqual(["a", "b", "c", "d"]);

    // Logout / deletion signals
    jar1.ingestSetCookieHeaders("ide", origin, [
      "a=gone; Max-Age=0",
      "b=gone; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
      "c=; Path=/",
    ]);

    expect(jar1.getCookies("ide", origin).map((c) => c.name)).toEqual(["d"]);

    // Must not resurrect after reload
    const jar2 = new StudioCookieJar({ cookiesDir });
    expect(jar2.getCookies("ide", origin).map((c) => c.name)).toEqual(["d"]);

    // Inject an already-expired cookie directly into disk JSON and verify read-time pruning
    const file = fs.readdirSync(cookiesDir).find((f) => f.endsWith(".json"))!;
    const fullPath = path.join(cookiesDir, file);
    const data = JSON.parse(fs.readFileSync(fullPath, "utf-8"));
    data.cookies.push({
      name: "stale_cookie",
      value: "old",
      expiresAt: Date.now() - 5000,
      httpOnly: false,
      updatedAt: Date.now() - 10000,
    });
    fs.writeFileSync(fullPath, JSON.stringify(data), "utf-8");

    const jar3 = new StudioCookieJar({ cookiesDir });
    expect(jar3.getCookies("ide", origin).map((c) => c.name)).toEqual(["d"]);
  });

  it("merges outgoing cookies with browser precedence and generates sync Set-Cookie only for missing cookies", () => {
    const cookiesDir = path.join(makeTempDir(), "cookies");
    const jar = new StudioCookieJar({ cookiesDir });
    const origin = "https://env-a.example.com";

    jar.ingestSetCookieHeaders("ide", origin, [
      "sid=jar_sid; HttpOnly",
      "csrf=jar_csrf",
    ]);

    // Browser sends nothing -> Jar provides both
    expect(jar.mergeOutgoingCookieHeader("ide", origin, undefined)).toBe(
      "sid=jar_sid; csrf=jar_csrf"
    );

    // Browser overrides csrf -> browser value wins, sid still comes from Jar
    expect(jar.mergeOutgoingCookieHeader("ide", origin, "csrf=browser_csrf; extra=1")).toBe(
      "sid=jar_sid; csrf=browser_csrf; extra=1"
    );

    // Sync headers when browser has no cookies
    const prefix = getSlotCookiePrefix("ide");
    const syncAll = jar.getBrowserSyncSetCookieHeaders("ide", origin, undefined, prefix);
    expect(syncAll.length).toBe(2);
    expect(syncAll.some((h) => h.startsWith("__studio_ide__sid=jar_sid;") && h.includes("HttpOnly"))).toBe(true);
    expect(syncAll.some((h) => h.startsWith("__studio_ide__csrf=jar_csrf;") && !h.includes("HttpOnly"))).toBe(true);

    // Sync headers when browser already has csrf -> only sid is synced
    const syncPartial = jar.getBrowserSyncSetCookieHeaders("ide", origin, "csrf=browser_csrf", prefix);
    expect(syncPartial.length).toBe(1);
    expect(syncPartial[0]).toContain("__studio_ide__sid=jar_sid");

    // Sync headers when browser already has both -> empty
    const syncNone = jar.getBrowserSyncSetCookieHeaders(
      "ide",
      origin,
      "__studio_ide__sid=jar_sid; __studio_ide__csrf=jar_csrf",
      prefix
    );
    expect(syncNone).toEqual([]);
  });

  it("isolates cookies by slotId (ide vs app) and by targetOrigin (switching env A <-> env B)", async () => {
    const cookiesDir = path.join(makeTempDir(), "cookies");
    const jar = new StudioCookieJar({ cookiesDir });

    const receivedA: string[] = [];
    const upstreamA = http.createServer((req, res) => {
      receivedA.push(String(req.headers.cookie || ""));
      if (req.url === "/login") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Set-Cookie": ["os_uk=token_A; Path=/; HttpOnly"],
        });
        res.end(JSON.stringify({ env: "A" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok-A");
    });

    const receivedB: string[] = [];
    const upstreamB = http.createServer((req, res) => {
      receivedB.push(String(req.headers.cookie || ""));
      if (req.url === "/login") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Set-Cookie": ["os_uk=token_B; Path=/; HttpOnly"],
        });
        res.end(JSON.stringify({ env: "B" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok-B");
    });

    const portA = await listenServer(upstreamA);
    const portB = await listenServer(upstreamB);
    cleanups.push(() => closeServer(upstreamA), () => closeServer(upstreamB));

    const ideProxy = new StudioReverseProxy({
      slotId: "ide",
      host: "127.0.0.1",
      port: 0,
      studioPort: 3800,
      slotToken: "t-ide",
      targetUrl: `http://127.0.0.1:${portA}`,
      networkMonitor: new ProxyNetworkMonitor(),
      cookieJar: jar,
    });
    const appProxy = new StudioReverseProxy({
      slotId: "app",
      host: "127.0.0.1",
      port: 0,
      studioPort: 3800,
      slotToken: "t-app",
      targetUrl: `http://127.0.0.1:${portA}`,
      networkMonitor: new ProxyNetworkMonitor(),
      cookieJar: jar,
    });
    const idePort = await ideProxy.start();
    const appPort = await appProxy.start();
    cleanups.push(() => ideProxy.stop(), () => appProxy.stop());

    // 1. Login on IDE -> Env A
    await fetch(`http://127.0.0.1:${idePort}/login`);
    // 2. App slot pointing to same Env A must NOT receive IDE's cookie
    await fetch(`http://127.0.0.1:${appPort}/check`);
    expect(receivedA[receivedA.length - 1]).toBe("");

    // 3. Switch IDE proxy to Env B -> must NOT leak Env A's cookie
    ideProxy.setTargetUrl(`http://127.0.0.1:${portB}`);
    await fetch(`http://127.0.0.1:${idePort}/check`);
    expect(receivedB[receivedB.length - 1]).toBe("");

    // Login on Env B
    await fetch(`http://127.0.0.1:${idePort}/login`);
    await fetch(`http://127.0.0.1:${idePort}/check`);
    expect(receivedB[receivedB.length - 1]).toContain("os_uk=token_B");

    // 4. Switch IDE proxy back to Env A -> Env A cookie automatically restored
    ideProxy.setTargetUrl(`http://127.0.0.1:${portA}`);
    await fetch(`http://127.0.0.1:${idePort}/check`);
    expect(receivedA[receivedA.length - 1]).toContain("os_uk=token_A");
    expect(receivedA[receivedA.length - 1]).not.toContain("token_B");
  });

  it("survives proxy restart + fresh cookie-less browser, backfills non-HttpOnly cookie on HTML, and forwards cookies on tunnel & WS upgrade", async () => {
    const cookiesDir = path.join(makeTempDir(), "cookies");
    const receivedCookies: string[] = [];
    let wsUpgradeCookie = "";

    const upstream = http.createServer((req, res) => {
      receivedCookies.push(String(req.headers.cookie || ""));
      if (req.url === "/api/login") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Set-Cookie": [
            "session_id=sess_999; Path=/; HttpOnly",
            "xsrf_tok=csrf_888; Path=/",
          ],
        });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<html><head></head><body><h1>Dashboard</h1></body></html>");
    });

    const wss = new WebSocketServer({ server: upstream });
    wss.on("connection", (ws, req) => {
      wsUpgradeCookie = String(req.headers.cookie || "");
      ws.send("hello");
      ws.close();
    });

    // Sibling API server accessed via /__studio_upstream__/ tunnel
    const tunnelApi = http.createServer((req, res) => {
      if (req.url === "/sso") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Set-Cookie": ["tunnel_tok=t_777; Path=/"],
        });
        res.end(JSON.stringify({ sso: true }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ cookie: req.headers.cookie || "" }));
    });

    const upstreamPort = await listenServer(upstream);
    const tunnelApiPort = await listenServer(tunnelApi);
    cleanups.push(
      () => new Promise<void>((r) => wss.close(() => r())),
      () => closeServer(upstream),
      () => closeServer(tunnelApi)
    );

    // Phase 1: Browser 1 logs in via Proxy 1 (including a tunnel SSO call)
    const proxy1 = new StudioReverseProxy({
      slotId: "ide",
      host: "127.0.0.1",
      port: 0,
      studioPort: 3800,
      slotToken: "tok1",
      targetUrl: `http://127.0.0.1:${upstreamPort}`,
      networkMonitor: new ProxyNetworkMonitor(),
      cookieJar: new StudioCookieJar({ cookiesDir }),
    });
    const port1 = await proxy1.start();

    await fetch(`http://127.0.0.1:${port1}/api/login`, { method: "POST" });
    const encodedTunnel = encodeUpstreamOrigin(`http://127.0.0.1:${tunnelApiPort}`);
    await fetch(`http://127.0.0.1:${port1}${STUDIO_UPSTREAM_PREFIX}${encodedTunnel}/sso`);
    await proxy1.stop();

    // Phase 2: Restart Proxy 2 with fresh StudioCookieJar + Brand-new Browser 2 (zero cookies!)
    const proxy2 = new StudioReverseProxy({
      slotId: "ide",
      host: "127.0.0.1",
      port: 0,
      studioPort: 3800,
      slotToken: "tok2",
      targetUrl: `http://127.0.0.1:${upstreamPort}`,
      networkMonitor: new ProxyNetworkMonitor(),
      cookieJar: new StudioCookieJar({ cookiesDir }),
    });
    const port2 = await proxy2.start();
    cleanups.push(() => proxy2.stop());

    // Browser 2 sends NO Cookie header at all
    const htmlResp = await fetch(`http://127.0.0.1:${port2}/dashboard`);
    expect(htmlResp.status).toBe(200);
    // Upstream immediately received persisted cookies!
    const lastUpstreamCookie = receivedCookies[receivedCookies.length - 1];
    expect(lastUpstreamCookie).toContain("session_id=sess_999");
    expect(lastUpstreamCookie).toContain("xsrf_tok=csrf_888");
    expect(lastUpstreamCookie).toContain("tunnel_tok=t_777");

    // HTML response backfilled Set-Cookie headers for Browser 2 (including non-HttpOnly xsrf_tok)
    const setCookies = htmlResp.headers.getSetCookie();
    expect(setCookies.some((c) => c.startsWith("__studio_ide__xsrf_tok=csrf_888;") && !c.includes("HttpOnly"))).toBe(true);
    expect(setCookies.some((c) => c.startsWith("__studio_ide__session_id=sess_999;") && c.includes("HttpOnly"))).toBe(true);
    expect(setCookies.some((c) => c.startsWith("__studio_ide__tunnel_tok=t_777;"))).toBe(true);

    // Subsequent request where Browser 2 sends all 3 cookies -> NO redundant Set-Cookie backfill
    const htmlResp2 = await fetch(`http://127.0.0.1:${port2}/dashboard`, {
      headers: {
        Cookie:
          "__studio_ide__session_id=sess_999; __studio_ide__xsrf_tok=csrf_888; __studio_ide__tunnel_tok=t_777",
      },
    });
    expect(htmlResp2.headers.getSetCookie()).toEqual([]);

    // Tunnel request from Browser 2 (zero cookies) also receives persisted cookies
    const tunnelCheck = await fetch(
      `http://127.0.0.1:${port2}${STUDIO_UPSTREAM_PREFIX}${encodedTunnel}/me`
    );
    const tunnelData = (await tunnelCheck.json()) as { cookie: string };
    expect(tunnelData.cookie).toContain("session_id=sess_999");
    expect(tunnelData.cookie).toContain("tunnel_tok=t_777");

    // WebSocket upgrade from Browser 2 (zero cookies) also receives persisted cookies
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port2}/ws`);
      ws.on("message", () => resolve());
      ws.on("error", reject);
    });
    expect(wsUpgradeCookie).toContain("session_id=sess_999");
    expect(wsUpgradeCookie).toContain("xsrf_tok=csrf_888");
  });

  it("clears slot cookie bucket via POST /api/slots/:slotId/clear-cookies", async () => {
    const tmpRoot = makeTempDir("studio-server-clear-cookies-");
    const receivedIde: string[] = [];
    const upstreamIde = http.createServer((req, res) => {
      receivedIde.push(String(req.headers.cookie || ""));
      if (req.url === "/login") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Set-Cookie": ["ide_auth=secret_1; Path=/; HttpOnly", "ide_ui=light; Path=/"],
        });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ide-ok");
    });
    const ideUpstreamPort = await listenServer(upstreamIde);
    cleanups.push(() => closeServer(upstreamIde));

    const server = new StudioServer({
      host: "127.0.0.1",
      port: 0,
      idePort: 0,
      appPort: 0,
      ideUrl: `http://127.0.0.1:${ideUpstreamPort}`,
      workspaceDir: path.join(tmpRoot, "workspace"),
      envStorePath: path.join(tmpRoot, "environments.json"),
      sessionsDir: path.join(tmpRoot, "sessions"),
      attachmentsDir: path.join(tmpRoot, "attachments"),
      cookiesDir: path.join(tmpRoot, "cookies"),
    });
    const info = await server.start();
    cleanups.push(() => server.stop());

    // Login via IDE proxy
    await fetch(`${info.ideProxyUrl}/login`);
    // Fresh cookie-less request carries persisted cookies
    await fetch(`${info.ideProxyUrl}/me`);
    expect(receivedIde[receivedIde.length - 1]).toContain("ide_auth=secret_1");

    // Clear IDE slot cookies via Studio API
    const clearResp = await fetch(`${info.studioUrl}/api/slots/ide/clear-cookies`, {
      method: "POST",
      headers: { "X-Studio-Token": server.getAuthToken() },
    });
    expect(clearResp.status).toBe(200);
    const clearJson = (await clearResp.json()) as { ok: boolean; clearedCount: number };
    expect(clearJson.ok).toBe(true);
    expect(clearJson.clearedCount).toBe(2);
    const expiredHeaders = clearResp.headers.getSetCookie();
    expect(expiredHeaders.some((h) => h.includes("__studio_ide__ide_auth=;") && h.includes("Max-Age=0"))).toBe(true);

    // Subsequent fresh request no longer sends old cookies
    await fetch(`${info.ideProxyUrl}/me`);
    expect(receivedIde[receivedIde.length - 1]).toBe("");
  });
});
