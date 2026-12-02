import { Box, ChevronDown, Search, Trash2 } from "lucide-react";
import * as React from "react";
import { withDefaults } from "../engine/document";
import { canAccept, COMPONENTS, LIBRARY_CATEGORIES, TEMPLATES, type ComponentCategory } from "../engine/registry";
import type { NodeSpec } from "../engine/types";
import { DRAG_MIME, setDragPayload } from "../canvas/dnd";
import { useStudioT } from "../i18n";
import { deleteSavedComponent, listSavedComponents, type SavedComponentRow } from "../state/persistence";
import { useStudioStore } from "../state/store";
import { cn } from "@/lib/utils";
import { LIBRARY_ICONS } from "./libraryIcons";

interface LibraryItem {
  key: string;
  label: string;
  description: string;
  icon: string;
  category: ComponentCategory;
  build: () => NodeSpec;
  savedId?: string;
}

export function LucideByName({ name, className }: { name: string; className?: string }) {
  const Icon = LIBRARY_ICONS[name] ?? Box;
  return <Icon className={className} />;
}

/** Inserts into the selected container, after the selected element, or at the end of the page. */
export function insertSmart(spec: NodeSpec): void {
  const s = useStudioStore.getState();
  const anchor = s.doc.nodes[s.selection[s.selection.length - 1] ?? ""];
  if (anchor && canAccept(anchor.type, spec.type) && !anchor.locked) {
    s.insert(spec, anchor.id);
    return;
  }
  if (anchor?.parent && canAccept(s.doc.nodes[anchor.parent]!.type, spec.type)) {
    const parent = s.doc.nodes[anchor.parent]!;
    s.insert(spec, parent.id, parent.children.indexOf(anchor.id) + 1);
    return;
  }
  s.insert(spec, s.doc.rootId);
}

export function useSavedComponents(): [SavedComponentRow[], () => void] {
  const [rows, setRows] = React.useState<SavedComponentRow[]>([]);
  const refresh = React.useCallback(() => {
    void listSavedComponents()
      .then(setRows)
      .catch(() => setRows([]));
  }, []);
  React.useEffect(() => {
    refresh();
    window.addEventListener("studio:saved-components", refresh);
    return () => window.removeEventListener("studio:saved-components", refresh);
  }, [refresh]);
  return [rows, refresh];
}

