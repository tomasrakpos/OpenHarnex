// App state auth; change state/actions here and keep local persistence in sync.
import { create } from "zustand";
import { apiFetch, ApiError } from "@/lib/api";
import {
  hydrateUserData,
  isTransientNetworkAuthError,
  verifyOrRefreshSession,
} from "@/lib/authService";
import { getSupabaseAsync, supabaseConfigured } from "@/lib/supabase";
import { enforceLocalDataOwnership, performSecureLogout } from "@/lib/ownerData";
import { DEV_WALLET_STORAGE_KEY, previewMockAuthAllowed } from "@/lib/previewMockAuth";

export const DEFAULT_SIGNUP_CREDITS = 5;

async function isDevAdminPreview(): Promise<boolean> {
  if (!import.meta.env.DEV || typeof window === "undefined" || !window.location.pathname.startsWith("/admin")) {
    return false;
  }
  const { devAdminPreview } = await import("@/lib/devAdminMock");
  return devAdminPreview();
}

/** The signed-in Supabase user, as shown in the corner menu. */
export interface AuthUser {
  id: string;
  email: string | null;
  name: string | null;
  avatarUrl: string | null;
}

export interface UserApiToken {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
}

type SupabaseSession = {
  user?: {
    id?: string;
    email?: string | null;
    user_metadata?: Record<string, unknown> | null;
  } | null;
} | null;

