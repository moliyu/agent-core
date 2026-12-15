import React from "react";
import type {
  PermissionProfile,
  StudioEnvironment,
  StudioSlotId,
} from "../types";

export interface HeaderBarProps {
  activeSlot: StudioSlotId;
  environments: StudioEnvironment[];
  activeEnvId: string;
  skillsCount: number;
  showSettings: boolean;
  permissionProfile: PermissionProfile;
  onSwitchSlot: (slotId: StudioSlotId) => void;
  onActivateEnv: (envId: string) => void;
  onOpenEnvModal: () => void;
  onOpenSkillsModal: () => void;
  onToggleSettings: () => void;
  onChangePermissionProfile: (profile: PermissionProfile) => void;
}

export function HeaderBar({
  activeSlot,
  environments,
  activeEnvId,
  skillsCount,
  showSettings,
  permissionProfile,
  onSwitchSlot,
  onActivateEnv,
  onOpenEnvModal,
  onOpenSkillsModal,
  onToggleSettings,
  onChangePermissionProfile,
}: HeaderBarProps) {
  return (
    <>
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
            onClick={() => onSwitchSlot("ide")}
          >
            IDE 画布
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={activeSlot === "app"}
            className="radio-btn"
            onClick={() => onSwitchSlot("app")}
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
            onChange={(e) => onActivateEnv(e.target.value)}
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
            onClick={onOpenEnvModal}
          >
            管理环境
          </button>
          <button
            type="button"
            className="btn"
            data-testid="open-skills-btn"
            onClick={onOpenSkillsModal}
          >
            Skills{skillsCount > 0 ? ` (${skillsCount})` : ""}
          </button>
        </div>

        <div className="topbar-spacer" />

        <button
          type="button"
          className="btn"
          onClick={onToggleSettings}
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
              onChange={(e) => onChangePermissionProfile(e.target.value as PermissionProfile)}
            >
              <option value="workspace-write">默认模式</option>
              <option value="safe">只读安全模式</option>
              <option value="full-auto">自动执行</option>
            </select>
          </div>
        </div>
      )}
    </>
  );
}
