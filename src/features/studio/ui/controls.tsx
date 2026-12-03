// Small, dense inspector controls built on the OpenHarnex tokens + smooth motion.

import { AnimatePresence, motion } from "framer-motion";
import { ChevronDown } from "lucide-react";
import * as React from "react";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { StudioColorStudio, type ColorTokenSwatch } from "@/features/preview/StudioColorStudio";
import { cn } from "@/lib/utils";
import { matchesQuery, usePropSearch } from "./propSearch";

export const inputCls =
  "h-7 w-full min-w-0 rounded-[9px] border border-[var(--border)] bg-[var(--surface-1)] px-2 text-[12px] text-foreground outline-none transition-colors placeholder:text-[var(--faint)] hover:border-[var(--border-strong)] focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--ring)]/30";

export function Section({
  title,
  children,
  defaultOpen = true,
  right,
  keywords,
}: {
  title: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
  right?: React.ReactNode;
  /** Extra terms the property-search matches against for this section. */
  keywords?: readonly string[];
}) {
  const storageKey = `openharnex.studio.section.${title}`;
  const { query } = usePropSearch();
  const searching = query.trim() !== "";
  const [open, setOpen] = React.useState(() => {
    try {
      const v = localStorage.getItem(storageKey);
      return v === null ? defaultOpen : v === "1";
    } catch {
      return defaultOpen;
    }
  });
  // While searching, sections whose title/keywords do not match hide entirely
  // and matching sections force open; rows inside filter themselves.
  if (searching && !matchesQuery(query, title, keywords)) return null;
  const effectiveOpen = searching || open;
  const toggle = () => {
    setOpen((o) => {
      try {
        localStorage.setItem(storageKey, o ? "0" : "1");
      } catch {
        // ignore
      }
      return !o;
    });
  };
  return (
    <section className="mx-2 my-2 overflow-hidden rounded-2xl border border-foreground/[0.08] bg-[var(--surface-1)]/88 shadow-xs">
      <div className="flex items-center">
        <button
          type="button"
          onClick={toggle}
          aria-expanded={effectiveOpen}
          className="flex h-9 flex-1 items-center gap-1.5 px-3 text-left text-[12px] font-semibold text-foreground transition-colors hover:bg-[var(--surface-2)]/40"
        >
          <ChevronDown className={cn("size-3.5 text-[var(--muted-foreground)] transition-transform duration-200", !effectiveOpen && "-rotate-90 rtl:rotate-90")} />
          {title}
        </button>
        {right ? <div className="pr-2">{right}</div> : null}
      </div>
      <AnimatePresence initial={false}>
        {effectiveOpen ? (
          <motion.div
            key="body"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            className="overflow-hidden"
          >
            <div className="space-y-2 border-t border-[var(--border)]/60 px-3 py-2.5">{children}</div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </section>
  );
}

export type SourceKind = "set" | "inherited" | "unset";

export function SourceDot({ kind, title, onReset }: { kind: SourceKind; title: string; onReset?: () => void }) {
  if (kind === "unset") return <span className="inline-block size-1.5 shrink-0" aria-hidden="true" />;
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={kind === "set" ? onReset : undefined}
      className={cn(
        "inline-block size-1.5 shrink-0 rounded-full",
        kind === "set" ? "cursor-pointer bg-[var(--primary)] hover:ring-2 hover:ring-[var(--primary)]/30" : "cursor-default bg-[var(--warning)]",
      )}
    />
  );
}

export function Row({
  label,
  children,
  source,
  className,
  keywords,
}: {
  label: string;
  children: React.ReactNode;
  source?: React.ReactNode;
  className?: string;
  /** Extra terms the property-search matches against (e.g. synonyms). */
  keywords?: readonly string[];
}) {
  const { query } = usePropSearch();
  if (!matchesQuery(query, label, keywords)) return null;
  return (
    <div className={cn("grid grid-cols-[84px_minmax(0,1fr)] items-center gap-2", className)}>
      <div className="flex min-w-0 items-center gap-1.5">
        {source}
        <span className="truncate text-[11.5px] text-[var(--muted-foreground)]" title={label}>
          {label}
        </span>
      </div>
      <div className="flex min-w-0 items-center gap-1">{children}</div>
    </div>
  );
}

/** Text input that commits on Enter / blur; ArrowUp/Down nudge the number (Shift = ×10). */
export function TextInput({
  value,
  onCommit,
  placeholder,
  className,
  numeric = false,
  live = false,
  ariaLabel,
}: {
  value: string;
  onCommit: (value: string) => void;
  placeholder?: string;
  className?: string;
  numeric?: boolean;
  /** Commit on every keystroke (history coalesces). */
  live?: boolean;
  ariaLabel?: string;
}) {
  const [draft, setDraft] = React.useState(value);
  const focused = React.useRef(false);
  React.useEffect(() => {
    if (!focused.current) setDraft(value);
  }, [value]);
  const commit = (next: string) => {
    if (next !== value) onCommit(next.trim());
  };
  return (
    <input
      className={cn(inputCls, className)}
      value={draft}
      placeholder={placeholder}
      aria-label={ariaLabel ?? placeholder}
      spellCheck={false}
      onFocus={() => {
        focused.current = true;
      }}
      onBlur={() => {
        focused.current = false;
        commit(draft);
      }}
      onChange={(e) => {
        setDraft(e.target.value);
        if (live) onCommit(e.target.value);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          commit(draft);
          (e.target as HTMLInputElement).blur();
        } else if (e.key === "Escape") {
          setDraft(value);
          (e.target as HTMLInputElement).blur();
        } else if (numeric && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
          const match = draft.match(/^(-?\d*\.?\d+)(.*)$/);
          if (!match) return;
          e.preventDefault();
          const step = (e.shiftKey ? 10 : 1) * (e.key === "ArrowUp" ? 1 : -1);
          const decimals = (match[1]!.split(".")[1] ?? "").length;
          const nextNum = (parseFloat(match[1]!) + step * (decimals ? 0.1 : 1)).toFixed(decimals ? 1 : 0);
          const next = `${nextNum}${match[2] || (numeric ? "px" : "")}`;
          setDraft(next);
          onCommit(next);
        }
      }}
    />
  );
}

