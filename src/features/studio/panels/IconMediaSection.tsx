// Icon & Media — icon, image and video/url fields pulled out of the generic
// Content section so media-heavy components get a dedicated, contextual home.
// The icon grid is upgraded to the full Icon Picker in the icon-system milestone.

import type { FieldDef } from "../engine/registry";
import type { StudioNode } from "../engine/types";
import { useStudioT } from "../i18n";
import { Section } from "../ui/controls";
import { FieldEditor } from "./FieldEditor";

const MEDIA_KINDS = new Set(["icon", "media", "url"]);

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
  if (!mediaFields.length) return null;
  return (
    <Section title={t("studio.sec.iconMedia")} keywords={["icon", "image", "media", "video", "url", "src", "alt", "picture", "logo"]}>
      {mediaFields.map((field) => (
        <FieldEditor key={field.key} field={field} value={node.props[field.key]} onChange={(v) => onChange(field.key, v)} />
      ))}
    </Section>
  );
}
