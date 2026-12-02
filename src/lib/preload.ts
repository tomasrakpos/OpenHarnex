// Shared lazy-module loaders with memoized preloading so heavy surfaces stay out
// of the initial bundle yet open instantaneously on first click.

function once<T>(loader: () => Promise<T>): () => Promise<T> {
  let promise: Promise<T> | null = null;
  return () => {
    if (!promise) {
      promise = loader().catch((error) => {
        promise = null;
        throw error;
      });
    }
    return promise;
  };
}

export const loadProvidersPage = once(() =>
  import("@/features/providers/ProvidersPage").then((m) => ({ default: m.ProvidersPage })),
);

export const loadProviderWizard = once(() =>
  import("@/features/providers/ProviderWizard").then((m) => ({ default: m.ProviderWizard })),
);

export const loadSettingsDialog = once(() =>
  import("@/features/settings/SettingsDialog").then((m) => ({ default: m.SettingsDialog })),
);

export const loadModelPicker = once(() =>
  import("@/features/models/ModelPicker").then((m) => ({ default: m.ModelPicker })),
);

export const loadSearchDialog = once(() =>
  import("@/features/layout/SearchDialog").then((m) => ({ default: m.SearchDialog })),
);

export const loadCommandPalette = once(() =>
  import("@/features/layout/CommandPalette").then((m) => ({ default: m.CommandPalette })),
);

export const loadAuthPanel = once(() =>
  import("@/features/auth/AuthPanel").then((m) => ({ default: m.AuthPanel })),
);

export const loadLogo3D = once(() =>
  import("@/components/Logo3D").then((m) => ({ default: m.Logo3D })),
);

export const loadSmokeLogin = once(() =>
  import("@/components/ui/smoke-login").then((m) => ({ default: m.SmokeLogin })),
);

export const loadChatSettingsDialog = once(() =>
  import("@/features/chat/ChatSettingsDialog").then((m) => ({ default: m.ChatSettingsDialog })),
);

export const loadRightPanel = once(() =>
  import("@/features/layout/RightPanel").then((m) => ({ default: m.RightPanel })),
);

export const loadRightPanelBody = once(() =>
  import("@/features/layout/RightPanel").then((m) => ({ default: m.RightPanelBody })),
);

export const loadMessageItem = once(() =>
  import("@/features/chat/MessageItem").then((m) => ({ default: m.MessageItem })),
);

export const loadThreadComposer = once(() =>
  import("@/features/chat/ThreadComposer").then((m) => ({ default: m.ThreadComposer })),
);

export const loadHalftoneFlowHero = once(() =>
  import("@/components/ui/halftone-flow-hero"),
);

export const loadGlassIntro = once(() =>
  import("@/features/intro/GlassIntro").then((m) => ({ default: m.GlassIntro })),
);

/**
 * Fetch the chunks behind the main navigation (Providers) in the browser's
 * idle time once the first screen has settled, so the first tap on
 * "Providers" never waits on the network (slow on mobile). Deliberately
 * tiny: one chunk, idle-only, skipped under Data Saver; failures just leave
 * the normal on-demand load in place.
 */
export function scheduleIdleNavPreload(delayMs = 1500): () => void {
  if (typeof window === "undefined") return () => undefined;
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (connection?.saveData) return () => undefined;
  type IdleWindow = Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  const w = window as IdleWindow;
  let idleId: number | null = null;
  const run = () => {
    void loadProvidersPage().catch(() => undefined);
    void loadSettingsDialog().catch(() => undefined);
  };
  const timer = window.setTimeout(() => {
    if (w.requestIdleCallback) idleId = w.requestIdleCallback(run, { timeout: 1200 });
    else run();
  }, delayMs);
  return () => {
    window.clearTimeout(timer);
    if (idleId !== null) w.cancelIdleCallback?.(idleId);
  };
}

export function startBackgroundPreload(): () => void {
  // Disable aggressive automatic background script parsing during initial page load
  return () => undefined;
}

export const preloadChatSurfaces = once(() =>
  Promise.allSettled([loadThreadComposer(), loadMessageItem()]),
);
