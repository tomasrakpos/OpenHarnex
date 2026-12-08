// App bootstrap: change app mounting and top-level view selection here.
import * as React from "react";
import { Toaster, toast } from "sonner";
import { ChatView } from "@/app/ChatView";
import { resetProvidersOnce } from "@/db/defaults";
import { ArrowLeft, X } from "lucide-react";
import type { SmokeLoginStage } from "@/components/ui/smoke-login";
import { PlasmaShaderBackground } from "@/components/ui/plasma-shader-background";
import { HeaderBlur } from "@/features/layout/HeaderBlur";
import { MobilePreviewPager } from "@/features/layout/MobilePreviewPager";
import { TopBar } from "@/features/layout/TopBar";
import { UnlockGate } from "@/features/settings/UnlockGate";
import { localizeError } from "@/lib/errors";
import { isLowEndDevice } from "@/lib/device";
import { parseChatIdFromPath } from "@/lib/urlRouter";
import { getPerformanceTier, initPerformanceTier } from "@/lib/performanceTier";
import { startAccountSync, stopAccountSync } from "@/lib/accountSync";
import { completePendingLocalWipe, enforceLocalDataOwnership } from "@/lib/ownerData";
import {
  loadAuthPanel,
  loadCommandPalette,
  getLoadedGlassIntro,
  loadGlassIntro,
  loadModelPicker,
  loadProvidersPage,
  loadProviderWizard,
  loadRightPanel,
  loadRightPanelBody,
  loadSearchDialog,
  loadSettingsDialog,
  loadSmokeLogin,
  scheduleIdleNavPreload,
  startBackgroundPreload,
} from "@/lib/preload";
import { useAccent } from "@/lib/useAccent";
import { useDocumentThemeTone } from "@/lib/theme";
import { useIsDesktopPanel } from "@/lib/useMediaQuery";
import { useDocumentLanguage, useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useChatsStore, activeThread, isChatPreviewAvailable } from "@/stores/chats";
import { useAuthStore } from "@/stores/auth";
import { useCatalogStore } from "@/stores/catalog";
import { useRoutersStore } from "@/stores/routers";
import { useProvidersStore } from "@/stores/providers";
import { useSettingsStore } from "@/stores/settings";
import { useUiStore } from "@/stores/ui";
import { StudioHost } from "@/features/studio/launcher";

// Heavy, on-demand surfaces stay out of the entry chunk, and startBackgroundPreload()
// warms them right after first paint so opening any section feels instant.
const CommandPalette = React.lazy(loadCommandPalette);
const SearchDialog = React.lazy(loadSearchDialog);
const ModelPicker = React.lazy(loadModelPicker);
const ProvidersPage = React.lazy(loadProvidersPage);
const ProviderWizard = React.lazy(loadProviderWizard);
const SettingsDialog = React.lazy(loadSettingsDialog);
const AuthPanel = React.lazy(loadAuthPanel);
const SmokeLogin = React.lazy(loadSmokeLogin);
const RightPanel = React.lazy(loadRightPanel);
const RightPanelBody = React.lazy(loadRightPanelBody);

/**
 * Plays the intro. main.tsx resolves the chunk before the first render, so the
 * real intro normally commits on the very first frame. Going through React.lazy
 * there would always commit a blank fallback first and only swap the intro in
 * on a later retry render (measured: ~300 ms of an empty screen at 4x CPU).
 * If the chunk is not in yet, the same solid cover is held until it arrives;
 * if it never does, the intro is skipped instead of taking the page down.
 */