export function SelectInput({
  value,
  onChange,
  options,
  className,
  ariaLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  className?: string;
  ariaLabel: string;
}) {
  const known = options.some((o) => o.value === value);
  return (
    <select
      aria-label={ariaLabel}
      className={cn(inputCls, "cursor-pointer pr-1", className)}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {!known ? <option value={value}>{value || "—"}</option> : null}
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function ToggleGroup<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: T | "";
  options: { value: T; label: string; icon?: React.ReactNode }[];
  onChange: (value: T | "") => void;
  ariaLabel: string;
}) {
  // Radix selects a trigger on mousedown (and on Enter/Space keydown), and
  // React flushes that update before the browser fires the follow-up click —
  // so inside `click` the `value` prop already reflects the fresh selection.
  // Comparing against it there made every select-then-click look like
  // "clicking the active option" and immediately toggled the selection back
  // off (the control appeared dead). Remember whether the pressed option was
  // active *at press time*; the click handler only clears in that case, which
  // keeps the "click the active option to unset" behaviour working.
  const pressedRef = React.useRef<{ option: T; wasActive: boolean } | null>(null);
  const markPress = (option: T) => {
    pressedRef.current = { option, wasActive: value === option };
  };
  return (
    <Tabs
      value={value || "__none__"}
      onValueChange={(next) => {
        if (next === "__none__") return;
        // Radix dedupes same-value changes, so this only fires for fresh
        // selections; the guard keeps toggle-off semantics if that ever ends.
        onChange(next === value ? "" : (next as T));
      }}
      className="w-full"
    >
      <TabsList
        aria-label={ariaLabel}
        className="w-full [&_[role=tab]]:min-h-6 [&_[role=tab]]:flex-1 [&_[role=tab]]:px-1.5 [&_[role=tab]]:py-0.5 [&_[role=tab]]:text-[11px]"
      >
        {options.map((o) => (
          <TabsTrigger
            key={o.value}
            value={o.value}
            title={o.label}
            onMouseDown={() => markPress(o.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") markPress(o.value);
            }}
            onClick={() => {
              const press = pressedRef.current;
              pressedRef.current = null;
              if (press && press.option === o.value && press.wasActive && value !== "") onChange("");
            }}
          >
            {o.icon ?? <span className="truncate">{o.label}</span>}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}

export function ColorInput({ value, onCommit, ariaLabel, tokenColors, resolvedSwatch }: { value: string; onCommit: (value: string) => void; ariaLabel: string; tokenColors?: ColorTokenSwatch[]; resolvedSwatch?: string }) {
  const [open, setOpen] = React.useState(false);
  const initialRef = React.useRef(value);
  React.useEffect(() => {
    if (open) initialRef.current = value;
  }, [open, value]);

  return (
    <div className="w-full min-w-0 space-y-1.5">
      <div className="flex w-full min-w-0 items-center gap-1.5">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-label={ariaLabel}
          title={ariaLabel}
          className="relative size-7 shrink-0 cursor-pointer overflow-hidden rounded-full border border-[var(--border-strong)] shadow-xs transition-transform hover:scale-105"
          style={{
            background: resolvedSwatch || value
              ? resolvedSwatch || value
              : "repeating-conic-gradient(var(--surface-3) 0% 25%, var(--surface-1) 0% 50%) 50% / 8px 8px",
          }}
        />
        <TextInput value={value} onCommit={onCommit} placeholder="#000000 / rgb() / hsl() / var()" ariaLabel={ariaLabel} />
      </div>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            key="color-studio"
            initial={{ opacity: 0, height: 0, scale: 0.98 }}
            animate={{ opacity: 1, height: "auto", scale: 1 }}
            exit={{ opacity: 0, height: 0, scale: 0.98 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            className="overflow-hidden rounded-2xl border border-foreground/[0.08] bg-card/95 shadow-lg"
          >
            <StudioColorStudio
              title={ariaLabel}
              value={value || "#5a45f2"}
              tokenColors={tokenColors}
              allowTransparent
              onChange={(cssColor) => onCommit(cssColor)}
              onConfirm={(cssColor) => {
                onCommit(cssColor);
                setOpen(false);
              }}
              onCancel={() => {
                onCommit(initialRef.current);
                setOpen(false);
              }}
            />
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

export function NumberSlider({
  value,
  min,
  max,
  step = 1,
  onChange,
  suffix = "",
  ariaLabel,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  suffix?: string;
  ariaLabel: string;
}) {
  return (
    <div className="flex w-full items-center gap-2">
      <input
        type="range"
        aria-label={ariaLabel}
        min={min}
        max={max}
        step={step}
        value={Number.isFinite(value) ? value : min}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-1 min-w-0 flex-1 cursor-pointer accent-[var(--primary)]"
      />
      <span className="w-12 shrink-0 text-right font-mono text-[11px] tabular-nums text-[var(--muted-foreground)]">
        {Number.isFinite(value) ? `${Math.round(value * 100) / 100}${suffix}` : "—"}
      </span>
    </div>
  );
}

export function SmallButton({
  children,
  onClick,
  title,
  active,
  className,
  disabled,
  tone = "default",
}: {
  children: React.ReactNode;
  onClick?: () => void;
  title?: string;
  active?: boolean;
  className?: string;
  disabled?: boolean;
  tone?: "default" | "primary" | "danger";
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-[8px] px-2 text-[11.5px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-40",
        tone === "primary"
          ? "bg-[var(--primary)] text-[var(--primary-foreground)] hover:brightness-110"
          : tone === "danger"
            ? "text-[var(--destructive)] hover:bg-[var(--destructive-soft)]"
            : active
              ? "bg-[var(--primary-soft)] text-[var(--primary)]"
              : "border border-[var(--border)] bg-[var(--surface-1)] text-[var(--muted-foreground)] hover:bg-[var(--hx-hover)] hover:text-foreground",
        className,
      )}
    >
      {children}
    </button>
  );
}
