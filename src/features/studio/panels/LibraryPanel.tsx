import { AnimatePresence, motion } from "framer-motion";
import {
  Activity,
  AlertCircle,
  Blocks,
  Box,
  CheckCircle2,
  ChevronDown,
  Eye,
  FileCode2,
  Loader2,
  PackageCheck,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  WifiOff,
  X,
} from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { GlassButton } from "@/components/ui/glass-button";
import { cn } from "@/lib/utils";
import { DRAG_MIME, setDragPayload } from "../canvas/dnd";
import { withDefaults } from "../engine/document";
import { canAccept, COMPONENTS, LIBRARY_CATEGORIES, TEMPLATES, type ComponentCategory } from "../engine/registry";
import type { ImportedComponentAsset, NodeSpec } from "../engine/types";
import { useStudioT } from "../i18n";
import { deleteSavedComponent, listSavedComponents, type SavedComponentRow } from "../state/persistence";
import { useStudioStore } from "../state/store";
import {
  fetchTwentyFirstLogos,
  fetchTwentyFirstStatus,
  OPEN_SOURCE_COMMUNITY_ITEMS,
  parseManualImport,
  runTwentyFirstDiagnostics,
  searchTwentyFirstCatalog,
  TWENTYFIRST_CATEGORIES,
  type ComponentSourceFilter,
  type TwentyFirstCatalogItem,
  type TwentyFirstLogoItem,
  type TwentyFirstStatus,
} from "../twentyfirst/client";
import { NATIVE_CATEGORIES, searchNativeCatalog, type NativeComponentDefinition } from "../twentyfirst/nativeCatalog";
import { LIBRARY_ICONS } from "./libraryIcons";
import { TwentyFirstPreviewModal, type PreviewTarget } from "./TwentyFirstPreviewModal";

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

function build21stNodeSpec(asset: ImportedComponentAsset): NodeSpec {
  const defaultProps: Record<string, unknown> = {};
  for (const p of asset.propSchema) {
    if (p.defaultValue !== undefined) defaultProps[p.key] = p.defaultValue;
  }
  return withDefaults({
    type: "component-21st",
    name: asset.name,
    props: {
      assetId: asset.id,
      variantName: asset.variants?.[0] ?? "",
      themeMode: "auto",
      componentProps: defaultProps,
    },
  });
}

function assetSourceBadge(source: ImportedComponentAsset["source"]): string {
  switch (source) {
    case "harnex-native":
      return "Harnex Native";
    case "shadcn-url":
      return "Open Source";
    case "manual":
      return "Manual TSX";
    case "svgl":
      return "SVGL";
    default:
      return "21st.dev";
  }
}

