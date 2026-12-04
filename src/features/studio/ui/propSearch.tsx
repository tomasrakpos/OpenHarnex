// Property search for the Design inspector.
//
// A lightweight query context: `Row` and `Section` consume it so that while a
// search is active every section force-expands and non-matching rows hide.
// Matching is label/keyword substring based (case- and diacritic-insensitive),
// which keeps the control registry declarative — no per-control plumbing.

import { Search, X } from "lucide-react";
import * as React from "react";
import { cn } from "@/lib/utils";

export interface PropSearchValue {
  query: string;
  setQuery: (q: string) => void;
}

const PropSearchContext = React.createContext<PropSearchValue>({ query: "", setQuery: () => {} });

export function PropSearchProvider({ children }: { children: React.ReactNode }) {
  const [query, setQuery] = React.useState("");
  const value = React.useMemo(() => ({ query, setQuery }), [query]);
  return <PropSearchContext.Provider value={value}>{children}</PropSearchContext.Provider>;
}

export function usePropSearch(): PropSearchValue {
  return React.useContext(PropSearchContext);
}

function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

/** True when `query` is empty or appears in the label or any keyword. */
export function matchesQuery(query: string, label: string, keywords?: readonly string[]): boolean {
  const q = normalize(query.trim());
  if (!q) return true;
  if (normalize(label).includes(q)) return true;
  return !!keywords?.some((k) => normalize(k).includes(q));
}

/** Search input rendered at the top of the inspector. */
export function PropSearchBar({ placeholder, label, className }: { placeholder: string; label: string; className?: string }) {
  const { query, setQuery } = usePropSearch();
  const inputRef = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Ctrl/Cmd+K focuses the property search (Finds shortcuts convention).
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
      if (e.key === "Escape" && document.activeElement === inputRef.current) {
        setQuery("");
        inputRef.current?.blur();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setQuery]);

  return (
    <div className={cn("sticky top-0 z-[2] border-b border-[var(--border)]/60 bg-[var(--surface-1)]/95 p-2 backdrop-blur-sm", className)}>
      <div className="flex h-8 items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface-2)]/85 px-3 transition-colors focus-within:border-[var(--primary)] focus-within:bg-[var(--surface-1)]">
        <Search className="size-3.5 shrink-0 text-[var(--muted-foreground)]" />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={placeholder}
          aria-label={label}
          className="min-w-0 flex-1 bg-transparent text-[12px] outline-none placeholder:text-[var(--faint)]"
        />
        {query ? (
          <button
            type="button"
            aria-label="Clear property search"
            onClick={() => setQuery("")}
            className="grid size-4 place-items-center rounded-full text-[var(--muted-foreground)] hover:text-foreground"
          >
            <X className="size-3" />
          </button>
        ) : (
          <kbd className="hidden shrink-0 rounded border border-[var(--border)] px-1 font-mono text-[9.5px] text-[var(--faint)] sm:block">⌘K</kbd>
        )}
      </div>
    </div>
  );
}
