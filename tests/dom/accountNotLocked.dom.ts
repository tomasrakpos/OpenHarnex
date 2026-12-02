// @vitest-environment jsdom
// Regression — an account that has credits must never be shown the
// "sign in to unlock models" wall while its profile is still in flight.
//
// Reported symptom: the database showed 5.00 credits for the signed-in account
// (profiles.credits and user_credits.balance both 5.00, migration 0015 in sync)
// yet the composer was still locked. The UI lock is `!signedIn`
// (EmptyState/ThreadComposer), so the wall is only legitimate when nobody is
// signed in. These tests pin the three states apart:
//
//   guest / logged out      -> locked (unchanged)
//   account, credits in flight -> neutral "loading", never the lock
//   account, credits loaded -> unlocked and showing the server value
//
// A stale cached balance is also pinned: a 5xx / network failure must clear the
// number instead of presenting it as if the server had just confirmed it.
import { beforeEach, describe, expect, it, vi } from "vitest";

const SESSION_USER_ID = "33333333-3333-4333-8333-333333333333";
const ACCESS_TOKEN = "account-access-token";

const sessionPayload = {
  id: SESSION_USER_ID,
  email: "returning.member@example.com",
  displayName: "Returning Member",
  role: "user",
  status: "active",
  credits: 5,
  dailyTokenLimit: null,
  monthlyTokenLimit: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  lastSeenAt: "2026-01-02T00:00:00.000Z",
  isAdmin: false,
};

const storedSession = {
  access_token: ACCESS_TOKEN,
  refresh_token: "refresh-token",
  user: {
    id: SESSION_USER_ID,
    email: "returning.member@example.com",
    user_metadata: { full_name: "Returning Member" },
  },
};

let currentSession: typeof storedSession | null = storedSession;
type Listener = (event: string, session: unknown) => void;
let listener: Listener | null = null;

const getSession = vi.fn(async () => ({ data: { session: currentSession } }));

vi.mock("@/lib/supabase", () => ({
  supabaseConfigured: () => true,
  getSupabaseAsync: async () => ({
    auth: {
      getSession,
      onAuthStateChange: (fn: Listener) => {
        listener = fn;
        return { data: { subscription: { unsubscribe: () => undefined } } };
      },
      refreshSession: async () => ({ data: { session: currentSession }, error: null }),
    },
  }),
  getSupabase: () => null,
  currentAccessToken: async () => ACCESS_TOKEN,
}));

vi.mock("@/lib/devAdminMock", () => ({
  devAdminPreview: async () => false,
  syncDevUserPresence: async () => ({ blocked: false }),
}));

vi.mock("@/lib/authService", () => ({
  hydrateUserData: vi.fn(async () => undefined),
  isTransientNetworkAuthError: () => false,
  verifyOrRefreshSession: async () => ({ status: "active", session: currentSession }),
}));

vi.mock("@/lib/ownerData", () => ({
  enforceLocalDataOwnership: vi.fn(() => "kept"),
  performSecureLogout: vi.fn(async () => undefined),
}));

const ok = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/**
 * Installs a fetch double. `session` controls what `/api/session` answers; when it
 * is a promise the caller decides when the profile response resolves, which is
 * exactly the window in which the reported bug showed the locked wall.
 */
function installFetch(options: {
  session:
    | { kind: "ok" }
    | { kind: "status"; status: number }
    | { kind: "deferred" };
}) {
  let release: (() => void) | null = null;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith("/api/config")) return ok({ data: { accountsEnabled: true, signupOpen: true } });
    if (url.endsWith("/api/session")) {
      if (options.session.kind === "deferred") {
        await gate;
        return ok({ data: sessionPayload });
      }
      if (options.session.kind === "status") {
        return ok({ error: { message: "unavailable", status: options.session.status } }, options.session.status);
      }
      return ok({ data: sessionPayload });
    }
    return ok({ data: null });
  });
  vi.stubGlobal("fetch", mockFetch);
  return { release: () => release?.() };
}

function bootStoredSession() {
  // A stored Supabase session is what makes init() restore the account instead of
  // treating the visitor as a guest.
  window.localStorage.setItem("openharnex-auth", "x".repeat(64));
}

