// @vitest-environment jsdom
// Phase B — the header/profile gauge must read 5.00 immediately after signing
// in, without the user reloading the page.
//
// This drives the real Zustand auth store (not a copy of its logic):
//   * `signIn()` -> setSession() -> refresh() -> GET /api/session -> profile.credits
//   * a stored Supabase session at boot -> init() -> refresh() -> 5 credits
// The store is the exact source the header gauge reads (`profile?.credits`),
// so a green test here means the first painted gauge value is 5.
import { beforeEach, describe, expect, it, vi } from "vitest";

const SESSION_USER_ID = "22222222-2222-4222-8222-222222222222";
const ACCESS_TOKEN = "session-access-token";

const sessionPayload = {
  id: SESSION_USER_ID,
  email: "fresh.member@example.com",
  displayName: "Fresh Member",
  role: "user",
  status: "active",
  credits: 5,
  dailyTokenLimit: null,
  monthlyTokenLimit: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  lastSeenAt: "2026-01-01T00:00:00.000Z",
  isAdmin: false,
};

const fakeSession = {
  access_token: ACCESS_TOKEN,
  refresh_token: "refresh-token",
  user: {
    id: SESSION_USER_ID,
    email: "fresh.member@example.com",
    user_metadata: { full_name: "Fresh Member" },
  },
};

const setSession = vi.fn(async () => {
  // Real supabase-js: setSession persists the session, makes getSession()
  // return it, and notifies onAuthStateChange with SIGNED_IN.
  currentSession = fakeSession;
  window.localStorage.setItem("openharnex-auth", JSON.stringify({ currentSession }));
  listener?.("SIGNED_IN", fakeSession);
  return { error: null };
});
let currentSession: typeof fakeSession | null = fakeSession;
type Listener = (event: string, session: unknown) => void;
let listener: Listener | null = null;

const getSession = vi.fn(async () => ({ data: { session: currentSession } }));
const authListener = vi.fn((fn: Listener) => {
  // supabase-js replays INITIAL_SESSION to a new subscriber (async).
  listener = fn;
  return { data: { subscription: { unsubscribe: () => undefined } } };
});

function fakeClient() {
  return {
    auth: { setSession, getSession, onAuthStateChange: authListener },
  };
}

vi.mock("@/lib/supabase", () => ({
  supabaseConfigured: () => true,
  getSupabaseAsync: async () => fakeClient(),
  getSupabase: () => fakeClient(),
  currentAccessToken: async () => ACCESS_TOKEN,
}));

vi.mock("@/lib/devAdminMock", () => ({
  devAdminPreview: async () => false,
  syncDevUserPresence: async () => ({ blocked: false }),
}));

vi.mock("@/lib/authService", () => ({
  hydrateUserData: vi.fn(async () => undefined),
  isTransientNetworkAuthError: () => false,
  verifyOrRefreshSession: async () => ({ status: "active" }),
}));

vi.mock("@/lib/ownerData", () => ({
  enforceLocalDataOwnership: vi.fn(() => "kept"),
  performSecureLogout: vi.fn(async () => undefined),
}));

interface FetchCall {
  url: string;
  method: string;
}

function installFetch(options?: { sessionStatus?: number }) {
  const calls: FetchCall[] = [];
  const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method });
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

    if (url.endsWith("/api/config")) return json({ data: { accountsEnabled: true, signupOpen: true } });
    if (url.endsWith("/api/auth/login")) {
      return json({
        data: {
          session: { accessToken: ACCESS_TOKEN, refreshToken: "refresh-token" },
          user: { id: SESSION_USER_ID, email: sessionPayload.email, displayName: sessionPayload.displayName },
          message: null,
        },
      });
    }
    if (url.endsWith("/api/session")) {
      if (options?.sessionStatus && options.sessionStatus !== 200) {
        return json({ error: { message: "nope" } }, options.sessionStatus);
      }
      return json({ data: sessionPayload });
    }
    return json({ data: null });
  });
  vi.stubGlobal("fetch", mockFetch);
  return calls;
}

function freshStore() {
  vi.resetModules();
  return import("@/stores/auth");
}

beforeEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
  setSession.mockClear();
  getSession.mockClear();
  authListener.mockClear();
  listener = null;
  currentSession = fakeSession;
});

describe("credits visible right after sign-in (no manual refresh)", () => {
  it("loads the 5-credit profile as part of signIn()", async () => {
    installFetch();
    const { useAuthStore } = await freshStore();

    // Start signed out, exactly like a first-time visitor.
    currentSession = null;
    expect(useAuthStore.getState().profile).toBeNull();
    // A real deployment enables accounts through init(); without it refresh()
    // deliberately short-circuits (guests never hit /api/session).
    await useAuthStore.getState().init();
    expect(useAuthStore.getState().signedIn).toBe(false);

    await useAuthStore.getState().signIn("fresh.member@example.com", "correct horse");

    const state = useAuthStore.getState();
    expect(setSession).toHaveBeenCalledTimes(1);
    expect(state.signedIn).toBe(true);
    expect(state.profile?.credits).toBe(5);
    expect(state.profile?.id).toBe(SESSION_USER_ID);
  });

  it("restores 5 credits when a stored session boots the app", async () => {
    installFetch();
    // A stored Supabase session is what makes init() restore the profile.
    window.localStorage.setItem("openharnex-auth", JSON.stringify({ state: { session: fakeSession } }).repeat(2));
    const { useAuthStore } = await freshStore();

    await useAuthStore.getState().init();

    const state = useAuthStore.getState();
    expect(state.ready).toBe(true);
    expect(state.signedIn).toBe(true);
    expect(state.profile?.credits).toBe(5);
  });

  it("keeps the store usable when /api/session is momentarily unavailable", async () => {
    installFetch({ sessionStatus: 503 });
    window.localStorage.setItem("openharnex-auth", JSON.stringify({ state: { session: fakeSession } }).repeat(2));
    const { useAuthStore } = await freshStore();

    await useAuthStore.getState().init();

    const state = useAuthStore.getState();
    // No crash, no bogus zero, and the session itself is preserved.
    expect(state.ready).toBe(true);
    expect(state.user?.id).toBe(SESSION_USER_ID);
    expect(state.profile?.credits ?? 5).toBe(5);
  });

  it("exposes the same 5-credit constant the server grant uses", async () => {
    const { DEFAULT_SIGNUP_CREDITS } = await freshStore();
    expect(DEFAULT_SIGNUP_CREDITS).toBe(5);
  });
});
