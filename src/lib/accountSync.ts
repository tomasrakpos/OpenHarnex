/**
 * Account-scoped sync for the local (IndexedDB) workspace.
 *
 * Local-first: IndexedDB remains the source of truth at runtime; the server
 * (Supabase `user_sync_records` + RLS) is a mirror used to restore the same
 * workspace on any device after sign-in. Deletes are tombstones so a stale
 * device cannot resurrect removed records. Conflicts resolve
 * last-write-wins on client wall-clock milliseconds (`updatedAt`).
 *
 * What syncs: chats, messages, attachments (metadata; bytes live in the
 * private `user-files` Storage bucket), folders, project versions, providers,
 * models and a curated subset of settings. What never syncs: API keys (they
 * are mirrored through the encrypted server BYOK vault and re-hydrated into
 * the local device vault on demand), the device vault key itself, pings and
 * device-local UI state.
 *
 * Sign-out wipes the local workspace (see `flushAccountSyncBeforeWipe` +
 * `suspendAccountSync` in ownerData); the next sign-in re-pulls everything.
 *
 * The engine is dependency-injected so tests can drive it with in-memory
 * tables and a mock remote (see tests/accountSync.test.ts). Production wiring
 * lives at the bottom of this file and binds the real Dexie database.
 */
import { db } from "@/db";
import { apiFetch } from "@/lib/api";
import { getSupabaseAsync, supabaseConfigured } from "@/lib/supabase";
import { getProviderKey, hasStoredSecret, saveProviderKey } from "@/db/vault";
import type {
  AIModel,
  Attachment,
  Chat,
  Folder,
  Message,
  ProjectVersion,
  Provider,
  Settings,
} from "@/lib/types";

export type SyncCollection =
  | "chats"
  | "messages"
  | "attachments"
  | "folders"
  | "versions"
  | "providers"
  | "models"
  | "settings";

export interface SyncRecord {
  collection: SyncCollection;
  record_id: string;
  payload: Record<string, unknown>;
  updated_at: number;
  deleted_at: number | null;
}

/** Minimal table surface the engine needs; satisfied by Dexie tables. */
export interface TableLike<T> {
  get(id: string): Promise<T | undefined>;
  put(obj: T): Promise<unknown>;
  delete(id: string): Promise<void>;
  toArray(): Promise<T[]>;
}

/** Minimal meta (key/value) surface; satisfied by db.meta. */
export interface MetaLike {
  get(key: string): Promise<{ v: unknown } | undefined>;
  put(row: { k: string; v: unknown }): Promise<unknown>;
  delete(key: string): Promise<void>;
}

export interface RemoteLike {
  /** null when no account session exists; sync is a no-op then. */
  getUserId(): Promise<string | null>;
  selectSince(collection: SyncCollection, sinceMs: number): Promise<SyncRecord[]>;
  upsertMany(records: SyncRecord[]): Promise<void>;
  uploadAttachment(userId: string, attachmentId: string, blob: Blob, contentType: string): Promise<string>;
  downloadAttachment(cloudPath: string): Promise<Blob | null>;
  deleteAttachment(userId: string, attachmentId: string): Promise<void>;
  deleteServerVaultProvider(serverVaultId: string): Promise<void>;
}

export interface CollectionSpec<T = unknown> {
  name: SyncCollection;
  /** The record id (always the Dexie primary key). */
  idOf(row: T): string;
  updatedAt(row: T): number;
  /** Payload written to the server; strip local-only state here. */
  pack(row: T): Record<string, unknown>;
  /** Row rebuilt from payload (without local transient state). */
  unpack(payload: Record<string, unknown>): T;
  /**
   * Merge an unpacked remote row onto the existing local row. Used by
   * attachments to keep a locally cached Blob that the server never sees.
   */
  merge?(local: T | undefined, remote: T): T;
  table: TableLike<T>;
}

export interface EngineDeps {
  specs: CollectionSpec[];
  meta: MetaLike;
  remote: RemoteLike;
  now?: () => number;
  log?: (message: string, error?: unknown) => void;
}

export interface EngineStats {
  pushed: number;
  tombstoned: number;
  pulled: number;
  blobsUploaded: number;
  blobsDownloaded: number;
  settingsChanged: boolean;
  providersChanged: boolean;
}

const MAX_BLOB_BYTES = 25 * 1024 * 1024;
/**
 * One-time full-scan seed key. v2 re-runs the seed once on every device so
 * rows that never reached the server (e.g. written while `user_sync_records`
 * did not exist yet, or lost by the old persist race) are uploaded. Runs AFTER
 * the first pull so remote tombstones / newer remote edits win first.
 */
const FULL_SCAN_KEY = "sync.fullScanDone.v2";
const PULL_OVERLAP_MS = 5 * 60_000;
const PUSH_DEBOUNCE_MS = 1_500;
const PERSIST_DEBOUNCE_MS = 400;
const UPSERT_CHUNK = 50;

