import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import { ProxyNetworkMonitor } from "../src/bridge/proxy-network-monitor.js";
import { buildStudioBridgeScript } from "../src/studio/bridge-script.js";
import {
  appendAttachmentsToPrompt,
  buildStudioContextSnapshot,
  MAX_STUDIO_CONTEXT_CHARS,
  type StudioContextBridgeReader,
} from "../src/studio/context-snapshot.js";
import { buildCodexArgs } from "../src/studio/runners/codex-runner.js";
import { EngineRegistry } from "../src/studio/runners/engine-registry.js";
import { StudioServer } from "../src/studio/server.js";
import type {
  AgentRunRequest,
  AgentRunner,
  AttachmentRef,
  PickedElementInfo,
  StudioAgentEvent,
  StudioSlotSnapshot,
} from "../src/studio/types.js";

// 1x1 透明 PNG
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

interface FakeElement {
  nodeType: number;
  tagName: string;
  id: string;
  className: string;
  textContent: string;
  innerText: string;
  style: Record<string, string>;
  attrs: Record<string, string>;
  parentNode: FakeElement | null;
  parentElement: FakeElement | null;
  children: FakeElement[];
  rect: { left: number; top: number; width: number; height: number };
  getAttribute(name: string): string | null;
  setAttribute(name: string, val: string): void;
  hasAttribute(name: string): boolean;
  appendChild(child: FakeElement): FakeElement;
  removeChild(child: FakeElement): FakeElement;
  getBoundingClientRect(): { left: number; top: number; width: number; height: number };
  [key: string]: any;
}

function createFakeElement(
  tagName: string,
  opts: {
    id?: string;
    className?: string;
    text?: string;
    attrs?: Record<string, string>;
    rect?: { left: number; top: number; width: number; height: number };
  } = {}
): FakeElement {
  const el: FakeElement = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    id: opts.id || "",
    className: opts.className || "",
    textContent: opts.text || "",
    innerText: opts.text || "",
    style: {},
    attrs: { ...(opts.attrs || {}) },
    parentNode: null,
    parentElement: null,
    children: [],
    rect: opts.rect || { left: 10, top: 20, width: 120, height: 36 },
    getAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
    },
    setAttribute(name: string, val: string) {
      this.attrs[name] = String(val);
    },
    hasAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name);
    },
    appendChild(child: FakeElement) {
      child.parentNode = this;
      child.parentElement = this;
      this.children.push(child);
      return child;
    },
    removeChild(child: FakeElement) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
      return child;
    },
    getBoundingClientRect() {
      return this.rect;
    },
  };
  return el;
}

