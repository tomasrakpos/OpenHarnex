/**
 * Per-account isolation for the local (IndexedDB) workspace.
 *
 * Previously everything the app stored locally — chats, messages, attachments,
 * versions, folders, providers, models, encrypted API keys — persisted
 * regardless of which account was signed in, so logging into a different
 * account revealed the previous account's data. That was not intentional: no
 * anti-abuse rule ever needed it, and the server enforces its own credit
 * limits (with Supabase-side reservation/auto-release), so local data had
 * zero blocking value — it was purely a privacy leak.
 *
 * The policy now matches what users expect from ChatGPT & co:
 *
 *  - one owner per browser profile, tracked by a `dataOwner` marker;
 *  - a SECOND marker (`guestRetains`) remembers WHICH account's data is
 *    currently quarantined under a guest session, so:
 *      A signs out -> guest -> account A signs back in  => A gets the data back;
 *      A signs out -> guest -> account B signs in       => wipe (A's data must
 *                                                            never reach B);
 *  - same-account re-login after sign-out keeps everything;
 *  - guest work created without any account being involved is adopted by the
 *    first real account that signs in (guest rows were made by this browser);
 *  - account A signs out, account B signs in (a DIFFERENT account — the
 *    reported bug) => all user-owned local data is wiped and the app reloads
 *    so every in-memory store re-reads the now-empty storage.
 *
 * Since account sync landed (supabase `user_sync_records` + Storage), signing
 * out ALSO wipes the local workspace: the account's data lives on the server
 * and is re-pulled on the next sign-in. `wipeBrowserWorkspace()` below is the
 * one implementation used by both the sign-out path and account switching; it
 * suspends sync hooks first so the wipe never emits phantom tombstones.
 */
import { clearAllData, clearAllMeta, clearAllProviders } from "@/db";

const MARKER_KEY = "openharnex.dataOwner.v1";
const RETAINS_KEY = "openharnex.guestRetains.v1";
/**
 * Durable "a sign-out wipe has not been confirmed yet" flag. Set at the very
 * start of sign-out and only removed once the local tables were verified
 * empty. If the sign-out is interrupted (page left mid-way, a hung network
 * call, a crash), the next boot / sign-in finishes the wipe instead of letting
 * the next account "adopt" the previous account's chats and providers.
 */
const WIPE_PENDING_KEY = "openharnex.wipePending.v1";
const LOCALSTORAGE_OWNER_KEYS = [
  "openharnex.catalog.v1",
  "openharnex.routers.v1",
  "openharnex.routeHealth.v1",
  "openharnex.msg.feedback",
];

let wiping = false;

export function readDataOwner(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(MARKER_KEY);
  } catch {
    return null;
  }
}

function readGuestRetains(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(RETAINS_KEY);
  } catch {
    return null;
  }
}

function writeDataOwner(value: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (value === null) window.localStorage.removeItem(MARKER_KEY);
    else window.localStorage.setItem(MARKER_KEY, value);
  } catch {
    // Private mode can block storage; a wipe still happened in Dexie.
  }
}

function writeGuestRetains(value: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (value === null) window.localStorage.removeItem(RETAINS_KEY);
    else window.localStorage.setItem(RETAINS_KEY, value);
  } catch {
    // ignore
  }
}

function clearOwnerLocalStorageKeys(): void {
  try {
    for (const key of LOCALSTORAGE_OWNER_KEYS) window.localStorage.removeItem(key);
  } catch {
    // Storage may be unavailable; ignore.
  }
}

export function markLocalWipePending(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(WIPE_PENDING_KEY, "1");
  } catch {
    // Private mode can block storage; the in-page wipe still runs.
  }
}

export function hasLocalWipePending(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(WIPE_PENDING_KEY) !== null;
  } catch {
    return false;
  }
}

export function clearLocalWipePending(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(WIPE_PENDING_KEY);
  } catch {
    // ignore
  }
}

const STUDIO_DB_NAME = "openharnex-studio";
const STUDIO_LAST_PROJECT_KEY = "openharnex.studio.lastProject";

/**
 * Clears Harnex Studio projects/versions/components (their own IndexedDB) with
 * raw IndexedDB: importing the Studio module would download the Studio engine
 * chunk on the boot path. Never throws and always settles within `timeoutMs`;
 * never creates the database when it does not exist yet.
 */
export function clearStudioWorkspace(timeoutMs = 1_500): Promise<void> {
  try {
    window.localStorage.removeItem(STUDIO_LAST_PROJECT_KEY);
  } catch {
    // ignore
  }
  const idb = typeof window !== "undefined" ? window.indexedDB : undefined;
  if (!idb) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    const finish = () => {
      clearTimeout(timer);
      done();
    };
    const run = () => {
      try {
        const request = idb.open(STUDIO_DB_NAME);
        request.onupgradeneeded = () => {
          // The database did not exist: abort so we never create an empty one.
          request.transaction?.abort();
        };
        request.onerror = finish;
        request.onblocked = finish;
        request.onsuccess = () => {
          const database = request.result;
          database.onversionchange = () => database.close();
          const names = Array.from(database.objectStoreNames);
          if (names.length === 0) {
            database.close();
            finish();
            return;
          }
          try {
            const tx = database.transaction(names, "readwrite");
            for (const name of names) tx.objectStore(name).clear();
            tx.oncomplete = () => {
              database.close();
              finish();
            };
            tx.onerror = tx.onabort = () => {
              database.close();
              finish();
            };
          } catch {
            database.close();
            finish();
          }
        };
      } catch {
        finish();
      }
    };
    run();
  });
}