function emptyStats(): EngineStats {
  return {
    pushed: 0,
    tombstoned: 0,
    pulled: 0,
    blobsUploaded: 0,
    blobsDownloaded: 0,
    settingsChanged: false,
    providersChanged: false,
  };
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Last-write-wins resolver. Returns true when the remote record should win
 * over the local row (`localUpdatedAt` = -1 when the row is missing). On a
 * tie the remote wins so identical writes from two devices converge.
 * Tombstones win on ties too — deletion must never resurrect.
 */
export function remoteWins(localUpdatedAt: number, remote: Pick<SyncRecord, "updated_at" | "deleted_at">): boolean {
  const remoteTs = remote.deleted_at ?? remote.updated_at;
  return remoteTs >= localUpdatedAt;
}

interface TombstoneMeta {
  deletedAt: number;
  serverVaultId?: string;
}

export class SyncEngine {
  private readonly now: () => number;
  private readonly log: (message: string, error?: unknown) => void;
  private readonly specs: CollectionSpec[];
  private readonly specByName: Map<SyncCollection, CollectionSpec>;
  private readonly meta: MetaLike;
  private readonly remote: RemoteLike;

  private dirty = new Map<SyncCollection, Set<string>>();
  private tombstones = new Map<string, { collection: SyncCollection; id: string } & TombstoneMeta>();
  /** External suspension (sign-out / wipe). Only `resume()` lifts it. */
  private suspended = false;
  /** Nesting depth of engine-internal writes (remote apply, blob fill-in). */
  private applying = 0;
  /**
   * Hard stop used by sign-out / account switch: once halted, in-flight pulls
   * stop writing remote rows into the (being wiped) local tables and pushes
   * stop uploading. Only `resume()` (next sign-in) lifts it.
   */
  private halted = false;
  private loaded = false;
  private pushTimer: ReturnType<typeof setTimeout> | null = null;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private pushInFlight: Promise<EngineStats> | null = null;
  private blobDownloadQueue = new Set<string>();

  constructor(deps: EngineDeps) {
    this.specs = deps.specs;
    this.specByName = new Map(deps.specs.map((spec) => [spec.name, spec]));
    this.meta = deps.meta;
    this.remote = deps.remote;
    this.now = deps.now ?? (() => Date.now());
    this.log = deps.log ?? ((message, error) => console.warn(`[account-sync] ${message}`, error ?? ""));
  }

  /**
   * Pause hook side effects while the engine applies remote state locally.
   * Tracked as a depth counter separate from `suspended`: an in-flight pull
   * finishing must never lift a suspension that sign-out installed in the
   * meantime (the old boolean reset let the wipe emit phantom tombstones).
   */
  private withSuppression<T>(fn: () => Promise<T>): Promise<T> {
    this.applying += 1;
    return fn().finally(() => {
      this.applying -= 1;
    });
  }

  private get suppressed(): boolean {
    return this.suspended || this.halted || this.applying > 0;
  }

  /** Run `fn` without recording sync writes/tombstones (local-only maintenance). */
  async runUntracked<T>(fn: () => Promise<T>): Promise<T> {
    return this.withSuppression(fn);
  }

  // ------------------------------------------------------------------
  // Local write tracking (fed by Dexie hooks in production / called
  // directly in tests)
  // ------------------------------------------------------------------

  markLocalWrite(collection: SyncCollection, id: string): void {
    if (this.suppressed) return;
    const set = this.dirty.get(collection) ?? new Set<string>();
    set.add(id);
    this.dirty.set(collection, set);
    this.persistSoon();
    this.schedulePush();
  }

  markLocalDelete(collection: SyncCollection, id: string, extra?: { serverVaultId?: string }): void {
    if (this.suppressed) return;
    // A dirty row that no longer exists is obsolete; the tombstone owns it now.
    this.dirty.get(collection)?.delete(id);
    this.tombstones.set(`${collection}/${id}`, {
      collection,
      id,
      deletedAt: this.now(),
      serverVaultId: extra?.serverVaultId,
    });
    this.persistSoon();
    this.schedulePush();
  }

  isSuspended(): boolean {
    return this.suspended || this.halted;
  }

  isHalted(): boolean {
    return this.halted;
  }

  suspend(): void {
    this.suspended = true;
  }

  /** Stop tracking, pushing and applying pulls until the next `resume()`. */
  halt(): void {
    this.suspended = true;
    this.halted = true;
    if (this.pushTimer) {
      clearTimeout(this.pushTimer);
      this.pushTimer = null;
    }
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    this.blobDownloadQueue.clear();
  }

  resume(): void {
    this.suspended = false;
    this.halted = false;
  }

  /**
   * Bind the persisted queue/cursors to one account. When the meta rows were
   * written for a DIFFERENT account, they are dropped: account A's pending
   * writes must never be uploaded as account B, and A's pull cursors must not
   * make B skip its own records. Returns true when a foreign queue was reset.
   */
  async bindOwner(userId: string): Promise<boolean> {
    const owner = await this.getMeta<string | null>("sync.owner", null);
    if (owner === userId) return false;
    let reset = false;
    if (owner !== null) {
      reset = true;
      this.dirty.clear();
      this.tombstones.clear();
      const keys = ["sync.dirty", "sync.tombstones", "sync.fullScanDone", FULL_SCAN_KEY, "sync.lastPushAt"];
      for (const spec of this.specs) keys.push(`sync.lastPull.${spec.name}`);
      for (const key of keys) await this.deleteMeta(key).catch(() => undefined);
      this.log("sync queue belonged to another account; dropped it");
    }
    await this.putMeta("sync.owner", userId);
    return reset;
  }

  // ------------------------------------------------------------------
  // Persisted dirty queue & tombstones (meta rows; survive reloads)
  // ------------------------------------------------------------------

  private async getMeta<T>(key: string, fallback: T): Promise<T> {
    try {
      const row = await this.meta.get(key);
      return (row?.v as T) ?? fallback;
    } catch {
      return fallback;
    }
  }

  private async putMeta(key: string, value: unknown): Promise<void> {
    await this.meta.put({ k: key, v: value });
  }

  private async deleteMeta(key: string): Promise<void> {
    await this.meta.delete(key);
  }

  async loadPersisted(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    const dirty = await this.getMeta<Record<string, string[]>>("sync.dirty", {});
    for (const [collection, ids] of Object.entries(dirty)) {
      const spec = this.specByName.get(collection as SyncCollection);
      if (!spec) continue;
      this.dirty.set(spec.name, new Set(ids));
    }
    const tombstones = await this.getMeta<Record<string, TombstoneMeta & { collection: SyncCollection; id: string }>>(
      "sync.tombstones",
      {},
    );
    for (const [key, value] of Object.entries(tombstones)) {
      this.tombstones.set(key, value);
    }
  }

  private async persistDirty(): Promise<void> {
    const out: Record<string, string[]> = {};
    for (const [collection, set] of this.dirty) {
      if (set.size > 0) out[collection] = [...set];
    }
    await this.putMeta("sync.dirty", out);
  }

  private async persistTombstones(): Promise<void> {
    const out: Record<string, TombstoneMeta & { collection: SyncCollection; id: string }> = {};
    for (const [key, value] of this.tombstones) out[key] = value;
    await this.putMeta("sync.tombstones", out);
  }

  private persistSoon(): void {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      void this.persistDirty().catch((error) => this.log("could not persist dirty queue", error));
      void this.persistTombstones().catch((error) => this.log("could not persist tombstones", error));
    }, PERSIST_DEBOUNCE_MS);
  }

  private schedulePush(): void {
    if (this.pushTimer) return;
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null;
      void this.push().catch((error) => this.log("push failed", error));
    }, PUSH_DEBOUNCE_MS);
  }

  /**
   * One-time seed (per local workspace): enqueue every local row so work that
   * predates sync — e.g. guest chats created before the account existed — is
   * uploaded on first sign-in. Runs before the first pull; rows created after
   * this call are tracked by the Dexie hooks as usual.
   */
  async enqueueAllLocal(): Promise<number> {
    await this.loadPersisted();
    if (this.halted) return 0;
    const userId = await this.remote.getUserId();
    if (userId) await this.bindOwner(userId);
    if (await this.getMeta<boolean>(FULL_SCAN_KEY, false)) return 0;
    let count = 0;
    for (const spec of this.specs) {
      const rows = await spec.table.toArray().catch(() => [] as never[]);
      for (const row of rows) {
        this.markLocalWrite(spec.name, spec.idOf(row));
        count += 1;
      }
    }
    // Persist the queue BEFORE the done-flag: a reload in between must never
    // leave "scan done" with an empty queue (those rows would never upload).
    await this.persistDirty();
    await this.putMeta(FULL_SCAN_KEY, true);
    return count;
  }

  /** Flush pending local changes now (used before wiping local data on sign-out). */
  async push(): Promise<EngineStats> {
    if (this.pushInFlight) return this.pushInFlight;
    this.pushInFlight = this.pushInner().finally(() => {
      this.pushInFlight = null;
    });
    return this.pushInFlight;
  }

  private async pushInner(): Promise<EngineStats> {
    await this.loadPersisted();
    const stats = emptyStats();
    if (this.halted) return stats;
    const userId = await this.remote.getUserId();
    if (!userId || this.halted) return stats;
    await this.bindOwner(userId);

    // 1) Tombstones first so deletes reach other devices even if row pushes fail.
    for (const [key, tombstone] of [...this.tombstones]) {
      if (this.halted) return stats;
      try {
        await this.remote.upsertMany([
          {
            collection: tombstone.collection,
            record_id: tombstone.id,
            payload: {},
            updated_at: tombstone.deletedAt,
            deleted_at: tombstone.deletedAt,
          },
        ]);
        if (tombstone.collection === "providers" && tombstone.serverVaultId) {
          await this.remote
            .deleteServerVaultProvider(tombstone.serverVaultId)
            .catch((error) => this.log("could not delete server vault provider", error));
        }
        if (tombstone.collection === "attachments") {
          // Tombstone reached the server; the bytes must not linger in Storage.
          await this.remote
            .deleteAttachment(userId, tombstone.id)
            .catch((error) => this.log("could not delete attachment bytes", error));
        }
        this.tombstones.delete(key);
        stats.tombstoned += 1;
      } catch (error) {
        this.log("could not push a tombstone; will retry", error);
      }
    }
    if (stats.tombstoned > 0) await this.persistTombstones();

    // 2) Dirty rows, collection by collection.
    for (const spec of this.specs) {
      if (this.halted) return stats;
      const ids = [...(this.dirty.get(spec.name) ?? [])];
      if (ids.length === 0) continue;
      const records: SyncRecord[] = [];
      const pushedIds: string[] = [];
      for (const id of ids) {
        const row = await spec.table.get(id).catch(() => undefined);
        if (!row) {
          pushedIds.push(id); // row is gone; the tombstone path owns it
          continue;
        }
        // Upload attachment bytes once; only then ship metadata.
        if (spec.name === "attachments") {
          const attachment = row as unknown as Attachment;
          if (attachment.blob && !attachment.cloudPath && attachment.size <= MAX_BLOB_BYTES) {
            try {
              attachment.cloudPath = await this.remote.uploadAttachment(
                userId,
                attachment.id,
                attachment.blob,
                attachment.mimeType,
              );
              await spec.table.put(row);
              stats.blobsUploaded += 1;
            } catch (error) {
              this.log("could not upload an attachment; keeping local copy", error);
            }
          }
        }
        records.push({
          collection: spec.name,
          record_id: spec.idOf(row),
          payload: spec.pack(row),
          updated_at: spec.updatedAt(row),
          deleted_at: null,
        });
        pushedIds.push(id);
      }
      const succeeded = new Set<string>();
      for (const chunk of chunks(records, UPSERT_CHUNK)) {
        try {
          await this.remote.upsertMany(chunk);
          stats.pushed += chunk.length;
          for (const record of chunk) succeeded.add(record.record_id);
        } catch (error) {
          // Keep the failed rows dirty for the next attempt.
          this.log("could not push rows; will retry", error);
        }
      }
      // Rows whose get() failed earlier are gone; rows in succeeded went up.
      const doneMissing = pushedIds.filter((id) => !records.some((r) => r.record_id === id));
      for (const id of doneMissing) succeeded.add(id);
      for (const id of succeeded) this.dirty.get(spec.name)?.delete(id);
      await this.persistDirty();
    }
    await this.putMeta("sync.lastPushAt", this.now());
    return stats;
  }

  /** Pull remote state and merge locally (last-write-wins). */
  async pull(): Promise<EngineStats> {
    await this.loadPersisted();
    const stats = emptyStats();
    if (this.halted) return stats;
    const userId = await this.remote.getUserId();
    if (!userId || this.halted) return stats;
    await this.bindOwner(userId);

    for (const spec of this.specs) {
      if (this.halted) return stats;
      const cursor = Number(await this.getMeta<number>(`sync.lastPull.${spec.name}`, 0));
      let records: SyncRecord[];
      try {
        records = await this.remote.selectSince(spec.name, Math.max(0, cursor - PULL_OVERLAP_MS));
      } catch (error) {
        this.log(`could not pull ${spec.name}; keeping local state`, error);
        continue;
      }
      let maxSeen = cursor;
      for (const record of records) {
        // Sign-out started while this page was in flight: stop writing.
        if (this.halted) return stats;
        maxSeen = Math.max(maxSeen, record.deleted_at ?? record.updated_at);
        const applied = await this.applyRemote(spec, record);
        if (applied) {
          stats.pulled += 1;
          if (spec.name === "settings") stats.settingsChanged = true;
          if (spec.name === "providers") stats.providersChanged = true;
        }
      }
      if (records.length > 0) await this.putMeta(`sync.lastPull.${spec.name}`, maxSeen);
    }

    stats.blobsDownloaded = await this.drainAttachmentDownloads();
    return stats;
  }

  private async applyRemote(spec: CollectionSpec, record: SyncRecord): Promise<boolean> {
    const local = await spec.table.get(record.record_id).catch(() => undefined);
    const localTs = local ? spec.updatedAt(local) : -1;
    if (!remoteWins(localTs, record)) return false;
    if (this.halted) return false;
    return this.withSuppression(async () => {
      if (record.deleted_at != null) {
        if (local) await spec.table.delete(record.record_id);
        return true;
      }
      const unpacked = spec.unpack(record.payload);
      const merged = spec.merge ? spec.merge(local, unpacked) : unpacked;
      await spec.table.put(merged);
      if (spec.name === "attachments") {
        const attachment = merged as unknown as Attachment;
        if (attachment.cloudPath && !attachment.blob) this.blobDownloadQueue.add(attachment.id);
      }
      return true;
    });
  }

  /**
   * Download bytes for attachments that arrived via sync without a local Blob.
   * Bounded per run; the next pull/mount picks up the rest.
   */
  async drainAttachmentDownloads(limit = 25): Promise<number> {
    const userId = await this.remote.getUserId();
    if (!userId) return 0;
    let downloaded = 0;
    for (const id of [...this.blobDownloadQueue]) {
      if (downloaded >= limit) break;
      this.blobDownloadQueue.delete(id);
      const spec = this.specByName.get("attachments");
      const row = spec ? await spec.table.get(id).catch(() => undefined) : undefined;
      const attachment = row as Attachment | undefined;
      if (!attachment || attachment.blob || !attachment.cloudPath) continue;
      try {
        const blob = await this.remote.downloadAttachment(attachment.cloudPath);
        if (blob) {
          await this.withSuppression(async () => {
            await spec!.table.put({ ...attachment, blob } as never);
          });
          downloaded += 1;
        }
      } catch (error) {
        this.blobDownloadQueue.add(id);
        this.log("attachment download failed; will retry", error);
      }
    }
    return downloaded;
  }

  /** Mostly for tests/diagnostics. */
  pendingCounts(): { dirty: number; tombstones: number; queuedBlobs: number } {
    let dirty = 0;
    for (const set of this.dirty.values()) dirty += set.size;
    return { dirty, tombstones: this.tombstones.size, queuedBlobs: this.blobDownloadQueue.size };
  }
}