async function importStore() {
  vi.resetModules();
  return import("@/stores/auth");
}

beforeEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
  getSession.mockClear();
  listener = null;
  currentSession = storedSession;
});

describe("a signed-in account is never shown the locked composer", () => {
  it("marks the profile as loading instead of leaving it null and locked", async () => {
    bootStoredSession();
    const { release } = installFetch({ session: { kind: "deferred" } });
    const { useAuthStore } = await importStore();

    const initPromise = useAuthStore.getState().init();

    // The redirect from Google lands here: the Supabase user is known, the
    // profile is not. This is the exact state that used to render the lock.
    await vi.waitFor(() => {
      expect(useAuthStore.getState().user?.id).toBe(SESSION_USER_ID);
    });
    const pending = useAuthStore.getState();
    expect(pending.profile).toBeNull();
    expect(pending.profileLoading).toBe(true);
    // The composer keys off signedIn || (profileLoading && user): unlocked path.
    expect(Boolean(pending.user) || pending.signedIn).toBe(true);

    release();
    await initPromise;

    const settled = useAuthStore.getState();
    expect(settled.profileLoading).toBe(false);
    expect(settled.signedIn).toBe(true);
    expect(settled.profile?.credits).toBe(5);
  });

  it("shows the server value once /api/session answers", async () => {
    bootStoredSession();
    installFetch({ session: { kind: "ok" } });
    const { useAuthStore } = await importStore();

    await useAuthStore.getState().init();

    const state = useAuthStore.getState();
    expect(state.signedIn).toBe(true);
    expect(state.profileLoading).toBe(false);
    expect(state.profile?.credits).toBe(5);
    expect(state.profile?.id).toBe(SESSION_USER_ID);
  });

  it("stays unlocked through a transient /api/session failure, without a fake balance", async () => {
    bootStoredSession();
    installFetch({ session: { kind: "status", status: 503 } });
    const { useAuthStore } = await importStore();

    await useAuthStore.getState().init();

    const state = useAuthStore.getState();
    // The session itself survives (no spurious sign-out on a 5xx) ...
    expect(state.user?.id).toBe(SESSION_USER_ID);
    // ... the loading state ends ...
    expect(state.profileLoading).toBe(false);
    // ... and no number is invented for a profile the server never confirmed.
    expect(state.profile).toBeNull();
  });

  it("keeps a returning account unlocked after a retry succeeds", async () => {
    bootStoredSession();
    installFetch({ session: { kind: "status", status: 503 } });
    const { useAuthStore } = await importStore();
    await useAuthStore.getState().init();
    expect(useAuthStore.getState().profile).toBeNull();

    // Network recovered: a manual refresh must load the profile and the balance.
    installFetch({ session: { kind: "ok" } });
    await useAuthStore.getState().refresh();

    const state = useAuthStore.getState();
    expect(state.profile?.credits).toBe(5);
    expect(state.signedIn).toBe(true);
    expect(state.profileLoading).toBe(false);
  });
});

describe("guests and invalid sessions keep the lock", () => {
  it("a guest with no stored session never hits /api/session and stays signed out", async () => {
    installFetch({ session: { kind: "ok" } });
    const { useAuthStore } = await importStore();

    await useAuthStore.getState().init();

    const state = useAuthStore.getState();
    expect(state.signedIn).toBe(false);
    expect(state.user).toBeNull();
    expect(state.profileLoading).toBe(false);
    expect(fetch).not.toHaveBeenCalledWith(
      expect.stringContaining("/api/session"),
      expect.anything(),
    );
  });

  it("an expired session is a distinct state from a network failure", async () => {
    bootStoredSession();
    // getSession() reports nothing: the browser holds no usable token.
    currentSession = null;
    installFetch({ session: { kind: "status", status: 401 } });
    const { useAuthStore } = await importStore();

    await useAuthStore.getState().init();

    const state = useAuthStore.getState();
    expect(state.signedIn).toBe(false);
    expect(state.profile).toBeNull();
    expect(state.profileLoading).toBe(false);
    // Signed out + online = "sign in to continue", not "network down".
    expect(state.connectionStatus).toBe("online");
  });
});
