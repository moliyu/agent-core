import http from "node:http";
import zlib from "node:zlib";
import { describe, it, expect, afterEach } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { ProxyNetworkMonitor } from "../src/bridge/proxy-network-monitor.js";
import {
  StudioReverseProxy,
  injectBridgeIntoHtml,
  rewriteCspHeader,
  rewriteLocationHeader,
  rewriteSetCookieHeader,
} from "../src/studio/reverse-proxy.js";

describe("StudioReverseProxy header & HTML rewrites", () => {
  it("rewrites Set-Cookie removing Domain/Secure and downgrading SameSite=None to Lax", () => {
    const out = rewriteSetCookieHeader(
      "JSESSIONID=abc123; Path=/; Domain=.example.com; Secure; HttpOnly; SameSite=None"
    );
    expect(out).not.toMatch(/Domain=/i);
    expect(out).not.toMatch(/\bSecure\b/i);
    expect(out).toContain("SameSite=Lax");
    expect(out).toContain("HttpOnly");
  });

  it("strips frame-ancestors from CSP and permits studio WS/eval", () => {
    const out = rewriteCspHeader(
      "default-src 'self'; frame-ancestors 'none'; connect-src 'self'; script-src 'self'",
      3800
    );
    expect(out).not.toContain("frame-ancestors");
    expect(out).toContain("ws://localhost:3800");
    expect(out).toContain("'unsafe-eval'");
  });

  it("rewrites upstream Location redirect to proxy origin", () => {
    const out = rewriteLocationHeader(
      "https://sit.example.com/login?next=/home",
      "https://sit.example.com",
      "http://ide.localhost:3801"
    );
    expect(out).toBe("http://ide.localhost:3801/login?next=/home");
  });

  it("injects studio-bridge.js once into HTML", () => {
    const html = "<html><head><title>Test</title></head><body>Hi</body></html>";
    const injected = injectBridgeIntoHtml(html);
    expect(injected).toContain('<script src="/__studio_bridge__.js"></script></head>');
    expect(injectBridgeIntoHtml(injected)).toBe(injected);
  });
});

describe("StudioReverseProxy end-to-end HTTP & WS proxy", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn().catch(() => {});
    }
  });

  it("decompresses gzip HTML, injects bridge script, rewrites headers, captures API traffic and proxies WS", async () => {
    const upstreamServer = http.createServer((req, res) => {
      if (req.url === "/gzip-page") {
        const body = zlib.gzipSync(
          Buffer.from("<!doctype html><html><head><title>MockIDE</title></head><body>OK</body></html>")
        );
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Encoding": "gzip",
          "X-Frame-Options": "DENY",
          "Content-Security-Policy": "frame-ancestors 'self'; default-src 'self'",
          "Set-Cookie": "sid=xyz; Domain=example.com; Secure; SameSite=None; Path=/",
        });
        res.end(body);
        return;
      }
      if (req.url === "/redirect") {
        const host = req.headers.host || "";
        res.writeHead(302, { Location: `http://${host}/after-login` });
        res.end();
        return;
      }
      if (req.url === "/admin/api/ping") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ pong: true }));
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });

    const upstreamWss = new WebSocketServer({ server: upstreamServer, path: "/hmr" });
    upstreamWss.on("connection", (ws) => {
      ws.on("message", (msg) => ws.send(`echo:${String(msg)}`));
    });

    await new Promise<void>((resolve) => upstreamServer.listen(0, "127.0.0.1", () => resolve()));
    const upstreamPort = (upstreamServer.address() as any).port;
    cleanups.push(async () => {
      upstreamWss.close();
      await new Promise<void>((r) => upstreamServer.close(() => r()));
    });

    const monitor = new ProxyNetworkMonitor();
    const proxy = new StudioReverseProxy({
      slotId: "ide",
      host: "127.0.0.1",
      port: 0,
      studioPort: 3800,
      slotToken: "tok-123",
      targetUrl: `http://127.0.0.1:${upstreamPort}`,
      networkMonitor: monitor,
    });
    const proxyPort = await proxy.start();
    cleanups.push(() => proxy.stop());

    // 1. gzip HTML + script injection + header stripping
    const htmlResp = await fetch(`http://127.0.0.1:${proxyPort}/gzip-page`);
    expect(htmlResp.status).toBe(200);
    expect(htmlResp.headers.get("x-frame-options")).toBeNull();
    expect(htmlResp.headers.get("content-security-policy")).not.toContain("frame-ancestors");
    const setCookie = htmlResp.headers.get("set-cookie") || "";
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).not.toMatch(/Domain=/i);
    const htmlText = await htmlResp.text();
    expect(htmlText).toContain("/__studio_bridge__.js");
    expect(htmlText).toContain("MockIDE");

    // 2. /__studio_bridge__.js served directly
    const jsResp = await fetch(`http://127.0.0.1:${proxyPort}/__studio_bridge__.js`);
    expect(jsResp.status).toBe(200);
    expect(await jsResp.text()).toContain("OASIS_STUDIO_BRIDGE_LOADED");

    // 3. 302 Location rewrite
    const redirResp = await fetch(`http://127.0.0.1:${proxyPort}/redirect`, {
      redirect: "manual",
    });
    expect(redirResp.status).toBe(302);
    expect(redirResp.headers.get("location")).toBe(`http://127.0.0.1:${proxyPort}/after-login`);

    // 4. API traffic captured by ProxyNetworkMonitor
    const apiResp = await fetch(`http://127.0.0.1:${proxyPort}/admin/api/ping`);
    expect(await apiResp.json()).toEqual({ pong: true });
    const entries = monitor.listEntries({ urlFilter: "/admin/api/ping" });
    expect(entries.length).toBe(1);
    const detail = await monitor.getEntryDetail(entries[0].requestId);
    expect(detail.responseBody).toBe('{"pong":true}');

    // 5. WebSocket HMR passthrough
    const wsEcho = await new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${proxyPort}/hmr`);
      ws.on("open", () => ws.send("hello-hmr"));
      ws.on("message", (d) => {
        ws.close();
        resolve(String(d));
      });
      ws.on("error", reject);
    });
    expect(wsEcho).toBe("echo:hello-hmr");
  });
});
