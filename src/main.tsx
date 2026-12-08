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
 * index.html installs a pre-React guard that shows a readable "could not
 * start" card when the bundle never arrives (a 12s timer, or a <script> load
 * failure). React is mounted from here on, so the guard is not needed — and
 * the app's own ErrorBoundary owns any runtime failure after this point.
 */
const bootGuard = (window as Window & { __openharnexBootOk?: () => void }).__openharnexBootOk;
bootGuard?.();

/**
 * `/admin` is a completely separate page: its own bundle, its own password
 * gate, no chat shell. It is never linked from the public app, and the public
 * app never imports it, so none of its strings or routes reach visitors.
 */
const isAdminRoute = /^\/admin(\/|$)/.test(window.location.pathname);

async function render(): Promise<void> {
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