/* --------------------------------------------------------------------- */
/* Collection specs (pack/unpack)                                          */
/* --------------------------------------------------------------------- */

type AnyRow = Record<string, unknown>;

function packJson(row: object): Record<string, unknown> {
  // Round-trip through JSON so Dexie-only values (Blob, CryptoKey) never leak
  // into the payload, and undefined fields vanish naturally.
  return JSON.parse(JSON.stringify(row)) as Record<string, unknown>;
}

const attachmentSpec: CollectionSpec<Attachment> = {
  name: "attachments",
  table: null as never, // bound in production wiring
  idOf: (row) => row.id,
  // Attachments are immutable; createdAt doubles as the LWW key unless the
  // Dexie hook stamped updatedAt.
  updatedAt: (row) => row.updatedAt ?? row.createdAt ?? 0,
  pack: (row) => {
    const { blob: _blob, ...rest } = row;
    return packJson(rest);
  },
  unpack: (payload) => ({ ...payload }) as unknown as Attachment,
  merge: (local, remote) => ({ ...remote, blob: local?.blob, updatedAt: remote.updatedAt ?? local?.updatedAt }),
};

const messageSpec: CollectionSpec<Message> = {
  name: "messages",
  table: null as never,
  idOf: (row) => row.id,
  updatedAt: (row) => row.updatedAt ?? row.createdAt ?? 0,
  pack: (row) => packJson(row),
  unpack: (payload) => ({ ...payload }) as unknown as Message,
};

