// Harnex Studio — local persistence (IndexedDB via Dexie).
//
// Uses its own database so the main "apiset-pro" schema is never migrated.

import Dexie, { type Table } from "dexie";
import { parseDocument, serializeDocument } from "../engine/document";
import type { NodeSpec, StudioDocument } from "../engine/types";

export interface ProjectRow {
  id: string;
  name: string;
  updatedAt: number;
  createdAt: number;
  json: string;
}

export interface VersionRow {
  id: string;
  projectId: string;
  createdAt: number;
  label: string;
  json: string;
}

export interface SavedComponentRow {
  id: string;
  name: string;
  createdAt: number;
  spec: NodeSpec;
}

class StudioDB extends Dexie {
  projects!: Table<ProjectRow, string>;
  versions!: Table<VersionRow, string>;
  components!: Table<SavedComponentRow, string>;

  constructor() {
    super("openharnex-studio");
    this.version(1).stores({
      projects: "id, updatedAt",
      versions: "id, projectId, createdAt",
      components: "id, createdAt",
    });
  }
}

let instance: StudioDB | null = null;
function studioDb(): StudioDB {
  instance = instance ?? new StudioDB();
  return instance;
}

const MAX_VERSIONS_PER_PROJECT = 30;
const randomId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

export async function saveProject(doc: StudioDocument): Promise<void> {
  await studioDb().projects.put({
    id: doc.id,
    name: doc.name,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    json: serializeDocument(doc),
  });
}

export async function listProjects(): Promise<Omit<ProjectRow, "json">[]> {
  const rows = await studioDb().projects.orderBy("updatedAt").reverse().toArray();
  return rows.map(({ json: _json, ...rest }) => rest);
}

export async function loadProject(id: string): Promise<StudioDocument | null> {
  const row = await studioDb().projects.get(id);
  if (!row) return null;
  const doc = parseDocument(row.json);
  return { ...doc, id: row.id, createdAt: row.createdAt, updatedAt: row.updatedAt };
}

export async function deleteProject(id: string): Promise<void> {
  const db = studioDb();
  await db.transaction("rw", db.projects, db.versions, async () => {
    await db.projects.delete(id);
    await db.versions.where("projectId").equals(id).delete();
  });
}

export async function addVersion(doc: StudioDocument, label: string): Promise<void> {
  const db = studioDb();
  await db.versions.put({ id: randomId(), projectId: doc.id, createdAt: Date.now(), label, json: serializeDocument(doc) });
  const all = await db.versions.where("projectId").equals(doc.id).sortBy("createdAt");
  const excess = all.length - MAX_VERSIONS_PER_PROJECT;
  if (excess > 0) await db.versions.bulkDelete(all.slice(0, excess).map((v) => v.id));
}

export async function listVersions(projectId: string): Promise<Omit<VersionRow, "json">[]> {
  const rows = await studioDb().versions.where("projectId").equals(projectId).reverse().sortBy("createdAt");
  return rows.map(({ json: _json, ...rest }) => rest);
}

export async function loadVersion(id: string): Promise<StudioDocument | null> {
  const row = await studioDb().versions.get(id);
  return row ? parseDocument(row.json) : null;
}

export async function listSavedComponents(): Promise<SavedComponentRow[]> {
  return studioDb().components.orderBy("createdAt").reverse().toArray();
}

export async function saveComponent(name: string, spec: NodeSpec): Promise<SavedComponentRow> {
  const row: SavedComponentRow = { id: randomId(), name: name.slice(0, 60) || "Component", createdAt: Date.now(), spec };
  await studioDb().components.put(row);
  return row;
}

export async function deleteSavedComponent(id: string): Promise<void> {
  await studioDb().components.delete(id);
}

const LAST_PROJECT_KEY = "openharnex.studio.lastProject";
export function rememberLastProject(id: string): void {
  try {
    localStorage.setItem(LAST_PROJECT_KEY, id);
  } catch {
    // storage unavailable
  }
}
export function lastProjectId(): string | null {
  try {
    return localStorage.getItem(LAST_PROJECT_KEY);
  } catch {
    return null;
  }
}
