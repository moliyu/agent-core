import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChatPane, CUSTOM_MODEL_SENTINEL } from "./components/ChatPane";
import { ConfirmModal } from "./components/ConfirmModal";
import { EnvModal } from "./components/EnvModal";
import { HeaderBar } from "./components/HeaderBar";
import { PreviewPane } from "./components/PreviewPane";
import { SkillsModal } from "./components/SkillsModal";
import { appendStudioTokenToUrl, onStudioUnauthorized, studioFetch } from "./studioAuth";
import type {
  AgentEngineId,
  AgentProbeResult,
  AttachmentRef,
  ChatTurnMessage,
  EnvFormDraft,
  PendingApprovalItem,
  PermissionProfile,
  PickedElementInfo,
  StudioEnvironment,
  StudioSessionRecord,
  StudioSessionSummary,
  StudioSlotId,
  StudioStatePayload,
  WorkspaceSkill,
} from "./types";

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

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = res.indexOf(",");
      resolve(commaIdx >= 0 ? res.slice(commaIdx + 1) : res);
    };
    reader.onerror = () => reject(new Error("读取图片文件失败"));
    reader.readAsDataURL(file);
  });
}

function withTokenizedAttachmentUrl(att: AttachmentRef): AttachmentRef {
  if (!att?.url) return att;
  return { ...att, url: appendStudioTokenToUrl(att.url) };
}

function withTokenizedMessages(list: ChatTurnMessage[]): ChatTurnMessage[] {
  return list.map((msg) =>
    Array.isArray(msg.attachments) && msg.attachments.length > 0
      ? { ...msg, attachments: msg.attachments.map(withTokenizedAttachmentUrl) }
      : msg
  );
}

