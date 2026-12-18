import { PageBridge } from "./page-bridge.js";
import { isBlankTabUrl } from "./cdp-tabs.js";

const FATAL_CDP_ERROR_PATTERNS = [
  /websocket.*(?:closed|not open|closing)/i,
  /target\s+closed/i,
  /session\s+closed/i,
  /connection\s+closed/i,
  /cdp\s+.*closed/i,
  /detached/i,
  /cannot\s+find\s+context/i,
  /browser\s+has\s+disconnected/i,
  /socket\s+hang\s+up/i,
  /econnreset|econnrefused|epipe/i,
];

/**
 * 判断错误是否属于 CDP 传输/会话致命断开错误。
 * 遇到此类错误时必须立即向上抛错，严禁在轮询中被吞掉或误判为弹窗已关闭/操作成功。
 */
export function isFatalCdpError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return FATAL_CDP_ERROR_PATTERNS.some((re) => re.test(msg));
}

export interface OpenBlankCanvasResult {
  success: boolean;
  message: string;
  nodeCount: number;
  confirmedDialogs?: string[];
}

export interface OpenBlankCanvasOptions {
  editorUrl?: string;
  editorUsername?: string;
  editorPassword?: string;
  /** 内部轮询间隔（ms），默认 300 */
  pollIntervalMs?: number;
  /** 内部等待超时（ms），默认 15000 */
  timeoutMs?: number;
  /** 同一确认弹窗签名冷却期（ms），避免动画卸载期间重复点击，默认 1500 */
  confirmCooldownMs?: number;
}

export interface ConfirmDialogAcceptOptions {
  /** 允许在通用 .p-dialog 兜底匹配的关键词（用于排除非目标业务弹窗） */
  keywords?: string[];
  /** 上次已点击的弹窗内容签名（用于冷却期内防抖） */
  lastClickedSignature?: string;
  /** 上次点击距今是否仍在冷却期内 */
  skipLastSignature?: boolean;
}

export interface ConfirmDialogAcceptResult {
  found: boolean;
  clicked: boolean;
  skippedByCooldown?: boolean;
  signature?: string;
  buttonText?: string;
  matchedBy?: "accept-class" | "aria-label" | "button-text";
}

interface ConfirmDialogPollState {
  lastSignature: string;
  lastClickedAt: number;
  confirmedDialogs: string[];
}

export const OPEN_PAGE_CONFIRM_KEYWORDS = [
  "载入",
  "加载",
  "替换",
  "覆盖",
  "锁定",
  "未保存",
  "放弃",
  "丢弃",
  "load",
  "replace",
  "overwrite",
  "lock",
  "unsaved",
  "discard",
];

export const OPEN_BLANK_CANVAS_CONFIRM_KEYWORDS = [
  "工作空间",
  "丢弃",
  "覆盖",
  "替换",
  "未保存",
  "放弃",
  "workspace",
  "discard",
  "overwrite",
  "replace",
  "unsaved",
];

/**
 * 生成页面内检测并点击 Oasis IDE 确认弹窗主确认按钮的 DOM 脚本。
 * 兼容 PrimeReact `.p-confirm-dialog` / `[role="alertdialog"]` 以及命中目标关键词的无表单 `.p-dialog`，
 * 按钮按 `.p-confirm-dialog-accept` -> `aria-label` -> footer 精确文本（是/确定/Yes/OK）依次匹配。
 */
export function buildConfirmDialogAcceptScript(
  options: ConfirmDialogAcceptOptions = {}
): string {
  const keywords = options.keywords ?? [];
  const lastSig = options.lastClickedSignature ?? "";
  const skipLast = Boolean(options.skipLastSignature);

  return `(() => {
    const norm = (s) => String(s || "").replace(/\\s+/g, " ").trim();
    const isVisible = (el) => {
      if (!el) return false;
      const r = typeof el.getBoundingClientRect === "function" ? el.getBoundingClientRect() : null;
      if (!r || r.width <= 0 || r.height <= 0) return false;
      const s = typeof window !== "undefined" && typeof window.getComputedStyle === "function"
        ? window.getComputedStyle(el)
        : null;
      if (s && (s.visibility === "hidden" || s.display === "none" || s.opacity === "0")) {
        return false;
      }
      return true;
    };
    const isEnabled = (el) =>
      Boolean(el) &&
      !el.disabled &&
      !(el.classList && el.classList.contains("p-disabled")) &&
      (typeof el.getAttribute !== "function" || el.getAttribute("aria-disabled") !== "true");

    const keywords = ${JSON.stringify(keywords)};
    const lastSig = ${JSON.stringify(lastSig)};
    const skipLast = ${JSON.stringify(skipLast)};
    const acceptLabelRe = /^(确定|是|yes|ok)$/i;

    const isConfirmDialogEl = (dlg) => {
      if (!isVisible(dlg)) return false;
      const cls = String(dlg.className || "");
      const role = typeof dlg.getAttribute === "function" ? String(dlg.getAttribute("role") || "") : "";
      const isExplicitConfirm =
        (dlg.classList && dlg.classList.contains("p-confirm-dialog")) ||
        cls.includes("p-confirm-dialog") ||
        cls.includes("confirmDialog") ||
        role === "alertdialog";
      if (isExplicitConfirm) return true;

      if (typeof dlg.querySelector === "function" && dlg.querySelector("input, textarea, select")) {
        return false;
      }
      const text = norm(dlg.innerText || dlg.textContent || "");
      if (!text) return false;
      const lower = text.toLowerCase();
      return keywords.some((kw) => lower.includes(String(kw).toLowerCase()));
    };

    const findAcceptButton = (dlg) => {
      if (typeof dlg.querySelectorAll !== "function") return null;
      const acceptByClass = Array.from(dlg.querySelectorAll(".p-confirm-dialog-accept"))
        .find((b) => isVisible(b) && isEnabled(b));
      if (acceptByClass) {
        return { btn: acceptByClass, matchedBy: "accept-class" };
      }

      const buttons = Array.from(dlg.querySelectorAll("button")).filter((b) => isVisible(b) && isEnabled(b));
      const acceptByAria = buttons.find((b) => {
        const aria = typeof b.getAttribute === "function" ? norm(b.getAttribute("aria-label")) : "";
        return Boolean(aria) && acceptLabelRe.test(aria);
      });
      if (acceptByAria) {
        return { btn: acceptByAria, matchedBy: "aria-label" };
      }

      const footer = typeof dlg.querySelector === "function" ? dlg.querySelector(".p-dialog-footer") : null;
      const footerButtons = footer && typeof footer.querySelectorAll === "function"
        ? Array.from(footer.querySelectorAll("button")).filter((b) => isVisible(b) && isEnabled(b))
        : buttons;
      const acceptByText = footerButtons.find((b) => acceptLabelRe.test(norm(b.innerText || b.textContent || "")));
      if (acceptByText) {
        return { btn: acceptByText, matchedBy: "button-text" };
      }
      return null;
    };

    const dialogCandidates = Array.from(
      document.querySelectorAll('.p-confirm-dialog, .menubar_confirmDialogCreateWorkspace__JoEGY, [role="alertdialog"], .p-dialog, [role="dialog"]')
    );
    const seen = new Set();
    const dialogs = [];
    for (const el of dialogCandidates) {
      if (!el || seen.has(el)) continue;
      seen.add(el);
      if (isConfirmDialogEl(el)) dialogs.push(el);
    }
    dialogs.reverse();

    for (const dlg of dialogs) {
      const match = findAcceptButton(dlg);
      if (!match) continue;
      const signature = norm(dlg.innerText || dlg.textContent || "").slice(0, 200);
      const buttonText = norm(
        match.btn.innerText ||
        match.btn.textContent ||
        (typeof match.btn.getAttribute === "function" ? match.btn.getAttribute("aria-label") : "") ||
        ""
      );
      if (skipLast && lastSig && signature === lastSig) {
        return {
          found: true,
          clicked: false,
          skippedByCooldown: true,
          signature,
          buttonText,
          matchedBy: match.matchedBy,
        };
      }
      match.btn.click();
      return {
        found: true,
        clicked: true,
        signature,
        buttonText,
        matchedBy: match.matchedBy,
      };
    }

    return { found: false, clicked: false };
  })()`;
}

async function tryAcceptConfirmDialog(
  pageBridge: PageBridge,
  state: ConfirmDialogPollState,
  keywords: string[],
  cooldownMs: number
): Promise<ConfirmDialogAcceptResult> {
  const now = Date.now();
  const skipLastSignature = Boolean(
    state.lastSignature && now - state.lastClickedAt < cooldownMs
  );
  const res = await pageBridge
    .evaluate<ConfirmDialogAcceptResult>(
      buildConfirmDialogAcceptScript({
        keywords,
        lastClickedSignature: state.lastSignature,
        skipLastSignature,
      })
    )
    .catch((err) => {
      if (isFatalCdpError(err)) {
        throw err;
      }
      return { found: false, clicked: false } as ConfirmDialogAcceptResult;
    });

  if (res && res.clicked) {
    state.lastSignature = res.signature || "";
    state.lastClickedAt = Date.now();
    const record = res.signature || res.buttonText || "confirm-dialog";
    state.confirmedDialogs.push(record);
  }
  return res || { found: false, clicked: false };
}

export interface EnsureIdeReadyResult {
  navigated: boolean;
  loggedIn: boolean;
  bridgeReady: boolean;
  currentUrl: string;
}

async function navigateAndWait(pageBridge: PageBridge, url: string): Promise<void> {
  try {
    if (typeof pageBridge.navigate === "function") {
      await pageBridge.navigate(url);
    } else {
      await pageBridge.connection.send("Page.navigate", { url });
    }
  } catch {
    await pageBridge.evaluate(`location.href = ${JSON.stringify(url)}`);
  }
  await new Promise((r) => setTimeout(r, 1500));
  await pageBridge.waitForFunction(
    "Boolean(document.body && document.readyState !== 'loading')",
    { timeoutMs: 15000 }
  );
}

/**
 * 确保当前浏览器标签页已导航到 Oasis IDE 并完成登录（若配置了 editorUrl / editorUsername / editorPassword）。
 * 若页面存在验证码或二次验证，会立即停止并提示用户手动完成，不会尝试绕过。
 */
