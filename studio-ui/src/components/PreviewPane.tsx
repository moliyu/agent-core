import React, { useEffect, useRef, useState } from "react";
import {
  createImeCompositionGuard,
  type ImeCompositionGuard,
  type ImeKeyEventLike,
} from "../ime";
import type { StudioSlotId, StudioSlotSnapshot } from "../types";

export interface PreviewUrlKeyDownContext {
  imeGuard: ImeCompositionGuard;
  onSubmit: () => void;
  onCancel: () => void;
}

export function handlePreviewUrlKeyDown(
  e: ImeKeyEventLike & { preventDefault: () => void },
  ctx: PreviewUrlKeyDownContext
): void {
  if (ctx.imeGuard.isImeEvent(e)) {
    return;
  }
  if (e.key === "Enter") {
    e.preventDefault();
    ctx.onSubmit();
  } else if (e.key === "Escape") {
    e.preventDefault();
    ctx.onCancel();
  }
}

export interface PreviewPaneProps {
  activeSlot: StudioSlotId;
  activeSlotSnap?: StudioSlotSnapshot;
  activeDisplayPath: string;
  studioReady: boolean;
  mountedSlots: Record<StudioSlotId, boolean>;
  slotReloadNonce: Record<StudioSlotId, number>;
  slotSrcOverride: Record<StudioSlotId, string | null>;
  ideIframeSrc: string;
  appIframeSrc: string;
  ideIframeRef: React.RefObject<HTMLIFrameElement | null>;
  appIframeRef: React.RefObject<HTMLIFrameElement | null>;
  pickerActive: boolean;
  onBackSlot: () => void;
  onReloadSlot: () => void;
  onHomeSlot: () => void;
  onNavigateUrl: (rawInput: string) => Promise<string | void>;
  onTogglePicker: () => void;
}

export function PreviewPane({
  activeSlot,
  activeSlotSnap,
  activeDisplayPath,
  studioReady,
  mountedSlots,
  slotReloadNonce,
  slotSrcOverride,
  ideIframeSrc,
  appIframeSrc,
  ideIframeRef,
  appIframeRef,
  pickerActive,
  onBackSlot,
  onReloadSlot,
  onHomeSlot,
  onNavigateUrl,
  onTogglePicker,
}: PreviewPaneProps) {
  const [urlInputValue, setUrlInputValue] = useState(activeDisplayPath);
  const [urlInputFocused, setUrlInputFocused] = useState(false);
  const skipBlurResetRef = useRef(false);
  const imeGuardRef = useRef<ImeCompositionGuard>(createImeCompositionGuard());

  useEffect(() => {
    if (!urlInputFocused) {
      setUrlInputValue(activeDisplayPath);
    }
  }, [activeDisplayPath, activeSlot, urlInputFocused]);

  return (
    <section className="preview-pane">
      <div className="preview-bar">
        <div className="preview-nav-btns">
          <button
            type="button"
            className="btn preview-nav-btn"
            title="后退"
            aria-label="后退"
            data-testid="preview-back-btn"
            onClick={onBackSlot}
          >
            ←
          </button>
          <button
            type="button"
            className="btn preview-nav-btn"
            title="刷新"
            aria-label="刷新"
            data-testid="preview-reload-btn"
            onClick={onReloadSlot}
          >
            ↻
          </button>
          <button
            type="button"
            className="btn preview-nav-btn"
            title="回到入口"
            aria-label="回到入口"
            data-testid="preview-home-btn"
            onClick={onHomeSlot}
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
            imeGuardRef.current.reset();
            setUrlInputFocused(false);
            if (skipBlurResetRef.current) {
              skipBlurResetRef.current = false;
            } else {
              setUrlInputValue(activeDisplayPath);
            }
          }}
          onChange={(e) => setUrlInputValue(e.target.value)}
          onCompositionStart={() => imeGuardRef.current.onCompositionStart()}
          onCompositionEnd={() => imeGuardRef.current.onCompositionEnd()}
          onKeyDown={(e) => {
            const inputEl = e.currentTarget;
            handlePreviewUrlKeyDown(e, {
              imeGuard: imeGuardRef.current,
              onSubmit: () => {
                skipBlurResetRef.current = true;
                setUrlInputFocused(false);
                void onNavigateUrl(urlInputValue).then((nextUrl) => {
                  if (typeof nextUrl === "string" && nextUrl) {
                    setUrlInputValue(nextUrl);
                  }
                });
                inputEl.blur();
              },
              onCancel: () => {
                setUrlInputFocused(false);
                setUrlInputValue(activeDisplayPath);
                inputEl.blur();
              },
            });
          }}
        />

        <button
          type="button"
          className={`btn preview-picker-btn ${pickerActive ? "active" : ""}`}
          data-testid="preview-picker-btn"
          title="拾取页面元素"
          aria-label="拾取页面元素"
          aria-pressed={pickerActive}
          disabled={!activeSlotSnap?.connected}
          onClick={onTogglePicker}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            aria-hidden="true"
          >
            <circle cx="8" cy="8" r="4.5" />
            <line x1="8" y1="1.5" x2="8" y2="4" />
            <line x1="8" y1="12" x2="8" y2="14.5" />
            <line x1="1.5" y1="8" x2="4" y2="8" />
            <line x1="12" y1="8" x2="14.5" y2="8" />
          </svg>
          <span>{pickerActive ? "拾取中" : "拾取"}</span>
        </button>

        <span
          className={`bridge-pill ${activeSlotSnap?.connected ? "connected" : "waiting"}`}
          data-testid="bridge-status"
        >
          {activeSlotSnap?.connected ? "画布已连接" : "等待页面加载"}
        </span>
      </div>

      <div className="iframe-stack">
        {studioReady && (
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
  );
}
