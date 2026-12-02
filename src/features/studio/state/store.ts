// Harnex Studio — editor store (zustand).
//
// Owns: the document, undo/redo history, selection, viewport settings and the
// AI preview draft. All document changes go through `commit`, which runs a
// pure engine function and records history (with coalescing for continuous
// edits such as typing in a field or dragging a resize handle).

import { create } from "zustand";
import {
  createDocument,
  duplicateNodes,
  getAncestors,
  insertSpec,
  isLockedDeep,
  moveNodes,
  removeNodes,
  StudioOpError,
  toSpec,
  topLevelOnly,
  wrapNodes,
} from "../engine/document";
import type { AiPatch, AiScope } from "../engine/aiPatch";
import { canAccept } from "../engine/registry";
import type { Breakpoint, NodeSpec, StudioDocument, StyleState } from "../engine/types";

const HISTORY_LIMIT = 120;
const COALESCE_MS = 700;

export type SaveStatus = "idle" | "unsaved" | "saving" | "saved" | "error";
export type LeftTab = "components" | "layers";
export type RightTab = "design" | "interact" | "code" | "ai";

export interface AiDraft {
  before: StudioDocument;
  after: StudioDocument;
  patch: AiPatch;
  scope: AiScope;
  touched: string[];
  instruction: string;
  showBefore: boolean;
}

export interface AcceptedAiChange {
  before: StudioDocument;
  after: StudioDocument;
  summary: string;
  at: number;
}

interface StudioState {
  doc: StudioDocument;
  past: StudioDocument[];
  future: StudioDocument[];
  lastCoalesce: { key: string; at: number } | null;

  selection: string[];
  hoverId: string | null;
  editingTextId: string | null;
  breakpoint: Breakpoint;
  editState: StyleState;
  zoom: number;
  /** Canvas zoom follows the available width (fit) until the user zooms manually. */
  autoFit: boolean;
  previewOpen: boolean;
  leftTab: LeftTab;
  rightTab: RightTab;
  saveStatus: SaveStatus;
  lastSavedAt: number | null;
  animationPreview: { id: string; nonce: number } | null;
  clipboard: NodeSpec[];
  aiDraft: AiDraft | null;
  aiHistory: AcceptedAiChange[];
  /** Ephemeral status line (errors from rejected operations etc.). */
  notice: { kind: "error" | "info"; text: string; at: number } | null;

  load: (doc: StudioDocument) => void;
  commit: (fn: (doc: StudioDocument) => StudioDocument, options?: { coalesce?: string }) => boolean;
  undo: () => void;
  redo: () => void;
  select: (ids: string[], mode?: "replace" | "toggle" | "add") => void;
  setHover: (id: string | null) => void;
  setEditingText: (id: string | null) => void;
  setBreakpoint: (bp: Breakpoint) => void;
  setEditState: (state: StyleState) => void;
  setZoom: (zoom: number) => void;
  /** Re-enable fit-to-width zoom. */
  setAutoFit: (autoFit: boolean) => void;
  /** Internal: zoom chosen by the fit logic (keeps autoFit on). */
  applyFitZoom: (zoom: number) => void;
  setPreviewOpen: (open: boolean) => void;
  setLeftTab: (tab: LeftTab) => void;
  setRightTab: (tab: RightTab) => void;
  setSaveStatus: (status: SaveStatus, at?: number) => void;
  playAnimation: (id: string) => void;
  notify: (kind: "error" | "info", text: string) => void;

  insert: (spec: NodeSpec, parentId: string, index?: number) => string | null;
  move: (ids: string[], parentId: string, index: number) => boolean;
  removeSelection: () => void;
  duplicateSelection: () => void;
  copySelection: () => void;
  cutSelection: () => void;
  paste: () => void;
  groupSelection: () => void;
  selectParent: () => void;

  setAiDraft: (draft: AiDraft | null) => void;
  toggleAiCompare: () => void;
  acceptAiDraft: () => void;
  revertAiChange: (index: number) => void;
}

const CLIPBOARD_KEY = "openharnex.studio.clipboard";

