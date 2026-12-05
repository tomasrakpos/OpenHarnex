/**
 * Phase 2: Resilient Session Guard, Zero-Leak Sign-Out & Cloud Hydration.
 *
 * Guarantees:
 * 1. Transient network timeouts or 5xx errors NEVER log the user out.
 *    Only explicit token revocation (`invalid_grant`, `session_not_found`,
 *    `refresh_token_not_found`, `user_banned`, `user_not_found`) ends a session.
 * 2. `executeSafeSignOut()` wipes every local table first (bounded), signs out
 *    from Supabase (bounded), deletes leftover IndexedDB databases, clears
 *    `localStorage` & `sessionStorage`, resets all Zustand stores, and
 *    navigates cleanly to `/`.
 * 3. `hydrateUserData()` pulls the signed-in user's conversations, messages,
 *    artifacts, and BYOK providers from PostgreSQL into the local cache so
 *    signing in on a second device immediately shows all previous work.
 */

import type { Session } from "@supabase/supabase-js";
import { clearAllData, clearAllMeta, clearAllProviders, db } from "@/db";
import {
  artifactToProjectVersion,
  cloudDtoToArtifact,
  cloudDtoToChat,
  cloudDtoToMessage,
  fetchCloudConversationDetail,
} from "@/lib/cloudDb";
import { resumeLeaf } from "@/lib/branching";
import { DEV_WALLET_STORAGE_KEY } from "@/lib/previewMockAuth";
import { getSupabaseAsync, supabaseConfigured } from "@/lib/supabase";
import { navigateToLobby, parseChatIdFromPath } from "@/lib/urlRouter";

const TERMINAL_AUTH_ERROR_PATTERNS = [
  "invalid_grant",
  "refresh_token_not_found",
  "session_not_found",
  "session_expired",
  "user_not_found",
  "user_banned",
  "jwt_revoked",
];

/**
 * Returns `true` ONLY when an auth error proves the refresh token or user
 * account was genuinely revoked/deleted — NEVER for network or 5xx errors.
 */
export function isTerminalAuthRevocationError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const errObj = error as {
    code?: string;
    message?: string;
    status?: number;
    name?: string;
  };
  const status = typeof errObj.status === "number" ? errObj.status : undefined;
  // Network offline (0), timeout (408), rate limit (429), or 5xx upstream errors are transient!
  if (
    status === 0 ||
    status === 408 ||
    status === 429 ||
    (status !== undefined && status >= 500)
  ) {
    return false;
  }

  const combined = `${errObj.code ?? ""} ${errObj.message ?? ""} ${errObj.name ?? ""}`.toLowerCase();
  if (
    combined.includes("network") ||
    combined.includes("fetch") ||
    combined.includes("timeout") ||
    combined.includes("abort")
  ) {
    return false;
  }

  return TERMINAL_AUTH_ERROR_PATTERNS.some((pat) => combined.includes(pat));
}

/**
 * Returns `true` when an error is caused by offline network, `Failed to fetch`,
 * request timeout, abort, or upstream `5xx` / `429` rather than auth rejection.
 */
export function isTransientNetworkAuthError(error: unknown): boolean {
  if (!error) return false;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  if (typeof error === "object") {
    const errObj = error as { status?: number; code?: string; message?: string; name?: string };
    const status = typeof errObj.status === "number" ? errObj.status : undefined;
    if (status === 0 || status === 408 || status === 429 || (status !== undefined && status >= 500)) {
      return true;
    }
    const combined = `${errObj.code ?? ""} ${errObj.message ?? ""} ${errObj.name ?? ""}`.toLowerCase();
    if (
      combined.includes("failed to fetch") ||
      combined.includes("network") ||
      combined.includes("load failed") ||
      combined.includes("timeout") ||
      combined.includes("timed out") ||
      combined.includes("abort")
    ) {
      return true;
    }
  }
  return false;
}

export type SessionCheckResult =
  | { status: "active"; session: Session }
  | { status: "transient_error"; session: Session }
  | { status: "revoked"; session: null }
  | { status: "signed_out"; session: null };

/**
 * Checks `getSession()` first and refreshes via `refreshSession()` when needed.
 * Never calls `signOut()` on transient network glitches.
 */
