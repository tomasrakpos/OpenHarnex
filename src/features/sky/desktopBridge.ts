// Typed bridge to the Electron preload (`window.skyDesktop`).
// On the web there is no bridge: SkyHarness stays hidden/disabled and the
// agent refuses to run instead of pretending to control the screen.
import type { SkyAction, SkyFrame, SkyWindowInfo } from "./types";

export interface SkyDesktopBridge {
  readonly isDesktop: true;
  /** Capture the target window (or primary screen) as a masked JPEG frame. */
  capture(opts?: { title?: string; privateApp?: string }): Promise<SkyFrame | null>;
  listWindows(): Promise<SkyWindowInfo[]>;
  /** Execute one schema-validated action via the native helper. */
  execute(action: SkyAction): Promise<{ ok: boolean; detail?: string }>;
  pingHelper(): Promise<{ ok: boolean; version?: string; detail?: string }>;
  /** Show/hide the floating overlay window (no focus steal). */
  setOverlayVisible(visible: boolean): Promise<void>;
  /** Subscribe to the global Esc×2 kill switch fired by the native helper. */
  onKillSwitch(cb: () => void): () => void;
}

declare global {
  interface Window {
    skyDesktop?: SkyDesktopBridge;
  }
}

export function skyDesktop(): SkyDesktopBridge | null {
  if (typeof window === "undefined") return null;
  return window.skyDesktop ?? null;
}

export function isSkyDesktop(): boolean {
  return skyDesktop() !== null;
}
