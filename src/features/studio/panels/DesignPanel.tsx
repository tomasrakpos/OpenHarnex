import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ClipboardPaste,
  Copy,
  CopyPlus,
  CornerUpLeft,
  Droplets,
  Eye,
  EyeOff,
  Italic,
  Lock,
  LockOpen,
  Monitor,
  Move,
  Plus,
  RotateCcw,
  Smartphone,
  Tablet,
  Trash2,
  Wrench,
} from "lucide-react";
import * as React from "react";
import { GlassButton } from "@/components/ui/glass-button";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { resolveDecl, resetToDefaultStyles, setProps, setStyles, updateNode } from "../engine/document";
import { parseColorString, type ColorTokenSwatch } from "@/features/preview/StudioColorStudio";
import {
  DEFAULT_GRADIENT,
  addGradientStop,
  parseGradient,
  removeGradientStop,
  serializeGradient,
  type GradientModel,
  type GradientStop,
} from "../engine/gradient";
import { FieldEditor } from "./FieldEditor";
import { getDef, type FieldDef } from "../engine/registry";
import { isSafeAssetUrl, sanitizeAttributes, sanitizeClassList, sanitizeCssVars } from "../engine/sanitize";
import { BREAKPOINTS, type Breakpoint, type StudioNode } from "../engine/types";
import { useStudioT } from "../i18n";
import { applyStudioStyles, useStudioStore } from "../state/store";
import { ColorInput, inputCls, NumberSlider, Row, Section, SelectInput, SmallButton, TextInput } from "../ui/controls";
import { PropSearchBar, PropSearchProvider } from "../ui/propSearch";
import { AnimationSection } from "./AnimationSection";
import { breadcrumbPath } from "./inspectorHelpers";
import { IconMediaSection } from "./IconMediaSection";
import { AccessibilitySection } from "./AccessibilitySection";
import { StatePicker } from "./StatePicker";
import { StructureSection } from "./StructureSection";
import { TokensSection } from "./TokensSection";
import {
  BoxSides,
  StyleColor,
  StyleCtx,
  StyleSelect,
  StyleText,
  StyleToggle,
  useSetStyles,
  useStyle,
  useStyleCtx,
} from "./styleBinding";

const FONT_OPTIONS = [
  { value: "inherit", label: "Inherit (page font)" },
  { value: '"Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif', label: "Inter" },
  { value: "ui-sans-serif, system-ui, -apple-system, sans-serif", label: "System UI" },
  { value: "Georgia, 'Times New Roman', serif", label: "Serif" },
  { value: '"JetBrains Mono Variable", ui-monospace, monospace', label: "Monospace" },
  { value: '"Vazirmatn Variable", Vazirmatn, Tahoma, sans-serif', label: "Vazirmatn (فارسی)" },
];

const SHADOWS = [
  { value: "none", label: "None" },
  { value: "0 1px 2px rgba(20, 28, 60, 0.08)", label: "Extra small" },
  { value: "0 2px 8px rgba(20, 28, 60, 0.08), 0 1px 2px rgba(20, 28, 60, 0.06)", label: "Small" },
  { value: "0 8px 24px rgba(20, 28, 60, 0.12)", label: "Medium" },
  { value: "0 28px 64px -24px rgba(20, 28, 60, 0.35), 0 6px 18px -8px rgba(20, 28, 60, 0.16)", label: "Large" },
  { value: "0 10px 30px -10px rgba(90, 69, 242, 0.55)", label: "Primary glow" },
  { value: "inset 0 1px 0 rgba(255, 255, 255, 0.6), 0 8px 24px rgba(20, 28, 60, 0.12)", label: "Glass" },
];

const EASINGS = [
  { value: "ease", label: "Ease" },
  { value: "ease-in-out", label: "Ease in-out" },
  { value: "ease-out", label: "Ease out" },
  { value: "linear", label: "Linear" },
  { value: "cubic-bezier(0.22, 1, 0.36, 1)", label: "Smooth (OpenHarnex)" },
  { value: "cubic-bezier(0.34, 1.56, 0.64, 1)", label: "Spring overshoot" },
];

export function DesignPanel() {
  const t = useStudioT();
  const selection = useStudioStore((s) => s.selection);
  const doc = useStudioStore((s) => s.doc);
  const bp = useStudioStore((s) => s.breakpoint);
  const state = useStudioStore((s) => s.editState);
  const ids = React.useMemo(() => selection.filter((id) => doc.nodes[id]), [selection, doc]);
  const node = ids.length ? doc.nodes[ids[0]!] : undefined;
  const ctx = React.useMemo(() => (node ? { ids, node, bp, state } : null), [ids, node, bp, state]);
  if (!node || !ctx) {
    return <p className="px-4 py-8 text-center text-[12px] leading-relaxed text-[var(--muted-foreground)]">{t("studio.noSelection")}</p>;
  }
  const def = getDef(node.type);
  const isText = ["text", "heading", "paragraph", "button", "link", "tooltip", "input", "navigation", "accordion", "tabs", "dropdown"].includes(node.type);
  const isMedia = node.type === "image" || node.type === "video";
  return (
    <PropSearchProvider>
      <StyleCtx.Provider value={ctx}>
        <PropSearchBar placeholder={t("studio.searchProps")} label={t("studio.searchProps")} />
        <ContextBanner />
        <SelectionQuickBar node={node} ids={ids} />
        {ids.length > 1 ? (
          <p className="border-b border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-[11.5px] text-[var(--muted-foreground)]">
            {t("studio.multi", { n: ids.length })}
          </p>
        ) : null}
        {ids.length === 1 ? <GeneralSection node={node} /> : null}
        {ids.length === 1 && def && def.fields.length ? <ContentSection node={node} fields={def.fields} /> : null}
        {ids.length === 1 && def ? (
          <IconMediaSection
            node={node}
            fields={def.fields}
            onChange={(key, value) =>
              useStudioStore.getState().commit((d) => setProps(d, node.id, { [key]: value }), { coalesce: `prop|${node.id}|${key}` })
            }
          />
        ) : null}
        <LayoutSection isContainer={!!def?.container} isMedia={isMedia} />
        <SpacingSection />
        <Section title={t("studio.sec.position")} defaultOpen={false} keywords={["position", "top", "right", "bottom", "left", "z-index", "stacking", "inset", "fixed", "sticky", "absolute"]}>
          <StyleSelect
            prop="position"
            label="Position"
            options={["static", "relative", "absolute", "fixed", "sticky"].map((v) => ({ value: v, label: v }))}
          />
          <div className="grid grid-cols-2 gap-x-2 gap-y-2">
            <StyleText prop="top" label="Top" />
            <StyleText prop="right" label="Right" />
            <StyleText prop="bottom" label="Bottom" />
            <StyleText prop="left" label="Left" />
          </div>
          <StyleText prop="z-index" label="Z-index" placeholder="auto" keywords={["z-index", "stacking", "layer order", "front", "back"]} />
        </Section>
        <TypographySection defaultOpen={isText} />
        <BackgroundSection />
        <BordersSection />
        <EffectsSection />
        <TransformSection />
        <TransitionSection />
        {ids.length === 1 ? (
          <Section title={t("studio.sec.states")} defaultOpen={false} keywords={["state", "hover", "active", "focus", "disabled", "interaction", "pseudo"]}>
            <p className="text-[11.5px] leading-snug text-[var(--muted-foreground)]">{t("studio.states.hint")}</p>
            <StatePicker node={node} />
          </Section>
        ) : null}
        {ids.length === 1 ? (
          <AnimationSection key={node.id} nodeId={node.id} animation={node.animation} hasChildren={node.children.length > 0} />
        ) : null}
        <ResponsiveSection node={node} ids={ids} bp={bp} />
        {ids.length === 1 ? <AccessibilitySection node={node} /> : null}
        {ids.length === 1 ? <StructureSection node={node} /> : null}
        <Section
          title={t("studio.sec.tokens")}
          defaultOpen={false}
          keywords={["tokens", "design tokens", "variables", "theme", "palette", "brand", "design system", "css variables", "colors", "typography scale", "spacing scale"]}
        >
          <TokensSection />
        </Section>
        {ids.length === 1 ? <AdvancedSection node={node} /> : null}
      </StyleCtx.Provider>
    </PropSearchProvider>
  );
}

