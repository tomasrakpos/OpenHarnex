// Universal icon picker: search across the lazy-loaded registry sets
// (Lucide, Tabler, Phosphor, Heroicons, Remix, Iconoir, Radix, Carbon, Fluent,
// Material Design Icons, Bootstrap Icons) + brand marks (Simple Icons, kept
// separate) + user-uploaded custom SVGs. Recents/favorites persist locally.
// Everything is bundled locally — no remote API, safe offline.

import * as React from "react";
import { Loader2, Search, Star, Trash2, Upload } from "lucide-react";
import { STUDIO_ICONS } from "../engine/icons";
import {
  CATEGORIES,
  addCustomIcon,
  ensureIconKeys,
  getIconPreview,
  getSetMeta,
  registerCustomIcons,
  removeCustomIcon,
  sanitizeSvgIcon,
  searchIcons,
  subscribeIcons,
  type IconIndexEntry,
} from "../engine/iconRegistry";
import { useStudioStore } from "../state/store";
import { useStudioT } from "../i18n";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { getFavoriteIcons, getRecentIcons, pushRecentIcon, toggleFavoriteIcon } from "./iconPrefs";

type Tab = "all" | "recents" | "favorites" | "brands" | "custom";

function GeometryPreview({ name, size }: { name: string; size: number }) {
  const geometry = STUDIO_ICONS[name];
  if (!geometry) return null;
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {geometry.map(([tag, attrs], i) => React.createElement(tag, { key: i, ...attrs }))}
    </svg>
  );
}

export function TilePreview({ tileKey, size = 20 }: { tileKey: string; size?: number }) {
  const preview = getIconPreview(tileKey);
  if (preview) {
    return <svg viewBox={preview.viewBox} width={size} height={size} aria-hidden dangerouslySetInnerHTML={{ __html: preview.html }} />;
  }
  // Bundled lucide geometry renders even before the chunk loads.
  const colon = tileKey.indexOf(":");
  return <GeometryPreview name={colon > 0 ? "" : tileKey} size={size} />;
}

/** Entries for the recents/favorites tabs (keys resolved against the index when possible). */
function pseudoEntries(keys: string[]): IconIndexEntry[] {
  return keys.map((k) => {
    const colon = k.indexOf(":");
    return { k, n: colon > 0 ? k.slice(colon + 1) : k, s: colon > 0 ? k.slice(0, colon) : "lucide", c: "misc", kw: "" };
  });
}

