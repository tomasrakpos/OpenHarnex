// SkyHarness safety gate, kill switch and change gate.
// Concepts adopted from Freefall (MIT): deny → confirm → risk score →
// risky-name floor; Esc×2 kill switch; thumbnail-diff change gating.
// Reimplemented here in TypeScript; no Freefall source is copied.
import type { SkyAction, SkyFrame, SkyMode } from "./types";
import { GUIDE_ALLOWED_KINDS, MUTATING_KINDS } from "./types";

export type Verdict = "allow" | "confirm" | "deny";

export interface GateContext {
  mode: SkyMode;
  /** Frontmost app name (lowercase), if known. */
  frontApp?: string;
  /** UIA element name under the action point, if known. */
  targetName?: string;
  /** User turned confirmations off. */
  confirmations: boolean;
  /** Shell/terminal allowed by the user. */
  shellAllowed: boolean;
  /** Apps the user explicitly allows. */
  allowlist: string[];
  /** Apps never controlled without confirmation. */
  blocklist: string[];
}

/* ------------------------------------------------------------------ */
/* Risky words (irreversible actions only). More words = more asks.    */
/* ------------------------------------------------------------------ */

const RISKY_EN =
  /\b(send(?:s|ing)?|sent|submit(?:s|ting)?|submissions?|repl(?:y|ies|ying)|forward(?:s|ing)?|publish(?:es|ing)?|post(?:s|ing)?|tweet(?:s|ing)?|delet(?:e|es|ing|ions?)|remov(?:e|es|ing|al)|eras(?:e|es|ing|ure)|trash(?:es|ing)?|empty(?:ing)?\s+(?:the\s+)?trash|permanently|uninstall(?:s|ing)?|format|rm\s+-rf|drop\s+table|buy(?:s|ing)?|purchas(?:e|es|ing)|pay(?:s|ing)?|payments?|checkout|plac(?:e|es|ing)\s+(?:an?\s+|the\s+|your\s+)?orders?|order\s+now|transfer(?:s|ring)?|wires?|passwords?|passcodes?|passphrases?|credentials?|(?:api|secret|private)\s+keys?|unsubscrib(?:e|es|ing)|sign(?:s|ing)?[\s-]*in|log(?:s|ging)?[\s-]*in|logins?|resend(?:s|ing)?|cancel(?:s|ing|ling)?\s+(?:my\s+|the\s+|your\s+)?(?:subscriptions?|membership|plan|account|order))\b/i;

const RISKY_FA =
  /ارسال|ارسال کن|بفرست|فرستادن|حذف|پاک کن|پاک کردن|خرید|پرداخت|پرداخت کن|انتشار|منتشر کن|انتقال|حواله|کلمه عبور|رمز عبور|رمز|ورود|ثبت‌نام|لغو اشتراک|سفارش|تسویه|امضا|تأیید خرید|حذف دائمی|فرمت/;

const RISKY_I18N =
  /\b(envía|enviar|borra|borrar|elimina|eliminar|compra|comprar|paga|pagar|publica|publicar|contraseña|envoie|envoyer|supprime|supprimer|efface|effacer|achète|acheter|paie|payer|publie|publier|paiement|mot de passe|sende|senden|schick|schicken|lösche|löschen|kaufe|kaufen|bezahle|bezahlen|zahlung|passwort|kennwort|anmelden|envie|apague|apagar|exclua|excluir|compre|pague|publique|senha|pagamento|отправь|отправить|удали|удалить|купи|купить|оплати|оплатить|пароль|войти|вход)\b/i;

const RISKY_I18N_PLAIN =
  /أرسل|ارسل|احذف|امسح|اشتر|ادفع|انشر|حذف|إرسال|ارسال|دفع|شراء|نشر|إزالة|ازالة|حوالة|كلمة المرور|تسجيل الدخول|भेज|हटा|मिटा|डिलीट|खरीद|भुगतान|पासवर्ड|发送|删除|购买|付款|支付|发布|转账|提交|登录|密码|送信|送って|削除|購入|支払|投稿|送金|ログイン|パスワード|보내|전송|삭제|구매|결제|게시|송금|제출|로그인|비밀번호/;

