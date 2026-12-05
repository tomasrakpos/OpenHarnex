// Icon & Media — icon, image and video/url fields pulled out of the generic
// Content section so media-heavy components get a dedicated, contextual home.
// Icon fields open the universal IconPicker; icon appearance (size, color,
// stroke, rotate, flip, container) is edited here and emitted as CSS on the
// node's svg, so it works for every icon set without rebuilding components.

import * as React from "react";
import { SmoothCollapse } from "@/components/ui/smooth-collapse";
import { RotateCcw, SlidersHorizontal } from "lucide-react";
import { setIconStyle } from "../engine/document";
import type { FieldDef } from "../engine/registry";
import type { IconStyle, StudioNode } from "../engine/types";
import { useStudioT } from "../i18n";
import { useStudioStore } from "../state/store";
import { ColorInput, NumberSlider, Row, Section, SmallButton } from "../ui/controls";
import { FieldEditor } from "./FieldEditor";

const MEDIA_KINDS = new Set(["icon", "media", "url"]);

function IconStyleControls({ node }: { node: StudioNode }) {
  const t = useStudioT();
  const commit = useStudioStore((s) => s.commit);
  const style = node.iconStyle ?? {};
  const active = Object.keys(style).length > 0;

  const set = (patch: Partial<IconStyle>) => {
    commit((d) => setIconStyle(d, node.id, { ...style, ...patch }), { coalesce: `iconstyle|${node.id}` });
  };
  const clear = () => commit((d) => setIconStyle(d, node.id, null), { coalesce: `iconstyle|${node.id}|reset` });

  return (
    <div className="space-y-1.5 rounded-[10px] border border-[var(--border)] bg-[var(--surface-1)] p-1.5">
      <div className="flex items-center justify-between gap-1">
        <span className="text-[11px] font-medium text-foreground">{t("studio.icons.styleTitle")}</span>
        {active ? (
          <SmallButton title={t("studio.icons.styleReset")} tone="danger" onClick={clear}>
            <RotateCcw className="size-3" /> {t("studio.icons.styleReset")}
          </SmallButton>
        ) : null}
      </div>
      <Row label={t("studio.icons.size")}>
        <NumberSlider value={style.size ?? 24} min={8} max={96} step={1} onChange={(size) => set({ size })} suffix="px" ariaLabel={t("studio.icons.size")} />
      </Row>
      <Row label={t("studio.icons.color")}>
        <ColorInput value={style.color ?? ""} onCommit={(color) => set({ color: color || undefined })} ariaLabel={t("studio.icons.color")} />
      </Row>
      <Row label={t("studio.icons.stroke")}>
        <NumberSlider
          value={style.strokeWidth ?? 2}
          min={0.25}
          max={8}
          step={0.25}
          onChange={(strokeWidth) => set({ strokeWidth })}
          ariaLabel={t("studio.icons.stroke")}
        />
      </Row>
      <Row label={t("studio.icons.rotate")}>
        <NumberSlider value={style.rotate ?? 0} min={-180} max={180} step={5} onChange={(rotate) => set({ rotate })} suffix="°" ariaLabel={t("studio.icons.rotate")} />
      </Row>
      <div className="flex items-center gap-2">
        <SmallButton active={!!style.flipH} onClick={() => set({ flipH: !style.flipH })} title={t("studio.icons.flipH")}>
          {t("studio.icons.flipH")}
        </SmallButton>
        <SmallButton active={!!style.flipV} onClick={() => set({ flipV: !style.flipV })} title={t("studio.icons.flipV")}>
          {t("studio.icons.flipV")}
        </SmallButton>
      </div>
      <Row label={t("studio.icons.pad")}>
        <NumberSlider value={style.pad ?? 0} min={0} max={32} step={1} onChange={(pad) => set({ pad })} suffix="px" ariaLabel={t("studio.icons.pad")} />
      </Row>
      <Row label={t("studio.icons.bg")}>
        <ColorInput value={style.bg ?? ""} onCommit={(bg) => set({ bg: bg || undefined })} ariaLabel={t("studio.icons.bg")} />
      </Row>
      <Row label={t("studio.icons.radius")}>
        <NumberSlider value={style.radius ?? 0} min={0} max={48} step={1} onChange={(radius) => set({ radius })} suffix="px" ariaLabel={t("studio.icons.radius")} />
      </Row>
    </div>
  );
}

export function IconMediaSection({
  node,
  fields,
  onChange,
}: {
  node: StudioNode;
  fields: FieldDef[];
  onChange: (key: string, value: unknown) => void;
}) {
  const t = useStudioT();
  const mediaFields = fields.filter((f) => MEDIA_KINDS.has(f.kind) && f.key !== "elementId");
  const hasIconField = mediaFields.some((f) => f.kind === "icon");
  const [stylesOpen, setStylesOpen] = React.useState(false);
  if (!mediaFields.length) return null;
  return (
    <Section title={t("studio.sec.iconMedia")} keywords={["icon", "image", "media", "video", "url", "src", "alt", "picture", "logo", "iconify", "lucide", "tabler", "stroke", "rotate", "flip"]}>
      {mediaFields.map((field) => (
        <FieldEditor key={field.key} field={field} value={node.props[field.key]} onChange={(v) => onChange(field.key, v)} />
      ))}
      {hasIconField ? (
        <div className="space-y-1.5">
          <button
            type="button"
            aria-expanded={stylesOpen}
            onClick={() => setStylesOpen((o) => !o)}
            className="flex w-full items-center gap-1.5 rounded-[8px] px-1 py-1 text-[11.5px] font-medium text-[var(--muted-foreground)] transition-colors hover:text-foreground"
          >
            <SlidersHorizontal className="size-3.5" aria-hidden />
            {t("studio.icons.customize")}
            {node.iconStyle && Object.keys(node.iconStyle).length ? (
              <span className="ms-auto rounded-full bg-[var(--primary-soft)] px-1.5 text-[9.5px] text-[var(--primary)]">
                {Object.keys(node.iconStyle).length}
              </span>
            ) : null}
          </button>
          <SmoothCollapse open={stylesOpen} speed="quick">
            {stylesOpen ? <IconStyleControls node={node} /> : null}
          </SmoothCollapse>
        </div>
      ) : null}
    </Section>
  );
}