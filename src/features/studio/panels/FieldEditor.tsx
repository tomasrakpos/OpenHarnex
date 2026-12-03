// Content field editors — one control per FieldDef kind, shared by the
// Content section and the Icon & Media section.

import { Plus, Trash2 } from "lucide-react";
import * as React from "react";
import { STUDIO_ICONS, STUDIO_ICON_NAMES } from "../engine/icons";
import type { FieldDef } from "../engine/registry";
import { readItems } from "../engine/registry";
import { isSafeAssetUrl } from "../engine/sanitize";
import { useStudioT } from "../i18n";
import { inputCls, Row, SelectInput, SmallButton, TextInput } from "../ui/controls";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

export function FieldEditor({ field, value, onChange }: { field: FieldDef; value: unknown; onChange: (value: unknown) => void }) {
  const t = useStudioT();
  const str = typeof value === "string" ? value : value === undefined || value === null ? "" : String(value);
  switch (field.kind) {
    case "textarea":
      return (
        <div className="space-y-1">
          <span className="text-[11.5px] text-[var(--muted-foreground)]">{field.label}</span>
          <TextAreaField value={str} onCommit={onChange} label={field.label} />
        </div>
      );
    case "boolean":
      return (
        <label className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--muted-foreground)]">
          {field.label}
          <Switch checked={!!value} onCheckedChange={(v) => onChange(v)} />
        </label>
      );
    case "select":
      return (
        <Row label={field.label}>
          <SelectInput value={str} onChange={onChange} options={field.options ?? []} ariaLabel={field.label} />
        </Row>
      );
    case "number":
      return (
        <Row label={field.label}>
          <TextInput value={str} numeric onCommit={(v) => onChange(v === "" ? undefined : Number(v.replace(/[^\d.-]/g, "")) || 0)} ariaLabel={field.label} />
        </Row>
      );
    case "media":
    case "url": {
      const invalid = field.kind === "media" && str && !isSafeAssetUrl(str);
      return (
        <div className="space-y-1">
          <span className="text-[11.5px] text-[var(--muted-foreground)]">{field.label}</span>
          <TextInput value={str} placeholder={field.placeholder ?? "https://"} onCommit={onChange} ariaLabel={field.label} />
          {invalid && !/youtu/.test(str) ? <p className="text-[11px] text-[var(--destructive)]">{t("studio.field.invalidUrl")}</p> : null}
        </div>
      );
    }
    case "icon":
      return (
        <div className="space-y-1">
          <span className="text-[11.5px] text-[var(--muted-foreground)]">{field.label}</span>
          <div className="grid grid-cols-8 gap-1">
            {STUDIO_ICON_NAMES.map((name) => (
              <button
                key={name}
                type="button"
                title={name}
                aria-label={name}
                aria-pressed={str === name}
                onClick={() => onChange(name)}
                className={cn(
                  "grid aspect-square place-items-center rounded-[7px] border text-foreground transition-colors",
                  str === name ? "border-[var(--primary)] bg-[var(--primary-soft)] text-[var(--primary)]" : "border-transparent hover:bg-[var(--surface-2)]",
                )}
              >
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                  {STUDIO_ICONS[name]!.map(([tag, attrs], i) => React.createElement(tag, { key: i, ...attrs }))}
                </svg>
              </button>
            ))}
          </div>
        </div>
      );
    case "items": {
      const items = readItems(value);
      const [ca, cb] = field.columns ?? ["Label", "Value"];
      const update = (next: { a: string; b: string }[]) => onChange(next);
      return (
        <div className="space-y-1.5">
          <span className="text-[11.5px] text-[var(--muted-foreground)]">{field.label}</span>
          {items.map((item, i) => (
            <div key={i} className="space-y-1 rounded-[9px] border border-[var(--border)] bg-[var(--surface-2)]/50 p-1.5">
              <div className="flex gap-1">
                <TextInput value={item.a} placeholder={ca} ariaLabel={ca} onCommit={(v) => update(items.map((it, j) => (j === i ? { ...it, a: v } : it)))} />
                <SmallButton title={t("studio.field.remove")} tone="danger" onClick={() => update(items.filter((_, j) => j !== i))}>
                  <Trash2 className="size-3" />
                </SmallButton>
              </div>
              <TextInput value={item.b} placeholder={cb} ariaLabel={cb} onCommit={(v) => update(items.map((it, j) => (j === i ? { ...it, b: v } : it)))} />
            </div>
          ))}
          <SmallButton onClick={() => update([...items, { a: `${ca} ${items.length + 1}`, b: "" }])}>
            <Plus className="size-3" /> {t("studio.field.addItem")}
          </SmallButton>
        </div>
      );
    }
    default:
      return (
        <Row label={field.label}>
          <TextInput value={str} placeholder={field.placeholder} onCommit={onChange} ariaLabel={field.label} />
        </Row>
      );
  }
}

function TextAreaField({ value, onCommit, label }: { value: string; onCommit: (v: string) => void; label: string }) {
  const [draft, setDraft] = React.useState(value);
  const focused = React.useRef(false);
  React.useEffect(() => {
    if (!focused.current) setDraft(value);
  }, [value]);
  return (
    <textarea
      aria-label={label}
      value={draft}
      rows={3}
      onFocus={() => (focused.current = true)}
      onBlur={() => {
        focused.current = false;
        if (draft !== value) onCommit(draft);
      }}
      onChange={(e) => {
        setDraft(e.target.value);
        onCommit(e.target.value);
      }}
      className={cn(inputCls, "h-auto resize-y py-1.5 leading-snug")}
    />
  );
}

