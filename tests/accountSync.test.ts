// Account sync engine tests. The engine is dependency-injected, so these
// drive SyncEngine directly with in-memory tables/meta and a mock remote —
// plus a few checks of the privacy-critical pack functions on the real specs.
import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("@/db", () => ({
  db: {},
}));
vi.mock("@/lib/api", () => ({
  apiFetch: vi.fn(),
}));
vi.mock("@/lib/supabase", () => ({
  getSupabaseAsync: vi.fn(async () => null),
  supabaseConfigured: vi.fn(() => false),
}));
vi.mock("@/db/vault", () => ({
  getProviderKey: vi.fn(async () => null),
  hasStoredSecret: vi.fn(async () => false),
  saveProviderKey: vi.fn(async () => undefined),
}));

import {
  SyncEngine,
  remoteWins,
  __testSpecs,
  type CollectionSpec,
  type MetaLike,
  type RemoteLike,
  type SyncCollection,
  type SyncRecord,
} from "@/lib/accountSync";

/* --------------------------------------------------------------------- */
/* In-memory fakes                                                         */
/* --------------------------------------------------------------------- */

class MemoryTable<T extends { id: string }> {
  readonly rows = new Map<string, T>();

  async get(id: string): Promise<T | undefined> {
    const row = this.rows.get(id);
    return row ? (structuredClone(row) as T) : undefined;
  }

  async put(obj: T): Promise<string> {
    this.rows.set(obj.id, structuredClone(obj) as T);
    return obj.id;
  }

  async delete(id: string): Promise<void> {
    this.rows.delete(id);
  }

  async toArray(): Promise<T[]> {
    return [...this.rows.values()].map((row) => structuredClone(row) as T);
  }
}

class MemoryMeta implements MetaLike {
  readonly rows = new Map<string, unknown>();

  async get(key: string): Promise<{ v: unknown } | undefined> {
    return this.rows.has(key) ? { v: structuredClone(this.rows.get(key)) } : undefined;
  }

  async put(row: { k: string; v: unknown }): Promise<void> {
    this.rows.set(row.k, structuredClone(row.v));
  }

  async delete(key: string): Promise<void> {
    this.rows.delete(key);
  }
}

interface MockRemote extends RemoteLike {
  userId: string | null;
  records: Map<string, SyncRecord>;
  failNextUpsert: boolean;
  upsertCalls: SyncRecord[][];
  uploaded: Array<{ attachmentId: string; size: number }>;
  downloaded: string[];
  vaultDeletes: string[];
  deletedBlobs: string[];
}

function makeRemote(): MockRemote {
  const remote: MockRemote = {
    userId: "user-1",
    records: new Map(),
    failNextUpsert: false,
    upsertCalls: [],
    uploaded: [],
    downloaded: [],
    vaultDeletes: [],
    deletedBlobs: [],
    async getUserId() {
      return remote.userId;
    },
    async selectSince(collection: SyncCollection, sinceMs: number) {
      return [...remote.records.values()]
        .filter(
          (record) =>
            record.collection === collection &&
            Math.max(record.deleted_at ?? record.updated_at, record.updated_at) > sinceMs,
        )
        .sort((a, b) => a.updated_at - b.updated_at)
        .map((record) => structuredClone(record) as SyncRecord);
    },
    async upsertMany(records: SyncRecord[]) {
      if (remote.failNextUpsert) {
        remote.failNextUpsert = false;
        remote.upsertCalls.push(structuredClone(records) as SyncRecord[]);
        throw new Error("boom");
      }
      remote.upsertCalls.push(structuredClone(records) as SyncRecord[]);
      for (const record of records) {
        remote.records.set(`${record.collection}/${record.record_id}`, structuredClone(record) as SyncRecord);
      }
    },
    async uploadAttachment(_userId: string, attachmentId: string, blob: Blob) {
      remote.uploaded.push({ attachmentId, size: blob.size });
      return `user-1/${attachmentId}`;
    },
    async downloadAttachment(cloudPath: string) {
      remote.downloaded.push(cloudPath);
      return new Blob(["file-bytes"], { type: "application/octet-stream" });
    },
    async deleteServerVaultProvider(serverVaultId: string) {
      remote.vaultDeletes.push(serverVaultId);
    },
    async deleteAttachment(userId: string, attachmentId: string) {
      remote.deletedBlobs.push(`${userId}/${attachmentId}`);
    },
  };
  return remote;
}

interface TestRow {
  id: string;
  createdAt?: number;
  updatedAt?: number;
  [key: string]: unknown;
}