export async function verifyOrRefreshSession(options?: {
  forceRefresh?: boolean;
}): Promise<SessionCheckResult> {
  if (!supabaseConfigured()) {
    return { status: "signed_out", session: null };
  }
  const supabase = await getSupabaseAsync();
  if (!supabase) {
    return { status: "signed_out", session: null };
  }

  const { data, error } = await supabase.auth.getSession();
  if (error) {
    if (isTerminalAuthRevocationError(error)) {
      return { status: "revoked", session: null };
    }
    if (data?.session) {
      return { status: "transient_error", session: data.session };
    }
    return { status: "signed_out", session: null };
  }

  const current = data.session;
  if (!current) {
    return { status: "signed_out", session: null };
  }

  const expiresAtMs = current.expires_at ? current.expires_at * 1000 : Infinity;
  const shouldRefresh = Boolean(options?.forceRefresh) || expiresAtMs - Date.now() < 90_000;
  if (!shouldRefresh) {
    return { status: "active", session: current };
  }

  try {
    const refreshed = await supabase.auth.refreshSession();
    if (refreshed.error) {
      if (isTerminalAuthRevocationError(refreshed.error)) {
        return { status: "revoked", session: null };
      }
      // Network hiccup during refresh: retain current session rather than logging out!
      return { status: "transient_error", session: current };
    }
    if (refreshed.data.session) {
      return { status: "active", session: refreshed.data.session };
    }
    return { status: "transient_error", session: current };
  } catch (err) {
    if (isTerminalAuthRevocationError(err)) {
      return { status: "revoked", session: null };
    }
    return { status: "transient_error", session: current };
  }
}

function deleteSingleIndexedDb(name: string): Promise<void> {
  if (typeof window === "undefined" || !window.indexedDB) return Promise.resolve();
  return new Promise<void>((resolve) => {
    try {
      const req = window.indexedDB.deleteDatabase(name);
      const done = () => resolve();
      req.onsuccess = done;
      req.onerror = done;
      req.onblocked = done;
      window.setTimeout(done, 400);
    } catch {
      resolve();
    }
  });
}

let signOutInFlight: Promise<void> | null = null;

/** True while a sign-out is wiping this browser (hydration must not write). */
export function isSigningOut(): boolean {
  return signOutInFlight !== null;
}

/** Resolves with the promise's value, or `fallback` after `ms` — never hangs. */
function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

const MAIN_DB_NAME = "apiset-pro";
const STUDIO_DB_NAME = "openharnex-studio";

/** True when no account-owned row is left in the main local database. */
async function localWorkspaceIsEmpty(): Promise<boolean> {
  try {
    const counts = await Promise.all([
      db.chats.count(),
      db.messages.count(),
      db.attachments.count(),
      db.versions.count(),
      db.folders.count(),
      db.providers.count(),
      db.models.count(),
      db.secrets.count(),
    ]);
    return counts.every((n) => n === 0);
  } catch {
    return false;
  }
}

/**
 * Atomic Zero-Leak Sign-Out (`executeSafeSignOut`).
 * Ensures zero conversations, artifacts, tokens, or BYOK keys from Account A
 * can ever remain visible to Account B or a subsequent guest session.
 *
 * Order matters: the LOCAL wipe runs before any slow network call, and every
 * awaited step is time-bounded, so an unreachable auth server, a held
 * Supabase auth lock or a blocked IndexedDB delete can no longer leave the
 * previous account's chats/providers on screen. A durable wipe-pending marker
 * (ownerData) stays set until the wipe is verified, so an interrupted
 * sign-out is finished on the next boot instead of being adopted by the next
 * account.
 */
