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

  var pickerActive = false;
  var pickerOverlay = null;
  var pickerLabel = null;
  var pickerHoverTarget = null;

  function isPickerUiNode(node) {
    var cur = node;
    while (cur && cur.nodeType === 1) {
      if (typeof cur.getAttribute === "function" && cur.getAttribute("data-studio-picker-ui") === "1") {
        return true;
      }
      cur = cur.parentNode;
    }
    return false;
  }

  function cleanText(str, maxLen) {
    var s = String(str || "").replace(/\\s+/g, " ").trim();
    if (!s) return "";
    if (s.length <= maxLen) return s;
    return s.slice(0, Math.max(0, maxLen - 3)) + "...";
  }

  function inferComponentFromClasses(el) {
    if (!el) return "";
    var cls = typeof el.className === "string" ? el.className : "";
    if (!cls) return "";
    var parts = cls.split(/\\s+/);
    for (var i = 0; i < parts.length; i++) {
      var token = parts[i];
      if (!token) continue;
      if (/^ant-[a-z0-9-]+$/i.test(token)) {
        return token;
      }
    }
    return "";
  }

  function extractFromReactFiber(el) {
    var result = { nodeId: "", componentName: "" };
    if (!el || typeof el !== "object") return result;
    try {
      var keys = Object.keys(el);
      var fiber = null;
      var propsObj = null;
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        if (!fiber && (k.indexOf("__reactFiber$") === 0 || k.indexOf("__reactInternalInstance$") === 0)) {
          fiber = el[k];
        } else if (!propsObj && k.indexOf("__reactProps$") === 0) {
          propsObj = el[k];
        }
      }
      if (propsObj && typeof propsObj === "object") {
        var directId = propsObj["data-node-id"] || propsObj["node-id"] || propsObj.nodeId;
        if (typeof directId === "string" && directId.trim()) {
          result.nodeId = directId.trim();
        }
      }
      var cur = fiber;
      var steps = 0;
      var skipNames = {
        Fragment: 1,
        Suspense: 1,
        StrictMode: 1,
        ContextProvider: 1,
        ContextConsumer: 1,
        Provider: 1,
        Consumer: 1,
        NodeElement: 1,
        RenderNodeToElement: 1,
        SimpleElement: 1,
      };
      while (cur && steps < 25) {
        steps++;
        var mp = cur.memoizedProps;
        if (!result.nodeId && mp && typeof mp === "object") {
          var fid = mp["data-node-id"] || mp["node-id"] || mp.nodeId;
          if (typeof fid === "string" && fid.trim()) {
            result.nodeId = fid.trim();
          } else if (typeof mp.id === "string" && mp.id.trim() && cur.type && (cur.type.name === "NodeElement" || cur.type.displayName === "NodeElement")) {
            result.nodeId = mp.id.trim();
          }
        }
        if (!result.componentName && cur.type && typeof cur.type !== "string") {
          var t = cur.type;
          var cname =
            (typeof t.displayName === "string" && t.displayName) ||
            (typeof t.name === "string" && t.name) ||
            (t.render && (t.render.displayName || t.render.name)) ||
            (t.type && (t.type.displayName || t.type.name)) ||
            "";
          if (cname && !skipNames[cname] && cname.charAt(0) !== "_") {
            result.componentName = cname;
          }
        }
        if (result.nodeId && result.componentName) break;
        cur = cur.return;
      }
    } catch (e) {}
    return result;
  }

  function lookupIdeNodeMeta(nodeId) {
    if (!nodeId) return null;
    try {
      var b = window.__OASIS_UI_EDITOR_BRIDGE__;
      if (!b || typeof b.getSnapshot !== "function") return null;
      var snap = b.getSnapshot();
      var nodes = snap && snap.data && snap.data.serializedNodes;
      if (!nodes || typeof nodes !== "object") return null;
      var node = nodes[nodeId];
      if (!node || typeof node !== "object") return null;
      var compName =
        (node.custom && typeof node.custom.displayName === "string" && node.custom.displayName) ||
        (typeof node.displayName === "string" && node.displayName) ||
        (node.type && typeof node.type.resolvedName === "string" && node.type.resolvedName) ||
        "";
      var parentNodeId = typeof node.parent === "string" ? node.parent : "";
      var parentComp = "";
      if (parentNodeId && nodes[parentNodeId]) {
        var pn = nodes[parentNodeId];
        parentComp =
          (pn.custom && typeof pn.custom.displayName === "string" && pn.custom.displayName) ||
          (typeof pn.displayName === "string" && pn.displayName) ||
          (pn.type && typeof pn.type.resolvedName === "string" && pn.type.resolvedName) ||
          "";
      }
      return {
        componentName: compName,
        parentNodeId: parentNodeId,
        parentComponentName: parentComp,
      };
    } catch (e) {
      return null;
    }
  }

  function buildShortSelector(el, nodeId) {
    if (!el || el.nodeType !== 1) return "";
    if (nodeId) {
      return '[data-node-id="' + String(nodeId).replace(/"/g, '\\\\"') + '"]';
    }
    if (el.id && typeof el.id === "string" && /^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(el.id)) {
      return "#" + el.id;
    }
    if (typeof el.getAttribute === "function") {
      var testId = el.getAttribute("data-testid");
      if (testId) {
        return '[data-testid="' + String(testId).replace(/"/g, '\\\\"') + '"]';
      }
    }
    var segs = [];
    var cur = el;
    var depth = 0;
    while (cur && cur.nodeType === 1 && depth < 3) {
      var tag = String(cur.tagName || "div").toLowerCase();
      if (cur.id && /^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(cur.id)) {
        segs.unshift(tag + "#" + cur.id);
        break;
      }
      var cls = typeof cur.className === "string" ? cur.className.trim() : "";
      var clsPart = "";
      if (cls) {
        var list = cls.split(/\\s+/).filter(function (c) {
          return c && c.length <= 32 && /^[a-zA-Z0-9_-]+$/.test(c);
        }).slice(0, 2);
        if (list.length > 0) clsPart = "." + list.join(".");
      }
      segs.unshift(tag + clsPart);
      if (tag === "body" || tag === "html") break;
      cur = cur.parentNode;
      depth++;
    }
    return segs.join(" > ");
  }

  function extractPickedElementInfo(target) {
    var el = target && target.nodeType === 1 ? target : (target && target.parentElement) || document.body;
    var tagName = el && el.tagName ? String(el.tagName).toLowerCase() : "div";
    var nodeId = "";
    var componentName = "";
    var parentNodeId = "";
    var parentComponentName = "";
    var nodeEl = null;

    var cur = el;
    var walk = 0;
    while (cur && cur.nodeType === 1 && walk < 12) {
      walk++;
      var getAttr = typeof cur.getAttribute === "function" ? cur.getAttribute.bind(cur) : function () { return null; };
      var attrNodeId = getAttr("data-node-id") || getAttr("node-id") || getAttr("data-craft-node-id") || "";
      if (attrNodeId) {
        if (!nodeId) {
          nodeId = String(attrNodeId).trim();
          nodeEl = cur;
        } else if (!parentNodeId && String(attrNodeId).trim() !== nodeId) {
          parentNodeId = String(attrNodeId).trim();
          var pComp = getAttr("data-component") || getAttr("data-component-name") || "";
          if (pComp) parentComponentName = String(pComp).trim();
          break;
        }
      }
      if (!componentName) {
        var attrComp = getAttr("data-component") || getAttr("data-component-name") || "";
        if (attrComp) componentName = String(attrComp).trim();
      }
      if (!nodeId || !componentName) {
        var fiberInfo = extractFromReactFiber(cur);
        if (!nodeId && fiberInfo.nodeId) {
          nodeId = fiberInfo.nodeId;
          nodeEl = cur;
        }
        if (!componentName && fiberInfo.componentName) {
          componentName = fiberInfo.componentName;
        }
      }
      cur = cur.parentNode;
    }

    if (nodeId) {
      var ideMeta = lookupIdeNodeMeta(nodeId);
      if (ideMeta) {
        if (ideMeta.componentName) componentName = ideMeta.componentName;
        if (ideMeta.parentNodeId) parentNodeId = ideMeta.parentNodeId;
        if (ideMeta.parentComponentName) parentComponentName = ideMeta.parentComponentName;
      }
    }

    if (!componentName) {
      var testId = el && typeof el.getAttribute === "function" ? el.getAttribute("data-testid") : "";
      componentName = inferComponentFromClasses(el) || (testId ? String(testId).trim() : "");
    }

    var measureEl = nodeEl || el;
    var rawRect = measureEl && typeof measureEl.getBoundingClientRect === "function"
      ? measureEl.getBoundingClientRect()
      : { left: 0, top: 0, width: 0, height: 0 };
    var rect = {
      x: Math.round(Number(rawRect.left || 0)),
      y: Math.round(Number(rawRect.top || 0)),
      width: Math.round(Number(rawRect.width || 0)),
      height: Math.round(Number(rawRect.height || 0)),
    };

    var rawText = (el && (el.innerText || el.textContent)) || "";
    var text = cleanText(rawText, 60);

    var info = {
      slotId: SLOT_ID,
      tagName: tagName,
      selector: buildShortSelector(measureEl || el, nodeId),
      rect: rect,
      url: window.location.href,
      pickedAt: Date.now(),
    };
    if (nodeId) info.nodeId = nodeId;
    if (componentName) info.componentName = componentName;
    if (text) info.text = text;
    if (parentNodeId) info.parentNodeId = parentNodeId;
    if (parentComponentName) info.parentComponentName = parentComponentName;
    return info;
  }

  function ensurePickerOverlay() {
    if (!document || !document.body) return;
    if (!pickerOverlay) {
      pickerOverlay = document.createElement("div");
      pickerOverlay.setAttribute("data-studio-picker-ui", "1");
      pickerOverlay.style.position = "fixed";
      pickerOverlay.style.pointerEvents = "none";
      pickerOverlay.style.zIndex = "2147483647";
      pickerOverlay.style.border = "2px solid #58a6ff";
      pickerOverlay.style.background = "rgba(88, 166, 255, 0.14)";
      pickerOverlay.style.borderRadius = "3px";
      pickerOverlay.style.boxSizing = "border-box";
      pickerOverlay.style.display = "none";
      document.body.appendChild(pickerOverlay);
    }
    if (!pickerLabel) {
      pickerLabel = document.createElement("div");
      pickerLabel.setAttribute("data-studio-picker-ui", "1");
      pickerLabel.style.position = "fixed";
      pickerLabel.style.pointerEvents = "none";
      pickerLabel.style.zIndex = "2147483647";
      pickerLabel.style.padding = "2px 6px";
      pickerLabel.style.background = "#1f6feb";
      pickerLabel.style.color = "#ffffff";
      pickerLabel.style.fontFamily = "ui-monospace, SFMono-Regular, Menlo, monospace";
      pickerLabel.style.fontSize = "12px";
      pickerLabel.style.lineHeight = "1.4";
      pickerLabel.style.borderRadius = "4px";
      pickerLabel.style.whiteSpace = "nowrap";
      pickerLabel.style.maxWidth = "320px";
      pickerLabel.style.overflow = "hidden";
      pickerLabel.style.textOverflow = "ellipsis";
      pickerLabel.style.display = "none";
      document.body.appendChild(pickerLabel);
    }
  }

  function removePickerOverlay() {
    try {
      if (pickerOverlay && pickerOverlay.parentNode) {
        pickerOverlay.parentNode.removeChild(pickerOverlay);
      }
      if (pickerLabel && pickerLabel.parentNode) {
        pickerLabel.parentNode.removeChild(pickerLabel);
      }
    } catch (e) {}
    pickerOverlay = null;
    pickerLabel = null;
    pickerHoverTarget = null;
  }

  function updatePickerHighlight(target) {
    if (!pickerActive || !target || target.nodeType !== 1 || isPickerUiNode(target)) return;
    ensurePickerOverlay();
    if (!pickerOverlay || !pickerLabel) return;
    if (pickerHoverTarget === target) return;
    pickerHoverTarget = target;
    var rect = typeof target.getBoundingClientRect === "function"
      ? target.getBoundingClientRect()
      : { left: 0, top: 0, width: 0, height: 0 };
    pickerOverlay.style.display = "block";
    pickerOverlay.style.left = Math.round(rect.left || 0) + "px";
    pickerOverlay.style.top = Math.round(rect.top || 0) + "px";
    pickerOverlay.style.width = Math.max(0, Math.round(rect.width || 0)) + "px";
    pickerOverlay.style.height = Math.max(0, Math.round(rect.height || 0)) + "px";

    var preview = extractPickedElementInfo(target);
    var labelText = preview.componentName || preview.tagName || "element";
    if (preview.nodeId) labelText += " (" + preview.nodeId + ")";
    pickerLabel.textContent = labelText;
    pickerLabel.style.display = "block";
    var topPos = Math.round(rect.top || 0) - 24;
    if (topPos < 4) topPos = Math.round((rect.top || 0) + (rect.height || 0) + 4);
    var leftPos = Math.max(4, Math.round(rect.left || 0));
    pickerLabel.style.top = topPos + "px";
    pickerLabel.style.left = leftPos + "px";
  }

  function sendPickerWs(payload) {
    if (ws && ws.readyState === 1) {
      try {
        ws.send(JSON.stringify(payload));
      } catch (e) {}
    }
  }

  function onPickerMouseMove(event) {
    if (!pickerActive || !event) return;
    var target = event.target;
    if (target && isPickerUiNode(target)) return;
    updatePickerHighlight(target);
  }

  function onPickerPointerDown(event) {
    if (!pickerActive || !event) return;
    if (event.target && isPickerUiNode(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    if (typeof event.stopImmediatePropagation === "function") {
      event.stopImmediatePropagation();
    }
  }

  function onPickerClick(event) {
    if (!pickerActive || !event) return;
    if (event.target && isPickerUiNode(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    if (typeof event.stopImmediatePropagation === "function") {
      event.stopImmediatePropagation();
    }
    var info = extractPickedElementInfo(event.target);
    stopPicker("picked", false);
    sendPickerWs({
      type: "element_picked",
      slotId: SLOT_ID,
      element: info,
    });
  }

  function onPickerKeyDown(event) {
    if (!pickerActive || !event) return;
    if (event.key === "Escape" || event.key === "Esc" || event.keyCode === 27) {
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === "function") {
        event.stopImmediatePropagation();
      }
      stopPicker("escape", true);
    }
  }

  function startPicker() {
    if (pickerActive) {
      return { active: true };
    }
    pickerActive = true;
    ensurePickerOverlay();
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("mousemove", onPickerMouseMove, true);
      document.addEventListener("pointerdown", onPickerPointerDown, true);
      document.addEventListener("mousedown", onPickerPointerDown, true);
      document.addEventListener("click", onPickerClick, true);
      document.addEventListener("keydown", onPickerKeyDown, true);
    }
    sendPickerWs({
      type: "picker_state",
      slotId: SLOT_ID,
      active: true,
      reason: "started",
    });
    return { active: true };
  }

  function stopPicker(reason, notify) {
    var wasActive = pickerActive;
    pickerActive = false;
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("mousemove", onPickerMouseMove, true);
      document.removeEventListener("pointerdown", onPickerPointerDown, true);
      document.removeEventListener("mousedown", onPickerPointerDown, true);
      document.removeEventListener("click", onPickerClick, true);
      document.removeEventListener("keydown", onPickerKeyDown, true);
    }
    removePickerOverlay();
    if (notify !== false && wasActive) {
      sendPickerWs({
        type: "picker_state",
        slotId: SLOT_ID,
        active: false,
        reason: reason || "stopped",
      });
    }
    return { active: false };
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
        if (ws && ws.readyState === 1) {
          ws.send(JSON.stringify({ type: "rpc_result", id: id, ok: true, value: { reloaded: true } }));
        }
        setTimeout(function () {
          window.location.reload();
        }, 50);
        return;
      } else if (method === "dispatchClick") {
        value = runDispatchClick(Number(params.x || 0), Number(params.y || 0));
      } else if (method === "studio_start_picker") {
        value = startPicker();
      } else if (method === "studio_stop_picker") {
        value = stopPicker("stopped", true);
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