function readClipboard(): NodeSpec[] {
  try {
    const raw = localStorage.getItem(CLIPBOARD_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? (parsed as NodeSpec[]).slice(0, 50) : [];
  } catch {
    return [];
  }
}

function writeClipboard(specs: NodeSpec[]): void {
  try {
    localStorage.setItem(CLIPBOARD_KEY, JSON.stringify(specs));
  } catch {
    // quota / privacy mode: clipboard stays in memory only
  }
}

export const useStudioStore = create<StudioState>()((set, get) => {
  const fail = (error: unknown) => {
    const text = error instanceof StudioOpError || error instanceof Error ? error.message : String(error);
    get().notify("error", text);
  };

  return {
    doc: createDocument(),
    past: [],
    future: [],
    lastCoalesce: null,
    selection: [],
    hoverId: null,
    editingTextId: null,
    breakpoint: "base",
    editState: "default",
    zoom: 1,
    autoFit: true,
    previewOpen: false,
    leftTab: "components",
    rightTab: "design",
    saveStatus: "idle",
    lastSavedAt: null,
    animationPreview: null,
    clipboard: readClipboard(),
    aiDraft: null,
    aiHistory: [],
    notice: null,

    load: (doc) =>
      set({
        doc,
        past: [],
        future: [],
        lastCoalesce: null,
        selection: [],
        hoverId: null,
        editingTextId: null,
        aiDraft: null,
        aiHistory: [],
        saveStatus: "saved",
        lastSavedAt: doc.updatedAt,
      }),

    commit: (fn, options) => {
      const state = get();
      if (state.aiDraft) {
        state.notify("info", "Accept or reject the AI suggestion first");
        return false;
      }
      let next: StudioDocument;
      try {
        next = fn(state.doc);
      } catch (error) {
        fail(error);
        return false;
      }
      if (next === state.doc) return false;
      const now = Date.now();
      const coalesce =
        options?.coalesce && state.lastCoalesce?.key === options.coalesce && now - state.lastCoalesce.at < COALESCE_MS;
      const past = coalesce ? state.past : [...state.past, state.doc].slice(-HISTORY_LIMIT);
      const selection = state.selection.filter((id) => next.nodes[id]);
      set({
        doc: next,
        past,
        future: [],
        lastCoalesce: options?.coalesce ? { key: options.coalesce, at: now } : null,
        selection,
        saveStatus: "unsaved",
      });
      return true;
    },

    undo: () => {
      const { past, doc, future, aiDraft } = get();
      if (aiDraft || past.length === 0) return;
      const previous = past[past.length - 1]!;
      set({
        doc: previous,
        past: past.slice(0, -1),
        future: [doc, ...future].slice(0, HISTORY_LIMIT),
        lastCoalesce: null,
        selection: get().selection.filter((id) => previous.nodes[id]),
        saveStatus: "unsaved",
        editingTextId: null,
      });
    },

    redo: () => {
      const { past, doc, future, aiDraft } = get();
      if (aiDraft || future.length === 0) return;
      const next = future[0]!;
      set({
        doc: next,
        past: [...past, doc].slice(-HISTORY_LIMIT),
        future: future.slice(1),
        lastCoalesce: null,
        selection: get().selection.filter((id) => next.nodes[id]),
        saveStatus: "unsaved",
        editingTextId: null,
      });
    },

    select: (ids, mode = "replace") => {
      const { selection, doc } = get();
      const valid = ids.filter((id) => doc.nodes[id]);
      let next: string[];
      if (mode === "replace") next = valid;
      else if (mode === "add") next = [...new Set([...selection, ...valid])];
      else {
        next = [...selection];
        for (const id of valid) {
          const at = next.indexOf(id);
          if (at >= 0) next.splice(at, 1);
          else next.push(id);
        }
      }
      // Never keep both an element and one of its ancestors selected.
      next = topLevelOnly(doc, next);
      set({ selection: next, editingTextId: null });
    },

    setHover: (hoverId) => {
      if (get().hoverId !== hoverId) set({ hoverId });
    },
    setEditingText: (editingTextId) => set({ editingTextId }),
    setBreakpoint: (breakpoint) => set({ breakpoint }),
    setEditState: (editState) => set({ editState }),
    setZoom: (zoom) => set({ autoFit: false, zoom: Math.min(3, Math.max(0.25, Math.round(zoom * 100) / 100)) }),
    setAutoFit: (autoFit) => set({ autoFit }),
    applyFitZoom: (zoom) => set({ zoom: Math.min(1, Math.max(0.25, Math.round(zoom * 100) / 100)) }),
    setPreviewOpen: (previewOpen) => set({ previewOpen }),
    setLeftTab: (leftTab) => set({ leftTab }),
    setRightTab: (rightTab) => set({ rightTab }),
    setSaveStatus: (saveStatus, at) => set({ saveStatus, ...(at ? { lastSavedAt: at } : {}) }),
    playAnimation: (id) => set({ animationPreview: { id, nonce: Date.now() % 1_000_000 } }),
    notify: (kind, text) => set({ notice: { kind, text, at: Date.now() } }),

    insert: (spec, parentId, index) => {
      let created: string | null = null;
      const ok = get().commit((doc) => {
        const result = insertSpec(doc, spec, parentId, index);
        created = result.id;
        return result.doc;
      });
      if (ok && created) set({ selection: [created] });
      return ok ? created : null;
    },

    move: (ids, parentId, index) => get().commit((doc) => moveNodes(doc, ids, parentId, index)),

    removeSelection: () => {
      const { selection, doc } = get();
      const removable = selection.filter((id) => id !== doc.rootId);
      if (!removable.length) return;
      if (removable.some((id) => isLockedDeep(doc, id))) {
        get().notify("error", "Locked elements cannot be deleted");
        return;
      }
      const parent = doc.nodes[removable[0]!]?.parent ?? null;
      if (get().commit((d) => removeNodes(d, removable))) set({ selection: parent && parent !== doc.rootId ? [parent] : [] });
    },

    duplicateSelection: () => {
      let created: string[] = [];
      const ok = get().commit((doc) => {
        const result = duplicateNodes(doc, get().selection);
        created = result.ids;
        return result.doc;
      });
      if (ok) set({ selection: created });
    },

    copySelection: () => {
      const { selection, doc } = get();
      const specs = topLevelOnly(doc, selection)
        .filter((id) => id !== doc.rootId)
        .map((id) => toSpec(doc, id))
        .filter((s): s is NodeSpec => !!s);
      if (!specs.length) return;
      writeClipboard(specs);
      set({ clipboard: specs });
      get().notify("info", specs.length === 1 ? "Copied" : `Copied ${specs.length} elements`);
    },

    cutSelection: () => {
      get().copySelection();
      get().removeSelection();
    },

    paste: () => {
      const { clipboard, selection, doc } = get();
      if (!clipboard.length) return;
      const anchor = doc.nodes[selection[selection.length - 1] ?? ""];
      let parentId = doc.rootId;
      let index: number | undefined;
      if (anchor) {
        const nestable = clipboard.every((spec) => canAccept(anchor.type, spec.type));
        if (nestable) {
          parentId = anchor.id;
        } else if (anchor.parent) {
          parentId = anchor.parent;
          index = doc.nodes[anchor.parent]!.children.indexOf(anchor.id) + 1;
        }
      }
      const created: string[] = [];
      const ok = get().commit((d) => {
        let next = d;
        clipboard.forEach((spec, i) => {
          const result = insertSpec(next, spec, parentId, index === undefined ? undefined : index + i);
          next = result.doc;
          created.push(result.id);
        });
        return next;
      });
      if (ok) set({ selection: created });
    },

    groupSelection: () => {
      let created: string | null = null;
      const ok = get().commit((doc) => {
        const result = wrapNodes(doc, get().selection);
        created = result.id;
        return result.doc;
      });
      if (ok && created) set({ selection: [created] });
    },

    selectParent: () => {
      const { selection, doc } = get();
      const first = selection[0];
      if (!first) return;
      const parent = getAncestors(doc, first)[0];
      set({ selection: parent ? [parent] : [] });
    },

    setAiDraft: (aiDraft) => set({ aiDraft }),
    toggleAiCompare: () => {
      const draft = get().aiDraft;
      if (draft) set({ aiDraft: { ...draft, showBefore: !draft.showBefore } });
    },
    acceptAiDraft: () => {
      const draft = get().aiDraft;
      if (!draft) return;
      const { past, aiHistory } = get();
      set({
        aiDraft: null,
        doc: draft.after,
        past: [...past, draft.before].slice(-HISTORY_LIMIT),
        future: [],
        lastCoalesce: null,
        selection: draft.touched.length ? draft.touched.filter((id) => draft.after.nodes[id]).slice(0, 20) : get().selection,
        saveStatus: "unsaved",
        aiHistory: [{ before: draft.before, after: draft.after, summary: draft.patch.summary || draft.instruction, at: Date.now() }, ...aiHistory].slice(0, 20),
      });
    },
    revertAiChange: (index) => {
      const entry = get().aiHistory[index];
      if (!entry) return;
      if (get().doc !== entry.after) {
        get().notify("error", "The page changed after this AI edit — use Undo to step back instead");
        return;
      }
      get().commit(() => entry.before);
      set({ aiHistory: get().aiHistory.filter((_, i) => i !== index) });
    },
  };
});

/** Document currently shown on the canvas (AI draft preview wins). */
export function useDisplayedDoc(): StudioDocument {
  return useStudioStore((s) => (s.aiDraft ? (s.aiDraft.showBefore ? s.aiDraft.before : s.aiDraft.after) : s.doc));
}