export async function executeSafeSignOut(options?: {
  skipNavigation?: boolean;
  skipFlush?: boolean;
}): Promise<void> {
  if (signOutInFlight) return signOutInFlight;

  signOutInFlight = (async () => {
    let wipeVerified = false;
    const { markLocalWipePending, clearLocalWipePending, clearStudioWorkspace } = await import("@/lib/ownerData");
    try {
      markLocalWipePending();

      // ۱. Flush pending account sync (best-effort, bounded), then HALT it so
      //    no in-flight pull can re-insert rows after the wipe.
      try {
        const accountSync = await import("@/lib/accountSync");
        if (!options?.skipFlush) {
          await accountSync.flushAccountSyncBeforeWipe(2_500);
        }
        accountSync.haltAccountSync();
        accountSync.stopAccountSync();
      } catch {
        // Ignore offline flush errors during logout.
      }

      // ۲. Wipe every account-owned local table FIRST (bounded).
      await withTimeout(
        Promise.allSettled([clearAllData(), clearAllProviders(), clearAllMeta()]).then(() => undefined),
        4_000,
        undefined,
      );
      await clearStudioWorkspace(2_000);
      wipeVerified = await withTimeout(localWorkspaceIsEmpty(), 2_000, false);

      // ۳. End the Supabase session (bounded: the call takes the auth lock and
      //    a network round trip; the local token is removed in step ۵ anyway).
      if (supabaseConfigured()) {
        try {
          const supabase = await withTimeout(getSupabaseAsync(), 2_000, null);
          if (supabase) {
            await withTimeout(
              supabase.auth.signOut().then(() => undefined),
              3_000,
              undefined,
            );
          }
        } catch {
          // Proceed with local wipe even if network is offline.
        }
      }

      // ۴. Delete leftover IndexedDB databases (bounded). The main database is
      //    only deleted when the table wipe could NOT be verified: a delete
      //    that stays "blocked" (another tab, a frozen background tab) also
      //    blocks the next page from opening it — the long frozen splash.
      if (typeof window !== "undefined" && window.indexedDB) {
        const dbNames = new Set<string>();
        try {
          if (typeof window.indexedDB.databases === "function") {
            const dbs = await withTimeout(window.indexedDB.databases(), 1_000, []);
            for (const info of dbs) {
              if (info?.name) dbNames.add(info.name);
            }
          }
        } catch {
          // `indexedDB.databases()` is unsupported in some older browsers.
        }
        dbNames.delete(STUDIO_DB_NAME); // cleared through Dexie above
        if (wipeVerified) {
          dbNames.delete(MAIN_DB_NAME);
        } else {
          dbNames.add(MAIN_DB_NAME);
          try {
            db.close();
          } catch {
            // Ignore close errors.
          }
        }
        await withTimeout(
          Promise.allSettled([...dbNames].map((name) => deleteSingleIndexedDb(name))),
          1_500,
          [],
        );
        if (!db.isOpen()) {
          await withTimeout(db.open().then(() => undefined), 1_500, undefined);
        }
      }

      // ۵. Wipe this app's Web Storage (also drops the Supabase session token).
      //
      // A blanket `localStorage.clear()` is not acceptable: it destroys data
      // that has nothing to do with the signed-out account — chat drafts and
      // project state, the admin panel's own session, other tabs on the same
      // origin — and none of it belongs to the account being signed out. Only
      // keys this app owns are removed, plus the account's IndexedDB (above).
      if (typeof window !== "undefined") {
        // Mark first: if the tab dies during the removal loop, the next boot
        // still knows a wipe was in progress.
        markLocalWipePending();
        purgeOwnStorage(window.localStorage, false);
        purgeOwnStorage(window.sessionStorage, true);
        if (wipeVerified) clearLocalWipePending();
      }

      // ۶. Reset all in-memory Zustand stores
      try {
        const [
          { useAuthStore },
          { useChatsStore },
          { useProvidersStore },
          { useRoutersStore },
          { useUiStore },
        ] = await Promise.all([
          import("@/stores/auth"),
          import("@/stores/chats"),
          import("@/stores/providers"),
          import("@/stores/routers"),
          import("@/stores/ui"),
        ]);

        useAuthStore.getState().reset();
        useChatsStore.getState().reset();
        useProvidersStore.getState().reset();
        useRoutersStore.getState().reset();
        const ui = useUiStore.getState();
        ui.setSelectedArtifactMessageId(null);
        ui.setMobilePanelOpen(false);
        ui.setView("chat");
      } catch {
        // The reload below re-reads the (now empty) storage regardless.
      }

      // ۷. Navigate cleanly to the Lobby (`/`)
      if (!options?.skipNavigation && typeof window !== "undefined") {
        navigateToLobby({ replace: true });
        try {
          window.location.replace("/");
        } catch {
          // Ignore navigation errors in headless/unit test environments.
        }
      }
    } finally {
      signOutInFlight = null;
    }
  })();

  return signOutInFlight;
}

/** Alias matching the security specification for atomic zero-leak logout. */
/**
 * Storage keys this app owns. Everything else in Web Storage belongs to the
 * host page, other tabs or the admin panel and must survive a user sign-out.
 */
const OWN_STORAGE_PREFIXES = ["openharnex.", "openharnex-", "oh:"];
/** Exact keys used by third-party SDKs we drive (Supabase auth). */
const OWN_STORAGE_KEYS = new Set(["sb-auth-token"]);

