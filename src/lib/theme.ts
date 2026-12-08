// Shared logic theme; change this helper here and update callers if its contract changes.
import * as React from "react";
//
// One place that decides what theme the document is in. Everything else (the
// settings store, the nav pill's glass tone, the composer's glass tone, the
// pre-paint `theme-color` meta) reads from here instead of re-deriving it.
//
// Three sources can flip the theme, in falling order of authority:
//   1. an explicit choice in Settings   → `<html class="dark">` + `data-theme`
//   2. the OS                            → `prefers-color-scheme`
//   3. a preview override                → `?theme=dark|light` (this visit only)
//
// The inline boot script in index.html resolves (1) and (2) before first paint.
// `?theme=` is re-applied here because a URL parameter cannot live in
// localStorage without becoming a permanent choice.

export type ResolvedTheme = "dark" | "light";
export type ThemePreference = "dark" | "light" | "system";

/** `?theme=dark|light` for this visit, or null. Never persisted. */
export function readForcedTheme(): ResolvedTheme | null {
  if (typeof window === "undefined") return null;
  try {
    const value = new URLSearchParams(window.location.search).get("theme");
    return value === "dark" || value === "light" ? value : null;
  } catch {
    return null;
  }
}

/** The document's class list, not the stored preference: theme === "system" needs the OS. */
export function documentTheme(): ResolvedTheme {
  if (typeof document === "undefined") return "light";
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

/**
 * Force a theme for the current visit (no persistence) and return the previous
 * value so a caller can undo it — used by the preview harness and by
 * `?theme=` links.
 */
export function setDocumentTheme(theme: ResolvedTheme): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.classList.toggle("dark", theme === "dark");
  root.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", theme === "dark" ? "#0b0716" : "#f6f7fb");
}

export function toggleDocumentTheme(): ResolvedTheme {
  const next: ResolvedTheme = documentTheme() === "dark" ? "light" : "dark";
  setDocumentTheme(next);
  return next;
}

/**
 * Follow `<html class>` (and the OS, while `theme === "system"`) without a
 * remount, so glass materials re-calibrate the moment the theme flips.
 */
export function subscribeDocumentTheme(listener: () => void): () => void {
  if (typeof document === "undefined") return () => undefined;
  const root = document.documentElement;
  const observer = new MutationObserver(listener);
  observer.observe(root, { attributes: true, attributeFilter: ["class", "data-theme"] });
  const media = typeof window !== "undefined" ? window.matchMedia?.("(prefers-color-scheme: dark)") : undefined;
  media?.addEventListener("change", listener);
  return () => {
    observer.disconnect();
    media?.removeEventListener("change", listener);
  };
}

/**
 * `"dark" | "light"` for materials that need this frame's tone (glass
 * appearance, shader palettes). Re-renders when <html class> changes, so the
 * materials follow the real page instead of a stale stored preference.
 */
export function useDocumentThemeTone(): ResolvedTheme {
  const [theme, setTheme] = React.useState<ResolvedTheme>(documentTheme);
  React.useEffect(() => subscribeDocumentTheme(() => setTheme(documentTheme())), []);
  return theme;
}