const chatSpec: CollectionSpec<Chat> = {
  name: "chats",
  table: null as never,
  idOf: (row) => row.id,
  updatedAt: (row) => row.updatedAt ?? row.createdAt ?? 0,
  pack: (row) => packJson(row),
  unpack: (payload) => ({ ...payload }) as unknown as Chat,
};

const folderSpec: CollectionSpec<Folder> = {
  name: "folders",
  table: null as never,
  idOf: (row) => row.id,
  // Legacy rows have no stamp; they lose to any remote copy (acceptable).
  updatedAt: (row) => row.updatedAt ?? 0,
  pack: (row) => packJson(row),
  unpack: (payload) => ({ ...payload }) as unknown as Folder,
};

const versionSpec: CollectionSpec<ProjectVersion> = {
  name: "versions",
  table: null as never,
  idOf: (row) => row.id,
  updatedAt: (row) => row.createdAt ?? 0,
  pack: (row) => packJson(row),
  unpack: (payload) => ({ ...payload }) as unknown as ProjectVersion,
};

const providerSpec: CollectionSpec<Provider> = {
  name: "providers",
  table: null as never,
  idOf: (row) => row.id,
  updatedAt: (row) => row.updatedAt ?? row.createdAt ?? 0,
  pack: (row) => packJson(row),
  unpack: (payload) => ({ ...payload }) as unknown as Provider,
};