function createBridgeDomHarness(opts: {
  slotId?: string;
  href?: string;
  ideSnapshotNodes?: Record<string, any>;
} = {}) {
  const body = createFakeElement("body");
  const docListeners = new Map<string, Array<{ fn: (ev: any) => void; capture: boolean }>>();
  const sentMessages: any[] = [];
  let activeWs: any = null;

  class FakeWebSocket {
    public readyState = 1;
    public onopen: (() => void) | null = null;
    public onmessage: ((ev: { data: string }) => void) | null = null;
    public onclose: (() => void) | null = null;
    public onerror: (() => void) | null = null;

    constructor(public url: string) {
      activeWs = this;
      queueMicrotask(() => {
        this.onopen?.();
      });
    }

    send(data: string) {
      sentMessages.push(JSON.parse(data));
    }

    close() {
      this.readyState = 3;
      this.onclose?.();
    }
  }

  const documentObj = {
    title: "Demo Studio Page",
    body,
    createElement(tag: string) {
      return createFakeElement(tag);
    },
    addEventListener(type: string, fn: (ev: any) => void, capture = false) {
      const list = docListeners.get(type) || [];
      list.push({ fn, capture: Boolean(capture) });
      docListeners.set(type, list);
    },
    removeEventListener(type: string, fn: (ev: any) => void, capture = false) {
      const list = docListeners.get(type) || [];
      docListeners.set(
        type,
        list.filter((item) => !(item.fn === fn && item.capture === Boolean(capture)))
      );
    },
  };

  const href = opts.href || "http://localhost:3801/editor/page-1";
  const parsedUrl = new URL(href);
  const events: string[] = [];
  const scheduledTimeouts: Array<{ fn: () => void; ms: number }> = [];
  const origWsSend = FakeWebSocket.prototype.send;
  const windowObj: Record<string, any> = {
    location: {
      href,
      origin: parsedUrl.origin,
      protocol: parsedUrl.protocol,
      host: parsedUrl.host,
      hostname: parsedUrl.hostname,
      assign: () => {},
      reload: () => {
        events.push("location.reload");
      },
    },
    history: {
      pushState: () => {},
      replaceState: () => {},
      back: () => {},
    },
    addEventListener: () => {},
    WebSocket: class extends FakeWebSocket {
      override send(raw: string) {
        const parsed = JSON.parse(raw);
        if (parsed.type === "rpc_result") {
          events.push("ws.send:rpc_result");
        }
        origWsSend.call(this, raw);
      }
    },
    URL,
    document: documentObj,
    console: { error: () => {} },
    setTimeout: (fn: () => void, ms = 0) => {
      scheduledTimeouts.push({ fn, ms });
      return scheduledTimeouts.length;
    },
    setInterval: () => 0,
  };
  if (opts.ideSnapshotNodes) {
    windowObj.__OASIS_UI_EDITOR_BRIDGE__ = {
      getAvailability: () => ({ ok: true, data: { available: true } }),
      getSnapshot: () => ({ data: { serializedNodes: opts.ideSnapshotNodes } }),
    };
  }
  windowObj.window = windowObj;

  const script = buildStudioBridgeScript({
    studioPort: 3800,
    slotId: opts.slotId || "ide",
    slotToken: "tok-test",
  });
  vm.runInNewContext(script, windowObj);

  const sendRpc = (id: string, method: string, params: Record<string, unknown> = {}) => {
    activeWs.onmessage({
      data: JSON.stringify({ type: "rpc", id, method, params }),
    });
  };

  const dispatchDocEvent = (type: string, event: Record<string, any>) => {
    const state = {
      defaultPrevented: false,
      propagationStopped: false,
      immediatePropagationStopped: false,
    };
    const ev = {
      ...event,
      get defaultPrevented() {
        return state.defaultPrevented;
      },
      preventDefault() {
        state.defaultPrevented = true;
      },
      stopPropagation() {
        state.propagationStopped = true;
      },
      stopImmediatePropagation() {
        state.propagationStopped = true;
        state.immediatePropagationStopped = true;
      },
    };
    const list = [...(docListeners.get(type) || [])];
    for (const item of list) {
      item.fn(ev);
      if (state.immediatePropagationStopped) break;
    }
    return state;
  };

  return { body, sentMessages, sendRpc, dispatchDocEvent, events, scheduledTimeouts };
}