/** Reads `full_name`/`name` and `avatar_url`/`picture` out of the provider metadata. */
function sessionUser(session: SupabaseSession): AuthUser | null {
  const user = session?.user;
  if (!user?.id) return null;
  const meta = user.user_metadata ?? {};
  const pick = (...keys: string[]): string | null => {
    for (const key of keys) {
      const value = meta[key];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
    return null;
  };
  return {
    id: user.id,
    email: user.email ?? null,
    name: pick("full_name", "name"),
    avatarUrl: pick("avatar_url", "picture"),
  };
}

export interface SessionProfile {
  id: string;
  email: string;
  displayName: string;
  role: "user" | "admin";
  status: "active" | "blocked";
  credits: number;
  dailyTokenLimit: number | null;
  monthlyTokenLimit: number | null;
  createdAt: string;
  lastSeenAt: string;
  isAdmin: boolean;
}

interface AuthResponse {
  session: {
    accessToken: string;
    refreshToken: string;
    user: { id?: string; email?: string; displayName?: string };
  } | null;
  message: string | null;
}

interface DevAccountSnapshot {
  user: AuthUser;
  profile: SessionProfile;
  tokens: UserApiToken[];
}

const DEV_ACCOUNT_KEY = "openharnex.devAccount.v1";

function canUseDevInstantAuth(): boolean {
  // DEV, or our own preview build (VITE_PREVIEW_MOCK_AUTH=1 on a preview host),
  // and never when Supabase is configured (i.e. never on the real site).
  return previewMockAuthAllowed() && !supabaseConfigured();
}

function readDevAccount(): DevAccountSnapshot | null {
  if (!canUseDevInstantAuth()) return null;
  try {
    const raw = window.localStorage.getItem(DEV_ACCOUNT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DevAccountSnapshot;
    if (!parsed?.user?.id || !parsed?.profile?.id) return null;
    return {
      user: parsed.user,
      profile: {
        ...parsed.profile,
        credits: typeof parsed.profile.credits === "number" ? parsed.profile.credits : DEFAULT_SIGNUP_CREDITS,
      },
      tokens: Array.isArray(parsed.tokens) ? parsed.tokens : [],
    };
  } catch {
    return null;
  }
}

/**
 * What the mock account keeps between sessions: who it is and what is left on it (see DEV_WALLET_STORAGE_KEY).
 * The session snapshot above is deleted at sign-out; this is not, so signing back in is the same account.
 */
interface DevWallet {
  id: string;
  email: string;
  displayName: string;
  credits: number;
  createdAt: string;
}

function readDevWallet(): DevWallet | null {
  if (!canUseDevInstantAuth()) return null;
  try {
    const raw = window.localStorage.getItem(DEV_WALLET_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DevWallet> | null;
    if (!parsed || typeof parsed.id !== "string" || !parsed.id || typeof parsed.email !== "string") return null;
    if (typeof parsed.credits !== "number" || !Number.isFinite(parsed.credits) || parsed.credits < 0) return null;
    return {
      id: parsed.id,
      email: parsed.email,
      displayName: typeof parsed.displayName === "string" && parsed.displayName ? parsed.displayName : (parsed.email.split("@")[0] ?? "Member"),
      credits: parsed.credits,
      createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

function writeDevWallet(profile: SessionProfile): void {
  if (!canUseDevInstantAuth()) return;
  try {
    const wallet: DevWallet = {
      id: profile.id,
      email: profile.email,
      displayName: profile.displayName,
      credits: profile.credits,
      createdAt: profile.createdAt,
    };
    window.localStorage.setItem(DEV_WALLET_STORAGE_KEY, JSON.stringify(wallet));
  } catch {
    // Storage may be unavailable in private browsing.
  }
}

function writeDevAccount(snapshot: DevAccountSnapshot | null): void {
  if (!canUseDevInstantAuth()) return;
  try {
    if (snapshot) {
      window.localStorage.setItem(DEV_ACCOUNT_KEY, JSON.stringify(snapshot));
      // Every change of the balance (a reply, a reset) lands here, so the wallet always holds the latest one.
      writeDevWallet(snapshot.profile);
    } else {
      // Sign-out: the session ends, the wallet stays.
      window.localStorage.removeItem(DEV_ACCOUNT_KEY);
    }
  } catch {
    // Storage may be unavailable in private browsing.
  }
}

function randomTokenSecret(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  const encoded = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  return `oh_${encoded}`;
}

function createDevAccountSnapshot(): DevAccountSnapshot {
  const now = new Date().toISOString();
  // Signing out ended the session, not the account: sign back in as the SAME mock account with whatever is left on
  // it. A new account (and a fresh 5 credits) is only minted when this browser has never had one — or after the
  // explicit "reset demo credits" button.
  const wallet = readDevWallet();
  if (wallet) {
    return {
      user: { id: wallet.id, email: wallet.email, name: wallet.displayName, avatarUrl: null },
      profile: {
        id: wallet.id,
        email: wallet.email,
        displayName: wallet.displayName,
        role: "user",
        status: "active",
        credits: wallet.credits,
        dailyTokenLimit: null,
        monthlyTokenLimit: null,
        createdAt: wallet.createdAt,
        lastSeenAt: now,
        isAdmin: false,
      },
      tokens: [],
    };
  }
  const suffix = Math.random().toString(36).slice(2, 6);
  const id = `dev-user-${suffix}`;
  const email = `user.${suffix}@openharnex.local`;
  const displayName = `Member ${suffix.toUpperCase()}`;
  return {
    user: { id, email, name: displayName, avatarUrl: null },
    profile: {
      id,
      email,
      displayName,
      role: "user",
      status: "active",
      credits: DEFAULT_SIGNUP_CREDITS,
      dailyTokenLimit: null,
      monthlyTokenLimit: null,
      createdAt: now,
      lastSeenAt: now,
      isAdmin: false,
    },
    tokens: [],
  };
}

interface AuthState {
  ready: boolean;
  /**
   * True while the account and its credits are still being confirmed with the
   * server. The chat composer stays locked until the server answers, so an
   * account with credits can never be shown a "sign in to unlock" wall on the
   * first paint.
   */
  profileLoading: boolean;
  accountsEnabled: boolean;
  signupOpen: boolean;
  signedIn: boolean;
  /** True only in DEV when Supabase is not configured and instant preview login was used. */
  devMockSession: boolean;
  /** Supabase user (name/avatar come from the provider metadata). */
  user: AuthUser | null;
  /** The visitor chose "continue without signing in" on the login page. */
  guest: boolean;
  /** Network resilience status: preserves active session during offline / transient 5xx drops. */
  connectionStatus: "online" | "offline" | "network_warning";
  profile: SessionProfile | null;
  tokens: UserApiToken[];
  tokensLoading: boolean;
  error: string | null;
  setConnectionStatus: (status: "online" | "offline" | "network_warning") => void;
  init: () => Promise<void>;
  refresh: () => Promise<void>;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string, displayName: string) => Promise<{ needsConfirmation: boolean; message: string | null }>;
  signInWithGoogle: () => Promise<void>;
  consumeLocalCredit: (amount?: number) => void;
  setCredits: (credits: number) => void;
  loadTokens: () => Promise<void>;
  createToken: (name: string) => Promise<{ token: UserApiToken; secret: string }>;
  revokeToken: (id: string) => Promise<void>;
  resetDevCredits: () => void;
  continueAsGuest: () => void;
  exitGuest: () => void;
  reset: () => void;
  signOut: () => Promise<void>;
}

function hasStoredSupabaseSessionOrCallback(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const raw = window.localStorage.getItem("openharnex-auth");
    if (raw && raw.length > 20) return true;
  } catch {
    // Storage unavailable; fall through to URL callback check.
  }
  try {
    const search = window.location.search;
    const hash = window.location.hash;
    if (/[?&](code|token_hash|type=recovery)=/.test(search)) return true;
    if (/(?:^|[#&])(access_token|refresh_token)=/.test(hash)) return true;
  } catch {
    // Ignore URL inspection errors.
  }
  return false;
}

const GUEST_KEY = "openharnex.guest.v1";

function readGuest(): boolean {
  try {
    return window.localStorage.getItem(GUEST_KEY) === "1";
  } catch {
    return false;
  }
}

function setGuestFlag(value: boolean) {
  try {
    if (value) window.localStorage.setItem(GUEST_KEY, "1");
    else window.localStorage.removeItem(GUEST_KEY);
  } catch {
    // Private mode can block storage; the in-memory flag still works.
  }
}

async function fetchConfig(): Promise<{ accountsEnabled: boolean; signupOpen: boolean }> {
  try {
    const data = await apiFetch<{ accountsEnabled: boolean; signupOpen: boolean }>("/api/config", {
      auth: false,
    });
    // A static host answers /api/config with HTML (SPA fallback) and apiFetch
    // resolves to undefined — never let a malformed config crash auth init.
    if (!data || typeof data.accountsEnabled !== "boolean") {
      return { accountsEnabled: false, signupOpen: false };
    }
    return { accountsEnabled: data.accountsEnabled, signupOpen: Boolean(data.signupOpen) };
  } catch {
    return { accountsEnabled: false, signupOpen: false };
  }
}

async function loadProfile(): Promise<SessionProfile | null> {
  try {
    const profile = await apiFetch<SessionProfile>("/api/session");
    return {
      ...profile,
      credits: typeof profile.credits === "number" ? profile.credits : DEFAULT_SIGNUP_CREDITS,
    };
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
}

let subscribed = false;

const INITIAL_DEV_ACCOUNT = typeof window !== "undefined" ? readDevAccount() : null;

export const useAuthStore = create<AuthState>()((set, get) => ({
  ready: canUseDevInstantAuth(),
  profileLoading: false,
  accountsEnabled: false,
  signupOpen: false,
  signedIn: Boolean(INITIAL_DEV_ACCOUNT),
  devMockSession: Boolean(INITIAL_DEV_ACCOUNT),
  user: INITIAL_DEV_ACCOUNT?.user ?? null,
  guest: typeof window !== "undefined" ? readGuest() : false,
  connectionStatus:
    typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : "online",
  profile: INITIAL_DEV_ACCOUNT?.profile ?? null,
  tokens: INITIAL_DEV_ACCOUNT?.tokens ?? [],
  tokensLoading: false,
  error: null,
  setConnectionStatus: (connectionStatus) => set({ connectionStatus }),

  init: async () => {
    if (typeof window !== "undefined" && !(window as unknown as { __ohNetBound?: boolean }).__ohNetBound) {
      (window as unknown as { __ohNetBound?: boolean }).__ohNetBound = true;
      window.addEventListener("offline", () => {
        set({ connectionStatus: "offline" });
      });
      window.addEventListener("online", () => {
        set({ connectionStatus: "online" });
        if (get().user || get().signedIn) {
          void get().refresh();
        }
      });
    }
    const [config, preview] = await Promise.all([fetchConfig(), isDevAdminPreview()]);
    set({
      accountsEnabled: preview || (config.accountsEnabled && supabaseConfigured()),
      signupOpen: config.signupOpen,
      guest: readGuest(),
    });

    // DEV without Supabase: restore local preview account if previously signed in,
    // and sync live online presence + blocked status with the shared admin store.
    if (!preview && canUseDevInstantAuth()) {
      const saved = readDevAccount();
      if (saved) {
        enforceLocalDataOwnership(saved.user.id);
        set({
          signedIn: true,
          devMockSession: true,
          user: saved.user,
          profile: saved.profile,
          tokens: saved.tokens,
          guest: false,
          ready: true,
        });
        const syncPresence = () => {
          const cur = get().profile;
          if (!cur) return;
          void import("@/lib/devAdminMock").then(({ syncDevUserPresence }) =>
            syncDevUserPresence({
              id: cur.id,
              email: cur.email,
              displayName: cur.displayName,
            }).then(({ blocked }) => {
              const latest = get().profile;
              if (!latest) return;
              const nextStatus = blocked ? "blocked" : "active";
              if (latest.status !== nextStatus) {
                const updated = { ...latest, status: nextStatus as "active" | "blocked", lastSeenAt: new Date().toISOString() };
                set({ profile: updated });
                const snap = readDevAccount();
                if (snap) writeDevAccount({ ...snap, profile: updated });
              }
            }),
          );
        };
        syncPresence();
        window.setInterval(() => {
          if (document.visibilityState === "visible") syncPresence();
        }, 60_000);
        return;
      }
      set({ ready: true });
      return;
    }

    // Restore the Supabase session only when a stored session or OAuth callback
    // is actually present. First-time guests skip downloading ~225 KB of
    // `@supabase/supabase-js` on initial page load; signing in loads it on demand.
    const needsSupabaseNow = !preview && supabaseConfigured() && hasStoredSupabaseSessionOrCallback();
    const supabase = needsSupabaseNow ? await getSupabaseAsync() : null;
    if (supabase) {
      const { data } = await supabase.auth.getSession();
      const restored = sessionUser(data.session);
      set({ user: restored, signedIn: Boolean(restored) });
      // Clean OAuth PKCE `?code=` or implicit `#access_token=` fragments from the
      // address bar once Supabase has consumed the callback parameters.
      if (restored && typeof window !== "undefined") {
        const url = new URL(window.location.href);
        const hasOAuthQuery = url.searchParams.has("code") || url.searchParams.has("state");
        const hasOAuthHash = /(?:^|[#&])(access_token|refresh_token)=/.test(url.hash);
        if (hasOAuthQuery || hasOAuthHash) {
          url.searchParams.delete("code");
          url.searchParams.delete("state");
          const clean = `${url.pathname}${url.search}${hasOAuthHash ? "" : url.hash}`;
          window.history.replaceState({}, document.title, clean || "/");
        }
      }
      // If `/api/config` transiently failed on slow mobile networks while a real
      // Supabase session already exists, keep accounts enabled so profile sync works.
      if (restored && !get().accountsEnabled) {
        set({ accountsEnabled: true });
      }
    }

    // Keep the store in sync with Supabase's own sign-in / token refresh / sign-out.
    // Preview mode has no Supabase session, so it skips this entirely.
    if (!subscribed && supabase) {
      subscribed = true;
      supabase.auth.onAuthStateChange((event, session) => {
        const user = sessionUser(session);
        set({
          user,
          signedIn: Boolean(user),
          ...(user ? {} : { profile: null, tokens: [] }),
        });
        if (event === "SIGNED_OUT") setGuestFlag(false);
        if (user && (event === "SIGNED_IN" || event === "INITIAL_SESSION")) {
          enforceLocalDataOwnership(user.id);
        }
        if (user && (event === "SIGNED_IN" || event === "TOKEN_REFRESHED" || event === "INITIAL_SESSION")) {
          if (!get().accountsEnabled) set({ accountsEnabled: true });
          void get().refresh();
        }
      });
    }

    if (!get().accountsEnabled) {
      set({ ready: true });
      return;
    }

    await get().refresh();
    set({ ready: true });
  },

  refresh: async () => {
    if (get().devMockSession) {
      const saved = readDevAccount();
      if (saved) {
        enforceLocalDataOwnership(saved.user.id);
        const { syncDevUserPresence } = await import("@/lib/devAdminMock");
        const { blocked } = await syncDevUserPresence({
          id: saved.profile.id,
          email: saved.profile.email,
          displayName: saved.profile.displayName,
        });
        const updatedProfile = {
          ...saved.profile,
          status: (blocked ? "blocked" : "active") as "active" | "blocked",
          lastSeenAt: new Date().toISOString(),
        };
        writeDevAccount({ ...saved, profile: updatedProfile });
        set({
          signedIn: true,
          user: saved.user,
          profile: updatedProfile,
          tokens: saved.tokens,
          error: null,
        });
      }
      return;
    }
    if (!get().accountsEnabled) return;
    // Skip the /api/session round trip when nobody is signed in — guests and
    // logged-out visitors always got an HTTP 401 here, which browsers report as
    // a console error on every page load.
    if (!get().user && !get().devMockSession && !hasStoredSupabaseSessionOrCallback()) {
      set({ profile: null, signedIn: false, profileLoading: false, error: null });
      return;
    }
    // As long as the authoritative profile is in flight the composer must show a
    // neutral "loading" state instead of the signed-out lock. This is what made
    // an account with 5 credits look locked on the first paint after an OAuth
    // redirect, where `user` is set but `profile` is still null.
    set({ profileLoading: true });
    try {
      let profile = await loadProfile();
      if (!profile && get().user) {
        // Server returned 401: try refreshing the token via getSession() -> refreshSession().
        // NEVER sign out on transient network/5xx glitches — only on explicit token revocation.
        const sessionCheck = await verifyOrRefreshSession({ forceRefresh: true });
        if (sessionCheck.status === "revoked") {
          await performSecureLogout({ skipFlush: true, skipNavigation: true });
          return;
        }
        if (sessionCheck.status === "transient_error") {
          set({
            connectionStatus:
              typeof navigator !== "undefined" && navigator.onLine === false
                ? "offline"
                : "network_warning",
            profileLoading: false,
            signedIn: Boolean(get().user),
            error: null,
          });
          return;
        }
        if (sessionCheck.status === "active") {
          profile = await loadProfile().catch(() => null);
        }
      }

      if (profile) {
        enforceLocalDataOwnership(profile.id);
        setGuestFlag(false);
        set({
          profile,
          signedIn: true,
          guest: false,
          profileLoading: false,
          connectionStatus: "online",
          error: null,
        });
        void hydrateUserData(profile.id);
        return;
      }

      // Transient offline / token refresh pending. The signed-in session is kept,
      // but the cached balance is dropped: a stale number must never be shown as
      // if the server had just confirmed it.
      set({
        signedIn: Boolean(get().user),
        profileLoading: false,
        connectionStatus:
          typeof navigator !== "undefined" && navigator.onLine === false
            ? "offline"
            : get().user
              ? "network_warning"
              : "online",
        error: null,
      });
    } catch (err) {
      // Separate `Failed to fetch` / timeout / 5xx from genuine 401 revocation:
      // NEVER log out or wipe cached profile on transient network errors!
      const offlineNow = typeof navigator !== "undefined" && navigator.onLine === false;
      const nextStatus = offlineNow
        ? "offline"
        : isTransientNetworkAuthError(err)
          ? "network_warning"
          : get().connectionStatus;
      set({
        profileLoading: false,
        signedIn: Boolean(get().user),
        connectionStatus: nextStatus,
      });
    }
  },

  signIn: async (email, password) => {
    const result = await apiFetch<AuthResponse>("/api/auth/login", {
      method: "POST",
      body: { email, password },
      auth: false,
    });
    const supabase = await getSupabaseAsync();
    if (!supabase || !result.session) throw new Error("Sign-in is not available on this server.");
    const { error } = await supabase.auth.setSession({
      access_token: result.session.accessToken,
      refresh_token: result.session.refreshToken,
    });
    if (error) throw new Error(error.message);
    await get().refresh();
  },

  signUp: async (email, password, displayName) => {
    const result = await apiFetch<AuthResponse>("/api/auth/signup", {
      method: "POST",
      body: { email, password, displayName },
      auth: false,
    });
    if (!result.session) {
      return { needsConfirmation: true, message: result.message };
    }
    const supabase = await getSupabaseAsync();
    if (!supabase) throw new Error("Sign-up is not available on this server.");
    const { error } = await supabase.auth.setSession({
      access_token: result.session.accessToken,
      refresh_token: result.session.refreshToken,
    });
    if (error) throw new Error(error.message);
    await get().refresh();
    return { needsConfirmation: false, message: null };
  },

  signInWithGoogle: async () => {
    const supabase = await getSupabaseAsync();
    if (!supabase) {
      // In DEV / preview without Supabase env vars, complete sign-up / sign-in
      // with 5 starter credits once the white-cover auth transition finishes.
      if (canUseDevInstantAuth()) {
        const snapshot = readDevAccount() ?? createDevAccountSnapshot();
        writeDevAccount(snapshot);
        enforceLocalDataOwnership(snapshot.user.id);
        setGuestFlag(false);
        set({
          signedIn: true,
          devMockSession: true,
          user: snapshot.user,
          profile: snapshot.profile,
          tokens: snapshot.tokens,
          guest: false,
          error: null,
        });
        void import("@/lib/devAdminMock").then(({ syncDevUserPresence }) =>
          syncDevUserPresence({
            id: snapshot.profile.id,
            email: snapshot.profile.email,
            displayName: snapshot.profile.displayName,
          }).catch(() => undefined),
        );
        return;
      }
      return;
    }
    // Desktop (Electron): a full-window redirect to `app://…` can never
    // return from Google. Instead, get the authorize URL without
    // navigating, open it in the dedicated auth window provided by the
    // preload bridge, and complete the (PKCE) exchange when the callback
    // URL (`openharnex://auth/callback?code=…`) is forwarded back.
    // Requires `openharnex://auth/callback` in Supabase → Authentication →
    // URL Configuration → Redirect URLs. The web flow below is unchanged.
    const bridge = typeof window !== "undefined" ? window.skyDesktop : undefined;
    if (bridge?.openOAuth && bridge.onOAuthCallback) {
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: "openharnex://auth/callback", skipBrowserRedirect: true },
      });
      if (error) throw new Error(error.message);
      if (!data?.url) throw new Error("Could not start Google sign-in.");
      let unsubscribe: () => void = () => undefined;
      unsubscribe = bridge.onOAuthCallback((callbackUrl) => {
        unsubscribe();
        void (async () => {
          try {
            const url = new URL(callbackUrl);
            const hash = new URLSearchParams(url.hash.replace(/^#/, ""));
            const oauthError =
              url.searchParams.get("error") ?? hash.get("error") ?? url.searchParams.get("error_description");
            if (oauthError) throw new Error(oauthError);
            const code = url.searchParams.get("code");
            const accessToken = hash.get("access_token") ?? url.searchParams.get("access_token");
            const refreshToken = hash.get("refresh_token") ?? url.searchParams.get("refresh_token");
            if (code) {
              const { error: exchangeError } = await supabase.auth.exchangeCodeForSession(code);
              if (exchangeError) throw new Error(exchangeError.message);
            } else if (accessToken && refreshToken) {
              const { error: sessionError } = await supabase.auth.setSession({
                access_token: accessToken,
                refresh_token: refreshToken,
              });
              if (sessionError) throw new Error(sessionError.message);
            } else {
              throw new Error("Sign-in callback did not include a code or tokens.");
            }
            // onAuthStateChange picks the new session up from here.
          } catch (err) {
            set({ error: err instanceof Error ? err.message : "Google sign-in failed." });
          }
        })();
      });
      await bridge.openOAuth(data.url);
      return;
    }
    const redirectTo = `${window.location.origin}/`;
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo },
    });
    if (error) throw new Error(error.message);
  },

  consumeLocalCredit: (amount = 1) => {
    const { profile, user, tokens, devMockSession } = get();
    if (!profile || amount <= 0) return;
    // Charges are 4dp now; never round a sub-0.01 charge down to free.
    const nextCredits = Math.max(0, Math.round((profile.credits - amount) * 10000) / 10000);
    const nextProfile: SessionProfile = { ...profile, credits: nextCredits };
    set({ profile: nextProfile });
    if (devMockSession && user) {
      writeDevAccount({ user, profile: nextProfile, tokens });
    }
  },

  setCredits: (credits: number) => {
    const { profile, user, tokens, devMockSession } = get();
    if (!profile || !Number.isFinite(credits)) return;
    const nextCredits = Math.max(0, Math.round(credits * 100) / 100);
    const nextProfile: SessionProfile = { ...profile, credits: nextCredits };
    set({ profile: nextProfile });
    if (devMockSession && user) {
      writeDevAccount({ user, profile: nextProfile, tokens });
    }
  },

  loadTokens: async () => {
    const { signedIn, devMockSession, accountsEnabled } = get();
    if (!signedIn) {
      set({ tokens: [] });
      return;
    }
    if (devMockSession || !accountsEnabled) {
      const saved = readDevAccount();
      set({ tokens: saved?.tokens ?? get().tokens });
      return;
    }
    set({ tokensLoading: true });
    try {
      const data = await apiFetch<{ tokens: UserApiToken[] }>("/api/tokens");
      set({ tokens: Array.isArray(data.tokens) ? data.tokens : [] });
    } catch {
      // Keep previous list on transient failures.
    } finally {
      set({ tokensLoading: false });
    }
  },

  createToken: async (rawName: string) => {
    const name = rawName.trim().slice(0, 64);
    if (!name) throw new Error("Enter a token name.");
    const { signedIn, devMockSession, accountsEnabled, user, profile, tokens } = get();
    if (!signedIn) throw new Error("Sign in to create a token.");

    if (devMockSession || !accountsEnabled) {
      if (tokens.length >= 10) throw new Error("You can have up to 10 active tokens.");
      const secret = randomTokenSecret();
      const token: UserApiToken = {
        id: `tok_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        name,
        prefix: `${secret.slice(0, 10)}…${secret.slice(-4)}`,
        createdAt: new Date().toISOString(),
        lastUsedAt: null,
      };
      const nextTokens = [token, ...tokens];
      set({ tokens: nextTokens });
      if (devMockSession && user && profile) {
        writeDevAccount({ user, profile, tokens: nextTokens });
      }
      return { token, secret };
    }

    const res = await apiFetch<{ token: UserApiToken; secret: string }>("/api/tokens", {
      method: "POST",
      body: { name },
    });
    set((state) => ({ tokens: [res.token, ...state.tokens] }));
    return res;
  },

  revokeToken: async (id: string) => {
    const { devMockSession, accountsEnabled, user, profile, tokens } = get();
    if (devMockSession || !accountsEnabled) {
      const nextTokens = tokens.filter((t) => t.id !== id);
      set({ tokens: nextTokens });
      if (devMockSession && user && profile) {
        writeDevAccount({ user, profile, tokens: nextTokens });
      }
      return;
    }
    await apiFetch(`/api/tokens/${encodeURIComponent(id)}`, { method: "DELETE" });
    set((state) => ({ tokens: state.tokens.filter((t) => t.id !== id) }));
  },

  resetDevCredits: () => {
    if (!canUseDevInstantAuth()) return;
    const { devMockSession, user, profile, tokens } = get();
    if (!devMockSession || !profile) return;
    const nextProfile = { ...profile, credits: DEFAULT_SIGNUP_CREDITS };
    set({ profile: nextProfile });
    if (user) {
      writeDevAccount({ user, profile: nextProfile, tokens });
    }
  },

  continueAsGuest: () => {
    enforceLocalDataOwnership("guest");
    setGuestFlag(true);
    set({ guest: true });
  },

  exitGuest: () => {
    setGuestFlag(false);
    set({ guest: false });
  },

  reset: () => {
    setGuestFlag(false);
    set({
      signedIn: false,
      devMockSession: false,
      user: null,
      profile: null,
      tokens: [],
      tokensLoading: false,
      guest: false,
      connectionStatus:
        typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : "online",
      error: null,
    });
  },

  signOut: async () => {
    if (await isDevAdminPreview()) {
      const { disableDevAdminPreview } = await import("@/lib/devAdminMock");
      await disableDevAdminPreview();
    }
    if (get().devMockSession) {
      writeDevAccount(null);
    }
    await performSecureLogout();
  },
}));
