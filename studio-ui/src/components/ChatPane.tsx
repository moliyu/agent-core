import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  createImeCompositionGuard,
  isImeKeyEvent,
  type ImeCompositionGuard,
  type ImeKeyEventLike,
} from "../ime";
import {
  decideAutoScroll,
  formatToolDuration,
  groupTimelineBlocks,
  isNearBottom,
  resolveMessageBlocks,
  summarizeToolGroup,
} from "../../../src/studio/timeline";
import type {
  AgentEngineId,
  AgentProbeResult,
  AttachmentRef,
  ChatTurnMessage,
  EngineModelOption,
  PendingApprovalItem,
  PickedElementInfo,
  StudioSessionSummary,
  WorkspaceSkill,
} from "../types";

export const CUSTOM_MODEL_SENTINEL = "__custom__";

type BuiltinSlashId = "new" | "pick" | "skills" | "env" | "reload";

interface SlashCommandItem {
  id: string;
  command: string;
  description: string;
  kind: "skill" | "builtin";
  builtinId?: BuiltinSlashId;
  searchText: string;
}

const BUILTIN_SLASH_COMMANDS: Array<{
  id: BuiltinSlashId;
  command: string;
  description: string;
}> = [
  { id: "new", command: "/new", description: "开启新会话" },
  { id: "pick", command: "/pick", description: "开启右侧页面元素拾取" },
  { id: "skills", command: "/skills", description: "打开工作区 Skills 管理" },
  { id: "env", command: "/env", description: "打开环境管理" },
  { id: "reload", command: "/reload", description: "刷新右侧当前页面" },
];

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

export function formatPickedElementChipLabel(el: PickedElementInfo): string {
  const name = el.componentName || el.tagName || "element";
  if (el.nodeId) {
    return `@${name} (${el.nodeId})`;
  }
  if (el.text) {
    const shortText = el.text.length > 18 ? `${el.text.slice(0, 17)}…` : el.text;
    return `@${name} "${shortText}"`;
  }
  return `@${name}`;
}

export interface ChatComposerKeyDownContext {
  imeGuard: ImeCompositionGuard;
  showSlashMenu: boolean;
  slashItemCount: number;
  slashHighlightIdx: number;
  onHighlightChange: (updater: (idx: number) => number) => void;
  onDismissSlash: () => void;
  onPickSlash: (index: number) => void;
  onSend: () => void;
}

export function handleChatComposerKeyDown(
  e: ImeKeyEventLike & { shiftKey?: boolean; preventDefault: () => void },
  ctx: ChatComposerKeyDownContext
): void {
  if (ctx.imeGuard.isImeEvent(e)) {
    return;
  }
  if (ctx.showSlashMenu) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      ctx.onHighlightChange((idx) => (idx + 1) % ctx.slashItemCount);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      ctx.onHighlightChange((idx) => (idx - 1 + ctx.slashItemCount) % ctx.slashItemCount);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      ctx.onDismissSlash();
      return;
    }
    if ((e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) && ctx.slashItemCount > 0) {
      e.preventDefault();
      ctx.onPickSlash(ctx.slashHighlightIdx);
      return;
    }
  }
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    ctx.onSend();
  }
}

export interface ChatPaneProps {
  width: number;
  engines: AgentProbeResult[];
  engine: AgentEngineId;
  sessions: StudioSessionSummary[];
  activeSessionId: string;
  showSessionMenu: boolean;
  messages: ChatTurnMessage[];
  approvals: PendingApprovalItem[];
  promptInput: string;
  pickedElements: PickedElementInfo[];
  pendingAttachments: AttachmentRef[];
  uploadingAttachment: boolean;
  attachmentError: string;
  customModelMode: boolean;
  customModelInput: string;
  selectedModel: string;
  currentModelOptions: EngineModelOption[];
  refreshingEngines: boolean;
  isRunning: boolean;
  skills: WorkspaceSkill[];
  onEngineChange: (engineId: string) => void;
  onToggleSessionMenu: () => void;
  onCloseSessionMenu: () => void;
  onResetSession: () => void;
  onSelectSession: (sessionId: string) => void;
  onDeleteSession: (sessionId: string) => void;
  onPromptChange: (value: string) => void;
  onRemovePickedElement: (index: number) => void;
  onRemoveAttachment: (attachmentId: string) => void;
  onUploadImages: (files: File[]) => void;
  onClearAttachmentError: () => void;
  onCustomModelInputChange: (value: string) => void;
  onModelSelectChange: (value: string) => void;
  onRefreshEngines: () => void;
  onOpenSkillsModal: () => void;
  onOpenEnvModal: () => void;
  onTogglePicker: () => void;
  onReloadSlot: () => void;
  onSend: () => void;
  onStop: () => void;
  onApproval: (approvalId: string, approved: boolean) => void;
}

