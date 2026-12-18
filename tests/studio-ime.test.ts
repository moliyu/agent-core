import { describe, expect, it, vi } from "vitest";
import {
  createImeCompositionGuard,
  isImeKeyEvent,
  POST_COMPOSITION_ENTER_GUARD_MS,
} from "../studio-ui/src/ime.js";
import { handleChatComposerKeyDown } from "../studio-ui/src/components/ChatPane.js";
import { handlePreviewUrlKeyDown } from "../studio-ui/src/components/PreviewPane.js";

function makeKeyEvent(
  overrides: Partial<{
    key: string;
    keyCode: number;
    which: number;
    shiftKey: boolean;
    isComposing: boolean;
    nativeEvent: { isComposing?: boolean; keyCode?: number; which?: number };
  }> = {}
) {
  const preventDefault = vi.fn();
  return {
    key: "Enter",
    shiftKey: false,
    preventDefault,
    ...overrides,
  };
}

describe("studio-ui IME guard helpers", () => {
  it("detects IME events via isComposing, nativeEvent.isComposing, keyCode/which 229, and Process key", () => {
    expect(isImeKeyEvent({ key: "Enter", isComposing: true })).toBe(true);
    expect(isImeKeyEvent({ key: "Enter", nativeEvent: { isComposing: true } })).toBe(true);
    expect(isImeKeyEvent({ key: "Enter", keyCode: 229 })).toBe(true);
    expect(isImeKeyEvent({ key: "Enter", nativeEvent: { keyCode: 229 } })).toBe(true);
    expect(isImeKeyEvent({ key: "Enter", which: 229 })).toBe(true);
    expect(isImeKeyEvent({ key: "Process", keyCode: 13 })).toBe(true);
    expect(
      isImeKeyEvent({ key: "Enter", keyCode: 13, isComposing: false, nativeEvent: { isComposing: false, keyCode: 13 } })
    ).toBe(false);
  });

  it("blocks Enter during composition and within WebKit post-compositionend window, then allows normal Enter", () => {
    let nowMs = 1_000;
    const guard = createImeCompositionGuard({ now: () => nowMs });

    expect(guard.isImeEvent({ key: "Enter", keyCode: 13 })).toBe(false);

    guard.onCompositionStart();
    expect(guard.isImeEvent({ key: "Enter", keyCode: 13 })).toBe(true);

    guard.onCompositionEnd();
    // WebKit/Safari fires keydown(Enter) right after compositionend with isComposing=false
    expect(guard.isImeEvent({ key: "Enter", keyCode: 13 })).toBe(true);

    nowMs += POST_COMPOSITION_ENTER_GUARD_MS;
    expect(guard.isImeEvent({ key: "Enter", keyCode: 13 })).toBe(true);

    nowMs += 1;
    expect(guard.isImeEvent({ key: "Enter", keyCode: 13 })).toBe(false);
  });

  it("clears stuck composition state on reset()", () => {
    let nowMs = 500;
    const guard = createImeCompositionGuard({ now: () => nowMs });

    guard.onCompositionStart();
    expect(guard.isImeEvent({ key: "Enter" })).toBe(true);
    guard.reset();
    expect(guard.isImeEvent({ key: "Enter" })).toBe(false);

    guard.onCompositionStart();
    guard.onCompositionEnd();
    expect(guard.isImeEvent({ key: "Enter" })).toBe(true);
    guard.reset();
    expect(guard.isImeEvent({ key: "Enter" })).toBe(false);
  });
});

