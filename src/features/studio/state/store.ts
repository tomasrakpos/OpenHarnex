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
  registerExternalComponentSafe,
  removeNodes,
  resolveDecl,
  setStyles,
  StudioOpError,
  toSpec,
  topLevelOnly,
  wrapNodes,
} from "../engine/document";
import type { AiPatch, AiScope } from "../engine/aiPatch";
import { canAccept, getDef } from "../engine/registry";
import type { Breakpoint, ImportedComponentAsset, NodeSpec, StudioDocument, StyleState } from "../engine/types";

const HISTORY_LIMIT = 120;
const COALESCE_MS = 700;

export type SaveStatus = "idle" | "unsaved" | "saving" | "saved" | "error";
export type LeftTab = "components" | "layers";
export type RightTab = "design" | "interact" | "code" | "ai";
export type CanvasTool = "select" | "move" | "pan";

/**
 * Writes style edits to "base" (and clears conflicting tablet/mobile overrides for the
 * edited properties) unless the user explicitly enabled per-breakpoint overrides.
 */
export function applyStudioStyles(
  doc: StudioDocument,
  ids: string[],
  bp: Breakpoint,
  state: StyleState,
  decl: Record<string, string | null>,
  responsiveOverride: boolean,
): StudioDocument {
  if (responsiveOverride && bp !== "base") {
    return setStyles(doc, ids, bp, state, decl);
  }
  let next = setStyles(doc, ids, "base", state, decl);
  const editedKeys = Object.keys(decl).filter((k) => decl[k] !== undefined);
  if (!editedKeys.length) return next;
  for (const id of ids) {
    const node = next.nodes[id];
    if (!node) continue;
    for (const childBp of ["tablet", "mobile"] as const) {
      const existing = node.styles[childBp]?.[state];
      if (!existing) continue;
      const toClear: Record<string, null> = {};
      for (const k of editedKeys) {
        if (existing[k] !== undefined) toClear[k] = null;
      }
      if (Object.keys(toClear).length) {
        next = setStyles(next, [id], childBp, state, toClear);
      }
    }
  }
  return next;
}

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
  responsiveOverride: boolean;
  editState: StyleState;
  zoom: number;
  /** Canvas zoom follows the available width (fit) until the user zooms manually. */
  autoFit: boolean;
  previewOpen: boolean;
  leftTab: LeftTab;
  rightTab: RightTab;
  canvasTool: CanvasTool;
  interactiveCanvas: boolean;
  snapGrid: boolean;
  showOutlines: boolean;
  copiedStyle: Record<string, string> | null;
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
  setResponsiveOverride: (override: boolean) => void;
  setEditState: (state: StyleState) => void;
  setZoom: (zoom: number) => void;
  /** Re-enable fit-to-width zoom. */
  setAutoFit: (autoFit: boolean) => void;
  /** Internal: zoom chosen by the fit logic (keeps autoFit on). */
  applyFitZoom: (zoom: number) => void;
  setPreviewOpen: (open: boolean) => void;
  setLeftTab: (tab: LeftTab) => void;
  setRightTab: (tab: RightTab) => void;
  setCanvasTool: (tool: CanvasTool) => void;
  setInteractiveCanvas: (interactive: boolean) => void;
  setSnapGrid: (snap: boolean) => void;
  setShowOutlines: (show: boolean) => void;
  setSaveStatus: (status: SaveStatus, at?: number) => void;
  playAnimation: (id: string) => void;
  notify: (kind: "error" | "info", text: string) => void;

  insert: (spec: NodeSpec, parentId: string, index?: number) => string | null;
  installAndInsert21stComponent: (asset: ImportedComponentAsset, parentId?: string, index?: number) => string | null;
  insert21stInstance: (assetId: string, parentId?: string, index?: number) => string | null;
  move: (ids: string[], parentId: string, index: number) => boolean;
  removeSelection: () => void;
  duplicateSelection: () => void;
  copySelection: () => void;
  cutSelection: () => void;
  paste: () => void;
  groupSelection: () => void;
  selectParent: () => void;
  copyStyle: () => void;
  pasteStyle: () => void;
  reorderSelection: (dir: "up" | "down") => void;
  nudgeSelection: (dx: number, dy: number, coalesce?: string) => void;
  toggleAbsolutePosition: () => void;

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
    responsiveOverride: false,
    editState: "default",
    zoom: 1,
    autoFit: true,
    previewOpen: false,
    leftTab: "components",
    rightTab: "design",
    canvasTool: "select",
    interactiveCanvas: false,
    snapGrid: true,
    showOutlines: false,
    copiedStyle: null,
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
    setResponsiveOverride: (responsiveOverride) => set({ responsiveOverride }),
    setEditState: (editState) => set({ editState }),
    setZoom: (zoom) => set({ autoFit: false, zoom: Math.min(3, Math.max(0.25, Math.round(zoom * 100) / 100)) }),
    setAutoFit: (autoFit) => set({ autoFit }),
    applyFitZoom: (zoom) => set({ zoom: Math.min(1, Math.max(0.25, Math.round(zoom * 100) / 100)) }),
    setPreviewOpen: (previewOpen) => set({ previewOpen }),
    setLeftTab: (leftTab) => set({ leftTab }),
    setRightTab: (rightTab) => set({ rightTab }),
    setCanvasTool: (canvasTool) => set({ canvasTool }),
    setInteractiveCanvas: (interactiveCanvas) => set({ interactiveCanvas }),
    setSnapGrid: (snapGrid) => set({ snapGrid }),
    setShowOutlines: (showOutlines) => set({ showOutlines }),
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

    installAndInsert21stComponent: (asset, parentId, index) => {
      let created: string | null = null;
      const ok = get().commit((doc) => {
        const { doc: withAsset, assetId } = registerExternalComponentSafe(doc, asset);
        const registeredAsset = withAsset.externalComponents?.[assetId] ?? asset;
        const sel = get().selection[0];
        const selNode = sel ? withAsset.nodes[sel] : undefined;
        let targetParent = parentId ?? withAsset.rootId;
        let targetIdx = index;
        if (!parentId && selNode) {
          if (getDef(selNode.type)?.container && canAccept(selNode.type, "component-21st")) {
            targetParent = selNode.id;
          } else if (selNode.parent && canAccept(withAsset.nodes[selNode.parent]!.type, "component-21st")) {
            targetParent = selNode.parent;
            targetIdx = withAsset.nodes[targetParent]!.children.indexOf(selNode.id) + 1;
          }
        }
        const defaultProps: Record<string, unknown> = {};
        for (const p of registeredAsset.propSchema) {
          if (p.defaultValue !== undefined) defaultProps[p.key] = p.defaultValue;
        }
        const spec: NodeSpec = {
          type: "component-21st",
          name: registeredAsset.name,
          props: {
            assetId,
            componentProps: defaultProps,
            variantName: registeredAsset.variants?.[0] ?? "",
            themeMode: "auto",
            minHeight: 160,
          },
          styles: {
            base: {
              default: {
                width: "100%",
                position: "relative",
              },
            },
          },
        };
        const result = insertSpec(withAsset, spec, targetParent, targetIdx);
        created = result.id;
        return result.doc;
      });
      if (ok && created) set({ selection: [created] });
      return ok ? created : null;
    },

    insert21stInstance: (assetId, parentId, index) => {
      const asset = get().doc.externalComponents?.[assetId];
      if (!asset) return null;
      return get().installAndInsert21stComponent(asset, parentId, index);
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

    copyStyle: () => {
      const { selection, doc, breakpoint, editState } = get();
      const first = selection[0];
      if (!first || first === doc.rootId) return;
      const node = doc.nodes[first];
      if (!node) return;
      const decl = resolveDecl(node, breakpoint, editState);
      const copyable: Record<string, string> = {};
      for (const [k, v] of Object.entries(decl)) {
        if (k === "position" || k === "left" || k === "top" || k === "right" || k === "bottom") continue;
        copyable[k] = v;
      }
      set({ copiedStyle: copyable });
      get().notify("info", "Style copied");
    },

    pasteStyle: () => {
      const { copiedStyle, selection, doc, breakpoint, editState, responsiveOverride } = get();
      if (!copiedStyle || !selection.length) return;
      const targets = selection.filter((id) => id !== doc.rootId && !isLockedDeep(doc, id));
      if (!targets.length) return;
      if (get().commit((d) => applyStudioStyles(d, targets, breakpoint, editState, copiedStyle, responsiveOverride))) {
        get().notify("info", "Style applied");
      }
    },

    reorderSelection: (dir) => {
      const { selection, doc } = get();
      if (selection.length !== 1) return;
      const id = selection[0]!;
      const node = doc.nodes[id];
      if (!node || !node.parent || isLockedDeep(doc, id)) return;
      const parent = doc.nodes[node.parent]!;
      const idx = parent.children.indexOf(id);
      if (idx < 0) return;
      const targetIdx = dir === "up" ? Math.max(0, idx - 1) : Math.min(parent.children.length, idx + 2);
      if ((dir === "up" && idx === 0) || (dir === "down" && idx === parent.children.length - 1)) return;
      get().move([id], parent.id, targetIdx);
    },

    nudgeSelection: (dx, dy, coalesce) => {
      const { selection, doc, breakpoint, responsiveOverride } = get();
      const targets = selection.filter((id) => id !== doc.rootId && !isLockedDeep(doc, id));
      if (!targets.length || (dx === 0 && dy === 0)) return;
      get().commit(
        (d) => {
          let next = d;
          for (const id of targets) {
            const node = next.nodes[id];
            if (!node) continue;
            const decl = resolveDecl(node, breakpoint, "default");
            const pos = decl.position ?? "static";
            const curX = parseFloat(decl.left ?? "0") || 0;
            const curY = parseFloat(decl.top ?? "0") || 0;
            const patch: Record<string, string> = {
              left: `${Math.round(curX + dx)}px`,
              top: `${Math.round(curY + dy)}px`,
            };
            if (pos === "static") patch.position = "relative";
            next = applyStudioStyles(next, [id], breakpoint, "default", patch, responsiveOverride);
          }
          return next;
        },
        coalesce ? { coalesce } : undefined,
      );
    },

    toggleAbsolutePosition: () => {
      const { selection, doc, breakpoint, responsiveOverride } = get();
      const targets = selection.filter((id) => id !== doc.rootId && !isLockedDeep(doc, id));
      if (!targets.length) return;
      get().commit((d) => {
        let next = d;
        for (const id of targets) {
          const node = next.nodes[id];
          if (!node) continue;
          const decl = resolveDecl(node, breakpoint, "default");
          const isAbs = decl.position === "absolute";
          next = applyStudioStyles(
            next,
            [id],
            breakpoint,
            "default",
            isAbs
              ? { position: "relative", left: null, top: null }
              : { position: "absolute", left: decl.left ?? "24px", top: decl.top ?? "24px", "z-index": decl["z-index"] ?? "10" },
            responsiveOverride,
          );
        }
        return next;
      });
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