export function isOwnStorageKey(key: string): boolean {
  if (OWN_STORAGE_KEYS.has(key)) return true;
  return OWN_STORAGE_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/**
 * Keys that are the app's own but are NOT account data, so a sign-out must not remove them.
 *
 * Today that is only the preview mock's wallet (its balance). Removing it would let "sign out, sign in" mint a new
 * mock account with a fresh 5 credits. It holds no chats, keys or tokens: nothing of the signed-out account's work
 * can leak through it.
 */
const KEPT_ON_SIGN_OUT: ReadonlySet<string> = new Set([DEV_WALLET_STORAGE_KEY]);

export function survivesSignOut(key: string): boolean {
  return KEPT_ON_SIGN_OUT.has(key);
}

/**
 * Remove only this app's keys from a Storage instance.
 *
 * `includeAdmin` is false for `localStorage`: an admin session is not the
 * visitor account being signed out, so signing out of the app must not lock the
 * separate `/admin` page out too. `sessionStorage` is per-tab scratch state and
 * is cleared in full.
 */
export function purgeOwnStorage(storage: Storage, includeAdmin: boolean): void {
  try {
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key === null) continue;
      if (!isOwnStorageKey(key)) continue;
      if (survivesSignOut(key)) continue;
      if (!includeAdmin && key.startsWith("openharnex.admin.")) continue;
      keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
  } catch {
    // Private mode can block storage; the in-memory reset still runs.
  }
}

export const performSecureLogout = executeSafeSignOut;

const hydratedForUser = new Map<string, number>();

/**
 * Hydrates conversations, active conversation messages + artifacts, and BYOK
 * providers from PostgreSQL upon login so a second device immediately sees
 * 100% of the user's cloud workspace.
 *
 * Account sync owns the list-level metadata pull (chats/messages/settings/
 * providers) and is started once by `App`; this function never starts a second
 * engine. It only does what the engine cannot: fetch the open conversation's
 * full message tree + artifact versions, then refresh the stores a second
 * device needs to paint immediately.
 */
export async function hydrateUserData(
  userId: string,
  options?: { force?: boolean },
): Promise<void> {
  if (!userId || !supabaseConfigured()) return;
  const lastAt = hydratedForUser.get(userId) ?? 0;
  if (!options?.force && Date.now() - lastAt < 4_000) return;
  hydratedForUser.set(userId, Date.now());

  // Never rewrite the open conversation while a reply is streaming: the cloud
  // rows are a step behind, and re-hydrating mid-stream is what made a finished
  // answer disappear under the user. The next load catches up.
  const { useChatsStore } = await import("@/stores/chats");
  if (useChatsStore.getState().streaming) return;

  try {
    // The open conversation is the one thing the list-level sync cannot restore:
    // its messages and artifact versions are fetched in full so a reload on a
    // second device lands on the same point in the tree.
    const routeChatId = parseChatIdFromPath();
    if (routeChatId) {
      const detail = await fetchCloudConversationDetail(routeChatId);
      if (detail?.conversation && !isSigningOut()) {
        const existingChat = await db.chats.get(routeChatId);
        const existingMsgs = await db.messages.where("chatId").equals(routeChatId).toArray();
        const msgMap = new Map(existingMsgs.map((m) => [m.id, m]));
        const hydratedMessages = detail.messages.map((m) => cloudDtoToMessage(m, msgMap.get(m.id)));
        // Pick the leaf from the tree, never from array order: the cloud sorts by
        // `created_at`, and the assistant row is inserted just before its user
        // prompt, so the last row is the question — taking it as the leaf hid the
        // reply that had just been displayed.
        const lastLeaf = resumeLeaf(hydratedMessages, existingChat?.currentLeafId ?? null);

        const chatObj = {
          ...cloudDtoToChat(detail.conversation, existingChat),
          currentLeafId: lastLeaf,
        };
        await db.chats.put(chatObj);
        if (hydratedMessages.length > 0) {
          await db.messages.bulkPut(hydratedMessages);
        }
        if (detail.artifacts.length > 0) {
          const versions = detail.artifacts
            .map(cloudDtoToArtifact)
            .map(artifactToProjectVersion);
          await db.versions.bulkPut(versions);
        }
      }
    }

    const [{ useProvidersStore }, { useRoutersStore }] = await Promise.all([
      import("@/stores/providers"),
      import("@/stores/routers"),
    ]);

    await Promise.allSettled([
      useChatsStore.getState().load(),
      useProvidersStore.getState().load(),
      useRoutersStore.getState().refresh(),
    ]);
  } catch {
    // Cloud hydration is resilient — transient network errors never crash login.
  }
}