export async function ensureIdeReady(
  pageBridge: PageBridge,
  options: OpenBlankCanvasOptions = {}
): Promise<EnsureIdeReadyResult> {
  let navigated = false;
  let loggedIn = false;

  const initialState = await pageBridge
    .evaluate<{ href: string; bridgeReady: boolean }>(`(() => {
      const b = window.__OASIS_UI_EDITOR_BRIDGE__;
      const avail = b && typeof b.getAvailability === 'function' ? b.getAvailability() : null;
      return {
        href: location.href || '',
        bridgeReady: Boolean(avail && avail.ok && avail.data && avail.data.available),
      };
    })()`)
    .catch(() => ({ href: "about:blank", bridgeReady: false }));

  if (initialState.bridgeReady) {
    return {
      navigated: false,
      loggedIn: false,
      bridgeReady: true,
      currentUrl: initialState.href,
    };
  }

  // 1. 若当前停留在空白页（about:blank / chrome://newtab / edge://newtab），自动导航到配置的 editorUrl
  const hrefLower = (initialState.href || "").trim().toLowerCase();
  const isBlankHref = isBlankTabUrl(initialState.href) || hrefLower.startsWith("about:");
  if (isBlankHref) {
    if (!options.editorUrl) {
      throw new Error(
        "当前浏览器停留在空白页，且 oasis.config.json 未配置 editor.url。请先在 oasis.config.json 中配置 editor.url（以及可选的 editor.username / editor.password），或在已打开的 Chrome 窗口中手动访问 Oasis IDE。"
      );
    }
    await navigateAndWait(pageBridge, options.editorUrl);
    navigated = true;
  }

  // 2. 等待 SPA 初始挂载完成（出现登录框、IDE 菜单或画布 Bridge，最多 30 秒以兼容慢加载 Next.js 环境）
  const waitSpinStart = Date.now();
  while (Date.now() - waitSpinStart < 30000) {
    const settled = await pageBridge
      .evaluate<boolean>(`(() => {
        const isVisible = (el) => {
          if (!el) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        };
        const hasPwd = Array.from(document.querySelectorAll('input[type="password"]')).some(isVisible);
        const hasMenu = Boolean(document.querySelector('.menubar_projectMenu__6e2_s, .p-menubar'));
        const hasBridge = Boolean(window.__OASIS_UI_EDITOR_BRIDGE__);
        return hasPwd || hasMenu || hasBridge;
      })()`)
      .catch(() => false);
    if (settled) break;
    await new Promise((r) => setTimeout(r, 300));
  }

  // 3. 检测是否处于登录页面
  const loginCheck = await pageBridge.evaluate<{
    isLoginPage: boolean;
    hasCaptcha: boolean;
    href: string;
  }>(`(() => {
    const isVisible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const s = window.getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
    };
    const pwd = Array.from(document.querySelectorAll('input[type="password"]')).find(isVisible);
    const hasCaptcha = Boolean(
      document.querySelector('[class*="SliderCaptcha" i], [class*="ImageVerificationCode" i], input[name="code"], input[placeholder*="验证码"]')
    );
    return {
      isLoginPage: Boolean(pwd),
      hasCaptcha,
      href: location.href || '',
    };
  })()`);

  if (loginCheck.isLoginPage) {
    if (!options.editorUsername || !options.editorPassword) {
      throw new Error(
        "当前处于 Oasis IDE 登录页，但 oasis.config.json 未配置 editor.username / editor.password。请补充配置后重试，或在已打开的 Chrome 窗口中手动完成登录。"
      );
    }

    if (loginCheck.hasCaptcha) {
      throw new Error(
        "当前登录页包含图形/滑块验证码，请先在已打开的 Chrome 窗口中手动完成验证并登录。"
      );
    }

    const fillResult = await pageBridge.evaluate<{ ok: boolean; reason?: string }>(`(() => {
      const isVisible = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const s = window.getComputedStyle(el);
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
      };

      const pwdInput = Array.from(document.querySelectorAll('input[type="password"]')).find(isVisible);
      if (!pwdInput) return { ok: false, reason: "未找到可见的密码输入框" };

      const form = pwdInput.closest('form') || document;
      const userInput =
        form.querySelector('input[autocomplete="username"]') ||
        form.querySelector('input[name="username"], input[name="account"], input[name="userName"], input#username, input#account') ||
        Array.from(form.querySelectorAll('input[type="text"], input:not([type])')).find(
          (el) => isVisible(el) && el !== pwdInput
        );

      if (!userInput) return { ok: false, reason: "未找到可见的用户名输入框" };

      const setReactValue = (el, val) => {
        el.focus();
        const proto = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
        if (proto && proto.set) {
          proto.set.call(el, val);
        } else {
          el.value = val;
        }
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };

      setReactValue(userInput, ${JSON.stringify(options.editorUsername)});
      setReactValue(pwdInput, ${JSON.stringify(options.editorPassword)});

      const findSubmitBtn = (root) =>
        root.querySelector('button[type="submit"]') ||
        Array.from(root.querySelectorAll('button')).find((btn) =>
          /^(登\\s*录|login|sign\\s*in|submit)$/i.test((btn.innerText || '').trim())
        );

      const submitBtn = findSubmitBtn(form) || (form !== document ? findSubmitBtn(document) : null);

      if (!submitBtn) return { ok: false, reason: "未找到登录提交按钮" };
      submitBtn.click();
      return { ok: true };
    })()`);

    if (!fillResult.ok) {
      throw new Error(`自动登录失败: ${fillResult.reason}`);
    }

    // 4. 轮询等待登录跳转或错误提示（最多 15 秒）
    const loginStart = Date.now();
    while (Date.now() - loginStart < 15000) {
      await new Promise((r) => setTimeout(r, 500));
      const status = await pageBridge
        .evaluate<{
          stillLogin: boolean;
          errorMsg: string;
          hasTwoFactor: boolean;
          href: string;
        }>(`(() => {
          const isVisible = (el) => {
            if (!el) return false;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          };
          const pwd = Array.from(document.querySelectorAll('input[type="password"]')).find(isVisible);
          const errEl = document.querySelector('.ant-message-error, .ant-form-item-explain-error, .ant-alert-error');
          const twoFactorEl = document.querySelector('input[name="otpCode"], input[placeholder*="验证码"]');
          return {
            stillLogin: Boolean(pwd) || location.pathname.includes('/login'),
            errorMsg: errEl ? (errEl.innerText || '').trim() : '',
            hasTwoFactor: Boolean(twoFactorEl && isVisible(twoFactorEl)),
            href: location.href || '',
          };
        })()`)
        .catch(() => ({ stillLogin: true, errorMsg: "", hasTwoFactor: false, href: "" }));

      if (status.hasTwoFactor) {
        throw new Error(
          "登录触发了二次验证（短信/邮箱验证码），请在已打开的 Chrome 窗口中手动完成验证。"
        );
      }
      if (status.errorMsg) {
        throw new Error(`自动登录失败: ${status.errorMsg}`);
      }
      if (!status.stillLogin) {
        loggedIn = true;
        await new Promise((r) => setTimeout(r, 1000));
        break;
      }
    }

    if (!loggedIn) {
      throw new Error(
        "自动登录超时（15秒内未离开登录页），请检查 oasis.config.json 中的 editor.username / editor.password 是否正确，或在浏览器中查看登录状态。"
      );
    }
  }

  const finalState = await pageBridge
    .evaluate<{ href: string; bridgeReady: boolean }>(`(() => {
      const b = window.__OASIS_UI_EDITOR_BRIDGE__;
      const avail = b && typeof b.getAvailability === 'function' ? b.getAvailability() : null;
      return {
        href: location.href || '',
        bridgeReady: Boolean(avail && avail.ok && avail.data && avail.data.available),
      };
    })()`)
    .catch(() => ({ href: "", bridgeReady: false }));

  return {
    navigated,
    loggedIn,
    bridgeReady: finalState.bridgeReady,
    currentUrl: finalState.href,
  };
}

/**
 * 在当前 Oasis IDE 中自动执行【工程 -> 开始工作 -> (若有弹窗确认) -> 新建空白页面】的完整流程，
 * 并等待画布通信 Bridge (__OASIS_UI_EDITOR_BRIDGE__) 初始化就绪。
 */
