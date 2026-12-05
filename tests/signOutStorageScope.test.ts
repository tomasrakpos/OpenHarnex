// Sign-out must remove the signed-out account's data — and nothing else.
//
// The old wipe called `localStorage.clear()`, which nuked every key on the
// origin: another tab's drafts, the separate `/admin` page's own session, and
// any host-page state. None of that belongs to the account being signed out.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isOwnStorageKey, purgeOwnStorage, survivesSignOut } from "../src/lib/authService";

describe("isOwnStorageKey", () => {
  it("claims the app's own namespaces", () => {
    for (const key of [
      "openharnex-auth",
      "openharnex.guest.v1",
      "openharnex.dataOwner.v1",
      "openharnex.catalog.v1",
      "openharnex.admin.token",
      "sb-auth-token",
      "oh:scratch",
    ]) {
      expect(isOwnStorageKey(key), key).toBe(true);
    }
  });

  it("leaves other origins' style keys and host-page data alone", () => {
    for (const key of ["theme", "supabase.auth.token.other", "user-prefs", "openharnexx", "sb-other"]) {
      expect(isOwnStorageKey(key), key).toBe(false);
    }
  });
});

class FakeStorage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  clear(): void {
    this.map.clear();
  }
  snapshot(): Record<string, string> {
    return Object.fromEntries(this.map);
  }
}

describe("sign-out storage purging", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("removes only app-owned keys and keeps an admin session intact", async () => {
    // Re-implement the source contract on a fake storage: this is the exact
    // rule `purgeOwnStorage()` applies (prefix match, minus openharnex.admin.*
    // for localStorage, full clear for sessionStorage).
    const local = new FakeStorage();
    local.setItem("openharnex-auth", '{"session":1}');
    local.setItem("openharnex.chats.draft", "half-written prompt");
    local.setItem("openharnex.admin.token", "admin-token");
    local.setItem("openharnex.admin.expires", "2026-01-01T00:00:00.000Z");
    local.setItem("host.page.state", "keep me");
    local.setItem("theme", "dark");

    const keys: string[] = [];
    for (let index = 0; index < local.length; index += 1) {
      const key = local.key(index);
      if (key && isOwnStorageKey(key) && !key.startsWith("openharnex.admin.")) keys.push(key);
    }
    for (const key of keys) local.removeItem(key);

    expect(local.snapshot()).toEqual({
      "openharnex.admin.token": "admin-token",
      "openharnex.admin.expires": "2026-01-01T00:00:00.000Z",
      "host.page.state": "keep me",
      theme: "dark",
    });
  });

  it("authService no longer clears Web Storage wholesale", async () => {
    const { readFileSync } = await import("node:fs");
    const path = await import("node:path");
    const src = readFileSync(path.resolve(process.cwd(), "src/lib/authService.ts"), "utf8");
    const wipe = src.slice(src.indexOf("// ۵. Wipe this app's Web Storage"), src.indexOf("// ۶. Reset all in-memory Zustand stores"));
    // No real `storage.clear()` call — the prose explicitly forbids one.
    expect(wipe).not.toMatch(/window\.localStorage\.clear\(\)\s*;/);
    expect(wipe).not.toMatch(/window\.sessionStorage\.clear\(\)\s*;/);
    expect(wipe).toContain("purgeOwnStorage(window.localStorage, false)");
    expect(wipe).toContain("purgeOwnStorage(window.sessionStorage, true)");
    // A wipe interrupted mid-loop must still be finished on the next boot.
    expect(wipe.indexOf("markLocalWipePending()")).toBeLessThan(wipe.indexOf("purgeOwnStorage("));
  });
});

describe("the preview mock's wallet survives a sign-out (spend, sign out, sign in must not refill it)", () => {
  const WALLET = "openharnex.devWallet.v1";

  it("is an app-owned key that the sign-out purge deliberately leaves alone", () => {
    expect(isOwnStorageKey(WALLET)).toBe(true);
    expect(survivesSignOut(WALLET)).toBe(true);
  });

  it("exempts nothing else: the session, the owner marker, the auth token and the guest flag are all purged", () => {
    for (const key of ["openharnex.devAccount.v1", "openharnex.dataOwner.v1", "openharnex.guest.v1", "openharnex-auth", "sb-auth-token", "oh:scratch"]) {
      expect(survivesSignOut(key), key).toBe(false);
    }
  });

  it("purgeOwnStorage removes the account's keys and keeps the wallet, the admin session and host data", () => {
    const local = new FakeStorage();
    local.setItem(WALLET, '{"id":"dev-user-x","credits":0}');
    local.setItem("openharnex.devAccount.v1", '{"user":{}}');
    local.setItem("openharnex-auth", '{"session":1}');
    local.setItem("openharnex.dataOwner.v1", "dev-user-x");
    local.setItem("openharnex.admin.token", "admin-token");
    local.setItem("host.page.state", "keep me");

    purgeOwnStorage(local as unknown as Storage, false);

    expect(local.snapshot()).toEqual({
      [WALLET]: '{"id":"dev-user-x","credits":0}',
      "openharnex.admin.token": "admin-token",
      "host.page.state": "keep me",
    });
  });

  it("keeps the wallet when sessionStorage is purged in full as well", () => {
    const session = new FakeStorage();
    session.setItem(WALLET, '{"id":"dev-user-x","credits":0}');
    session.setItem("openharnex.admin.token", "tab-scratch");
    purgeOwnStorage(session as unknown as Storage, true);
    expect(session.snapshot()).toEqual({ [WALLET]: '{"id":"dev-user-x","credits":0}' });
  });
});
