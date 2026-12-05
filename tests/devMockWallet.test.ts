// @vitest-environment jsdom
// Spend the credits, sign out, sign in again — on the preview/dev mock sign-in the balance must not come back.
//
// This is the one place where "5 credits are recharged after a sign-out and a sign-in" really happened: the mock
// account (no Supabase in the bundle, preview hosts and `vite` dev only) was deleted at sign-out and the next
// sign-in minted a brand-new account with a fresh 5 credits. A real account is unaffected — its balance is read
// from the server — and the last test pins that the mock's wallet is never touched there.
//
// The tests drive the real Zustand auth store. The sign-out step runs the real Web-Storage purge of
// `executeSafeSignOut` (not a copy of its rule); a "page reload" is a fresh import of the store on the same storage.
import { beforeEach, describe, expect, it, vi } from "vitest";

const flags = vi.hoisted(() => ({
  configured: false,
  oauth: vi.fn(async () => ({ error: null as { message: string } | null })),
}));

vi.mock("@/lib/supabase", () => ({
  supabaseConfigured: () => flags.configured,
  getSupabaseAsync: async () => (flags.configured ? { auth: { signInWithOAuth: flags.oauth } } : null),
  getSupabase: () => null,
  currentAccessToken: async () => null,
}));

vi.mock("@/lib/devAdminMock", () => ({
  devAdminPreview: async () => false,
  disableDevAdminPreview: async () => undefined,
  syncDevUserPresence: async () => ({ blocked: false }),
  recordDevUserMessage: async () => undefined,
}));

vi.mock("@/lib/authService", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/authService")>();
  return {
    ...actual,
    hydrateUserData: vi.fn(async () => undefined),
    isTransientNetworkAuthError: () => false,
    verifyOrRefreshSession: async () => ({ status: "active" }),
  };
});

vi.mock("@/lib/ownerData", async () => {
  const authService = await vi.importActual<typeof import("@/lib/authService")>("@/lib/authService");
  return {
    enforceLocalDataOwnership: vi.fn(() => "kept"),
    // The real sign-out removes the app's own Web Storage and resets the stores; run those same steps.
    performSecureLogout: vi.fn(async () => {
      authService.purgeOwnStorage(window.localStorage, false);
      authService.purgeOwnStorage(window.sessionStorage, true);
      const { useAuthStore } = await import("@/stores/auth");
      useAuthStore.getState().reset();
    }),
  };
});

const WALLET_KEY = "openharnex.devWallet.v1";
const ACCOUNT_KEY = "openharnex.devAccount.v1";

/** The page (re)loads: a fresh module graph over the same Web Storage. */
async function loadStore() {
  vi.resetModules();
  const { useAuthStore } = await import("@/stores/auth");
  return useAuthStore;
}
type Store = Awaited<ReturnType<typeof loadStore>>;

const credits = (store: Store) => store.getState().profile?.credits;

/** Sign out the way the app does, then reload the page (the real sign-out ends with a navigation to "/"). */
async function signOutAndReload(store: Store): Promise<Store> {
  await store.getState().signOut();
  expect(store.getState().signedIn).toBe(false);
  expect(window.localStorage.getItem(ACCOUNT_KEY), "the session is gone after a sign-out").toBeNull();
  const reloaded = await loadStore();
  expect(reloaded.getState().signedIn, "the reloaded app starts signed out").toBe(false);
  return reloaded;
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  flags.configured = false;
  flags.oauth.mockClear();
});

