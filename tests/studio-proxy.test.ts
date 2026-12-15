import http from "node:http";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import zlib from "node:zlib";
import { describe, it, expect, afterEach } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { ProxyNetworkMonitor } from "../src/bridge/proxy-network-monitor.js";
import { buildStudioBridgeScript } from "../src/studio/bridge-script.js";
import { StudioServer, resolveSlotNavigateUrl } from "../src/studio/server.js";
import {
  STUDIO_UPSTREAM_PREFIX,
  StudioReverseProxy,
  decodeUpstreamOrigin,
  encodeUpstreamOrigin,
  getSlotCookiePrefix,
  injectBridgeIntoHtml,
  parseUpstreamTunnelPath,
  rewriteCspHeader,
  rewriteLocationHeader,
  rewriteOutgoingCookieHeader,
  rewriteRuntimeEnvInHtml,
  rewriteRuntimeEnvJs,
  rewriteSetCookieHeader,
} from "../src/studio/reverse-proxy.js";

describe("StudioReverseProxy header & HTML rewrites", () => {
  it("rewrites Set-Cookie removing Domain/Secure, downgrading SameSite=None to Lax, normalizing Path, and prefixing by slot", () => {
    const out = rewriteSetCookieHeader(
      "JSESSIONID=abc123; Path=/admin; Domain=.example.com; Secure; HttpOnly; SameSite=None",
      "__studio_ide__"
    );
    expect(out.startsWith("__studio_ide__JSESSIONID=abc123;")).toBe(true);
    expect(out).not.toMatch(/Domain=/i);
    expect(out).not.toMatch(/\bSecure\b/i);
    expect(out).toContain("Path=/");
    expect(out).not.toContain("Path=/admin");
    expect(out).toContain("SameSite=Lax");
    expect(out).toContain("HttpOnly");

    // Idempotent when already prefixed
    expect(rewriteSetCookieHeader(out, "__studio_ide__")).toBe(out);

    const appOut = rewriteSetCookieHeader("os_uk=app_tok; HttpOnly", "__studio_app__");
    expect(appOut.startsWith("__studio_app__os_uk=app_tok;")).toBe(true);
    expect(appOut).toContain("Path=/");
    expect(appOut).toContain("SameSite=Lax");

    const noPath = rewriteSetCookieHeader("token=xyz; HttpOnly");
    expect(noPath).toContain("token=xyz");
    expect(noPath).toContain("Path=/");
    expect(noPath).toContain("SameSite=Lax");
  });

  it("rewrites outgoing Cookie header keeping only current slot prefix and stripping it", () => {
    const mixed =
      "__studio_ide__os_uk=ide123; __studio_app__os_uk=app456; __studio_ide__os_portal=dev; plain=dropme";

    expect(rewriteOutgoingCookieHeader(mixed, "__studio_ide__")).toBe(
      "os_uk=ide123; os_portal=dev"
    );
    expect(rewriteOutgoingCookieHeader(mixed, "__studio_app__")).toBe("os_uk=app456");
    expect(
      rewriteOutgoingCookieHeader("__studio_app__os_uk=app456; plain=dropme", "__studio_ide__")
    ).toBeUndefined();
    expect(rewriteOutgoingCookieHeader(undefined, "__studio_ide__")).toBeUndefined();
    expect(getSlotCookiePrefix("ide")).toBe("__studio_ide__");
    expect(getSlotCookiePrefix("app")).toBe("__studio_app__");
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

  it("rewrites upstream Location redirect to proxy origin or upstream tunnel", () => {
    const out = rewriteLocationHeader(
      "https://sit.example.com/login?next=/home",
      "https://sit.example.com",
      "http://ide.localhost:3801"
    );
    expect(out).toBe("http://ide.localhost:3801/login?next=/home");

    const externalOrigin = "https://api.example.com";
    const encoded = encodeUpstreamOrigin(externalOrigin);
    const extOut = rewriteLocationHeader(
      "https://api.example.com/admin/#/login",
      "https://sit.example.com",
      "http://ide.localhost:3801",
      "https://sit.example.com"
    );
    expect(extOut).toBe(`http://ide.localhost:3801${STUDIO_UPSTREAM_PREFIX}${encoded}/admin/#/login`);

    const relOnTunnel = rewriteLocationHeader(
      "/admin/sso?code=1",
      "https://api.example.com",
      "http://ide.localhost:3801",
      "https://sit.example.com"
    );
    expect(relOnTunnel).toBe(
      `http://ide.localhost:3801${STUDIO_UPSTREAM_PREFIX}${encoded}/admin/sso?code=1`
    );

    // Nginx behind TLS termination redirecting /admin -> http://same-host/admin/ stays on primary proxy origin
    const downgradeOut = rewriteLocationHeader(
      "http://sit.example.com/admin/",
      "https://sit.example.com",
      "http://localhost:3833",
      "https://sit.example.com"
    );
    expect(downgradeOut).toBe("http://localhost:3833/admin/");
  });

  it("encodes/decodes valid http(s) origins and rejects non-http or malformed tunnel targets", () => {
    const enc = encodeUpstreamOrigin("https://sitsprint19.tranzvision.com.cn");
    expect(decodeUpstreamOrigin(enc)?.origin).toBe("https://sitsprint19.tranzvision.com.cn");

    const parsed = parseUpstreamTunnelPath(`${STUDIO_UPSTREAM_PREFIX}${enc}/admin/api/login?a=1`);
    expect(parsed?.upstreamOrigin.origin).toBe("https://sitsprint19.tranzvision.com.cn");
    expect(parsed?.upstreamPath).toBe("/admin/api/login?a=1");

    const badFile = Buffer.from("file:///etc/passwd", "utf-8").toString("base64url");
    expect(decodeUpstreamOrigin(badFile)).toBeNull();
    expect(parseUpstreamTunnelPath(`${STUDIO_UPSTREAM_PREFIX}${badFile}/etc/passwd`)).toBeNull();

    const badWithPath = Buffer.from("https://example.com/extra", "utf-8").toString("base64url");
    expect(decodeUpstreamOrigin(badWithPath)).toBeNull();
  });

  it("rewrites runtime-env.js external URLs to same-origin upstream tunnel while preserving paths/hashes/non-http", () => {
    const js = `window.__RUNTIME_ENV__ = {
      THEMES_REPO_URL: 'ssh://git@gitlab.example.com:3120/oasis2/themes.git',
      NEXT_PUBLIC_SERVER_BASE_URL_LOCAL: '/api',
      NEXT_PUBLIC_SERVER_BASE_URL_OASIS: 'https://sitsprint19.tranzvision.com.cn/admin/api',
      NEXT_PUBLIC_OASIS_SERVER_URL: 'https://sitsprint19.tranzvision.com.cn/admin/api',
      NEXT_PUBLIC_OASIS_HOST: 'https://sitsprint19.tranzvision.com.cn/admin',
      NEXT_PUBLIC_LOGIN_URL: 'https://sitsprint19.tranzvision.com.cn/admin/#/login',
      NEXT_PUBLIC_CDN_URL_PREFIX: 'https://sitsprint19.tranzvision.com.cn/admin/api/file/download?fileId=',
      NEXT_PUBLIC_OASIS1_SITE_BASE_URL: 'https://sitsprint19.tranzvision.com.cn/admin/#/',
    };`;
    const enc = encodeUpstreamOrigin("https://sitsprint19.tranzvision.com.cn");
    const proxyOrigin = "http://ide.localhost:3801";
    const out = rewriteRuntimeEnvJs(js, proxyOrigin);

    expect(out).toContain("THEMES_REPO_URL: 'ssh://git@gitlab.example.com:3120/oasis2/themes.git'");
    expect(out).toContain("NEXT_PUBLIC_SERVER_BASE_URL_LOCAL: '/api'");
    expect(out).toContain(
      `NEXT_PUBLIC_SERVER_BASE_URL_OASIS: '${proxyOrigin}${STUDIO_UPSTREAM_PREFIX}${enc}/admin/api'`
    );
    expect(out).toContain(
      `NEXT_PUBLIC_LOGIN_URL: '${proxyOrigin}${STUDIO_UPSTREAM_PREFIX}${enc}/admin/#/login'`
    );
    expect(out).toContain(
      `NEXT_PUBLIC_CDN_URL_PREFIX: '${proxyOrigin}${STUDIO_UPSTREAM_PREFIX}${enc}/admin/api/file/download?fileId='`
    );
    expect(out).toContain(
      `NEXT_PUBLIC_OASIS1_SITE_BASE_URL: '${proxyOrigin}${STUDIO_UPSTREAM_PREFIX}${enc}/admin/#/'`
    );
    // Idempotent
    expect(rewriteRuntimeEnvJs(out, proxyOrigin)).toBe(out);
  });

  it("rewrites inline HTML window.__RUNTIME_ENV__ (both plain and Next.js RSC escaped) without touching other links", () => {
    const enc = encodeUpstreamOrigin("https://sitsprint19.tranzvision.com.cn");
    const proxyOrigin = "http://ide.localhost:3801";
    const html = `<html><head><link rel="icon" href="https://sitsprint19.tranzvision.com.cn/icon.png"/><script>window.__RUNTIME_ENV__={"NEXT_PUBLIC_SERVER_BASE_URL_OASIS":"https://sitsprint19.tranzvision.com.cn/admin/api","NEXT_PUBLIC_LOGIN_URL":"https://sitsprint19.tranzvision.com.cn/admin/#/login"};</script></head><body><script>self.__next_f.push([1,"window.__RUNTIME_ENV__={\\\"NEXT_PUBLIC_SERVER_BASE_URL_OASIS\\\":\\\"https://sitsprint19.tranzvision.com.cn/admin/api\\\"}"])</script></body></html>`;
    const out = rewriteRuntimeEnvInHtml(html, proxyOrigin);

    expect(out).toContain('href="https://sitsprint19.tranzvision.com.cn/icon.png"');
    expect(out).toContain(
      `"NEXT_PUBLIC_SERVER_BASE_URL_OASIS":"${proxyOrigin}${STUDIO_UPSTREAM_PREFIX}${enc}/admin/api"`
    );
    expect(out).toContain(
      `"NEXT_PUBLIC_LOGIN_URL":"${proxyOrigin}${STUDIO_UPSTREAM_PREFIX}${enc}/admin/#/login"`
    );
    expect(out).toContain(
      `\\"NEXT_PUBLIC_SERVER_BASE_URL_OASIS\\":\\"${proxyOrigin}${STUDIO_UPSTREAM_PREFIX}${enc}/admin/api\\"`
    );
  });

  it("updates Next.js RSC Flight T<hex> byte length when rewriting window.__RUNTIME_ENV__ (including split __next_f chunks)", () => {
    const proxyOrigin = "http://localhost:3827";
    const envPayload =
      'window.__RUNTIME_ENV__={"NEXT_PUBLIC_OASIS_HOST":"https://sitsprint19.tranzvision.com.cn/admin","NEXT_PUBLIC_OASIS_SERVER_URL":"https://sitsprint19.tranzvision.com.cn/admin/api","NEXT_PUBLIC_EXPORT_HISTORY_DETAIL":"/excel_export_task/detail"};';
    const origHex = Buffer.byteLength(envPayload, "utf-8").toString(16);

    // Split the serialized Flight payload across two <script>self.__next_f.push(...)</script> tags
    const splitAt = envPayload.indexOf("/detail");
    const part1 = JSON.stringify(`1a:I[8006,[],"default"]\n16:T${origHex},${envPayload.slice(0, splitAt)}`);
    const part2 = JSON.stringify(envPayload.slice(splitAt));
    const html = `<!doctype html><html><head><script>${envPayload}</script></head><body><script>self.__next_f.push([1,${part1}])</script><script>self.__next_f.push([1,${part2}])</script></body></html>`;

    const out = rewriteRuntimeEnvInHtml(html, proxyOrigin);

    // Extract the two pushed JS strings and concatenate them exactly as Next.js Flight client does
    const matches = [...out.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)];
    expect(matches.length).toBe(2);
    const decodedFlight = JSON.parse(matches[0][1]) + JSON.parse(matches[1][1]);

    const tMatch = decodedFlight.match(/16:T([0-9a-f]+),([\s\S]+)$/);
    expect(tMatch).not.toBeNull();
    const declaredBytes = parseInt(tMatch![1], 16);
    const actualPayload = tMatch![2];
    expect(actualPayload).toContain(
      `http://localhost:3827${STUDIO_UPSTREAM_PREFIX}${encodeUpstreamOrigin("https://sitsprint19.tranzvision.com.cn")}/admin/api`
    );
    expect(declaredBytes).toBe(Buffer.byteLength(actualPayload, "utf-8"));
  });

  it("injects studio-bridge.js once at the very start of <head> before business scripts", () => {
    const html = '<html><head><script src="/app.js"></script><title>Test</title></head><body>Hi</body></html>';
    const injected = injectBridgeIntoHtml(html);
    expect(injected).toContain(
      '<head><script src="/__studio_bridge__.js"></script><script src="/app.js"></script>'
    );
    expect(injectBridgeIntoHtml(injected)).toBe(injected);
  });

  it("proxies document.cookie per slot in bridge-script with isolation, Path=/ normalization, deletion and fallback", () => {
    // Shared browser cookie jar simulating localhost shared across ports
    const jar = new Map<string, string>();
    const createSlotEnv = (slotId: string, configurable = true) => {
      class MockDocument {}
      Object.defineProperty(MockDocument.prototype, "cookie", {
        configurable,
        enumerable: true,
        get() {
          return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
        },
        set(raw: string) {
          const parts = String(raw).split(";").map((p) => p.trim()).filter(Boolean);
          if (parts.length === 0) return;
          const eq = parts[0].indexOf("=");
          if (eq <= 0) return;
          const name = parts[0].slice(0, eq).trim();
          const val = parts[0].slice(eq + 1);
          const attrs = parts.slice(1).map((a) => a.toLowerCase());
          const expired =
            attrs.some((a) => a === "max-age=0" || a.startsWith("max-age=-")) ||
            attrs.some((a) => a.startsWith("expires=") && Date.parse(a.slice(8)) <= Date.now());
          if (expired) {
            jar.delete(name);
          } else {
            jar.set(name, val);
          }
        },
      });

      const doc = new MockDocument() as unknown as { cookie: string; title: string };
      doc.title = slotId;
      const win: Record<string, unknown> = {
        location: { hostname: "localhost", protocol: "http:", href: `http://localhost/${slotId}` },
        addEventListener() {},
      };
      const ctx = vm.createContext({
        window: win,
        document: doc,
        Document: MockDocument,
        history: { pushState() {}, replaceState() {} },
        WebSocket: function () {
          throw new Error("skip ws");
        },
        setTimeout: () => 0,
        setInterval: () => 0,
      });
      const script = buildStudioBridgeScript({
        studioPort: 3800,
        slotId,
        slotToken: `tok-${slotId}`,
      });
      vm.runInContext(script, ctx);
      // Idempotent second run
      vm.runInContext(script, ctx);
      return { doc, win };
    };

    const ideEnv = createSlotEnv("ide");
    const appEnv = createSlotEnv("app");

    // Seed an unprefixed cookie in shared jar
    jar.set("unrelated", "1");

    // IDE sets cookies (including Domain/Secure/subpath)
    ideEnv.doc.cookie = "has-login-info=true; Path=/admin; Domain=.example.com; Secure";
    ideEnv.doc.cookie = "os_portal=dev_site";

    expect(jar.get("__studio_ide__has-login-info")).toBe("true");
    expect(jar.get("__studio_ide__os_portal")).toBe("dev_site");
    expect(ideEnv.doc.cookie).toBe("has-login-info=true; os_portal=dev_site");
    // App cannot see IDE cookies or unrelated unprefixed cookies
    expect(appEnv.doc.cookie).toBe("");

    // App sets its own cookies with same key names
    appEnv.doc.cookie = "has-login-info=false; Path=/app";
    appEnv.doc.cookie = "os_portal=emp_site";
    expect(appEnv.doc.cookie).toBe("has-login-info=false; os_portal=emp_site");
    expect(ideEnv.doc.cookie).toBe("has-login-info=true; os_portal=dev_site");

    // Delete via Max-Age=0 and expired Expires only affects own slot
    ideEnv.doc.cookie = "has-login-info=; Max-Age=0; Path=/admin";
    expect(ideEnv.doc.cookie).toBe("os_portal=dev_site");
    expect(appEnv.doc.cookie).toBe("has-login-info=false; os_portal=emp_site");

    appEnv.doc.cookie = "os_portal=; Expires=Thu, 01 Jan 1970 00:00:00 GMT";
    expect(appEnv.doc.cookie).toBe("has-login-info=false");
    expect(ideEnv.doc.cookie).toBe("os_portal=dev_site");

    // Non-configurable cookie descriptor degrades silently without throwing
    expect(() => createSlotEnv("ide", false)).not.toThrow();
  });

  it("intercepts window.open, detached <a>.click(), and <a target=_blank> for relative/same-origin/same-host/sibling-Oasis URLs while skipping download/blob/external links", () => {
    const assignedUrls: string[] = [];
    const fallbackOpens: Array<[unknown, unknown]> = [];
    const fallbackAnchorClicks: string[] = [];
    const clickListeners: Array<(ev: any) => void> = [];

    class MockHTMLAnchorElement {
      private attrs: Record<string, string | null>;
      constructor(attrs: Record<string, string | null>) {
        this.attrs = attrs;
      }
      get href() {
        return this.attrs.href || "";
      }
      get target() {
        return this.attrs.target || "";
      }
      get download() {
        return this.attrs.download || "";
      }
      getAttribute(name: string) {
        return name in this.attrs ? this.attrs[name] : null;
      }
      hasAttribute(name: string) {
        return name in this.attrs && this.attrs[name] !== null;
      }
      click() {
        fallbackAnchorClicks.push(this.attrs.href || "");
      }
    }

    const win: Record<string, any> = {
      location: {
        origin: "http://localhost:3832",
        hostname: "localhost",
        host: "localhost:3832",
        protocol: "http:",
        href: "http://localhost:3832/admin/#/dashboard",
        assign(u: string) {
          assignedUrls.push(u);
        },
      },
      open(u: unknown, target?: unknown) {
        fallbackOpens.push([u, target]);
        return { external: true };
      },
      addEventListener() {},
      history: {
        pushState() {},
        replaceState() {},
        back() {},
      },
    };
    const doc = {
      title: "Admin",
      addEventListener(type: string, fn: (ev: any) => void) {
        if (type === "click") clickListeners.push(fn);
      },
    };

    const ctx = vm.createContext({
      window: win,
      document: doc,
      HTMLAnchorElement: MockHTMLAnchorElement,
      history: win.history,
      URL,
      WebSocket: function () {
        throw new Error("skip ws");
      },
      setTimeout: () => 0,
      setInterval: () => 0,
    });
    const script = buildStudioBridgeScript({
      studioPort: 3831,
      slotId: "app",
      slotToken: "tok-app",
      upstreamOrigin: "https://sitsprint19.tranzvision.com.cn",
    });
    vm.runInContext(script, ctx);

    // 1. window.open relative / same-origin / upstream / same-host http / protocol-relative / sibling Oasis subdomain
    expect(win.open("/app?ac=demoapp", "_blank")).toBe(win);
    expect(win.open("http://localhost:3832/app?ac=other", "_blank")).toBe(win);
    expect(win.open("https://sitsprint19.tranzvision.com.cn/app?ac=demoapp#home", "_blank")).toBe(win);
    expect(win.open("http://sitsprint19.tranzvision.com.cn/app?ac=http-downgrade", "_blank")).toBe(win);
    expect(win.open("//sitsprint19.tranzvision.com.cn/app?ac=proto", "_blank")).toBe(win);
    expect(
      win.open("https://sitsprint18.tranzvision.com.cn/app/demoapp/dashboard?ac=demoapp", "_blank")
    ).toBe(win);
    expect(assignedUrls).toEqual([
      "http://localhost:3832/app?ac=demoapp",
      "http://localhost:3832/app?ac=other",
      "http://localhost:3832/app?ac=demoapp#home",
      "http://localhost:3832/app?ac=http-downgrade",
      "http://localhost:3832/app?ac=proto",
      "http://localhost:3832/app/demoapp/dashboard?ac=demoapp",
    ]);
    expect(fallbackOpens.length).toBe(0);

    // 2. window.open blob:/data:/javascript:/external/non-Oasis-sibling -> delegates to original window.open
    win.open("blob:http://localhost:3832/abc", "_blank");
    win.open("data:text/plain;base64,SGk=", "_blank");
    win.open("javascript:void(0)", "_blank");
    win.open("https://external.example.org/docs", "_blank");
    win.open("https://external.example.org/app/demoapp?ac=demoapp", "_blank");
    win.open("https://docs.tranzvision.com.cn/guide", "_blank");
    expect(assignedUrls.length).toBe(6);
    expect(fallbackOpens.length).toBe(6);

    // 2b. Deferred window.open('', '_blank') / window.open() / window.open('about:blank', '_blank')
    const deferred1 = win.open("", "_blank");
    expect(deferred1).not.toBeNull();
    expect(fallbackOpens.length).toBe(6);
    deferred1.location.href = "https://sitsprint18.tranzvision.com.cn/app/demoapp?ac=deferred1";
    expect(assignedUrls[assignedUrls.length - 1]).toBe(
      "http://localhost:3832/app/demoapp?ac=deferred1"
    );

    const deferred2 = win.open();
    deferred2.location.replace("http://sitsprint19.tranzvision.com.cn/app?ac=deferred2");
    expect(assignedUrls[assignedUrls.length - 1]).toBe("http://localhost:3832/app?ac=deferred2");

    const deferred3 = win.open("about:blank", "_blank");
    deferred3.location.assign("https://external.example.org/out");
    expect(fallbackOpens.length).toBe(7);
    expect(fallbackOpens[fallbackOpens.length - 1][0]).toBe("https://external.example.org/out");

    // 3. Detached <a target="_blank"> programmatic .click() interception
    new MockHTMLAnchorElement({
      href: "https://sitsprint18.tranzvision.com.cn/app/demoapp/dashboard?ac=detached",
      target: "_blank",
    }).click();
    expect(assignedUrls[assignedUrls.length - 1]).toBe(
      "http://localhost:3832/app/demoapp/dashboard?ac=detached"
    );
    expect(fallbackAnchorClicks.length).toBe(0);

    // Detached anchor with download / blob / external / _self falls through to original click()
    new MockHTMLAnchorElement({
      href: "https://sitsprint19.tranzvision.com.cn/api/export.xlsx",
      target: "_blank",
      download: "export.xlsx",
    }).click();
    new MockHTMLAnchorElement({
      href: "blob:http://localhost:3832/blob-1",
      target: "_blank",
    }).click();
    new MockHTMLAnchorElement({
      href: "https://external.example.org/help",
      target: "_blank",
    }).click();
    new MockHTMLAnchorElement({
      href: "/app?ac=self",
      target: "_self",
    }).click();
    expect(fallbackAnchorClicks.length).toBe(4);

    // 4. Connected <a target="_blank"> click event interception
    expect(clickListeners.length).toBe(1);
    const dispatchAnchorClick = (attrs: Record<string, string | null>) => {
      let prevented = false;
      const anchor = {
        tagName: "A",
        getAttribute: (name: string) => (name in attrs ? attrs[name] : null),
        hasAttribute: (name: string) => name in attrs && attrs[name] !== null,
        closest: (sel: string) => (sel === "a[href]" && attrs.href ? anchor : null),
      };
      clickListeners[0]({
        button: 0,
        defaultPrevented: false,
        target: anchor,
        preventDefault() {
          prevented = true;
        },
      });
      return prevented;
    };

    // Upstream target="_blank" intercepted
    expect(
      dispatchAnchorClick({
        href: "https://sitsprint19.tranzvision.com.cn/app?ac=clickapp",
        target: "_blank",
      })
    ).toBe(true);
    expect(assignedUrls[assignedUrls.length - 1]).toBe("http://localhost:3832/app?ac=clickapp");

    // Relative target="_blank" intercepted
    expect(dispatchAnchorClick({ href: "/app?ac=rel", target: "_blank" })).toBe(true);
    expect(assignedUrls[assignedUrls.length - 1]).toBe("http://localhost:3832/app?ac=rel");

    // Sibling Oasis target="_blank" intercepted
    expect(
      dispatchAnchorClick({
        href: "https://sitsprint18.tranzvision.com.cn/app/demoapp?ac=clicksibling",
        target: "_blank",
      })
    ).toBe(true);
    expect(assignedUrls[assignedUrls.length - 1]).toBe(
      "http://localhost:3832/app/demoapp?ac=clicksibling"
    );

    // download attribute skipped
    expect(
      dispatchAnchorClick({
        href: "https://sitsprint19.tranzvision.com.cn/api/export.xlsx",
        target: "_blank",
        download: "",
      })
    ).toBe(false);

    // blob: skipped
    expect(
      dispatchAnchorClick({ href: "blob:http://localhost:3832/123", target: "_blank" })
    ).toBe(false);

    // external origin skipped
    expect(
      dispatchAnchorClick({ href: "https://external.example.org/help", target: "_blank" })
    ).toBe(false);

    // non-_blank skipped
    expect(
      dispatchAnchorClick({ href: "/app?ac=same", target: "_self" })
    ).toBe(false);
    expect(assignedUrls.length).toBe(12);
  });

  it("resolves slot navigate URLs for relative paths, matching upstream/proxy origins, external origins and invalid inputs", () => {
    const target = "https://sitsprint19.tranzvision.com.cn/admin";
    expect(resolveSlotNavigateUrl("/app?ac=demoapp", target, 3832)).toBe("/app?ac=demoapp");
    expect(resolveSlotNavigateUrl("admin/#/login", target, 3832)).toBe("/admin/#/login");
    expect(resolveSlotNavigateUrl("#/dashboard", target, 3832)).toBe("#/dashboard");
    expect(
      resolveSlotNavigateUrl("https://sitsprint19.tranzvision.com.cn/app?ac=demoapp#top", target, 3832)
    ).toBe("/app?ac=demoapp#top");
    expect(
      resolveSlotNavigateUrl("http://localhost:3832/admin/#/users", target, 3832)
    ).toBe("/admin/#/users");
    const extResolved = resolveSlotNavigateUrl("https://other.example.com/x?a=1", target, 3832);
    expect(extResolved).toBe(
      `${STUDIO_UPSTREAM_PREFIX}${encodeUpstreamOrigin("https://other.example.com")}/x?a=1`
    );
    expect(resolveSlotNavigateUrl("", target, 3832)).toBeNull();
    expect(resolveSlotNavigateUrl("javascript:alert(1)", target, 3832)).toBeNull();
    expect(resolveSlotNavigateUrl("blob:http://localhost:3832/1", target, 3832)).toBeNull();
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
      if (req.url === "/admin/config/config.js") {
        res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
        res.end(
          `window.APP_CONFIG = { VUE_APP_BASE_API: '${apiOrigin}/admin', VUE_APP_SITE_HOST: 'sitsprint19.tranzvision.com.cn' };`
        );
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
    expect(setCookie).toContain("__studio_ide__sid=xyz");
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

  it("proxies cross-origin API via /__studio_upstream__/, rewrites runtime-env.js & inline HTML, normalizes cookie Path, and redirects subpath targetUrl", async () => {
    let seenApiHeaders: http.IncomingHttpHeaders = {};
    let seenApiBody = "";

    const apiServer = http.createServer((req, res) => {
      if (req.url === "/admin/api/login?tenant=1" && req.method === "POST") {
        seenApiHeaders = req.headers;
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          seenApiBody = Buffer.concat(chunks).toString("utf-8");
          res.writeHead(200, {
            "Content-Type": "application/json",
            "X-Frame-Options": "SAMEORIGIN",
            "Set-Cookie": "SESSION=s123; Path=/admin; Domain=api.internal; Secure; HttpOnly; SameSite=None",
          });
          res.end(JSON.stringify({ ok: true, user: "admin" }));
        });
        return;
      }
      if (req.url === "/admin/redirect-ext") {
        res.writeHead(302, { Location: "/admin/#/home" });
        res.end();
        return;
      }
      if (req.url === "/admin/config/config.js") {
        res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
        res.end(
          `window.APP_CONFIG = { VUE_APP_BASE_API: '${apiOrigin}/admin', VUE_APP_SITE_HOST: 'sitsprint19.tranzvision.com.cn' };`
        );
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });
    await new Promise<void>((resolve) => apiServer.listen(0, "127.0.0.1", () => resolve()));
    const apiPort = (apiServer.address() as any).port;
    const apiOrigin = `http://127.0.0.1:${apiPort}`;
    cleanups.push(() => new Promise<void>((r) => apiServer.close(() => r())));

    const appServer = http.createServer((req, res) => {
      if (req.url === "/app") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(
          `<!doctype html><html><head><script>window.__RUNTIME_ENV__={"NEXT_PUBLIC_OASIS_SERVER_URL":"${apiOrigin}/admin/api"};</script></head><body>AppHome</body></html>`
        );
        return;
      }
      if (req.url === "/app/runtime-env.js") {
        const body = zlib.gzipSync(
          Buffer.from(
            `window.__RUNTIME_ENV__ = { NEXT_PUBLIC_OASIS_SERVER_URL: '${apiOrigin}/admin/api', NEXT_PUBLIC_LOGIN_URL: '${apiOrigin}/admin/#/login' };`
          )
        );
        res.writeHead(200, {
          "Content-Type": "application/javascript; charset=utf-8",
          "Content-Encoding": "gzip",
        });
        res.end(body);
        return;
      }
      if (req.url === "/admin/config/config.js") {
        res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
        res.end(
          `window.APP_CONFIG = { VUE_APP_BASE_API: '${apiOrigin}/admin', VUE_APP_SITE_HOST: 'sitsprint19.tranzvision.com.cn' };`
        );
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });
    await new Promise<void>((resolve) => appServer.listen(0, "127.0.0.1", () => resolve()));
    const appPort = (appServer.address() as any).port;
    cleanups.push(() => new Promise<void>((r) => appServer.close(() => r())));

    const monitor = new ProxyNetworkMonitor();
    const proxy = new StudioReverseProxy({
      slotId: "app",
      host: "127.0.0.1",
      port: 0,
      studioPort: 3800,
      slotToken: "tok-app",
      targetUrl: `http://127.0.0.1:${appPort}/app`,
      networkMonitor: monitor,
    });
    const proxyPort = await proxy.start();
    cleanups.push(() => proxy.stop());

    const proxyOrigin = `http://127.0.0.1:${proxyPort}`;
    const encodedApi = encodeUpstreamOrigin(apiOrigin);

    // 1. Root request redirects to /app subpath
    const rootResp = await fetch(`${proxyOrigin}/`, { redirect: "manual" });
    expect(rootResp.status).toBe(302);
    expect(rootResp.headers.get("location")).toBe("/app");

    // 2. HTML inline window.__RUNTIME_ENV__ rewritten
    const appHtmlResp = await fetch(`${proxyOrigin}/app`);
    const appHtml = await appHtmlResp.text();
    expect(appHtml).toContain(`${proxyOrigin}${STUDIO_UPSTREAM_PREFIX}${encodedApi}/admin/api`);
    expect(appHtml).toContain("/__studio_bridge__.js");

    // 3. Gzipped /app/runtime-env.js and /admin/config/config.js rewritten
    const envJsResp = await fetch(`${proxyOrigin}/app/runtime-env.js`);
    const envJs = await envJsResp.text();
    expect(envJs).toContain(`${proxyOrigin}${STUDIO_UPSTREAM_PREFIX}${encodedApi}/admin/api`);
    expect(envJs).toContain(`${proxyOrigin}${STUDIO_UPSTREAM_PREFIX}${encodedApi}/admin/#/login`);

    const cfgJsResp = await fetch(`${proxyOrigin}/admin/config/config.js`);
    const cfgJs = await cfgJsResp.text();
    expect(cfgJs).toContain(`VUE_APP_BASE_API: '${proxyOrigin}${STUDIO_UPSTREAM_PREFIX}${encodedApi}/admin'`);
    expect(cfgJs).toContain("VUE_APP_SITE_HOST: 'sitsprint19.tranzvision.com.cn'");

    // 4. Tunneled POST forwards body/headers, normalizes Set-Cookie Path=/, and records in ProxyNetworkMonitor
    const loginResp = await fetch(
      `${proxyOrigin}${STUDIO_UPSTREAM_PREFIX}${encodedApi}/admin/api/login?tenant=1`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: proxyOrigin,
          Referer: `${proxyOrigin}/app`,
        },
        body: JSON.stringify({ username: "admin" }),
      }
    );
    expect(loginResp.status).toBe(200);
    expect(await loginResp.json()).toEqual({ ok: true, user: "admin" });
    expect(seenApiBody).toBe('{"username":"admin"}');
    expect(seenApiHeaders.host).toBe(`127.0.0.1:${apiPort}`);
    expect(seenApiHeaders.origin).toBe(apiOrigin);
    expect(loginResp.headers.get("x-frame-options")).toBeNull();
    const cookie = loginResp.headers.get("set-cookie") || "";
    expect(cookie).toContain("__studio_app__SESSION=s123");
    expect(cookie).toContain("Path=/");
    expect(cookie).not.toContain("Path=/admin");
    expect(cookie).not.toMatch(/Domain=/i);
    expect(cookie).not.toMatch(/\bSecure\b/i);
    expect(cookie).toContain("SameSite=Lax");

    const captured = monitor.listEntries({ urlFilter: "/admin/api/login" });
    expect(captured.length).toBe(1);
    expect(captured[0].url).toBe(`${apiOrigin}/admin/api/login?tenant=1`);

    // 5. Tunneled 302 Location stays inside tunnel
    const redirResp = await fetch(
      `${proxyOrigin}${STUDIO_UPSTREAM_PREFIX}${encodedApi}/admin/redirect-ext`,
      { redirect: "manual" }
    );
    expect(redirResp.status).toBe(302);
    expect(redirResp.headers.get("location")).toBe(
      `${proxyOrigin}${STUDIO_UPSTREAM_PREFIX}${encodedApi}/admin/#/home`
    );

    // 6. Invalid / non-HTTP tunnel target rejected with 400
    const badTarget = Buffer.from("file:///etc/passwd", "utf-8").toString("base64url");
    const badResp = await fetch(`${proxyOrigin}${STUDIO_UPSTREAM_PREFIX}${badTarget}/etc/passwd`);
    expect(badResp.status).toBe(400);

    // 7. Switching targetUrl to include query (?ac=demoapp): / and /?_studio_reload=... preserve query without leaking _studio_reload
    proxy.setTargetUrl(`http://127.0.0.1:${appPort}/app?ac=demoapp`);
    const rootWithQueryResp = await fetch(`${proxyOrigin}/`, { redirect: "manual" });
    expect(rootWithQueryResp.status).toBe(302);
    expect(rootWithQueryResp.headers.get("location")).toBe("/app?ac=demoapp");

    const reloadWithQueryResp = await fetch(`${proxyOrigin}/?_studio_reload=12345`, {
      redirect: "manual",
    });
    expect(reloadWithQueryResp.status).toBe(302);
    expect(reloadWithQueryResp.headers.get("location")).toBe("/app?ac=demoapp");
  });

  it("isolates cookies end-to-end between IDE and App proxy instances (primary & tunnel)", async () => {
    let lastIdeUpstreamCookie: string | undefined;
    let lastAppUpstreamCookie: string | undefined;
    let lastTunnelUpstreamCookie: string | undefined;

    const ideUpstream = http.createServer((req, res) => {
      if (req.url === "/login") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Set-Cookie": "os_uk=ide_secret; Path=/admin; Secure; SameSite=None",
        });
        res.end(JSON.stringify({ slot: "ide" }));
        return;
      }
      lastIdeUpstreamCookie = req.headers.cookie;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ cookie: req.headers.cookie || null }));
    });
    const appUpstream = http.createServer((req, res) => {
      if (req.url === "/login") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Set-Cookie": "os_uk=app_secret; Path=/app; Secure; SameSite=None",
        });
        res.end(JSON.stringify({ slot: "app" }));
        return;
      }
      lastAppUpstreamCookie = req.headers.cookie;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ cookie: req.headers.cookie || null }));
    });
    const tunnelApi = http.createServer((req, res) => {
      lastTunnelUpstreamCookie = req.headers.cookie;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ cookie: req.headers.cookie || null }));
    });

    await Promise.all([
      new Promise<void>((r) => ideUpstream.listen(0, "127.0.0.1", () => r())),
      new Promise<void>((r) => appUpstream.listen(0, "127.0.0.1", () => r())),
      new Promise<void>((r) => tunnelApi.listen(0, "127.0.0.1", () => r())),
    ]);
    const ideUpPort = (ideUpstream.address() as any).port;
    const appUpPort = (appUpstream.address() as any).port;
    const tunnelPort = (tunnelApi.address() as any).port;
    cleanups.push(
      () => new Promise<void>((r) => ideUpstream.close(() => r())),
      () => new Promise<void>((r) => appUpstream.close(() => r())),
      () => new Promise<void>((r) => tunnelApi.close(() => r()))
    );

    const ideProxy = new StudioReverseProxy({
      slotId: "ide",
      host: "127.0.0.1",
      port: 0,
      studioPort: 3800,
      slotToken: "tok-ide",
      targetUrl: `http://127.0.0.1:${ideUpPort}`,
      networkMonitor: new ProxyNetworkMonitor(),
    });
    const appProxy = new StudioReverseProxy({
      slotId: "app",
      host: "127.0.0.1",
      port: 0,
      studioPort: 3800,
      slotToken: "tok-app",
      targetUrl: `http://127.0.0.1:${appUpPort}`,
      networkMonitor: new ProxyNetworkMonitor(),
    });
    const [ideProxyPort, appProxyPort] = await Promise.all([ideProxy.start(), appProxy.start()]);
    cleanups.push(() => ideProxy.stop(), () => appProxy.stop());

    // 1. IDE login sets __studio_ide__os_uk
    const ideLogin = await fetch(`http://127.0.0.1:${ideProxyPort}/login`);
    const ideSetCookie = ideLogin.headers.get("set-cookie") || "";
    expect(ideSetCookie).toContain("__studio_ide__os_uk=ide_secret");
    const ideCookiePair = ideSetCookie.split(";")[0];

    // 2. Browser sends shared jar (only IDE cookie) to App proxy -> App upstream receives NO cookie
    const appCheck1 = await fetch(`http://127.0.0.1:${appProxyPort}/whoami`, {
      headers: { Cookie: `${ideCookiePair}; rogue=1` },
    });
    expect(await appCheck1.json()).toEqual({ cookie: null });
    expect(lastAppUpstreamCookie).toBeUndefined();

    // 3. App login sets __studio_app__os_uk
    const appLogin = await fetch(`http://127.0.0.1:${appProxyPort}/login`);
    const appSetCookie = appLogin.headers.get("set-cookie") || "";
    expect(appSetCookie).toContain("__studio_app__os_uk=app_secret");
    const appCookiePair = appSetCookie.split(";")[0];

    const sharedBrowserCookie = `${ideCookiePair}; ${appCookiePair}; rogue=1`;

    // 4. Both cookies present in browser jar: IDE upstream only gets os_uk=ide_secret, App upstream only gets os_uk=app_secret
    const ideCheck = await fetch(`http://127.0.0.1:${ideProxyPort}/whoami`, {
      headers: { Cookie: sharedBrowserCookie },
    });
    expect(await ideCheck.json()).toEqual({ cookie: "os_uk=ide_secret" });
    expect(lastIdeUpstreamCookie).toBe("os_uk=ide_secret");

    const appCheck2 = await fetch(`http://127.0.0.1:${appProxyPort}/whoami`, {
      headers: { Cookie: sharedBrowserCookie },
    });
    expect(await appCheck2.json()).toEqual({ cookie: "os_uk=app_secret" });
    expect(lastAppUpstreamCookie).toBe("os_uk=app_secret");

    // 5. Tunnel request on App proxy also strips prefix and filters out IDE cookie
    const encTunnel = encodeUpstreamOrigin(`http://127.0.0.1:${tunnelPort}`);
    const tunnelCheck = await fetch(
      `http://127.0.0.1:${appProxyPort}${STUDIO_UPSTREAM_PREFIX}${encTunnel}/api/me`,
      { headers: { Cookie: sharedBrowserCookie } }
    );
    expect(await tunnelCheck.json()).toEqual({ cookie: "os_uk=app_secret" });
    expect(lastTunnelUpstreamCookie).toBe("os_uk=app_secret");

    // 6. Bridge script embeds current upstreamOrigin and refreshes when setTargetUrl changes
    const js1 = await (await fetch(`http://127.0.0.1:${appProxyPort}/__studio_bridge__.js`)).text();
    expect(js1).toContain(`var UPSTREAM_ORIGIN = "http://127.0.0.1:${appUpPort}"`);
    appProxy.setTargetUrl("https://sitsprint19.tranzvision.com.cn/admin");
    const js2 = await (await fetch(`http://127.0.0.1:${appProxyPort}/__studio_bridge__.js`)).text();
    expect(js2).toContain('var UPSTREAM_ORIGIN = "https://sitsprint19.tranzvision.com.cn"');
  });

  it("handles POST /api/slots/:slotId/navigate for goto, back and reload (both connected bridge and disconnected fallback)", async () => {
    const envStorePath = path.join(
      os.tmpdir(),
      `studio-nav-test-${Date.now()}-${Math.random().toString(16).slice(2)}.json`
    );
    const server = new StudioServer({
      host: "127.0.0.1",
      port: 0,
      idePort: 0,
      appPort: 0,
      ideUrl: "https://sitsprint19ide.tranzvision.com.cn",
      appUrl: "https://sitsprint19.tranzvision.com.cn/admin",
      envStorePath,
    });
    const info = await server.start();
    cleanups.push(() => server.stop());

    const base = `http://127.0.0.1:${info.port}`;

    // Disconnected bridge: goto falls back to iframe, back returns 409, invalid url returns 400
    const gotoDisc = await fetch(`${base}/api/slots/app/navigate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "goto",
        url: "https://sitsprint19.tranzvision.com.cn/app?ac=demoapp",
      }),
    });
    expect(gotoDisc.status).toBe(200);
    expect(await gotoDisc.json()).toEqual({
      ok: true,
      slotId: "app",
      action: "goto",
      url: "/app?ac=demoapp",
      via: "iframe",
    });

    const backDisc = await fetch(`${base}/api/slots/app/navigate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "back" }),
    });
    expect(backDisc.status).toBe(409);

    const badGoto = await fetch(`${base}/api/slots/app/navigate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "goto", url: "javascript:alert(1)" }),
    });
    expect(badGoto.status).toBe(400);

    // Connect a mock bridge WS client for slot "app"
    const appToken = server.getBridgeHub().getSlotToken("app")!;
    const receivedRpcs: Array<{ method: string; params: any }> = [];
    const ws = new WebSocket(
      `ws://127.0.0.1:${info.port}/ws/bridge?slot=app&token=${encodeURIComponent(appToken)}`
    );
    cleanups.push(async () => {
      try {
        ws.close();
      } catch {}
    });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    ws.on("message", (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.type === "rpc") {
        receivedRpcs.push({ method: msg.method, params: msg.params });
        ws.send(JSON.stringify({ type: "rpc_result", id: msg.id, ok: true, value: { ok: true } }));
      }
    });

    // Connected bridge: goto, back, reload all route through bridge RPC
    const gotoConn = await fetch(`${base}/api/slots/app/navigate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "goto", url: "/app?ac=demoapp" }),
    });
    expect(gotoConn.status).toBe(200);
    expect(await gotoConn.json()).toEqual({
      ok: true,
      slotId: "app",
      action: "goto",
      url: "/app?ac=demoapp",
      via: "bridge",
    });

    const backConn = await fetch(`${base}/api/slots/app/navigate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "back" }),
    });
    expect(backConn.status).toBe(200);
    expect(await backConn.json()).toMatchObject({ ok: true, action: "back", via: "bridge" });

    const reloadConn = await fetch(`${base}/api/slots/app/navigate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "reload" }),
    });
    expect(reloadConn.status).toBe(200);
    expect(await reloadConn.json()).toMatchObject({ ok: true, action: "reload", via: "bridge" });

    expect(receivedRpcs).toEqual([
      { method: "navigate", params: { url: "/app?ac=demoapp" } },
      { method: "back", params: {} },
      { method: "reload", params: {} },
    ]);
  });
});