const modelSpec: CollectionSpec<AIModel> = {
  name: "models",
  table: null as never,
  idOf: (row) => row.id,
  updatedAt: (row) => row.updatedAt ?? row.createdAt ?? 0,
  pack: (row) => packJson(row),
  unpack: (payload) => ({ ...payload }) as unknown as AIModel,
};

/** Settings are curated: device-local vault mode never leaves the device. */
export interface SettingsSyncRow {
  id: "app";
  __updatedAt: number;
  settings: Record<string, unknown>;
}

const SETTINGS_STRIPPED_KEYS = new Set(["encryption"]);

function stripSettingsForSync(settings: Settings): Record<string, unknown> {
  const out = packJson(settings as unknown as object) as Record<string, unknown>;
  for (const key of SETTINGS_STRIPPED_KEYS) delete out[key];
  return out;
}

const settingsSpec: CollectionSpec<SettingsSyncRow> = {
  name: "settings",
  table: null as never,
  idOf: () => "app",
  updatedAt: (row) => row.__updatedAt,
  pack: (row) => ({ ...stripSettingsForSync(row.settings as unknown as Settings), __settingsUpdatedAt: row.__updatedAt }),
  unpack: (payload) => {
    const { __settingsUpdatedAt, ...settings } = payload;
    return { id: "app", __updatedAt: Number(__settingsUpdatedAt ?? 0), settings };
  },
  merge: (local, remote) => ({
    ...remote,
    settings: {
      ...remote.settings,
      // Device-bound vault mode stays local no matter what the server says.
      encryption: local?.settings?.encryption ?? (remote.settings as AnyRow).encryption,
    },
  }),
};

