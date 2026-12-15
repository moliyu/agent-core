import React, { useEffect, useRef } from "react";
import type {
  AgentEngineId,
  AgentProbeResult,
  AttachmentRef,
  ChatTurnMessage,
  EngineModelOption,
  PendingApprovalItem,
  PickedElementInfo,
  StudioSessionSummary,
} from "../types";

export const CUSTOM_MODEL_SENTINEL = "__custom__";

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
  onSend,
  onStop,
  onApproval,
}: ChatPaneProps) {
  const sessionMenuRef = useRef<HTMLDivElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!showSessionMenu) return;
    const onKey = (e: KeyboardEvent) => {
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

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, approvals]);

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
                  onClick={() => onPromptChange(sample)}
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
                    {t.summary && <div className="tool-detail">返回: {t.summary}</div>}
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

        <div ref={messagesEndRef} />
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

        <textarea
          className="composer-input"
          placeholder="描述你想做的页面或调整，支持粘贴截图，按 Enter 发送（Shift+Enter 换行）..."
          value={promptInput}
          onChange={(e) => onPromptChange(e.target.value)}
          onPaste={handlePaste}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              onSend();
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
