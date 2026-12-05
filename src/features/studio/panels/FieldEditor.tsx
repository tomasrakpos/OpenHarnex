// Content field editors — one control per FieldDef kind, shared by the
// Content section and the Icon & Media section.

import { Plus, Trash2 } from "lucide-react";
import * as React from "react";
import { IconPicker, TilePreview } from "./IconPicker";
import type { FieldDef } from "../engine/registry";
import { readItems } from "../engine/registry";
import { isSafeAssetUrl } from "../engine/sanitize";
import { useStudioT } from "../i18n";
import { inputCls, Row, SelectInput, SmallButton, TextInput } from "../ui/controls";
import { Switch } from "@/components/ui/switch";
import { SmoothCollapse } from "@/components/ui/smooth-collapse";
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
      return <IconField field={field} value={str} onChange={onChange} />;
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


/** Icon field: current-icon chip + the universal picker (lazy sets, brands
 * kept separate, custom SVG uploads). Selection replaces the icon in place —
 * the component itself is never rebuilt. */
function IconField({ field, value, onChange }: { field: FieldDef; value: string; onChange: (value: unknown) => void }) {
  const t = useStudioT();
  const [open, setOpen] = React.useState(false);
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-[11.5px] text-[var(--muted-foreground)]">{field.label}</span>
        <div className="flex shrink-0 items-center gap-1">
          {value ? (
            <span className="grid size-6 place-items-center rounded-[6px] border border-[var(--border)] text-foreground" title={value}>
              <TilePreview tileKey={value} size={15} />
            </span>
          ) : null}
          <SmallButton onClick={() => setOpen((o) => !o)} title={t("studio.icons.change")} aria-expanded={open}>
            {t("studio.icons.change")}
          </SmallButton>
        </div>
      </div>
      <SmoothCollapse open={open} speed="quick">
        {open ? (
          <IconPicker
            value={value}
            onSelect={(key) => {
              onChange(key);
              setOpen(false);
            }}
          />
        ) : null}
      </SmoothCollapse>
      {!open && value ? (
        <p className="truncate font-mono text-[10px] text-[var(--muted-foreground)]">{value}</p>
      ) : null}
    </div>
  );
}