const GRADIENT_PRESETS = [
  "linear-gradient(135deg, #5a45f2, #0e9bab)",
  "linear-gradient(135deg, #ff6b4a, #f59e0b)",
  "linear-gradient(135deg, #ec4899, #8b5cf6)",
  "linear-gradient(135deg, #10b981, #3b82f6)",
  "linear-gradient(135deg, #0f172a, #334155)",
];

function SelectionQuickBar({ node, ids }: { node: StudioNode; ids: string[] }) {
  const t = useStudioT();
  const doc = useStudioStore((s) => s.doc);
  const bp = useStudioStore((s) => s.breakpoint);
  const copiedStyle = useStudioStore((s) => s.copiedStyle);
  const select = useStudioStore((s) => s.select);
  const s = useStudioStore.getState();
  const isRoot = node.id === doc.rootId;
  const decl = resolveDecl(node, bp, "default");
  const isAbs = decl.position === "absolute";
  const crumbs = React.useMemo(() => (isRoot ? [] : breadcrumbPath(doc, node.id).slice(0, -1)), [doc, node.id, isRoot]);

  const applyGlassPreset = () => {
    const sNow = useStudioStore.getState();
    sNow.commit((d) =>
      applyStudioStyles(
        d,
        ids,
        bp,
        "default",
        {
          "background-color": "rgba(255, 255, 255, 0.55)",
          "backdrop-filter": "blur(16px) saturate(160%)",
          "-webkit-backdrop-filter": "blur(16px) saturate(160%)",
          border: "1px solid rgba(255, 255, 255, 0.48)",
          "box-shadow": "inset 0 1px 0 rgba(255,255,255,0.65), 0 12px 32px rgba(20,28,60,0.12)",
          "border-radius": decl["border-radius"] || "18px",
        },
        sNow.responsiveOverride,
      ),
    );
  };

  const quickBtnCls =
    "grid size-7 shrink-0 place-items-center rounded-[8px] border border-[var(--border)] bg-[var(--surface-1)] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--hx-hover)] hover:text-foreground disabled:pointer-events-none disabled:opacity-35";

  return (
    <div className="mx-2 mt-2 space-y-1.5 rounded-2xl border border-foreground/[0.08] bg-[var(--surface-1)]/90 p-2 shadow-xs">
      {crumbs.length ? (
        <div className="flex min-w-0 flex-wrap items-center gap-0.5 px-1 text-[10.5px] text-[var(--faint)]" aria-label={t("studio.structure.path")}>
          {crumbs.map((crumb) => (
            <button
              key={crumb.id}
              type="button"
              onClick={() => select([crumb.id], "replace")}
              className="max-w-[90px] truncate rounded px-1 py-px transition-colors hover:bg-[var(--hx-hover)] hover:text-foreground"
            >
              {crumb.name}
            </button>
          ))}
        </div>
      ) : null}
      <div className="flex items-center justify-between gap-2 px-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="rounded-full bg-[var(--primary-soft)] px-2 py-0.5 font-mono text-[10.5px] font-semibold text-[var(--primary)]">
            {node.type}
          </span>
          <span className="truncate text-[11.5px] font-medium text-foreground">{node.name}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {!node.hidden ? (
            <button type="button" className={quickBtnCls} title={t("studio.tool.hideEl")} aria-label={t("studio.tool.hideEl")} onClick={() => s.commit((d) => updateNode(d, node.id, { hidden: true }))}>
              <Eye className="size-3.5" />
            </button>
          ) : (
            <button type="button" className={cn(quickBtnCls, "border-[var(--warning)]/50 text-[var(--warning)]")} title={t("studio.tool.showEl")} aria-label={t("studio.tool.showEl")} onClick={() => s.commit((d) => updateNode(d, node.id, { hidden: false }))}>
              <EyeOff className="size-3.5" />
            </button>
          )}
          <button type="button" className={cn(quickBtnCls, node.locked && "border-[var(--warning)]/50 text-[var(--warning)]")} title={node.locked ? t("studio.tool.unlockEl") : t("studio.tool.lockEl")} aria-label={node.locked ? t("studio.tool.unlockEl") : t("studio.tool.lockEl")} onClick={() => s.commit((d) => updateNode(d, node.id, { locked: !node.locked }))}>
            {node.locked ? <Lock className="size-3.5" /> : <LockOpen className="size-3.5" />}
          </button>
          {!isRoot ? (
            <button type="button" className={quickBtnCls} title={t("studio.ctx.selectParent")} aria-label={t("studio.ctx.selectParent")} onClick={s.selectParent}>
              <CornerUpLeft className="size-3.5" />
            </button>
          ) : null}
        </div>
      </div>
      {!isRoot ? (
        <div className="flex flex-wrap items-center gap-1">
          <button type="button" className={quickBtnCls} title={t("studio.tool.copyStyle")} aria-label={t("studio.tool.copyStyle")} onClick={s.copyStyle}>
            <Copy className="size-3.5" />
          </button>
          <button type="button" className={quickBtnCls} disabled={!copiedStyle} title={t("studio.tool.pasteStyle")} aria-label={t("studio.tool.pasteStyle")} onClick={s.pasteStyle}>
            <ClipboardPaste className="size-3.5" />
          </button>
          <button
            type="button"
            className={quickBtnCls}
            title={t("studio.tool.resetStyles")}
            aria-label={t("studio.tool.resetStyles")}
            onClick={() => s.commit((d) => resetToDefaultStyles(d, ids))}
          >
            <RotateCcw className="size-3.5" />
          </button>
          <button type="button" className={quickBtnCls} title={t("studio.tool.moveUp")} aria-label={t("studio.tool.moveUp")} onClick={() => s.reorderSelection("up")}>
            <ArrowUp className="size-3.5" />
          </button>
          <button type="button" className={quickBtnCls} title={t("studio.tool.moveDown")} aria-label={t("studio.tool.moveDown")} onClick={() => s.reorderSelection("down")}>
            <ArrowDown className="size-3.5" />
          </button>
          <button type="button" className={quickBtnCls} title={t("studio.ctx.duplicate")} aria-label={t("studio.ctx.duplicate")} onClick={s.duplicateSelection}>
            <CopyPlus className="size-3.5" />
          </button>
          <GlassButton variant="pill" size="xs" title={t("studio.tool.glass")} onClick={applyGlassPreset}>
            <Droplets className="size-3" />
            <span>{t("studio.tool.glass")}</span>
          </GlassButton>
          <GlassButton variant="pill" size="xs" active={isAbs} title={t("studio.tool.freePos")} onClick={s.toggleAbsolutePosition}>
            <Move className="size-3" />
            <span>Free</span>
          </GlassButton>
          <button
            type="button"
            className="grid size-7 shrink-0 place-items-center rounded-[8px] border border-[var(--border)] bg-[var(--surface-1)] text-[var(--destructive)] transition-colors hover:bg-[var(--destructive-soft)]"
            title={t("studio.ctx.delete")}
            aria-label={t("studio.ctx.delete")}
            onClick={s.removeSelection}
          >
            <Trash2 className="size-3.5" />
          </button>
        </div>
      ) : null}
    </div>
  );
}

