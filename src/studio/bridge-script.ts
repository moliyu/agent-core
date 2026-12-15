/**
 * 生成注入内嵌 IDE / App 页面的轻量 studio-bridge.js（< 4 KB）。
 * 负责与 Studio Server /ws/bridge 建立 WebSocket RPC，承接 eval / navigate / reload / dispatchClick，
 * 并实时上报当前页面 URL、标题与 window.__OASIS_UI_EDITOR_BRIDGE__ 就绪态。
 */
export function buildStudioBridgeScript(options: {
  studioPort: number;
  slotId: string;
  slotToken: string;
}): string {
  const { studioPort, slotId, slotToken } = options;

  return `(function () {
  if (window.__OASIS_STUDIO_BRIDGE_LOADED__) return;
  window.__OASIS_STUDIO_BRIDGE_LOADED__ = true;

  var STUDIO_PORT = ${JSON.stringify(studioPort)};
  var SLOT_ID = ${JSON.stringify(slotId)};
  var SLOT_TOKEN = ${JSON.stringify(slotToken)};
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
          window.location.assign(String(params.url));
        }
        value = { navigated: true };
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
      setTimeout(function () { sendState(false); }, 50);
      return res;
    };
    history.replaceState = function () {
      var res = origReplace.apply(this, arguments);
      setTimeout(function () { sendState(false); }, 50);
      return res;
    };
    window.addEventListener("popstate", function () { sendState(false); });
    window.addEventListener("hashchange", function () { sendState(false); });
  }

  hookHistory();
  connect();
  setInterval(function () { sendState(false); }, 1500);
})();
`;
}
