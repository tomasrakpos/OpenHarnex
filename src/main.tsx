// App bootstrap: change app mounting and top-level view selection here.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@/styles/fonts.css";
import App from "@/App";
import { ErrorBoundary } from "@/app/ErrorBoundary";
import { TooltipProvider } from "@/components/ui/tooltip";
import { loadGlassIntro } from "@/lib/preload";
import "@/index.css";

const container = document.getElementById("root");
if (!container) throw new Error("Root container is missing");

/**
 * `/admin` is a completely separate page: its own bundle, its own password
 * gate, no chat shell. It is never linked from the public app, and the public
 * app never imports it, so none of its strings or routes reach visitors.
 */
const isAdminRoute = /^\/admin(\/|$)/.test(window.location.pathname);

/** SkyHarnex overlay window (Electron): a standalone floating bar, not the chat shell. */
const isSkyOverlayRoute = window.location.hash === "#sky-overlay";
if (isSkyOverlayRoute) {
  // This window is a transparent floating surface: the app's own page
  // background (white in light theme) must never paint, or the "floating"
  // bar shows up as a solid white box. The class forces html/body/root
  // fully transparent so only the 3D logo and the glass bar float.
  document.documentElement.classList.add("sky-overlay-window");
}

async function render(): Promise<void> {
  // SkyHarnex overlay window (Electron): the frameless floating bar only —
  // it must never fall through to the chat shell. Rendered standalone here
  // because this window's whole document IS the overlay (hash route).
  if (isSkyOverlayRoute) {
    const { SkyOverlay } = await import("@/features/sky/SkyOverlay");
    createRoot(container!).render(
      <StrictMode>
        <ErrorBoundary>
          <TooltipProvider delayDuration={200} skipDelayDuration={400}>
            <SkyOverlay standalone />
          </TooltipProvider>
        </ErrorBoundary>
      </StrictMode>,
    );
    return;
  }
  if (!isAdminRoute) {
    // The intro chunk is already in flight (modulepreload in index.html), so this
    // normally resolves before the entry has even finished running. With it in
    // hand App commits the real intro on the first frame; the cap keeps a stalled
    // request from holding the first render back.
    await Promise.race([
      loadGlassIntro().catch(() => undefined),
      new Promise<void>((resolve) => window.setTimeout(resolve, 1500)),
    ]);
  }
  const Page = isAdminRoute
    ? (await import("@/features/admin/AdminApp")).AdminApp
    : App;

  createRoot(container!).render(
    <StrictMode>
      <ErrorBoundary>
        <TooltipProvider delayDuration={200} skipDelayDuration={400}>
          <Page />
        </TooltipProvider>
      </ErrorBoundary>
    </StrictMode>,
  );
}

void render();