describe("Studio Batch 2: Element Picker (bridge-script)", () => {
  it("sends rpc_result before scheduling delayed window.location.reload on reload RPC", async () => {
    const harness = createBridgeDomHarness({ slotId: "ide" });
    await Promise.resolve(); // flush ws.onopen
    harness.scheduledTimeouts.length = 0;

    harness.sendRpc("rpc-reload-1", "reload");

    const rpcResults = harness.sentMessages.filter(
      (m) => m.type === "rpc_result" && m.id === "rpc-reload-1"
    );
    expect(rpcResults).toHaveLength(1);
    expect(rpcResults[0]).toMatchObject({ ok: true, value: { reloaded: true } });
    // 同步阶段已回包，尚未触发 location.reload
    expect(harness.events).toEqual(["ws.send:rpc_result"]);

    const reloadTimer = harness.scheduledTimeouts.find((t) => t.ms === 50);
    expect(reloadTimer).toBeDefined();
    reloadTimer!.fn();
    expect(harness.events).toEqual(["ws.send:rpc_result", "location.reload"]);
  });

  it("intercepts click in capture phase without firing target button, extracts CraftJS nodeId & componentName, and exits picker", async () => {
    const harness = createBridgeDomHarness({
      slotId: "ide",
      href: "http://localhost:3801/ide/canvas",
      ideSnapshotNodes: {
        ROOT: { type: { resolvedName: "PageContainer" }, parent: null },
        node_demo_grid: {
          type: { resolvedName: "GridPlus" },
          custom: { displayName: "GridPlus" },
          parent: "ROOT",
        },
      },
    });
    await Promise.resolve(); // flush ws.onopen

    const gridEl = createFakeElement("div", {
      attrs: { "data-node-id": "node_demo_grid" },
      rect: { left: 40, top: 80, width: 320, height: 180 },
    });
    const innerBtn = createFakeElement("button", {
      text: "这是一个非常长的按钮文案用于验证截断逻辑，超过六十个字符时应该被自动截断以免撑爆上下文块内容展示",
      rect: { left: 50, top: 90, width: 100, height: 32 },
    });
    gridEl.appendChild(innerBtn);
    harness.body.appendChild(gridEl);

    harness.sendRpc("rpc-1", "studio_start_picker");
    expect(
      harness.sentMessages.some((m) => m.type === "picker_state" && m.active === true)
    ).toBe(true);
    // 确认高亮蒙层挂载且 pointer-events: none + zIndex 2147483647
    const pickerUiNodes = harness.body.children.filter(
      (c) => c.getAttribute("data-studio-picker-ui") === "1"
    );
    expect(pickerUiNodes.length).toBe(2);
    expect(pickerUiNodes[0].style.pointerEvents).toBe("none");
    expect(pickerUiNodes[0].style.zIndex).toBe("2147483647");

    // 悬停更新高亮框
    harness.dispatchDocEvent("mousemove", { target: innerBtn });
    expect(pickerUiNodes[0].style.display).toBe("block");
    expect(pickerUiNodes[1].textContent).toContain("GridPlus");
    expect(pickerUiNodes[1].textContent).toContain("node_demo_grid");

    // 捕获阶段点击拦截
    const clickResult = harness.dispatchDocEvent("click", { target: innerBtn });
    expect(clickResult.defaultPrevented).toBe(true);
    expect(clickResult.propagationStopped).toBe(true);
    expect(clickResult.immediatePropagationStopped).toBe(true);

    const pickedMsg = harness.sentMessages.find((m) => m.type === "element_picked");
    expect(pickedMsg).toBeDefined();
    expect(pickedMsg.element.nodeId).toBe("node_demo_grid");
    expect(pickedMsg.element.componentName).toBe("GridPlus");
    expect(pickedMsg.element.parentNodeId).toBe("ROOT");
    expect(pickedMsg.element.parentComponentName).toBe("PageContainer");
    expect(pickedMsg.element.tagName).toBe("button");
    expect(pickedMsg.element.text.length).toBeLessThanOrEqual(60);
    expect(pickedMsg.element.selector).toBe('[data-node-id="node_demo_grid"]');
    expect(pickedMsg.element.rect).toEqual({ x: 40, y: 80, width: 320, height: 180 });
    expect(pickedMsg.element.url).toBe("http://localhost:3801/ide/canvas");

    // 拾取完成后自动清理高亮蒙层
    const remainingOverlay = harness.body.children.filter(
      (c) => c.getAttribute("data-studio-picker-ui") === "1"
    );
    expect(remainingOverlay.length).toBe(0);
  });

  it("extracts React Fiber nodeId/componentName and cancels cleanly on Escape", async () => {
    const harness = createBridgeDomHarness({ slotId: "ide" });
    await Promise.resolve();

    const fiberBtn = createFakeElement("button", {
      text: "导出数据",
      className: "ant-btn ant-btn-primary",
      attrs: { "data-testid": "export-btn" },
      rect: { left: 12, top: 24, width: 88, height: 32 },
    });
    fiberBtn.__reactFiber$xyz = {
      memoizedProps: { nodeId: "fiber_node_42" },
      type: { displayName: "ExportActionButton" },
      return: null,
    };
    harness.body.appendChild(fiberBtn);

    // 先开启再按 Escape 取消
    harness.sendRpc("rpc-esc-1", "studio_start_picker");
    const escState = harness.dispatchDocEvent("keydown", { key: "Escape" });
    expect(escState.defaultPrevented).toBe(true);
    expect(
      harness.sentMessages.some(
        (m) => m.type === "picker_state" && m.active === false && m.reason === "escape"
      )
    ).toBe(true);

    // 取消后再点击不应触发 element_picked
    harness.dispatchDocEvent("click", { target: fiberBtn });
    expect(harness.sentMessages.some((m) => m.type === "element_picked")).toBe(false);

    // 再次开启并点击 React Fiber 元素
    harness.sendRpc("rpc-fiber-2", "studio_start_picker");
    harness.dispatchDocEvent("click", { target: fiberBtn });
    const picked = harness.sentMessages.find((m) => m.type === "element_picked");
    expect(picked?.element.nodeId).toBe("fiber_node_42");
    expect(picked?.element.componentName).toBe("ExportActionButton");
    expect(picked?.element.text).toBe("导出数据");
  });

  it("includes pickedElements in <studio_context> snapshot within char budget", async () => {
    const monitor = new ProxyNetworkMonitor();
    const reader: StudioContextBridgeReader = {
      getSnapshots: (): StudioSlotSnapshot[] => [
        {
          slotId: "ide",
          targetUrl: "http://127.0.0.1:5173/editor",
          proxyPort: 3801,
          connected: true,
          currentUrl: "http://localhost:3801/editor",
          bridgeReady: true,
          updatedAt: Date.now(),
        },
      ],
      getRecentConsoleErrors: () => [],
      getNetworkMonitor: () => monitor,
      callSlot: async () => ({ pageName: "订单页", pageId: "p-100" }),
    };

    const picked: PickedElementInfo[] = [
      {
        slotId: "ide",
        nodeId: "node_demo_grid",
        componentName: "GridPlus",
        parentNodeId: "ROOT",
        parentComponentName: "PageContainer",
        tagName: "div",
        text: "订单列表",
        selector: '[data-node-id="node_demo_grid"]',
        rect: { x: 10, y: 20, width: 400, height: 260 },
        url: "http://localhost:3801/editor",
      },
    ];

    const ctx = await buildStudioContextSnapshot({
      activeSlot: "ide",
      bridgeHub: reader,
      pickedElements: picked,
    });

    expect(ctx).toContain("用户拾取的页面元素:");
    expect(ctx).toContain("GridPlus");
    expect(ctx).toContain("nodeId=node_demo_grid");
    expect(ctx).toContain('text="订单列表"');
    expect(ctx).toContain("rect=(10,20,400x260)");
    expect(ctx.length).toBeLessThanOrEqual(MAX_STUDIO_CONTEXT_CHARS);
  });
});