export function IconPicker({ value, onSelect }: { value: string; onSelect: (key: string) => void }) {
  const t = useStudioT();
  const doc = useStudioStore((s) => s.doc);
  const commit = useStudioStore((s) => s.commit);
  const [query, setQuery] = React.useState("");
  const [tab, setTab] = React.useState<Tab>("all");
  const [category, setCategory] = React.useState("all");
  const [favorites, setFavorites] = React.useState<string[]>([]);
  const [uploadError, setUploadError] = React.useState<string | null>(null);
  const [, setTick] = React.useState(0);
  const fileRef = React.useRef<HTMLInputElement>(null);

  // Re-render when a lazy chunk arrives; keep the custom cache in sync.
  React.useEffect(() => subscribeIcons(() => setTick((n) => n + 1)), []);
  React.useEffect(() => {
    registerCustomIcons(doc.customIcons);
  }, [doc.customIcons]);
  React.useEffect(() => {
    setFavorites(getFavoriteIcons());
  }, []);

  const customIcons = doc.customIcons ?? [];

  const entries: IconIndexEntry[] = React.useMemo(() => {
    if (tab === "recents") return pseudoEntries(getRecentIcons());
    if (tab === "favorites") return pseudoEntries(favorites);
    if (tab === "custom") return [];
    return searchIcons({
      query,
      category: category === "all" ? undefined : category,
      sets: tab === "brands" ? ["simple-icons"] : undefined,
      includeBrands: tab === "brands",
      limit: 120,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, tab, category, favorites, doc.customIcons]);

  // Preload every set represented in the current result list.
  React.useEffect(() => {
    if (tab === "custom") return;
    void ensureIconKeys(entries.map((e) => e.k));
  }, [entries, tab]);

  const choose = (key: string) => {
    pushRecentIcon(key);
    setFavorites(getFavoriteIcons());
    onSelect(key);
  };

  const handleUpload = async (file: File | undefined) => {
    if (!file) return;
    setUploadError(null);
    if (file.size > 20_000) {
      setUploadError(t("studio.icons.tooLarge"));
      return;
    }
    const text = await file.text();
    const svg = sanitizeSvgIcon(text);
    if (!svg) {
      setUploadError(t("studio.icons.unsafe"));
      return;
    }
    const name = file.name.replace(/\.svg$/i, "").slice(0, 40) || "custom icon";
    const result = addCustomIcon(doc, name, svg);
    if (!result) {
      setUploadError(t("studio.icons.limit"));
      return;
    }
    commit((d) => ({ ...d, customIcons: [...(d.customIcons ?? []), result.icon] }));
    registerCustomIcons([...(doc.customIcons ?? []), result.icon]);
    pushRecentIcon(`custom:${result.icon.id}`);
    setTab("custom");
  };

  const renderTile = (entry: IconIndexEntry) => {
    const meta = getSetMeta(entry.s);
    const preview = getIconPreview(entry.k);
    const bundled = entry.s === "lucide" && !!STUDIO_ICONS[entry.n];
    return (
      <button
        key={entry.k}
        type="button"
        title={`${entry.n} · ${meta ? `${meta.label} — ${meta.license}` : entry.s}`}
        aria-label={entry.k}
        aria-pressed={value === entry.k}
        onClick={() => choose(entry.k)}
        className={cn(
          "relative grid aspect-square w-full place-items-center rounded-[7px] border transition-colors",
          value === entry.k ? "border-[var(--primary)] bg-[var(--primary-soft)] text-[var(--primary)]" : "border-transparent hover:bg-[var(--surface-2)]",
        )}
      >
        {preview || bundled ? (
          <TilePreview tileKey={entry.k} />
        ) : (
          <Loader2 className="size-3 animate-spin text-[var(--muted-foreground)]" aria-hidden />
        )}
        {favorites.includes(entry.k) ? <Star className="absolute end-0 top-0 size-2 fill-[var(--primary)] text-[var(--primary)]" aria-hidden /> : null}
      </button>
    );
  };

  return (
    <div className="space-y-1.5" data-testid="icon-picker">
      <div className="flex items-center gap-1.5">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("studio.icons.search")}
            aria-label={t("studio.icons.search")}
            className="h-7 w-full rounded-[8px] border border-[var(--border)] bg-[var(--surface-1)] ps-7 pe-2 text-[11.5px] outline-none focus:border-[var(--primary)]"
          />
        </div>
        <button
          type="button"
          title={t("studio.icons.upload")}
          aria-label={t("studio.icons.upload")}
          onClick={() => fileRef.current?.click()}
          className="grid size-7 shrink-0 place-items-center rounded-[8px] border border-[var(--border)] text-[var(--muted-foreground)] hover:text-foreground"
        >
          <Upload className="size-3.5" />
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".svg,image/svg+xml"
          className="hidden"
          aria-hidden
          tabIndex={-1}
          onChange={(e) => {
            void handleUpload(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </div>

      <div className="flex flex-wrap items-center gap-1">
        <Tabs value={tab} onValueChange={(next) => setTab(next as Tab)} className="max-w-full min-w-0">
          <TabsList
            aria-label={t("studio.icons.lists")}
            className="p-0.5! [&_[role=tab]]:min-h-6! [&_[role=tab]]:px-2! [&_[role=tab]]:py-0.5! [&_[role=tab]]:text-[10.5px]!"
          >
            <TabsTrigger value="all">{t("studio.icons.allSets")}</TabsTrigger>
            <TabsTrigger value="recents">{t("studio.icons.recents")}</TabsTrigger>
            <TabsTrigger value="favorites">{t("studio.icons.favorites")}</TabsTrigger>
            <TabsTrigger value="brands">{t("studio.icons.brands")}</TabsTrigger>
            <TabsTrigger value="custom">{t("studio.icons.custom")}</TabsTrigger>
          </TabsList>
        </Tabs>
        {tab !== "recents" && tab !== "favorites" && tab !== "custom" ? (
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            aria-label={t("studio.icons.category")}
            className="ms-auto h-6 max-w-[110px] rounded-[7px] border border-[var(--border)] bg-[var(--surface-1)] px-1 text-[10.5px] text-[var(--muted-foreground)] outline-none"
          >
            <option value="all">{t("studio.icons.allCategories")}</option>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        ) : null}
      </div>

      {tab === "custom" ? (
        customIcons.length ? (
          <div className="grid max-h-56 grid-cols-6 gap-1 overflow-y-auto pe-0.5">
            {customIcons.map((icon) => {
              const key = `custom:${icon.id}`;
              return (
                <div key={icon.id} className="group relative">
                  <button
                    type="button"
                    title={`${icon.name} — ${t("studio.icons.customTitle")}`}
                    aria-label={icon.name}
                    aria-pressed={value === key}
                    onClick={() => choose(key)}
                    className={cn(
                      "grid aspect-square w-full place-items-center rounded-[7px] border transition-colors",
                      value === key ? "border-[var(--primary)] bg-[var(--primary-soft)] text-[var(--primary)]" : "border-transparent hover:bg-[var(--surface-2)]",
                    )}
                  >
                    <TilePreview tileKey={key} />
                  </button>
                  <button
                    type="button"
                    title={t("studio.icons.remove")}
                    aria-label={t("studio.icons.remove")}
                    onClick={() => commit((d) => ({ ...d, customIcons: removeCustomIcon(d, icon.id) }))}
                    className="absolute -end-1 -top-1 hidden size-4 place-items-center rounded-full bg-[var(--destructive)] text-white group-hover:grid"
                  >
                    <Trash2 className="size-2.5" />
                  </button>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="py-2 text-center text-[10.5px] text-[var(--muted-foreground)]">{t("studio.icons.customEmpty")}</p>
        )
      ) : entries.length ? (
        <>
          <div className="grid max-h-56 grid-cols-6 gap-1 overflow-y-auto pe-0.5">{entries.map(renderTile)}</div>
          <div className="flex items-center justify-between gap-1">
            <p className="truncate text-[9.5px] text-[var(--muted-foreground)]">
              {entries.length} {t("studio.icons.results")}
            </p>
            {value ? (
              <button
                type="button"
                title={t("studio.icons.favoriteCurrent")}
                aria-label={t("studio.icons.favoriteCurrent")}
                onClick={() => setFavorites(toggleFavoriteIcon(value))}
                className="grid size-5 shrink-0 place-items-center rounded-[6px] text-[var(--muted-foreground)] hover:text-[var(--primary)]"
              >
                <Star className={cn("size-3", favorites.includes(value) && "fill-[var(--primary)] text-[var(--primary)]")} />
              </button>
            ) : null}
          </div>
        </>
      ) : (
        <p className="py-2 text-center text-[10.5px] text-[var(--muted-foreground)]">{t("studio.icons.empty")}</p>
      )}

      {uploadError ? <p className="text-[10.5px] text-[var(--destructive)]">{uploadError}</p> : null}
    </div>
  );
}