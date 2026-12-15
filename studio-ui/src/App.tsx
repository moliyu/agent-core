import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentEngineId,
  ChatTurnMessage,
  PendingApprovalItem,
  PermissionProfile,
  StudioSlotId,
  StudioStatePayload,
} from "./types";

function resolveProxyIframeUrl(slotId: StudioSlotId, proxyPort: number): string {
  const host = window.location.hostname || "localhost";
  const proto = window.location.protocol === "https:" ? "https:" : "http:";
  if (host === "localhost" || host === "127.0.0.1") {
    return `${proto}//${slotId}.localhost:${proxyPort}/`;
  }
  return `${proto}//${host}:${proxyPort}/`;
}

export function App() {
  const [studioState, setStudioState] = useState<StudioStatePayload | null>(null);
  const [ideUrlInput, setIdeUrlInput] = useState("");
  const [appUrlInput, setAppUrlInput] = useState("");
  const [showEnvBar, setShowEnvBar] = useState(true);
  const [showSettings, setShowSettings] = useState(false);

  const [engine, setEngine] = useState<AgentEngineId>("codex");
  const [model, setModel] = useState("");
  const [permissionProfile, setPermissionProfile] =
    useState<PermissionProfile>("workspace-write");

  const [messages, setMessages] = useState<ChatTurnMessage[]>([]);
  const [approvals, setApprovals] = useState<PendingApprovalItem[]>([]);
  const [promptInput, setPromptInput] = useState("");
  const [sending, setSending] = useState(false);

  const [leftWidth, setLeftWidth] = useState(420);
  const [dragging, setDragging] = useState(false);

  const ideIframeRef = useRef<HTMLIFrameElement | null>(null);
  const appIframeRef = useRef<HTMLIFrameElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const activeAssistantIdRef = useRef<string | null>(null);
  const initializedUrlsRef = useRef(false);

  // 拉取初始状态 + 建立 /ws/ui 实时流
  useEffect(() => {
    let closed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;

    const applyState = (next: StudioStatePayload) => {
      setStudioState(next);
      setApprovals(next.pendingApprovals || []);
      if (!initializedUrlsRef.current) {
        initializedUrlsRef.current = true;
        setIdeUrlInput(next.ideUrl || "");
        setAppUrlInput(next.appUrl || "");
      }
    };

    fetch("/api/state")
      .then((r) => r.json())
      .then((data: StudioStatePayload) => {
        if (!closed) applyState(data);
      })
      .catch(() => {});

    const connectWs = () => {
      if (closed) return;
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      ws = new WebSocket(`${proto}//${window.location.host}/ws/ui`);
      ws.onmessage = (ev) => {
        let msg: any;
        try {
          msg = JSON.parse(String(ev.data || "{}"));
        } catch {
          return;
        }
        if (msg.type === "studio_state" && msg.state) {
          applyState(msg.state);
          return;
        }
        if (msg.type === "reload_slot") {
          const ref = msg.slotId === "app" ? appIframeRef.current : ideIframeRef.current;
          if (ref) {
            ref.src = ref.src;
          }
          return;
        }
        if (msg.type === "agent_event" && msg.event) {
          handleAgentEvent(msg.event);
        }
      };
      ws.onclose = () => {
        if (!closed) {
          reconnectTimer = window.setTimeout(connectWs, 1200);
        }
      };
    };

    connectWs();

    return () => {
      closed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      try {
        ws?.close();
      } catch {}
    };
  }, []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, approvals]);

  // 拖拽分栏
  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: MouseEvent) => {
      const next = Math.min(Math.max(e.clientX, 280), window.innerWidth - 320);
      setLeftWidth(next);
    };
    const onUp = () => setDragging(false);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [dragging]);

  const ensureAssistantMsg = (prev: ChatTurnMessage[]): [ChatTurnMessage[], string] => {
    if (activeAssistantIdRef.current) {
      const exists = prev.some((m) => m.id === activeAssistantIdRef.current);
      if (exists) return [prev, activeAssistantIdRef.current];
    }
    const id = `asst-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
    activeAssistantIdRef.current = id;
    return [
      [...prev, { id, role: "assistant", text: "", thinking: "", tools: [], status: "streaming" }],
      id,
    ];
  };

  const handleAgentEvent = (ev: any) => {
    if (ev.type === "approval_required") {
      setApprovals((prev) => [
        ...prev.filter((a) => a.approvalId !== ev.approvalId),
        {
          approvalId: ev.approvalId,
          toolName: ev.toolName,
          title: ev.title,
          targetSummary: ev.targetSummary,
          payload: ev.payload,
          createdAt: ev.createdAt,
        },
      ]);
      return;
    }

    if (ev.type === "approval_resolved") {
      setApprovals((prev) => prev.filter((a) => a.approvalId !== ev.approvalId));
      return;
    }

    if (ev.type === "thinking_delta") {
      setMessages((prev) => {
        const [list, id] = ensureAssistantMsg(prev);
        return list.map((m) =>
          m.id === id ? { ...m, thinking: (m.thinking || "") + String(ev.text || "") } : m
        );
      });
      return;
    }

    if (ev.type === "text_delta") {
      setMessages((prev) => {
        const [list, id] = ensureAssistantMsg(prev);
        return list.map((m) =>
          m.id === id ? { ...m, text: m.text + String(ev.text || "") } : m
        );
      });
      return;
    }

    if (ev.type === "tool_start") {
      setMessages((prev) => {
        const [list, id] = ensureAssistantMsg(prev);
        return list.map((m) => {
          if (m.id !== id) return m;
          const tools = [...(m.tools || [])];
          if (!tools.some((t) => t.callId === ev.callId)) {
            tools.push({
              callId: ev.callId,
              toolName: ev.toolName,
              args: ev.args,
              status: "running",
              startedAt: ev.startedAt || Date.now(),
            });
          }
          return { ...m, tools };
        });
      });
      return;
    }

    if (ev.type === "tool_result") {
      setMessages((prev) => {
        const [list, id] = ensureAssistantMsg(prev);
        return list.map((m) => {
          if (m.id !== id) return m;
          const tools = (m.tools || []).map((t) =>
            t.callId === ev.callId
              ? {
                  ...t,
                  status: ev.ok ? ("ok" as const) : ("error" as const),
                  durationMs: ev.durationMs,
                  summary: ev.summary,
                }
              : t
          );
          return { ...m, tools };
        });
      });
      return;
    }

    if (ev.type === "error") {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
          role: "error",
          text: String(ev.message || "执行出错"),
        },
      ]);
      return;
    }

    if (ev.type === "turn_complete") {
      setSending(false);
      const targetId = activeAssistantIdRef.current;
      activeAssistantIdRef.current = null;
      if (targetId) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === targetId
              ? {
                  ...m,
                  status: ev.status === "ok" ? "done" : ev.status,
                  durationMs: ev.durationMs,
                }
              : m
          )
        );
      }
    }
  };

  const activeSlot: StudioSlotId = studioState?.activeSlot || "ide";
  const activeSlotSnap = useMemo(
    () => studioState?.slots.find((s) => s.slotId === activeSlot),
    [studioState, activeSlot]
  );

  const ideIframeSrc = studioState
    ? resolveProxyIframeUrl("ide", studioState.idePort)
    : "about:blank";
  const appIframeSrc = studioState
    ? resolveProxyIframeUrl("app", studioState.appPort)
    : "about:blank";

  const handleSaveEnv = async (e: React.FormEvent) => {
    e.preventDefault();
    await fetch("/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ideUrl: ideUrlInput.trim(), appUrl: appUrlInput.trim() }),
    });
  };

  const handleSwitchSlot = async (slotId: StudioSlotId) => {
    await fetch(`/api/slots/${slotId}/activate`, { method: "POST" });
  };

  const handleReloadSlot = () => {
    const ref = activeSlot === "app" ? appIframeRef.current : ideIframeRef.current;
    if (ref) ref.src = ref.src;
  };

  const handleSend = async () => {
    const text = promptInput.trim();
    if (!text || sending || studioState?.running) return;
    setPromptInput("");
    setSending(true);
    activeAssistantIdRef.current = null;
    setMessages((prev) => [
      ...prev,
      { id: `user-${Date.now()}`, role: "user", text },
    ]);

    const resp = await fetch("/api/chat/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: text,
        engine,
        model: model.trim() || undefined,
        permissionProfile,
      }),
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({ error: "发送失败" }));
      setSending(false);
      setMessages((prev) => [
        ...prev,
        { id: `err-${Date.now()}`, role: "error", text: err.error || "发送失败" },
      ]);
    }
  };

  const handleStop = async () => {
    await fetch("/api/chat/stop", { method: "POST" });
  };

  const handleReset = async () => {
    await fetch("/api/chat/reset", { method: "POST" });
    activeAssistantIdRef.current = null;
    setMessages([]);
    setSending(false);
  };

  const handleApproval = async (approvalId: string, approved: boolean) => {
    await fetch(`/api/approvals/${encodeURIComponent(approvalId)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        approved,
        reason: approved ? "用户已在工作台确认" : "用户已在工作台拒绝",
      }),
    });
  };

  const isRunning = sending || Boolean(studioState?.running);

  return (
    <div className="studio-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-dot" aria-hidden="true" />
          <span>Oasis Studio</span>
        </div>

        <div className="radiogroup" role="radiogroup" aria-label="内嵌视图切换">
          <button
            type="button"
            role="radio"
            aria-checked={activeSlot === "ide"}
            className="radio-btn"
            onClick={() => void handleSwitchSlot("ide")}
          >
            IDE 画布
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={activeSlot === "app"}
            className="radio-btn"
            onClick={() => void handleSwitchSlot("app")}
          >
            业务 App
          </button>
        </div>

        <button
          type="button"
          className="btn"
          onClick={() => setShowEnvBar((v) => !v)}
        >
          {showEnvBar ? "收起环境栏" : "环境配置"}
        </button>

        <div className="topbar-spacer" />

        <div className="radiogroup" role="radiogroup" aria-label="Agent 引擎选择">
          <button
            type="button"
            role="radio"
            aria-checked={engine === "codex"}
            className="radio-btn"
            onClick={() => setEngine("codex")}
          >
            Codex
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={engine === "claude-code"}
            className="radio-btn"
            onClick={() => setEngine("claude-code")}
          >
            Claude Code
          </button>
        </div>

        <button
          type="button"
          className="btn"
          onClick={() => setShowSettings((v) => !v)}
        >
          引擎设置
        </button>
      </header>

      {showEnvBar && (
        <form className="env-bar" onSubmit={(e) => void handleSaveEnv(e)}>
          <div className="field-inline">
            <label htmlFor="ide-url-input">IDE URL</label>
            <input
              id="ide-url-input"
              className="input"
              placeholder="http://127.0.0.1:5173 或 https://sit-ide..."
              value={ideUrlInput}
              onChange={(e) => setIdeUrlInput(e.target.value)}
            />
          </div>
          <div className="field-inline">
            <label htmlFor="app-url-input">App URL</label>
            <input
              id="app-url-input"
              className="input"
              placeholder="http://127.0.0.1:3000 或 https://sit-app..."
              value={appUrlInput}
              onChange={(e) => setAppUrlInput(e.target.value)}
            />
          </div>
          <button type="submit" className="btn btn-primary">
            应用并加载
          </button>
        </form>
      )}

      {showSettings && (
        <div className="settings-drawer">
          <div className="field-inline" style={{ maxWidth: 260 }}>
            <label htmlFor="model-input">模型覆盖</label>
            <input
              id="model-input"
              className="input"
              placeholder="留空使用 CLI 默认模型"
              value={model}
              onChange={(e) => setModel(e.target.value)}
            />
          </div>

          <div className="field-inline" style={{ maxWidth: 320 }}>
            <label htmlFor="perm-select">权限档位</label>
            <select
              id="perm-select"
              className="select"
              value={permissionProfile}
              onChange={(e) => setPermissionProfile(e.target.value as PermissionProfile)}
            >
              <option value="workspace-write">工作区写入 + MCP 自动放行（默认）</option>
              <option value="safe">仅 MCP 只读安全模式</option>
              <option value="full-auto">完全自动放行</option>
            </select>
          </div>

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {(studioState?.engines || []).map((eng) => (
              <span
                key={eng.id}
                className={`engine-badge ${eng.installed ? "ok" : "missing"}`}
              >
                {eng.name}: {eng.installed ? eng.version || "已安装" : "未检测到"}
              </span>
            ))}
          </div>
        </div>
      )}

      <main className="workspace-split">
        <section className="chat-pane" style={{ width: leftWidth }}>
          <div className="chat-header">
            <span>
              会话: {studioState?.sessionId || "-"} · 引擎: {engine}
            </span>
            <button type="button" className="btn" onClick={() => void handleReset()}>
              新建会话
            </button>
          </div>

          <div className="chat-messages">
            {messages.length === 0 && (
              <div className="empty-state">
                <h2>欢迎使用 Oasis Studio</h2>
                <p>
                  右侧已通过本地反向代理加载内嵌页面并自动注入 Bridge。直接在此输入需求，Agent 将通过内置 MCP 实时操作画布与接口。
                </p>
              </div>
            )}

            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`msg ${
                  msg.role === "user"
                    ? "msg-user"
                    : msg.role === "error"
                      ? "msg-error"
                      : ""
                }`}
              >
                <div className="msg-role">
                  <span>
                    {msg.role === "user"
                      ? "你"
                      : msg.role === "error"
                        ? "错误"
                        : engine === "codex"
                          ? "Codex"
                          : "Claude Code"}
                  </span>
                  {msg.durationMs !== undefined && (
                    <span>{(msg.durationMs / 1000).toFixed(1)}s</span>
                  )}
                </div>

                {msg.thinking && (
                  <details className="thinking-box">
                    <summary>思考过程</summary>
                    <div className="thinking-content">{msg.thinking}</div>
                  </details>
                )}

                {msg.tools && msg.tools.length > 0 && (
                  <div className="tool-list">
                    {msg.tools.map((t) => (
                      <details key={t.callId} className="tool-card">
                        <summary className="tool-card-head">
                          <span className="tool-name">{t.toolName}</span>
                          <span className={`tool-status-${t.status}`}>
                            {t.status === "running"
                              ? "执行中..."
                              : t.status === "ok"
                                ? `成功${t.durationMs !== undefined ? ` (${t.durationMs}ms)` : ""}`
                                : "失败"}
                          </span>
                        </summary>
                        {t.args !== undefined && (
                          <div className="tool-detail">
                            入参: {JSON.stringify(t.args, null, 2)}
                          </div>
                        )}
                        {t.summary && (
                          <div className="tool-detail">返回: {t.summary}</div>
                        )}
                      </details>
                    ))}
                  </div>
                )}

                {msg.text && <div className="msg-text">{msg.text}</div>}
                {msg.status === "streaming" && !msg.text && (
                  <div className="composer-hint">正在思考与调用工具...</div>
                )}
              </div>
            ))}

            {approvals.map((apr) => (
              <div key={apr.approvalId} className="approval-card" role="alert">
                <div className="approval-title">{apr.title}</div>
                <div className="approval-summary">{apr.targetSummary}</div>
                <div className="approval-actions">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void handleApproval(apr.approvalId, false)}
                  >
                    拒绝
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => void handleApproval(apr.approvalId, true)}
                  >
                    确认执行
                  </button>
                </div>
              </div>
            ))}

            <div ref={messagesEndRef} />
          </div>

          <div className="chat-composer">
            <textarea
              className="composer-input"
              placeholder="输入需求，按 Enter 发送（Shift+Enter 换行）..."
              value={promptInput}
              onChange={(e) => setPromptInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
            />
            <div className="composer-actions">
              <span className="composer-hint">
                {permissionProfile === "safe"
                  ? "安全模式（只读 + MCP）"
                  : "默认模式（工作区写入 + MCP 放行）"}
              </span>
              <div style={{ display: "flex", gap: 8 }}>
                {isRunning ? (
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => void handleStop()}
                  >
                    停止
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={!promptInput.trim()}
                    onClick={() => void handleSend()}
                  >
                    发送
                  </button>
                )}
              </div>
            </div>
          </div>
        </section>

        <div
          className={`resizer ${dragging ? "dragging" : ""}`}
          role="separator"
          aria-orientation="vertical"
          aria-label="调整左右栏宽度"
          onMouseDown={() => setDragging(true)}
        />

        <section className="preview-pane">
          <div className="preview-bar">
            <button type="button" className="btn" onClick={handleReloadSlot}>
              刷新
            </button>
            <div className="preview-url">
              {activeSlotSnap?.currentUrl ||
                activeSlotSnap?.targetUrl ||
                (activeSlot === "ide" ? ideIframeSrc : appIframeSrc)}
            </div>
            <span
              className={`bridge-pill ${
                activeSlotSnap?.connected ? "connected" : "waiting"
              }`}
              data-testid="bridge-status"
            >
              {activeSlotSnap?.connected
                ? activeSlotSnap.bridgeReady
                  ? "已连接 · 画布就绪"
                  : "已连接 · Bridge 在线"
                : "等待页面加载"}
            </span>
          </div>

          <div className="iframe-stack">
            {studioState && (
              <>
                <iframe
                  ref={ideIframeRef}
                  src={ideIframeSrc}
                  className={`preview-iframe ${activeSlot !== "ide" ? "hidden" : ""}`}
                  title="Oasis IDE 内嵌视图"
                />
                <iframe
                  ref={appIframeRef}
                  src={appIframeSrc}
                  className={`preview-iframe ${activeSlot !== "app" ? "hidden" : ""}`}
                  title="Oasis App 内嵌视图"
                />
              </>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
