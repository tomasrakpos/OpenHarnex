// Phase C — sign-in hydration must not duplicate the account-sync engine.
//
// Two-account isolation + cloud hydration depends on exactly one sync engine
// running per session: `App` starts it once and it owns the list-level pull
// (chats, messages, settings, providers). The login path used to start a second
// one and pull the same data again, so this test pins the single-owner contract.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(path.resolve(process.cwd(), rel), "utf8").replace(/\r\n/g, "\n");

describe("hydrateUserData has a single responsibility", () => {
  const src = read("src/lib/authService.ts");
  const start = src.indexOf("export async function hydrateUserData");
  expect(start).toBeGreaterThan(-1);
  const body = src.slice(start);

  it("never starts or pulls account sync (App owns that lifecycle)", () => {
    expect(body).not.toContain("startAccountSync");
    expect(body).not.toContain("pullAccountSync");
  });

  it("still restores the open conversation and its artifact versions", () => {
    expect(body).toContain("fetchCloudConversationDetail(routeChatId)");
    expect(body).toContain("db.messages.bulkPut(hydratedMessages)");
    expect(body).toContain("db.versions.bulkPut(versions)");
  });

  it("refreshes the stores a second device needs to paint immediately", () => {
    expect(body).toContain("useChatsStore.getState().load()");
    expect(body).toContain("useProvidersStore.getState().load()");
    expect(body).toContain("useRoutersStore.getState().refresh()");
  });

  it("keeps the sign-out race guards and resilience", () => {
    expect(body).toContain("if (detail?.conversation && !isSigningOut())");
    expect(body).toContain("try {");
    expect(body).toContain("Cloud hydration is resilient");
  });

  it("App remains the only place the sync engine is started", () => {
    const app = read("src/App.tsx");
    const stores = read("src/stores/auth.ts");
    expect(app).toContain("startAccountSync({");
    expect(stores).not.toContain("startAccountSync");
  });
});
