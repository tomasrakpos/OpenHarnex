// SkyHarness persistence: additive tables + settings in the existing
// IndexedDB (`apiset-pro`). Nothing here touches chats/providers/secrets.
import { db } from "@/db";
import { redactSecrets } from "./safety";
import type { SkyAuditEntry, SkySettings, SkyStep, SkyTask } from "./types";
import { DEFAULT_SKY_SETTINGS } from "./types";

const SETTINGS_KEY = "skySettings";

/** Rows may be missing on a fresh install or an older database. */
function table<T>(t: T | undefined): T {
  if (!t) throw new Error("SkyHarness tables unavailable (database upgrade pending)");
  return t;
}

export async function loadSkySettings(): Promise<SkySettings> {
  const row = await db.meta.get(SETTINGS_KEY);
  const saved = (row?.v as Partial<SkySettings> | undefined) ?? {};
  return { ...DEFAULT_SKY_SETTINGS, ...saved };
}

export async function saveSkySettings(settings: SkySettings): Promise<void> {
  await db.meta.put({ k: SETTINGS_KEY, v: settings });
}

export async function putSkyTask(task: SkyTask): Promise<void> {
  await table(db.skyTasks).put(task);
}

export async function listSkyTasks(limit = 50): Promise<SkyTask[]> {
  return table(db.skyTasks).orderBy("createdAt").reverse().limit(limit).toArray();
}

export async function putSkyStep(step: SkyStep): Promise<void> {
  const clean: SkyStep = {
    ...step,
    description: redactSecrets(step.description),
    detail: step.detail ? redactSecrets(step.detail) : step.detail,
  };
  await table(db.skySteps).put(clean);
}

export async function listSkySteps(taskId: string): Promise<SkyStep[]> {
  const rows = await table(db.skySteps).where("taskId").equals(taskId).toArray();
  return rows.sort((a, b) => a.index - b.index);
}

export async function addSkyAudit(entry: SkyAuditEntry): Promise<void> {
  await table(db.skyAudit).put({
    ...entry,
    target: redactSecrets(entry.target),
    result: redactSecrets(entry.result),
  });
}

export async function listSkyAudit(limit = 200): Promise<SkyAuditEntry[]> {
  return table(db.skyAudit).orderBy("at").reverse().limit(limit).toArray();
}

export async function clearSkyAudit(): Promise<void> {
  await table(db.skyAudit).clear();
}

export async function clearSkyHistory(): Promise<void> {
  await table(db.skySteps).clear();
  await table(db.skyTasks).clear();
  await table(db.skyAudit).clear();
}
