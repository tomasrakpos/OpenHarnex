// Source-level guards for the 2026-12 isolation fix: sign-out must wipe local
// data BEFORE slow network calls, every step must be bounded, and account sync
// must not start before ownership has been enforced.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(path.resolve(process.cwd(), rel), "utf8").replace(/\r\n/g, "\n");

describe("sign-out ordering (executeSafeSignOut)", () => {
  const src = read("src/lib/authService.ts");
  const body = src.slice(src.indexOf("export async function executeSafeSignOut"), src.indexOf("export const performSecureLogout"));

  it("marks the wipe pending, halts sync, then wipes tables before supabase.auth.signOut()", () => {
    const mark = body.indexOf("markLocalWipePending()");
    const halt = body.indexOf("haltAccountSync()");
    const wipe = body.indexOf("clearAllData(), clearAllProviders(), clearAllMeta()");
    const signOut = body.indexOf("supabase.auth.signOut()");
    expect(mark).toBeGreaterThan(-1);
    expect(halt).toBeGreaterThan(mark);
    expect(wipe).toBeGreaterThan(halt);
    expect(signOut).toBeGreaterThan(wipe);
  });

  it("bounds the network sign-out and the IndexedDB reopen with timeouts", () => {
    expect(body).toMatch(/withTimeout\(\s*supabase\.auth\.signOut\(\)/);
    expect(body).toMatch(/withTimeout\(db\.open\(\)/);
    expect(body).not.toMatch(/\n\s*await db\.open\(\);/);
  });

  it("deletes the main database only when the table wipe could not be verified", () => {
    expect(body).toContain("if (wipeVerified) {\n          dbNames.delete(MAIN_DB_NAME);");
    expect(body).toContain("await clearStudioWorkspace(2_000);");
  });

  it("hydration never writes while a sign-out is wiping", () => {
    // The list-level pull moved to the single account-sync engine (App owns it);
    // hydration now only writes the open conversation, and it must re-check the
    // sign-out flag immediately before that write.
    expect(src).toContain("const detail = await fetchCloudConversationDetail(routeChatId);");
    expect(src).toContain("if (detail?.conversation && !isSigningOut()) {");
  });
});

describe("App boot & sync start", () => {
  const app = read("src/App.tsx");
  it("finishes an interrupted wipe before the stores read IndexedDB", () => {
    const boot = app.indexOf("await completePendingLocalWipe()");
    const load = app.indexOf("loadSettings(),", boot);
    expect(boot).toBeGreaterThan(-1);
    expect(load).toBeGreaterThan(boot);
  });

  it("enforces data ownership before starting account sync", () => {
    const enforce = app.indexOf('enforceLocalDataOwnership(signedInUserId) === "wiped"');
    const start = app.indexOf("startAccountSync({", enforce);
    expect(enforce).toBeGreaterThan(-1);
    expect(start).toBeGreaterThan(enforce);
  });
});

describe("account sync transport", () => {
  const sync = read("src/lib/accountSync.ts");
  it("reads the user id from the local session instead of a getUser() round trip per request", () => {
    const transport = sync.slice(sync.indexOf("async function selectSinceRemote"), sync.indexOf("const productionRemote"));
    expect(transport).not.toContain("auth.getUser()");
    expect(transport.match(/sessionUserFor\(supabase\)/g)).toHaveLength(2);
    expect(sync).toContain("auth.getSession()");
  });

  it("pulls before seeding the full scan so remote tombstones win first", () => {
    const pull = sync.indexOf(".then(() => pullAndNotify())\n    .then(() => instance.enqueueAllLocal())");
    expect(pull).toBeGreaterThan(-1);
  });

  it("legacy provider reset never emits sync tombstones", () => {
    expect(read("src/db/defaults.ts")).toContain("runWithoutSyncTracking(() => clearAllProviders())");
  });
});