/** Production table bindings. Kept separate so tests can inject stubs. */
function bindProductionSpecs(): CollectionSpec[] {
  attachmentSpec.table = db.attachments as unknown as TableLike<Attachment>;
  messageSpec.table = db.messages as unknown as TableLike<Message>;
  chatSpec.table = db.chats as unknown as TableLike<Chat>;
  folderSpec.table = db.folders as unknown as TableLike<Folder>;
  versionSpec.table = db.versions as unknown as TableLike<ProjectVersion>;
  providerSpec.table = db.providers as unknown as TableLike<Provider>;
  modelSpec.table = db.models as unknown as TableLike<AIModel>;

  // Settings live in the `meta` table under "settings"; adapt it as a table.
  const settingsTable: TableLike<SettingsSyncRow> = {
    async get(id) {
      if (id !== "app") return undefined;
      const [settingsRow, stampRow] = await Promise.all([db.meta.get("settings"), db.meta.get("settingsUpdatedAt")]);
      if (!settingsRow) return undefined;
      return {
        id: "app",
        __updatedAt: Number(stampRow?.v ?? 0),
        settings: (settingsRow.v ?? {}) as Record<string, unknown>,
      };
    },
    async put(obj) {
      await db.transaction("rw", db.meta, async () => {
        await db.meta.put({ k: "settings", v: obj.settings });
        await db.meta.put({ k: "settingsUpdatedAt", v: obj.__updatedAt });
      });
    },
    async delete() {
      // Settings are never deleted.
    },
    async toArray() {
      const row = await settingsTable.get("app");
      return row ? [row] : [];
    },
  };
  settingsSpec.table = settingsTable;
  return [
    chatSpec,
    messageSpec,
    attachmentSpec,
    folderSpec,
    versionSpec,
    providerSpec,
    modelSpec,
    settingsSpec,
  ];
}

/** Specs exposed for unit tests; not part of the app API. */
export const __testSpecs = { attachmentSpec, messageSpec, chatSpec, folderSpec, versionSpec, providerSpec, modelSpec, settingsSpec };

/* --------------------------------------------------------------------- */
/* Production remote (Supabase PostgREST + Storage + /api functions)        */
/* --------------------------------------------------------------------- */

/**
 * The signed-in user from the LOCAL session. `auth.getUser()` was called for
 * every collection and every upsert chunk: each call is a network round trip
 * that holds the Supabase auth lock, so a dozen of them serialized behind each
 * other slowed sign-in and could stall `auth.signOut()`. RLS
 * (`auth.uid() = user_id`) still enforces ownership server-side.
 */
async function sessionUserFor(
  supabase: NonNullable<Awaited<ReturnType<typeof getSupabaseAsync>>>,
): Promise<{ id: string } | null> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  return session?.user?.id ? { id: session.user.id } : null;
}

async function selectSinceRemote(collection: SyncCollection, sinceMs: number): Promise<SyncRecord[]> {
  const supabase = await getSupabaseAsync();
  if (!supabase) return [];
  const user = await sessionUserFor(supabase);
  if (!user) return [];
  const out: SyncRecord[] = [];
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase
      .from("user_sync_records")
      .select("record_id,payload,updated_at,deleted_at")
      .eq("user_id", user.id)
      .eq("collection", collection)
      .gt("updated_at", sinceMs)
      .order("updated_at", { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as unknown as Array<{
      record_id: string;
      payload: Record<string, unknown>;
      updated_at: number;
      deleted_at: number | null;
    }>;
    for (const row of rows) {
      out.push({
        collection,
        record_id: row.record_id,
        payload: row.payload ?? {},
        updated_at: Number(row.updated_at),
        deleted_at: row.deleted_at == null ? null : Number(row.deleted_at),
      });
    }
    if (rows.length < pageSize) break;
  }
  return out;
}

async function upsertManyRemote(records: SyncRecord[]): Promise<void> {
  const supabase = await getSupabaseAsync();
  if (!supabase) throw new Error("Supabase is not configured.");
  const user = await sessionUserFor(supabase);
  if (!user) throw new Error("No session.");
  const rows = records.map((record) => ({
    user_id: user.id,
    collection: record.collection,
    record_id: record.record_id,
    payload: record.payload,
    updated_at: record.updated_at,
    deleted_at: record.deleted_at,
  }));
  const { error } = await supabase
    .from("user_sync_records")
    .upsert(rows, { onConflict: "user_id,collection,record_id" });
  if (error) throw new Error(error.message);
}

const productionRemote: RemoteLike = {
  async getUserId() {
    if (!supabaseConfigured()) return null;
    const supabase = await getSupabaseAsync();
    if (!supabase) return null;
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session?.user?.id) return null;
    // Dev-mock sessions must never hit the network.
    const { useAuthStore } = await import("@/stores/auth");
    if (useAuthStore.getState().devMockSession) return null;
    return session.user.id;
  },
  selectSince: selectSinceRemote,
  upsertMany: upsertManyRemote,
  async uploadAttachment(userId, attachmentId, blob, contentType) {
    const supabase = await getSupabaseAsync();
    if (!supabase) throw new Error("Supabase is not configured.");
    const path = `${userId}/${attachmentId}`;
    const { error } = await supabase.storage.from("user-files").upload(path, blob, {
      upsert: true,
      contentType: contentType || "application/octet-stream",
    });
    if (error) throw new Error(error.message);
    return path;
  },
  async downloadAttachment(cloudPath) {
    const supabase = await getSupabaseAsync();
    if (!supabase) return null;
    const { data, error } = await supabase.storage.from("user-files").download(cloudPath);
    if (error) throw new Error(error.message);
    return data ?? null;
  },
  async deleteAttachment(userId, attachmentId) {
    const supabase = await getSupabaseAsync();
    if (!supabase) return;
    const { error } = await supabase.storage.from("user-files").remove([`${userId}/${attachmentId}`]);
    if (error) throw new Error(error.message);
  },
  async deleteServerVaultProvider(serverVaultId) {
    await apiFetch(`/api/user-providers/${encodeURIComponent(serverVaultId)}`, { method: "DELETE" }).catch(() => undefined);
  },
};

