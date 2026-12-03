// Harnex Studio — native component library panel.
//
// Single source: the engine CATALOG (component definitions + section
// templates) plus user-saved components. Every card is a real insertable
// entry with a stable unique id (`comp:<type>` / `tpl:<id>` / `saved:<id>`),
// an engine-rendered preview, drag-and-drop and click-to-insert.
//
// No external catalogs, no remote fetching, no API keys — everything in this
// panel ships with the app.

import { AnimatePresence, motion } from "framer-motion";
import { Box, ChevronDown, Clock, Eye, History, PackageCheck, Search, Star, Trash2, X } from "lucide-react";
import * as React from "react";
import { cn } from "@/lib/utils";
import { DRAG_MIME, setDragPayload } from "../canvas/dnd";
import { removeExternalComponent, withDefaults } from "../engine/document";
import { CATALOG, canAccept, LIBRARY_CATEGORIES, type CatalogEntry, type ComponentCategory } from "../engine/registry";
import type { ImportedComponentAsset, NodeSpec } from "../engine/types";
import { useStudioT } from "../i18n";
import { deleteSavedComponent, listSavedComponents, type SavedComponentRow } from "../state/persistence";
import { useStudioStore } from "../state/store";
import { LIBRARY_ICONS } from "./libraryIcons";
import { loadLibraryPrefs, pushRecent, toggleFavorite, type LibraryPrefs } from "./libraryPrefs";
import { LibraryPreviewModal } from "./LibraryPreviewModal";