function makeChatSpec(table: MemoryTable<TestRow>): CollectionSpec<TestRow> {
  return {
    name: "chats",
    table,
    idOf: (row) => row.id,
    updatedAt: (row) => row.updatedAt ?? row.createdAt ?? 0,
    pack: (row) => JSON.parse(JSON.stringify(row)) as Record<string, unknown>,
    unpack: (payload) => ({ ...payload }) as unknown as TestRow,
  };
}

function makeAttachmentSpec(table: MemoryTable<TestRow>): CollectionSpec<TestRow> {
  return {
    name: "attachments",
    table,
    idOf: (row) => row.id,
    updatedAt: (row) => row.updatedAt ?? row.createdAt ?? 0,
    pack: (row) => {
      const { blob: _blob, ...rest } = row;
      return JSON.parse(JSON.stringify(rest)) as Record<string, unknown>;
    },
    unpack: (payload) => ({ ...payload }) as unknown as TestRow,
    merge: (local, remote) => ({ ...remote, blob: local?.blob, updatedAt: remote.updatedAt ?? local?.updatedAt }),
  };
}

function makeProviderSpec(table: MemoryTable<TestRow>): CollectionSpec<TestRow> {
  return { ...makeChatSpec(table), name: "providers" as const };
}

function makeEngine(
  options: {
    chats?: MemoryTable<TestRow>;
    attachments?: MemoryTable<TestRow>;
    providers?: MemoryTable<TestRow>;
    meta?: MemoryMeta;
    remote?: MockRemote;
    now?: () => number;
  } = {},
) {
  const chats = options.chats ?? new MemoryTable<TestRow>();
  const attachments = options.attachments ?? new MemoryTable<TestRow>();
  const providers = options.providers ?? new MemoryTable<TestRow>();
  const meta = options.meta ?? new MemoryMeta();
  const remote = options.remote ?? makeRemote();
  const engine = new SyncEngine({
    specs: [makeChatSpec(chats), makeAttachmentSpec(attachments), makeProviderSpec(providers)],
    meta,
    remote,
    now: options.now ?? (() => 1_000_000),
    log: () => undefined,
  });
  return { engine, chats, attachments, providers, meta, remote };
}

beforeEach(() => {
  vi.clearAllMocks();
});

/* --------------------------------------------------------------------- */
/* remoteWins                                                               */
/* --------------------------------------------------------------------- */

describe("remoteWins (last-write-wins)", () => {
  it("remote wins when local row is missing", () => {
    expect(remoteWins(-1, { updated_at: 100, deleted_at: null })).toBe(true);
  });
  it("remote wins when it is newer", () => {
    expect(remoteWins(100, { updated_at: 200, deleted_at: null })).toBe(true);
  });
  it("local wins when it is newer", () => {
    expect(remoteWins(300, { updated_at: 200, deleted_at: null })).toBe(false);
  });
  it("remote wins ties so two devices converge", () => {
    expect(remoteWins(200, { updated_at: 200, deleted_at: null })).toBe(true);
  });
  it("a tombstone wins on a tie with a local edit", () => {
    expect(remoteWins(200, { updated_at: 100, deleted_at: 200 })).toBe(true);
    expect(remoteWins(200, { updated_at: 100, deleted_at: 300 })).toBe(true);
    expect(remoteWins(400, { updated_at: 100, deleted_at: 300 })).toBe(false);
  });
});

/* --------------------------------------------------------------------- */
/* Push                                                                     */
/* --------------------------------------------------------------------- */

