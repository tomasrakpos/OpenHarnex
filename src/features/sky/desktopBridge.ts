// Typed bridge to the Electron preload (`window.skyDesktop`).
// On the web there is no bridge: SkyHarnex stays hidden/disabled and the
// agent refuses to run instead of pretending to control the screen.
//
// Preview builds (`VITE_SKY_PREVIEW=1`, dev/preview only) substitute a
// mock bridge so the SkyHarnex UI can be reviewed in a plain browser.
// The mock never controls anything: captures return null, execution is a
// no-op, and the overlay is rendered inline by SkyLauncher.
import type { SkyAction, SkyFrame, SkyWindowInfo } from "./types";

export interface SkyDesktopBridge {
  readonly isDesktop: true;
  /** Capture the target window (or primary screen) as a masked JPEG frame. */
  capture(opts?: { title?: string; privateApp?: string }): Promise<SkyFrame | null>;
  listWindows(): Promise<SkyWindowInfo[]>;
  /** Execute one schema-validated action via the native helper. */
  execute(action: SkyAction): Promise<{ ok: boolean; detail?: string }>;
  /**
   * Latch the native helper's kill switch NOW (renderer Stop button): any
   * queued type/key/scroll/drag input is dropped. Optional for safety — the
   * renderer proceeds when absent.
   */
  requestKillSwitch?(): Promise<void>;
  pingHelper(): Promise<{ ok: boolean; version?: string; detail?: string }>;
  /** Load a ggml whisper model into the helper's built-in STT runtime. */
  sttLoad?(payload: { modelPath?: string; language?: string }): Promise<{ ok: boolean; detail?: string; path?: string }>;
  /**
   * Transcribe one PCM16/16 kHz mono clip (base64) with the built-in
   * whisper runtime — audio never leaves the machine.
   */
  sttTranscribe?(payload: {
    pcm16Base64: string;
    language?: string;
  }): Promise<{ ok: boolean; text?: string; detail?: string }>;
  /**
   * Download a ggml model into the app data dir (default:
   * large-v3-turbo-q5_0). Optional; the user may instead point the
   * settings at their own ggml file.
   */
  sttDownloadModel?(payload: { url?: string }): Promise<{ ok: boolean; path?: string; detail?: string }>;
  /** Live download progress for the model fetch. */
  onSttDownloadProgress?(cb: (info: { received: number; total: number; done?: boolean }) => void): () => void;
  /** Show/hide the floating overlay window (no focus steal). */
  setOverlayVisible(visible: boolean): Promise<void>;
  /**
   * In-app updater (desktop installed builds only). Status is pushed via
   * onUpdateStatus; checkUpdates triggers a manual check; installUpdate
   * restarts into the downloaded update. Optional for safety.
   */
  getUpdateStatus?(): Promise<SkyUpdateStatus>;
  checkUpdates?(): Promise<SkyUpdateStatus>;
  installUpdate?(): Promise<boolean>;
  onUpdateStatus?(cb: (status: SkyUpdateStatus) => void): () => void;
  /**
   * Resize the overlay window for its current state (logo chip / slim bar /
   * quick-settings panel), keeping it top-center. Optional for safety: the
   * renderer proceeds without it when absent.
   */
  setOverlaySize?(size: "chip" | "bar" | "panel"): Promise<void>;
  /**
   * Let mouse clicks pass THROUGH the overlay window to the app beneath
   * (navbar, credits menu) while still forwarding hover so the renderer can
   * re-enable capture over the icon/box. Optional; no-op when absent.
   */
  setOverlayClickThrough?(enabled: boolean): Promise<void>;
  /** Subscribe to the global Esc×2 kill switch fired by the native helper. */
  onKillSwitch(cb: () => void): () => void;
  /**
   * Open an OAuth authorization URL in a dedicated child window (desktop
   * Google sign-in). The result URL (`openharnex://auth/callback?…`) is
   * delivered to onOAuthCallback subscribers; no token is handled by Main.
   */
  openOAuth(url: string): Promise<void>;
  /** Subscribe to OAuth callback URLs from the desktop auth window. */
  onOAuthCallback(cb: (url: string) => void): () => void;
}

declare global {
  interface Window {
    skyDesktop?: SkyDesktopBridge;
  }
}

/** Live state of the in-app updater (mirrors desktop/main.js). */
export type SkyUpdateStatus = {
  state: "idle" | "checking" | "downloading" | "ready" | "uptodate" | "error" | "unsupported";
  version?: string | null;
  percent?: number | null;
  /** One short, secret-free line — a code like `net:unreachable`, `http:403:github`, or a truncated first line. */
  detail?: string | null;
  /** Full single-line message, capped; shown collapsed as technical details only. */
  technical?: string | null;
  current?: string;
};

const PREVIEW_OVERLAY_EVENT = "sky:preview-overlay";

function createPreviewBridge(): SkyDesktopBridge {
  return {
    isDesktop: true,
    capture: async () => null,
    listWindows: async () => [],
    execute: async () => ({ ok: true }),
    requestKillSwitch: async () => undefined,
    pingHelper: async () => ({ ok: true, version: "preview" }),
    sttLoad: async () => ({ ok: false, detail: "preview" }),
    sttTranscribe: async () => ({ ok: false, detail: "preview" }),
    sttDownloadModel: async () => ({ ok: false, detail: "preview" }),
    onSttDownloadProgress: () => () => undefined,
    setOverlayVisible: async (visible) => {
      window.dispatchEvent(new CustomEvent(PREVIEW_OVERLAY_EVENT, { detail: visible }));
    },
    getUpdateStatus: async () => ({ state: "unsupported", detail: "preview" }),
    checkUpdates: async () => ({ state: "unsupported", detail: "preview" }),
    installUpdate: async () => false,
    onUpdateStatus: () => () => undefined,
    setOverlaySize: async () => undefined,
    setOverlayClickThrough: async () => undefined,
    onKillSwitch: () => () => undefined,
    openOAuth: async () => undefined,
    onOAuthCallback: () => () => undefined,
  };
}

/** True in preview builds that substitute the mock bridge (web review). */
export function isSkyPreview(): boolean {
  return (
    typeof import.meta !== "undefined" &&
    import.meta.env?.VITE_SKY_PREVIEW === "1" &&
    typeof window !== "undefined" &&
    !window.skyDesktop
  );
}

export const SKY_PREVIEW_OVERLAY_EVENT = PREVIEW_OVERLAY_EVENT;

export function skyDesktop(): SkyDesktopBridge | null {
  if (typeof window === "undefined") return null;
  if (window.skyDesktop) return window.skyDesktop;
  if (isSkyPreview()) return createPreviewBridge();
  return null;
}

export function isSkyDesktop(): boolean {
  return skyDesktop() !== null;
}