export async function openBlankCanvas(
  pageBridge: PageBridge,
  options: OpenBlankCanvasOptions = {}
): Promise<OpenBlankCanvasResult> {
  const pollIntervalMs = options.pollIntervalMs ?? 300;
  const timeoutMs = options.timeoutMs ?? 15000;
  const confirmCooldownMs = options.confirmCooldownMs ?? 1500;
  const confirmState: ConfirmDialogPollState = {
    lastSignature: "",
    lastClickedAt: 0,
    confirmedDialogs: [],
  };

  // 0. 若当前页面停留在空白页或登录页，按配置自动打开 editorUrl 并登录
  await ensureIdeReady(pageBridge, options);

  // 1. 检查当前是否已经停留在工作空间面板（已有“新建空白页面”在视口中）
  const isOpPanelVisible = async (): Promise<boolean> => {
    return await pageBridge
      .evaluate<boolean>(`(() => {
        const el = Array.from(document.querySelectorAll("*"))
          .find(e => (e.innerText || "").trim() === "新建空白页面" && e.children.length === 0);
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      })()`)
      .catch((err) => {
        if (isFatalCdpError(err)) {
          throw err;
        }
        return false;
      });
  };
  const isOpPanel = await isOpPanelVisible();

  // 2. 若不在操作面板上，从左上角菜单开始进入
  if (!isOpPanel) {
    // 2.1 轮询等待顶部菜单栏渲染并点击【工程】菜单（最多等待 6 秒，兼容刚进入 IDE 时的异步挂载）
    const clickProject = await pageBridge.evaluate<{ success: boolean; reason?: string }>(`(async () => {
      const deadline = Date.now() + 6000;
      while (Date.now() < deadline) {
        const el = document.querySelector(".menubar_projectMenu__6e2_s .p-menuitem-link") ||
                   Array.from(document.querySelectorAll(".p-menuitem-link, .p-menuitem-text"))
                     .find(e => (e.innerText || "").trim() === "工程");
        if (el) {
          (el.closest("a") || el).click();
          return { success: true };
        }
        await new Promise(r => setTimeout(r, 250));
      }
      return { success: false, reason: "未在顶部菜单栏找到【工程】" };
    })()`);

    if (!clickProject.success) {
      throw new Error(clickProject.reason);
    }

    // 等待子菜单动画展开
    await new Promise((r) => setTimeout(r, Math.min(400, pollIntervalMs)));

    // 2.2 点击【开始工作】
    const clickStart = await pageBridge.evaluate<{ success: boolean; reason?: string }>(`(() => {
      const el = Array.from(document.querySelectorAll(".p-menuitem-text, .p-menuitem-label, .p-menuitem-link"))
        .find(e => (e.innerText || "").trim() === "开始工作");
      if (!el) return { success: false, reason: "未在菜单中找到【开始工作】选项" };
      (el.closest("a") || el).click();
      return { success: true };
    })()`);

    if (!clickStart.success) {
      throw new Error(clickStart.reason);
    }

    // 2.3 轮询等待旧工作空间确认弹窗与操作面板出现（兼容晚于 600ms 才弹出的确认框）
    const panelWaitStart = Date.now();
    const panelWaitLimit = Math.min(timeoutMs, 8000);
    while (Date.now() - panelWaitStart < panelWaitLimit) {
      const confirmRes = await tryAcceptConfirmDialog(
        pageBridge,
        confirmState,
        OPEN_BLANK_CANVAS_CONFIRM_KEYWORDS,
        confirmCooldownMs
      );
      if (!confirmRes.clicked && (await isOpPanelVisible())) {
        break;
      }
      await new Promise((r) => setTimeout(r, pollIntervalMs));
    }
  }

  // 3. 点击【新建空白页面】操作卡片
  const clickNewBlank = await pageBridge.evaluate<{ success: boolean; x?: number; y?: number; reason?: string }>(`(() => {
    const textEl = Array.from(document.querySelectorAll("*"))
      .find(e => (e.innerText || "").trim() === "新建空白页面" && e.children.length === 0);
    if (!textEl) return { success: false, reason: "未在操作面板上找到【新建空白页面】选项" };
    
    const card = textEl.closest(".WorkspaceOperationPanel_operation__g5JIE, .p-card, div") || textEl;
    const r = card.getBoundingClientRect();
    return {
      success: true,
      x: r.x + r.width / 2,
      y: r.y + r.height / 2
    };
  })()`);

  if (!clickNewBlank.success) {
    throw new Error(clickNewBlank.reason);
  }

  // 派发点击事件（CDP 模式走 Input.dispatchMouseEvent；Studio 模式走页面内 Pointer+Mouse+click）
  if (clickNewBlank.x && clickNewBlank.y) {
    if (typeof pageBridge.dispatchClick === "function") {
      await pageBridge.dispatchClick(clickNewBlank.x, clickNewBlank.y);
    } else {
      await pageBridge.connection.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: clickNewBlank.x,
        y: clickNewBlank.y,
        button: "left",
        clickCount: 1,
      });
      await pageBridge.connection.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: clickNewBlank.x,
        y: clickNewBlank.y,
        button: "left",
        clickCount: 1,
      });
    }
  }

  // 4. 轮询等待画布通信 Bridge 就绪 (最多等待 timeoutMs)
  const startTime = Date.now();
  while (Date.now() - startTime < timeoutMs) {
    const ready = await pageBridge
      .evaluate<{ available: boolean; nodeCount: number }>(`(() => {
        const b = window.__OASIS_UI_EDITOR_BRIDGE__;
        if (!b) return { available: false, nodeCount: 0 };
        const avail = b.getAvailability();
        return {
          available: Boolean(avail && avail.ok && avail.data?.available),
          nodeCount: avail?.data?.nodeCount || 0
        };
      })()`)
      .catch((err) => {
        if (isFatalCdpError(err)) {
          throw err;
        }
        return { available: false, nodeCount: 0 };
      });

    if (ready.available) {
      return {
        success: true,
        message: `已成功创建并进入新空白页面画布，Bridge 通信已就绪 (当前节点数: ${ready.nodeCount})`,
        nodeCount: ready.nodeCount,
        ...(confirmState.confirmedDialogs.length > 0
          ? { confirmedDialogs: confirmState.confirmedDialogs }
          : {}),
      };
    }
    await new Promise((r) => setTimeout(r, pollIntervalMs));
  }

  throw new Error("点击【新建空白页面】后，画布 Bridge 未能在 15 秒内就绪，请检查画布渲染状态");
}

export interface SavePageOptions {
  name?: string;
  saveAs?: boolean;
  /** 当编辑已有页面出现服务端与本地元数据版本不一致时，是否自动同步 localStorage 元数据版本并刷新重存（默认 true） */
  autoSyncMetadataVersion?: boolean;
  /** 当保存已有页面遇到「页面并未被锁定」Toast 报错时，是否自动调用锁定接口并刷新重存（默认 true） */
  autoLockOnUnlocked?: boolean;
  /** 是否允许保存仍处于 CraftJS 节点级 hidden=true 状态的异常隐藏节点（默认 false，检测到时拦截保存防止折叠区/未显示页签被误存为隐藏） */
  allowHiddenNodes?: boolean;
}

export interface HiddenNodeSummary {
  id: string;
  type: string;
  parent?: string;
  alias?: string;
}

export interface CanvasRevealState {
  snapshotAvailable: boolean;
  ready: boolean;
  nodeCount: number;
  hiddenNodes: HiddenNodeSummary[];
}

/**
 * 等待 Oasis IDE 的异步反序列化分帧渲染（asyncDeserialize / revealHiddenNodes）完成。
 * IDE 打开页面或刷新恢复 localStorage 时会先将全部节点置为 CraftJS node.hidden=true 再分帧恢复为 false；
 * 若未等其完成就继续编辑、刷新或保存，会导致折叠区域/未显示页签等靠后节点以 hidden=true 固化到画布或后端。
 */