export function LibraryPanel() {
  const t = useStudioT();
  const [sourceTab, setSourceTab] = React.useState<"studio" | "library">("studio");
  const [query, setQuery] = React.useState("");
  const [activeCat, setActiveCat] = React.useState<"all" | ComponentCategory>("all");
  const [collapsed, setCollapsed] = React.useState<Set<string>>(() => new Set());
  const [saved, refreshSaved] = useSavedComponents();

  const externalComponents = useStudioStore((s) => s.doc.externalComponents);
  const insert21stInstance = useStudioStore((s) => s.insert21stInstance);
  const commit = useStudioStore((s) => s.commit);

  // Unified Library state (Harnex Native + 21st.dev + Open Source)
  const [libQuery, setLibQuery] = React.useState("");
  const [libSource, setLibSource] = React.useState<ComponentSourceFilter>("all");
  const [libCat, setLibCat] = React.useState<string>("all");
  const [tfLimit, setTfLimit] = React.useState(12);
  const [tfItems, setTfItems] = React.useState<TwentyFirstCatalogItem[]>([]);
  const [tfLogos, setTfLogos] = React.useState<TwentyFirstLogoItem[]>([]);
  const [tfLoading, setTfLoading] = React.useState(false);
  const [tfError, setTfError] = React.useState<string | null>(null);
  const [tfStatus, setTfStatus] = React.useState<TwentyFirstStatus | null>(null);
  const [diagRunning, setDiagRunning] = React.useState(false);
  const [previewTarget, setPreviewTarget] = React.useState<PreviewTarget | null>(null);
  const [manualOpen, setManualOpen] = React.useState(false);
  const [manualInput, setManualInput] = React.useState("");
  const [manualName, setManualName] = React.useState("");
  const [manualErr, setManualErr] = React.useState<string | null>(null);

  const installedList = React.useMemo(
    () => Object.values(externalComponents ?? {}).sort((a, b) => b.installedAt - a.installedAt),
    [externalComponents],
  );

  // Native components are always synchronously available offline & zero-key!
  const nativeMatches = React.useMemo<NativeComponentDefinition[]>(() => {
    if (libSource === "21st.dev" || libSource === "open-source" || libCat === "logos") return [];
    return searchNativeCatalog({ query: libQuery, category: libCat });
  }, [libQuery, libCat, libSource]);

  // Curated open-source registry components (zero-key)
  const openSourceMatches = React.useMemo<TwentyFirstCatalogItem[]>(() => {
    if (libSource === "native" || libSource === "21st.dev" || libCat === "logos") return [];
    const q = libQuery.trim().toLowerCase();
    return OPEN_SOURCE_COMMUNITY_ITEMS.filter((item) => {
      if (libCat !== "all" && item.category !== libCat) return false;
      if (!q) return true;
      return `${item.name} ${item.description} ${item.tags.join(" ")}`.toLowerCase().includes(q);
    });
  }, [libQuery, libCat, libSource]);

  const loadExternalCatalog = React.useCallback(async () => {
    setTfError(null);

    if (libCat === "logos") {
      setTfLoading(true);
      try {
        const logos = await fetchTwentyFirstLogos(libQuery);
        setTfLogos(logos);
        setTfItems([]);
      } catch (err) {
        setTfError(err instanceof Error ? err.message : "Failed to load SVGL logos.");
      } finally {
        setTfLoading(false);
      }
      return;
    }

    if (libSource === "native" || libSource === "open-source") {
      setTfItems([]);
      setTfLogos([]);
      setTfLoading(false);
      return;
    }

    setTfLoading(true);
    try {
      const status = await fetchTwentyFirstStatus(false);
      setTfStatus(status);
      if (!status.configured) {
        setTfItems([]);
        setTfLogos([]);
        return;
      }
      const catDef = TWENTYFIRST_CATEGORIES.find((c) => c.id === libCat);
      const searchTerms = [libQuery.trim(), catDef?.query ?? ""].filter(Boolean).join(" ");
      const res = await searchTwentyFirstCatalog({
        query: searchTerms || "hero",
        category: libCat,
        limit: tfLimit,
      });
      setTfItems(res.results);
      setTfLogos([]);
    } catch (err) {
      setTfItems([]);
      setTfError(err instanceof Error ? err.message : "Failed to query centralized 21st.dev catalog.");
    } finally {
      setTfLoading(false);
    }
  }, [libCat, libQuery, libSource, tfLimit]);

  React.useEffect(() => {
    if (sourceTab !== "library") return;
    const id = window.setTimeout(() => {
      void loadExternalCatalog();
    }, 220);
    return () => window.clearTimeout(id);
  }, [sourceTab, loadExternalCatalog]);

  const handleRunDiagnostics = async () => {
    setDiagRunning(true);
    try {
      const diag = await runTwentyFirstDiagnostics(true);
      setTfStatus(diag);
      if (diag.status === "connected") {
        toast.success(`21st.dev connected${diag.latencyMs ? ` (${diag.latencyMs}ms)` : ""}`);
        void loadExternalCatalog();
      } else {
        toast.error(diag.message || "21st.dev connection check failed.");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not run diagnostics.");
    } finally {
      setDiagRunning(false);
    }
  };

  const items = React.useMemo<LibraryItem[]>(() => {
    const base: LibraryItem[] = Object.values(COMPONENTS)
      .filter((d) => d.type !== "page" && d.type !== "component-21st")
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
    const imported: LibraryItem[] = installedList.map((asset) => ({
      key: `x21:${asset.id}`,
      label: asset.name,
      description: `${assetSourceBadge(asset.source)} · ${asset.author || "studio"}`,
      icon: "Blocks",
      category: "custom",
      build: () => build21stNodeSpec(asset),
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
    return [...base, ...templates, ...imported, ...custom];
  }, [saved, installedList]);

  const q = query.trim().toLowerCase();
  const filtered = q
    ? items.filter((i) => `${i.label} ${i.description} ${i.category}`.toLowerCase().includes(q))
    : items;

  const visibleCats = activeCat === "all" || q ? LIBRARY_CATEGORIES : LIBRARY_CATEGORIES.filter((c) => c.id === activeCat);

  const filterChips: { id: "all" | ComponentCategory; label: string }[] = [
    { id: "all", label: `All (${items.length})` },
    ...LIBRARY_CATEGORIES.map((c) => ({ id: c.id, label: t(`studio.cat.${c.id}`) })),
  ];

  const handleManualSubmit = () => {
    setManualErr(null);
    const trimmed = manualInput.trim();
    if (!trimmed) {
      setManualErr("Paste a registry URL, shadcn registry JSON, or React TSX component code.");
      return;
    }
    try {
      const parsed = parseManualImport({
        name: manualName.trim() || undefined,
        codeOrJson: trimmed,
      });
      setManualOpen(false);
      setManualInput("");
      setManualName("");
      if (parsed.mode === "registry-url") {
        const slug = parsed.slug || parsed.registryUrl.split("/").pop() || "component";
        setPreviewTarget({
          catalogItem: {
            id: parsed.registryUrl,
            name: manualName.trim() || slug,
            description: "External registry component",
            author: parsed.author || "registry",
            slug,
            url: parsed.registryUrl,
            registryUrl: parsed.registryUrl,
            type: "component",
            category: "other",
            tags: [],
            price: 0,
            isPaid: false,
            sourceLabel: parsed.registryUrl.includes("21st.dev") ? "21st.dev" : "Open Source",
          },
        });
      } else {
        setPreviewTarget({ existingAsset: parsed.asset });
      }
    } catch (err) {
      setManualErr(err instanceof Error ? err.message : "Could not parse valid React TSX or shadcn Registry JSON.");
    }
  };

  const activeCategoryChips =
    libSource === "native"
      ? NATIVE_CATEGORIES
      : TWENTYFIRST_CATEGORIES.map((c) => ({ id: c.id, label: c.label }));

  const diagTone =
    tfStatus?.status === "connected"
      ? "border-[var(--success)]/35 bg-[var(--success)]/10 text-[var(--success)]"
      : tfStatus?.status === "invalid_credentials" || tfStatus?.status === "rate_limited"
        ? "border-[var(--destructive)]/35 bg-[var(--destructive-soft)] text-[var(--destructive)]"
        : "border-[var(--border)] bg-[var(--surface-2)]/80 text-[var(--muted-foreground)]";

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Top Library Switcher */}
      <div className="flex items-center gap-1 border-b border-[var(--border)]/60 bg-[var(--surface-1)] px-2 py-1.5">
        <button
          type="button"
          onClick={() => setSourceTab("studio")}
          className={cn(
            "flex-1 rounded-full px-2.5 py-1 text-[11.5px] font-medium transition-colors",
            sourceTab === "studio"
              ? "bg-[var(--primary-soft)] font-semibold text-[var(--primary)]"
              : "text-[var(--muted-foreground)] hover:bg-[var(--hx-hover)] hover:text-foreground",
          )}
        >
          Studio ({items.length})
        </button>
        <button
          type="button"
          onClick={() => setSourceTab("library")}
          className={cn(
            "flex flex-1 items-center justify-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-medium transition-colors",
            sourceTab === "library"
              ? "bg-[var(--primary-soft)] font-semibold text-[var(--primary)]"
              : "text-[var(--muted-foreground)] hover:bg-[var(--hx-hover)] hover:text-foreground",
          )}
        >
          <Blocks className="size-3.5" />
          <span>Component Library</span>
        </button>
      </div>

      {sourceTab === "studio" ? (
        <>
          <div className="sticky top-0 z-[1] space-y-2 border-b border-[var(--border)]/60 bg-[var(--surface-1)]/95 p-2 backdrop-blur-sm">
            <label className="flex h-8 items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface-2)]/85 px-3 transition-colors focus-within:border-[var(--primary)] focus-within:bg-[var(--surface-1)]">
              <Search className="size-3.5 text-[var(--muted-foreground)]" />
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

            <div className="flex flex-wrap gap-1" role="group" aria-label="Component categories">
              {filterChips.map((chip) => {
                const active = activeCat === chip.id;
                return (
                  <button
                    key={chip.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setActiveCat(chip.id)}
                    className={cn(
                      "relative rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors",
                      active
                        ? "text-foreground"
                        : "text-[var(--muted-foreground)] hover:bg-[var(--surface-2)]/70 hover:text-foreground",
                    )}
                  >
                    {active ? (
                      <motion.span
                        layoutId="hx-lib-filter-pill"
                        transition={{ type: "spring", stiffness: 460, damping: 34 }}
                        className="absolute inset-0 rounded-full border border-[var(--primary)]/35 bg-[var(--primary-soft)] shadow-2xs"
                      />
                    ) : null}
                    <span className={cn("relative z-10", active && "font-semibold text-[var(--primary)]")}>{chip.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="px-2 pb-4 pt-1.5">
            {filtered.length === 0 ? <p className="px-2 py-6 text-center text-[12px] text-[var(--muted-foreground)]">{t("studio.noResults")}</p> : null}
            {visibleCats.map((cat) => {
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
                      {activeCat === "all" ? (
                        <ChevronDown className={cn("size-3.5 transition-transform duration-200", isCollapsed && "-rotate-90 rtl:rotate-90")} />
                      ) : null}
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
                        {cat.id === "custom" && !saved.length && !installedList.length && !q ? (
                          <p className="px-1.5 py-1 text-[11.5px] leading-snug text-[var(--muted-foreground)]">{t("studio.savedEmpty")}</p>
                        ) : null}
                        <div className="grid grid-cols-[repeat(auto-fill,minmax(108px,1fr))] gap-1.5 pb-1">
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
                                "group relative flex h-10 cursor-grab items-center gap-2 rounded-xl border border-foreground/[0.08] bg-[var(--surface-1)]/85 ps-2.5 pe-2 text-start shadow-2xs transition-all active:scale-[0.98] active:cursor-grabbing",
                                "hover:border-[var(--primary)]/60 hover:bg-[var(--primary-soft)]/35 hover:text-[var(--primary)] focus-visible:outline-2 focus-visible:outline-[var(--ring)]",
                              )}
                            >
                              <LucideByName
                                name={item.icon}
                                className="size-3.5 shrink-0 text-[var(--muted-foreground)] transition-colors group-hover:text-[var(--primary)]"
                              />
                              <span className="min-w-0 flex-1 truncate text-[11.5px] font-medium">{item.label}</span>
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
                          ))}
                        </div>
                      </motion.div>
                    ) : null}
                  </AnimatePresence>
                </div>
              );
            })}
          </div>
        </>
      ) : (
        /* Unified Component Library (Harnex Native + 21st.dev + Open Source, Zero User API Keys) */
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="sticky top-0 z-[1] space-y-2 border-b border-[var(--border)]/60 bg-[var(--surface-1)]/95 p-2 backdrop-blur-sm">
            {/* Key-free Search & Manual Import Row */}
            <div className="flex items-center gap-1.5">
              <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface-2)]/85 px-3 transition-colors focus-within:border-[var(--primary)] focus-within:bg-[var(--surface-1)]">
                <Search className="size-3.5 shrink-0 text-[var(--muted-foreground)]" />
                <input
                  value={libQuery}
                  onChange={(e) => {
                    setTfLimit(12);
                    setLibQuery(e.target.value);
                  }}
                  placeholder="Search native, 21st.dev & open-source…"
                  aria-label="Search component library"
                  className="min-w-0 flex-1 bg-transparent text-[12px] outline-none placeholder:text-[var(--faint)]"
                />
                {libQuery ? (
                  <button
                    type="button"
                    aria-label="Clear library search"
                    onClick={() => setLibQuery("")}
                    className="grid size-4 place-items-center rounded-full text-[var(--muted-foreground)] hover:text-foreground"
                  >
                    <X className="size-3" />
                  </button>
                ) : null}
              </label>
              <button
                type="button"
                onClick={() => setManualOpen(true)}
                title="Import Registry URL or React TSX"
                aria-label="Import Registry or TSX"
                className="grid size-8 shrink-0 place-items-center rounded-full border border-[var(--border)] bg-[var(--surface-2)] text-[var(--muted-foreground)] hover:border-[var(--primary)] hover:text-[var(--primary)]"
              >
                <FileCode2 className="size-3.5" />
              </button>
            </div>

            {/* Source Filter Pills */}
            <div className="flex flex-wrap gap-1" role="group" aria-label="Component sources">
              {(
                [
                  ["all", "All"],
                  ["native", "Harnex Native"],
                  ["21st.dev", "21st.dev"],
                  ["open-source", "Open Source"],
                ] as const
              ).map(([srcKey, srcLabel]) => {
                const active = libSource === srcKey;
                return (
                  <button
                    key={srcKey}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setLibSource(srcKey);
                      setTfLimit(12);
                    }}
                    className={cn(
                      "rounded-full px-2.5 py-0.5 text-[10.5px] font-medium transition-colors",
                      active
                        ? "border border-[var(--primary)]/40 bg-[var(--primary-soft)] font-semibold text-[var(--primary)]"
                        : "bg-[var(--surface-2)]/70 text-[var(--muted-foreground)] hover:text-foreground",
                    )}
                  >
                    {srcLabel}
                  </button>
                );
              })}
            </div>

            {/* Centralized Server 21st.dev Connection Diagnostics Bar */}
            {libSource === "all" || libSource === "21st.dev" ? (
              <div className={cn("flex items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-[10.5px]", diagTone)}>
                <div className="flex min-w-0 items-center gap-1.5">
                  {tfStatus?.status === "connected" ? (
                    <CheckCircle2 className="size-3.5 shrink-0" />
                  ) : tfStatus?.status === "not_configured" ? (
                    <WifiOff className="size-3.5 shrink-0" />
                  ) : (
                    <Activity className="size-3.5 shrink-0" />
                  )}
                  <span className="truncate font-medium">
                    {tfStatus?.status === "connected"
                      ? `21st.dev MCP Connected${tfStatus.latencyMs ? ` (${tfStatus.latencyMs}ms)` : ""}`
                      : tfStatus?.status === "invalid_credentials"
                        ? "21st.dev Invalid Server Credentials"
                        : tfStatus?.status === "rate_limited"
                          ? "21st.dev Rate Limited"
                          : tfStatus?.status === "network_error"
                            ? "21st.dev Network Error"
                            : tfStatus?.status === "service_unavailable"
                              ? "21st.dev Service Unavailable"
                              : tfStatus?.configured
                                ? "21st.dev Server Ready"
                                : "21st.dev Offline · Native Ready"}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={diagRunning}
                  onClick={() => void handleRunDiagnostics()}
                  aria-label="Test 21st.dev connection"
                  className="inline-flex shrink-0 items-center gap-1 rounded-full border border-current/25 bg-[var(--surface-1)]/80 px-2 py-0.5 text-[10px] font-semibold text-foreground hover:border-[var(--primary)]"
                >
                  {diagRunning ? <Loader2 className="size-2.5 animate-spin" /> : <RefreshCw className="size-2.5" />}
                  <span>Check</span>
                </button>
              </div>
            ) : null}

            {/* Category Filter Chips */}
            <div className="hx-scroll flex max-h-[84px] flex-wrap gap-1 overflow-y-auto pe-0.5" role="group" aria-label="Library categories">
              {activeCategoryChips.map((c) => {
                const active = libCat === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setTfLimit(12);
                      setLibCat(c.id);
                    }}
                    className={cn(
                      "rounded-full px-2 py-0.5 text-[10.5px] font-medium transition-colors",
                      active
                        ? "border border-[var(--primary)]/40 bg-[var(--primary-soft)] font-semibold text-[var(--primary)]"
                        : "text-[var(--muted-foreground)] hover:bg-[var(--surface-2)] hover:text-foreground",
                    )}
                  >
                    {c.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-3 px-2 pb-4 pt-2">
            {/* Installed in Project */}
            {installedList.length > 0 ? (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between px-1 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[var(--muted-foreground)]">
                  <span className="flex items-center gap-1">
                    <PackageCheck className="size-3 text-[var(--success)]" />
                    Installed in Project ({installedList.length})
                  </span>
                </div>
                <div className="space-y-1">
                  {installedList.map((asset) => (
                    <div
                      key={asset.id}
                      draggable
                      onDragStart={(e) => {
                        const spec = build21stNodeSpec(asset);
                        setDragPayload({ kind: "spec", spec, label: asset.name });
                        e.dataTransfer.effectAllowed = "copy";
                        e.dataTransfer.setData(DRAG_MIME, asset.id);
                      }}
                      onDragEnd={() => setDragPayload(null)}
                      className="group flex items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-1)] px-2.5 py-1.5 text-[11.5px] transition-colors hover:border-[var(--primary)]/50"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          insert21stInstance(asset.id);
                          toast.success(`Inserted ${asset.name}`);
                        }}
                        className="min-w-0 flex-1 text-start"
                      >
                        <div className="flex items-center gap-1.5">
                          <span className="truncate font-medium text-foreground">{asset.name}</span>
                          <span className="shrink-0 rounded-full bg-[var(--surface-2)] px-1.5 py-0.5 text-[9.5px] text-[var(--muted-foreground)]">
                            {assetSourceBadge(asset.source)}
                          </span>
                        </div>
                        <div className="truncate text-[10px] text-[var(--muted-foreground)]">
                          Click to insert or drag onto canvas
                        </div>
                      </button>
                      <button
                        type="button"
                        aria-label={`Inspect ${asset.name}`}
                        onClick={() => setPreviewTarget({ existingAsset: asset })}
                        className="grid size-6 place-items-center rounded-lg text-[var(--muted-foreground)] hover:bg-[var(--hx-hover)] hover:text-foreground"
                      >
                        <Eye className="size-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${asset.name}`}
                        onClick={() =>
                          commit((d) => {
                            const next = { ...d.externalComponents };
                            delete next[asset.id];
                            return { ...d, externalComponents: next };
                          })
                        }
                        className="grid size-6 place-items-center rounded-lg text-[var(--muted-foreground)] hover:bg-[var(--destructive-soft)] hover:text-[var(--destructive)]"
                      >
                        <Trash2 className="size-3" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {/* Harnex Native Component Library (Always available, zero keys, offline-ready) */}
            {nativeMatches.length > 0 ? (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between px-1 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[var(--muted-foreground)]">
                  <span className="flex items-center gap-1">
                    <Sparkles className="size-3 text-[var(--primary)]" />
                    Harnex Native ({nativeMatches.length})
                  </span>
                  <span className="text-[10px] font-normal normal-case">Zero keys · Offline ready</span>
                </div>
                <div className="space-y-1.5">
                  {nativeMatches.map((def) => (
                    <div
                      key={def.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => setPreviewTarget({ nativeDef: def })}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setPreviewTarget({ nativeDef: def });
                        }
                      }}
                      className="group cursor-pointer rounded-xl border border-[var(--border)] bg-[var(--surface-1)] p-2.5 transition-all hover:border-[var(--primary)]/60 hover:shadow-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate text-[12px] font-semibold text-foreground group-hover:text-[var(--primary)]">
                            {def.name}
                          </div>
                          <div className="text-[10.5px] text-[var(--muted-foreground)]">{def.categoryLabel}</div>
                        </div>
                        <span className="shrink-0 rounded-full border border-[var(--primary)]/30 bg-[var(--primary-soft)] px-1.5 py-0.5 text-[9.5px] font-semibold text-[var(--primary)]">
                          Harnex Native
                        </span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-[var(--muted-foreground)]">
                        {def.description}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {/* Open Source Community Registries */}
            {openSourceMatches.length > 0 ? (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between px-1 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[var(--muted-foreground)]">
                  <span>Open Source Registries ({openSourceMatches.length})</span>
                </div>
                <div className="space-y-1.5">
                  {openSourceMatches.map((item) => (
                    <div
                      key={item.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => setPreviewTarget({ catalogItem: item })}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setPreviewTarget({ catalogItem: item });
                        }
                      }}
                      className="group cursor-pointer rounded-xl border border-[var(--border)] bg-[var(--surface-1)] p-2.5 transition-all hover:border-[var(--primary)]/60 hover:shadow-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate text-[12px] font-semibold text-foreground group-hover:text-[var(--primary)]">
                            {item.name}
                          </div>
                          <div className="truncate text-[10.5px] text-[var(--muted-foreground)]">@{item.author}</div>
                        </div>
                        <span className="shrink-0 rounded-full bg-[var(--surface-2)] px-1.5 py-0.5 text-[9.5px] font-semibold text-[var(--muted-foreground)]">
                          Open Source
                        </span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-[var(--muted-foreground)]">
                        {item.description}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {/* SVGL Logos */}
            {libCat === "logos" ? (
              tfLoading && tfLogos.length === 0 ? (
                <div className="space-y-2 py-2">
                  {Array.from({ length: 3 }).map((_, i) => (
                    <div key={i} className="h-16 animate-pulse rounded-xl border border-[var(--border)] bg-[var(--surface-2)]/70" />
                  ))}
                </div>
              ) : tfError ? (
                <div className="space-y-2 rounded-xl border border-[var(--destructive)]/30 bg-[var(--destructive-soft)] p-3 text-center text-[11.5px]">
                  <AlertCircle className="mx-auto size-5 text-[var(--destructive)]" />
                  <p className="font-medium text-[var(--destructive)]">{tfError}</p>
                  <button
                    type="button"
                    onClick={() => void loadExternalCatalog()}
                    className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-1)] px-3 py-1 text-[11px] font-medium text-foreground shadow-2xs"
                  >
                    <RefreshCw className="size-3" /> Retry
                  </button>
                </div>
              ) : tfLogos.length === 0 ? (
                <p className="py-6 text-center text-[12px] text-[var(--muted-foreground)]">No SVGL logos matched your search.</p>
              ) : (
                <div className="grid grid-cols-2 gap-1.5">
                  {tfLogos.slice(0, 24).map((logo) => (
                    <button
                      key={`${logo.id}-${logo.title}`}
                      type="button"
                      onClick={() => {
                        const url = typeof logo.route === "string" ? logo.route : logo.route?.light || logo.route?.dark;
                        if (!url) return;
                        insertSmart(
                          withDefaults({
                            type: "image",
                            name: `${logo.title} Logo`,
                            props: { src: url, alt: logo.title, fit: "contain" },
                            styles: { base: { default: { width: "96px", height: "48px" } } },
                          }),
                        );
                        toast.success(`Inserted ${logo.title} logo`);
                      }}
                      className="flex flex-col items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-1)] p-2.5 text-center transition-colors hover:border-[var(--primary)]/50 hover:bg-[var(--primary-soft)]/30"
                    >
                      <span className="w-full truncate text-[11.5px] font-medium text-foreground">{logo.title}</span>
                      <span className="text-[10px] text-[var(--muted-foreground)]">SVGL · {logo.category || "Logo"}</span>
                    </button>
                  ))}
                </div>
              )
            ) : null}

            {/* Centralized Server-Side 21st.dev Results */}
            {(libSource === "all" || libSource === "21st.dev") && libCat !== "logos" ? (
              <div className="space-y-1.5">
                {tfLoading && tfItems.length === 0 ? (
                  <div className="space-y-2 py-1">
                    {Array.from({ length: 3 }).map((_, i) => (
                      <div key={i} className="h-20 animate-pulse rounded-xl border border-[var(--border)] bg-[var(--surface-2)]/70" />
                    ))}
                  </div>
                ) : tfError ? (
                  <div className="space-y-2 rounded-xl border border-[var(--destructive)]/30 bg-[var(--destructive-soft)] p-3 text-center text-[11.5px]">
                    <AlertCircle className="mx-auto size-5 text-[var(--destructive)]" />
                    <p className="font-medium text-[var(--destructive)]">{tfError}</p>
                    <p className="text-[10.5px] text-[var(--muted-foreground)]">
                      Harnex Native and Open Source components remain available above.
                    </p>
                    <div className="flex justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => void loadExternalCatalog()}
                        className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-1)] px-3 py-1 text-[11px] font-medium text-foreground shadow-2xs"
                      >
                        <RefreshCw className="size-3" /> Retry
                      </button>
                      <button
                        type="button"
                        onClick={() => setManualOpen(true)}
                        className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface-1)] px-3 py-1 text-[11px] font-medium text-foreground"
                      >
                        <FileCode2 className="size-3" /> Import TSX / URL
                      </button>
                    </div>
                  </div>
                ) : tfItems.length > 0 ? (
                  <>
                    <div className="flex items-center justify-between px-1 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[var(--muted-foreground)]">
                      <span>21st.dev Community ({tfItems.length})</span>
                    </div>
                    <div className="space-y-2">
                      {tfItems.map((item) => (
                        <div
                          key={item.id}
                          role="button"
                          tabIndex={0}
                          onClick={() => setPreviewTarget({ catalogItem: item })}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              setPreviewTarget({ catalogItem: item });
                            }
                          }}
                          className="group cursor-pointer overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface-1)] transition-all hover:border-[var(--primary)]/60 hover:shadow-xs"
                        >
                          {item.previewImage ? (
                            <div className="relative aspect-[16/9] w-full overflow-hidden bg-[var(--surface-2)]">
                              <img
                                src={item.previewImage}
                                alt={item.name}
                                loading="lazy"
                                className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                              />
                            </div>
                          ) : null}
                          <div className="space-y-1 p-2.5">
                            <div className="flex items-start justify-between gap-1.5">
                              <div className="min-w-0">
                                <div className="truncate text-[12px] font-semibold text-foreground group-hover:text-[var(--primary)]">
                                  {item.name}
                                </div>
                                {item.author ? (
                                  <div className="truncate text-[10.5px] text-[var(--muted-foreground)]">@{item.author}</div>
                                ) : null}
                              </div>
                              <span className="shrink-0 rounded-full bg-[var(--surface-2)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--muted-foreground)]">
                                21st.dev
                              </span>
                            </div>
                            {item.description ? (
                              <p className="line-clamp-2 text-[11px] leading-snug text-[var(--muted-foreground)]">
                                {item.description}
                              </p>
                            ) : null}
                          </div>
                        </div>
                      ))}

                      {tfItems.length >= tfLimit && tfLimit < 40 ? (
                        <button
                          type="button"
                          disabled={tfLoading}
                          onClick={() => setTfLimit((l) => Math.min(40, l + 12))}
                          className="flex w-full items-center justify-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-1)] py-1.5 text-[11.5px] font-medium text-foreground transition-colors hover:border-[var(--primary)]"
                        >
                          {tfLoading ? <Loader2 className="size-3.5 animate-spin" /> : null}
                          <span>Load more</span>
                        </button>
                      ) : null}
                    </div>
                  </>
                ) : libSource === "21st.dev" ? (
                  <div className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--surface-2)]/50 p-3 text-center text-[11.5px] text-[var(--muted-foreground)]">
                    <p>
                      {tfStatus && !tfStatus.configured
                        ? "21st.dev server key is not configured. Switch to Harnex Native or Open Source, or import a public registry URL."
                        : "No matching 21st.dev components found."}
                    </p>
                    <button
                      type="button"
                      onClick={() => setManualOpen(true)}
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface-1)] px-3 py-1 text-[11px] font-medium text-foreground hover:border-[var(--primary)]"
                    >
                      <Plus className="size-3" /> Import Registry URL or TSX
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Empty state when all selected filters yield nothing */}
            {nativeMatches.length === 0 &&
            openSourceMatches.length === 0 &&
            tfItems.length === 0 &&
            tfLogos.length === 0 &&
            !tfLoading &&
            !tfError &&
            libSource !== "21st.dev" ? (
              <div className="space-y-2 py-6 text-center text-[12px] text-[var(--muted-foreground)]">
                <p>No matching components found.</p>
                <button
                  type="button"
                  onClick={() => setManualOpen(true)}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] px-3 py-1 text-[11px] font-medium text-foreground hover:border-[var(--primary)]"
                >
                  <Plus className="size-3" /> Import Registry URL or TSX
                </button>
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* Live Preview & Insert Component Modal */}
      <TwentyFirstPreviewModal target={previewTarget} onClose={() => setPreviewTarget(null)} />

      {/* Manual Registry / TSX Import Dialog */}
      <Dialog open={manualOpen} onOpenChange={setManualOpen}>
        <DialogContent className="hx-theme max-w-lg space-y-3 p-5" aria-describedby={undefined}>
          <DialogTitle className="text-[15px] font-semibold">Import Registry URL or React TSX</DialogTitle>
          <p className="text-[12px] text-[var(--muted-foreground)]">
            Paste a public <code className="rounded bg-[var(--surface-2)] px-1">https://…/r/…</code> URL, shadcn Registry JSON, or React TSX component code.
          </p>
          <input
            value={manualName}
            onChange={(e) => setManualName(e.target.value)}
            placeholder="Optional component name (e.g. SpotlightCard)"
            className="h-8 w-full rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3 text-[12px] outline-none focus:border-[var(--primary)]"
          />
          <textarea
            value={manualInput}
            onChange={(e) => setManualInput(e.target.value)}
            rows={8}
            placeholder="https://21st.dev/r/...  OR  https://ui.shadcn.com/r/...  OR  paste TSX / Registry JSON"
            className="hx-scroll w-full rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-3 font-mono text-[11.5px] outline-none focus:border-[var(--primary)]"
          />
          {manualErr ? <p className="text-[11.5px] text-[var(--destructive)]">{manualErr}</p> : null}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setManualOpen(false)}
              className="rounded-full px-3.5 py-1.5 text-[12px] text-[var(--muted-foreground)] hover:bg-[var(--hx-hover)]"
            >
              Cancel
            </button>
            <GlassButton variant="pill" size="sm" active onClick={handleManualSubmit}>
              Preview &amp; Analyze
            </GlassButton>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
