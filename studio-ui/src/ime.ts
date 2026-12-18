export const POST_COMPOSITION_ENTER_GUARD_MS = 50;

export interface ImeKeyEventLike {
  key?: string;
  keyCode?: number;
  which?: number;
  isComposing?: boolean;
  nativeEvent?: {
    isComposing?: boolean;
    keyCode?: number;
    which?: number;
  };
}

export interface ImeCompositionGuard {
  onCompositionStart: () => void;
  onCompositionEnd: () => void;
  isImeEvent: (event: ImeKeyEventLike) => boolean;
  reset: () => void;
}

export interface CreateImeCompositionGuardOptions {
  now?: () => number;
  postCompositionEnterGuardMs?: number;
}

export function isImeKeyEvent(event: ImeKeyEventLike): boolean {
  if (event.isComposing || event.nativeEvent?.isComposing) {
    return true;
  }
  if (event.key === "Process") {
    return true;
  }
  const keyCode = event.keyCode ?? event.nativeEvent?.keyCode;
  if (keyCode === 229) {
    return true;
  }
  const which = event.which ?? event.nativeEvent?.which;
  if (which === 229) {
    return true;
  }
  return false;
}

export function createImeCompositionGuard(
  options: CreateImeCompositionGuardOptions = {}
): ImeCompositionGuard {
  const now = options.now ?? (() => Date.now());
  const postCompositionEnterGuardMs =
    options.postCompositionEnterGuardMs ?? POST_COMPOSITION_ENTER_GUARD_MS;

  let composing = false;
  let lastCompositionEndAt = -Infinity;

  return {
    onCompositionStart() {
      composing = true;
    },
    onCompositionEnd() {
      composing = false;
      lastCompositionEndAt = now();
    },
    isImeEvent(event: ImeKeyEventLike): boolean {
      if (composing || isImeKeyEvent(event)) {
        return true;
      }
      if (
        event.key === "Enter" &&
        now() - lastCompositionEndAt <= postCompositionEnterGuardMs
      ) {
        return true;
      }
      return false;
    },
    reset() {
      composing = false;
      lastCompositionEndAt = -Infinity;
    },
  };
}