function IntroGate({
  ready,
  onFinish,
  lightBackground,
}: {
  ready: boolean;
  onFinish: () => void;
  lightBackground: boolean;
}) {
  const [Intro, setIntro] = React.useState<ReturnType<typeof getLoadedGlassIntro>>(getLoadedGlassIntro);
  React.useEffect(() => {
    if (Intro) return undefined;
    let alive = true;
    loadGlassIntro().then(
      (module) => {
        if (alive) setIntro(() => module.default);
      },
      () => {
        if (alive) onFinish();
      },
    );
    return () => {
      alive = false;
    };
  }, [Intro, onFinish]);
  if (Intro) return <Intro ready={ready} onFinish={onFinish} />;
  return (
    <div
      aria-hidden="true"
      data-slot="glass-intro-fallback"
      className={cn("fixed inset-0 z-[200]", lightBackground ? "bg-[#f2f3fa]" : "bg-[#05050a]")}
    />
  );
}

function ViewLoadingFallback() {
  return (
    <div
      className="flex flex-1 items-center justify-center p-8"
      aria-busy="true"
      aria-live="polite"
    >
      <span className="size-6 animate-spin rounded-full border-2 border-[var(--border)] border-t-foreground/80" />
    </div>
  );
}

/** Lightweight in-page skeleton shown while the Providers chunk streams in. */
function ProvidersSkeleton() {
  return (
    <div className="min-h-0 flex-1 overflow-hidden" aria-busy="true" aria-live="polite">
      <div className="mx-auto w-full max-w-[780px] space-y-3 px-4 pt-[calc(var(--header-h)+44px)] sm:px-6 sm:pt-[calc(var(--header-h)+48px)]">
        {[0, 1, 2].map((index) => (
          <div
            key={index}
            className="flex animate-pulse items-center gap-3 rounded-[18px] border border-[var(--border)] bg-[var(--surface-1)] p-4"
          >
            <span className="size-[44px] rounded-[13px] bg-[var(--surface-2)]" />
            <div className="flex-1 space-y-2">
              <span className="block h-3 w-36 rounded bg-[var(--surface-2)]" />
              <span className="block h-2.5 w-56 rounded bg-[var(--surface-2)]" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Returns true once any of the flags has been true. Used to mount a lazy
 * dialog on first open and keep it mounted afterwards, so its exit animation
 * still plays when the flag flips back to false.
 */
function useLatched(...flags: boolean[]): boolean {
  const [latched, setLatched] = React.useState(false);
  React.useEffect(() => {
    if (flags.some(Boolean)) setLatched(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, flags);
  return latched || flags.some(Boolean);
}

export default function App() {
  const t = useT();
  useDocumentLanguage();

  const settings = useSettingsStore((s) => s.settings);
  const loadSettings = useSettingsStore((s) => s.load);
  const update = useSettingsStore((s) => s.update);
  const locked = useSettingsStore((s) => s.locked);

  const loadProviders = useProvidersStore((s) => s.load);
  const loadChats = useChatsStore((s) => s.load);
  const startNewChat = useChatsStore((s) => s.startNewChat);

  const view = useUiStore((s) => s.view);
  const setView = useUiStore((s) => s.setView);
  // The navbar reads `view` directly and animates on the same frame as the
  // tap; the page content follows one (interruptible) render later, so the
  // water-drop never stalls behind the view swap.
  const contentView = React.useDeferredValue(view);
  const setSearchOpen = useUiStore((s) => s.setSearchOpen);
  const setModelPickerOpen = useUiStore((s) => s.setModelPickerOpen);
  const setSidebarMobileOpen = useUiStore((s) => s.setSidebarMobileOpen);
  const setMobilePanelOpen = useUiStore((s) => s.setMobilePanelOpen);
  const requestComposerFocus = useUiStore((s) => s.requestComposerFocus);
  const paletteOpen = useUiStore((s) => s.paletteOpen);
  const searchOpen = useUiStore((s) => s.searchOpen);
  const modelPickerOpen = useUiStore((s) => s.modelPickerOpen);
  const wizardOpen = useUiStore((s) => s.wizardOpen);
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const authOpen = useUiStore((s) => s.authOpen);
  const mobilePanelOpen = useUiStore((s) => s.mobilePanelOpen);
  const isDesktopPanel = useIsDesktopPanel();

  const showSearch = useLatched(searchOpen);
  const showPalette = useLatched(paletteOpen);
  const showModelPicker = useLatched(modelPickerOpen);
  const showWizard = useLatched(wizardOpen);
  const showSettings = useLatched(settingsOpen);
  const showAuth = useLatched(authOpen);
  const showRightPanel = useLatched(settings.rightPanelOpen, mobilePanelOpen);

  const signedIn = useAuthStore((s) => s.signedIn);
  const signedInUserId = useAuthStore((s) => s.user?.id ?? null);
  // Account sync: mirror the local workspace to the signed-in account and
  // re-pull on sign-in/focus. Guests stay purely local.
  React.useEffect(() => {
    if (!signedIn) {
      stopAccountSync();
      return undefined;
    }
    // Ownership FIRST: if this browser still holds another account's data (or
    // an unfinished sign-out wipe), it is wiped + reloaded here and sync must
    // not start — otherwise the full-scan seed would upload the previous
    // account's rows into this account.
    if (signedInUserId && enforceLocalDataOwnership(signedInUserId) === "wiped") {
      return undefined;
    }
    const stop = startAccountSync({
      onDataApplied: () => {
        void useChatsStore.getState().refresh().catch(() => undefined);
        void useProvidersStore.getState().load().catch(() => undefined);
        void useSettingsStore.getState().load().catch(() => undefined);
      },
    });
    return () => stop();
  }, [signedIn, signedInUserId]);
  const authGateOpen = useUiStore((s) => s.authGateOpen);
  const setAuthGateOpen = useUiStore((s) => s.setAuthGateOpen);
  // The app opens straight onto the main screen: signing up is a step the
  // visitor can take from the menu whenever they want, not a gate in front of
  // the product. The page also never shows for a signed-in visitor.
  const showLogin = !signedIn && authGateOpen;
  const [loginStage, setLoginStage] = React.useState<SmokeLoginStage>("idle");
  const [postAuthVeil, setPostAuthVeil] = React.useState<"hidden" | "solid" | "fading">("hidden");
  React.useEffect(() => {
    if (!showLogin) setLoginStage("idle");
  }, [showLogin]);
  React.useEffect(() => {
    if (postAuthVeil === "hidden") return;
    if (postAuthVeil === "solid") {
      const raf = window.requestAnimationFrame(() => setPostAuthVeil("fading"));
      return () => window.cancelAnimationFrame(raf);
    }
    const timer = window.setTimeout(() => setPostAuthVeil("hidden"), 560);
    return () => window.clearTimeout(timer);
  }, [postAuthVeil]);
  const closeAuthGate = React.useCallback(() => {
    setLoginStage("idle");
    setAuthGateOpen(false);
  }, [setAuthGateOpen]);
  const handleAuthBack = React.useCallback(() => {
    if (loginStage !== "idle") {
      setLoginStage("idle");
      return;
    }
    closeAuthGate();
  }, [loginStage, closeAuthGate]);
  const googleSignIn = React.useCallback(async () => {
    const wasSignedIn = useAuthStore.getState().signedIn;
    await useAuthStore.getState().signInWithGoogle();
    if (!wasSignedIn && useAuthStore.getState().signedIn) {
      setPostAuthVeil("solid");
      setAuthGateOpen(false);
      toast.success(t("auth.welcomeCreditsToast"));
    }
  }, [setAuthGateOpen, t]);

  // Escape steps back from the white cover if active, otherwise leaves the sign-up page.
  React.useEffect(() => {
    if (!showLogin) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") handleAuthBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showLogin, handleAuthBack]);

  const chats = useChatsStore((s) => s.chats);
  const messages = useChatsStore((s) => s.messages);
  const activeChatId = useChatsStore((s) => s.activeChatId);
  const isStreaming = useChatsStore((s) => Boolean(s.streaming));
  const lobbySubmitting = useUiStore((s) => s.lobbySubmitting);
  const [routeChatId, setRouteChatId] = React.useState<string | null>(() => parseChatIdFromPath());
  const activeChat = React.useMemo(
    () => chats.find((item) => item.id === activeChatId) ?? null,
    [chats, activeChatId],
  );
  const hasActiveChatMessages = React.useMemo(
    () => Boolean(activeChatId && messages.some((item) => item.chatId === activeChatId)),
    [activeChatId, messages],
  );
  // The background halo belongs strictly to the Lobby / Home empty state.
  // As soon as a message is sent (entering the chat thread), a `/c/:id` route
  // is active, or the user leaves the Lobby, it fades smoothly to opacity-0
  // and completely unmounts so zero WebGL/GPU/DOM halo remains in Chat.
  const chatHasConversation = React.useMemo(
    () =>
      activeThread(messages, activeChat).length > 0 ||
      hasActiveChatMessages ||
      Boolean(routeChatId) ||
      isStreaming ||
      lobbySubmitting,
    [messages, activeChat, hasActiveChatMessages, routeChatId, isStreaming, lobbySubmitting],
  );
  const inConversation = contentView === "chat" && chatHasConversation;
  const isLobby = contentView === "chat" && !inConversation && !showLogin;
  // Visiting Providers from the Lobby only PAUSES the WebGL backdrop (RAF
  // stopped, faded out). Tearing it down meant a fresh WebGL context + shader
  // compile on the way back, a multi-second stall on phones. It is still fully
  // unmounted once a conversation starts.
  const keepBackdropPaused = contentView !== "chat" && !chatHasConversation && !showLogin;
  const [backdropMounted, setBackdropMounted] = React.useState(isLobby);
  const [backdropVisible, setBackdropVisible] = React.useState(isLobby);
  React.useEffect(() => {
    if (isLobby) {
      setBackdropMounted(true);
      const raf = window.requestAnimationFrame(() => {
        setBackdropVisible(true);
      });
      return () => window.cancelAnimationFrame(raf);
    }
    setBackdropVisible(false);
    if (keepBackdropPaused) return undefined;
    const timer = window.setTimeout(() => {
      setBackdropMounted(false);
    }, 500);
    return () => window.clearTimeout(timer);
  }, [isLobby, keepBackdropPaused]);
  const previewAvailable = React.useMemo(
    () => contentView === "chat" && isChatPreviewAvailable(activeChat, messages),
    [contentView, activeChat, messages],
  );

  React.useEffect(() => {
    if ((isDesktopPanel || !previewAvailable) && mobilePanelOpen) {
      setMobilePanelOpen(false);
    }
  }, [isDesktopPanel, previewAvailable, mobilePanelOpen, setMobilePanelOpen]);

  const [booted, setBooted] = React.useState(false);
  const lowEnd = React.useMemo(() => isLowEndDevice() || getPerformanceTier() === "low", []);
  // The glass intro plays on every full page load (skippable via click/keys);
  // `prefers-reduced-motion` settles it instantly inside GlassIntro itself.
  const [introDone, setIntroDone] = React.useState(false);
  const finishIntro = React.useCallback(() => {
    setIntroDone(true);
  }, []);

  // Warm the Providers chunk during idle time after the intro, so opening it
  // from the navbar is instant instead of waiting on a network round-trip.
  React.useEffect(() => {
    if (!booted || !introDone) return undefined;
    return scheduleIdleNavPreload(800);
  }, [booted, introDone]);

  // Adaptive performance tier: optimistic High, downgraded only on weak evidence.
  React.useEffect(() => {
    initPerformanceTier();
    if (lowEnd && typeof document !== "undefined") {
      document.documentElement.classList.add("low-end-device");
      document.documentElement.dataset.lowEnd = "true";
    } else if (typeof document !== "undefined") {
      document.documentElement.classList.remove("low-end-device");
      delete document.documentElement.dataset.lowEnd;
    }
  }, [lowEnd]);

  // Phase 3: Sync browser Back / Forward (`popstate`) & programmatic route transitions between `/` Lobby and `/c/:id`
  React.useEffect(() => {
    const syncRouteState = () => {
      setRouteChatId(parseChatIdFromPath());
    };
    const onPopState = () => {
      const targetId = parseChatIdFromPath();
      setRouteChatId(targetId);
      const store = useChatsStore.getState();
      if (!targetId) {
        if (store.activeChatId !== null) {
          store.startNewChat();
        }
      } else if (store.activeChatId !== targetId) {
        void store.selectChat(targetId);
      }
    };
    window.addEventListener("popstate", onPopState);
    window.addEventListener("openharnex:route", syncRouteState);
    return () => {
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("openharnex:route", syncRouteState);
    };
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    const stopPreload = startBackgroundPreload();

    // Start remote auth, public catalog, and routers in parallel — zero
    // sequential waterfall, never blocking initial paint or IndexedDB boot.
    void useAuthStore.getState().init().catch(() => undefined);
    useCatalogStore.getState().init();
    void useRoutersStore.getState().hydrate().catch(() => undefined);

    const boot = async () => {
      try {
        // Finish a sign-out wipe that was interrupted (left page / hung
        // network) before any store reads the previous account's rows.
        await completePendingLocalWipe().catch(() => false);
        await Promise.all([
          loadSettings(),
          // One-time wipe: every provider is removed and nothing is seeded back,
          // so a fresh browser and an existing one both start with an empty list.
          resetProvidersOnce().then(() => loadProviders()),
          loadChats(),
        ]);
      } catch (error) {
        console.error("Bootstrap failed:", error);
        toast.error(t("error.generic"));
      } finally {
        if (!cancelled) setBooted(true);
      }
    };
    void boot();
    return () => {
      cancelled = true;
      stopPreload();
    };
    // Boot exactly once; the stores are singletons.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Surface chat errors once per occurrence, wherever they were triggered.
  React.useEffect(() => {
    const unsubscribe = useChatsStore.subscribe((state, previous) => {
      if (state.error && state.error !== previous.error) {
        toast.error(localizeError(state.error.message, t, state.error.kind));
      }
    });
    return unsubscribe;
  }, [t]);

  // Optional background health checks.
  React.useEffect(() => {
    if (!booted || settings.autoPingMinutes <= 0) return;
    const ping = () => {
      const store = useProvidersStore.getState();
      if (store.providers.some((provider) => provider.enabled)) {
        void store.pingAll().catch(() => undefined);
      }
    };
    const first = window.setTimeout(ping, 1500);
    const interval = window.setInterval(ping, settings.autoPingMinutes * 60_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(interval);
    };
  }, [booted, settings.autoPingMinutes]);

  // Global keyboard shortcuts. They stay out of the way when a dialog has focus
  // because every dialog traps focus and stops propagation on its own layer.
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      const current = useSettingsStore.getState().settings;

      if (key === "k" && !event.shiftKey) {
        event.preventDefault();
        setSearchOpen(true);
        return;
      }
      if (key === "o" && event.shiftKey) {
        event.preventDefault();
        startNewChat();
        setView("chat");
        return;
      }
      if (key === "/") {
        event.preventDefault();
        setView("chat");
        requestComposerFocus();
        return;
      }
      if (key === "m" && !event.shiftKey) {
        event.preventDefault();
        setModelPickerOpen(true);
        return;
      }
      if (key === "b" && !event.shiftKey) {
        event.preventDefault();
        if (window.innerWidth < 1024) setSidebarMobileOpen(true);
        else void update({ sidebarCollapsed: !current.sidebarCollapsed });
        return;
      }
      if (key === "p" && event.shiftKey) {
        event.preventDefault();
        const chatState = useChatsStore.getState();
        const currentChat = chatState.chats.find((c) => c.id === chatState.activeChatId) ?? null;
        if (!isChatPreviewAvailable(currentChat, chatState.messages)) return;
        if (window.innerWidth >= 1280) void update({ rightPanelOpen: !current.rightPanelOpen });
        else setMobilePanelOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    startNewChat,
    requestComposerFocus,
    setMobilePanelOpen,
    setModelPickerOpen,
    setSearchOpen,
    setSidebarMobileOpen,
    setView,
    update,
  ]);

  // Follow the document, never a re-derivation of it: "system" and ?theme=
  // both land on <html class="dark">, so reading the stored preference here
  // painted the *light* plasma palette behind a dark page (a washed-out,
  // near-white lobby whose own title became invisible).
  const accent = useAccent();
  // Subscribe to <html class> so the shader re-calibrates the moment the theme
  // flips (or a ?theme= link is opened), not only on the next mount.
  const lightBackground = useDocumentThemeTone() === "light";

  // Strictly Lobby-only WebGL1 "Plasma" backdrop:
  // - Syncs automatically with the site accent ("ember" orange | "violet" purple) and light/dark theme.
  // - Pauses RAF immediately when leaving the Lobby or while GlassIntro is active, fades smoothly to
  //   opacity-0 on entering Chat, and unmounts completely so zero halo/WebGL remains in ChatView.
  const showBackground =
    settings.showBackground && backdropMounted ? (
      <div
        aria-hidden="true"
        data-slot="warp-backdrop"
        style={{ contain: "strict" }}
        className={cn(
          "pointer-events-none absolute inset-0 z-0 overflow-hidden transition-opacity duration-[420ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
          backdropVisible ? "opacity-100" : "opacity-0",
        )}
      >
        <PlasmaShaderBackground
          accent={accent}
          light={lightBackground}
          active={isLobby && introDone}
          lowEnd={lowEnd}
          className="absolute inset-0 block h-full w-full"
        />
      </div>
    ) : null;

  // Exactly one top-level view is in the DOM at any time (original behaviour).
  const mainViews = (
    <>
      {contentView === "chat" ? (
        <ChatView />
      ) : (
        <React.Suspense fallback={<ProvidersSkeleton />}>
          <ProvidersPage />
        </React.Suspense>
      )}
      {!isLobby ? <HeaderBlur /> : null}
    </>
  );

  return (
    <>
      {showLogin ? (
          <div className="relative min-h-dvh w-full">
            <React.Suspense fallback={<ViewLoadingFallback />}>
              <SmokeLogin
                onGoogleSignIn={googleSignIn}
                stage={loginStage}
                onStageChange={setLoginStage}
              />
            </React.Suspense>
            {/* Back fades out with the Google glow (same ~1.08s bloom), and the X below takes its place. */}
            <button
              type="button"
              data-slot="auth-back-button"
              onClick={handleAuthBack}
              aria-hidden={loginStage !== "idle"}
              tabIndex={loginStage === "idle" ? 0 : -1}
              className={cn(
                "fixed start-3 top-3 z-40 inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-[12px] font-medium text-white/70 backdrop-blur transition-[opacity,filter,transform] ease-[cubic-bezier(0.28,0,0.18,1)] focus-visible:outline-2 focus-visible:outline-offset-2",
                loginStage === "idle"
                  ? "duration-300 hover:bg-white/10 hover:text-white focus-visible:text-white focus-visible:outline-white/40"
                  : "pointer-events-none scale-110 opacity-0 blur-[6px] brightness-[2.5] duration-[1080ms]",
              )}
            >
              <ArrowLeft className="size-3.5 rtl:rotate-180" />
              {t("common.back")}
            </button>
            <button
              type="button"
              data-slot="auth-close-button"
              onClick={handleAuthBack}
              aria-label={t("common.close")}
              title={t("common.close")}
              aria-hidden={loginStage === "idle"}
              tabIndex={loginStage === "idle" ? -1 : 0}
              className={cn(
                "fixed start-3 top-[10.5px] z-40 grid size-9 place-items-center rounded-full text-[#1f1f1f] transition-opacity hover:bg-black/[0.06] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black/35",
                loginStage === "idle"
                  ? "pointer-events-none opacity-0 duration-200"
                  : "opacity-100 delay-500 duration-500",
              )}
            >
              <X className="size-6" strokeWidth={2} />
            </button>
            <button
              type="button"
              onClick={closeAuthGate}
              className="absolute inset-x-0 bottom-4 z-10 mx-auto w-fit px-3 py-1 text-[12px] text-white/55 underline underline-offset-4 transition-colors hover:text-white/85 focus-visible:text-white focus-visible:outline-none"
            >
              {t("auth.guestContinue")}
            </button>
          </div>
        ) : (
        <div
          className={cn(
            "relative flex h-dvh w-full overflow-hidden bg-[var(--background)] text-foreground",
          )}
        >
          {showBackground}

          {!isDesktopPanel ? (
            <MobilePreviewPager
              enabled={contentView === "chat" && previewAvailable}
              open={mobilePanelOpen}
              onOpenChange={setMobilePanelOpen}
              dir="ltr"
              main={
                <>
                  <TopBar />
                  <div className="flex min-h-0 flex-1">
                    <main
                      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
                      aria-label={contentView === "chat" ? t("nav.chats") : t("providers.title")}
                    >
                      {mainViews}
                    </main>
                  </div>
                </>
              }
              preview={
                <React.Suspense fallback={<ViewLoadingFallback />}>
                  <RightPanelBody mode="mobile" />
                </React.Suspense>
              }
            />
          ) : (
            <div className="relative z-10 flex min-w-0 flex-1 flex-col">
              <TopBar />
              <div className="flex min-h-0 flex-1">
                <main
                  className="relative flex min-h-0 min-w-0 flex-1 flex-col"
                  aria-label={contentView === "chat" ? t("nav.chats") : t("providers.title")}
                >
                  {mainViews}
                </main>
                {previewAvailable && showRightPanel ? (
                  <React.Suspense fallback={null}>
                    {lowEnd ? (
                      <div className="oh-slide-in-corner h-full">
                        <RightPanel />
                      </div>
                    ) : (
                      <RightPanel />
                    )}
                  </React.Suspense>
                ) : null}
              </div>
            </div>
          )}

          <React.Suspense fallback={null}>
            {showSearch ? <SearchDialog /> : null}
            {showPalette ? <CommandPalette /> : null}
            {showModelPicker ? <ModelPicker /> : null}
            {showWizard ? <ProviderWizard /> : null}
            {showSettings ? <SettingsDialog /> : null}
            {showAuth ? <AuthPanel /> : null}
          </React.Suspense>
          <UnlockGate />
          <StudioHost />

          <Toaster
            theme={settings.theme === "light" ? "light" : "dark"}
            position="bottom-right"
            closeButton
            richColors
            toastOptions={{
              classNames: {
                toast: "font-sans",
              },
            }}
            visibleToasts={4}
          />

          {locked ? <div className="sr-only" aria-live="polite">{t("settings.lockedBadge")}</div> : null}
        </div>
      )}

      {postAuthVeil !== "hidden" ? (
        <div
          aria-hidden="true"
          data-slot="post-auth-white-veil"
          className={cn(
            "pointer-events-none fixed inset-0 z-50 bg-white transition-opacity duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
            postAuthVeil === "solid" ? "opacity-100" : "opacity-0",
          )}
        />
      ) : null}

      {!introDone ? (
        <IntroGate ready={booted} onFinish={finishIntro} lightBackground={lightBackground} />
      ) : null}
    </>
  );
}