describe("Studio Batch 2: Image attachments & Codex --image passthrough", () => {
  const servers: StudioServer[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.stop();
    }
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it("uploads valid PNG to isolated attachmentsDir, rejects invalid MIME, and serves image via GET", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "studio-attach-"));
    tempDirs.push(tmp);
    const attachmentsDir = path.join(tmp, "attachments");

    const server = new StudioServer({
      host: "127.0.0.1",
      port: 0,
      idePort: 0,
      appPort: 0,
      workspaceDir: path.join(tmp, "ws"),
      envStorePath: path.join(tmp, "environments.json"),
      sessionsDir: path.join(tmp, "sessions"),
      attachmentsDir,
    });
    servers.push(server);
    const info = await server.start();
    const authHeaders = { "X-Studio-Token": server.getAuthToken() };

    // 1. 非法 MIME 拒绝
    const badResp = await fetch(`${info.studioUrl}/api/attachments`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({
        name: "evil.svg",
        mimeType: "image/svg+xml",
        dataBase64: Buffer.from("<svg></svg>").toString("base64"),
      }),
    });
    expect(badResp.status).toBe(400);

    // 2. 合法 PNG 上传落盘
    const okResp = await fetch(`${info.studioUrl}/api/attachments`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({
        name: "demo-shot.png",
        mimeType: "image/png",
        dataBase64: `data:image/png;base64,${TINY_PNG_BASE64}`,
      }),
    });
    expect(okResp.status).toBe(201);
    const att = (await okResp.json()) as AttachmentRef;
    expect(att.id).toMatch(/^att-/);
    expect(att.name).toBe("demo-shot.png");
    expect(att.mimeType).toBe("image/png");
    expect(att.path.startsWith(attachmentsDir)).toBe(true);
    expect(fs.existsSync(att.path)).toBe(true);
    expect(att.size).toBe(Buffer.from(TINY_PNG_BASE64, "base64").length);

    // 3. GET 回读缩略图内容一致
    const getResp = await fetch(`${info.studioUrl}${att.url}`, { headers: authHeaders });
    expect(getResp.status).toBe(200);
    expect(getResp.headers.get("content-type")).toBe("image/png");
    const bytes = Buffer.from(await getResp.arrayBuffer());
    expect(bytes.equals(Buffer.from(TINY_PNG_BASE64, "base64"))).toBe(true);
  });

  it("passes --image <absPath> in buildCodexArgs for both fresh and resume turns", () => {
    const attachments: AttachmentRef[] = [
      {
        id: "att-1",
        name: "ui.png",
        path: "/tmp/oasis-test/attachments/att-1.png",
        mimeType: "image/png",
        size: 68,
      },
      {
        id: "att-2",
        name: "err.jpg",
        path: "/tmp/oasis-test/attachments/att-2.jpg",
        mimeType: "image/jpeg",
        size: 120,
      },
    ];

    const baseReq: AgentRunRequest = {
      sessionId: "sess-1",
      prompt: "帮我看看这两张图",
      cwd: "/tmp/ws",
      attachments,
      mcpEndpoint: { url: "http://127.0.0.1:3800/mcp", token: "tok" },
      permissionProfile: "workspace-write",
      signal: new AbortController().signal,
    };

    const freshArgs = buildCodexArgs(baseReq);
    expect(freshArgs).toContain("--image");
    const idx1 = freshArgs.indexOf("--image");
    expect(freshArgs[idx1 + 1]).toBe("/tmp/oasis-test/attachments/att-1.png");
    const idx2 = freshArgs.indexOf("--image", idx1 + 2);
    expect(freshArgs[idx2 + 1]).toBe("/tmp/oasis-test/attachments/att-2.jpg");
    expect(freshArgs[freshArgs.length - 1]).toBe("帮我看看这两张图");

    const resumeArgs = buildCodexArgs({ ...baseReq, engineSessionId: "thread-abc" });
    expect(resumeArgs.slice(0, 3)).toEqual(["exec", "resume", "thread-abc"]);
    expect(resumeArgs).toContain("--image");
    expect(resumeArgs).toContain("/tmp/oasis-test/attachments/att-1.png");
    expect(resumeArgs).toContain("/tmp/oasis-test/attachments/att-2.jpg");
  });

  it("forwards pickedElements into <studio_context> and attachments into runner prompt & req.attachments while keeping persisted user message clean", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "studio-chat-batch2-"));
    tempDirs.push(tmp);
    const receivedReqs: AgentRunRequest[] = [];

    const mockRunner: AgentRunner = {
      id: "mock-codex",
      displayName: "Mock Codex",
      probe: async () => ({ id: "mock-codex", name: "Mock Codex", installed: true }),
      runTurn: async (req, onEvent) => {
        receivedReqs.push(req);
        onEvent({ type: "text_delta", sessionId: req.sessionId, text: "已收到图片与元素" });
        onEvent({
          type: "turn_complete",
          sessionId: req.sessionId,
          status: "ok",
          durationMs: 12,
        } as StudioAgentEvent);
        return {};
      },
    };

    const registry = new EngineRegistry();
    registry.register({
      id: "mock-codex",
      label: "Mock Codex",
      description: "Mock",
      models: [],
      defaultModel: "",
      supportsMcp: true,
      detect: async () => ({ installed: true }),
      createRunner: () => mockRunner,
    });

    const server = new StudioServer({
      host: "127.0.0.1",
      port: 0,
      idePort: 0,
      appPort: 0,
      workspaceDir: path.join(tmp, "ws"),
      envStorePath: path.join(tmp, "environments.json"),
      sessionsDir: path.join(tmp, "sessions"),
      attachmentsDir: path.join(tmp, "attachments"),
      engineRegistry: registry,
    });
    servers.push(server);
    const info = await server.start();
    const authHeaders = { "X-Studio-Token": server.getAuthToken() };

    const attResp = await fetch(`${info.studioUrl}/api/attachments`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({
        name: "bug.png",
        mimeType: "image/png",
        dataBase64: TINY_PNG_BASE64,
      }),
    });
    const att = (await attResp.json()) as AttachmentRef;

    const picked: PickedElementInfo = {
      slotId: "ide",
      nodeId: "node_demo_grid",
      componentName: "GridPlus",
      tagName: "div",
      text: "销售表格",
      selector: '[data-node-id="node_demo_grid"]',
      rect: { x: 0, y: 0, width: 200, height: 100 },
      url: "http://localhost:3801/",
    };

    const chatResp = await fetch(`${info.studioUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({
        prompt: "把这个表格改成紧凑样式",
        engine: "mock-codex",
        pickedElements: [picked],
        attachments: [att],
      }),
    });
    expect(chatResp.status).toBe(202);

    // 等待异步 turn 完成
    for (let i = 0; i < 40 && receivedReqs.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(receivedReqs.length).toBe(1);
    const req = receivedReqs[0];
    expect(req.prompt).toContain("<studio_context>");
    expect(req.prompt).toContain("用户拾取的页面元素:");
    expect(req.prompt).toContain("nodeId=node_demo_grid");
    expect(req.prompt).toContain(`[用户附带图片: ${att.path}]`);
    expect(req.attachments?.length).toBe(1);
    expect(req.attachments?.[0].path).toBe(att.path);

    // 验证持久化消息不含 <studio_context> 但保留 pickedElements 与 attachments
    const sessions = server.getSessionStore().listSummaries();
    const saved = server.getSessionStore().getSession(sessions[0].id)!;
    const userMsg = saved.messages.find((m) => m.role === "user")!;
    expect(userMsg.text).toBe("把这个表格改成紧凑样式");
    expect(userMsg.text).not.toContain("<studio_context>");
    expect(userMsg.pickedElements?.[0].nodeId).toBe("node_demo_grid");
    expect(userMsg.attachments?.[0].id).toBe(att.id);

    // 验证 appendAttachmentsToPrompt 纯函数
    const formatted = appendAttachmentsToPrompt("请分析", [att]);
    expect(formatted).toBe(`请分析\n\n[用户附带图片: ${att.path}]`);
  });
});
