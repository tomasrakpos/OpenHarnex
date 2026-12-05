// Shared lazy-module loaders with memoized preloading so heavy surfaces stay out
// of the initial bundle yet open instantaneously on first click.
import { warmWaterEngine } from "@/components/ui/water-ripple-image";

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

/**
 * Everything the full-screen sign-in needs: the screen itself, the small modal
 * variant and the 3D logo (the heavy one, ~280 KB gzipped). Tapping "Sign in"
 * used to fetch all of it on the click, so the screen showed a spinner first
 * and the logo popped in seconds later on a phone.
 */
export const loadSignInScreen = once(() =>
  Promise.allSettled([loadSmokeLogin(), loadAuthPanel(), loadLogo3D()]),
);

/** Fire-and-forget version for hover / focus / press handlers on sign-in controls. */
export function warmSignIn(): void {
  void loadSignInScreen();
}

/** Idle-time stage: only for visitors who are not signed in, and not on a slow link. */
async function warmSignInForGuests(): Promise<void> {
  const { useAuthStore } = await import("@/stores/auth");
  if (useAuthStore.getState().signedIn) return;
  const connection = (navigator as Navigator & { connection?: { effectiveType?: string } }).connection;
  const type = connection?.effectiveType;
  if (type === "3g") {
    // Slower than 4g: take only the two small chunks, leave the 3D logo for the tap.
    await Promise.allSettled([loadSmokeLogin(), loadAuthPanel()]);
    return;
  }
  await loadSignInScreen();
}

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

type GlassIntroComponent = typeof import("@/features/intro/GlassIntro").GlassIntro;
let glassIntroComponent: GlassIntroComponent | null = null;

export const loadGlassIntro = once(() =>
  import("@/features/intro/GlassIntro").then((m) => {
    glassIntroComponent = m.GlassIntro;
    return { default: m.GlassIntro };
  }),
);

/** The intro component once its chunk has loaded, else null (never triggers a load). */
export const getLoadedGlassIntro = (): GlassIntroComponent | null => glassIntroComponent;

export type IdleWindow = Window & {
  requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  cancelIdleCallback?: (id: number) => void;
};

/**
 * Taps on the main chrome that open a lazy surface, in the order people reach
 * them: Add provider, Search chats, the model picker, sign-in, the palette.
 * They are fetched one per idle slice after the Providers/Settings pair, so
 * no single slice parses more than one small chunk.
 */
const SECONDARY_STAGES: Array<() => unknown> = [
  loadProviderWizard,
  loadSearchDialog,
  loadModelPicker,
  loadAuthPanel,
  loadCommandPalette,
  warmSignInForGuests,
  // Last: building the shared GL context for the provider icon tiles is the
  // one stage that is not just a download, so it never delays the others.
  warmWaterEngine,
];

export function runIdleQueue(w: IdleWindow, stages: ReadonlyArray<() => unknown>): () => void {
  let cancelled = false;
  let idleId: number | null = null;
  let timerId: number | null = null;
  const schedule = (index: number) => {
    if (cancelled || index >= stages.length) return;
    const step = () => {
      idleId = null;
      timerId = null;
      if (cancelled) return;
      // Start the stage and move on: waiting for each download to finish would
      // serialise the fetches and stretch the whole queue by one round trip each.
      try {
        void Promise.resolve(stages[index]!()).catch(() => undefined);
      } catch {
        // A stage that throws synchronously (no WebGL, say) must not stop the rest.
      }
      schedule(index + 1);
    };
    // A busy page (a full-screen shader never leaves the main thread idle for
    // long) must not stall the queue: after 700 ms the stage runs anyway.
    if (w.requestIdleCallback) idleId = w.requestIdleCallback(step, { timeout: 700 });
    else timerId = window.setTimeout(step, 250);
  };
  schedule(0);
  return () => {
    cancelled = true;
    if (idleId !== null) w.cancelIdleCallback?.(idleId);
    if (timerId !== null) window.clearTimeout(timerId);
  };
}

/**
 * Fetch the chunks behind the main navigation (Providers) in the browser's
 * idle time once the first screen has settled, so the first tap on
 * "Providers" never waits on the network (slow on mobile). Idle-only, skipped
 * under Data Saver; failures just leave the normal on-demand load in place.
 * Providers + Settings go first; on connections faster than 2g the other
 * surfaces (see SECONDARY_STAGES) follow, one per idle slice.
 */
export function scheduleIdleNavPreload(delayMs = 1500): () => void {
  if (typeof window === "undefined") return () => undefined;
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } })
    .connection;
  if (connection?.saveData) return () => undefined;
  const slowLink = connection?.effectiveType === "2g" || connection?.effectiveType === "slow-2g";
  const w = window as IdleWindow;
  let idleId: number | null = null;
  let stopSecondary: (() => void) | null = null;
  const run = () => {
    void loadProvidersPage().catch(() => undefined);
    void loadSettingsDialog().catch(() => undefined);
    if (!slowLink) stopSecondary = runIdleQueue(w, SECONDARY_STAGES);
  };
  const timer = window.setTimeout(() => {
    if (w.requestIdleCallback) idleId = w.requestIdleCallback(run, { timeout: 1200 });
    else run();
  }, delayMs);
  return () => {
    window.clearTimeout(timer);
    if (idleId !== null) w.cancelIdleCallback?.(idleId);
    stopSecondary?.();
  };
}

export function startBackgroundPreload(): () => void {
  // Disable aggressive automatic background script parsing during initial page load
  return () => undefined;
}

export const preloadChatSurfaces = once(() =>
  Promise.allSettled([loadThreadComposer(), loadMessageItem()]),
);