/* --------------------------------------------------------------------- */
/* Production wiring: Dexie hooks, listeners, singleton                    */
/* --------------------------------------------------------------------- */

let engine: SyncEngine | null = null;
let hooksInstalled = false;
let stopFns: Array<() => void> = [];
let started = false;

export function getSyncEngine(): SyncEngine {
  if (!engine) {
    engine = new SyncEngine({ specs: bindProductionSpecs(), meta: db.meta, remote: productionRemote });
  }
  return engine;
}

function stampAndMark(collection: SyncCollection) {
  return (_primaryKey: unknown, obj: Record<string, unknown>) => {
    obj.updatedAt = Date.now();
    const id = typeof obj.id === "string" ? obj.id : String(_primaryKey);
    getSyncEngine().markLocalWrite(collection, id);
  };
}

function stampAndMarkUpdate(collection: SyncCollection) {
  return (modifications: Record<string, unknown>, primaryKey: unknown) => {
    modifications.updatedAt = Date.now();
    getSyncEngine().markLocalWrite(collection, String(primaryKey));
    return modifications;
  };
}

function markDelete(collection: SyncCollection) {
  return (primaryKey: unknown, obj: Record<string, unknown> | undefined) => {
    getSyncEngine().markLocalDelete(collection, String(primaryKey), {
      serverVaultId: typeof obj?.serverVaultId === "string" ? obj.serverVaultId : undefined,
    });
  };
}

function installProductionHooks(): void {
  if (hooksInstalled) return;
  hooksInstalled = true;
  const specs = [
    ["chats", db.chats],
    ["messages", db.messages],
    ["attachments", db.attachments],
    ["folders", db.folders],
    ["versions", db.versions],
    ["providers", db.providers],
    ["models", db.models],
  ] as const;
  for (const [collection, table] of specs) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const t = table as any;
    t.hook("creating", stampAndMark(collection));
    t.hook("updating", stampAndMarkUpdate(collection));
    t.hook("deleting", markDelete(collection));
  }
  // Settings have no Dexie table hooks; keep their dirty marker fresh by
  // watching meta writes through saveSettings (stamped there) plus a meta hook.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (db.meta as any).hook("creating", (_pk: unknown, obj: { k?: string }) => {
    if (obj?.k === "settings") getSyncEngine().markLocalWrite("settings", "app");
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (db.meta as any).hook("updating", (_mods: unknown, _pk: unknown, obj: { k?: string } | undefined) => {
    if (obj?.k === "settings") getSyncEngine().markLocalWrite("settings", "app");
  });
}

/** Suspend all hook side effects (used while local data is wiped on sign-out). */
export function suspendAccountSync(): void {
  getSyncEngine().suspend();
}

/**
 * Hard stop for sign-out: no more hook tracking, pushes or pull writes (an
 * in-flight pull would otherwise re-insert rows after the wipe).
 */
export function haltAccountSync(): void {
  getSyncEngine().halt();
}

/** Local-only maintenance writes that must not become sync writes/tombstones. */
export async function runWithoutSyncTracking<T>(fn: () => Promise<T>): Promise<T> {
  return getSyncEngine().runUntracked(fn);
}

/** Resume after a local wipe. */
export function resumeAccountSync(): void {
  getSyncEngine().resume();
}

/**
 * Best-effort push used right before a local wipe (sign-out). Never throws;
 * resolves within `timeoutMs` even if the network hangs.
 */