describe("push", () => {
  it("uploads dirty rows and clears the queue", async () => {
    const { engine, chats, remote } = makeEngine({ now: () => 5000 });
    await chats.put({ id: "c1", updatedAt: 4000, title: "hello" });
    engine.markLocalWrite("chats", "c1");
    const stats = await engine.push();
    expect(stats.pushed).toBe(1);
    expect(remote.records.get("chats/c1")?.payload.title).toBe("hello");
    expect(engine.pendingCounts().dirty).toBe(0);
  });

  it("keeps rows dirty when the remote upsert fails", async () => {
    const { engine, chats, remote } = makeEngine({ now: () => 5000 });
    await chats.put({ id: "c1", updatedAt: 4000 });
    engine.markLocalWrite("chats", "c1");
    remote.failNextUpsert = true;
    await engine.push();
    expect(engine.pendingCounts().dirty).toBe(1);
    expect(remote.records.has("chats/c1")).toBe(false);
    const stats = await engine.push();
    expect(stats.pushed).toBe(1);
    expect(engine.pendingCounts().dirty).toBe(0);
  });

  it("pushes tombstones with payload cleared and drops them from the queue", async () => {
    const { engine, remote } = makeEngine({ now: () => 7777 });
    engine.markLocalDelete("chats", "c1");
    const stats = await engine.push();
    expect(stats.tombstoned).toBe(1);
    const record = remote.records.get("chats/c1");
    expect(record?.deleted_at).toBe(7777);
    expect(record?.payload).toEqual({});
    expect(engine.pendingCounts().tombstones).toBe(0);
  });

  it("deletes attachment bytes from Storage when an attachment tombstone is pushed", async () => {
    const { engine, remote } = makeEngine({ now: () => 9999 });
    engine.markLocalDelete("attachments", "a1");
    await engine.push();
    expect(remote.deletedBlobs).toEqual(["user-1/a1"]);
  });

  it("deletes the server BYOK vault row when a provider tombstone is pushed", async () => {
    const { engine, remote } = makeEngine({ now: () => 8888 });
    engine.markLocalDelete("providers", "prov-1", { serverVaultId: "vault-9" });
    await engine.push();
    expect(remote.vaultDeletes).toEqual(["vault-9"]);
  });

  it("does not resurrect a dirty row that was deleted locally", async () => {
    const { engine, chats, remote } = makeEngine({ now: () => 5000 });
    await chats.put({ id: "c1", updatedAt: 4000 });
    engine.markLocalWrite("chats", "c1");
    await chats.delete("c1"); // deleted before the flush ran
    const stats = await engine.push();
    expect(stats.pushed).toBe(0);
    expect(remote.records.has("chats/c1")).toBe(false);
    expect(engine.pendingCounts().dirty).toBe(0);
  });

  it("uploads attachment bytes before pushing attachment metadata", async () => {
    const { engine, attachments, remote } = makeEngine({ now: () => 5000 });
    const blob = new Blob(["12345"], { type: "text/plain" });
    await attachments.put({ id: "a1", createdAt: 1000, blob, size: 5, mimeType: "text/plain" } as unknown as TestRow);
    engine.markLocalWrite("attachments", "a1");
    const stats = await engine.push();
    expect(stats.blobsUploaded).toBe(1);
    expect(remote.uploaded).toEqual([{ attachmentId: "a1", size: 5 }]);
    const record = remote.records.get("attachments/a1");
    expect(record?.payload.cloudPath).toBe("user-1/a1");
    // Blob never travels in the payload.
    expect(record?.payload.blob).toBeUndefined();
  });
});

/* --------------------------------------------------------------------- */
/* Pull                                                                     */
/* --------------------------------------------------------------------- */

describe("pull", () => {
  it("applies a newer remote record locally", async () => {
    const { engine, chats, remote } = makeEngine({ now: () => 5000 });
    await chats.put({ id: "c1", updatedAt: 100, title: "old" });
    remote.records.set("chats/c1", {
      collection: "chats",
      record_id: "c1",
      payload: { id: "c1", updatedAt: 900, title: "new" },
      updated_at: 900,
      deleted_at: null,
    });
    const stats = await engine.pull();
    expect(stats.pulled).toBe(1);
    expect((await chats.get("c1"))?.title).toBe("new");
  });

  it("keeps a newer local row over an older remote record", async () => {
    const { engine, chats, remote } = makeEngine();
    await chats.put({ id: "c1", updatedAt: 900, title: "local" });
    remote.records.set("chats/c1", {
      collection: "chats",
      record_id: "c1",
      payload: { id: "c1", updatedAt: 100, title: "remote" },
      updated_at: 100,
      deleted_at: null,
    });
    const stats = await engine.pull();
    expect(stats.pulled).toBe(0);
    expect((await chats.get("c1"))?.title).toBe("local");
  });

  it("deletes the local row when the remote record is a tombstone", async () => {
    const { engine, chats, remote } = makeEngine();
    await chats.put({ id: "c1", updatedAt: 100, title: "doomed" });
    remote.records.set("chats/c1", {
      collection: "chats",
      record_id: "c1",
      payload: {},
      updated_at: 500,
      deleted_at: 500,
    });
    const stats = await engine.pull();
    expect(stats.pulled).toBe(1);
    expect(await chats.get("c1")).toBeUndefined();
  });

  it("queues blob downloads for attachments arriving without bytes", async () => {
    const { engine, attachments, remote } = makeEngine();
    remote.records.set("attachments/a1", {
      collection: "attachments",
      record_id: "a1",
      payload: { id: "a1", updatedAt: 900, cloudPath: "user-1/a1", size: 10 },
      updated_at: 900,
      deleted_at: null,
    });
    const stats = await engine.pull();
    expect(stats.pulled).toBe(1);
    expect(stats.blobsDownloaded).toBe(1);
    expect(remote.downloaded).toEqual(["user-1/a1"]);
    const row = await attachments.get("a1");
    expect(row?.blob).toBeInstanceOf(Blob);
    expect((row?.blob as Blob).size).toBe("file-bytes".length);
  });

  it("keeps the locally cached blob when remote metadata is applied", async () => {
    const { engine, attachments, remote } = makeEngine();
    const localBlob = new Blob(["cached"], { type: "text/plain" });
    await attachments.put({ id: "a1", updatedAt: 100, blob: localBlob, cloudPath: "user-1/a1" } as unknown as TestRow);
    remote.records.set("attachments/a1", {
      collection: "attachments",
      record_id: "a1",
      payload: { id: "a1", updatedAt: 900, cloudPath: "user-1/a1", name: "renamed.txt" },
      updated_at: 900,
      deleted_at: null,
    });
    await engine.pull();
    const row = await attachments.get("a1");
    expect(row?.name).toBe("renamed.txt");
    // The local Blob is preserved (not re-downloaded): bytes are unchanged.
    expect(row?.blob).toBeInstanceOf(Blob);
    expect(await (row?.blob as Blob).text()).toBe("cached");
  });
});