export async function waitForCanvasReveal(
  pageBridge: PageBridge,
  options: { timeoutMs?: number; intervalMs?: number; stableMs?: number } = {}
): Promise<CanvasRevealState> {
  const timeoutMs = options.timeoutMs ?? 12000;
  const intervalMs = options.intervalMs ?? 250;
  const stableMs = options.stableMs ?? 1500;
  const startTime = Date.now();
  let lastHiddenCount: number | null = null;
  let lastChangeAt = startTime;
  let latest: CanvasRevealState = {
    snapshotAvailable: false,
    ready: true,
    nodeCount: 0,
    hiddenNodes: [],
  };

  while (true) {
    const sample = await pageBridge
      .evaluate<{
        snapshotAvailable?: boolean;
        nodeCount?: number;
        hiddenNodes?: HiddenNodeSummary[];
      }>(`(() => {
        const b = window.__OASIS_UI_EDITOR_BRIDGE__;
        const snap = b?.getSnapshot?.()?.data;
        const nodes = snap?.serializedNodes;
        if (!nodes || typeof nodes !== "object") {
          return { snapshotAvailable: false, nodeCount: 0, hiddenNodes: [] };
        }
        const entries = Object.entries(nodes);
        const hiddenNodes = [];
        for (const [id, rawNode] of entries) {
          if (rawNode && typeof rawNode === "object" && rawNode.hidden === true) {
            const t = rawNode.type;
            const typeName =
              typeof t === "string"
                ? t
                : String(t?.resolvedName || rawNode.displayName || "Unknown");
            const alias =
              rawNode.props && typeof rawNode.props.alias === "string"
                ? rawNode.props.alias
                : "";
            hiddenNodes.push({
              id,
              type: typeName,
              parent: typeof rawNode.parent === "string" ? rawNode.parent : undefined,
              alias: alias || undefined,
            });
          }
        }
        return {
          snapshotAvailable: true,
          nodeCount: entries.length,
          hiddenNodes,
        };
      })()`)
      .catch(() => ({ snapshotAvailable: false, nodeCount: 0, hiddenNodes: [] }));

    if (!sample || sample.snapshotAvailable !== true) {
      return {
        snapshotAvailable: false,
        ready: true,
        nodeCount: 0,
        hiddenNodes: [],
      };
    }

    const nodeCount = Number(sample.nodeCount || 0);
    const hiddenNodes = Array.isArray(sample.hiddenNodes) ? sample.hiddenNodes : [];
    latest = {
      snapshotAvailable: true,
      ready: nodeCount > 0 && hiddenNodes.length === 0,
      nodeCount,
      hiddenNodes,
    };

    if (latest.ready) {
      return latest;
    }

    const now = Date.now();
    if (lastHiddenCount === null || hiddenNodes.length !== lastHiddenCount) {
      lastHiddenCount = hiddenNodes.length;
      lastChangeAt = now;
    } else if (now - lastChangeAt >= stableMs) {
      // 连续 stableMs 隐藏节点数未再减少，说明 IDE 分帧 reveal 已停止（节点已固化为 hidden=true）
      return latest;
    }

    if (now - startTime >= timeoutMs) {
      return latest;
    }

    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

async function filterUnexpectedHiddenNodes(
  pageBridge: PageBridge,
  hiddenNodes: HiddenNodeSummary[],
  pageName: string,
  device: string,
  isUpdateExisting: boolean
): Promise<HiddenNodeSummary[]> {
  if (hiddenNodes.length === 0 || !isUpdateExisting || !pageName) {
    return hiddenNodes;
  }

  const serverHiddenIds = await pageBridge
    .evaluate<string[] | null>(`(async () => {
      try {
        const b = window.__OASIS_UI_EDITOR_BRIDGE__;
        if (!b || typeof b.request !== "function") return null;
        const rid =
          typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
            ? crypto.randomUUID()
            : String(Date.now());
        const r = await b.request({
          url:
            "/pages/page?name=" +
            encodeURIComponent(${JSON.stringify(pageName)}) +
            "&device=" +
            encodeURIComponent(${JSON.stringify(device || "default")}) +
            "&rid=" +
            encodeURIComponent(rid),
          method: "GET",
        });
        const payload = r?.data?.data?.data || r?.data?.data || r?.data || null;
        let nodes = payload?.nodes || payload?.serializedNodes || null;
        if (typeof nodes === "string") {
          try {
            nodes = JSON.parse(nodes);
          } catch {
            nodes = null;
          }
        }
        if (!nodes || typeof nodes !== "object") return null;
        const ids = [];
        for (const [id, rawNode] of Object.entries(nodes)) {
          if (rawNode && typeof rawNode === "object" && rawNode.hidden === true) {
            ids.push(id);
          }
        }
        return ids;
      } catch {
        return null;
      }
    })()`)
    .catch(() => null);

  if (!Array.isArray(serverHiddenIds)) {
    return hiddenNodes;
  }
  const serverHiddenSet = new Set(serverHiddenIds);
  return hiddenNodes.filter((n) => !serverHiddenSet.has(n.id));
}

export interface SavePageResult {
  success: boolean;
  id: string;
  name: string;
  saveAs: boolean;
  message: string;
  metadataSynced?: {
    from: number;
    to: number;
  };
  autoLocked?: boolean;
}

/**
 * 解析 Oasis IDE「保存此页面」弹窗中的元数据版本不一致报错。
 * 示例：已保存的页面 "" 的元数据版本 (7) 和当前版本 (5) 不一致
 */
export function parseMetadataVersionMismatch(
  text: string
): { remoteVersion: number; localVersion: number } | null {
  if (!text) return null;
  const zhMatch = text.match(/元数据版本\s*[（(]\s*(\d+)\s*[）)]\s*和当前版本\s*[（(]\s*(\d+)\s*[）)]\s*不一致/);
  if (zhMatch) {
    return {
      remoteVersion: Number(zhMatch[1]),
      localVersion: Number(zhMatch[2]),
    };
  }
  const enMatch = text.match(/metadata\s+version\s*\(\s*(\d+)\s*\).*current\s+version\s*\(\s*(\d+)\s*\)/i);
  if (enMatch) {
    return {
      remoteVersion: Number(enMatch[1]),
      localVersion: Number(enMatch[2]),
    };
  }
  return null;
}

async function resolveSavedPageId(
  pageBridge: PageBridge,
  savedName: string,
  fallbackId = ""
): Promise<string> {
  if (fallbackId) return fallbackId;

  // 1. 优先从 networkMonitor 最近的 POST / GET /pages/page 响应体中提取 id
  if (pageBridge.networkMonitor) {
    const recentEntries = [
      ...pageBridge.networkMonitor.listEntries({ urlFilter: "pages", method: "POST", limit: 5 }),
      ...pageBridge.networkMonitor.listEntries({ urlFilter: "/pages/page", method: "GET", limit: 5 }),
    ];
    for (const entry of recentEntries) {
      if (!entry.finished || entry.failed) continue;
      const detail = await pageBridge.networkMonitor
        .getEntryDetail(entry.requestId)
        .catch(() => null);
      if (!detail?.responseBody) continue;
      try {
        const parsed = JSON.parse(detail.responseBody);
        const candidateId =
          parsed?.data?.id ||
          parsed?.data?.Id ||
          parsed?.data?.pagesId ||
          parsed?.data?.PagesId ||
          parsed?.id ||
          parsed?.Id;
        if (candidateId) {
          return String(candidateId);
        }
      } catch {
        // ignore non-JSON
      }
    }
  }

  // 2. 兜底通过 IDE Bridge 携带 rid 查询 /pages/page
  if (savedName) {
    const fetchedId = await pageBridge
      .evaluate<string>(`(async () => {
        const b = window.__OASIS_UI_EDITOR_BRIDGE__;
        if (!b || typeof b.request !== "function") return "";
        const rid = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : String(Date.now());
        const r = await b.request({
          url: "/pages/page?name=" + encodeURIComponent(${JSON.stringify(savedName)}) + "&device=default&rid=" + encodeURIComponent(rid),
          method: "GET",
        }).catch(() => null);
        const data = r?.data?.data?.data || r?.data?.data || r?.data || null;
        return String(data?.id || data?.Id || r?.data?.id || "");
      })()`)
      .catch(() => "");
    if (fetchedId) return fetchedId;
  }

  return "";
}

/**
 * 在当前 Oasis IDE 画布中自动保存页面（或另存为新页面），返回保存后的页面 ID 与名称。
 */
export async function savePage(
  pageBridge: PageBridge,
  options: SavePageOptions = {}
): Promise<SavePageResult> {
  return await savePageInternal(pageBridge, options, false, false);
}

async function savePageInternal(
  pageBridge: PageBridge,
  options: SavePageOptions,
  alreadySyncedMetadata: boolean,
  alreadyAutoLocked: boolean
): Promise<SavePageResult> {
  const sessionBefore = await pageBridge.evaluate<{
    hasBridge: boolean;
    pageId: string;
    pageName: string;
    pageDevice?: string;
  }>(`(() => {
    const b = window.__OASIS_UI_EDITOR_BRIDGE__;
    if (!b || typeof b.getSession !== "function") {
      return { hasBridge: false, pageId: "", pageName: "", pageDevice: "default" };
    }
    const page = b.getSession()?.data?.page || {};
    return {
      hasBridge: true,
      pageId: String(page.id || ""),
      pageName: String(page.name || ""),
      pageDevice: String(page.device || "default"),
    };
  })()`);

  if (!sessionBefore.hasBridge) {
    throw new Error("当前未处于 Oasis IDE 画布中（__OASIS_UI_EDITOR_BRIDGE__ 未就绪），无法保存页面。");
  }

  const preferSaveAs = Boolean(options.saveAs);
  const targetName = (options.name || sessionBefore.pageName || "").trim();

  // 0. 清理可能残留的「保存新页面 / 保存此页面」弹窗及旧错误 Toast，并等待弹窗 250ms 卸载动画完成
  await pageBridge
    .evaluate(`(async () => {
      document.querySelectorAll(".p-toast-icon-close").forEach((b) => {
        if (b instanceof HTMLElement) b.click();
      });
      const staleInput = document.querySelector('[role="dialog"] input#saveAsPage\\\\.name');
      const staleDialog = staleInput?.closest('[role="dialog"]');
      const closeBtn = staleDialog?.querySelector('button[aria-label="Close"], .p-dialog-header-close');
      if (closeBtn instanceof HTMLElement) {
        closeBtn.click();
        await new Promise((r) => setTimeout(r, 350));
      }
    })()`)
    .catch(() => {});

  // 0.5 等待 IDE 异步反序列化分帧渲染完成，并拦截意外的 CraftJS node.hidden=true 节点，避免折叠区/未显示页签被误存为隐藏状态
  const revealBeforeSave = await waitForCanvasReveal(pageBridge, { timeoutMs: 12000 });
  if (
    revealBeforeSave.snapshotAvailable &&
    revealBeforeSave.hiddenNodes.length > 0 &&
    options.allowHiddenNodes !== true
  ) {
    const isUpdateExisting = !preferSaveAs && Boolean(sessionBefore.pageName);
    const unexpectedHidden = await filterUnexpectedHiddenNodes(
      pageBridge,
      revealBeforeSave.hiddenNodes,
      targetName,
      sessionBefore.pageDevice || "default",
      isUpdateExisting
    );
    if (unexpectedHidden.length > 0) {
      const sampleText = unexpectedHidden
        .slice(0, 6)
        .map((n) => `${n.type}(${n.id}${n.alias ? `, alias=${n.alias}` : ""})`)
        .join("、");
      const moreSuffix = unexpectedHidden.length > 6 ? ` 等共 ${unexpectedHidden.length} 个节点` : "";
      throw new Error(
        `保存已拦截：检测到画布中有 ${unexpectedHidden.length} 个组件处于异常隐藏状态（CraftJS node.hidden=true：${sampleText}${moreSuffix}）。常见原因是 IDE 异步加载/分帧渲染（asyncDeserialize）尚未完成或本地缓存污染，导致折叠区域/未显示页签等节点被错误标记为隐藏。请等待画布完全加载或重新打开页面恢复原有可见性后再保存；如确认有意保存这些隐藏节点，可传入 allowHiddenNodes=true。`
      );
    }
  }

  // 1. 在画布根节点或主视口上派发右键菜单
  const menuOpened = await pageBridge.evaluate<{ ok: boolean; items: string[]; reason?: string }>(`(async () => {
    const targetEl =
      document.querySelector(".tz-page-root") ||
      document.querySelector('[class^="MainViewport_contextWrapper"]') ||
      document.querySelector('[class*="MainViewport_contextWrapper"]');
    if (!targetEl) {
      return { ok: false, items: [], reason: "未找到画布根节点 (.tz-page-root / MainViewport_contextWrapper)" };
    }
    const r = targetEl.getBoundingClientRect();
    const clientX = Math.max(10, Math.round(r.x + 30));
    const clientY = Math.max(10, Math.round(r.y + 20));
    targetEl.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX,
        clientY,
      })
    );
    await new Promise((r) => setTimeout(r, 220));
    const items = Array.from(document.querySelectorAll('.p-contextmenu [role="menuitem"]'))
      .filter((el) => el.getClientRects().length > 0)
      .map((el) => (el.innerText || "").trim());
    return { ok: items.length > 0, items };
  })()`);

  if (!menuOpened.ok) {
    throw new Error(menuOpened.reason || "未能打开画布右键保存菜单");
  }

  // 2. 点击「保存此页面」/「保存」或「保存新页面」
  const clickItem = await pageBridge.evaluate<{ ok: boolean; mode: "save" | "saveAs"; reason?: string }>(`(async () => {
    const items = Array.from(document.querySelectorAll('.p-contextmenu [role="menuitem"]'))
      .filter((el) => el.getClientRects().length > 0);
    const getText = (el) => (el.innerText || el.textContent || "").trim();
    const saveAsItem = items.find((el) => {
      const t = getText(el);
      return t.includes("保存新页面") || t.includes("另存为新页面");
    });
    const saveItem = items.find((el) => {
      const t = getText(el);
      return t.includes("保存此页面") || t === "保存";
    });
    const preferSaveAs = ${JSON.stringify(preferSaveAs)};
    const isEnabled = (el) =>
      !el.classList.contains("p-disabled") && el.getAttribute("aria-disabled") !== "true";
    const target = preferSaveAs
      ? (saveAsItem || saveItem)
      : (saveItem && isEnabled(saveItem) ? saveItem : (saveAsItem || saveItem));
    if (!target) {
      return {
        ok: false,
        mode: preferSaveAs ? "saveAs" : "save",
        reason: "右键菜单中未找到保存选项，当前菜单项: " + items.map(getText).join(" | "),
      };
    }
    const mode = target === saveAsItem ? "saveAs" : "save";
    const clickEl = target.querySelector('[data-pc-section="content"], .p-menuitem-link') || target;
    clickEl.click();
    await new Promise((r) => setTimeout(r, 320));
    return { ok: true, mode };
  })()`);

  if (!clickItem.ok) {
    throw new Error(clickItem.reason || "点击右键保存菜单项失败");
  }

  // 3. 若触发了「保存新页面 / 另存为新页面」弹窗，填入页面名称并点击保存（若重名则自动追加后缀重试）
  let finalTargetName = targetName;
  if (clickItem.mode === "saveAs") {
    if (!targetName) {
      throw new Error("当前页面需要另存为新页面，但未提供页面名称 `name`。");
    }

    // 等待弹窗挂载（React 渲染偶发超过 320ms）
    const waitDialogStart = Date.now();
    let inputReady = false;
    while (Date.now() - waitDialogStart < 2500) {
      inputReady = await pageBridge
        .evaluate<boolean>(`Boolean(document.getElementById("saveAsPage.name"))`)
        .catch(() => false);
      if (inputReady) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    if (!inputReady) {
      throw new Error("未找到保存页面弹窗中的名称输入框 (#saveAsPage.name)");
    }

    const submitSaveAsName = async (
      candidateName: string
    ): Promise<{ ok: boolean; duplicateError?: boolean }> => {
      const submitRes = await pageBridge.evaluate<{
        ok: boolean;
        duplicateError?: boolean;
        reason?: string;
      }>(`(async () => {
        const norm = (s) => String(s || "").replace(/\\s+/g, " ").trim();
        const isDuplicateMsg = (msg) =>
          Boolean(msg) &&
          (msg.includes("已存在") ||
            msg.includes("已经存在") ||
            msg.includes("名称重复") ||
            /already\\s+exists/i.test(msg));
        const readDialogError = (dlg) => {
          if (!dlg) return "";
          const errs = Array.from(
            dlg.querySelectorAll('[class*="errorMessage"], [class*="error"], .p-message-error')
          )
            .filter((el) => el.getBoundingClientRect().width > 0)
            .map((el) => norm(el.innerText))
            .filter(Boolean);
          return errs.join(" | ");
        };

        const nameInput = document.getElementById("saveAsPage.name");
        if (!nameInput) {
          return { ok: false, reason: "未找到保存页面弹窗中的名称输入框 (#saveAsPage.name)" };
        }
        const proto = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value");
        if (proto && proto.set) {
          proto.set.call(nameInput, ${JSON.stringify(candidateName)});
        } else {
          nameInput.value = ${JSON.stringify(candidateName)};
        }
        nameInput.dispatchEvent(new Event("input", { bubbles: true }));
        nameInput.dispatchEvent(new Event("change", { bubbles: true }));

        // 轮询等待后端判重接口 (/pages/page) 返回与【保存】按钮启用（最多 5 秒，避免 450ms 硬等待误判）
        const waitStart = Date.now();
        let lastError = "";
        while (Date.now() - waitStart < 5000) {
          await new Promise((r) => setTimeout(r, 200));
          const dialog = nameInput.closest('[role="dialog"]');
          if (!dialog) {
            return { ok: false, reason: "保存弹窗已意外关闭" };
          }
          const errText = readDialogError(dialog);
          if (errText) lastError = errText;
          if (isDuplicateMsg(errText)) {
            return { ok: false, duplicateError: true };
          }
          const saveBtn = Array.from(dialog.querySelectorAll("button")).find(
            (b) => norm(b.innerText) === "保存"
          );
          if (!saveBtn) {
            return { ok: false, reason: "未找到弹窗中的【保存】按钮" };
          }
          if (!saveBtn.disabled) {
            saveBtn.click();
            return { ok: true };
          }
        }

        if (isDuplicateMsg(lastError)) {
          return { ok: false, duplicateError: true };
        }
        return {
          ok: false,
          reason: lastError
            ? "弹窗中的【保存】按钮处于禁用状态：" + lastError
            : "弹窗中的【保存】按钮持续禁用（等待 5 秒未启用），请检查页面名称是否合法或判重接口是否异常",
        };
      })()`);

      if (!submitRes.ok && !submitRes.duplicateError) {
        throw new Error(submitRes.reason || "保存新页面弹窗提交失败");
      }
      return submitRes;
    };

    let renameAttempt = 0;
    let submitState = await submitSaveAsName(finalTargetName);
    while (submitState.duplicateError && renameAttempt < 3) {
      renameAttempt += 1;
      const suffix = `${Date.now().toString(36).slice(-4)}${renameAttempt > 1 ? `_${renameAttempt}` : ""}`;
      finalTargetName = `${targetName}_${suffix}`;
      submitState = await submitSaveAsName(finalTargetName);
    }
    if (submitState.duplicateError) {
      throw new Error(`页面名称「${targetName}」重复且自动重命名重试 3 次后仍冲突，请手动指定唯一名称。`);
    }

    // 4. 轮询等待保存完成；若提交后才出现重名或属性校验错误，立即处理/透传，不再空等 15 秒超时
    const startTime = Date.now();
    while (Date.now() - startTime < 15000) {
      await new Promise((r) => setTimeout(r, 400));
      const state = await pageBridge
        .evaluate<{
          pageId: string;
          pageName: string;
          dialogOpen: boolean;
          duplicateError: boolean;
          dialogError?: string;
          validationDetail?: string;
        }>(`(() => {
          const norm = (s) => String(s || "").replace(/\\s+/g, " ").trim();
          const page = window.__OASIS_UI_EDITOR_BRIDGE__?.getSession?.()?.data?.page || {};
          const nameInput = document.querySelector('[role="dialog"] input#saveAsPage\\\\.name');
          const dialog = nameInput?.closest('[role="dialog"]');
          const errList = dialog
            ? Array.from(dialog.querySelectorAll('[class*="errorMessage"], [class*="error"], .p-message-error'))
                .filter((el) => el.getBoundingClientRect().width > 0)
                .map((el) => norm(el.innerText))
                .filter(Boolean)
            : [];
          const dialogError = errList.join(" | ");
          const duplicateError =
            Boolean(dialogError) &&
            (dialogError.includes("已存在") ||
              dialogError.includes("已经存在") ||
              dialogError.includes("名称重复") ||
              /already\\s+exists/i.test(dialogError));
          let validationDetail = "";
          if (dialogError && !duplicateError) {
            const bodyTail = (document.body?.innerText || "").slice(-2000);
            const matches = bodyTail.match(/There are \\d+ properties in the page that do not pass validation: \\[[^\\]]*\\]/g);
            if (matches && matches.length > 0) {
              validationDetail = matches[matches.length - 1];
            }
          }
          return {
            pageId: String(page.id || ""),
            pageName: String(page.name || ""),
            dialogOpen: Boolean(nameInput),
            duplicateError,
            dialogError,
            validationDetail,
          };
        })()`)
        .catch((err) => {
          if (isFatalCdpError(err)) {
            throw err;
          }
          return {
            pageId: "",
            pageName: "",
            dialogOpen: true,
            duplicateError: false,
            dialogError: "",
            validationDetail: "",
          };
        });

      if (state.duplicateError && renameAttempt < 3) {
        renameAttempt += 1;
        const suffix = `${Date.now().toString(36).slice(-4)}${renameAttempt > 1 ? `_${renameAttempt}` : ""}`;
        finalTargetName = `${targetName}_${suffix}`;
        await submitSaveAsName(finalTargetName);
        continue;
      }

      if (state.dialogOpen && state.dialogError && !state.duplicateError) {
        const detailSuffix = state.validationDetail ? ` (${state.validationDetail})` : "";
        throw new Error(`保存新页面失败：${state.dialogError}${detailSuffix}`);
      }

      if (!state.dialogOpen) {
        const savedName = finalTargetName;
        const resolvedId = await resolveSavedPageId(pageBridge, savedName, state.pageId);
        return {
          success: true,
          id: resolvedId,
          name: savedName,
          saveAs: true,
          message:
            savedName !== targetName
              ? `原页面名称「${targetName}」已存在，已自动重命名为「${savedName}」并另存为成功${resolvedId ? ` (id: ${resolvedId})` : ""}`
              : `页面已另存为成功 (${resolvedId ? `id: ${resolvedId}, ` : ""}name: ${savedName})`,
        };
      }
    }

    throw new Error("页面保存超时（15秒内未获取到保存后的页面 ID），请检查 IDE 页面是否有校验错误提示。");
  }

  // 4. 非另存为（覆盖更新当前已有页面）：
  // IDE 点击「保存此页面」后同样会弹出 <SaveAsPage> 确认弹窗（#saveAsPage.name 为 disabled），
  // 需等待弹窗数据加载完毕、【保存】按钮启用后再点击保存，并检测元数据版本不一致等弹窗报错。
  const waitUpdateDialogStart = Date.now();
  let updateSubmitted = false;
  while (Date.now() - waitUpdateDialogStart < 6000) {
    const dialogState = await pageBridge
      .evaluate<{
        toastError: string;
        dialogPresent: boolean;
        saveBtnReady: boolean;
        dialogError: string;
      }>(`(() => {
        const norm = (s) => String(s || "").replace(/\\s+/g, " ").trim();
        const toastErrEl = Array.from(document.querySelectorAll(".p-toast-message-error, .p-toast-message")).find((el) => {
          const t = norm(el.innerText);
          return t.includes("锁定") || t.includes("错误") || el.classList.contains("p-toast-message-error");
        });
        const toastError = toastErrEl ? norm(toastErrEl.innerText) : "";
        const dlg = Array.from(document.querySelectorAll('[role="dialog"]')).find(
          (d) => d.getBoundingClientRect().width > 0 && ((d.innerText || "").includes("保存此页面") || Boolean(d.querySelector('input#saveAsPage\\\\.name')))
        );
        if (!dlg) {
          return { toastError, dialogPresent: false, saveBtnReady: false, dialogError: "" };
        }
        const errEls = Array.from(dlg.querySelectorAll('[class*="errorMessage"]'))
          .map((e) => norm(e.innerText))
          .filter(Boolean);
        const saveBtn = Array.from(dlg.querySelectorAll("button")).find(
          (b) => norm(b.innerText) === "保存"
        );
        const saveBtnReady = Boolean(saveBtn && !saveBtn.disabled);
        if (saveBtnReady) {
          saveBtn.click();
        }
        return {
          toastError,
          dialogPresent: true,
          saveBtnReady,
          dialogError: errEls.join("；"),
        };
      })()`)
      .catch((err) => {
        if (isFatalCdpError(err)) {
          throw err;
        }
        return { toastError: "", dialogPresent: false, saveBtnReady: false, dialogError: "" };
      });

    if (dialogState.toastError) {
      const isNotLockedBySelf =
        (dialogState.toastError.includes("并未被锁定") ||
          dialogState.toastError.includes("未被锁定") ||
          /not\s+locked/i.test(dialogState.toastError)) &&
        !dialogState.toastError.includes("其他") &&
        !/locked\s+by\s+others/i.test(dialogState.toastError);

      if (
        isNotLockedBySelf &&
        options.autoLockOnUnlocked !== false &&
        !alreadyAutoLocked &&
        finalTargetName
      ) {
        const device = sessionBefore.pageDevice || "default";
        const lockRes = await pageBridge
          .evaluate<{ ok: boolean; reason?: string }>(`(async () => {
            const b = window.__OASIS_UI_EDITOR_BRIDGE__;
            if (!b || typeof b.request !== "function") {
              return { ok: false, reason: "bridge.request 不可用" };
            }
            const rid = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : String(Date.now());
            const r = await b.request({
              url: "/pages/page/" + encodeURIComponent(${JSON.stringify(finalTargetName)}) + "/" + encodeURIComponent(${JSON.stringify(device)}) + "/lock?rid=" + encodeURIComponent(rid),
              method: "PUT",
            }).catch((e) => ({ ok: false, error: String(e) }));
            if (r && r.ok === false) {
              return { ok: false, reason: String(r.error || "锁定接口返回失败") };
            }
            location.reload();
            return { ok: true };
          })()`)
          .catch((e) => ({ ok: false, reason: String(e) }));

        if (lockRes.ok) {
          const reloadStart = Date.now();
          let readyAfterLock = false;
          while (Date.now() - reloadStart < 15000) {
            await new Promise((r) => setTimeout(r, 500));
            readyAfterLock = await pageBridge
              .evaluate<boolean>(`Boolean(window.__OASIS_UI_EDITOR_BRIDGE__?.getSession?.()?.ok && document.querySelector(".tz-page-root"))`)
              .catch((err) => {
                if (isFatalCdpError(err)) {
                  throw err;
                }
                return false;
              });
            if (readyAfterLock) break;
          }
          if (readyAfterLock) {
            await waitForCanvasReveal(pageBridge, { timeoutMs: 15000 });
            await new Promise((r) => setTimeout(r, 1500));
            const retryRes = await savePageInternal(pageBridge, options, alreadySyncedMetadata, true);
            return {
              ...retryRes,
              autoLocked: true,
              message: `检测到页面「${finalTargetName}」未锁定，已自动锁定并重新保存成功 (${retryRes.id ? `id: ${retryRes.id}, ` : ""}name: ${retryRes.name})`,
            };
          }
        }
      }
      throw new Error(`保存已有页面失败：${dialogState.toastError}`);
    }
    if (dialogState.dialogError) {
      throw new Error(`保存已有页面失败：${dialogState.dialogError}`);
    }
    if (dialogState.saveBtnReady) {
      updateSubmitted = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  if (!updateSubmitted) {
    throw new Error("点击「保存此页面」后未能触发弹窗【保存】按钮（弹窗未打开或【保存】按钮持续禁用），请检查页面锁定状态或校验提示。");
  }

  // 轮询等待更新保存完成；若出现「元数据版本不一致」，自动同步 localStorage 元数据版本并刷新保留画布重存
  const startTime = Date.now();
  while (Date.now() - startTime < 15000) {
    await new Promise((r) => setTimeout(r, 350));
    const state = await pageBridge
      .evaluate<{
        pageId: string;
        pageName: string;
        dialogOpen: boolean;
        dialogError: string;
      }>(`(() => {
        const norm = (s) => String(s || "").replace(/\\s+/g, " ").trim();
        const page = window.__OASIS_UI_EDITOR_BRIDGE__?.getSession?.()?.data?.page || {};
        const dlg = Array.from(document.querySelectorAll('[role="dialog"]')).find(
          (d) => d.getBoundingClientRect().width > 0 && ((d.innerText || "").includes("保存此页面") || Boolean(d.querySelector('input#saveAsPage\\\\.name')))
        );
        if (!dlg) {
          return {
            pageId: String(page.id || ""),
            pageName: String(page.name || ""),
            dialogOpen: false,
            dialogError: "",
          };
        }
        const errTexts = Array.from(dlg.querySelectorAll('[class*="errorMessage"]'))
          .map((e) => norm(e.innerText))
          .filter(Boolean);
        const fullText = norm(dlg.innerText);
        let dialogError = errTexts.join("；");
        if (!dialogError && (fullText.includes("元数据版本") && fullText.includes("不一致"))) {
          dialogError = fullText;
        }
        return {
          pageId: String(page.id || ""),
          pageName: String(page.name || ""),
          dialogOpen: true,
          dialogError,
        };
      })()`)
      .catch((err) => {
        if (isFatalCdpError(err)) {
          throw err;
        }
        return { pageId: "", pageName: "", dialogOpen: true, dialogError: "" };
      });

    if (state.dialogError) {
      const mismatch = parseMetadataVersionMismatch(state.dialogError);
      const allowAutoSync = options.autoSyncMetadataVersion !== false;
      if (mismatch && allowAutoSync && !alreadySyncedMetadata) {
        // 同步 localStorage["ui_editor.savedNodes"] 中的 ROOT.root.version 为服务端最新版本并刷新恢复画布
        // 刷新前先确保当前画布已完成分帧 reveal，并避免将陈旧的 hidden:true 缓存重载回画布
        await waitForCanvasReveal(pageBridge, { timeoutMs: 12000 });
        const synced = await pageBridge
          .evaluate<{ ok: boolean; reason?: string }>(`(() => {
            try {
              const raw = localStorage.getItem("ui_editor.savedNodes");
              if (!raw) return { ok: false, reason: "localStorage 中不存在 ui_editor.savedNodes" };
              const saved = JSON.parse(raw);
              const rootMeta = saved?.metadata?.nodes?.ROOT?.root;
              if (!rootMeta || typeof rootMeta !== "object") {
                return { ok: false, reason: "ui_editor.savedNodes 中缺少 ROOT 元数据" };
              }
              const liveNodes = window.__OASIS_UI_EDITOR_BRIDGE__?.getSnapshot?.()?.data?.serializedNodes;
              if (liveNodes && saved?.serializedNodes && typeof saved.serializedNodes === "object") {
                for (const [id, savedNode] of Object.entries(saved.serializedNodes)) {
                  if (
                    savedNode &&
                    typeof savedNode === "object" &&
                    savedNode.hidden === true &&
                    liveNodes[id] &&
                    liveNodes[id].hidden !== true
                  ) {
                    savedNode.hidden = false;
                  }
                }
              }
              rootMeta.version = ${JSON.stringify(mismatch.remoteVersion)};
              localStorage.setItem("ui_editor.savedNodes", JSON.stringify(saved));
              location.reload();
              return { ok: true };
            } catch (e) {
              return { ok: false, reason: String(e?.message || e) };
            }
          })()`)
          .catch((e) => ({ ok: false, reason: String(e?.message || e) }));

        if (!synced.ok) {
          throw new Error(
            `保存已有页面失败：${state.dialogError}（尝试自动同步元数据版本失败：${synced.reason || "未知原因"}）`
          );
        }

        // 等待页面重新加载且 Bridge 就绪（最多 15 秒）
        await new Promise((r) => setTimeout(r, 1200));
        const reloadStart = Date.now();
        let bridgeReady = false;
        while (Date.now() - reloadStart < 15000) {
          bridgeReady = await pageBridge
            .evaluate<boolean>(`Boolean(window.__OASIS_UI_EDITOR_BRIDGE__?.getSession?.()?.ok && document.querySelector(".tz-page-root"))`)
            .catch((err) => {
              if (isFatalCdpError(err)) {
                throw err;
              }
              return false;
            });
          if (bridgeReady) break;
          await new Promise((r) => setTimeout(r, 400));
        }
        if (!bridgeReady) {
          throw new Error(
            `检测到元数据版本不一致 (${mismatch.localVersion} -> ${mismatch.remoteVersion}) 并刷新同步画布后，IDE 未能在 15 秒内重新就绪，请检查浏览器状态后重试保存。`
          );
        }

        // 等待 IDE 异步反序列化分帧渲染完全结束，且 RTK Query 页面锁定状态落稳后再触发保存
        await waitForCanvasReveal(pageBridge, { timeoutMs: 15000 });
        await new Promise((r) => setTimeout(r, 1800));

        const retryRes = await savePageInternal(pageBridge, options, true, alreadyAutoLocked);
        return {
          ...retryRes,
          metadataSynced: {
            from: mismatch.localVersion,
            to: mismatch.remoteVersion,
          },
          message: `检测到服务端元数据版本 (${mismatch.remoteVersion}) 与当前版本 (${mismatch.localVersion}) 不一致，已保留当前画布修改、自动同步元数据版本并重新保存成功 (${retryRes.id ? `id: ${retryRes.id}, ` : ""}name: ${retryRes.name})`,
        };
      }

      throw new Error(`保存已有页面失败：${state.dialogError}`);
    }

    if (!state.dialogOpen) {
      const savedName = state.pageName || finalTargetName;
      const resolvedId = await resolveSavedPageId(
        pageBridge,
        savedName,
        state.pageId || sessionBefore.pageId
      );
      return {
        success: true,
        id: resolvedId,
        name: savedName,
        saveAs: false,
        message: `页面已保存成功 (${resolvedId ? `id: ${resolvedId}, ` : ""}name: ${savedName})`,
      };
    }
  }

  throw new Error("页面保存超时（15秒内弹窗未关闭），请检查 IDE 页面是否有校验错误或元数据版本不一致提示。");
}

export interface OpenExistingPageOptions extends OpenBlankCanvasOptions {
  /** 要打开的已有页面名称 */
  name: string;
  /** 适用设备，默认 "default" */
  device?: string;
  /** 打开后是否自动调用锁定接口，避免后续保存报“页面并未被锁定”（默认 true） */
  autoLock?: boolean;
  /** 当目标页面已在当前画布打开时，是否强制从服务端重新加载（默认 false） */
  reload?: boolean;
}

export interface OpenExistingPageResult {
  success: boolean;
  name: string;
  device: string;
  nodeCount: number;
  locked: boolean;
  reloaded?: boolean;
  hiddenNodeCount?: number;
  confirmedDialogs?: string[];
  message: string;
}

/**
 * 在 Oasis IDE 中按页面名称打开已有页面进入画布编辑态，并可选自动锁定该页面。
 */
export async function openExistingPage(
  pageBridge: PageBridge,
  options: OpenExistingPageOptions
): Promise<OpenExistingPageResult> {
  const targetName = (options.name || "").trim();
  const device = (options.device || "default").trim() || "default";
  if (!targetName) {
    throw new Error("open_page 必须提供要打开的页面名称 name。");
  }

  // 1. 确保 IDE 页面已就绪并完成登录
  await ensureIdeReady(pageBridge, options);

  // 2. 若当前画布已经打开了目标页面，直接确认锁定并返回
  const currentInfo = await pageBridge
    .evaluate<{ currentName: string; nodeCount: number }>(`(() => {
      const b = window.__OASIS_UI_EDITOR_BRIDGE__;
      const page = b?.getSession?.()?.data?.page || {};
      const snap = b?.getSnapshot?.()?.data;
      const nodeCount = snap?.serializedNodes ? Object.keys(snap.serializedNodes).length : 0;
      return { currentName: String(page.name || ""), nodeCount };
    })()`)
    .catch(() => ({ currentName: "", nodeCount: 0 }));

  const tryLockPage = async (): Promise<boolean> => {
    if (options.autoLock === false) return false;
    return await pageBridge
      .evaluate<boolean>(`(async () => {
        const b = window.__OASIS_UI_EDITOR_BRIDGE__;
        if (!b || typeof b.request !== "function") return false;
        const rid = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : String(Date.now());
        const r = await b.request({
          url: "/pages/page/" + encodeURIComponent(${JSON.stringify(targetName)}) + "/" + encodeURIComponent(${JSON.stringify(device)}) + "/lock?rid=" + encodeURIComponent(rid),
          method: "PUT",
        }).catch(() => null);
        return Boolean(r && r.ok !== false);
      })()`)
      .catch(() => false);
  };

  const pollIntervalMs = options.pollIntervalMs ?? 300;
  const timeoutMs = options.timeoutMs ?? 15000;
  let didReload = false;

  if (currentInfo.currentName === targetName && currentInfo.nodeCount > 0) {
    if (options.reload === true) {
      const reloadToken = `reload_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      await pageBridge
        .evaluate(`(window.__AGENT_CORE_RELOAD_TOKEN__ = ${JSON.stringify(reloadToken)}, true)`)
        .catch(() => false);
      await pageBridge.reload(true);
      didReload = true;

      const reloadStart = Date.now();
      let restoredNodeCount = 0;
      let restoredTarget = false;
      let landedWithoutTarget = false;

      while (Date.now() - reloadStart < timeoutMs) {
        await new Promise((r) => setTimeout(r, pollIntervalMs));
        const probe = await pageBridge
          .evaluate<{
            stale: boolean;
            sessionOk: boolean;
            hasPageRoot: boolean;
            pageName: string;
            nodeCount: number;
            hasPageTree: boolean;
          }>(`(() => {
            if (window.__AGENT_CORE_RELOAD_TOKEN__ === ${JSON.stringify(reloadToken)}) {
              return { stale: true, sessionOk: false, hasPageRoot: false, pageName: "", nodeCount: 0, hasPageTree: false };
            }
            const isVisible = (el) => {
              if (!el) return false;
              const r = el.getBoundingClientRect();
              return r.width > 0 && r.height > 0;
            };
            const b = window.__OASIS_UI_EDITOR_BRIDGE__;
            const session = b?.getSession?.();
            const sessionOk = Boolean(session?.ok);
            const hasPageRoot = Boolean(document.querySelector(".tz-page-root"));
            const pageName = String(session?.data?.page?.name || "");
            const snap = b?.getSnapshot?.()?.data;
            const nodeCount = snap?.serializedNodes ? Object.keys(snap.serializedNodes).length : 0;
            const hasPageTree = Array.from(
              document.querySelectorAll('[class*="pageTreeWrapper"], .p-tree, .p-menubar, [role="menubar"]')
            ).some(isVisible);
            return { stale: false, sessionOk, hasPageRoot, pageName, nodeCount, hasPageTree };
          })()`)
          .catch((err) => {
            if (isFatalCdpError(err)) {
              throw err;
            }
            return {
              stale: false,
              sessionOk: false,
              hasPageRoot: false,
              pageName: "",
              nodeCount: 0,
              hasPageTree: false,
            };
          });

        if (probe.stale) continue;

        if (probe.sessionOk && probe.hasPageRoot && probe.pageName === targetName && probe.nodeCount > 0) {
          restoredTarget = true;
          restoredNodeCount = probe.nodeCount;
          break;
        }

        if (
          (!probe.hasPageRoot && probe.hasPageTree) ||
          (probe.sessionOk && probe.hasPageRoot && probe.pageName && probe.pageName !== targetName)
        ) {
          landedWithoutTarget = true;
          break;
        }
      }

      if (restoredTarget) {
        const reveal = await waitForCanvasReveal(pageBridge, { timeoutMs });
        const locked = await tryLockPage();
        const finalNodeCount = reveal.snapshotAvailable ? reveal.nodeCount : restoredNodeCount;
        const hiddenWarning =
          reveal.snapshotAvailable && reveal.hiddenNodes.length > 0
            ? `（警告：仍有 ${reveal.hiddenNodes.length} 个节点处于 CraftJS hidden=true 状态，保存前请检查折叠区/页签可见性）`
            : "";
        return {
          success: true,
          name: targetName,
          device,
          nodeCount: finalNodeCount,
          locked,
          reloaded: true,
          ...(reveal.snapshotAvailable ? { hiddenNodeCount: reveal.hiddenNodes.length } : {}),
          message: `已从服务端重新加载页面「${targetName}」（共 ${finalNodeCount} 个节点）${locked ? "，已确保锁定" : ""}。${hiddenWarning}`,
        };
      }

      if (!landedWithoutTarget) {
        throw new Error(
          `强制重载页面「${targetName}」后，${Math.round(timeoutMs / 1000)} 秒内 IDE 未恢复就绪，请检查浏览器状态后重试。`
        );
      }
      // 重载后停留在欢迎页或其他页面，继续走下方第 3–5 步页面列表打开逻辑
    } else {
      const reveal = await waitForCanvasReveal(pageBridge, { timeoutMs });
      const locked = await tryLockPage();
      const hiddenWarning =
        reveal.snapshotAvailable && reveal.hiddenNodes.length > 0
          ? `（警告：仍有 ${reveal.hiddenNodes.length} 个节点处于 CraftJS hidden=true 状态，保存前请检查折叠区/页签可见性）`
          : "";
      return {
        success: true,
        name: targetName,
        device,
        nodeCount: reveal.snapshotAvailable ? reveal.nodeCount : currentInfo.nodeCount,
        locked,
        ...(reveal.snapshotAvailable ? { hiddenNodeCount: reveal.hiddenNodes.length } : {}),
        message: `页面「${targetName}」已在当前画布打开（共 ${reveal.snapshotAvailable ? reveal.nodeCount : currentInfo.nodeCount} 个节点）${locked ? "，已确保锁定" : ""}；未重新拉取服务端定义，如需强制刷新请传 reload: true。${hiddenWarning}`,
      };
    }
  }

  // 3. 确保「页面列表」面板可见（若不可见，通过顶栏【视图 -> 页面列表】展开）
  await pageBridge.evaluate(`(async () => {
    const norm = (s) => String(s || "").replace(/\\s+/g, " ").trim();
    const isVisible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const hasPageTree = () =>
      Array.from(document.querySelectorAll('[class*="pageTreeWrapper"], .p-tree')).some(isVisible);

    if (hasPageTree()) return true;

    const menuLinks = Array.from(document.querySelectorAll('.p-menubar .p-menuitem-link, [role="menubar"] [role="menuitem"]')).filter(isVisible);
    const viewMenu = menuLinks.find((el) => norm(el.innerText) === "视图" || norm(el.innerText) === "View");
    if (viewMenu) {
      viewMenu.click();
      await new Promise((r) => setTimeout(r, 300));
      const items = Array.from(document.querySelectorAll('.p-submenu-list .p-menuitem-link, [role="menuitem"]')).filter(isVisible);
      const pageListItem = items.find((el) => norm(el.innerText).includes("页面列表") || norm(el.innerText).toLowerCase().includes("page list"));
      if (pageListItem) {
        pageListItem.click();
        await new Promise((r) => setTimeout(r, 400));
      }
    }
    return hasPageTree();
  })()`);

  // 4. 在页面列表过滤框输入目标名称并双击匹配节点
  const clickResult = await pageBridge.evaluate<{ ok: boolean; matched?: string; reason?: string }>(`(async () => {
    const norm = (s) => String(s || "").replace(/\\s+/g, " ").trim();
    const isVisible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const target = ${JSON.stringify(targetName)};

    const treeContainer =
      Array.from(document.querySelectorAll('[class*="PageList_wrapper"], [class*="pageTreeWrapper"]')).find(isVisible) ||
      Array.from(document.querySelectorAll(".p-tree")).find(isVisible)?.parentElement;

    if (!treeContainer) {
      return { ok: false, reason: "未找到可见的 IDE「页面列表」面板，请确认已进入 IDE 工作台并展开页面列表。" };
    }

    const filterInput = Array.from(treeContainer.querySelectorAll("input")).find(isVisible);
    if (filterInput) {
      const proto = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value");
      if (proto?.set) proto.set.call(filterInput, target);
      else filterInput.value = target;
      filterInput.dispatchEvent(new Event("input", { bubbles: true }));
      filterInput.dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 450));
    }

    const contentCandidates = Array.from(
      treeContainer.querySelectorAll(".p-treenode-content")
    ).filter(isVisible);
    const candidates =
      contentCandidates.length > 0
        ? contentCandidates
        : Array.from(treeContainer.querySelectorAll('[role="treeitem"]')).filter(isVisible);

    const exact = candidates.find((el) => {
      const txt = norm(el.innerText);
      return txt === target || txt.startsWith(target + " ") || txt.startsWith(target + "(");
    });
    const partial = exact || candidates.find((el) => norm(el.innerText).includes(target));

    if (!partial) {
      return { ok: false, reason: "在页面列表中未找到页面「" + target + "」" };
    }

    const dblClickTarget =
      (typeof partial.matches === "function" && partial.matches(".p-treenode-content")
        ? partial
        : typeof partial.querySelector === "function"
          ? partial.querySelector(".p-treenode-content")
          : null) || partial;

    dblClickTarget.scrollIntoView({ block: "center", inline: "nearest" });
    dblClickTarget.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));

    return { ok: true, matched: norm(dblClickTarget.innerText) };
  })()`);

  if (!clickResult.ok) {
    throw new Error(clickResult.reason || `打开页面「${targetName}」失败`);
  }

  // 5. 轮询等待画布加载目标页面完成；期间持续检测并确认异步弹出的锁定/载入替换确认弹窗
  const confirmCooldownMs = options.confirmCooldownMs ?? 1500;
  const confirmState: ConfirmDialogPollState = {
    lastSignature: "",
    lastClickedAt: 0,
    confirmedDialogs: [],
  };

  const startTime = Date.now();
  while (Date.now() - startTime < timeoutMs) {
    const confirmRes = await tryAcceptConfirmDialog(
      pageBridge,
      confirmState,
      OPEN_PAGE_CONFIRM_KEYWORDS,
      confirmCooldownMs
    );
    if (confirmRes.clicked) {
      await new Promise((r) => setTimeout(r, pollIntervalMs));
      continue;
    }

    const loaded = await pageBridge
      .evaluate<{ matched: boolean; nodeCount: number }>(`(() => {
        const b = window.__OASIS_UI_EDITOR_BRIDGE__;
        if (!b || typeof b.getSession !== "function") return { matched: false, nodeCount: 0 };
        const page = b.getSession()?.data?.page || {};
        const snap = b.getSnapshot?.()?.data;
        const nodeCount = snap?.serializedNodes ? Object.keys(snap.serializedNodes).length : 0;
        return {
          matched: String(page.name || "") === ${JSON.stringify(targetName)} && nodeCount > 0,
          nodeCount,
        };
      })()`)
      .catch((err) => {
        if (isFatalCdpError(err)) {
          throw err;
        }
        return { matched: false, nodeCount: 0 };
      });

    if (loaded.matched) {
      const reveal = await waitForCanvasReveal(pageBridge, { timeoutMs: 15000 });
      const locked = await tryLockPage();
      const finalNodeCount = reveal.snapshotAvailable ? reveal.nodeCount : loaded.nodeCount;
      const hiddenWarning =
        reveal.snapshotAvailable && reveal.hiddenNodes.length > 0
          ? `（警告：仍有 ${reveal.hiddenNodes.length} 个节点处于 CraftJS hidden=true 状态，保存前请检查折叠区/页签可见性）`
          : "";
      return {
        success: true,
        name: targetName,
        device,
        nodeCount: finalNodeCount,
        locked,
        ...(didReload ? { reloaded: true } : {}),
        ...(reveal.snapshotAvailable ? { hiddenNodeCount: reveal.hiddenNodes.length } : {}),
        ...(confirmState.confirmedDialogs.length > 0
          ? { confirmedDialogs: confirmState.confirmedDialogs }
          : {}),
        message: didReload
          ? `已从服务端重新加载并打开页面「${targetName}」（共 ${finalNodeCount} 个节点）${locked ? "并自动锁定" : ""}。${hiddenWarning}`
          : `已成功打开已有页面「${targetName}」（共 ${finalNodeCount} 个节点）${locked ? "并自动锁定" : ""}。${hiddenWarning}`,
      };
    }

    await new Promise((r) => setTimeout(r, pollIntervalMs));
  }

  throw new Error(`双击打开页面「${targetName}」后，15 秒内画布未完成加载，请检查 IDE 页面是否弹出锁定提示或网络异常。`);
}

export interface DeletePageOptions extends OpenBlankCanvasOptions {
  /** 要删除的页面名称 */
  name: string;
  /** 适用设备类型，默认 "default" */
  device?: string;
  /** 是否已获用户明确确认；默认 false（仅预览待删目标并返回 confirmation_required，不执行删除） */
  confirm?: boolean;
}

export type DeletePageStatus = "confirmation_required" | "deleted" | "not_found";

export interface DeletePageResult {
  success: boolean;
  status: DeletePageStatus;
  name: string;
  device: string;
  pageId?: string;
  lockOwner?: string;
  autoLocked?: boolean;
  message: string;
}

/**
 * 在 Oasis IDE 中删除指定页面（官方接口：DELETE /pages/page/{name}/{device}）。
 * 默认 confirm=false 仅查询并返回待删除页面信息，需用户明确确认后再传 confirm=true 执行真实删除。
 * 若服务端提示页面未锁定（非他人锁定），自动锁定后重试删除。
 */
export async function deletePage(
  pageBridge: PageBridge,
  options: DeletePageOptions
): Promise<DeletePageResult> {
  const targetName = (options.name || "").trim();
  const device = (options.device || "default").trim() || "default";
  const confirmed = options.confirm === true;

  if (!targetName) {
    throw new Error("delete_page 必须提供要删除的页面名称 name。");
  }

  await ensureIdeReady(pageBridge, options);

  const rawResult = await pageBridge.evaluate<{
    ok: boolean;
    status?: DeletePageStatus;
    pageId?: string;
    lockOwner?: string;
    autoLocked?: boolean;
    error?: string;
  }>(`(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const getBridge = async (waitMs = 2500) => {
      const deadline = Date.now() + waitMs;
      while (Date.now() < deadline) {
        const cur = window.__OASIS_UI_EDITOR_BRIDGE__;
        if (cur && typeof cur.request === "function") {
          try {
            const av = cur.getAvailability?.();
            if (!av || av.ok !== false) return cur;
          } catch {}
        }
        await sleep(50);
      }
      return window.__OASIS_UI_EDITOR_BRIDGE__;
    };

    const b0 = await getBridge(1500);
    if (!b0 || typeof b0.request !== "function") {
      return {
        ok: false,
        error: "当前 IDE 画布 Bridge 尚未就绪（可能停留在欢迎页）。请先调用 open_blank_canvas 或 open_page 进入画布后再调用 delete_page。",
      };
    }

    const genRid = () =>
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : String(Date.now()) + "-" + Math.random().toString(36).slice(2, 8);

    const name = ${JSON.stringify(targetName)};
    const dev = ${JSON.stringify(device)};
    const doConfirm = ${JSON.stringify(confirmed)};

    // 1. 查询页面是否存在及其元数据
    const getResp = await (await getBridge()).request({
      url: "/pages/page?name=" + encodeURIComponent(name) + "&device=" + encodeURIComponent(dev) + "&rid=" + encodeURIComponent(genRid()),
      method: "GET",
    }).catch((e) => ({ ok: false, message: String(e) }));

    const pageData = getResp?.data;
    const hasPage = Boolean(
      getResp &&
      getResp.ok !== false &&
      pageData &&
      (pageData.id || pageData.data || pageData.name === name)
    );

    if (!hasPage) {
      return {
        ok: false,
        status: "not_found",
      };
    }

    let parsedInner = null;
    try {
      parsedInner = typeof pageData.data === "string" ? JSON.parse(pageData.data) : pageData.data;
    } catch {}
    const pageId = String(pageData.id || "").trim() || undefined;
    const lockOwner = String(
      parsedInner?.lockOwnerFullName || parsedInner?.lockOwner || ""
    ).trim() || undefined;

    if (!doConfirm) {
      return {
        ok: false,
        status: "confirmation_required",
        pageId,
        lockOwner,
      };
    }

    // 2. 执行删除（遇到未锁定错误时自动锁定并重试，他人锁定则直接报错）
    const sendDelete = async () => {
      const b = await getBridge();
      return await b.request({
        url: "/pages/page/" + encodeURIComponent(name) + "/" + encodeURIComponent(dev) + "?rid=" + encodeURIComponent(genRid()),
        method: "DELETE",
      });
    };

    let delResp = await sendDelete().catch((e) => ({ ok: false, message: String(e) }));
    let autoLocked = false;

    if (!delResp || delResp.ok === false) {
      const errMsg = String(delResp?.message || delResp?.data?.message || delResp?.error || "");
      const isLockedByOthers = /他人|其他用户|other user|locked by/i.test(errMsg);
      const isUnlockedErr = !isLockedByOthers && /未锁定|请先锁定|not locked|lock/i.test(errMsg);
      if (isUnlockedErr) {
        const bLock = await getBridge();
        const lockResp = await bLock.request({
          url: "/pages/page/" + encodeURIComponent(name) + "/" + encodeURIComponent(dev) + "/lock?rid=" + encodeURIComponent(genRid()),
          method: "PUT",
        }).catch(() => null);
        if (lockResp && lockResp.ok !== false) {
          autoLocked = true;
          delResp = await sendDelete().catch((e) => ({ ok: false, message: String(e) }));
        }
      }
    }

    if (!delResp || delResp.ok === false) {
      const errMsg = String(delResp?.message || delResp?.data?.message || delResp?.error || "删除页面接口返回失败");
      return {
        ok: false,
        pageId,
        lockOwner,
        error: errMsg,
      };
    }

    return {
      ok: true,
      status: "deleted",
      pageId,
      lockOwner,
      autoLocked,
    };
  })()`);

  if (rawResult.status === "not_found") {
    return {
      success: false,
      status: "not_found",
      name: targetName,
      device,
      message: `未找到页面「${targetName}」（device=${device}），可能已被删除或名称不匹配。`,
    };
  }

  if (rawResult.status === "confirmation_required") {
    const metaParts = [
      `device=${device}`,
      ...(rawResult.pageId ? [`id=${rawResult.pageId}`] : []),
      ...(rawResult.lockOwner ? [`锁定人=${rawResult.lockOwner}`] : []),
    ];
    return {
      success: false,
      status: "confirmation_required",
      name: targetName,
      device,
      ...(rawResult.pageId ? { pageId: rawResult.pageId } : {}),
      ...(rawResult.lockOwner ? { lockOwner: rawResult.lockOwner } : {}),
      message: `⚠️ 删除页面操作不可逆。即将永久删除页面「${targetName}」（${metaParts.join("，")}）。请先向用户展示上述信息并等待用户明确确认后，再携带 confirm: true 重新调用 delete_page。`,
    };
  }

  if (!rawResult.ok) {
    throw new Error(`删除页面「${targetName}」失败: ${rawResult.error || "未知错误"}`);
  }

  return {
    success: true,
    status: "deleted",
    name: targetName,
    device,
    ...(rawResult.pageId ? { pageId: rawResult.pageId } : {}),
    ...(rawResult.autoLocked ? { autoLocked: true } : {}),
    message: `已永久删除页面「${targetName}」（device=${device}${rawResult.pageId ? `，id=${rawResult.pageId}` : ""}）${rawResult.autoLocked ? "（已自动锁定后删除）" : ""}。`,
  };
}