const BACKS_OUT =
  /^(cancel|no|not now|don't|keep|close|back|dismiss|never mind|لغو|بستن|نه|انصراف|إلغاء|الغاء|إغلاق|اغلاق|لا|отмена|отменить|закрыть|нет|cancelar|cerrar|annuler|fermer|non|abbrechen|schließen|nein|fechar|não|取消|关闭|否|キャンセル|閉じる|いいえ|취소|닫기|아니요)$/i;

/** True when the text names an irreversible action. */
export function isRiskyText(text: string): boolean {
  if (!text) return false;
  return RISKY_EN.test(text) || RISKY_FA.test(text) || RISKY_I18N.test(text) || RISKY_I18N_PLAIN.test(text);
}

/** True when the text backs out of a dialog (Cancel/No/Keep…). */
export function backsOut(text: string): boolean {
  return BACKS_OUT.test(text.trim());
}

/* ------------------------------------------------------------------ */
/* Hard deny rules                                                     */
/* ------------------------------------------------------------------ */

const SHELL_PIPE =
  /\b(curl|wget)\b[^|\n]*\|\s*(?:(?:ba|z|da|k|a|c|tc|mk|ya)?sh|fish|pwsh|powershell|python[0-9.]*|perl[0-9.]*|ruby|node(?:js)?|php[0-9.]*)\b/i;

const SUDO_TYPE = /\bsudo\b/i;

const DESTRUCTIVE_COMBOS: ReadonlyArray<ReadonlySet<string>> = [
  new Set(["ctrl", "shift", "delete"]),
  new Set(["shift", "delete"]),
  new Set(["ctrl", "shift", "x"]),
  new Set(["ctrl", "w"]),
  new Set(["ctrl", "q"]),
  new Set(["ctrl", "shift", "q"]),
  new Set(["cmd", "q"]),
  new Set(["cmd", "w"]),
  new Set(["alt", "f4"]),
];

function isDestructiveCombo(keys: string[]): boolean {
  const set = new Set(keys.map((k) => k.toLowerCase()));
  return DESTRUCTIVE_COMBOS.some((combo) => combo.size === set.size && [...combo].every((k) => set.has(k)));
}

/** Apps that are never controlled without confirmation (browsers, password
 *  managers, terminals, Windows settings). Reading/opening/closing them
 *  with confirmation is allowed; typing/clicking is not. */
export const DEFAULT_BLOCKLIST = [
  "chrome",
  "msedge",
  "firefox",
  "brave",
  "opera",
  "vivaldi",
  "1password",
  "bitwarden",
  "dashlane",
  "keepass",
  "keepassxc",
  "lastpass",
  "windows terminal",
  "wt",
  "cmd",
  "powershell",
  "pwsh",
  "conhost",
  "systemsettings",
  "settings",
  "control panel",
  "registry editor",
  "regedit",
];

export function isBlockedApp(app: string | undefined, ctx: GateContext): boolean {
  if (!app) return false;
  const name = app.toLowerCase();
  if (ctx.allowlist.some((a) => a.toLowerCase() === name)) return false;
  const list = ctx.blocklist.length > 0 ? ctx.blocklist : DEFAULT_BLOCKLIST;
  return list.some((a) => a.toLowerCase() === name);
}

/* ------------------------------------------------------------------ */
/* The gate                                                            */
/* ------------------------------------------------------------------ */

export interface GateResult {
  verdict: Verdict;
  reason: string;
}

export function gateAction(action: SkyAction, ctx: GateContext): GateResult {
  // 0. Guide / dry-run: mutating actions never run.
  if (ctx.mode === "guide" || ctx.mode === "dry-run") {
    if (MUTATING_KINDS.has(action.kind)) {
      return { verdict: "deny", reason: `mode ${ctx.mode} never acts` };
    }
    if (!GUIDE_ALLOWED_KINDS.has(action.kind)) {
      return { verdict: "deny", reason: `mode ${ctx.mode} only shows` };
    }
    return { verdict: "allow", reason: "show-only" };
  }

  // 1. Hard deny: dangerous shell text, typing into a terminal.
  if (action.kind === "type") {
    if (SHELL_PIPE.test(action.text)) {
      return { verdict: "deny", reason: "piping a download into a shell" };
    }
    if (!ctx.shellAllowed && SUDO_TYPE.test(action.text) && isBlockedApp(ctx.frontApp, ctx)) {
      return { verdict: "deny", reason: "sudo in a terminal" };
    }
  }
  if (action.kind === "key" && isDestructiveCombo(action.keys)) {
    // Delete/quit/close combos always ask (even with confirmations off).
    return { verdict: "confirm", reason: "destructive key combo" };
  }

  // 2. Blocked apps: no typing/clicking without confirmation.
  if (isBlockedApp(ctx.frontApp, ctx) && (action.kind === "type" || action.kind === "click" || action.kind === "double_click" || action.kind === "right_click" || action.kind === "key" || action.kind === "drag")) {
    return { verdict: "confirm", reason: `blocked app: ${ctx.frontApp}` };
  }

  // 3. Always-confirm: typed text with a line break (presses Return mid-text).
  if (action.kind === "type" && /[\n\r]/.test(action.text)) {
    return { verdict: "confirm", reason: "text contains a newline (sends)" };
  }

  // 4. Risky-name floor: the element the action lands on names an
  //    irreversible action. A low decider score never overrides this.
  const targetText =
    ctx.targetName ??
    (action.kind === "type" ? action.text : action.kind === "open_app" ? action.name : action.kind === "focus_window" ? action.title : "");
  if (targetText && isRiskyText(targetText) && !backsOut(targetText)) {
    return { verdict: "confirm", reason: `risky target: ${targetText.slice(0, 60)}` };
  }

  // 5. Clipboard writes and URL launches ask when confirmations are on.
  if ((action.kind === "write_clipboard" || action.kind === "launch_url") && ctx.confirmations) {
    return { verdict: "confirm", reason: action.kind };
  }

  return { verdict: "allow", reason: "ok" };
}

/* ------------------------------------------------------------------ */
/* Kill switch: Esc twice within 1 s stops everything.                 */
/* ------------------------------------------------------------------ */

export class KillSwitch {
  private lastEsc: number | null = null;
  private stoppedFlag = false;
  reason: string | null = null;

  constructor(private windowMs = 1000) {}

  /** Feed an Esc key-down at time t (ms). True when this triggers stop. */
  onEscape(t: number): boolean {
    if (this.lastEsc !== null && t - this.lastEsc >= 0 && t - this.lastEsc <= this.windowMs) {
      this.trigger("Esc pressed twice");
      this.lastEsc = null;
      return true;
    }
    this.lastEsc = t;
    return false;
  }

  trigger(reason: string): void {
    if (!this.stoppedFlag) {
      this.reason = reason;
      this.stoppedFlag = true;
    }
  }

  get stopped(): boolean {
    return this.stoppedFlag;
  }

  reset(): void {
    this.lastEsc = null;
    this.stoppedFlag = false;
    this.reason = null;
  }
}

/* ------------------------------------------------------------------ */
/* Change gate: keep a frame only when it changed (or heartbeat).      */
/* ------------------------------------------------------------------ */

export class ChangeGate {
  private lastThumb: Uint8Array | null = null;
  private lastKeptAt: number | null = null;

  constructor(
    private threshold = 1.5,
    private heartbeatMs = 2000,
  ) {}

  /** Score = mean absolute difference of two grayscale thumbnails (0..255). */
  static diffScore(a: Uint8Array | null, b: Uint8Array): number {
    if (!a || a.length !== b.length || a.length === 0) return 255;
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += Math.abs(a[i]! - b[i]!);
    return sum / a.length;
  }

  /** Returns (keep, changed, score). */
  check(thumb: Uint8Array, t: number): { keep: boolean; changed: boolean; score: number } {
    const score = ChangeGate.diffScore(this.lastThumb, thumb);
    const changed = score >= this.threshold;
    const heartbeat = this.lastKeptAt === null || t - this.lastKeptAt >= this.heartbeatMs;
    const keep = changed || heartbeat;
    if (keep) {
      this.lastThumb = thumb;
      this.lastKeptAt = t;
    }
    return { keep, changed, score };
  }

  reset(): void {
    this.lastThumb = null;
    this.lastKeptAt = null;
  }
}

/** Thumbnail geometry shared by makeThumbnail and frameThumbnail. */
export const THUMB_W = 96;
export const THUMB_H = 60;

/** Downscale a grayscale buffer to a 96×60 thumbnail (bilinear-ish). */
export function makeThumbnail(gray: Uint8Array, width: number, height: number): Uint8Array {
  const TW = THUMB_W;
  const TH = THUMB_H;
  const out = new Uint8Array(TW * TH);
  for (let y = 0; y < TH; y++) {
    const sy = Math.min(height - 1, Math.floor((y / TH) * height));
    for (let x = 0; x < TW; x++) {
      const sx = Math.min(width - 1, Math.floor((x / TW) * width));
      out[y * TW + x] = gray[sy * width + sx] ?? 0;
    }
  }
  return out;
}

/**
 * Grayscale 96×60 thumbnail of a captured JPEG frame, in the same value
 * space as makeThumbnail's output (luma 0..255). Resolves null when no
 * image pipeline exists (unit tests, non-DOM runtimes) — callers then skip
 * change gating entirely instead of guessing.
 */
export async function frameThumbnail(frame: SkyFrame): Promise<Uint8Array | null> {
  if (
    typeof document === "undefined" ||
    typeof createImageBitmap !== "function" ||
    typeof atob !== "function"
  ) {
    return null;
  }
  try {
    const bin = atob(frame.jpegBase64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const bmp = await createImageBitmap(new Blob([bytes], { type: frame.mimeType || "image/jpeg" }));
    try {
      const canvas = document.createElement("canvas");
      canvas.width = THUMB_W;
      canvas.height = THUMB_H;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(bmp, 0, 0, THUMB_W, THUMB_H);
      const data = ctx.getImageData(0, 0, THUMB_W, THUMB_H).data;
      const gray = new Uint8Array(THUMB_W * THUMB_H);
      for (let i = 0; i < gray.length; i++) {
        const r = data[i * 4]!;
        const g = data[i * 4 + 1]!;
        const b = data[i * 4 + 2]!;
        gray[i] = ((r * 299 + g * 587 + b * 114) / 1000) | 0;
      }
      return gray;
    } finally {
      bmp.close();
    }
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Password masking                                                    */
/* ------------------------------------------------------------------ */

export interface MaskRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** True when a UIA element looks like a password field. */
export function isPasswordElement(role: string, name: string): boolean {
  const r = role.toLowerCase();
  if (r.includes("password") || r.includes("secure")) return true;
  const n = name.toLowerCase();
  return /password|passcode|passphrase|رمز|کلمه عبور|گذرواژه|пароль|contraseña|mot de passe|passwort/.test(n);
}

/** Redact secrets from text that is about to be logged or sent. */
export function redactSecrets(text: string): string {
  return text
    .replace(/(api[_-]?key\s*[:=]\s*)\S+/gi, "$1[redacted]")
    .replace(/(bearer\s+)\S+/gi, "$1[redacted]")
    .replace(/(password\s*[:=]\s*)\S+/gi, "$1[redacted]")
    .replace(/(sk-[A-Za-z0-9_-]{8,})/g, "[redacted]");
}
