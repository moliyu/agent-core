/**
 * 生成注入内嵌 IDE / App 页面的轻量 studio-bridge.js（< 4 KB）。
 * 负责与 Studio Server /ws/bridge 建立 WebSocket RPC，承接 eval / navigate / reload / dispatchClick，
 * 并实时上报当前页面 URL、标题与 window.__OASIS_UI_EDITOR_BRIDGE__ 就绪态。
 */
export function buildStudioBridgeScript(options: {
  studioPort: number;
  slotId: string;
  slotToken: string;
  upstreamOrigin?: string;
}): string {
  const { studioPort, slotId, slotToken, upstreamOrigin = "" } = options;

  return `(function () {
  if (window.__OASIS_STUDIO_BRIDGE_LOADED__) return;
  window.__OASIS_STUDIO_BRIDGE_LOADED__ = true;

  var STUDIO_PORT = ${JSON.stringify(studioPort)};
  var SLOT_ID = ${JSON.stringify(slotId)};
  var SLOT_TOKEN = ${JSON.stringify(slotToken)};
  var UPSTREAM_ORIGIN = ${JSON.stringify(upstreamOrigin)};
  var COOKIE_PREFIX = "__studio_" + SLOT_ID + "__";

  function patchDocumentCookie() {
    try {
      if (window.__OASIS_STUDIO_COOKIE_PATCHED__) return;
      var proto =
        typeof Document !== "undefined" && Document.prototype
          ? Document.prototype
          : Object.getPrototypeOf(document);
      var desc = proto ? Object.getOwnPropertyDescriptor(proto, "cookie") : null;
      if (!desc || typeof desc.get !== "function" || typeof desc.set !== "function") {
        var htmlProto =
          typeof HTMLDocument !== "undefined" && HTMLDocument.prototype
            ? HTMLDocument.prototype
            : null;
        if (htmlProto) {
          desc = Object.getOwnPropertyDescriptor(htmlProto, "cookie");
          if (desc) proto = htmlProto;
        }
      }
      if (
        !desc ||
        !desc.configurable ||
        typeof desc.get !== "function" ||
        typeof desc.set !== "function"
      ) {
        return;
      }
      var rawGet = desc.get;
      var rawSet = desc.set;

      Object.defineProperty(proto, "cookie", {
        configurable: true,
        enumerable: Boolean(desc.enumerable),
        get: function () {
          var raw = "";
          try {
            raw = String(rawGet.call(this) || "");
          } catch (e) {
            return "";
          }
          if (!raw) return "";
          var parts = raw.split(";");
          var out = [];
          for (var i = 0; i < parts.length; i++) {
            var item = parts[i].trim();
            if (!item) continue;
            var eqIdx = item.indexOf("=");
            if (eqIdx <= 0) continue;
            var name = item.slice(0, eqIdx).trim();
            if (name.indexOf(COOKIE_PREFIX) === 0) {
              var origName = name.slice(COOKIE_PREFIX.length);
              if (origName) {
                out.push(origName + "=" + item.slice(eqIdx + 1));
              }
            }
          }
          return out.join("; ");
        },
        set: function (val) {
          var str = String(val == null ? "" : val);
          var parts = str.split(";");
          var first = (parts[0] || "").trim();
          if (!first) return;
          var eqIdx = first.indexOf("=");
          if (eqIdx > 0) {
            var name = first.slice(0, eqIdx).trim();
            var value = first.slice(eqIdx + 1);
            if (name && name.indexOf(COOKIE_PREFIX) !== 0) {
              first = COOKIE_PREFIX + name + "=" + value;
            }
          } else if (first.indexOf(COOKIE_PREFIX) !== 0) {
            first = COOKIE_PREFIX + first + "=";
          }
          var kept = [first];
          var hasPath = false;
          for (var i = 1; i < parts.length; i++) {
            var attr = parts[i].trim();
            if (!attr) continue;
            var lower = attr.toLowerCase();
            if (lower.indexOf("domain=") === 0) continue;
            if (lower === "secure") continue;
            if (lower.indexOf("path=") === 0) {
              hasPath = true;
              kept.push("Path=/");
              continue;
            }
            if (lower.indexOf("samesite=") === 0) {
              var ssVal = lower.slice("samesite=".length).trim();
              kept.push(ssVal === "none" ? "SameSite=Lax" : attr);
              continue;
            }
            kept.push(attr);
          }
          if (!hasPath) {
            kept.push("Path=/");
          }
          rawSet.call(this, kept.join("; "));
        },
      });
      window.__OASIS_STUDIO_COOKIE_PATCHED__ = true;
    } catch (e) {}
  }

  patchDocumentCookie();

  function getRegistrableDomain(hostname) {
    var h = String(hostname || "")
      .trim()
      .toLowerCase()
      .replace(/\\.$/, "");
    if (!h || h === "localhost" || /^\\d{1,3}(\\.\\d{1,3}){3}$/.test(h) || h.indexOf(":") !== -1) {
      return "";
    }
    var parts = h.split(".");
    if (parts.length < 2) return "";
    var last = parts[parts.length - 1];
    var secondLast = parts[parts.length - 2];
    var multiPartSecond = {
      com: 1,
      net: 1,
      org: 1,
      gov: 1,
      edu: 1,
      co: 1,
      ac: 1,
    };
    if (parts.length >= 3 && last.length === 2 && multiPartSecond[secondLast]) {
      return parts.slice(-3).join(".");
    }
    return parts.slice(-2).join(".");
  }

  function isOasisAppPath(parsed) {
    var pathname = parsed && parsed.pathname ? String(parsed.pathname) : "";
    if (/^\\/(app|admin)(\\/|$)/i.test(pathname)) return true;
    var search = parsed && parsed.search ? String(parsed.search) : "";
    if (/[?&]ac=[^&]+/i.test(search)) return true;
    return false;
  }

  function rewriteInFrameUrl(rawUrl, upstreamOrigin) {
    if (rawUrl == null) return null;
    var trimmed = String(rawUrl).trim();
    if (!trimmed) return null;
    var lower = trimmed.toLowerCase();
    if (
      lower.indexOf("blob:") === 0 ||
      lower.indexOf("data:") === 0 ||
      lower.indexOf("javascript:") === 0 ||
      lower.indexOf("mailto:") === 0 ||
      lower.indexOf("tel:") === 0 ||
      lower.indexOf("about:") === 0
    ) {
      return null;
    }
    var currentOrigin =
      window.location.origin || window.location.protocol + "//" + window.location.host;
    var currentHref = window.location.href || currentOrigin + "/";
    var parsed;
    try {
      parsed = new URL(trimmed, currentHref);
    } catch (e) {
      return null;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    if (parsed.origin.toLowerCase() === currentOrigin.toLowerCase()) {
      return parsed.href;
    }
    var upOrigin = String(upstreamOrigin || UPSTREAM_ORIGIN || "")
      .trim()
      .replace(/\\/+$/, "");
    if (upOrigin) {
      try {
        var upParsed = new URL(upOrigin);
        if (parsed.host.toLowerCase() === upParsed.host.toLowerCase()) {
          return currentOrigin + parsed.pathname + parsed.search + parsed.hash;
        }
        var parsedDomain = getRegistrableDomain(parsed.hostname);
        var upDomain = getRegistrableDomain(upParsed.hostname);
        if (parsedDomain && upDomain && parsedDomain === upDomain && isOasisAppPath(parsed)) {
          return currentOrigin + parsed.pathname + parsed.search + parsed.hash;
        }
      } catch (e) {}
    }
    return null;
  }

  function shouldInterceptAnchor(anchor) {
    if (!anchor) return false;
    if (
      (typeof anchor.hasAttribute === "function" && anchor.hasAttribute("download")) ||
      Boolean(anchor.download)
    ) {
      return false;
    }
    var targetAttr =
      typeof anchor.getAttribute === "function"
        ? String(anchor.getAttribute("target") || "")
            .trim()
            .toLowerCase()
        : String(anchor.target || "")
            .trim()
            .toLowerCase();
    return targetAttr === "_blank";
  }

  function createDeferredPopupProxy(origOpen, target, features) {
    var handleUrl = function (nextUrl) {
      if (nextUrl == null) return;
      var str = String(nextUrl).trim();
      if (!str || str.toLowerCase() === "about:blank") return;
      var rewritten = rewriteInFrameUrl(str, UPSTREAM_ORIGIN);
      if (rewritten) {
        window.location.assign(rewritten);
        return;
      }
      if (origOpen) {
        origOpen(str, target || "_blank", features);
      }
    };
    var locProxy = {
      assign: handleUrl,
      replace: handleUrl,
    };
    Object.defineProperty(locProxy, "href", {
      configurable: true,
      enumerable: true,
      get: function () {
        return window.location.href;
      },
      set: function (val) {
        handleUrl(val);
      },
    });
    var winProxy = {
      closed: false,
      opener: window,
      focus: function () {},
      blur: function () {},
      close: function () {
        winProxy.closed = true;
      },
    };
    Object.defineProperty(winProxy, "location", {
      configurable: true,
      enumerable: true,
      get: function () {
        return locProxy;
      },
      set: function (val) {
        handleUrl(val);
      },
    });
    return winProxy;
  }

  function patchInFrameNavigation() {
    try {
      if (window.__OASIS_STUDIO_NAV_PATCHED__) return;
      window.__OASIS_STUDIO_NAV_PATCHED__ = true;
      var origOpen = typeof window.open === "function" ? window.open.bind(window) : null;
      window.open = function (url, target, features) {
        var rawStr = url == null ? "" : String(url).trim();
        var lowerRaw = rawStr.toLowerCase();
        var targetNorm = String(target == null ? "" : target)
          .trim()
          .toLowerCase();
        if (!rawStr || lowerRaw === "about:blank") {
          if (!targetNorm || targetNorm === "_blank") {
            return createDeferredPopupProxy(origOpen, target, features);
          }
        } else {
          var rewritten = rewriteInFrameUrl(rawStr, UPSTREAM_ORIGIN);
          if (rewritten) {
            window.location.assign(rewritten);
            return window;
          }
        }
        if (origOpen) {
          return origOpen(url, target, features);
        }
        return null;
      };

      if (
        typeof HTMLAnchorElement !== "undefined" &&
        HTMLAnchorElement.prototype &&
        typeof HTMLAnchorElement.prototype.click === "function"
      ) {
        var origAnchorClick = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function () {
          try {
            if (shouldInterceptAnchor(this)) {
              var href =
                typeof this.getAttribute === "function" ? this.getAttribute("href") : this.href;
              if (href) {
                var rewritten = rewriteInFrameUrl(href, UPSTREAM_ORIGIN);
                if (rewritten) {
                  window.location.assign(rewritten);
                  return;
                }
              }
            }
          } catch (e) {}
          return origAnchorClick.apply(this, arguments);
        };
      }

      if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
        document.addEventListener(
          "click",
          function (event) {
            if (!event || event.defaultPrevented) return;
            if (event.button && event.button !== 0) return;
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            var node = event.target;
            var anchor = null;
            if (node && typeof node.closest === "function") {
              anchor = node.closest("a[href]");
            } else {
              while (node) {
                if (
                  node.tagName &&
                  String(node.tagName).toUpperCase() === "A" &&
                  typeof node.getAttribute === "function" &&
                  node.getAttribute("href")
                ) {
                  anchor = node;
                  break;
                }
                node = node.parentNode;
              }
            }
            if (!shouldInterceptAnchor(anchor)) return;
            var href = anchor.getAttribute("href");
            if (!href) return;
            var rewritten = rewriteInFrameUrl(href, UPSTREAM_ORIGIN);
            if (!rewritten) return;
            event.preventDefault();
            window.location.assign(rewritten);
          },
          true
        );
      }
    } catch (e) {}
  }

  patchInFrameNavigation();

  var ws = null;
  var reconnectDelay = 500;
  var lastStateJson = "";
  var AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

  function resolveHubUrl() {
    var host = window.location.hostname || "localhost";
    if (host.endsWith(".localhost")) {
      host = "localhost";
    }
    var proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    return (
      proto +
      "//" +
      host +
      ":" +
      STUDIO_PORT +
      "/ws/bridge?slot=" +
      encodeURIComponent(SLOT_ID) +
      "&token=" +
      encodeURIComponent(SLOT_TOKEN)
    );
  }

  function isBridgeReady() {
    try {
      var b = window.__OASIS_UI_EDITOR_BRIDGE__;
      if (!b) return false;
      if (typeof b.getAvailability === "function") {
        var av = b.getAvailability();
        return Boolean(av && av.ok && av.data && av.data.available);
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  function getStatePayload() {
    return {
      type: "state",
      slotId: SLOT_ID,
      url: window.location.href,
      title: document.title || "",
      bridgeReady: isBridgeReady(),
      ts: Date.now(),
    };
  }

  function sendState(force) {
    if (!ws || ws.readyState !== 1) return;
    var payload = getStatePayload();
    var json = JSON.stringify({
      url: payload.url,
      title: payload.title,
      bridgeReady: payload.bridgeReady,
    });
    if (!force && json === lastStateJson) return;
    lastStateJson = json;
    try {
      ws.send(JSON.stringify(payload));
    } catch (e) {}
  }

  async function runEval(expression, awaitPromise) {
    var fn;
    try {
      fn = new AsyncFunction("return (" + expression + ");");
    } catch (syntaxErr) {
      fn = new AsyncFunction(expression);
    }
    var result = fn();
    if (awaitPromise !== false && result && typeof result.then === "function") {
      result = await result;
    }
    return result;
  }

  function runDispatchClick(x, y) {
    var el = document.elementFromPoint(x, y);
    if (!el) {
      throw new Error("目标坐标 (" + x + ", " + y + ") 未找到可点击元素");
    }
    var common = {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: x,
      clientY: y,
      button: 0,
      buttons: 1,
      view: window,
    };
    if (typeof PointerEvent === "function") {
      el.dispatchEvent(new PointerEvent("pointerdown", common));
    }
    el.dispatchEvent(new MouseEvent("mousedown", common));
    if (typeof PointerEvent === "function") {
      el.dispatchEvent(new PointerEvent("pointerup", common));
    }
    el.dispatchEvent(new MouseEvent("mouseup", common));
    el.dispatchEvent(new MouseEvent("click", common));
    if (typeof el.click === "function") {
      el.click();
    }
    return { clicked: true, tagName: el.tagName };
  }

  async function handleRpc(msg) {
    var id = msg.id;
    var method = msg.method;
    var params = msg.params || {};
    try {
      var value;
      if (method === "eval") {
        value = await runEval(String(params.expression || ""), params.awaitPromise);
      } else if (method === "navigate") {
        if (params.url) {
          var navRaw = String(params.url);
          var navRewritten = rewriteInFrameUrl(navRaw, UPSTREAM_ORIGIN);
          window.location.assign(navRewritten || navRaw);
        }
        value = { navigated: true };
      } else if (method === "back") {
        window.history.back();
        setTimeout(function () { sendState(false); }, 100);
        value = { backed: true };
      } else if (method === "reload") {
        window.location.reload();
        value = { reloaded: true };
      } else if (method === "dispatchClick") {
        value = runDispatchClick(Number(params.x || 0), Number(params.y || 0));
      } else {
        throw new Error("不支持的 RPC 方法: " + method);
      }
      if (ws && ws.readyState === 1) {
        ws.send(JSON.stringify({ type: "rpc_result", id: id, ok: true, value: value }));
      }
    } catch (err) {
      if (ws && ws.readyState === 1) {
        ws.send(
          JSON.stringify({
            type: "rpc_result",
            id: id,
            ok: false,
            error: err && err.message ? String(err.message) : String(err),
          })
        );
      }
    }
  }

  var pendingConsoleErrors = [];

  function formatConsoleArg(arg) {
    if (arg == null) return String(arg);
    if (typeof arg === "string") return arg;
    if (arg instanceof Error) return arg.message || String(arg);
    try {
      return JSON.stringify(arg);
    } catch (e) {
      return String(arg);
    }
  }

  function pushConsoleError(message, source) {
    var msgText = String(message || "").replace(/\\s+/g, " ").trim();
    if (!msgText) return;
    if (msgText.length > 300) msgText = msgText.slice(0, 297) + "...";
    var payload = {
      type: "console_error",
      slotId: SLOT_ID,
      message: msgText,
      source: source ? String(source).slice(0, 120) : undefined,
      ts: Date.now(),
    };
    if (ws && ws.readyState === 1) {
      try {
        ws.send(JSON.stringify(payload));
        return;
      } catch (e) {}
    }
    pendingConsoleErrors.push(payload);
    if (pendingConsoleErrors.length > 20) {
      pendingConsoleErrors.shift();
    }
  }

  function flushPendingConsoleErrors() {
    if (!ws || ws.readyState !== 1 || pendingConsoleErrors.length === 0) return;
    var items = pendingConsoleErrors.splice(0, pendingConsoleErrors.length);
    for (var i = 0; i < items.length; i++) {
      try {
        ws.send(JSON.stringify(items[i]));
      } catch (e) {}
    }
  }

  function hookConsoleErrors() {
    try {
      if (typeof console !== "undefined" && typeof console.error === "function") {
        var origError = console.error;
        console.error = function () {
          try {
            var parts = [];
            for (var i = 0; i < arguments.length; i++) {
              parts.push(formatConsoleArg(arguments[i]));
            }
            pushConsoleError(parts.join(" "), "console.error");
          } catch (e) {}
          return origError.apply(console, arguments);
        };
      }
      window.addEventListener("error", function (ev) {
        try {
          var text = (ev && ev.message) || "Uncaught error";
          var src = ev && ev.filename ? ev.filename + (ev.lineno ? ":" + ev.lineno : "") : "window.error";
          pushConsoleError(text, src);
        } catch (e) {}
      });
      window.addEventListener("unhandledrejection", function (ev) {
        try {
          var reason = ev && ev.reason;
          var text = reason instanceof Error ? reason.message || String(reason) : formatConsoleArg(reason);
          pushConsoleError(text || "Unhandled promise rejection", "unhandledrejection");
        } catch (e) {}
      });
    } catch (e) {}
  }

  function connect() {
    try {
      ws = new WebSocket(resolveHubUrl());
    } catch (e) {
      setTimeout(connect, reconnectDelay);
      return;
    }

    ws.onopen = function () {
      reconnectDelay = 500;
      lastStateJson = "";
      sendState(true);
      flushPendingConsoleErrors();
    };

    ws.onmessage = function (ev) {
      var msg;
      try {
        msg = JSON.parse(String(ev.data || "{}"));
      } catch (e) {
        return;
      }
      if (msg && msg.type === "rpc") {
        handleRpc(msg);
      } else if (msg && msg.type === "ping") {
        try {
          ws.send(JSON.stringify({ type: "pong", ts: Date.now() }));
        } catch (e) {}
      }
    };

    ws.onclose = function () {
      ws = null;
      var delay = reconnectDelay;
      reconnectDelay = Math.min(reconnectDelay * 1.5, 3000);
      setTimeout(connect, delay);
    };

    ws.onerror = function () {
      try {
        ws && ws.close();
      } catch (e) {}
    };
  }

  function hookHistory() {
    var origPush = history.pushState;
    var origReplace = history.replaceState;
    history.pushState = function () {
      var res = origPush.apply(this, arguments);
      sendState(false);
      setTimeout(function () { sendState(false); }, 50);
      return res;
    };
    history.replaceState = function () {
      var res = origReplace.apply(this, arguments);
      sendState(false);
      setTimeout(function () { sendState(false); }, 50);
      return res;
    };
    window.addEventListener("popstate", function () { sendState(false); });
    window.addEventListener("hashchange", function () { sendState(false); });
  }

  hookConsoleErrors();
  hookHistory();
  connect();
  setInterval(function () { sendState(false); }, 1500);
})();
`;
}