export async function flushAccountSyncBeforeWipe(timeoutMs = 4_000): Promise<void> {
  try {
    await Promise.race([
      getSyncEngine().push(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ]);
  } catch (error) {
    console.warn("[account-sync] pre-wipe flush failed; continuing with local wipe", error);
  }
}

export interface StartAccountSyncOptions {
  /** Called after a pull applied at least one record (stores should reload). */
  onDataApplied?: () => void;
}

/**
 * Boot the account sync: install hooks, restore the persisted dirty queue,
 * pull remote state, then keep pushing/pulling on writes, focus and online
 * events. Idempotent. Returns a stop function.
 */
export function startAccountSync(options: StartAccountSyncOptions = {}): () => void {
  if (started) return stopAccountSync;
  started = true;
  installProductionHooks();
  const instance = getSyncEngine();
  // A previous sign-out suspended the engine; lift the suspension now that a
  // fresh session is starting (local tables were re-hydrated by a pull).
  instance.resume();

  const pullAndNotify = async () => {
    try {
      const stats = await instance.pull();
      if (stats.pulled > 0 || stats.settingsChanged || stats.providersChanged) {
        options.onDataApplied?.();
      }
      // Mirror newly pulled provider metadata / missing keys; import keys for
      // providers that arrived without a local secret.
      if (stats.pulled > 0) {
        void reconcileKeysAfterSync().catch((error) =>
          console.warn("[account-sync] key reconciliation failed", error),
        );
      }
    } catch (error) {
      console.warn("[account-sync] pull failed", error);
    }
  };

  // Pull FIRST so remote tombstones and newer remote edits win locally, THEN
  // seed every surviving local row (guest work, never-uploaded rows) for push.
  void instance
    .loadPersisted()
    .then(() => pullAndNotify())
    .then(() => instance.enqueueAllLocal())
    .catch((error) => console.warn("[account-sync] initial sync failed", error));

  const onVisibility = () => {
    if (document.visibilityState === "hidden") {
      void instance.push().catch(() => undefined);
    } else {
      void pullAndNotify();
    }
  };
  const onOnline = () => {
    void instance.push().then(() => pullAndNotify()).catch(() => undefined);
  };
  const onFocus = () => {
    void pullAndNotify();
  };
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("online", onOnline);
  window.addEventListener("focus", onFocus);
  const interval = window.setInterval(() => {
    void instance
      .push()
      .then(() => pullAndNotify())
      .catch(() => undefined);
  }, 60_000);
  stopFns = [
    () => document.removeEventListener("visibilitychange", onVisibility),
    () => window.removeEventListener("online", onOnline),
    () => window.removeEventListener("focus", onFocus),
    () => window.clearInterval(interval),
  ];
  return stopAccountSync;
}

export function stopAccountSync(): void {
  for (const fn of stopFns) fn();
  stopFns = [];
  started = false;
}

/** Pull now (e.g. right after sign-in). */
export async function pullAccountSync(): Promise<EngineStats> {
  installProductionHooks();
  return getSyncEngine().pull();
}

/** Push now (e.g. before leaving). */
export async function pushAccountSync(): Promise<EngineStats> {
  installProductionHooks();
  return getSyncEngine().push();
}

/* --------------------------------------------------------------------- */
/* BYOK key mirroring: server vault <-> local device vault                 */
/* --------------------------------------------------------------------- */

/**
 * After a provider (or its key) is saved locally while signed in, mirror the
 * key into the encrypted server BYOK vault so other devices can re-hydrate
 * it. The provider row stores the vault id (`serverVaultId`); the key itself
 * never travels through the sync payload.
 */
export async function mirrorProviderKeyToServer(
  provider: Pick<
    Provider,
    "id" | "serverVaultId" | "name" | "baseUrl" | "apiFormat" | "auth" | "extraHeaders" | "icon" | "color" | "notes" | "enabled"
  >,
  plainKey: string,
): Promise<void> {
  try {
    if (provider.serverVaultId) {
      await apiFetch(`/api/user-providers/${encodeURIComponent(provider.serverVaultId)}`, {
        method: "PATCH",
        body: { apiKey: plainKey },
      });
      return;
    }
    const created = await apiFetch<{ provider: { id: string } }>("/api/user-providers", {
      method: "POST",
      body: {
        name: provider.name,
        baseUrl: provider.baseUrl,
        apiFormat: provider.apiFormat,
        apiKey: plainKey,
        authHeader: provider.auth.header,
        authPrefix: provider.auth.prefix,
        extraHeaders: provider.extraHeaders,
        icon: provider.icon,
        color: provider.color,
        notes: provider.notes,
        enabled: provider.enabled,
      },
    });
    const serverVaultId = created?.provider?.id;
    if (!serverVaultId) return;
    // Persist the mapping locally (suppressed so it only re-queues the row,
    // not a key re-upload loop).
    await db.providers.update(provider.id, { serverVaultId });
    getSyncEngine().markLocalWrite("providers", provider.id);
  } catch (error) {
    // Non-fatal: the provider still works locally; keys just won't follow.
    console.warn("[account-sync] could not mirror the provider key to the server vault", error);
  }
}

/**
 * After any pull that applied records, make sure keys exist on this device:
 *  1) providers that arrived without a local secret fetch their plaintext
 *     key from the server vault once and cache it in the local device vault;
 *  2) providers holding a local key but no vault id get mirrored up.
 */
export async function reconcileKeysAfterSync(): Promise<void> {
  const localProviders = await db.providers.toArray().catch(() => [] as Provider[]);
  if (localProviders.length === 0) return;

  const missing = localProviders.filter((provider) => provider.serverVaultId && !localSecretCache.get(provider.id));
  // Check which of those actually lack a local secret without prompting the vault.
  const needImport: Provider[] = [];
  for (const provider of missing) {
    const has = await hasStoredSecret(provider.id).catch(() => false);
    if (!has) needImport.push(provider);
  }

  if (needImport.length > 0) {
    try {
      const response = await apiFetch<{ keys: Array<{ id: string; apiKey: string }> }>(
        "/api/user-providers/export-keys",
        { auth: true },
      );
      const byServerId = new Map((response?.keys ?? []).map((entry) => [entry.id, entry.apiKey]));
      for (const provider of needImport) {
        const plain = provider.serverVaultId ? byServerId.get(provider.serverVaultId) : undefined;
        if (plain) {
          await saveProviderKey(provider.id, plain);
          localSecretCache.set(provider.id, true);
        }
      }
    } catch (error) {
      // Server vault unreachable or MASTER_ENCRYPTION_KEY missing; the user can
      // still re-enter the key locally. Not fatal.
      console.warn("[account-sync] could not import provider keys from the server vault", error);
    }
  }

  // Push local keys that never made it into the vault (e.g. created offline).
  for (const provider of localProviders) {
    if (provider.serverVaultId) continue;
    const plain = await getProviderKey(provider.id).catch(() => null);
    if (plain) {
      await mirrorProviderKeyToServer(provider, plain);
    }
  }
}

const localSecretCache = new Map<string, true>();