describe("preview mock sign-in: the balance survives a sign-out", () => {
  it("spends all 5 credits, signs out, signs in again: same account, still 0", async () => {
    let store = await loadStore();
    await store.getState().signInWithGoogle();
    const first = store.getState().profile!;
    expect(first.credits).toBe(5);

    store.getState().consumeLocalCredit(5);
    expect(credits(store)).toBe(0);

    store = await signOutAndReload(store);
    await store.getState().signInWithGoogle();

    expect(store.getState().profile?.id, "it is the same account, not a new one").toBe(first.id);
    expect(credits(store), "nothing was recharged").toBe(0);
    expect(store.getState().profile?.email).toBe(first.email);
  });

  it("keeps a partly spent balance through several sign-outs and sign-ins", async () => {
    let store = await loadStore();
    await store.getState().signInWithGoogle();
    store.getState().consumeLocalCredit(2.5);

    for (let round = 1; round <= 3; round += 1) {
      store = await signOutAndReload(store);
      await store.getState().signInWithGoogle();
      expect(credits(store), `after sign-in #${round + 1}`).toBe(2.5);
    }
  });

  it("follows the balance the server reports (setCredits) and every later charge", async () => {
    let store = await loadStore();
    await store.getState().signInWithGoogle();
    store.getState().setCredits(3.25);
    store.getState().consumeLocalCredit(0.25);

    store = await signOutAndReload(store);
    await store.getState().signInWithGoogle();
    expect(credits(store)).toBe(3);
  });

  it("the explicit 'reset demo credits' button still refills it — and that refill is what is kept", async () => {
    let store = await loadStore();
    await store.getState().signInWithGoogle();
    store.getState().consumeLocalCredit(5);
    store.getState().resetDevCredits();
    expect(credits(store)).toBe(5);

    // signed out right after the refill: the refill itself is what comes back (not the 0 from before it)
    store = await signOutAndReload(store);
    await store.getState().signInWithGoogle();
    expect(credits(store)).toBe(5);

    // and spending after it is remembered again
    store.getState().consumeLocalCredit(1);
    store = await signOutAndReload(store);
    await store.getState().signInWithGoogle();
    expect(credits(store)).toBe(4);
  });

  it("a browser that has never had a mock account gets one with 5 credits; clearing the site data starts over", async () => {
    let store = await loadStore();
    await store.getState().signInWithGoogle();
    const first = store.getState().profile!;
    expect(first.credits).toBe(5);
    store.getState().consumeLocalCredit(5);

    window.localStorage.clear(); // "clear site data": the only way to get a different mock account on purpose
    store = await loadStore();
    await store.getState().signInWithGoogle();
    expect(store.getState().profile?.id).not.toBe(first.id);
    expect(credits(store)).toBe(5);
  });

  it("ignores a damaged wallet instead of trusting it", async () => {
    for (const damaged of [
      "not json at all",
      "null",
      JSON.stringify({ id: "dev-user-x" }),
      JSON.stringify({ id: "dev-user-x", email: "x@openharnex.local", credits: -3 }),
      JSON.stringify({ id: "dev-user-x", email: "x@openharnex.local", credits: "5" }),
      JSON.stringify({ id: "", email: "x@openharnex.local", credits: 2 }),
    ]) {
      window.localStorage.clear();
      window.localStorage.setItem(WALLET_KEY, damaged);
      const store = await loadStore();
      await store.getState().signInWithGoogle();
      expect(store.getState().profile?.id, damaged).toMatch(/^dev-user-/);
      expect(store.getState().profile?.id, damaged).not.toBe("dev-user-x");
      expect(credits(store), damaged).toBe(5);
      // and the wallet is valid again afterwards
      expect(JSON.parse(window.localStorage.getItem(WALLET_KEY)!).credits).toBe(5);
    }
  });
});

describe("a real account never touches the mock wallet", () => {
  it("with Supabase configured, signing in goes to Google and nothing is written to the wallet", async () => {
    flags.configured = true;
    const store = await loadStore();
    await store.getState().signInWithGoogle();

    expect(flags.oauth).toHaveBeenCalledTimes(1);
    expect(store.getState().profile).toBeNull();
    expect(store.getState().devMockSession).toBe(false);
    expect(window.localStorage.getItem(WALLET_KEY)).toBeNull();
    expect(window.localStorage.getItem(ACCOUNT_KEY)).toBeNull();
  });

  it("with Supabase configured, a leftover wallet is never read and a real balance is never written to it", async () => {
    const leftover = JSON.stringify({ id: "dev-user-old", email: "old@openharnex.local", credits: 0, createdAt: "2026-01-01T00:00:00.000Z" });
    window.localStorage.setItem(WALLET_KEY, leftover);
    flags.configured = true;
    const store = await loadStore();

    // a real, server-backed account is signed in (as after /api/session)
    store.setState({
      signedIn: true,
      devMockSession: false,
      profile: {
        id: "11111111-1111-4111-8111-111111111111",
        email: "member@example.com",
        displayName: "Member",
        role: "user",
        status: "active",
        credits: 5,
        dailyTokenLimit: null,
        monthlyTokenLimit: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        lastSeenAt: "2026-01-01T00:00:00.000Z",
        isAdmin: false,
      },
    });
    store.getState().consumeLocalCredit(2);
    store.getState().setCredits(1);
    store.getState().resetDevCredits();

    expect(window.localStorage.getItem(WALLET_KEY), "the wallet is untouched").toBe(leftover);
    expect(window.localStorage.getItem(ACCOUNT_KEY)).toBeNull();
  });
});
