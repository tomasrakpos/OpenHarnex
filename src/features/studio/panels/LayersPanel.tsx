import { ChevronRight, Eye, EyeOff, Lock, LockOpen, Monitor, Play, Smartphone, Tablet } from "lucide-react";
import * as React from "react";
import { isDescendant, isLockedDeep, updateNode } from "../engine/document";
import { canAccept, getDef } from "../engine/registry";
import type { StudioDocument } from "../engine/types";
import { getDragPayload, setDragPayload } from "../canvas/dnd";
import { useStudioT } from "../i18n";
import { useStudioStore } from "../state/store";
import { LucideByName } from "./LibraryPanel";
import { cn } from "@/lib/utils";

type Zone = "before" | "after" | "inside";

function canDropAt(doc: StudioDocument, ids: string[], targetId: string, zone: Zone): { parentId: string; index: number } | null {
  const target = doc.nodes[targetId];
  if (!target) return null;
  const parentId = zone === "inside" ? targetId : target.parent;
  if (!parentId) return null;
  const parent = doc.nodes[parentId]!;
  if (isLockedDeep(doc, parentId)) return null;
  for (const id of ids) {
    const node = doc.nodes[id];
    if (!node || id === parentId || isDescendant(doc, parentId, id)) return null;
    if (!canAccept(parent.type, node.type)) return null;
  }
  const index = zone === "inside" ? parent.children.length : parent.children.indexOf(targetId) + (zone === "after" ? 1 : 0);
  return { parentId, index };
}

export function LayersPanel({ onContextMenu }: { onContextMenu: (x: number, y: number) => void }) {
  const t = useStudioT();
  const doc = useStudioStore((s) => s.doc);
  const [collapsed, setCollapsed] = React.useState<Set<string>>(() => new Set());
  const [dropAt, setDropAt] = React.useState<{ id: string; zone: Zone } | null>(null);

  const rows: { id: string; depth: number }[] = [];
  const walk = (id: string, depth: number) => {
    rows.push({ id, depth });
    if (collapsed.has(id)) return;
    for (const child of doc.nodes[id]?.children ?? []) walk(child, depth + 1);
  };
  walk(doc.rootId, 0);

  const toggle = (id: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div
      className="min-h-0 flex-1 overflow-y-auto px-1.5 py-2"
      role="tree"
      aria-label={t("studio.left.layers")}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropAt(null);
      }}
    >
      {doc.nodes[doc.rootId]!.children.length === 0 ? (
        <p className="px-2 py-1 text-[11.5px] text-[var(--muted-foreground)]">{t("studio.layers.empty")}</p>
      ) : null}
      {rows.map(({ id, depth }) => (
        <LayerRow
          key={id}
          id={id}
          depth={depth}
          collapsed={collapsed.has(id)}
          onToggle={() => toggle(id)}
          dropZone={dropAt?.id === id ? dropAt.zone : null}
          onDropZone={(zone) => setDropAt(zone ? { id, zone } : null)}
          onContextMenu={onContextMenu}
        />
      ))}
    </div>
  );
}

