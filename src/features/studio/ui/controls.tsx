// Small, dense inspector controls built on the OpenHarnex tokens.

import { ChevronDown } from "lucide-react";
import * as React from "react";
import { cn } from "@/lib/utils";

export const inputCls =
  "h-7 w-full min-w-0 rounded-[8px] border border-[var(--border)] bg-[var(--surface-1)] px-2 text-[12px] text-foreground outline-none transition-colors placeholder:text-[var(--faint)] hover:border-[var(--border-strong)] focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--ring)]/30";

export function Section({
  title,
  children,
  defaultOpen = true,
  right,
}: {
  title: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
  right?: React.ReactNode;
}) {
  const storageKey = `openharnex.studio.section.${title}`;
  const [open, setOpen] = React.useState(() => {
    try {
      const v = localStorage.getItem(storageKey);
      return v === null ? defaultOpen : v === "1";
    } catch {
      return defaultOpen;
    }
  });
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
    <section className="border-b border-[var(--border)] last:border-b-0">
      <div className="flex items-center">
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          className="flex h-9 flex-1 items-center gap-1.5 px-3 text-left text-[12px] font-semibold text-foreground"
        >
          <ChevronDown className={cn("size-3.5 text-[var(--muted-foreground)] transition-transform", !open && "-rotate-90")} />
          {title}
        </button>
        {right ? <div className="pr-2">{right}</div> : null}
      </div>
      {open ? <div className="space-y-2 px-3 pb-3">{children}</div> : null}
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
}: {
  label: string;
  children: React.ReactNode;
  source?: React.ReactNode;
  className?: string;
}) {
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
  return (
    <div role="radiogroup" aria-label={ariaLabel} className="flex w-full gap-0.5 rounded-[9px] bg-[var(--surface-2)] p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          title={o.label}
          onClick={() => onChange(value === o.value ? "" : o.value)}
          className={cn(
            "flex h-6 min-w-0 flex-1 items-center justify-center rounded-[7px] text-[11px] transition-colors",
            value === o.value
              ? "bg-[var(--surface-1)] text-foreground shadow-sm"
              : "text-[var(--muted-foreground)] hover:text-foreground",
          )}
        >
          {o.icon ?? <span className="truncate px-1">{o.label}</span>}
        </button>
      ))}
    </div>
  );
}

const HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

function toHex6(value: string): string {
  if (!HEX_RE.test(value)) return "#000000";
  if (value.length === 4) return `#${value[1]}${value[1]}${value[2]}${value[2]}${value[3]}${value[3]}`;
  return value.slice(0, 7);
}

export function ColorInput({ value, onCommit, ariaLabel }: { value: string; onCommit: (value: string) => void; ariaLabel: string }) {
  return (
    <div className="flex w-full min-w-0 items-center gap-1">
      <label
        className="relative size-7 shrink-0 cursor-pointer overflow-hidden rounded-[8px] border border-[var(--border)]"
        style={{
          background: value
            ? value
            : "repeating-conic-gradient(var(--surface-3) 0% 25%, var(--surface-1) 0% 50%) 50% / 8px 8px",
        }}
        title={ariaLabel}
      >
        <input
          type="color"
          aria-label={ariaLabel}
          className="absolute inset-0 cursor-pointer opacity-0"
          value={toHex6(value)}
          onChange={(e) => onCommit(e.target.value)}
        />
      </label>
      <TextInput value={value} onCommit={onCommit} placeholder="#000000 / rgba()" ariaLabel={ariaLabel} />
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
        "inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-[8px] px-2 text-[12px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-40",
        tone === "primary"
          ? "bg-[var(--primary)] text-[var(--primary-foreground)] hover:opacity-90"
          : tone === "danger"
            ? "text-[var(--destructive)] hover:bg-[var(--destructive-soft)]"
            : active
              ? "bg-[var(--primary-soft)] text-[var(--primary)]"
              : "text-[var(--muted-foreground)] hover:bg-[var(--surface-2)] hover:text-foreground",
        className,
      )}
    >
      {children}
    </button>
  );
}