export interface LibraryItem {
  /** Stable unique id — `comp:<type>`, `tpl:<id>` or `saved:<id>`. */
  key: string;
  label: string;
  description: string;
  icon: string;
  category: ComponentCategory;
  kind: "component" | "template" | "saved";
  keywords: string[];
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

function catalogToItem(entry: CatalogEntry): LibraryItem | null {
  if (entry.kind === "component") {
    const def = entry.def;
    if (!def || def.type === "page") return null;
    return {
      key: entry.id,
      label: entry.label,
      description: entry.description,
      icon: entry.icon,
      category: entry.category,
      kind: "component",
      keywords: entry.keywords,
      build: () => withDefaults({ type: def.type }),
    };
  }
  const template = entry.template;
  if (!template) return null;
  return {
    key: entry.id,
    label: entry.label,
    description: entry.description,
    icon: entry.icon,
    category: entry.category,
    kind: "template",
    keywords: entry.keywords,
    build: template.build,
  };
}

function savedToItem(row: SavedComponentRow): LibraryItem {
  return {
    key: `saved:${row.id}`,
    label: row.name,
    description: `Saved component · ${row.spec.type}`,
    icon: "Bookmark",
    category: "custom",
    kind: "saved",
    keywords: ["saved", "custom", row.spec.type],
    build: () => structuredClone(row.spec),
    savedId: row.id,
  };
}

function assetSourceBadge(source: ImportedComponentAsset["source"] | string): string {
  switch (source) {
    case "harnex-native":
      return "Harnex Native";
    case "shadcn-url":
      return "Open Source";
    case "manual":
      return "Manual";
    case "svgl":
      return "SVGL";
    default:
      return "Legacy import";
  }
}

export function LibraryPanel() {
  const t = useStudioT();
  const [query, setQuery] = React.useState("");
  const [activeCat, setActiveCat] = React.useState<"all" | ComponentCategory>("all");
  const [collapsed, setCollapsed] = React.useState<Set<string>>(() => new Set());
  const [saved, refreshSaved] = useSavedComponents();
  const [prefs, setPrefs] = React.useState<LibraryPrefs>(() => loadLibraryPrefs());
  const [previewKey, setPreviewKey] = React.useState<string | null>(null);

  const externalComponents = useStudioStore((s) => s.doc.externalComponents);
  const commit = useStudioStore((s) => s.commit);

  const items = React.useMemo<LibraryItem[]>(() => {
    const catalog: LibraryItem[] = [];
    for (const entry of CATALOG) {
      const item = catalogToItem(entry);
      if (item) catalog.push(item);
    }
    const savedItems = saved.map(savedToItem);
    return [...catalog, ...savedItems];
  }, [saved]);

  const itemByKey = React.useMemo(() => new Map(items.map((item) => [item.key, item])), [items]);

  const q = query.trim().toLowerCase();
  const filtered = React.useMemo(() => {
    if (!q) return items;
    return items.filter((i) => `${i.label} ${i.description} ${i.category} ${i.keywords.join(" ")}`.toLowerCase().includes(q));
  }, [items, q]);

  const countFor = React.useCallback(
    (catId: "all" | ComponentCategory) => (catId === "all" ? filtered.length : filtered.filter((i) => i.category === catId).length),
    [filtered],
  );

  const installedList = React.useMemo(
    () => Object.values(externalComponents ?? {}).sort((a, b) => b.installedAt - a.installedAt),
    [externalComponents],
  );

  const favoriteItems = React.useMemo(
    () => prefs.favorites.map((key) => itemByKey.get(key)).filter((i): i is LibraryItem => !!i),
    [prefs.favorites, itemByKey],
  );
  const recentItems = React.useMemo(
    () => prefs.recents.map((key) => itemByKey.get(key)).filter((i): i is LibraryItem => !!i),
    [prefs.recents, itemByKey],
  );

  const insertItem = React.useCallback(
    (item: LibraryItem) => {
      insertSmart(item.build());
      setPrefs(pushRecent(item.key));
    },
    [],
  );

  const toggleFav = React.useCallback((key: string) => {
    setPrefs(toggleFavorite(key));
  }, []);

  const previewItem = previewKey ? itemByKey.get(previewKey) ?? null : null;
  const previewEntry: CatalogEntry | null = React.useMemo(() => {
    if (!previewItem) return null;
    if (previewItem.kind === "saved") {
      return {
        id: previewItem.key,
        kind: "component",
        category: previewItem.category,
        label: previewItem.label,
        icon: previewItem.icon,
        description: previewItem.description,
        keywords: previewItem.keywords,
      };
    }
    return CATALOG.find((entry) => entry.id === previewItem.key) ?? null;
  }, [previewItem]);

  const renderCard = (item: LibraryItem) => {
    const isFavorite = prefs.favorites.includes(item.key);
    return (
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
        onClick={() => insertItem(item)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            insertItem(item);
          }
        }}
        className={cn(
          "group relative flex h-10 cursor-grab items-center gap-2 rounded-xl border border-foreground/[0.08] bg-[var(--surface-1)]/85 ps-2.5 pe-2 text-start shadow-2xs transition-all active:scale-[0.98] active:cursor-grabbing",
          "hover:border-[var(--primary)]/60 hover:bg-[var(--primary-soft)]/35 hover:text-[var(--primary)] focus-visible:outline-2 focus-visible:outline-[var(--ring)]",
        )}
      >
        <LucideByName
          name={item.icon}
          className="size-3.5 shrink-0 text-[var(--muted-foreground)] transition-colors group-hover:text-[var(--primary)]"
        />
        <span className="min-w-0 flex-1 truncate text-[11.5px] font-medium">{item.label}</span>
        <button
          type="button"
          aria-label={t("studio.preview")}
          title={t("studio.preview")}
          onClick={(e) => {
            e.stopPropagation();
            setPreviewKey(item.key);
          }}
          className="absolute end-7 top-1/2 hidden -translate-y-1/2 rounded-[6px] bg-[var(--surface-1)] p-1 text-[var(--muted-foreground)] hover:bg-[var(--hx-hover)] hover:text-foreground focus:block group-hover:block"
        >
          <Eye className="size-3" />
        </button>
        <button
          type="button"
          aria-label={isFavorite ? t("studio.favoriteRemove") : t("studio.favoriteAdd")}
          title={isFavorite ? t("studio.favoriteRemove") : t("studio.favoriteAdd")}
          onClick={(e) => {
            e.stopPropagation();
            toggleFav(item.key);
          }}
          className="absolute end-[30px] top-1/2 hidden -translate-y-1/2 rounded-[6px] bg-[var(--surface-1)] p-1 hover:bg-[var(--hx-hover)] focus:block group-hover:block"
          style={{ color: isFavorite ? "#f59e0b" : "var(--muted-foreground)" }}
        >
          <Star className={cn("size-3", isFavorite && "fill-current")} />
        </button>
        {item.savedId ? (
          <button
            type="button"
            aria-label={t("studio.field.remove")}
            title={t("studio.field.remove")}
            onClick={(e) => {
              e.stopPropagation();
              void deleteSavedComponent(item.savedId!).then(refreshSaved);
            }}
            className="absolute end-1 top-1/2 hidden -translate-y-1/2 rounded-[6px] bg-[var(--surface-1)] p-1 text-[var(--muted-foreground)] hover:bg-[var(--destructive-soft)] hover:text-[var(--destructive)] focus:block group-hover:block"
          >
            <Trash2 className="size-3" />
          </button>
        ) : null}
      </div>
    );
  };

  const renderSection = (title: string, list: LibraryItem[], icon?: React.ReactNode, emptyHint?: string) => {
    if (!list.length && !emptyHint) return null;
    return (
      <div className="mb-2">
        <div className="flex w-full items-center justify-between rounded-[8px] px-1.5 py-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--muted-foreground)]">
          <span className="flex items-center gap-1.5">
            {icon}
            <span>{title}</span>
          </span>
          {list.length ? (
            <span className="rounded-full bg-[var(--surface-2)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--muted-foreground)]">{list.length}</span>
          ) : null}
        </div>
        {list.length ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(108px,1fr))] gap-1.5 pb-1">{list.map(renderCard)}</div>
        ) : emptyHint ? (
          <p className="px-1.5 py-1 text-[11.5px] leading-snug text-[var(--muted-foreground)]">{emptyHint}</p>
        ) : null}
      </div>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="sticky top-0 z-[1] space-y-2 border-b border-[var(--border)]/60 bg-[var(--surface-1)]/95 p-2 backdrop-blur-sm">
        <div className="flex items-center gap-1.5">
          <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface-2)]/85 px-3 transition-colors focus-within:border-[var(--primary)] focus-within:bg-[var(--surface-1)]">
            <Search className="size-3.5 shrink-0 text-[var(--muted-foreground)]" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("studio.search")}
              aria-label={t("studio.search")}
              className="min-w-0 flex-1 bg-transparent text-[12px] outline-none placeholder:text-[var(--faint)]"
            />
            {query ? (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setQuery("")}
                className="grid size-4 place-items-center rounded-full text-[var(--muted-foreground)] hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            ) : null}
          </label>
          <span className="shrink-0 rounded-full bg-[var(--primary-soft)] px-2 py-1 text-[10.5px] font-semibold tabular-nums text-[var(--primary)]">
            {t("studio.countComponents", { n: items.length })}
          </span>
        </div>

        <div className="flex flex-wrap gap-1" role="group" aria-label="Component categories">
          {(["all", ...LIBRARY_CATEGORIES.map((c) => c.id)] as ("all" | ComponentCategory)[]).map((catId) => {
            const active = activeCat === catId;
            const count = countFor(catId);
            const label = catId === "all" ? t("studio.filterAll") : t(`studio.cat.${catId}`);
            return (
              <button
                key={catId}
                type="button"
                aria-pressed={active}
                onClick={() => setActiveCat(catId)}
                className={cn(
                  "relative rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors",
                  active ? "text-foreground" : "text-[var(--muted-foreground)] hover:bg-[var(--surface-2)]/70 hover:text-foreground",
                  !count && catId !== "all" && "opacity-45",
                )}
              >
                {active ? (
                  <motion.span
                    layoutId="hx-lib-filter-pill"
                    transition={{ type: "spring", stiffness: 460, damping: 34 }}
                    className="absolute inset-0 rounded-full border border-[var(--primary)]/35 bg-[var(--primary-soft)] shadow-2xs"
                  />
                ) : null}
                <span className={cn("relative z-10", active && "font-semibold text-[var(--primary)]")}>
                  {label}
                  {count ? <span className="ms-1 tabular-nums opacity-70">{count}</span> : null}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4 pt-1.5">
        {filtered.length === 0 && !installedList.length ? (
          <p className="px-2 py-6 text-center text-[12px] text-[var(--muted-foreground)]">{t("studio.noResults")}</p>
        ) : null}

        {!q && activeCat === "all" ? (
          <>
            {renderSection(
              t("studio.favorites"),
              favoriteItems,
              <Star className="size-3 text-[#f59e0b]" />,
              favoriteItems.length || !items.length ? undefined : t("studio.noFavorites"),
            )}
            {recentItems.length ? renderSection(t("studio.recent"), recentItems, <History className="size-3" />) : null}
          </>
        ) : null}

        {LIBRARY_CATEGORIES.map((cat) => {
          if (activeCat !== "all" && activeCat !== cat.id) return null;
          const list = filtered.filter((i) => i.category === cat.id);
          if (!list.length && !(cat.id === "custom" && !q)) return null;
          const isCollapsed = collapsed.has(cat.id) && !q && activeCat === "all";
          return (
            <div key={cat.id} className="mb-2">
              <button
                type="button"
                aria-expanded={!isCollapsed}
                onClick={() =>
                  setCollapsed((prev) => {
                    const next = new Set(prev);
                    if (next.has(cat.id)) next.delete(cat.id);
                    else next.add(cat.id);
                    return next;
                  })
                }
                className="flex w-full items-center justify-between rounded-[8px] px-1.5 py-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--muted-foreground)] transition-colors hover:text-foreground"
              >
                <span>{t(`studio.cat.${cat.id}`)}</span>
                <span className="flex items-center gap-1.5">
                  <span className="rounded-full bg-[var(--surface-2)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--muted-foreground)]">
                    {list.length}
                  </span>
                  {activeCat === "all" ? <ChevronDown className={cn("size-3.5 transition-transform duration-200", isCollapsed && "-rotate-90 rtl:rotate-90")} /> : null}
                </span>
              </button>
              <AnimatePresence initial={false}>
                {!isCollapsed ? (
                  <motion.div
                    key="cat-body"
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: "auto", opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                    className="overflow-hidden"
                  >
                    {cat.id === "custom" && !saved.length && !q ? <p className="px-1.5 py-1 text-[11.5px] leading-snug text-[var(--muted-foreground)]">{t("studio.savedEmpty")}</p> : null}
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(108px,1fr))] gap-1.5 pb-1">{list.map(renderCard)}</div>
                  </motion.div>
                ) : null}
              </AnimatePresence>
            </div>
          );
        })}

        {installedList.length ? (
          <div className="mb-2 space-y-1.5">
            <div className="flex items-center gap-1.5 px-1.5 py-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--muted-foreground)]">
              <PackageCheck className="size-3 text-[var(--success)]" />
              <span>{t("studio.installed")}</span>
              <span className="rounded-full bg-[var(--surface-2)] px-1.5 py-0.5 text-[10px] tabular-nums">{installedList.length}</span>
            </div>
            {installedList.map((asset) => (
              <div
                key={asset.id}
                className="group flex items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-1)] px-2.5 py-1.5 text-[11.5px]"
              >
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  <Clock className="size-3 shrink-0 text-[var(--muted-foreground)]" />
                  <span className="truncate font-medium text-foreground">{asset.name}</span>
                  <span className="shrink-0 rounded-full bg-[var(--surface-2)] px-1.5 py-0.5 text-[9.5px] text-[var(--muted-foreground)]">
                    {assetSourceBadge(asset.source)}
                  </span>
                </div>
                <button
                  type="button"
                  aria-label={`${t("studio.removeInstalled")}: ${asset.name}`}
                  title={t("studio.removeInstalled")}
                  onClick={() => commit((d) => removeExternalComponent(d, asset.id))}
                  className="grid size-6 shrink-0 place-items-center rounded-lg text-[var(--muted-foreground)] hover:bg-[var(--destructive-soft)] hover:text-[var(--destructive)]"
                >
                  <Trash2 className="size-3.5" />
                </button>
              </div>
            ))}
          </div>
        ) : null}
      </div>

      <LibraryPreviewModal
        entry={previewEntry}
        spec={previewItem ? previewItem.build() : null}
        favorite={!!previewItem && prefs.favorites.includes(previewItem.key)}
        onToggleFavorite={() => previewItem && toggleFav(previewItem.key)}
        onInsert={() => {
          if (!previewItem) return;
          insertItem(previewItem);
          setPreviewKey(null);
        }}
        onDeleteSaved={
          previewItem?.savedId
            ? () => {
                void deleteSavedComponent(previewItem.savedId!).then(() => {
                  refreshSaved();
                  setPreviewKey(null);
                });
              }
            : undefined
        }
        onClose={() => setPreviewKey(null)}
      />
    </div>
  );
}
