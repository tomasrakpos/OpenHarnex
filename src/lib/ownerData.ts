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
      const { suspendAccountSync } = await import("@/lib/accountSync");
      suspendAccountSync();
      await clearAllData();
      await clearAllProviders();
      await clearAllMeta();
      clearOwnerLocalStorageKeys();
    } catch {
      // Continue anyway — the marker still moves forward so the new account
      // never silently sees a half-wiped workspace.
    } finally {
      writeDataOwner(nextOwner);
      writeGuestRetains(null);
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
  writeDataOwner(null);
  writeGuestRetains(null);
  clearOwnerLocalStorageKeys();
  const { executeSafeSignOut } = await import("@/lib/authService");
  await executeSafeSignOut(options);
}