/* --------------------------------------------------------------------- */
/* Full-scan seed (guest adoption)                                          */
/* --------------------------------------------------------------------- */

describe("enqueueAllLocal (guest data adoption on first sign-in)", () => {
  it("enqueues pre-existing rows exactly once", async () => {
    const { engine, chats } = makeEngine({ now: () => 5000 });
    await chats.put({ id: "guest-1", createdAt: 1234, title: "guest work" });
    const seeded = await engine.enqueueAllLocal();
    // 1 chat seeded (settings/providers none in this fixture)
    expect(seeded).toBe(1);
    expect(engine.pendingCounts().dirty).toBe(1);
    const again = await engine.enqueueAllLocal();
    expect(again).toBe(0);
  });

  it("pushes legacy guest rows under their createdAt LWW key", async () => {
    const { engine, chats, remote } = makeEngine({ now: () => 5000 });
    await chats.put({ id: "guest-1", createdAt: 1234, title: "guest work" });
    await engine.enqueueAllLocal();
    await engine.push();
    expect(remote.records.get("chats/guest-1")?.updated_at).toBe(1234);
  });
});

/* --------------------------------------------------------------------- */
/* Settings pack: device-local keys must never leave the device            */
/* --------------------------------------------------------------------- */

describe("settings spec (curated payload)", () => {
  it("strips the device-local encryption block from the payload", () => {
    const pack = __testSpecs.settingsSpec.pack;
    const payload = pack({
      id: "app",
      __updatedAt: 42,
      settings: {
        theme: "dark",
        language: "en",
        encryption: { enabled: true, mode: "device", hint: "secret" },
      },
    });
    expect(payload.theme).toBe("dark");
    expect(payload.encryption).toBeUndefined();
    expect(payload.__settingsUpdatedAt).toBe(42);
  });

  it("keeps the local encryption block on merge even though the server never echoes it", () => {
    const merge = __testSpecs.settingsSpec.merge!;
    const merged = merge(
      { id: "app", __updatedAt: 1, settings: { theme: "light", encryption: { enabled: true } } },
      { id: "app", __updatedAt: 2, settings: { theme: "dark" } },
    );
    expect(merged.settings.theme).toBe("dark");
    expect(merged.settings.encryption).toEqual({ enabled: true });
  });
});

/* --------------------------------------------------------------------- */
/* Attachment spec                                                          */
/* --------------------------------------------------------------------- */

describe("attachment spec", () => {
  it("never serializes the Blob into the payload", () => {
    const pack = __testSpecs.attachmentSpec.pack;
    const payload = pack({ id: "a1", createdAt: 10, size: 3, blob: new Blob(["abc"]) } as never);
    expect(payload.blob).toBeUndefined();
    expect(payload.id).toBe("a1");
  });
});

/* --------------------------------------------------------------------- */
/* Tombstone persistence across restarts                                    */
/* --------------------------------------------------------------------- */

describe("persisted queue survives a reload", () => {
  it("rehydrates dirty rows and tombstones from meta", async () => {
    const meta = new MemoryMeta();
    const remote = makeRemote();
    const first = makeEngine({ meta, remote, now: () => 6000 });
    await first.chats.put({ id: "c1", updatedAt: 5000 });
    first.engine.markLocalWrite("chats", "c1");
    first.engine.markLocalDelete("chats", "c2");
    await first.engine.push(); // push clears dirty, tombstone succeeds too
    // Simulate a failed deletion by re-adding one and not pushing.
    first.engine.markLocalDelete("chats", "c3");
    // Persist is debounced; force it by waiting for timers.
    await new Promise((resolve) => setTimeout(resolve, 500));

    const second = makeEngine({ meta, remote, now: () => 7000 });
    await second.engine.loadPersisted();
    expect(second.engine.pendingCounts().tombstones).toBe(1);
  });
});