async function clearAllLocalTables(): Promise<void> {
  const { suspendAccountSync } = await import("@/lib/accountSync");
  suspendAccountSync();
  await clearAllData();
  await clearAllProviders();
  await clearAllMeta();
  clearOwnerLocalStorageKeys();
}

/**
 * Boot-time safety net: finishes a sign-out wipe that did not complete (see
 * `WIPE_PENDING_KEY`). Must run BEFORE the stores read IndexedDB. Returns
 * true when a wipe was performed.
 */
export async function completePendingLocalWipe(): Promise<boolean> {
  if (!hasLocalWipePending()) return false;
  try {
    await clearAllLocalTables();
    await clearStudioWorkspace();
    writeDataOwner(null);
    writeGuestRetains(null);
    clearLocalWipePending();
  } catch {
    // Keep the marker so the next boot/sign-in retries the wipe.
  }
  return true;
}

export type OwnershipOutcome = "kept" | "adopted" | "wiped";

function adopt(marker: string): OwnershipOutcome {
  writeDataOwner(marker);
  writeGuestRetains(null);
  return "adopted";
}

function wipeForNewOwner(nextOwner: string): OwnershipOutcome {
  if (wiping) return "wiped";
  wiping = true;
  void (async () => {
    try {
      await clearAllLocalTables();
      clearLocalWipePending();
    } catch {
      // Continue anyway — the marker still moves forward so the new account
      // never silently sees a half-wiped workspace.
    } finally {
      writeDataOwner(nextOwner);
      writeGuestRetains(null);
      await clearStudioWorkspace();
      // Every in-memory store holds pre-wipe rows; a clean reload re-reads
      // storage (now owned by the new account) instead of leaking.
      window.location.reload();
    }
  })();
  return "wiped";
}

/**
 * Wipe EVERYTHING this browser knows about the account: chats, messages,
 * attachments, project versions, folders, providers, models, encrypted API
 * keys, settings, the device vault key and every sync cursor. Used by the
 * explicit sign-out flow after a best-effort push to the server.
 *
 * Callers are responsible for reloading the window afterwards.
 */
export async function wipeBrowserWorkspace(): Promise<void> {
  if (wiping) return;
  wiping = true;
  const { suspendAccountSync } = await import("@/lib/accountSync");
  suspendAccountSync();
  try {
    await Promise.allSettled([clearAllData(), clearAllProviders(), clearAllMeta()]);
  } finally {
    clearOwnerLocalStorageKeys();
    writeDataOwner(null);
    writeGuestRetains(null);
    wiping = false;
    // Sync stays suspended until the next sign-in; startAccountSync resumes it.
  }
}

/**
 * Aligns local data ownership with the account that is taking over the
 * browser. Pass `null` when nobody is taking over (e.g. signing out) — the
 * data is kept for the previous owner's possible re-login.
 */
export function enforceLocalDataOwnership(nextOwner: string | null): OwnershipOutcome {
  if (nextOwner === null || typeof window === "undefined") return "kept";
  // An earlier sign-out never confirmed its wipe: whatever is still stored
  // belongs to the PREVIOUS account, so it must not be adopted by anyone.
  if (hasLocalWipePending()) return wipeForNewOwner(nextOwner);
  const prev = readDataOwner();
  if (prev === nextOwner) return "kept";

  const nextIsGuest = nextOwner === "guest";

  if (!nextIsGuest) {
    // An account is taking over the browser.
    if (prev === null) return adopt(nextOwner); // fresh browser / legacy install
    if (prev === "guest") {
      const retained = readGuestRetains();
      // Straight guest work (no quarantined account behind it) or the
      // quarantined owner itself signing back in -> keep the data.
      if (retained === null || retained === nextOwner) return adopt(nextOwner);
      // A different account is taking over a guest session that is currently
      // quarantining ANOTHER account's data -> wipe.
      return wipeForNewOwner(nextOwner);
    }
    // Direct account -> different account.
    return wipeForNewOwner(nextOwner);
  }

  // A guest session is starting.
  if (prev === null) return adopt("guest");
  if (prev === "guest") return "kept";
  // prev is an account A: quarantine A's data (no destruction) so the guest
  // session shows the browser owner's local state, and so we can tell a
  // returning A from a foreign account B later.
  writeGuestRetains(prev);
  writeDataOwner("guest");
  return "adopted";
}

/**
 * Atomic, zero-leak secure logout (`performSecureLogout`):
 * 1. Ends the active Supabase session (`supabase.auth.signOut()`).
 * 2. Resets all Zustand stores (`auth`, `chats`, `providers`, `routers`, `ui`) to `initialState`.
 * 3. Wipes all user-owned IndexedDB tables (`chats`, `messages`, `attachments`, `versions`, `providers`, `meta`)
 *    and clears `dataOwner` / `guestRetains` isolation markers.
 * 4. Clears `sessionStorage` and chat/session `localStorage` keys completely.
 */
export async function performSecureLogout(options?: {
  skipNavigation?: boolean;
  skipFlush?: boolean;
}): Promise<void> {
  markLocalWipePending();
  writeDataOwner(null);
  writeGuestRetains(null);
  clearOwnerLocalStorageKeys();
  const { executeSafeSignOut } = await import("@/lib/authService");
  await executeSafeSignOut(options);
}