function LayerRow({
  id,
  depth,
  collapsed,
  onToggle,
  dropZone,
  onDropZone,
  onContextMenu,
}: {
  id: string;
  depth: number;
  collapsed: boolean;
  onToggle: () => void;
  dropZone: Zone | null;
  onDropZone: (zone: Zone | null) => void;
  onContextMenu: (x: number, y: number) => void;
}) {
  const t = useStudioT();
  const node = useStudioStore((s) => s.doc.nodes[id]);
  const selected = useStudioStore((s) => s.selection.includes(id));
  const hovered = useStudioStore((s) => s.hoverId === id);
  const isRoot = useStudioStore((s) => s.doc.rootId === id);
  const [renaming, setRenaming] = React.useState(false);
  if (!node) return null;
  const def = getDef(node.type);
  const hasChildren = node.children.length > 0;
  const store = useStudioStore.getState;

  const zoneFor = (e: React.DragEvent<HTMLDivElement>): Zone => {
    const r = e.currentTarget.getBoundingClientRect();
    const y = e.clientY - r.top;
    if (def?.container && y > r.height * 0.28 && y < r.height * 0.72) return "inside";
    if (isRoot) return "inside";
    return y < r.height / 2 ? "before" : "after";
  };

  return (
    <div
      role="treeitem"
      aria-selected={selected}
      aria-expanded={hasChildren ? !collapsed : undefined}
      draggable={!isRoot && !node.locked && !renaming}
      onDragStart={(e) => {
        const s = store();
        const ids = s.selection.includes(id) ? s.selection : [id];
        setDragPayload({ kind: "move", ids });
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", node.name);
      }}
      onDragEnd={() => {
        setDragPayload(null);
        onDropZone(null);
      }}
      onDragOver={(e) => {
        const payload = getDragPayload();
        if (!payload) return;
        const zone = zoneFor(e);
        const s = store();
        const ids = payload.kind === "move" ? payload.ids : [];
        const ok =
          payload.kind === "move"
            ? canDropAt(s.doc, ids, id, zone)
            : (() => {
                const parentId = zone === "inside" ? id : node.parent;
                return parentId && canAccept(s.doc.nodes[parentId]!.type, payload.spec.type) ? true : null;
              })();
        if (!ok) {
          onDropZone(null);
          return;
        }
        e.preventDefault();
        onDropZone(zone);
      }}
      onDrop={(e) => {
        e.preventDefault();
        const payload = getDragPayload();
        const zone = zoneFor(e);
        onDropZone(null);
        setDragPayload(null);
        if (!payload) return;
        const s = store();
        if (payload.kind === "move") {
          const target = canDropAt(s.doc, payload.ids, id, zone);
          if (target) s.move(payload.ids, target.parentId, target.index);
        } else {
          const parentId = zone === "inside" ? id : node.parent!;
          const parent = s.doc.nodes[parentId]!;
          const index = zone === "inside" ? parent.children.length : parent.children.indexOf(id) + (zone === "after" ? 1 : 0);
          s.insert(payload.spec, parentId, index);
        }
      }}
      onClick={(e) => store().select([id], e.shiftKey || e.metaKey || e.ctrlKey ? "toggle" : "replace")}
      onContextMenu={(e) => {
        e.preventDefault();
        if (!store().selection.includes(id)) store().select([id]);
        onContextMenu(e.clientX, e.clientY);
      }}
      onMouseEnter={() => store().setHover(id)}
      onMouseLeave={() => store().setHover(null)}
      className={cn(
        "group relative flex h-7 cursor-default items-center gap-1 rounded-[7px] pe-1 text-[12px]",
        selected ? "bg-[var(--primary-soft)] text-[var(--primary)]" : hovered ? "bg-[var(--surface-2)]" : "hover:bg-[var(--surface-2)]",
        node.hidden && "opacity-50",
        dropZone === "inside" && "ring-2 ring-inset ring-[var(--primary)]",
      )}
      style={{ paddingInlineStart: 4 + depth * 12 }}
    >
      {dropZone === "before" || dropZone === "after" ? (
        <span
          className="pointer-events-none absolute h-0.5 rounded-full bg-[var(--primary)]"
          style={{ insetInlineStart: 4 + depth * 12, insetInlineEnd: 4, [dropZone === "before" ? "top" : "bottom"]: -1 }}
        />
      ) : null}
      <button
        type="button"
        tabIndex={-1}
        aria-label="Toggle"
        onClick={(e) => {
          e.stopPropagation();
          onToggle();
        }}
        className={cn("grid size-4 place-items-center rounded text-[var(--muted-foreground)]", !hasChildren && "invisible")}
      >
        <ChevronRight className={cn("size-3 transition-transform rtl:rotate-180", !collapsed && "rotate-90 rtl:rotate-90")} />
      </button>
      <LucideByName name={def?.icon ?? "Box"} className="size-3.5 shrink-0 opacity-70" />
      {renaming ? (
        <input
          autoFocus
          defaultValue={node.name}
          aria-label={t("studio.rename")}
          className="h-5 min-w-0 flex-1 rounded-[5px] border border-[var(--primary)] bg-[var(--surface-1)] px-1 text-[12px] text-foreground outline-none"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            if (e.key === "Escape") setRenaming(false);
          }}
          onBlur={(e) => {
            const name = e.target.value.trim();
            if (name && name !== node.name) store().commit((d) => updateNode(d, id, { name }));
            setRenaming(false);
          }}
        />
      ) : (
        <span
          className="min-w-0 flex-1 truncate"
          onDoubleClick={(e) => {
            e.stopPropagation();
            if (!isRoot) setRenaming(true);
          }}
        >
          {node.name}
        </span>
      )}
      {node.animation ? <Play className="size-3 shrink-0 text-[var(--primary)]" aria-label={t("studio.layers.animated")} /> : null}
      {node.responsiveHidden?.base ? <Monitor className="size-3 shrink-0 text-[var(--warning)]" aria-label={t("studio.layers.hiddenOn", { bp: t("studio.bp.base") })} /> : null}
      {node.responsiveHidden?.tablet ? <Tablet className="size-3 shrink-0 text-[var(--warning)]" aria-label={t("studio.layers.hiddenOn", { bp: t("studio.bp.tablet") })} /> : null}
      {node.responsiveHidden?.mobile ? <Smartphone className="size-3 shrink-0 text-[var(--warning)]" aria-label={t("studio.layers.hiddenOn", { bp: t("studio.bp.mobile") })} /> : null}
      {!isRoot ? (
        <span className={cn("flex items-center", !(node.hidden || node.locked) && "opacity-0 group-hover:opacity-100")}>
          <button
            type="button"
            title={node.hidden ? t("studio.layers.show") : t("studio.layers.hide")}
            aria-label={node.hidden ? t("studio.layers.show") : t("studio.layers.hide")}
            onClick={(e) => {
              e.stopPropagation();
              store().commit((d) => updateNode(d, id, { hidden: !node.hidden }));
            }}
            className="grid size-5 place-items-center rounded text-[var(--muted-foreground)] hover:text-foreground"
          >
            {node.hidden ? <EyeOff className="size-3" /> : <Eye className="size-3" />}
          </button>
          <button
            type="button"
            title={node.locked ? t("studio.layers.unlock") : t("studio.layers.lock")}
            aria-label={node.locked ? t("studio.layers.unlock") : t("studio.layers.lock")}
            onClick={(e) => {
              e.stopPropagation();
              store().commit((d) => updateNode(d, id, { locked: !node.locked }));
            }}
            className="grid size-5 place-items-center rounded text-[var(--muted-foreground)] hover:text-foreground"
          >
            {node.locked ? <Lock className="size-3" /> : <LockOpen className="size-3" />}
          </button>
        </span>
      ) : null}
    </div>
  );
}