export function App() {
  const [studioState, setStudioState] = useState<StudioStatePayload | null>(null);
  const [authExpired, setAuthExpired] = useState(false);
  const authExpiredRef = useRef(false);
  const [showSettings, setShowSettings] = useState(false);

  // 环境管理 Modal
  const [showEnvModal, setShowEnvModal] = useState(false);
  // 工作区 Skills 管理 Modal
  const [showSkillsModal, setShowSkillsModal] = useState(false);
  const [skills, setSkills] = useState<WorkspaceSkill[]>([]);
  const [skillsDir, setSkillsDir] = useState("");
  const [envDraft, setEnvDraft] = useState<EnvFormDraft>({
    id: null,
    name: "",
    ideUrl: "",
    appUrl: "",
    description: "",
  });
  const [envModalError, setEnvModalError] = useState("");
  const [envSaving, setEnvSaving] = useState(false);
  const [confirmState, setConfirmState] = useState<{
    title: string;
    description: string;
    onConfirm: () => void;
  } | null>(null);

  // 引擎与模型选择
  const [engine, setEngine] = useState<AgentEngineId>("codex");
  const [modelByEngine, setModelByEngine] = useState<Record<string, string>>({});
  const [customModelMode, setCustomModelMode] = useState(false);
  const [customModelInput, setCustomModelInput] = useState("");
  const [refreshingEngines, setRefreshingEngines] = useState(false);
  const [permissionProfile, setPermissionProfile] =
    useState<PermissionProfile>("workspace-write");

  // 对话、Element Picker 与图片附件状态
  const [messages, setMessages] = useState<ChatTurnMessage[]>([]);
  const [approvals, setApprovals] = useState<PendingApprovalItem[]>([]);
  const [promptInput, setPromptInput] = useState("");
  const [pickedElements, setPickedElements] = useState<PickedElementInfo[]>([]);
  const [pendingAttachments, setPendingAttachments] = useState<AttachmentRef[]>([]);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const [attachmentError, setAttachmentError] = useState("");
  const [pickerActiveBySlot, setPickerActiveBySlot] = useState<Record<StudioSlotId, boolean>>({
    ide: false,
    app: false,
  });
  const [sending, setSending] = useState(false);
  const [showSessionMenu, setShowSessionMenu] = useState(false);
  const loadedSessionIdRef = useRef<string | null>(null);

  const [leftWidth, setLeftWidth] = useState(430);
  const [dragging, setDragging] = useState(false);

  const ideIframeRef = useRef<HTMLIFrameElement | null>(null);
  const appIframeRef = useRef<HTMLIFrameElement | null>(null);
  const activeSlotRef = useRef<StudioSlotId>("ide");
  const [mountedSlots, setMountedSlots] = useState<Record<StudioSlotId, boolean>>({
    ide: true,
    app: false,
  });
  const [slotReloadNonce, setSlotReloadNonce] = useState<Record<StudioSlotId, number>>({
    ide: 0,
    app: 0,
  });
  const [slotSrcOverride, setSlotSrcOverride] = useState<Record<StudioSlotId, string | null>>({
    ide: null,
    app: null,
  });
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
      if (Array.isArray(next.slots)) {
        setPickerActiveBySlot((prev) => {
          const updated = { ...prev };
          let changed = false;
          for (const s of next.slots) {
            const flag = Boolean(s.pickerActive);
            if (updated[s.slotId] !== flag) {
              updated[s.slotId] = flag;
              changed = true;
            }
          }
          return changed ? updated : prev;
        });
      }
    };

    const unsubscribeAuth = onStudioUnauthorized(() => {
      authExpiredRef.current = true;
      setAuthExpired(true);
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      try {
        ws?.close();
      } catch {}
    });

    studioFetch("/api/state")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: StudioStatePayload | null) => {
        if (!closed && data) applyState(data);
      })
      .catch(() => {});

    studioFetch("/api/skills")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { skills?: WorkspaceSkill[]; skillsDir?: string } | null) => {
        if (closed || !data) return;
        if (Array.isArray(data.skills)) setSkills(data.skills);
        if (typeof data.skillsDir === "string") setSkillsDir(data.skillsDir);
      })
      .catch(() => {});

    const connectWs = () => {
      if (closed || authExpiredRef.current) return;
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      ws = new WebSocket(appendStudioTokenToUrl(`${proto}//${window.location.host}/ws/ui`));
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
        if (msg.type === "picker_state") {
          const targetSlot: StudioSlotId = msg.slotId === "app" ? "app" : "ide";
          setPickerActiveBySlot((prev) => ({ ...prev, [targetSlot]: Boolean(msg.active) }));
          return;
        }
        if (msg.type === "element_picked" && msg.element) {
          const targetSlot: StudioSlotId = msg.slotId === "app" ? "app" : "ide";
          setPickerActiveBySlot((prev) => ({ ...prev, [targetSlot]: false }));
          const picked: PickedElementInfo = msg.element;
          setPickedElements((prev) => {
            if (
              picked.nodeId &&
              prev.some((p) => p.nodeId === picked.nodeId && p.slotId === picked.slotId)
            ) {
              return prev;
            }
            return [...prev, picked];
          });
          return;
        }
        if (msg.type === "reload_slot") {
          const targetSlot: StudioSlotId = msg.slotId === "app" ? "app" : "ide";
          setSlotSrcOverride((prev) =>
            prev[targetSlot] !== null ? { ...prev, [targetSlot]: null } : prev
          );
          if (targetSlot === "app" && activeSlotRef.current !== "app") {
            setMountedSlots((prev) => (prev.app ? { ...prev, app: false } : prev));
          } else {
            setMountedSlots((prev) => (prev[targetSlot] ? prev : { ...prev, [targetSlot]: true }));
            setSlotReloadNonce((prev) => ({ ...prev, [targetSlot]: prev[targetSlot] + 1 }));
          }
          return;
        }
        if (msg.type === "skills_updated" && Array.isArray(msg.skills)) {
          setSkills(msg.skills);
          return;
        }
        if (msg.type === "agent_event" && msg.event) {
          handleAgentEvent(msg.event);
        }
      };
      ws.onclose = () => {
        if (!closed && !authExpiredRef.current) {
          reconnectTimer = window.setTimeout(connectWs, 1200);
        }
      };
    };

    connectWs();

    return () => {
      closed = true;
      unsubscribeAuth();
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      try {
        ws?.close();
      } catch {}
    };
  }, []);

  // 启动/刷新后还原当前会话的历史消息
  useEffect(() => {
    const sid = studioState?.sessionId;
    if (!sid || loadedSessionIdRef.current === sid) return;
    loadedSessionIdRef.current = sid;
    let cancelled = false;
    studioFetch(`/api/sessions/${encodeURIComponent(sid)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { session?: StudioSessionRecord } | null) => {
        if (cancelled || !data?.session) return;
        setMessages(
          Array.isArray(data.session.messages) ? withTokenizedMessages(data.session.messages) : []
        );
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
      const resp = await studioFetch("/api/engines/refresh", { method: "POST" });
      if (resp.ok) {
        const data = await resp.json();
        if (data?.state) setStudioState(data.state);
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
        activeTurnMetaRef.current = { ...activeTurnMetaRef.current, model: ev.model };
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

  const environments: StudioEnvironment[] = studioState?.environments || [];
  const activeEnvId = studioState?.activeEnvId || "";

  const openSkillsModal = () => {
    setShowSkillsModal(true);
    studioFetch("/api/skills")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { skills?: WorkspaceSkill[]; skillsDir?: string } | null) => {
        if (!data) return;
        if (Array.isArray(data.skills)) setSkills(data.skills);
        if (typeof data.skillsDir === "string") setSkillsDir(data.skillsDir);
      })
      .catch(() => {});
  };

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
    await studioFetch(`/api/environments/${encodeURIComponent(envId)}/activate`, {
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
        const resp = await studioFetch(`/api/environments/${encodeURIComponent(envDraft.id)}`, {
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
        const resp = await studioFetch("/api/environments", {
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
    const resp = await studioFetch("/api/environments", {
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
    const resp = await studioFetch(`/api/environments/${encodeURIComponent(envId)}`, {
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
    await studioFetch(`/api/slots/${slotId}/activate`, { method: "POST" });
  };

  const handleTogglePicker = async () => {
    const nextActive = !pickerActiveBySlot[activeSlot];
    try {
      const resp = await studioFetch(`/api/slots/${activeSlot}/picker`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ active: nextActive }),
      });
      if (resp.ok) {
        setPickerActiveBySlot((prev) => ({ ...prev, [activeSlot]: nextActive }));
      }
    } catch {
      // ignore transient network errors
    }
  };

  const handleBackSlot = async () => {
    try {
      await studioFetch(`/api/slots/${activeSlot}/navigate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "back" }),
      });
    } catch {}
  };

  const handleReloadSlot = async () => {
    setMountedSlots((prev) => (prev[activeSlot] ? prev : { ...prev, [activeSlot]: true }));
    try {
      const resp = await studioFetch(`/api/slots/${activeSlot}/navigate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reload" }),
      });
      if (resp.ok) {
        const data = await resp.json().catch(() => ({}));
        if (data?.via === "bridge") return;
      }
    } catch {}
    setSlotReloadNonce((prev) => ({ ...prev, [activeSlot]: prev[activeSlot] + 1 }));
  };

  const handleHomeSlot = () => {
    setMountedSlots((prev) => (prev[activeSlot] ? prev : { ...prev, [activeSlot]: true }));
    setSlotSrcOverride((prev) =>
      prev[activeSlot] !== null ? { ...prev, [activeSlot]: null } : prev
    );
    setSlotReloadNonce((prev) => ({ ...prev, [activeSlot]: prev[activeSlot] + 1 }));
  };

  const handleNavigateUrl = async (rawInput: string): Promise<string | void> => {
    const trimmed = rawInput.trim();
    if (!trimmed) return activeDisplayPath;
    setMountedSlots((prev) => (prev[activeSlot] ? prev : { ...prev, [activeSlot]: true }));
    try {
      const resp = await studioFetch(`/api/slots/${activeSlot}/navigate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "goto", url: trimmed }),
      });
      if (!resp.ok) return;
      const data = await resp.json().catch(() => ({}));
      if (data?.via === "iframe" && typeof data?.url === "string" && data.url) {
        const base = (activeSlot === "ide" ? ideIframeSrc : appIframeSrc).replace(/\/$/, "");
        const nextPath = data.url.startsWith("/") ? data.url : `/${data.url}`;
        setSlotSrcOverride((prev) => ({ ...prev, [activeSlot]: `${base}${nextPath}` }));
        setSlotReloadNonce((prev) => ({ ...prev, [activeSlot]: prev[activeSlot] + 1 }));
      }
      if (typeof data?.url === "string" && data.url) {
        return data.url;
      }
    } catch {}
  };

  const handleUploadImages = async (files: File[]) => {
    if (files.length === 0) return;
    setAttachmentError("");
    setUploadingAttachment(true);
    try {
      const uploaded: AttachmentRef[] = [];
      for (const file of files) {
        const dataBase64 = await readFileAsBase64(file);
        const resp = await studioFetch("/api/attachments", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: file.name || "pasted-image.png",
            mimeType: file.type || "image/png",
            dataBase64,
          }),
        });
        if (!resp.ok) {
          const err = await resp.json().catch(() => ({ error: "图片上传失败" }));
          setAttachmentError(err.error || "图片上传失败");
          continue;
        }
        const ref = withTokenizedAttachmentUrl((await resp.json()) as AttachmentRef);
        uploaded.push(ref);
      }
      if (uploaded.length > 0) {
        setPendingAttachments((prev) => [...prev, ...uploaded]);
      }
    } catch (err: any) {
      setAttachmentError(err?.message || "图片上传失败");
    } finally {
      setUploadingAttachment(false);
    }
  };

  const handleSend = async () => {
    const rawText = promptInput.trim();
    const attachmentsToSend = [...pendingAttachments];
    const pickedToSend = [...pickedElements];
    if ((!rawText && attachmentsToSend.length === 0) || sending || studioState?.running) return;
    const text = rawText || "请查看附带的图片";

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
    setPickedElements([]);
    setPendingAttachments([]);
    setAttachmentError("");
    setSending(true);
    activeAssistantIdRef.current = null;
    setMessages((prev) => [
      ...prev,
      {
        id: `user-${Date.now()}`,
        role: "user",
        text,
        ...(pickedToSend.length > 0 ? { pickedElements: pickedToSend } : {}),
        ...(attachmentsToSend.length > 0 ? { attachments: attachmentsToSend } : {}),
      },
    ]);

    const resp = await studioFetch("/api/chat/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: text,
        sessionId: studioState?.sessionId,
        engine,
        model: effectiveModel,
        permissionProfile,
        ...(pickedToSend.length > 0 ? { pickedElements: pickedToSend } : {}),
        ...(attachmentsToSend.length > 0 ? { attachments: attachmentsToSend } : {}),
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
    await studioFetch("/api/chat/stop", { method: "POST" });
  };

  const handleReset = async () => {
    const effectiveModel = selectedModel.trim() || undefined;
    const resp = await studioFetch("/api/sessions/new", {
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
    setPickedElements([]);
    setPendingAttachments([]);
    setSending(false);
    setShowSessionMenu(false);
  };

  const handleSelectSession = async (targetId: string) => {
    if (!targetId) return;
    setShowSessionMenu(false);
    if (targetId === studioState?.sessionId) return;
    const resp = await studioFetch(`/api/sessions/${encodeURIComponent(targetId)}`);
    if (!resp.ok) return;
    const data = (await resp.json().catch(() => null)) as {
      session?: StudioSessionRecord;
    } | null;
    if (!data?.session) return;
    loadedSessionIdRef.current = data.session.id;
    activeAssistantIdRef.current = null;
    setMessages(
      Array.isArray(data.session.messages) ? withTokenizedMessages(data.session.messages) : []
    );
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
    const resp = await studioFetch(`/api/sessions/${encodeURIComponent(targetId)}`, {
      method: "DELETE",
    });
    if (!resp.ok) return;
    const data = (await resp.json().catch(() => null)) as {
      activeSession?: StudioSessionRecord;
    } | null;
    if (data?.activeSession && data.activeSession.id !== loadedSessionIdRef.current) {
      loadedSessionIdRef.current = data.activeSession.id;
      activeAssistantIdRef.current = null;
      setMessages(
        Array.isArray(data.activeSession.messages)
          ? withTokenizedMessages(data.activeSession.messages)
          : []
      );
    } else if (targetId === studioState?.sessionId && data?.activeSession) {
      loadedSessionIdRef.current = data.activeSession.id;
      activeAssistantIdRef.current = null;
      setMessages(
        Array.isArray(data.activeSession.messages)
          ? withTokenizedMessages(data.activeSession.messages)
          : []
      );
    }
  };

  const handleApproval = async (approvalId: string, approved: boolean) => {
    await studioFetch(`/api/approvals/${encodeURIComponent(approvalId)}`, {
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
      <HeaderBar
        activeSlot={activeSlot}
        environments={environments}
        activeEnvId={activeEnvId}
        skillsCount={skills.length}
        showSettings={showSettings}
        permissionProfile={permissionProfile}
        onSwitchSlot={(slot) => void handleSwitchSlot(slot)}
        onActivateEnv={(envId) => void handleActivateEnv(envId)}
        onOpenEnvModal={openEnvModal}
        onOpenSkillsModal={openSkillsModal}
        onToggleSettings={() => setShowSettings((v) => !v)}
        onChangePermissionProfile={setPermissionProfile}
      />

      {authExpired && (
        <div className="studio-auth-banner" role="alert" data-testid="studio-auth-expired-banner">
          <span>Studio 服务已重启，请刷新页面重新连接</span>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => window.location.reload()}
          >
            刷新页面
          </button>
        </div>
      )}

      <main className="workspace-split">
        <ChatPane
          width={leftWidth}
          engines={engines}
          engine={engine}
          sessions={sessions}
          activeSessionId={activeSessionId}
          showSessionMenu={showSessionMenu}
          messages={messages}
          approvals={approvals}
          promptInput={promptInput}
          pickedElements={pickedElements}
          pendingAttachments={pendingAttachments}
          uploadingAttachment={uploadingAttachment}
          attachmentError={attachmentError}
          customModelMode={customModelMode}
          customModelInput={customModelInput}
          selectedModel={selectedModel}
          currentModelOptions={currentModelOptions}
          refreshingEngines={refreshingEngines}
          isRunning={isRunning}
          skills={skills}
          onEngineChange={handleEngineChange}
          onToggleSessionMenu={() => setShowSessionMenu((v) => !v)}
          onCloseSessionMenu={() => setShowSessionMenu(false)}
          onResetSession={() => void handleReset()}
          onSelectSession={(id) => void handleSelectSession(id)}
          onDeleteSession={(id) => void handleDeleteSession(id)}
          onPromptChange={setPromptInput}
          onRemovePickedElement={(idx) =>
            setPickedElements((prev) => prev.filter((_, i) => i !== idx))
          }
          onRemoveAttachment={(id) =>
            setPendingAttachments((prev) => prev.filter((a) => a.id !== id))
          }
          onUploadImages={(files) => void handleUploadImages(files)}
          onClearAttachmentError={() => setAttachmentError("")}
          onCustomModelInputChange={setCustomModelInput}
          onModelSelectChange={handleModelSelectChange}
          onRefreshEngines={() => void handleRefreshEngines()}
          onOpenSkillsModal={openSkillsModal}
          onOpenEnvModal={openEnvModal}
          onTogglePicker={() => void handleTogglePicker()}
          onReloadSlot={() => void handleReloadSlot()}
          onSend={() => void handleSend()}
          onStop={() => void handleStop()}
          onApproval={(id, ok) => void handleApproval(id, ok)}
        />

        <div
          className={`resizer ${dragging ? "dragging" : ""}`}
          role="separator"
          aria-orientation="vertical"
          aria-label="调整左右栏宽度"
          onMouseDown={() => setDragging(true)}
        />

        <PreviewPane
          activeSlot={activeSlot}
          activeSlotSnap={activeSlotSnap}
          activeDisplayPath={activeDisplayPath}
          studioReady={Boolean(studioState)}
          mountedSlots={mountedSlots}
          slotReloadNonce={slotReloadNonce}
          slotSrcOverride={slotSrcOverride}
          ideIframeSrc={ideIframeSrc}
          appIframeSrc={appIframeSrc}
          ideIframeRef={ideIframeRef}
          appIframeRef={appIframeRef}
          pickerActive={Boolean(pickerActiveBySlot[activeSlot])}
          onBackSlot={() => void handleBackSlot()}
          onReloadSlot={() => void handleReloadSlot()}
          onHomeSlot={handleHomeSlot}
          onNavigateUrl={handleNavigateUrl}
          onTogglePicker={() => void handleTogglePicker()}
        />
      </main>

      <EnvModal
        open={showEnvModal}
        environments={environments}
        activeEnvId={activeEnvId}
        draft={envDraft}
        error={envModalError}
        saving={envSaving}
        onClose={() => setShowEnvModal(false)}
        onChangeDraft={setEnvDraft}
        onClearError={() => setEnvModalError("")}
        onActivateEnv={(envId) => void handleActivateEnv(envId)}
        onDuplicateEnv={(env) => void handleDuplicateEnv(env)}
        onDeleteEnv={(envId) => void handleDeleteEnv(envId)}
        onSaveDraft={(activate) => void handleSaveEnvDraft(activate)}
      />

      <SkillsModal
        open={showSkillsModal}
        skills={skills}
        skillsDir={skillsDir}
        onClose={() => setShowSkillsModal(false)}
        onSkillsUpdated={setSkills}
      />

      <ConfirmModal
        open={Boolean(confirmState)}
        title={confirmState?.title || ""}
        description={confirmState?.description || ""}
        onConfirm={() => {
          confirmState?.onConfirm();
          setConfirmState(null);
        }}
        onCancel={() => setConfirmState(null)}
      />
    </div>
  );
}
