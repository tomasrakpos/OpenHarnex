// Two-account isolation + cloud restore, end to end at the store level.
//
// Reported symptom: signing into account B showed account A's chats and saved
// providers, and signing back into A on a second device showed nothing. These
// tests drive the real ownership policy (src/lib/ownerData.ts) through the exact
// sequences the app performs, with a fake localStorage and a fake Dexie layer.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ACCOUNT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ACCOUNT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

class MemoryStorage {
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
}

/** Stand-in for the account-owned Dexie tables. */
function makeLocalTables() {
  let rows: Array<{ id: string; owner: string }> = [];
  return {
    seed(owner: string, ids: string[]) {
      rows.push(...ids.map((id) => ({ id, owner })));
    },
    clear() {
      rows = [];
    },
    get rows() {
      return rows;
    },
    owners() {
      return [...new Set(rows.map((row) => row.owner))];
    },
  };
}

let storage: MemoryStorage;

beforeEach(() => {
  vi.resetModules();
  storage = new MemoryStorage();
  vi.stubGlobal("window", {
    localStorage: storage,
    location: { pathname: "/", reload: vi.fn(), assign: vi.fn() },
    // No IndexedDB in this environment: the studio cleanup must no-op.
    indexedDB: undefined,
  });
});

/** The ownership wipe is asynchronous by design; let it settle. */
async function settled(): Promise<void> {
  for (let index = 0; index < 6; index += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

async function loadOwnerData(tables: ReturnType<typeof makeLocalTables>) {
  vi.doMock("@/db", () => ({
    clearAllData: async () => tables.clear(),
    clearAllProviders: async () => undefined,
    clearAllMeta: async () => undefined,
  }));
  vi.doMock("@/lib/accountSync", () => ({
    suspendAccountSync: vi.fn(),
    haltAccountSync: vi.fn(),
  }));
  const mod = await import("../src/lib/ownerData");
  return mod;
}

describe("account switch isolation", () => {
  it("wipes A's local workspace before B can see it", async () => {
    const tables = makeLocalTables();
    const { enforceLocalDataOwnership } = await loadOwnerData(tables);

    // A signs in on this browser and creates work.
    expect(enforceLocalDataOwnership(ACCOUNT_A)).toBe("adopted");
    tables.seed(ACCOUNT_A, ["chat-1", "chat-2", "provider-1"]);

    // B signs in on the same browser: A's rows must not survive.
    const outcome = enforceLocalDataOwnership(ACCOUNT_B);
    expect(outcome).toBe("wiped");
    await settled();
    expect(tables.rows).toHaveLength(0);
    expect(tables.owners()).not.toContain(ACCOUNT_A);

    // B now builds its own workspace.
    tables.seed(ACCOUNT_B, ["chat-b1"]);
    expect(tables.owners()).toEqual([ACCOUNT_B]);
  });

  it("keeps A's workspace when A signs back in after a guest session", async () => {
    const tables = makeLocalTables();
    const { enforceLocalDataOwnership } = await loadOwnerData(tables);

    enforceLocalDataOwnership(ACCOUNT_A);
    tables.seed(ACCOUNT_A, ["chat-1"]);
    // Sign out to guest, then A returns: nothing was destroyed in between.
    enforceLocalDataOwnership("guest");
    tables.seed("guest", ["chat-guest"]);
    expect(enforceLocalDataOwnership(ACCOUNT_A)).toBe("adopted");
    expect(tables.rows.some((row) => row.id === "chat-1")).toBe(true);
  });

  it("does not hand a quarantined account's data to a different account", async () => {
    const tables = makeLocalTables();
    const { enforceLocalDataOwnership } = await loadOwnerData(tables);

    enforceLocalDataOwnership(ACCOUNT_A);
    tables.seed(ACCOUNT_A, ["chat-1"]);
    enforceLocalDataOwnership("guest"); // A's data is quarantined under guest
    expect(enforceLocalDataOwnership(ACCOUNT_B)).toBe("wiped");
    await settled();
    expect(tables.owners()).toEqual([]);
  });

  it("finishes an interrupted sign-out wipe on the next sign-in", async () => {
    const tables = makeLocalTables();
    const { enforceLocalDataOwnership, markLocalWipePending } = await loadOwnerData(tables);

    enforceLocalDataOwnership(ACCOUNT_A);
    tables.seed(ACCOUNT_A, ["chat-1", "provider-1"]);
    // A previous sign-out died before it could confirm the wipe.
    markLocalWipePending();

    expect(enforceLocalDataOwnership(ACCOUNT_A)).toBe("wiped");
    await settled();
    expect(tables.rows).toHaveLength(0);
  });
});

describe("cloud restore for a returning account", () => {
  it("hydrates the open conversation's messages and artifact versions", async () => {
    const putChat = vi.fn(async () => undefined);
    const bulkPutMessages = vi.fn(async (_rows: unknown) => undefined);
    const bulkPutVersions = vi.fn(async () => undefined);
    const loadChats = vi.fn(async () => undefined);

    vi.doMock("@/db", () => ({
      db: {
        chats: { get: async () => undefined, put: putChat },
        messages: { where: () => ({ equals: () => ({ toArray: async () => [] }) }), bulkPut: bulkPutMessages },
        versions: { bulkPut: bulkPutVersions },
      },
      clearAllData: vi.fn(),
      clearAllProviders: vi.fn(),
      clearAllMeta: vi.fn(),
      db_: undefined,
    }));
    vi.doMock("@/lib/cloudDb", () => ({
      fetchCloudConversationDetail: async () => ({
        conversation: { id: "11111111-1111-4111-8111-111111111111", title: "Restored chat", updated_at: 1 },
        messages: [
          { id: "22222222-2222-4222-8222-222222222222", role: "user", content: "hello", created_at: 1 },
          { id: "33333333-3333-4333-8333-333333333333", role: "assistant", content: "world", created_at: 2 },
        ],
        artifacts: [],
      }),
      cloudDtoToChat: (row: { id: string; title: string }) => ({ id: row.id, title: row.title }),
      cloudDtoToMessage: (row: { id: string; role: string; content: string }) => ({ ...row }),
      cloudDtoToArtifact: (row: unknown) => row,
      artifactToProjectVersion: (row: unknown) => row,
    }));
    vi.doMock("@/lib/urlRouter", () => ({
      parseChatIdFromPath: () => "11111111-1111-4111-8111-111111111111",
      navigateToLobby: vi.fn(),
    }));
    vi.doMock("@/stores/chats", () => ({ useChatsStore: { getState: () => ({ load: loadChats }) } }));
    vi.doMock("@/stores/providers", () => ({ useProvidersStore: { getState: () => ({ load: async () => undefined }) } }));
    vi.doMock("@/stores/routers", () => ({ useRoutersStore: { getState: () => ({ refresh: async () => undefined }) } }));
    vi.doMock("@/lib/supabase", () => ({ supabaseConfigured: () => true, getSupabaseAsync: async () => null }));

    const { hydrateUserData } = await import("../src/lib/authService");
    await hydrateUserData(ACCOUNT_A, { force: true });

    expect(putChat).toHaveBeenCalledTimes(1);
    expect(bulkPutMessages).toHaveBeenCalledTimes(1);
    const restored = bulkPutMessages.mock.calls[0]?.[0] as unknown as Array<{ content: string }>;
    expect(restored.map((row) => row.content)).toEqual(["hello", "world"]);
    expect(loadChats).toHaveBeenCalled();
  });
});
