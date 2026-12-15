import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentEngineId,
  AgentProbeResult,
  ChatTurnMessage,
  PendingApprovalItem,
  PermissionProfile,
  StudioEnvironment,
  StudioSessionRecord,
  StudioSessionSummary,
  StudioSlotId,
  StudioStatePayload,
} from "./types";

const CUSTOM_MODEL_SENTINEL = "__custom__";

function formatSessionTime(ts: number): string {
  if (!ts) return "-";
  const diffMs = Date.now() - ts;
  if (diffMs < 60_000) return "刚刚";
  if (diffMs < 3_600_000) return `${Math.floor(diffMs / 60_000)}分钟前`;
  const d = new Date(ts);
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function resolveProxyIframeUrl(_slotId: StudioSlotId, proxyPort: number): string {
  const host = window.location.hostname || "localhost";
  const proto = window.location.protocol === "https:" ? "https:" : "http:";
  // 与 Studio 顶层保持同站（同为 localhost 或 127.0.0.1，仅端口不同），
  // 避免 Chrome 将 ide.localhost / app.localhost 判为跨站而以 SchemefulSameSiteLax 拦截登录 Cookie
  return `${proto}//${host}:${proxyPort}/`;
}

function formatSlotDisplayPath(rawUrl?: string): string {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return "/";
  try {
    const parsed = new URL(trimmed);
    return `${parsed.pathname || "/"}${parsed.search}${parsed.hash}`;
  } catch {
    return trimmed;
  }
}

interface EnvFormDraft {
  id: string | null; // null 表示新建
  name: string;
  ideUrl: string;
  appUrl: string;
  description: string;
}

export function App() {
  const [studioState, setStudioState] = useState<StudioStatePayload | null>(null);
  const [showSettings, setShowSettings] = useState(false);

  // Apifox 风格环境管理 Modal
  const [showEnvModal, setShowEnvModal] = useState(false);
  const [envDraft, setEnvDraft] = useState<EnvFormDraft>({
    id: null,
    name: "",
    ideUrl: "",
    appUrl: "",
    description: "",
  });
  const [envModalError, setEnvModalError] = useState("");
  const [envSaving, setEnvSaving] = useState(false);

  // 引擎与真实模型选择（按引擎记忆模型）
  const [engine, setEngine] = useState<AgentEngineId>("codex");
  const [modelByEngine, setModelByEngine] = useState<Record<string, string>>({});
  const [customModelMode, setCustomModelMode] = useState(false);
  const [customModelInput, setCustomModelInput] = useState("");
  const [refreshingEngines, setRefreshingEngines] = useState(false);
  const [permissionProfile, setPermissionProfile] =
    useState<PermissionProfile>("workspace-write");

  const [messages, setMessages] = useState<ChatTurnMessage[]>([]);
  const [approvals, setApprovals] = useState<PendingApprovalItem[]>([]);
  const [promptInput, setPromptInput] = useState("");
  const [sending, setSending] = useState(false);
  const [showSessionMenu, setShowSessionMenu] = useState(false);
  const sessionMenuRef = useRef<HTMLDivElement | null>(null);
  const loadedSessionIdRef = useRef<string | null>(null);

  const [leftWidth, setLeftWidth] = useState(430);
  const [dragging, setDragging] = useState(false);

  const ideIframeRef = useRef<HTMLIFrameElement | null>(null);
  const appIframeRef = useRef<HTMLIFrameElement | null>(null);
  const activeSlotRef = useRef<StudioSlotId>("ide");
  // App iframe 按需挂载：未切到业务 App 前不在后台提前加载，避免在 IDE 登录前把 App 锁死在未登录页
  const [mountedSlots, setMountedSlots] = useState<Record<StudioSlotId, boolean>>({
    ide: true,
    app: false,
  });
  // 通过递增 key 强制重建 iframe，解决跨源/同 URL 下 ref.src = ref.src 浏览器忽略或停留在旧路由的问题
  const [slotReloadNonce, setSlotReloadNonce] = useState<Record<StudioSlotId, number>>({
    ide: 0,
    app: 0,
  });
  const [slotSrcOverride, setSlotSrcOverride] = useState<Record<StudioSlotId, string | null>>({
    ide: null,
    app: null,
  });
  const [urlInputValue, setUrlInputValue] = useState("/");
  const [urlInputFocused, setUrlInputFocused] = useState(false);
  const skipBlurResetRef = useRef(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const activeAssistantIdRef = useRef<string | null>(null);
  const activeTurnMetaRef = useRef<{
    engine: string;
    engineLabel: string;
    model?: string;
  }>({ engine: "codex", engineLabel: "Codex" });

  // 拉取初始状态 + 建立 /ws/ui 实时流
  useEffect(() => {
    let closed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;

    const applyState = (next: StudioStatePayload) => {
      setStudioState(next);
      setApprovals(next.pendingApprovals || []);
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
          const targetSlot: StudioSlotId = msg.slotId === "app" ? "app" : "ide";
          setSlotSrcOverride((prev) =>
            prev[targetSlot] !== null ? { ...prev, [targetSlot]: null } : prev
          );
          if (targetSlot === "app" && activeSlotRef.current !== "app") {
            // 当前不在业务/管理端视图时卸载旧 iframe，待用户切回时以最新环境/登录态全新加载
            setMountedSlots((prev) => (prev.app ? { ...prev, app: false } : prev));
          } else {
            setMountedSlots((prev) => (prev[targetSlot] ? prev : { ...prev, [targetSlot]: true }));
            setSlotReloadNonce((prev) => ({ ...prev, [targetSlot]: prev[targetSlot] + 1 }));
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

  // 按 Escape 关闭环境管理弹窗
  useEffect(() => {
    if (!showEnvModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setShowEnvModal(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showEnvModal]);

  // 历史会话浮层：按 Escape 或点击外部关闭
  useEffect(() => {
    if (!showSessionMenu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowSessionMenu(false);
    };
    const onClickOutside = (e: MouseEvent) => {
      if (sessionMenuRef.current && !sessionMenuRef.current.contains(e.target as Node)) {
        setShowSessionMenu(false);
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onClickOutside);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onClickOutside);
    };
  }, [showSessionMenu]);

  // 启动/刷新后自动从后端还原当前会话的历史消息
  useEffect(() => {
    const sid = studioState?.sessionId;
    if (!sid || loadedSessionIdRef.current === sid) return;
    loadedSessionIdRef.current = sid;
    let cancelled = false;
    fetch(`/api/sessions/${encodeURIComponent(sid)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { session?: StudioSessionRecord } | null) => {
        if (cancelled || !data?.session) return;
        setMessages(Array.isArray(data.session.messages) ? data.session.messages : []);
        if (data.session.engine) {
          setEngine(data.session.engine);
          if (data.session.model) {
            setModelByEngine((prev) => ({
              ...prev,
              [data.session!.engine]: data.session!.model!,
            }));
          }
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [studioState?.sessionId]);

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

  const engines: AgentProbeResult[] = studioState?.engines || [];
  const currentEngineInfo = useMemo(
    () => engines.find((e) => e.id === engine) || engines[0],
    [engines, engine]
  );

  // 初始化每个引擎的默认模型
  useEffect(() => {
    if (engines.length === 0) return;
    setModelByEngine((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const eng of engines) {
        if (next[eng.id] === undefined && eng.defaultModel) {
          next[eng.id] = eng.defaultModel;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [engines]);

  const currentModelOptions = currentEngineInfo?.models || [];
  const selectedModel = customModelMode
    ? customModelInput.trim()
    : modelByEngine[engine] ?? currentEngineInfo?.defaultModel ?? "";

  const handleEngineChange = (nextEngineId: string) => {
    setEngine(nextEngineId);
    const nextInfo = engines.find((e) => e.id === nextEngineId);
    const saved = modelByEngine[nextEngineId] ?? nextInfo?.defaultModel ?? "";
    const inPreset = (nextInfo?.models || []).some((m) => m.id === saved);
    if (saved && !inPreset && (nextInfo?.models || []).length > 0) {
      setCustomModelMode(true);
      setCustomModelInput(saved);
    } else {
      setCustomModelMode(false);
      setCustomModelInput("");
    }
  };

  const handleModelSelectChange = (val: string) => {
    if (val === CUSTOM_MODEL_SENTINEL) {
      setCustomModelMode(true);
      setCustomModelInput(modelByEngine[engine] || "");
      return;
    }
    setCustomModelMode(false);
    setCustomModelInput("");
    setModelByEngine((prev) => ({ ...prev, [engine]: val }));
  };

  const handleRefreshEngines = async () => {
    if (refreshingEngines) return;
    setRefreshingEngines(true);
    try {
      const resp = await fetch("/api/engines/refresh", { method: "POST" });
      if (resp.ok) {
        const data = await resp.json();
        if (data?.state) {
          setStudioState(data.state);
        }
      }
    } catch {
      // ignore transient network errors
    } finally {
      setRefreshingEngines(false);
    }
  };

  const ensureAssistantMsg = (prev: ChatTurnMessage[]): [ChatTurnMessage[], string] => {
    if (activeAssistantIdRef.current) {
      const exists = prev.some((m) => m.id === activeAssistantIdRef.current);
      if (exists) return [prev, activeAssistantIdRef.current];
    }
    const id = `asst-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
    activeAssistantIdRef.current = id;
    const meta = activeTurnMetaRef.current;
    return [
      [
        ...prev,
        {
          id,
          role: "assistant",
          text: "",
          thinking: "",
          tools: [],
          status: "streaming",
          engine: meta.engine,
          engineLabel: meta.engineLabel,
          model: meta.model,
        },
      ],
      id,
    ];
  };

  const handleAgentEvent = (ev: any) => {
    if (ev.type === "session_init") {
      if (typeof ev.model === "string" && ev.model) {
        activeTurnMetaRef.current = {
          ...activeTurnMetaRef.current,
          model: ev.model,
        };
        const targetId = activeAssistantIdRef.current;
        if (targetId) {
          setMessages((prev) =>
            prev.map((m) => (m.id === targetId ? { ...m, model: ev.model } : m))
          );
        }
      }
      return;
    }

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
  useEffect(() => {
    activeSlotRef.current = activeSlot;
    setMountedSlots((prev) => (prev[activeSlot] ? prev : { ...prev, [activeSlot]: true }));
  }, [activeSlot]);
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

  const activeDisplayPath = useMemo(
    () =>
      formatSlotDisplayPath(
        activeSlotSnap?.currentUrl ||
          activeSlotSnap?.targetUrl ||
          (activeSlot === "ide" ? ideIframeSrc : appIframeSrc)
      ),
    [activeSlotSnap?.currentUrl, activeSlotSnap?.targetUrl, activeSlot, ideIframeSrc, appIframeSrc]
  );

  useEffect(() => {
    if (!urlInputFocused) {
      setUrlInputValue(activeDisplayPath);
    }
  }, [activeDisplayPath, activeSlot, urlInputFocused]);

  const environments: StudioEnvironment[] = studioState?.environments || [];
  const activeEnvId = studioState?.activeEnvId || "";

  // 打开环境管理弹窗
  const openEnvModal = () => {
    setEnvModalError("");
    const active = environments.find((e) => e.id === activeEnvId) || environments[0];
    if (active) {
      setEnvDraft({
        id: active.id,
        name: active.name,
        ideUrl: active.ideUrl,
        appUrl: active.appUrl,
        description: active.description || "",
      });
    } else {
      setEnvDraft({
        id: null,
        name: "本地开发环境",
        ideUrl: studioState?.ideUrl || "http://127.0.0.1:5173",
        appUrl: studioState?.appUrl || "",
        description: "",
      });
    }
    setShowEnvModal(true);
  };

  const handleActivateEnv = async (envId: string) => {
    if (!envId) return;
    await fetch(`/api/environments/${encodeURIComponent(envId)}/activate`, {
      method: "POST",
    });
  };

  const handleSaveEnvDraft = async (activateAfterSave: boolean) => {
    const name = envDraft.name.trim();
    if (!name) {
      setEnvModalError("请填写环境名称");
      return;
    }
    setEnvModalError("");
    setEnvSaving(true);
    try {
      if (envDraft.id) {
        const resp = await fetch(`/api/environments/${encodeURIComponent(envDraft.id)}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name,
            ideUrl: envDraft.ideUrl.trim(),
            appUrl: envDraft.appUrl.trim(),
            description: envDraft.description.trim(),
          }),
        });
        if (!resp.ok) {
          const err = await resp.json().catch(() => ({ error: "保存失败" }));
          setEnvModalError(err.error || "保存失败");
          return;
        }
        if (activateAfterSave && envDraft.id !== activeEnvId) {
          await handleActivateEnv(envDraft.id);
        }
      } else {
        const resp = await fetch("/api/environments", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name,
            ideUrl: envDraft.ideUrl.trim(),
            appUrl: envDraft.appUrl.trim(),
            description: envDraft.description.trim(),
            activate: activateAfterSave,
          }),
        });
        if (!resp.ok) {
          const err = await resp.json().catch(() => ({ error: "新增失败" }));
          setEnvModalError(err.error || "新增失败");
          return;
        }
        const data = await resp.json();
        if (data.environment) {
          setEnvDraft({
            id: data.environment.id,
            name: data.environment.name,
            ideUrl: data.environment.ideUrl,
            appUrl: data.environment.appUrl,
            description: data.environment.description || "",
          });
        }
      }
      if (activateAfterSave) {
        setShowEnvModal(false);
      }
    } finally {
      setEnvSaving(false);
    }
  };

  const handleDuplicateEnv = async (env: StudioEnvironment) => {
    const resp = await fetch("/api/environments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: `${env.name} 副本`,
        ideUrl: env.ideUrl,
        appUrl: env.appUrl,
        description: env.description || "",
        activate: false,
      }),
    });
    if (resp.ok) {
      const data = await resp.json();
      if (data.environment) {
        setEnvDraft({
          id: data.environment.id,
          name: data.environment.name,
          ideUrl: data.environment.ideUrl,
          appUrl: data.environment.appUrl,
          description: data.environment.description || "",
        });
      }
    }
  };

  const handleDeleteEnv = async (envId: string) => {
    const resp = await fetch(`/api/environments/${encodeURIComponent(envId)}`, {
      method: "DELETE",
    });
    if (resp.ok) {
      const data = await resp.json();
      const remaining: StudioEnvironment[] = data.environments || [];
      if (envDraft.id === envId) {
        const next = remaining[0];
        if (next) {
          setEnvDraft({
            id: next.id,
            name: next.name,
            ideUrl: next.ideUrl,
            appUrl: next.appUrl,
            description: next.description || "",
          });
        } else {
          setEnvDraft({ id: null, name: "", ideUrl: "", appUrl: "", description: "" });
        }
      }
    }
  };

  const handleSwitchSlot = async (slotId: StudioSlotId) => {
    await fetch(`/api/slots/${slotId}/activate`, { method: "POST" });
  };

  const handleBackSlot = async () => {
    try {
      await fetch(`/api/slots/${activeSlot}/navigate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "back" }),
      });
    } catch {
      // ignore transient network errors
    }
  };

  const handleReloadSlot = async () => {
    setMountedSlots((prev) => (prev[activeSlot] ? prev : { ...prev, [activeSlot]: true }));
    try {
      const resp = await fetch(`/api/slots/${activeSlot}/navigate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reload" }),
      });
      if (resp.ok) {
        const data = await resp.json().catch(() => ({}));
        if (data?.via === "bridge") {
          return;
        }
      }
    } catch {
      // fallback to iframe remount
    }
    setSlotReloadNonce((prev) => ({ ...prev, [activeSlot]: prev[activeSlot] + 1 }));
  };

  const handleHomeSlot = () => {
    setMountedSlots((prev) => (prev[activeSlot] ? prev : { ...prev, [activeSlot]: true }));
    setSlotSrcOverride((prev) =>
      prev[activeSlot] !== null ? { ...prev, [activeSlot]: null } : prev
    );
    setSlotReloadNonce((prev) => ({ ...prev, [activeSlot]: prev[activeSlot] + 1 }));
  };

  const handleNavigateUrl = async (rawInput: string) => {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      setUrlInputValue(activeDisplayPath);
      return;
    }
    setMountedSlots((prev) => (prev[activeSlot] ? prev : { ...prev, [activeSlot]: true }));
    try {
      const resp = await fetch(`/api/slots/${activeSlot}/navigate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "goto", url: trimmed }),
      });
      if (!resp.ok) return;
      const data = await resp.json().catch(() => ({}));
      if (typeof data?.url === "string" && data.url) {
        setUrlInputValue(data.url);
      }
      if (data?.via === "iframe" && typeof data?.url === "string" && data.url) {
        const base = (activeSlot === "ide" ? ideIframeSrc : appIframeSrc).replace(/\/$/, "");
        const nextPath = data.url.startsWith("/") ? data.url : `/${data.url}`;
        setSlotSrcOverride((prev) => ({ ...prev, [activeSlot]: `${base}${nextPath}` }));
        setSlotReloadNonce((prev) => ({ ...prev, [activeSlot]: prev[activeSlot] + 1 }));
      }
    } catch {
      // ignore transient errors
    }
  };

  const handleSend = async () => {
    const text = promptInput.trim();
    if (!text || sending || studioState?.running) return;
    const effectiveModel = selectedModel.trim() || undefined;
    if (customModelMode && effectiveModel) {
      setModelByEngine((prev) => ({ ...prev, [engine]: effectiveModel }));
    }
    const engLabel = currentEngineInfo?.label || currentEngineInfo?.name || engine;
    activeTurnMetaRef.current = {
      engine,
      engineLabel: engLabel,
      model: effectiveModel,
    };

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
        sessionId: studioState?.sessionId,
        engine,
        model: effectiveModel,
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
    const effectiveModel = selectedModel.trim() || undefined;
    const resp = await fetch("/api/sessions/new", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ engine, model: effectiveModel }),
    });
    const data = resp.ok ? await resp.json().catch(() => null) : null;
    if (data?.sessionId) {
      loadedSessionIdRef.current = data.sessionId;
    }
    activeAssistantIdRef.current = null;
    setMessages([]);
    setSending(false);
    setShowSessionMenu(false);
  };

  const handleSelectSession = async (targetId: string) => {
    if (!targetId) return;
    setShowSessionMenu(false);
    if (targetId === studioState?.sessionId) return;
    const resp = await fetch(`/api/sessions/${encodeURIComponent(targetId)}`);
    if (!resp.ok) return;
    const data = (await resp.json().catch(() => null)) as {
      session?: StudioSessionRecord;
    } | null;
    if (!data?.session) return;
    loadedSessionIdRef.current = data.session.id;
    activeAssistantIdRef.current = null;
    setMessages(Array.isArray(data.session.messages) ? data.session.messages : []);
    if (data.session.engine) {
      setEngine(data.session.engine);
      if (data.session.model) {
        setModelByEngine((prev) => ({
          ...prev,
          [data.session!.engine]: data.session!.model!,
        }));
      }
    }
  };

  const handleDeleteSession = async (targetId: string) => {
    if (!targetId) return;
    const resp = await fetch(`/api/sessions/${encodeURIComponent(targetId)}`, {
      method: "DELETE",
    });
    if (!resp.ok) return;
    const data = (await resp.json().catch(() => null)) as {
      activeSession?: StudioSessionRecord;
      activeSessionId?: string;
    } | null;
    if (data?.activeSession && data.activeSession.id !== loadedSessionIdRef.current) {
      loadedSessionIdRef.current = data.activeSession.id;
      activeAssistantIdRef.current = null;
      setMessages(Array.isArray(data.activeSession.messages) ? data.activeSession.messages : []);
    } else if (targetId === studioState?.sessionId && data?.activeSession) {
      loadedSessionIdRef.current = data.activeSession.id;
      activeAssistantIdRef.current = null;
      setMessages(Array.isArray(data.activeSession.messages) ? data.activeSession.messages : []);
    }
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
  const sessions: StudioSessionSummary[] = studioState?.sessions || [];
  const activeSessionId = studioState?.sessionId || "";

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
            业务/管理端
          </button>
        </div>

        <div className="env-switcher">
          <select
            aria-label="切换环境"
            data-testid="env-select"
            className="select env-select"
            value={activeEnvId}
            onChange={(e) => void handleActivateEnv(e.target.value)}
          >
            {environments.length === 0 ? (
              <option value="">未配置环境</option>
            ) : (
              environments.map((env) => (
                <option key={env.id} value={env.id}>
                  {env.name}
                </option>
              ))
            )}
          </select>
          <button
            type="button"
            className="btn"
            data-testid="manage-env-btn"
            onClick={openEnvModal}
          >
            管理环境
          </button>
        </div>

        <div className="topbar-spacer" />

        <button
          type="button"
          className="btn"
          onClick={() => setShowSettings((v) => !v)}
        >
          {showSettings ? "收起设置" : "权限设置"}
        </button>
      </header>

      {showSettings && (
        <div className="settings-drawer">
          <div className="field-inline" style={{ maxWidth: 320 }}>
            <label htmlFor="perm-select">权限模式</label>
            <select
              id="perm-select"
              className="select"
              value={permissionProfile}
              onChange={(e) => setPermissionProfile(e.target.value as PermissionProfile)}
            >
              <option value="workspace-write">默认模式</option>
              <option value="safe">只读安全模式</option>
              <option value="full-auto">自动执行</option>
            </select>
          </div>
        </div>
      )}

      <main className="workspace-split">
        <section className="chat-pane" style={{ width: leftWidth }}>
          <div className="chat-header" ref={sessionMenuRef}>
            <div className="chat-header-engine">
              <label htmlFor="engine-select" className="chat-header-label">
                Agent
              </label>
              <select
                id="engine-select"
                aria-label="选择 Agent 引擎"
                data-testid="engine-select"
                className="select chat-engine-select"
                value={engine}
                disabled={isRunning}
                onChange={(e) => handleEngineChange(e.target.value)}
              >
                {engines.map((eng) => (
                  <option key={eng.id} value={eng.id}>
                    {eng.label || eng.name} {eng.installed ? "✓" : "(未安装)"}
                  </option>
                ))}
              </select>
            </div>
            <div className="chat-header-actions">
              <button
                type="button"
                className="btn chat-history-btn"
                data-testid="session-history-btn"
                aria-haspopup="dialog"
                aria-expanded={showSessionMenu}
                disabled={isRunning}
                onClick={() => setShowSessionMenu((v) => !v)}
              >
                历史{sessions.length > 0 ? ` (${sessions.length})` : ""}
              </button>
              <button
                type="button"
                className="btn chat-reset-btn"
                data-testid="new-session-btn"
                onClick={() => void handleReset()}
              >
                新会话
              </button>
            </div>

            {showSessionMenu && (
              <div
                className="session-popover"
                role="dialog"
                aria-label="历史会话列表"
                data-testid="session-history-popover"
              >
                {sessions.length === 0 ? (
                  <div className="session-empty">暂无历史会话</div>
                ) : (
                  <div className="session-list">
                    {sessions.map((s) => {
                      const isActive = s.id === activeSessionId;
                      return (
                        <div
                          key={s.id}
                          className={`session-item ${isActive ? "active" : ""}`}
                          data-testid="session-item"
                          data-session-id={s.id}
                        >
                          <button
                            type="button"
                            className="session-item-main"
                            onClick={() => void handleSelectSession(s.id)}
                          >
                            <span className="session-item-title-row">
                              <span className="session-item-title">{s.title || "新会话"}</span>
                              {isActive && <span className="session-active-badge">当前</span>}
                            </span>
                            <span className="session-item-meta">
                              <span>{s.messageCount} 条</span>
                              <span>·</span>
                              <span>{formatSessionTime(s.updatedAt)}</span>
                            </span>
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm session-delete-btn"
                            aria-label={`删除会话 ${s.title || "新会话"}`}
                            data-testid="session-delete-btn"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDeleteSession(s.id);
                            }}
                          >
                            ×
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="chat-messages">
            {messages.length === 0 && (
              <div className="empty-state">
                <h2>欢迎使用 Oasis Studio</h2>
                <p>在下方直接描述你想做的页面或调整，右侧画布会实时同步变化。</p>
                <div className="empty-prompts">
                  {[
                    "新建一个空白页面",
                    "帮我搭一个三行三列的九宫格布局",
                    "把页面顶部改成简洁的标题栏并加一个操作按钮",
                  ].map((sample) => (
                    <button
                      key={sample}
                      type="button"
                      className="empty-prompt-btn"
                      onClick={() => setPromptInput(sample)}
                    >
                      {sample}
                    </button>
                  ))}
                </div>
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
                  <span className="msg-role-left">
                    <span>
                      {msg.role === "user"
                        ? "你"
                        : msg.role === "error"
                          ? "错误"
                          : msg.engineLabel || msg.engine || "Agent"}
                    </span>
                    {msg.role === "assistant" && msg.model && (
                      <span className="msg-meta-tag">{msg.model}</span>
                    )}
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
                  <div className="composer-hint">正在处理中...</div>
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
              placeholder="描述你想做的页面或调整，按 Enter 发送（Shift+Enter 换行）..."
              value={promptInput}
              onChange={(e) => setPromptInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
            />
            {customModelMode && (
              <input
                aria-label="自定义模型 ID"
                data-testid="custom-model-input"
                className="input custom-model-input"
                placeholder="输入自定义模型 ID"
                value={customModelInput}
                disabled={isRunning}
                onChange={(e) => setCustomModelInput(e.target.value)}
              />
            )}
            <div className="composer-actions">
              <select
                aria-label="选择模型"
                data-testid="model-select"
                className="select composer-model-select"
                value={customModelMode ? CUSTOM_MODEL_SENTINEL : selectedModel}
                disabled={isRunning}
                onChange={(e) => handleModelSelectChange(e.target.value)}
              >
                {currentModelOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
                <option value={CUSTOM_MODEL_SENTINEL}>自定义模型...</option>
              </select>

              <button
                type="button"
                className="btn composer-refresh-btn"
                data-testid="refresh-models-btn"
                aria-label="刷新模型列表"
                title="重新探测本机 CLI 可用模型"
                disabled={isRunning || refreshingEngines}
                onClick={() => void handleRefreshEngines()}
              >
                {refreshingEngines ? "..." : "↻"}
              </button>

              {isRunning ? (
                <button
                  type="button"
                  className="btn btn-danger composer-submit-btn"
                  onClick={() => void handleStop()}
                >
                  停止
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary composer-submit-btn"
                  data-testid="send-btn"
                  disabled={!promptInput.trim()}
                  onClick={() => void handleSend()}
                >
                  发送
                </button>
              )}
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
            <div className="preview-nav-btns">
              <button
                type="button"
                className="btn preview-nav-btn"
                title="后退"
                aria-label="后退"
                data-testid="preview-back-btn"
                onClick={() => void handleBackSlot()}
              >
                ←
              </button>
              <button
                type="button"
                className="btn preview-nav-btn"
                title="刷新"
                aria-label="刷新"
                data-testid="preview-reload-btn"
                onClick={() => void handleReloadSlot()}
              >
                ↻
              </button>
              <button
                type="button"
                className="btn preview-nav-btn"
                title="回到入口"
                aria-label="回到入口"
                data-testid="preview-home-btn"
                onClick={handleHomeSlot}
              >
                ⌂
              </button>
            </div>
            <input
              type="text"
              className="input preview-url-input"
              aria-label="当前页面路径"
              data-testid="preview-url-input"
              placeholder="输入路径如 /admin 或 /app?ac=demoapp 回车跳转"
              value={urlInputValue}
              onFocus={() => setUrlInputFocused(true)}
              onBlur={() => {
                setUrlInputFocused(false);
                if (skipBlurResetRef.current) {
                  skipBlurResetRef.current = false;
                } else {
                  setUrlInputValue(activeDisplayPath);
                }
              }}
              onChange={(e) => setUrlInputValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  skipBlurResetRef.current = true;
                  setUrlInputFocused(false);
                  void handleNavigateUrl(urlInputValue);
                  e.currentTarget.blur();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setUrlInputFocused(false);
                  setUrlInputValue(activeDisplayPath);
                  e.currentTarget.blur();
                }
              }}
            />
            <span
              className={`bridge-pill ${
                activeSlotSnap?.connected ? "connected" : "waiting"
              }`}
              data-testid="bridge-status"
            >
              {activeSlotSnap?.connected ? "画布已连接" : "等待页面加载"}
            </span>
          </div>

          <div className="iframe-stack">
            {studioState && (
              <>
                {mountedSlots.ide && (
                  <iframe
                    key={`ide-${slotReloadNonce.ide}`}
                    ref={ideIframeRef}
                    src={slotSrcOverride.ide || ideIframeSrc}
                    className={`preview-iframe ${activeSlot !== "ide" ? "hidden" : ""}`}
                    aria-label="Oasis IDE 内嵌视图"
                  />
                )}
                {mountedSlots.app && (
                  <iframe
                    key={`app-${slotReloadNonce.app}`}
                    ref={appIframeRef}
                    src={slotSrcOverride.app || appIframeSrc}
                    className={`preview-iframe ${activeSlot !== "app" ? "hidden" : ""}`}
                    aria-label="Oasis 业务/管理端内嵌视图"
                  />
                )}
              </>
            )}
          </div>
        </section>
      </main>

      {showEnvModal && (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowEnvModal(false);
          }}
        >
          <div
            className="modal-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="env-modal-title"
            data-testid="env-modal"
          >
            <div className="modal-header">
              <h2 id="env-modal-title" className="modal-title">
                环境管理
              </h2>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setShowEnvModal(false)}
              >
                关闭
              </button>
            </div>

            <div className="env-modal-body">
              <aside className="env-list-pane">
                <button
                  type="button"
                  className="btn btn-primary"
                  data-testid="env-new-btn"
                  onClick={() => {
                    setEnvModalError("");
                    setEnvDraft({
                      id: null,
                      name: "",
                      ideUrl: "",
                      appUrl: "",
                      description: "",
                    });
                  }}
                >
                  + 新增环境
                </button>

                <div className="env-list-items">
                  {environments.map((env) => {
                    const isActive = env.id === activeEnvId;
                    const isSelected = envDraft.id === env.id;
                    return (
                      <div
                        key={env.id}
                        className={`env-list-item ${isSelected ? "selected" : ""}`}
                        onClick={() => {
                          setEnvModalError("");
                          setEnvDraft({
                            id: env.id,
                            name: env.name,
                            ideUrl: env.ideUrl,
                            appUrl: env.appUrl,
                            description: env.description || "",
                          });
                        }}
                      >
                        <div className="env-item-top">
                          <span className="env-item-name">{env.name}</span>
                          {isActive && <span className="env-active-tag">当前</span>}
                        </div>
                        <div className="env-item-actions">
                          {!isActive && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleActivateEnv(env.id);
                              }}
                            >
                              设为当前
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDuplicateEnv(env);
                            }}
                          >
                            复制
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDeleteEnv(env.id);
                            }}
                          >
                            删除
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </aside>

              <div className="env-form-pane">
                {envModalError && <div className="form-error">{envModalError}</div>}

                <div className="form-field">
                  <label htmlFor="env-name-input">环境名称</label>
                  <input
                    id="env-name-input"
                    data-testid="env-name-input"
                    className="input"
                    placeholder="例如：本地开发 / SIT 测试环境 / 生产只读"
                    value={envDraft.name}
                    onChange={(e) =>
                      setEnvDraft((d) => ({ ...d, name: e.target.value }))
                    }
                  />
                </div>

                <div className="form-field">
                  <label htmlFor="env-ide-url-input">IDE URL</label>
                  <input
                    id="env-ide-url-input"
                    data-testid="env-ide-url-input"
                    className="input"
                    placeholder="http://127.0.0.1:5173 或 https://sit-ide..."
                    value={envDraft.ideUrl}
                    onChange={(e) =>
                      setEnvDraft((d) => ({ ...d, ideUrl: e.target.value }))
                    }
                  />
                </div>

                <div className="form-field">
                  <label htmlFor="env-app-url-input">业务/管理端入口</label>
                  <input
                    id="env-app-url-input"
                    data-testid="env-app-url-input"
                    className="input"
                    placeholder="可填写 1.0 管理端 /admin 或 2.0 业务 /app?ac=xxx，如 https://sitsprint19.tranzvision.com.cn/admin"
                    value={envDraft.appUrl}
                    onChange={(e) =>
                      setEnvDraft((d) => ({ ...d, appUrl: e.target.value }))
                    }
                  />
                </div>

                <div className="form-field">
                  <label htmlFor="env-desc-input">备注（可选）</label>
                  <input
                    id="env-desc-input"
                    data-testid="env-desc-input"
                    className="input"
                    placeholder="例如：SIT 联调专用"
                    value={envDraft.description}
                    onChange={(e) =>
                      setEnvDraft((d) => ({ ...d, description: e.target.value }))
                    }
                  />
                </div>
              </div>
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="btn"
                onClick={() => setShowEnvModal(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="btn"
                disabled={envSaving}
                data-testid="env-save-btn"
                onClick={() => void handleSaveEnvDraft(false)}
              >
                仅保存
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={envSaving}
                data-testid="env-save-activate-btn"
                onClick={() => void handleSaveEnvDraft(true)}
              >
                保存并激活
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