export function LibraryPanel() {
  const t = useStudioT();
  const [query, setQuery] = React.useState("");
  const [collapsed, setCollapsed] = React.useState<Set<string>>(() => new Set());
  const [saved, refreshSaved] = useSavedComponents();

  const items = React.useMemo<LibraryItem[]>(() => {
    const base: LibraryItem[] = Object.values(COMPONENTS)
      .filter((d) => d.type !== "page")
      .map((d) => ({
        key: `c:${d.type}`,
        label: d.label,
        description: d.description,
        icon: d.icon,
        category: d.category,
        build: () => withDefaults({ type: d.type }),
      }));
    const templates: LibraryItem[] = TEMPLATES.map((tpl) => ({
      key: `t:${tpl.id}`,
      label: tpl.label,
      description: tpl.description,
      icon: tpl.icon,
      category: tpl.category,
      build: tpl.build,
    }));
    const custom: LibraryItem[] = saved.map((row) => ({
      key: `s:${row.id}`,
      label: row.name,
      description: COMPONENTS[row.spec.type]?.label ?? row.spec.type,
      icon: "Bookmark",
      category: "custom",
      build: () => structuredClone(row.spec),
      savedId: row.id,
    }));
    return [...base, ...templates, ...custom];
  }, [saved]);

  const q = query.trim().toLowerCase();
  const filtered = q
    ? items.filter((i) => `${i.label} ${i.description} ${i.category}`.toLowerCase().includes(q))
    : items;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="sticky top-0 z-[1] bg-[var(--surface-1)] p-2">
        <label className="flex h-8 items-center gap-2 rounded-[8px] border border-[var(--border)] bg-[var(--surface-2)] px-2.5 transition-colors focus-within:border-[var(--primary)] focus-within:bg-[var(--surface-1)]">
          <Search className="size-3.5 text-[var(--muted-foreground)]" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("studio.search")}
            aria-label={t("studio.search")}
            className="min-w-0 flex-1 bg-transparent text-[12px] outline-none placeholder:text-[var(--faint)]"
          />
        </label>
      </div>
      <div className="px-2 pb-3">
        {filtered.length === 0 ? <p className="px-2 py-6 text-center text-[12px] text-[var(--muted-foreground)]">{t("studio.noResults")}</p> : null}
        {LIBRARY_CATEGORIES.map((cat) => {
          const list = filtered.filter((i) => i.category === cat.id);
          if (!list.length && !(cat.id === "custom" && !q)) return null;
          return (
            <div key={cat.id} className="mb-1.5">
              <button
                type="button"
                aria-expanded={!collapsed.has(cat.id) || !!q}
                onClick={() =>
                  setCollapsed((prev) => {
                    const next = new Set(prev);
                    if (next.has(cat.id)) next.delete(cat.id);
                    else next.add(cat.id);
                    return next;
                  })
                }
                className="flex w-full items-center justify-between rounded-[6px] px-1.5 py-1.5 text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--muted-foreground)] transition-colors hover:text-foreground"
              >
                <span>{t(`studio.cat.${cat.id}`)}</span>
                <span className="flex items-center gap-1.5">
                  <span className="text-[10.5px] tabular-nums text-[var(--faint)]">{list.length || ""}</span>
                  <ChevronDown className={cn("size-3.5 transition-transform", collapsed.has(cat.id) && !q && "-rotate-90 rtl:rotate-90")} />
                </span>
              </button>
              {collapsed.has(cat.id) && !q ? null : (
              <>
              {cat.id === "custom" && !saved.length && !q ? (
                <p className="px-1.5 text-[11.5px] leading-snug text-[var(--muted-foreground)]">{t("studio.savedEmpty")}</p>
              ) : null}
              <div className="grid grid-cols-2 gap-1 pb-1">
                {list.map((item) => (
                  <div
                    key={item.key}
                    role="button"
                    tabIndex={0}
                    draggable
                    title={`${item.description} — ${t("studio.dragHint")}`}
                    onDragStart={(e) => {
                      const spec = item.build();
                      setDragPayload({ kind: "spec", spec, label: item.label });
                      e.dataTransfer.effectAllowed = "copy";
                      e.dataTransfer.setData(DRAG_MIME, item.key);
                      e.dataTransfer.setData("text/plain", item.label);
                    }}
                    onDragEnd={() => setDragPayload(null)}
                    onClick={() => insertSmart(item.build())}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        insertSmart(item.build());
                      }
                    }}
                    className={cn(
                      "group relative flex h-9 cursor-grab items-center gap-1.5 rounded-[6px] border border-[var(--border)] bg-[var(--surface-1)] ps-2 pe-1.5 text-start transition-colors active:cursor-grabbing",
                      "hover:border-[var(--primary)] hover:text-[var(--primary)] focus-visible:outline-2 focus-visible:outline-[var(--ring)]",
                    )}
                  >
                    <LucideByName name={item.icon} className="size-3.5 shrink-0 text-[var(--muted-foreground)] transition-colors group-hover:text-[var(--primary)]" />
                    <span className="min-w-0 flex-1 truncate text-[12px]">{item.label}</span>
                    {item.savedId ? (
                      <button
                        type="button"
                        aria-label={t("studio.field.remove")}
                        title={t("studio.field.remove")}
                        onClick={(e) => {
                          e.stopPropagation();
                          void deleteSavedComponent(item.savedId!).then(refreshSaved);
                        }}
                        className="absolute end-1 top-1/2 hidden -translate-y-1/2 rounded-[5px] bg-[var(--surface-1)] p-1 text-[var(--muted-foreground)] hover:bg-[var(--destructive-soft)] hover:text-[var(--destructive)] focus:block group-hover:block"
                      >
                        <Trash2 className="size-3" />
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
              </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