export function ChatPane({
  width,
  engines,
  engine,
  sessions,
  activeSessionId,
  showSessionMenu,
  messages,
  approvals,
  promptInput,
  pickedElements,
  pendingAttachments,
  uploadingAttachment,
  attachmentError,
  customModelMode,
  customModelInput,
  selectedModel,
  currentModelOptions,
  refreshingEngines,
  isRunning,
  skills,
  onEngineChange,
  onToggleSessionMenu,
  onCloseSessionMenu,
  onResetSession,
  onSelectSession,
  onDeleteSession,
  onPromptChange,
  onRemovePickedElement,
  onRemoveAttachment,
  onUploadImages,
  onClearAttachmentError,
  onCustomModelInputChange,
  onModelSelectChange,
  onRefreshEngines,
  onOpenSkillsModal,
  onOpenEnvModal,
  onTogglePicker,
  onReloadSlot,
  onSend,
  onStop,
  onApproval,
}: ChatPaneProps) {
  const sessionMenuRef = useRef<HTMLDivElement | null>(null);
  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  const isStickToBottomRef = useRef(true);
  const lastUserMsgIdRef = useRef<string | null>(null);
  const prevSessionIdRef = useRef<string>(activeSessionId);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const imeGuardRef = useRef<ImeCompositionGuard>(createImeCompositionGuard());
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [slashHighlightIdx, setSlashHighlightIdx] = useState(0);

  const slashMatch = useMemo(() => {
    if (promptInput.includes("\n")) return null;
    const m = promptInput.match(/^\/([^\s]*)$/);
    return m ? m[1].toLowerCase() : null;
  }, [promptInput]);

  const allSlashItems = useMemo<SlashCommandItem[]>(() => {
    const skillItems: SlashCommandItem[] = skills.map((s) => ({
      id: `skill:${s.id}`,
      command: `/${s.id}`,
      description: s.description || s.name || "工作区 Skill",
      kind: "skill",
      searchText: `${s.id} ${s.name} ${s.description}`.toLowerCase(),
    }));
    const builtinItems: SlashCommandItem[] = BUILTIN_SLASH_COMMANDS.map((b) => ({
      id: `builtin:${b.id}`,
      command: b.command,
      description: b.description,
      kind: "builtin",
      builtinId: b.id,
      searchText: `${b.id} ${b.command} ${b.description}`.toLowerCase(),
    }));
    return [...skillItems, ...builtinItems];
  }, [skills]);

  const filteredSlashItems = useMemo(() => {
    if (slashMatch === null) return [];
    if (!slashMatch) return allSlashItems;
    return allSlashItems.filter((item) => item.searchText.includes(slashMatch));
  }, [slashMatch, allSlashItems]);

  const showSlashMenu = slashMatch !== null && !slashDismissed && filteredSlashItems.length > 0;

  useEffect(() => {
    setSlashDismissed(false);
    setSlashHighlightIdx(0);
  }, [promptInput]);

  useEffect(() => {
    if (slashHighlightIdx >= filteredSlashItems.length) {
      setSlashHighlightIdx(0);
    }
  }, [filteredSlashItems.length, slashHighlightIdx]);

  const executeSlashItem = (item: SlashCommandItem) => {
    if (item.kind === "builtin") {
      onPromptChange("");
      setSlashDismissed(true);
      switch (item.builtinId) {
        case "new":
          onResetSession();
          break;
        case "pick":
          onTogglePicker();
          break;
        case "skills":
          onOpenSkillsModal();
          break;
        case "env":
          onOpenEnvModal();
          break;
        case "reload":
          onReloadSlot();
          break;
      }
      return;
    }
    onPromptChange(`${item.command} `);
    setSlashDismissed(true);
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        const pos = item.command.length + 1;
        el.setSelectionRange(pos, pos);
      }
    });
  };

  useEffect(() => {
    if (!showSessionMenu) return;
    const onKey = (e: KeyboardEvent) => {
      if (isImeKeyEvent(e)) return;
      if (e.key === "Escape") onCloseSessionMenu();
    };
    const onClickOutside = (e: MouseEvent) => {
      if (sessionMenuRef.current && !sessionMenuRef.current.contains(e.target as Node)) {
        onCloseSessionMenu();
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onClickOutside);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onClickOutside);
    };
  }, [showSessionMenu, onCloseSessionMenu]);

  const handleMessagesScroll = () => {
    const el = messagesContainerRef.current;
    if (!el) return;
    const nearBottom = isNearBottom({
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    });
    isStickToBottomRef.current = nearBottom;
    setShowScrollToBottom(!nearBottom);
  };

  const handleScrollToBottom = () => {
    isStickToBottomRef.current = true;
    setShowScrollToBottom(false);
    const el = messagesContainerRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  };

  useLayoutEffect(() => {
    const lastMsg = messages[messages.length - 1];
    const hasNewUserMessage = Boolean(
      lastMsg && lastMsg.role === "user" && lastMsg.id !== lastUserMsgIdRef.current
    );
    if (lastMsg && lastMsg.role === "user") {
      lastUserMsgIdRef.current = lastMsg.id;
    }
    const sessionChanged = prevSessionIdRef.current !== activeSessionId;
    if (sessionChanged) {
      prevSessionIdRef.current = activeSessionId;
      lastUserMsgIdRef.current = lastMsg && lastMsg.role === "user" ? lastMsg.id : null;
    }

    const decision = decideAutoScroll({
      isStickToBottom: isStickToBottomRef.current,
      hasNewUserMessage,
      sessionChanged,
    });
    isStickToBottomRef.current = decision.nextStickToBottom;
    setShowScrollToBottom(decision.showScrollToBottomButton);
    if (decision.shouldScrollToBottom && messagesContainerRef.current) {
      messagesContainerRef.current.scrollTop = messagesContainerRef.current.scrollHeight;
    }
  }, [messages, approvals, activeSessionId]);

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    const imageFiles: File[] = [];
    if (items) {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const f = item.getAsFile();
          if (f) imageFiles.push(f);
        }
      }
    }
    if (imageFiles.length === 0 && e.clipboardData?.files) {
      for (let i = 0; i < e.clipboardData.files.length; i++) {
        const f = e.clipboardData.files[i];
        if (f && f.type.startsWith("image/")) {
          imageFiles.push(f);
        }
      }
    }
    if (imageFiles.length > 0) {
      e.preventDefault();
      onUploadImages(imageFiles);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (fileList && fileList.length > 0) {
      onUploadImages(Array.from(fileList));
    }
    e.target.value = "";
  };

  const canSend = Boolean(promptInput.trim() || pendingAttachments.length > 0);

  return (
    <section className="chat-pane" style={{ width }}>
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
            onChange={(e) => onEngineChange(e.target.value)}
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
            onClick={onToggleSessionMenu}
          >
            历史{sessions.length > 0 ? ` (${sessions.length})` : ""}
          </button>
          <button
            type="button"
            className="btn chat-reset-btn"
            data-testid="new-session-btn"
            onClick={onResetSession}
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
                        onClick={() => onSelectSession(s.id)}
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
                          onDeleteSession(s.id);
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

      <div className="chat-messages-wrap">
        <div
          className="chat-messages"
          ref={messagesContainerRef}
          onScroll={handleMessagesScroll}
        >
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
                    onClick={() => onPromptChange(sample)}
                  >
                    {sample}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((msg) => {
            const timelineItems =
              msg.role === "assistant" ? groupTimelineBlocks(resolveMessageBlocks(msg)) : [];
            return (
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

                {msg.role === "user" && msg.pickedElements && msg.pickedElements.length > 0 && (
                  <div className="msg-picked-chips">
                    {msg.pickedElements.map((el, idx) => (
                      <span key={`${el.nodeId || el.selector}-${idx}`} className="picked-chip readonly">
                        {formatPickedElementChipLabel(el)}
                      </span>
                    ))}
                  </div>
                )}

                {msg.role === "user" && msg.attachments && msg.attachments.length > 0 && (
                  <div className="msg-attachments">
                    {msg.attachments.map((att) => (
                      <div key={att.id} className="attachment-chip readonly">
                        {att.url && (
                          <img
                            className="attachment-thumb"
                            src={att.url}
                            alt={att.name}
                            loading="lazy"
                          />
                        )}
                        <span className="attachment-name">{att.name}</span>
                      </div>
                    ))}
                  </div>
                )}

                {msg.role === "assistant" ? (
                  <>
                    {timelineItems.length > 0 && (
                      <div className="msg-timeline" data-testid="msg-timeline">
                        {timelineItems.map((item, idx) => {
                          if (item.type === "thinking") {
                            return (
                              <details
                                key={`thinking-${idx}`}
                                className="thinking-box"
                                data-testid="timeline-block-thinking"
                              >
                                <summary>思考过程</summary>
                                <div className="thinking-content">{item.text}</div>
                              </details>
                            );
                          }
                          if (item.type === "tool-group") {
                            const summary = summarizeToolGroup(item.tools);
                            const singleTool = item.tools.length === 1 ? item.tools[0] : null;
                            return (
                              <details
                                key={item.groupKey}
                                className={`tool-group tool-group-${summary.status}`}
                                data-testid="timeline-block-tool-group"
                                data-tool-count={item.tools.length}
                                data-tool-status={summary.status}
                              >
                                <summary className="tool-group-head">
                                  <span className="tool-group-left">
                                    <span className="tool-group-chevron" aria-hidden="true" />
                                    <span
                                      className={`tool-group-dot tool-group-dot-${summary.status}`}
                                      aria-hidden="true"
                                    />
                                    <span className="tool-group-title">{summary.title}</span>
                                  </span>
                                  {summary.statusText && (
                                    <span className={`tool-group-status tool-status-${summary.status}`}>
                                      {summary.statusText}
                                    </span>
                                  )}
                                </summary>
                                <div className="tool-group-body">
                                  {singleTool ? (
                                    <div
                                      className={`tool-group-single tool-card-${singleTool.status}`}
                                      data-testid="timeline-block-tool"
                                      data-tool-status={singleTool.status}
                                    >
                                      {singleTool.args !== undefined && (
                                        <div className="tool-detail">
                                          入参: {JSON.stringify(singleTool.args, null, 2)}
                                        </div>
                                      )}
                                      {singleTool.summary && (
                                        <div
                                          className={`tool-detail${singleTool.status === "error" ? " tool-detail-error" : ""}`}
                                        >
                                          返回: {singleTool.summary}
                                        </div>
                                      )}
                                      {singleTool.args === undefined && !singleTool.summary && (
                                        <div className="tool-detail tool-detail-empty">
                                          {singleTool.status === "running"
                                            ? "正在等待工具返回..."
                                            : "无详细输出"}
                                        </div>
                                      )}
                                    </div>
                                  ) : (
                                    <div className="tool-group-list">
                                      {item.tools.map((tool, toolIdx) => (
                                        <details
                                          key={tool.callId || `tool-${toolIdx}`}
                                          className={`tool-card tool-card-${tool.status}`}
                                          data-testid="timeline-block-tool"
                                          data-tool-status={tool.status}
                                        >
                                          <summary className="tool-card-head">
                                            <span className="tool-card-left">
                                              <span
                                                className={`tool-group-dot tool-group-dot-${tool.status}`}
                                                aria-hidden="true"
                                              />
                                              <span className="tool-name">{tool.toolName}</span>
                                            </span>
                                            <span className={`tool-status-${tool.status}`}>
                                              {tool.status === "running"
                                                ? "执行中..."
                                                : tool.status === "ok"
                                                  ? `成功${tool.durationMs !== undefined ? ` (${formatToolDuration(tool.durationMs)})` : ""}`
                                                  : "失败"}
                                            </span>
                                          </summary>
                                          {tool.args !== undefined && (
                                            <div className="tool-detail">
                                              入参: {JSON.stringify(tool.args, null, 2)}
                                            </div>
                                          )}
                                          {tool.summary && (
                                            <div
                                              className={`tool-detail${tool.status === "error" ? " tool-detail-error" : ""}`}
                                            >
                                              返回: {tool.summary}
                                            </div>
                                          )}
                                        </details>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              </details>
                            );
                          }
                          return (
                            <div
                              key={`text-${idx}`}
                              className="msg-text"
                              data-testid="timeline-block-text"
                            >
                              {item.text}
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {msg.status === "streaming" && timelineItems.length === 0 && (
                      <div className="composer-hint">正在处理中...</div>
                    )}
                  </>
                ) : (
                  msg.text && <div className="msg-text">{msg.text}</div>
                )}
              </div>
            );
          })}

          {approvals.map((apr) => (
            <div key={apr.approvalId} className="approval-card" role="alert">
              <div className="approval-title">{apr.title}</div>
              <div className="approval-summary">{apr.targetSummary}</div>
              <div className="approval-actions">
                <button
                  type="button"
                  className="btn"
                  onClick={() => onApproval(apr.approvalId, false)}
                >
                  拒绝
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => onApproval(apr.approvalId, true)}
                >
                  确认执行
                </button>
              </div>
            </div>
          ))}
        </div>

        {showScrollToBottom && (
          <button
            type="button"
            className="btn scroll-to-bottom-btn"
            data-testid="scroll-to-bottom-btn"
            aria-label="回到底部"
            onClick={handleScrollToBottom}
          >
            ↓ 回到底部
          </button>
        )}
      </div>

      <div className="chat-composer">
        {(pickedElements.length > 0 || pendingAttachments.length > 0) && (
          <div className="composer-chips-stack">
            {pickedElements.length > 0 && (
              <div className="composer-chips-row" data-testid="picked-elements-bar">
                {pickedElements.map((el, idx) => (
                  <span
                    key={`${el.nodeId || el.selector}-${el.pickedAt || idx}`}
                    className="picked-chip"
                    data-testid="picked-element-chip"
                  >
                    <span className="picked-chip-label">{formatPickedElementChipLabel(el)}</span>
                    <button
                      type="button"
                      className="chip-remove-btn"
                      data-testid="picked-chip-remove"
                      aria-label={`移除元素引用 ${formatPickedElementChipLabel(el)}`}
                      onClick={() => onRemovePickedElement(idx)}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}

            {pendingAttachments.length > 0 && (
              <div className="composer-chips-row" data-testid="attachments-bar">
                {pendingAttachments.map((att) => (
                  <span
                    key={att.id}
                    className="attachment-chip"
                    data-testid="attachment-chip"
                  >
                    {att.url && (
                      <img
                        className="attachment-thumb"
                        src={att.url}
                        alt={att.name}
                      />
                    )}
                    <span className="attachment-name">{att.name}</span>
                    <button
                      type="button"
                      className="chip-remove-btn"
                      data-testid="attachment-chip-remove"
                      aria-label={`移除图片附件 ${att.name}`}
                      onClick={() => onRemoveAttachment(att.id)}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {attachmentError && (
          <div className="form-error composer-attach-error" role="alert">
            <span>{attachmentError}</span>
            <button
              type="button"
              className="chip-remove-btn"
              aria-label="关闭提示"
              onClick={onClearAttachmentError}
            >
              ×
            </button>
          </div>
        )}

        {showSlashMenu && (
          <div
            className="slash-menu"
            role="listbox"
            aria-label="Slash 命令补全"
            data-testid="slash-command-menu"
          >
            {filteredSlashItems.map((item, idx) => {
              const isHighlighted = idx === slashHighlightIdx;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={isHighlighted}
                  className={`slash-menu-item ${isHighlighted ? "highlighted" : ""}`}
                  data-testid="slash-command-item"
                  data-command={item.command}
                  onMouseEnter={() => setSlashHighlightIdx(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    executeSlashItem(item);
                  }}
                >
                  <span className="slash-item-left">
                    <span className="slash-item-cmd">{item.command}</span>
                    {item.kind === "skill" && (
                      <span className="slash-skill-tag">Skill</span>
                    )}
                  </span>
                  <span className="slash-item-desc">{item.description}</span>
                </button>
              );
            })}
          </div>
        )}

        <textarea
          ref={textareaRef}
          className="composer-input"
          data-testid="chat-composer-input"
          placeholder="描述你想做的页面或调整，输入 / 唤起命令与 Skills，支持粘贴截图..."
          value={promptInput}
          onChange={(e) => onPromptChange(e.target.value)}
          onPaste={handlePaste}
          onCompositionStart={() => imeGuardRef.current.onCompositionStart()}
          onCompositionEnd={() => imeGuardRef.current.onCompositionEnd()}
          onBlur={() => imeGuardRef.current.reset()}
          onKeyDown={(e) =>
            handleChatComposerKeyDown(e, {
              imeGuard: imeGuardRef.current,
              showSlashMenu,
              slashItemCount: filteredSlashItems.length,
              slashHighlightIdx,
              onHighlightChange: setSlashHighlightIdx,
              onDismissSlash: () => setSlashDismissed(true),
              onPickSlash: (idx) => {
                const picked = filteredSlashItems[idx] || filteredSlashItems[0];
                if (picked) executeSlashItem(picked);
              },
              onSend,
            })
          }
        />

        {customModelMode && (
          <input
            aria-label="自定义模型 ID"
            data-testid="custom-model-input"
            className="input custom-model-input"
            placeholder="输入自定义模型 ID"
            value={customModelInput}
            disabled={isRunning}
            onChange={(e) => onCustomModelInputChange(e.target.value)}
          />
        )}

        <div className="composer-actions">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            className="visually-hidden"
            data-testid="chat-attach-image-input"
            onChange={handleFileChange}
          />
          <button
            type="button"
            className="btn composer-attach-btn"
            data-testid="chat-attach-image-btn"
            aria-label="上传图片附件"
            title="上传图片附件"
            disabled={isRunning || uploadingAttachment}
            onClick={() => fileInputRef.current?.click()}
          >
            {uploadingAttachment ? (
              "..."
            ) : (
              <svg
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                aria-hidden="true"
              >
                <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
                <circle cx="5.5" cy="6" r="1.1" />
                <path d="M2.5 11.5l3.2-3 2.5 2.2 2.1-2 3.2 2.8" />
              </svg>
            )}
          </button>

          <select
            aria-label="选择模型"
            data-testid="model-select"
            className="select composer-model-select"
            value={customModelMode ? CUSTOM_MODEL_SENTINEL : selectedModel}
            disabled={isRunning}
            onChange={(e) => onModelSelectChange(e.target.value)}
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
            onClick={onRefreshEngines}
          >
            {refreshingEngines ? "..." : "↻"}
          </button>

          {isRunning ? (
            <button
              type="button"
              className="btn btn-danger composer-submit-btn"
              onClick={onStop}
            >
              停止
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary composer-submit-btn"
              data-testid="send-btn"
              disabled={!canSend || uploadingAttachment}
              onClick={onSend}
            >
              发送
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