function ContextBanner() {
  const t = useStudioT();
  const { bp, state } = useStyleCtx();
  const responsiveOverride = useStudioStore((s) => s.responsiveOverride);
  const setResponsiveOverride = useStudioStore((s) => s.setResponsiveOverride);
  if (bp === "base" && state === "default") return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border)] bg-[var(--primary-soft)] px-3 py-1.5 text-[11.5px] text-[var(--primary)]">
      <div className="flex flex-wrap items-center gap-1.5">
        {bp !== "base" ? (
          <span>
            {responsiveOverride ? t("studio.editingBp", { bp: t(`studio.bp.${bp}`) }) : t("studio.editingAllScreens")}
          </span>
        ) : null}
        {state !== "default" ? <span className="font-semibold">· {t("studio.editingState", { state: t(`studio.state.${state}`) })}</span> : null}
      </div>
      {bp !== "base" ? (
        <GlassButton
          variant="pill"
          size="xs"
          active={responsiveOverride}
          onClick={() => setResponsiveOverride(!responsiveOverride)}
          title={t("studio.bpScopeHint")}
        >
          {responsiveOverride ? t("studio.bpScopeThis", { bp: t(`studio.bp.${bp}`) }) : t("studio.bpScopeAll")}
        </GlassButton>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
function GeneralSection({ node }: { node: StudioNode }) {
  const t = useStudioT();
  const commit = useStudioStore.getState().commit;
  return (
    <Section title={t("studio.sec.general")} keywords={["name", "id", "class", "hide", "lock", "visible", "element", "general"]}>
      <Row label={t("studio.name")}>
        <TextInput value={node.name} numeric={false} onCommit={(v) => v && commit((d) => updateNode(d, node.id, { name: v }))} ariaLabel={t("studio.name")} />
      </Row>
      {node.type !== "page" ? (
        <>
          <Row label={t("studio.elementId")}>
            <TextInput
              value={String(node.props.elementId ?? "")}
              placeholder="hero"
              onCommit={(v) => commit((d) => setProps(d, node.id, { elementId: v.replace(/[^\w-]/g, "") }))}
              ariaLabel={t("studio.elementId")}
            />
          </Row>
          <Row label={t("studio.classes")}>
            <TextInput
              value={(node.classes ?? []).join(" ")}
              placeholder="my-card"
              onCommit={(v) => commit((d) => updateNode(d, node.id, { classes: sanitizeClassList(v) }))}
              ariaLabel={t("studio.classes")}
            />
          </Row>
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <label className="flex items-center gap-2 text-[11.5px] text-[var(--muted-foreground)]">
              <Switch checked={!!node.hidden} onCheckedChange={(v) => commit((d) => updateNode(d, node.id, { hidden: v }))} />
              {t("studio.hidden")}
            </label>
            <label className="flex items-center gap-2 text-[11.5px] text-[var(--muted-foreground)]">
              <Switch checked={!!node.locked} onCheckedChange={(v) => commit((d) => updateNode(d, node.id, { locked: v }))} />
              {t("studio.locked")}
            </label>
          </div>
        </>
      ) : null}
    </Section>
  );
}

const MEDIA_FIELD_KINDS = new Set(["icon", "media", "url"]);

function ContentSection({ node, fields }: { node: StudioNode; fields: FieldDef[] }) {
  const t = useStudioT();
  const set = (key: string, value: unknown) =>
    useStudioStore.getState().commit((d) => setProps(d, node.id, { [key]: value }), { coalesce: `prop|${node.id}|${key}` });
  const visible = fields.filter((f) => f.key !== "elementId" && !MEDIA_FIELD_KINDS.has(f.kind));
  if (!visible.length) return null;
  return (
    <Section title={t("studio.sec.content")} keywords={["content", "text", "props", "label", "value", "items", "variant", "settings"]}>
      {visible.map((field) => (
        <FieldEditor key={field.key} field={field} value={node.props[field.key]} onChange={(v) => set(field.key, v)} />
      ))}
    </Section>
  );
}

/** Spacing — padding/margin box editors plus gap controls, grouped together. */
function SpacingSection() {
  const t = useStudioT();
  return (
    <Section title={t("studio.sec.spacing")} keywords={["spacing", "padding", "margin", "gap", "row gap", "column gap", "indent"]}>
      <BoxSides base="padding" label="Padding" />
      <BoxSides base="margin" label="Margin" />
      <StyleText prop="gap" label="Gap" placeholder="0" keywords={["gap", "grid gap", "flex gap"]} />
      <div className="grid grid-cols-2 gap-x-2 gap-y-2">
        <StyleText prop="row-gap" label="Row gap" placeholder="0" />
        <StyleText prop="column-gap" label="Col gap" placeholder="0" />
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------------------
function LayoutSection({ isMedia }: { isContainer: boolean; isMedia: boolean }) {
  const t = useStudioT();
  const display = useStyle("display").value;
  const isFlex = display.includes("flex");
  const isGrid = display.includes("grid");
  const cols = useStyle("grid-template-columns");
  const colCount = cols.value.match(/^repeat\((\d+)/)?.[1] ?? "";
  return (
    <Section title={t("studio.sec.layout")} keywords={["layout", "display", "flex", "grid", "width", "height", "dimensions", "size", "columns", "overflow", "wrap", "justify", "align", "object fit", "aspect", "box sizing", "resize"]}>
      <StyleToggle
        prop="display"
        label="Display"
        options={[
          { value: "block", label: "Block" },
          { value: "flex", label: "Flex" },
          { value: "grid", label: "Grid" },
          { value: "inline-flex", label: "Inline" },
          { value: "none", label: "None" },
        ]}
      />
      {isFlex ? (
        <>
          <StyleToggle
            prop="flex-direction"
            label="Direction"
            options={[
              { value: "row", label: "Row", icon: <ArrowRight className="size-3.5" /> },
              { value: "column", label: "Column", icon: <ArrowDown className="size-3.5" /> },
            ]}
          />
          <StyleToggle prop="flex-wrap" label="Wrap" options={[{ value: "nowrap", label: "No wrap" }, { value: "wrap", label: "Wrap" }]} />
        </>
      ) : null}
      {isGrid ? (
        <>
          <Row label="Columns">
            <TextInput
              value={colCount}
              numeric
              placeholder="3"
              ariaLabel="Columns"
              className="w-14 flex-none"
              onCommit={(v) => {
                const n = Math.min(12, Math.max(1, parseInt(v, 10) || 1));
                cols.set(`repeat(${n}, minmax(0, 1fr))`);
              }}
            />
            <TextInput value={cols.value} placeholder="1fr 1fr" numeric={false} ariaLabel="grid-template-columns" onCommit={(v) => cols.set(v || null)} />
          </Row>
          <StyleText prop="grid-template-rows" label="Rows" placeholder="auto" numeric={false} />
        </>
      ) : null}
      {isFlex || isGrid ? (
        <>
          <StyleSelect
            prop="justify-content"
            label="Justify"
            options={["flex-start", "center", "flex-end", "space-between", "space-around", "space-evenly", "stretch"].map((v) => ({ value: v, label: v }))}
          />
          <StyleSelect
            prop="align-items"
            label="Align"
            options={["stretch", "flex-start", "center", "flex-end", "baseline"].map((v) => ({ value: v, label: v }))}
          />
        </>
      ) : null}
      <div className="grid grid-cols-2 gap-x-2 gap-y-2">
        <StyleText prop="width" label="Width" />
        <StyleText prop="height" label="Height" />
        <StyleText prop="min-width" label="Min W" />
        <StyleText prop="max-width" label="Max W" placeholder="none" />
        <StyleText prop="min-height" label="Min H" />
        <StyleText prop="max-height" label="Max H" placeholder="none" />
      </div>
      <StyleSelect prop="overflow" label="Overflow" options={["visible", "hidden", "auto", "scroll", "clip"].map((v) => ({ value: v, label: v }))} keywords={["overflow", "scroll", "clip", "auto scroll"]} />
      <StyleText prop="aspect-ratio" label="Aspect" placeholder="16 / 9" numeric={false} />
      {isMedia ? (
        <StyleSelect prop="object-fit" label="Fit" options={["cover", "contain", "fill", "none", "scale-down"].map((v) => ({ value: v, label: v }))} />
      ) : null}
      <StyleSelect
        prop="align-self"
        label="Self align"
        options={["auto", "flex-start", "center", "flex-end", "stretch"].map((v) => ({ value: v, label: v }))}
      />
      <StyleText prop="flex" label="Flex" placeholder="0 1 auto" numeric={false} />
    </Section>
  );
}

function TypographySection({ defaultOpen }: { defaultOpen: boolean }) {
  const t = useStudioT();
  return (
    <Section title={t("studio.sec.typography")} defaultOpen={defaultOpen} keywords={["typography", "font", "text", "size", "weight", "line height", "letter spacing", "tracking", "alignment", "color", "decoration", "case", "style", "shadow", "spacing", "indent"]}>
      <StyleSelect prop="font-family" label="Font" options={FONT_OPTIONS} />
      <div className="grid grid-cols-2 gap-x-2 gap-y-2">
        <StyleText prop="font-size" label="Size" placeholder="16px" keywords={["font size", "text size"]} />
        <StyleSelect
          prop="font-weight"
          label="Weight"
          options={["300", "400", "500", "600", "700", "800", "900"].map((v) => ({ value: v, label: v }))}
        />
        <StyleText prop="line-height" label="Line h." placeholder="1.5" keywords={["line height", "leading"]} />
        <StyleText prop="letter-spacing" label="Tracking" placeholder="0" keywords={["letter spacing", "kerning", "tracking"]} />
      </div>
      <StyleColor prop="color" label="Color" />
      <StyleToggle
        prop="text-align"
        label="Align"
        options={[
          { value: "left", label: "Left", icon: <AlignLeft className="size-3.5" /> },
          { value: "center", label: "Center", icon: <AlignCenter className="size-3.5" /> },
          { value: "right", label: "Right", icon: <AlignRight className="size-3.5" /> },
          { value: "justify", label: "Justify", icon: <AlignJustify className="size-3.5" /> },
        ]}
      />
      <StyleToggle prop="font-style" label="Style" options={[{ value: "normal", label: "Normal" }, { value: "italic", label: "Italic", icon: <Italic className="size-3.5" /> }]} />
      <StyleSelect prop="text-transform" label="Case" options={["none", "uppercase", "lowercase", "capitalize"].map((v) => ({ value: v, label: v }))} />
      <StyleSelect prop="text-decoration" label="Decoration" options={["none", "underline", "line-through", "overline"].map((v) => ({ value: v, label: v }))} />
      <StyleText prop="text-shadow" label="Text shadow" placeholder="none" numeric={false} keywords={["text shadow", "shadow"]} />
    </Section>
  );
}

function BackgroundSection() {
  const t = useStudioT();
  const image = useStyle("background-image");
  const doc = useStudioStore((st) => st.doc);
  const tokenColors: ColorTokenSwatch[] = (doc.tokens ?? [])
    .filter((tk) => tk.kind === "color")
    .map((tk) => ({ name: tk.name, value: tk.value }));
  const gradient = React.useMemo(() => parseGradient(image.value), [image.value]);
  const urlMatch = image.value.match(/^url\(["']?(.*?)["']?\)$/);
  const mode = gradient ? "gradient" : urlMatch ? "image" : image.value ? "custom" : "none";
  // Live model: while the gradient editor is open, edits drive local state so
  // stop colors/text can stream without re-parsing the serialized CSS.
  const [g, setG] = React.useState<GradientModel>(gradient ?? DEFAULT_GRADIENT);
  const gRef = React.useRef(g);
  gRef.current = g;
  React.useEffect(() => {
    if (mode === "gradient" && gradient) {
      setG(gradient);
      return;
    }
    if (mode !== "gradient") setG(gradient ?? DEFAULT_GRADIENT);
  }, [mode, gradient]);
  const writeGradient = React.useCallback(
    (next: GradientModel) => {
      gRef.current = next;
      setG(next);
      image.set(serializeGradient(next));
    },
    [image],
  );
  const stopSwatch = (stop: GradientStop, fallback: string) => {
    const parsed = parseColorString(stop.color);
    return parsed.kind === "color" ? parsed.hex : fallback;
  };
  const setStop = (index: number, patch: Partial<GradientStop>) => {
    const next = gRef.current;
    const stops = next.stops.map((stop, i) => (i === index ? { ...stop, ...patch } : stop));
    writeGradient({ ...next, stops });
  };
  const angleControl = g.kind === "linear" ? (
    <Row label={t("preview.studio.gradAngle")}>
      <NumberSlider value={g.angle} min={0} max={360} suffix="°" ariaLabel={t("preview.studio.gradAngle")} onChange={(v) => writeGradient({ ...g, angle: v })} />
    </Row>
  ) : g.kind === "conic" ? (
    <Row label={t("preview.studio.gradAngle")}>
      <NumberSlider value={g.angle} min={0} max={360} suffix="°" ariaLabel={t("preview.studio.gradAngle")} onChange={(v) => writeGradient({ ...g, angle: v })} />
    </Row>
  ) : null;
  const centerControl =
    g.kind !== "linear" ? (
      <>
        <Row label={t("preview.studio.gradCenter")}>
          <NumberSlider value={g.posX} min={0} max={100} suffix="%" ariaLabel={t("preview.studio.gradCenter")} onChange={(v) => writeGradient({ ...g, posX: v })} />
        </Row>
        <Row label="Y">
          <NumberSlider value={g.posY} min={0} max={100} suffix="%" ariaLabel={`${t("preview.studio.gradCenter")} Y`} onChange={(v) => writeGradient({ ...g, posY: v })} />
        </Row>
      </>
    ) : null;
  return (
    <Section title={t("studio.sec.background")} defaultOpen={false} keywords={["background", "fill", "gradient", "image", "color", "cover", "contain", "repeat", "position", "attachment"]}>
      <StyleColor prop="background-color" label="Color" />
      <Row label="Fill">
        <SelectInput
          value={mode}
          ariaLabel="Background fill"
          options={[
            { value: "none", label: "None" },
            { value: "gradient", label: "Gradient" },
            { value: "image", label: "Image" },
            ...(mode === "custom" ? [{ value: "custom", label: "Custom" }] : []),
          ]}
          onChange={(v) => {
            if (v === "none") image.set(null);
            if (v === "gradient") writeGradient(g);
            if (v === "image") image.set("url(https://images.unsplash.com/photo-1519681393784-d120267933ba?w=1600&q=80)");
          }}
        />
      </Row>
      {mode === "gradient" ? (
        <div className="space-y-2 rounded-xl border border-[var(--border)] p-2">
          <div className="h-6 rounded-[7px]" style={{ backgroundImage: image.value }} />
          <div className="flex items-center gap-1.5">
            {GRADIENT_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                aria-label={`Apply gradient ${preset}`}
                onClick={() => image.set(preset)}
                className="h-5 flex-1 cursor-pointer rounded-md border border-white/30 shadow-2xs transition-transform hover:scale-105"
                style={{ backgroundImage: preset }}
              />
            ))}
          </div>
          <Row label="Type">
            <SelectInput
              value={g.kind}
              ariaLabel="Gradient type"
              options={[
                { value: "linear", label: "Linear" },
                { value: "radial", label: "Radial" },
                { value: "conic", label: "Conic" },
              ]}
              onChange={(v) => writeGradient({ ...g, kind: v as GradientModel["kind"] })}
            />
          </Row>
          {angleControl}
          {g.kind === "radial" ? (
            <Row label={t("preview.studio.gradShape")}>
              <SelectInput
                value={g.shape}
                ariaLabel={t("preview.studio.gradShape")}
                options={[{ value: "ellipse", label: "Ellipse" }, { value: "circle", label: "Circle" }]}
                onChange={(v) => writeGradient({ ...g, shape: v as GradientModel["shape"] })}
              />
            </Row>
          ) : null}
          {centerControl}
          <div className="space-y-1.5 rounded-[10px] border border-[var(--border)] p-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[10.5px] font-semibold text-[var(--muted-foreground)]">{t("preview.studio.gradStops")}</span>
              <button
                type="button"
                onClick={() => writeGradient(addGradientStop(gRef.current))}
                disabled={g.stops.length >= 12}
                aria-label={t("preview.studio.addStop")}
                title={t("preview.studio.addStop")}
                className="inline-flex items-center gap-1 rounded-[7px] border border-[var(--border)] bg-[var(--surface-2)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--muted-foreground)] transition-colors hover:border-[var(--border-strong)] hover:text-foreground disabled:opacity-40"
              >
                <Plus className="size-3" />
                {t("preview.studio.addStop")}
              </button>
            </div>
            {g.stops.map((stop, i) => (
              <div key={`${stop.pos}-${i}`} className="flex items-center gap-1.5">
                <div className="relative size-7 shrink-0">
                  <ColorInput
                    value={stop.color}
                    resolvedSwatch={stopSwatch(stop, stop.color)}
                    tokenColors={tokenColors}
                    onCommit={(v) => setStop(i, { color: v || stop.color })}
                    ariaLabel={`${t("preview.studio.gradStops")} ${i + 1}`}
                  />
                </div>
                <NumberSlider
                  value={stop.pos}
                  min={0}
                  max={100}
                  suffix="%"
                  ariaLabel={`${t("preview.studio.gradPosition")} ${i + 1}`}
                  onChange={(v) => setStop(i, { pos: v })}
                />
                <button
                  type="button"
                  onClick={() => writeGradient(removeGradientStop(gRef.current, i))}
                  disabled={g.stops.length <= 2}
                  aria-label={`${t("preview.studio.removeStop")} ${i + 1}`}
                  title={t("preview.studio.removeStop")}
                  className="grid size-6 shrink-0 place-items-center rounded-[7px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--surface-2)] hover:text-foreground disabled:opacity-30"
                >
                  <Trash2 className="size-3" />
                </button>
              </div>
            ))}
          </div>
        </div>
      ) : null}
      {mode === "image" ? (
        <>
          <Row label="Image URL">
            <TextInput value={urlMatch?.[1] ?? ""} placeholder="https://…" ariaLabel="Background image URL" onCommit={(v) => image.set(v ? `url(${v})` : null)} />
          </Row>
          {urlMatch && !isSafeAssetUrl(urlMatch[1] ?? "") ? <p className="text-[11px] text-[var(--destructive)]">{t("studio.field.invalidUrl")}</p> : null}
          <StyleSelect prop="background-size" label="Size" options={["cover", "contain", "auto", "100% 100%"].map((v) => ({ value: v, label: v }))} />
          <StyleSelect prop="background-position" label="Position" options={["center", "top", "bottom", "left", "right"].map((v) => ({ value: v, label: v }))} />
          <StyleSelect prop="background-repeat" label="Repeat" options={["no-repeat", "repeat", "repeat-x", "repeat-y"].map((v) => ({ value: v, label: v }))} />
        </>
      ) : null}
      <StyleText prop="background-image" label="CSS value" placeholder="none" numeric={false} keywords={["background image", "bg image", "image"]} />
    </Section>
  );
}

function BordersSection() {
  const t = useStudioT();
  const [corners, setCorners] = React.useState(false);
  const radius = useStyle("border-radius");
  return (
    <Section title={t("studio.sec.borders")} defaultOpen={false} keywords={["border", "radius", "corner", "corners", "outline", "stroke", "width", "style", "color", "dividers"]}>
      <div className="grid grid-cols-2 gap-x-2 gap-y-2">
        <StyleText prop="border-width" label="Width" placeholder="0" />
        <StyleSelect prop="border-style" label="Style" options={["none", "solid", "dashed", "dotted", "double"].map((v) => ({ value: v, label: v }))} />
      </div>
      <StyleColor prop="border-color" label="Color" />
      <StyleText prop="border" label="Shorthand" placeholder="1px solid #ddd" numeric={false} />
      <StyleText prop="border-radius" label="Radius" placeholder="0" keywords={["border radius", "radius", "corner radius", "rounded"]} />
      <div className="flex flex-wrap items-center gap-1">
        {["0px", "8px", "16px", "24px", "9999px"].map((r) => (
          <SmallButton key={r} active={radius.value === r} onClick={() => radius.set(r)}>
            {r === "9999px" ? "Pill" : r}
          </SmallButton>
        ))}
      </div>
      <button type="button" className="text-[11px] font-medium text-[var(--primary)] hover:underline" onClick={() => setCorners((c) => !c)}>
        {corners ? "− Individual corners" : "+ Individual corners"}
      </button>
      {corners ? (
        <div className="grid grid-cols-2 gap-x-2 gap-y-2">
          <StyleText prop="border-top-left-radius" label="Top-left" />
          <StyleText prop="border-top-right-radius" label="Top-right" />
          <StyleText prop="border-bottom-left-radius" label="Bottom-left" />
          <StyleText prop="border-bottom-right-radius" label="Bottom-right" />
        </div>
      ) : null}
      <StyleText prop="outline" label="Outline" placeholder="none" numeric={false} />
    </Section>
  );
}

function blurValue(value: string): number {
  const m = value.match(/blur\((\d+(?:\.\d+)?)px\)/);
  return m ? Number(m[1]) : 0;
}

function EffectsSection() {
  const t = useStudioT();
  const opacity = useStyle("opacity");
  const shadow = useStyle("box-shadow");
  const filter = useStyle("filter");
  const backdrop = useStyle("backdrop-filter");
  const setMany = useSetStyles();
  const knownShadow = SHADOWS.find((s) => s.value === shadow.value);
  return (
    <Section title={t("studio.sec.effects")} defaultOpen={false} keywords={["effects", "opacity", "shadow", "blur", "filter", "backdrop", "blend", "cursor", "glass", "brightness", "contrast", "saturate"]}>
      <Row label="Opacity" keywords={["opacity", "transparency", "fade"]}>
        <NumberSlider
          value={opacity.value === "" ? 1 : Number(opacity.value)}
          min={0}
          max={1}
          step={0.01}
          ariaLabel="Opacity"
          onChange={(v) => opacity.set(String(v))}
        />
      </Row>
      <Row label="Shadow">
        <SelectInput
          value={knownShadow ? shadow.value : shadow.value ? "__custom" : ""}
          ariaLabel="Shadow preset"
          options={[{ value: "", label: "—" }, ...SHADOWS, ...(shadow.value && !knownShadow ? [{ value: "__custom", label: "Custom" }] : [])]}
          onChange={(v) => v !== "__custom" && shadow.set(v || null)}
        />
      </Row>
      <StyleText prop="box-shadow" label="Shadow CSS" placeholder="none" numeric={false} keywords={["shadow", "box shadow", "elevation", "drop shadow"]} />
      <Row label="Blur">
        <NumberSlider
          value={blurValue(filter.value)}
          min={0}
          max={40}
          suffix="px"
          ariaLabel="Blur"
          onChange={(v) => filter.set(v ? `blur(${v}px)` : null)}
        />
      </Row>
      <Row label="Backdrop blur">
        <NumberSlider
          value={blurValue(backdrop.value)}
          min={0}
          max={40}
          suffix="px"
          ariaLabel="Backdrop blur"
          onChange={(v) =>
            setMany(
              { "backdrop-filter": v ? `blur(${v}px) saturate(140%)` : null, "-webkit-backdrop-filter": v ? `blur(${v}px) saturate(140%)` : null },
              "backdrop",
            )
          }
        />
      </Row>
      <StyleText prop="filter" label="Filter CSS" placeholder="none" numeric={false} keywords={["filter", "blur", "brightness", "contrast", "saturate", "grayscale"]} />
      <StyleSelect
        prop="mix-blend-mode"
        label="Blend"
        options={["normal", "multiply", "screen", "overlay", "darken", "lighten", "difference"].map((v) => ({ value: v, label: v }))}
      />
      <StyleSelect prop="cursor" label="Cursor" options={["auto", "pointer", "default", "text", "move", "not-allowed", "grab"].map((v) => ({ value: v, label: v }))} />
    </Section>
  );
}

function TransformSection() {
  const t = useStudioT();
  const translate = useStyle("translate");
  const rotate = useStyle("rotate");
  const scale = useStyle("scale");
  const [tx = "", ty = ""] = translate.value.split(/\s+/);
  return (
    <Section title={t("studio.sec.transform")} defaultOpen={false} keywords={["transform", "move", "translate", "rotate", "rotation", "scale", "origin", "skew", "perspective"]}>
      <Row label="Move X / Y">
        <TextInput value={tx === "none" ? "" : tx} numeric placeholder="0px" ariaLabel="Translate X" onCommit={(v) => translate.set(v || ty ? `${v || "0px"} ${ty || "0px"}` : null)} />
        <TextInput value={ty} numeric placeholder="0px" ariaLabel="Translate Y" onCommit={(v) => translate.set(tx || v ? `${tx && tx !== "none" ? tx : "0px"} ${v || "0px"}` : null)} />
      </Row>
      <Row label="Rotate">
        <NumberSlider
          value={parseFloat(rotate.value) || 0}
          min={-180}
          max={180}
          suffix="°"
          ariaLabel="Rotate"
          onChange={(v) => rotate.set(v ? `${v}deg` : null)}
        />
      </Row>
      <Row label="Scale">
        <NumberSlider value={scale.value ? parseFloat(scale.value) : 1} min={0.1} max={3} step={0.01} ariaLabel="Scale" onChange={(v) => scale.set(v === 1 ? null : String(v))} />
      </Row>
      <StyleSelect
        prop="transform-origin"
        label="Origin"
        options={["center", "top left", "top", "top right", "left", "right", "bottom left", "bottom", "bottom right"].map((v) => ({ value: v, label: v }))}
      />
      <StyleText prop="transform" label="Transform CSS" placeholder="none" numeric={false} keywords={["transform", "skew", "matrix", "3d"]} />
    </Section>
  );
}

function TransitionSection() {
  const t = useStudioT();
  const transition = useStyle("transition");
  const m = transition.value.match(/^([a-z-]+)\s+(\d+)ms\s+(.+?)(?:\s+(\d+)ms)?$/);
  const parsed = m ? { prop: m[1]!, duration: Number(m[2]), easing: m[3]!, delay: Number(m[4] ?? 0) } : null;
  const cur = parsed ?? { prop: "all", duration: 200, easing: "ease", delay: 0 };
  const write = (next: typeof cur) => transition.set(`${next.prop} ${next.duration}ms ${next.easing}${next.delay ? ` ${next.delay}ms` : ""}`);
  return (
    <Section title={t("studio.sec.transitions")} defaultOpen={false} keywords={["transition", "duration", "easing", "delay", "motion", "timing", "animate on hover"]}>
      {transition.value && !parsed ? null : (
        <>
          <Row label="Property">
            <SelectInput
              value={cur.prop}
              ariaLabel="Transition property"
              options={["all", "transform", "opacity", "background-color", "color", "box-shadow", "border-color"].map((v) => ({ value: v, label: v }))}
              onChange={(v) => write({ ...cur, prop: v })}
            />
          </Row>
          <Row label="Duration">
            <NumberSlider value={cur.duration} min={0} max={2000} step={10} suffix="ms" ariaLabel="Duration" onChange={(v) => write({ ...cur, duration: v })} />
          </Row>
          <Row label="Easing">
            <SelectInput value={cur.easing} ariaLabel="Easing" options={EASINGS} onChange={(v) => write({ ...cur, easing: v })} />
          </Row>
          <Row label="Delay">
            <NumberSlider value={cur.delay} min={0} max={2000} step={10} suffix="ms" ariaLabel="Delay" onChange={(v) => write({ ...cur, delay: v })} />
          </Row>
        </>
      )}
      <StyleText prop="transition" label="Transition CSS" placeholder="none" numeric={false} keywords={["transition", "duration", "easing"]} />
    </Section>
  );
}

function ResponsiveSection({ node, ids, bp }: { node: StudioNode; ids: string[]; bp: Breakpoint }) {
  const t = useStudioT();
  const state = useStudioStore((s) => s.editState);
  const commit = useStudioStore.getState().commit;
  const overrides = bp === "base" && state === "default" ? {} : (node.styles[bp]?.[state] ?? {});
  const icons: Record<Breakpoint, React.ReactNode> = {
    base: <Monitor className="size-3.5" />,
    tablet: <Tablet className="size-3.5" />,
    mobile: <Smartphone className="size-3.5" />,
  };
  return (
    <Section title={t("studio.sec.responsive")} defaultOpen={bp !== "base"} keywords={["responsive", "breakpoint", "mobile", "tablet", "desktop", "visibility", "hidden", "overrides", "screens", "device"]}>
      <Row label={t("studio.visibleOn")}>
        <div className="flex gap-1">
          {BREAKPOINTS.map((b) => {
            const hidden = ids.every((id) => useStudioStore.getState().doc.nodes[id]?.responsiveHidden?.[b]);
            return (
              <SmallButton
                key={b}
                active={!hidden}
                title={`${t(`studio.bp.${b}`)}: ${hidden ? t("studio.layers.hide") : t("studio.layers.show")}`}
                onClick={() =>
                  commit((d) => {
                    let next = d;
                    for (const id of ids) {
                      const current = { ...(next.nodes[id]?.responsiveHidden ?? {}) };
                      if (hidden) delete current[b];
                      else current[b] = true;
                      next = updateNode(next, id, { responsiveHidden: Object.keys(current).length ? current : undefined });
                    }
                    return next;
                  })
                }
                className={cn(hidden && "line-through opacity-60")}
              >
                {icons[b]}
              </SmallButton>
            );
          })}
        </div>
      </Row>
      {bp !== "base" || state !== "default" ? (
        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-[11.5px] font-medium text-foreground">{t("studio.overrides")}</span>
            {Object.keys(overrides).length ? (
              <SmallButton
                tone="danger"
                onClick={() =>
                  commit((d) => setStyles(d, ids, bp, state, Object.fromEntries(Object.keys(overrides).map((k) => [k, null]))))
                }
              >
                {t("studio.resetAll")}
              </SmallButton>
            ) : null}
          </div>
          {Object.keys(overrides).length === 0 ? (
            <p className="text-[11.5px] text-[var(--muted-foreground)]">{t("studio.noOverrides")}</p>
          ) : (
            Object.entries(overrides).map(([prop, value]) => (
              <div key={prop} className="flex items-center gap-2 rounded-[8px] bg-[var(--surface-2)] px-2 py-1 text-[11.5px]">
                <span className="size-1.5 rounded-full bg-[var(--primary)]" />
                <span className="font-mono text-foreground">{prop}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-[var(--muted-foreground)]">{value}</span>
                <button
                  type="button"
                  aria-label={`${t("studio.reset")} ${prop}`}
                  title={t("studio.reset")}
                  onClick={() => commit((d) => setStyles(d, ids, bp, state, { [prop]: null }))}
                  className="text-[var(--muted-foreground)] hover:text-[var(--destructive)]"
                >
                  <Trash2 className="size-3" />
                </button>
              </div>
            ))
          )}
        </div>
      ) : null}
    </Section>
  );
}

/** Advanced: raw HTML attributes and custom CSS variables on a single element. */
function AdvancedSection({ node }: { node: StudioNode }) {
  const t = useStudioT();
  const commit = useStudioStore.getState().commit;
  const [attrDraft, setAttrDraft] = React.useState({ name: "", value: "" });
  const [varDraft, setVarDraft] = React.useState({ name: "", value: "" });
  const [attrKey, setAttrKey] = React.useState(0);
  const [varKey, setVarKey] = React.useState(0);

  const addAttr = () => {
    const name = attrDraft.name.trim().toLowerCase();
    if (!name) return;
    const next = sanitizeAttributes({ ...node.attributes, [name]: attrDraft.value.trim() });
    if (!next[name]) return; // rejected by the validator
    commit((d) => updateNode(d, node.id, { attributes: next }));
    setAttrDraft({ name: "", value: "" });
    setAttrKey((k) => k + 1);
  };
  const addVar = () => {
    const name = varDraft.name.trim().toLowerCase();
    if (!name.startsWith("--")) return;
    const next = sanitizeCssVars({ ...node.cssVars, [name]: varDraft.value.trim() });
    if (!next[name]) return;
    commit((d) => updateNode(d, node.id, { cssVars: next }));
    setVarDraft({ name: "", value: "" });
    setVarKey((k) => k + 1);
  };

  const attrEntries = Object.entries(node.attributes ?? {});
  const varEntries = Object.entries(node.cssVars ?? {});
  const iconBtn =
    "grid size-7 shrink-0 place-items-center rounded-lg border border-[var(--border)] text-[var(--muted-foreground)] transition-colors hover:border-[var(--primary)]/50 hover:text-[var(--primary)] disabled:opacity-40";

  return (
    <Section title={t("studio.sec.advanced")} defaultOpen={false} keywords={["advanced", "css", "variables", "attributes", "html", "aria", "data", "class", "id", "custom", "developer"]}>
      <p className="px-0.5 text-[11px] leading-snug text-[var(--muted-foreground)]">{t("studio.attrHint")}</p>
      {attrEntries.map(([key, value]) => (
        <Row key={key} label={key}>
          <div className="flex items-center gap-1.5">
            <TextInput
              value={value}
              onCommit={(v) =>
                commit((d) =>
                  updateNode(d, node.id, {
                    attributes: sanitizeAttributes(v.trim() ? { ...node.attributes, [key]: v } : Object.fromEntries(attrEntries.filter(([k]) => k !== key))),
                  }),
                )
              }
              ariaLabel={key}
            />
            <button
              type="button"
              aria-label={`${t("studio.field.remove")}: ${key}`}
              title={t("studio.field.remove")}
              onClick={() => commit((d) => updateNode(d, node.id, { attributes: Object.fromEntries(attrEntries.filter(([k]) => k !== key)) }))}
              className={cn(iconBtn, "hover:text-[var(--destructive)]")}
            >
              <Trash2 className="size-3.5" />
            </button>
          </div>
        </Row>
      ))}
      <div className="flex items-center gap-1.5">
        <TextInput
          key={`attr-name-${attrKey}`}
          value={attrDraft.name}
          live
          onCommit={(v) => setAttrDraft((prev) => ({ ...prev, name: v }))}
          placeholder={t("studio.attrName")}
          ariaLabel={t("studio.attrName")}
        />
        <TextInput
          key={`attr-value-${attrKey}`}
          value={attrDraft.value}
          live
          onCommit={(v) => setAttrDraft((prev) => ({ ...prev, value: v }))}
          placeholder="value"
          ariaLabel="value"
        />
        <button
          type="button"
          aria-label={t("studio.attrAdd")}
          title={t("studio.attrAdd")}
          onClick={addAttr}
          disabled={!attrDraft.name.trim()}
          className={iconBtn}
        >
          <Plus className="size-3.5" />
        </button>
      </div>

      <p className="px-0.5 pt-1 text-[11px] leading-snug text-[var(--muted-foreground)]">{t("studio.cssVarsHint")}</p>
      {varEntries.map(([key, value]) => (
        <Row key={key} label={key}>
          <div className="flex items-center gap-1.5">
            <TextInput
              value={value}
              onCommit={(v) =>
                commit((d) =>
                  updateNode(d, node.id, {
                    cssVars: sanitizeCssVars(v.trim() ? { ...node.cssVars, [key]: v } : Object.fromEntries(varEntries.filter(([k]) => k !== key))),
                  }),
                )
              }
              ariaLabel={key}
            />
            <button
              type="button"
              aria-label={`${t("studio.field.remove")}: ${key}`}
              title={t("studio.field.remove")}
              onClick={() => commit((d) => updateNode(d, node.id, { cssVars: Object.fromEntries(varEntries.filter(([k]) => k !== key)) }))}
              className={cn(iconBtn, "hover:text-[var(--destructive)]")}
            >
              <Trash2 className="size-3.5" />
            </button>
          </div>
        </Row>
      ))}
      <div className="flex items-center gap-1.5">
        <TextInput
          key={`var-name-${varKey}`}
          value={varDraft.name}
          live
          onCommit={(v) => setVarDraft((prev) => ({ ...prev, name: v }))}
          placeholder="--brand-color"
          ariaLabel={t("studio.cssVarName")}
        />
        <TextInput
          key={`var-value-${varKey}`}
          value={varDraft.value}
          live
          onCommit={(v) => setVarDraft((prev) => ({ ...prev, value: v }))}
          placeholder="#5a45f2"
          ariaLabel="value"
        />
        <button
          type="button"
          aria-label={t("studio.cssVarsAdd")}
          title={t("studio.cssVarsAdd")}
          onClick={addVar}
          disabled={!varDraft.name.trim().startsWith("--")}
          className={iconBtn}
        >
          <Plus className="size-3.5" />
        </button>
      </div>
    </Section>
  );
}