describe("ChatPane composer keydown IME handling", () => {
  function createChatCtx(nowFn: () => number, showSlashMenu = false) {
    const imeGuard = createImeCompositionGuard({ now: nowFn });
    const onSend = vi.fn();
    const onPickSlash = vi.fn();
    const onDismissSlash = vi.fn();
    const onHighlightChange = vi.fn();
    return {
      imeGuard,
      onSend,
      onPickSlash,
      onDismissSlash,
      onHighlightChange,
      ctx: {
        imeGuard,
        showSlashMenu,
        slashItemCount: showSlashMenu ? 3 : 0,
        slashHighlightIdx: 1,
        onHighlightChange,
        onDismissSlash,
        onPickSlash,
        onSend,
      },
    };
  }

  it("does not send on Enter when nativeEvent.isComposing is true or keyCode is 229", () => {
    const { ctx, onSend } = createChatCtx(() => 1_000);

    const e1 = makeKeyEvent({ key: "Enter", nativeEvent: { isComposing: true } });
    handleChatComposerKeyDown(e1, ctx);
    expect(onSend).not.toHaveBeenCalled();
    expect(e1.preventDefault).not.toHaveBeenCalled();

    const e2 = makeKeyEvent({ key: "Enter", keyCode: 229 });
    handleChatComposerKeyDown(e2, ctx);
    expect(onSend).not.toHaveBeenCalled();
    expect(e2.preventDefault).not.toHaveBeenCalled();
  });

  it("does not send across compositionstart -> keydown(Enter) -> compositionend and immediate Safari Enter", () => {
    let nowMs = 2_000;
    const { imeGuard, ctx, onSend } = createChatCtx(() => nowMs);

    imeGuard.onCompositionStart();
    const duringEvent = makeKeyEvent({ key: "Enter", keyCode: 13 });
    handleChatComposerKeyDown(duringEvent, ctx);
    expect(onSend).not.toHaveBeenCalled();
    expect(duringEvent.preventDefault).not.toHaveBeenCalled();

    imeGuard.onCompositionEnd();
    const trailingSafariEvent = makeKeyEvent({ key: "Enter", keyCode: 13 });
    handleChatComposerKeyDown(trailingSafariEvent, ctx);
    expect(onSend).not.toHaveBeenCalled();
    expect(trailingSafariEvent.preventDefault).not.toHaveBeenCalled();

    nowMs += POST_COMPOSITION_ENTER_GUARD_MS + 10;
    const normalEvent = makeKeyEvent({ key: "Enter", keyCode: 13 });
    handleChatComposerKeyDown(normalEvent, ctx);
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(normalEvent.preventDefault).toHaveBeenCalledTimes(1);
  });

  it("allows Shift+Enter newline and sends on plain Enter outside composition", () => {
    const { ctx, onSend } = createChatCtx(() => 3_000);

    const shiftEnter = makeKeyEvent({ key: "Enter", shiftKey: true });
    handleChatComposerKeyDown(shiftEnter, ctx);
    expect(onSend).not.toHaveBeenCalled();
    expect(shiftEnter.preventDefault).not.toHaveBeenCalled();

    const plainEnter = makeKeyEvent({ key: "Enter", shiftKey: false });
    handleChatComposerKeyDown(plainEnter, ctx);
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(plainEnter.preventDefault).toHaveBeenCalledTimes(1);
  });

  it("does not trigger Slash menu Enter/Tab/Arrow/Escape while composing, but triggers normally outside composition", () => {
    let nowMs = 4_000;
    const { imeGuard, ctx, onSend, onPickSlash, onDismissSlash, onHighlightChange } = createChatCtx(
      () => nowMs,
      true
    );

    imeGuard.onCompositionStart();
    for (const key of ["Enter", "Tab", "ArrowDown", "ArrowUp", "Escape"]) {
      const ev = makeKeyEvent({ key });
      handleChatComposerKeyDown(ev, ctx);
      expect(ev.preventDefault).not.toHaveBeenCalled();
    }
    expect(onSend).not.toHaveBeenCalled();
    expect(onPickSlash).not.toHaveBeenCalled();
    expect(onDismissSlash).not.toHaveBeenCalled();
    expect(onHighlightChange).not.toHaveBeenCalled();

    imeGuard.onCompositionEnd();
    nowMs += POST_COMPOSITION_ENTER_GUARD_MS + 10;

    const enterEv = makeKeyEvent({ key: "Enter" });
    handleChatComposerKeyDown(enterEv, ctx);
    expect(onPickSlash).toHaveBeenCalledWith(1);
    expect(onSend).not.toHaveBeenCalled();
    expect(enterEv.preventDefault).toHaveBeenCalledTimes(1);

    const downEv = makeKeyEvent({ key: "ArrowDown" });
    handleChatComposerKeyDown(downEv, ctx);
    expect(onHighlightChange).toHaveBeenCalledTimes(1);

    const escEv = makeKeyEvent({ key: "Escape" });
    handleChatComposerKeyDown(escEv, ctx);
    expect(onDismissSlash).toHaveBeenCalledTimes(1);
  });
});

describe("PreviewPane address bar keydown IME handling", () => {
  it("ignores Enter and Escape during IME composition and triggers navigation/cancel outside composition", () => {
    let nowMs = 5_000;
    const imeGuard = createImeCompositionGuard({ now: () => nowMs });
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    const ctx = { imeGuard, onSubmit, onCancel };

    const composingEnter = makeKeyEvent({ key: "Enter", nativeEvent: { isComposing: true } });
    handlePreviewUrlKeyDown(composingEnter, ctx);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(composingEnter.preventDefault).not.toHaveBeenCalled();

    imeGuard.onCompositionStart();
    const key229Enter = makeKeyEvent({ key: "Enter", keyCode: 229 });
    handlePreviewUrlKeyDown(key229Enter, ctx);
    const composingEsc = makeKeyEvent({ key: "Escape" });
    handlePreviewUrlKeyDown(composingEsc, ctx);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();

    imeGuard.onCompositionEnd();
    const trailingEnter = makeKeyEvent({ key: "Enter", keyCode: 13 });
    handlePreviewUrlKeyDown(trailingEnter, ctx);
    expect(onSubmit).not.toHaveBeenCalled();

    nowMs += POST_COMPOSITION_ENTER_GUARD_MS + 10;
    const normalEnter = makeKeyEvent({ key: "Enter", keyCode: 13 });
    handlePreviewUrlKeyDown(normalEnter, ctx);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(normalEnter.preventDefault).toHaveBeenCalledTimes(1);

    const normalEsc = makeKeyEvent({ key: "Escape" });
    handlePreviewUrlKeyDown(normalEsc, ctx);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(normalEsc.preventDefault).toHaveBeenCalledTimes(1);
  });
});
