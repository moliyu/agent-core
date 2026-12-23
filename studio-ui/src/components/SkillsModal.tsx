import React, { useEffect, useRef, useState } from "react";
import { isImeKeyEvent } from "../ime";
import { studioFetch } from "../studioAuth";
import type { WorkspaceSkill } from "../types";

export interface SkillsModalProps {
  open: boolean;
  skills: WorkspaceSkill[];
  skillsDir: string;
  onClose: () => void;
  onSkillsUpdated: (skills: WorkspaceSkill[]) => void;
}

type ModalMode = "edit" | "create" | "import";

const DEFAULT_SKILL_BODY = `# 使用说明

当用户触发此 Skill 时，请按以下步骤执行：
1. 检查当前页面或上下文状态
2. 按团队规范完成目标操作并回报结果
`;

const IGNORED_UPLOAD_SEGMENTS = new Set([".git", "node_modules", ".DS_Store"]);

export function SkillsModal({
  open,
  skills,
  skillsDir,
  onClose,
  onSkillsUpdated,
}: SkillsModalProps) {
  const [mode, setMode] = useState<ModalMode>("edit");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editorContent, setEditorContent] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // 新建表单
  const [newId, setNewId] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newBody, setNewBody] = useState(DEFAULT_SKILL_BODY);

  // 导入表单
  const [importPath, setImportPath] = useState("");
  const [importOverwrite, setImportOverwrite] = useState(false);
  const [importSkillId, setImportSkillId] = useState("");

  const singleFileInputRef = useRef<HTMLInputElement | null>(null);
  const dirFileInputRef = useRef<HTMLInputElement | null>(null);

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

  useEffect(() => {
    if (!open) return;
    setError("");
    setNotice("");
    if (skills.length > 0) {
      const current = skills.find((s) => s.id === selectedId) || skills[0];
      setSelectedId(current.id);
      setEditorContent(current.content);
      setMode("edit");
    } else {
      setSelectedId(null);
      setEditorContent("");
      setMode("create");
    }
  }, [open]);

  if (!open) return null;

  const selectedSkill = skills.find((s) => s.id === selectedId) || null;
  const isSkillBuiltin = (skill: WorkspaceSkill) =>
    skill.source === "builtin" || Boolean(skill.readonly);
  const isSelectedBuiltin = selectedSkill ? isSkillBuiltin(selectedSkill) : false;

  const selectSkill = (skill: WorkspaceSkill) => {
    setError("");
    setNotice("");
    setSelectedId(skill.id);
    setEditorContent(skill.content);
    setMode("edit");
  };

  const handleSaveEdit = async () => {
    if (!selectedSkill || busy) return;
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const resp = await studioFetch(`/api/skills/${encodeURIComponent(selectedSkill.id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: editorContent }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setError(data.error || "保存失败");
        return;
      }
      if (Array.isArray(data.skills)) {
        onSkillsUpdated(data.skills);
      }
      setNotice(`已保存 /${selectedSkill.id}`);
    } catch (err: any) {
      setError(err?.message || "保存失败");
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = async () => {
    const id = newId.trim();
    if (!id) {
      setError("请填写 Skill 标识（例如 my-oasis-rule）");
      return;
    }
    if (busy) return;
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const resp = await studioFetch("/api/skills", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id,
          name: id,
          description: newDesc.trim(),
          body: newBody,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setError(data.error || "创建失败");
        return;
      }
      const nextList: WorkspaceSkill[] = Array.isArray(data.skills) ? data.skills : skills;
      onSkillsUpdated(nextList);
      const created: WorkspaceSkill | undefined = data.skill;
      setNewId("");
      setNewDesc("");
      setNewBody(DEFAULT_SKILL_BODY);
      if (created) {
        setSelectedId(created.id);
        setEditorContent(created.content);
        setMode("edit");
        setNotice(`已创建 Skill /${created.id}`);
      }
    } catch (err: any) {
      setError(err?.message || "创建失败");
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (busy) return;
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const resp = await studioFetch(`/api/skills/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setError(data.error || "删除失败");
        return;
      }
      const nextList: WorkspaceSkill[] = Array.isArray(data.skills) ? data.skills : [];
      onSkillsUpdated(nextList);
      if (selectedId === id) {
        const next = nextList[0] || null;
        if (next) {
          setSelectedId(next.id);
          setEditorContent(next.content);
          setMode("edit");
        } else {
          setSelectedId(null);
          setEditorContent("");
          setMode("create");
        }
      }
      setNotice(`已删除 /${id}`);
    } catch (err: any) {
      setError(err?.message || "删除失败");
    } finally {
      setBusy(false);
    }
  };

  const handleImportPath = async () => {
    const src = importPath.trim();
    if (!src) {
      setError("请输入本地目录路径");
      return;
    }
    if (busy) return;
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const resp = await studioFetch("/api/skills/import-path", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourcePath: src,
          overwrite: importOverwrite,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setError(data.error || "导入失败");
        return;
      }
      const nextList: WorkspaceSkill[] = Array.isArray(data.skills) ? data.skills : skills;
      onSkillsUpdated(nextList);
      const imported: string[] = Array.isArray(data.imported) ? data.imported : [];
      const skipped: string[] = Array.isArray(data.skipped) ? data.skipped : [];
      const parts: string[] = [];
      if (imported.length > 0) parts.push(`已导入 ${imported.length} 个（${imported.join(", ")}）`);
      if (skipped.length > 0) parts.push(`跳过 ${skipped.length} 个（${skipped.join(", ")}）`);
      setNotice(parts.join("；") || "导入完成");
      if (imported.length > 0) {
        const first = nextList.find((s) => s.id === imported[0]);
        if (first) {
          setSelectedId(first.id);
          setEditorContent(first.content);
        }
      }
    } catch (err: any) {
      setError(err?.message || "导入失败");
    } finally {
      setBusy(false);
    }
  };

  const handleUploadFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0 || busy) return;
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const payloadFiles: Array<{ relativePath: string; content: string }> = [];
      for (const file of Array.from(fileList)) {
        const rawRel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
        const segments = rawRel.replace(/\\/g, "/").split("/");
        if (segments.some((seg) => IGNORED_UPLOAD_SEGMENTS.has(seg))) continue;
        const content = await file.text();
        payloadFiles.push({ relativePath: rawRel, content });
      }
      if (payloadFiles.length === 0) {
        setError("未读取到有效文件");
        return;
      }
      const resp = await studioFetch("/api/skills/import-files", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          skillId: importSkillId.trim() || undefined,
          files: payloadFiles,
          overwrite: importOverwrite,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setError(data.error || "上传导入失败");
        return;
      }
      const nextList: WorkspaceSkill[] = Array.isArray(data.skills) ? data.skills : skills;
      onSkillsUpdated(nextList);
      const imported: string[] = Array.isArray(data.imported) ? data.imported : [];
      const skipped: string[] = Array.isArray(data.skipped) ? data.skipped : [];
      const parts: string[] = [];
      if (imported.length > 0) parts.push(`已导入 ${imported.length} 个（${imported.join(", ")}）`);
      if (skipped.length > 0) parts.push(`跳过 ${skipped.length} 个（${skipped.join(", ")}）`);
      setNotice(parts.join("；") || "导入完成");
      setImportSkillId("");
      if (imported.length > 0) {
        const first = nextList.find((s) => s.id === imported[0]);
        if (first) {
          setSelectedId(first.id);
          setEditorContent(first.content);
        }
      }
    } catch (err: any) {
      setError(err?.message || "上传导入失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="modal-dialog skills-modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="skills-modal-title"
        data-testid="skills-modal"
      >
        <div className="modal-header">
          <div className="skills-modal-heading">
            <h2 id="skills-modal-title" className="modal-title">
              工作区 Skills 管理
            </h2>
            {skillsDir && <span className="skills-dir-hint">{skillsDir}</span>}
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            关闭
          </button>
        </div>

        <div className="env-modal-body skills-modal-body">
          <aside className="env-list-pane skills-list-pane">
            <div className="skills-sidebar-actions">
              <button
                type="button"
                className={`btn ${mode === "create" ? "btn-primary" : ""}`}
                data-testid="skill-new-btn"
                onClick={() => {
                  setError("");
                  setNotice("");
                  setMode("create");
                }}
              >
                + 新建 Skill
              </button>
              <button
                type="button"
                className={`btn ${mode === "import" ? "btn-primary" : ""}`}
                data-testid="skill-import-btn"
                onClick={() => {
                  setError("");
                  setNotice("");
                  setMode("import");
                }}
              >
                导入
              </button>
            </div>

            <div className="env-list-items" data-testid="skills-list">
              {skills.length === 0 ? (
                <div className="skills-empty-hint">
                  当前工作区暂无 Skill，点击上方新建或从已有项目导入。
                </div>
              ) : (
                skills.map((skill) => {
                  const isSelected = mode === "edit" && selectedId === skill.id;
                  const isBuiltin = isSkillBuiltin(skill);
                  return (
                    <div
                      key={skill.id}
                      className={`env-list-item ${isSelected ? "selected" : ""}`}
                      data-testid="skill-list-item"
                      data-skill-id={skill.id}
                      data-skill-source={skill.source}
                      onClick={() => selectSkill(skill)}
                    >
                      <div className="env-item-top">
                        <span className="env-item-name">/{skill.id}</span>
                        <span className="skill-item-badges">
                          {isBuiltin && (
                            <span
                              className="skill-builtin-badge"
                              data-testid="skill-builtin-badge"
                            >
                              内置
                            </span>
                          )}
                          {skill.extraFileCount > 0 && (
                            <span className="skill-extra-badge">+{skill.extraFileCount} 文件</span>
                          )}
                        </span>
                      </div>
                      {skill.description && (
                        <div className="skill-item-desc">{skill.description}</div>
                      )}
                      {!isBuiltin && (
                        <div className="env-item-actions">
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            data-testid="skill-delete-btn"
                            disabled={busy}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDelete(skill.id);
                            }}
                          >
                            删除
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </aside>

          <div className="env-form-pane skills-editor-pane">
            {error && (
              <div className="form-error" role="alert" data-testid="skills-modal-error">
                {error}
              </div>
            )}
            {notice && (
              <div className="form-success" role="status" data-testid="skills-modal-notice">
                {notice}
              </div>
            )}

            {mode === "edit" && selectedSkill && (
              <>
                <div className="skills-pane-header">
                  <div className="skills-pane-title-group">
                    <span className="skills-pane-title">/{selectedSkill.id}</span>
                    {isSelectedBuiltin && (
                      <span
                        className="skill-builtin-badge"
                        data-testid="skill-detail-builtin-badge"
                      >
                        内置
                      </span>
                    )}
                  </div>
                  <span className="skills-pane-sub">SKILL.md</span>
                </div>
                {isSelectedBuiltin && (
                  <div
                    className="skill-readonly-notice"
                    data-testid="skill-readonly-notice"
                    role="note"
                  >
                    内置技能随版本自动同步，只读
                  </div>
                )}
                <textarea
                  className={`skills-code-editor ${isSelectedBuiltin ? "readonly" : ""}`}
                  data-testid="skill-content-editor"
                  aria-label={isSelectedBuiltin ? "查看内置 SKILL.md 内容（只读）" : "编辑 SKILL.md 内容"}
                  readOnly={isSelectedBuiltin}
                  value={editorContent}
                  onChange={(e) => {
                    if (!isSelectedBuiltin) setEditorContent(e.target.value);
                  }}
                />
                {!isSelectedBuiltin && (
                  <div className="skills-inline-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      data-testid="skill-save-btn"
                      disabled={busy}
                      onClick={() => void handleSaveEdit()}
                    >
                      {busy ? "保存中..." : "保存修改"}
                    </button>
                  </div>
                )}
              </>
            )}

            {mode === "create" && (
              <>
                <div className="skills-pane-header">
                  <span className="skills-pane-title">新建工作区 Skill</span>
                </div>
                <div className="form-field">
                  <label htmlFor="skill-create-id">Skill 标识（英文目录名，将作为 /命令名）</label>
                  <input
                    id="skill-create-id"
                    data-testid="skill-create-id"
                    className="input"
                    placeholder="例如：my-oasis-rule"
                    value={newId}
                    onChange={(e) => setNewId(e.target.value)}
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="skill-create-desc">简介（显示在 / 命令菜单中）</label>
                  <input
                    id="skill-create-desc"
                    data-testid="skill-create-desc"
                    className="input"
                    placeholder="例如：检查当前 Oasis 页面的按钮与布局规范"
                    value={newDesc}
                    onChange={(e) => setNewDesc(e.target.value)}
                  />
                </div>
                <div className="form-field skills-body-field">
                  <label htmlFor="skill-create-body">SKILL.md 正文</label>
                  <textarea
                    id="skill-create-body"
                    data-testid="skill-create-body"
                    className="skills-code-editor"
                    value={newBody}
                    onChange={(e) => setNewBody(e.target.value)}
                  />
                </div>
                <div className="skills-inline-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    data-testid="skill-create-submit"
                    disabled={busy}
                    onClick={() => void handleCreate()}
                  >
                    {busy ? "创建中..." : "创建 Skill"}
                  </button>
                </div>
              </>
            )}

            {mode === "import" && (
              <div className="skills-import-stack">
                <div className="skills-import-card">
                  <div className="skills-pane-title">方式 1：本地路径导入</div>
                  <div className="skills-import-hint">
                    支持单个 Skill 目录，或包含多个 Skill 的父目录（如老项目的 .agents/skills）。
                  </div>
                  <div className="form-field">
                    <label htmlFor="skill-import-path-input">本地路径</label>
                    <input
                      id="skill-import-path-input"
                      data-testid="skill-import-path-input"
                      className="input"
                      placeholder="例如：~/work/old-proj/.agents/skills"
                      value={importPath}
                      onChange={(e) => setImportPath(e.target.value)}
                    />
                  </div>
                  <label className="skills-checkbox-row">
                    <input
                      type="checkbox"
                      data-testid="skill-import-overwrite"
                      checked={importOverwrite}
                      onChange={(e) => setImportOverwrite(e.target.checked)}
                    />
                    <span>覆盖同名 Skill</span>
                  </label>
                  <div className="skills-inline-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      data-testid="skill-import-path-submit"
                      disabled={busy}
                      onClick={() => void handleImportPath()}
                    >
                      {busy ? "导入中..." : "从本地路径导入"}
                    </button>
                  </div>
                </div>

                <div className="skills-import-card">
                  <div className="skills-pane-title">方式 2：上传文件 / 文件夹</div>
                  <div className="skills-import-hint">
                    选择单个 SKILL.md 文件，或直接选择包含 SKILL.md 与附属脚本的整个目录。
                  </div>
                  <div className="form-field">
                    <label htmlFor="skill-import-file-id">
                      Skill 标识（可选，仅上传单个 SKILL.md 时覆盖自动识别名）
                    </label>
                    <input
                      id="skill-import-file-id"
                      data-testid="skill-import-file-id"
                      className="input"
                      placeholder="留空则自动从目录名或 frontmatter name 识别"
                      value={importSkillId}
                      onChange={(e) => setImportSkillId(e.target.value)}
                    />
                  </div>
                  <input
                    ref={singleFileInputRef}
                    type="file"
                    accept=".md,text/markdown"
                    className="visually-hidden"
                    data-testid="skill-upload-file-input"
                    onChange={(e) => {
                      void handleUploadFiles(e.target.files);
                      e.target.value = "";
                    }}
                  />
                  <input
                    ref={dirFileInputRef}
                    type="file"
                    multiple
                    {...({ webkitdirectory: "" } as React.InputHTMLAttributes<HTMLInputElement>)}
                    className="visually-hidden"
                    data-testid="skill-upload-dir-input"
                    onChange={(e) => {
                      void handleUploadFiles(e.target.files);
                      e.target.value = "";
                    }}
                  />
                  <div className="skills-upload-btns">
                    <button
                      type="button"
                      className="btn"
                      data-testid="skill-upload-file-btn"
                      disabled={busy}
                      onClick={() => singleFileInputRef.current?.click()}
                    >
                      选择 SKILL.md
                    </button>
                    <button
                      type="button"
                      className="btn"
                      data-testid="skill-upload-dir-btn"
                      disabled={busy}
                      onClick={() => dirFileInputRef.current?.click()}
                    >
                      选择 Skill 文件夹
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            完成
          </button>
        </div>
      </div>
    </div>
  );
}
