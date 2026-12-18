import React, { useEffect } from "react";
import { isImeKeyEvent } from "../ime";
import type { EnvFormDraft, StudioEnvironment } from "../types";

export interface EnvModalProps {
  open: boolean;
  environments: StudioEnvironment[];
  activeEnvId: string;
  draft: EnvFormDraft;
  error: string;
  saving: boolean;
  onClose: () => void;
  onChangeDraft: React.Dispatch<React.SetStateAction<EnvFormDraft>>;
  onClearError: () => void;
  onActivateEnv: (envId: string) => void;
  onDuplicateEnv: (env: StudioEnvironment) => void;
  onDeleteEnv: (envId: string) => void;
  onSaveDraft: (activateAfterSave: boolean) => void;
}

export function EnvModal({
  open,
  environments,
  activeEnvId,
  draft,
  error,
  saving,
  onClose,
  onChangeDraft,
  onClearError,
  onActivateEnv,
  onDuplicateEnv,
  onDeleteEnv,
  onSaveDraft,
}: EnvModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (isImeKeyEvent(e)) return;
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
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
          <button type="button" className="btn btn-sm" onClick={onClose}>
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
                onClearError();
                onChangeDraft({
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
                const isSelected = draft.id === env.id;
                return (
                  <div
                    key={env.id}
                    className={`env-list-item ${isSelected ? "selected" : ""}`}
                    onClick={() => {
                      onClearError();
                      onChangeDraft({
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
                            onActivateEnv(env.id);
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
                          onDuplicateEnv(env);
                        }}
                      >
                        复制
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteEnv(env.id);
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
            {error && <div className="form-error">{error}</div>}

            <div className="form-field">
              <label htmlFor="env-name-input">环境名称</label>
              <input
                id="env-name-input"
                data-testid="env-name-input"
                className="input"
                placeholder="例如：本地开发 / 测试环境 / 生产只读"
                value={draft.name}
                onChange={(e) =>
                  onChangeDraft((d) => ({ ...d, name: e.target.value }))
                }
              />
            </div>

            <div className="form-field">
              <label htmlFor="env-ide-url-input">IDE URL</label>
              <input
                id="env-ide-url-input"
                data-testid="env-ide-url-input"
                className="input"
                placeholder="http://127.0.0.1:5173 或 https://your-oasis-ide-host"
                value={draft.ideUrl}
                onChange={(e) =>
                  onChangeDraft((d) => ({ ...d, ideUrl: e.target.value }))
                }
              />
            </div>

            <div className="form-field">
              <label htmlFor="env-app-url-input">业务/管理端入口</label>
              <input
                id="env-app-url-input"
                data-testid="env-app-url-input"
                className="input"
                placeholder="可填写 1.0 管理端 /admin 或 2.0 业务 /app?ac=xxx，如 https://your-oasis-host/admin"
                value={draft.appUrl}
                onChange={(e) =>
                  onChangeDraft((d) => ({ ...d, appUrl: e.target.value }))
                }
              />
            </div>

            <div className="form-field">
              <label htmlFor="env-desc-input">备注（可选）</label>
              <input
                id="env-desc-input"
                data-testid="env-desc-input"
                className="input"
                placeholder="例如：联调专用"
                value={draft.description}
                onChange={(e) =>
                  onChangeDraft((d) => ({ ...d, description: e.target.value }))
                }
              />
            </div>
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn"
            disabled={saving}
            data-testid="env-save-btn"
            onClick={() => onSaveDraft(false)}
          >
            仅保存
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={saving}
            data-testid="env-save-activate-btn"
            onClick={() => onSaveDraft(true)}
          >
            保存并激活
          </button>
        </div>
      </div>
    </div>
  );
}
