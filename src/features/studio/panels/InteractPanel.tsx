import { Play, Plus, Trash2 } from "lucide-react";
import * as React from "react";
import { DEFAULT_ANIMATION, updateNode } from "../engine/document";
import { STYLE_STATES, type Keyframe, type NodeAnimation, type StyleState } from "../engine/types";
import { useStudioT } from "../i18n";
import { useStudioStore } from "../state/store";
import { NumberSlider, Row, Section, SelectInput, SmallButton } from "../ui/controls";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

const PRESETS: NodeAnimation["preset"][] = ["fade", "slide-up", "slide-down", "slide-left", "slide-right", "scale", "rotate", "blur", "custom"];
const PRESET_LABEL: Record<string, string> = {
  fade: "Fade",
  "slide-up": "Slide up",
  "slide-down": "Slide down",
  "slide-left": "Slide left",
  "slide-right": "Slide right",
  scale: "Scale",
  rotate: "Rotate",
  blur: "Blur",
  custom: "Custom",
};
const EASINGS = [
  { value: "cubic-bezier(0.22, 1, 0.36, 1)", label: "Smooth (OpenHarnex)" },
  { value: "ease", label: "Ease" },
  { value: "ease-out", label: "Ease out" },
  { value: "ease-in-out", label: "Ease in-out" },
  { value: "linear", label: "Linear" },
  { value: "cubic-bezier(0.34, 1.56, 0.64, 1)", label: "Spring overshoot" },
  { value: "cubic-bezier(0.7, 0, 0.84, 0)", label: "Expo in" },
];

export function InteractPanel() {
  const t = useStudioT();
  const selection = useStudioStore((s) => s.selection);
  const doc = useStudioStore((s) => s.doc);
  const editState = useStudioStore((s) => s.editState);
  const node = selection.length === 1 ? doc.nodes[selection[0]!] : undefined;

  return (
    <div>
      <Section title={t("studio.sec.states")}>
        <p className="text-[11.5px] leading-snug text-[var(--muted-foreground)]">{t("studio.states.hint")}</p>
        <div className="grid grid-cols-3 gap-1">
          {STYLE_STATES.map((state) => {
            const count = node
              ? Object.values(node.styles).reduce((sum, states) => sum + Object.keys(states?.[state as StyleState] ?? {}).length, 0)
              : 0;
            return (
              <button
                key={state}
                type="button"
                aria-pressed={editState === state}
                onClick={() => {
                  useStudioStore.getState().setEditState(state);
                  if (state !== "default") useStudioStore.getState().setRightTab("design");
                }}
                className={cn(
                  "flex h-8 items-center justify-center gap-1 rounded-[9px] border text-[11.5px] font-medium transition-colors",
                  editState === state
                    ? "border-[var(--primary)] bg-[var(--primary-soft)] text-[var(--primary)]"
                    : "border-[var(--border)] bg-[var(--surface-1)] text-[var(--muted-foreground)] hover:bg-[var(--hx-hover)] hover:text-foreground",
                )}
              >
                <span>{t(`studio.state.${state}`)}</span>
                {count && state !== "default" ? <span className="rounded-full bg-[var(--primary)] px-1 text-[9.5px] text-white">{count}</span> : null}
              </button>
            );
          })}
        </div>
      </Section>
      {node ? (
        <AnimationSection key={node.id} nodeId={node.id} animation={node.animation} hasChildren={node.children.length > 0} />
      ) : (
        <p className="px-4 py-6 text-center text-[12px] text-[var(--muted-foreground)]">{t("studio.noSelection")}</p>
      )}
    </div>
  );
}

function AnimationSection({ nodeId, animation, hasChildren }: { nodeId: string; animation?: NodeAnimation; hasChildren: boolean }) {
  const t = useStudioT();
  const store = useStudioStore.getState;
  const write = (next: NodeAnimation | undefined, coalesce?: string) =>
    store().commit((d) => updateNode(d, nodeId, { animation: next }), coalesce ? { coalesce: `anim|${nodeId}|${coalesce}` } : undefined);

  if (!animation) {
    return (
      <Section title={t("studio.sec.animation")}>
        <p className="text-[11.5px] text-[var(--muted-foreground)]">{t("studio.anim.none")}</p>
        <SmallButton tone="primary" onClick={() => write({ ...DEFAULT_ANIMATION })}>
          <Plus className="size-3" /> {t("studio.anim.add")}
        </SmallButton>
      </Section>
    );
  }
  const a = animation;
  const set = (patch: Partial<NodeAnimation>, coalesce?: string) => write({ ...a, ...patch }, coalesce);

  return (
    <Section
      title={t("studio.sec.animation")}
      right={
        <div className="flex gap-1">
          <SmallButton title={t("studio.anim.play")} onClick={() => store().playAnimation(nodeId)}>
            <Play className="size-3" /> {t("studio.anim.play")}
          </SmallButton>
          <SmallButton tone="danger" title={t("studio.anim.remove")} onClick={() => write(undefined)}>
            <Trash2 className="size-3" />
          </SmallButton>
        </div>
      }
    >
      <div className="grid grid-cols-3 gap-1">
        {PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            aria-pressed={a.preset === preset}
            onClick={() =>
              set(
                preset === "custom" && !a.keyframes?.length
                  ? { preset, keyframes: [{ offset: 0, opacity: 0, y: 24 }, { offset: 100, opacity: 1, y: 0 }] }
                  : { preset },
              )
            }
            className={cn(
              "h-8 rounded-[9px] border text-[11.5px] transition-colors",
              a.preset === preset
                ? "border-[var(--primary)] bg-[var(--primary-soft)] font-semibold text-[var(--primary)]"
                : "border-[var(--border)] bg-[var(--surface-1)] text-[var(--muted-foreground)] hover:bg-[var(--hx-hover)] hover:text-foreground",
            )}
          >
            {PRESET_LABEL[preset]}
          </button>
        ))}
      </div>
      <Row label={t("studio.anim.trigger")}>
        <SelectInput
          value={a.trigger}
          ariaLabel={t("studio.anim.trigger")}
          options={(["load", "inView", "hover", "click"] as const).map((v) => ({ value: v, label: t(`studio.anim.trigger.${v}`) }))}
          onChange={(v) => set({ trigger: v as NodeAnimation["trigger"] })}
        />
      </Row>
      <Row label={t("studio.anim.duration")}>
        <NumberSlider value={a.duration} min={50} max={4000} step={10} suffix="ms" ariaLabel={t("studio.anim.duration")} onChange={(v) => set({ duration: v }, "duration")} />
      </Row>
      <Row label={t("studio.anim.delay")}>
        <NumberSlider value={a.delay} min={0} max={4000} step={10} suffix="ms" ariaLabel={t("studio.anim.delay")} onChange={(v) => set({ delay: v }, "delay")} />
      </Row>
      <Row label={t("studio.anim.easing")}>
        <SelectInput value={a.easing} ariaLabel={t("studio.anim.easing")} options={EASINGS} onChange={(v) => set({ easing: v })} />
      </Row>
      {a.preset.startsWith("slide") ? (
        <Row label={t("studio.anim.distance")}>
          <NumberSlider value={a.distance} min={0} max={400} suffix="px" ariaLabel={t("studio.anim.distance")} onChange={(v) => set({ distance: v }, "distance")} />
        </Row>
      ) : null}
      <Row label={t("studio.anim.repeat")}>
        <NumberSlider
          value={a.iterations === 0 ? 10 : a.iterations}
          min={1}
          max={10}
          ariaLabel={t("studio.anim.repeat")}
          onChange={(v) => set({ iterations: v }, "iterations")}
        />
      </Row>
      <label className="flex items-center justify-between text-[11.5px] text-[var(--muted-foreground)]">
        {t("studio.anim.infinite")}
        <Switch checked={a.iterations === 0} onCheckedChange={(v) => set({ iterations: v ? 0 : 1 })} />
      </label>
      <Row label={t("studio.anim.direction")}>
        <SelectInput
          value={a.direction}
          ariaLabel={t("studio.anim.direction")}
          options={["normal", "reverse", "alternate", "alternate-reverse"].map((v) => ({ value: v, label: v }))}
          onChange={(v) => set({ direction: v as NodeAnimation["direction"] })}
        />
      </Row>
      {hasChildren ? (
        <Row label={t("studio.anim.stagger")}>
          <NumberSlider value={a.stagger} min={0} max={1000} step={10} suffix="ms" ariaLabel={t("studio.anim.stagger")} onChange={(v) => set({ stagger: v }, "stagger")} />
        </Row>
      ) : null}
      {a.preset === "custom" ? <KeyframeTimeline animation={a} onChange={(keyframes, coalesce) => set({ keyframes }, coalesce)} /> : null}
    </Section>
  );
}

const KEY_FIELDS: { key: keyof Omit<Keyframe, "offset">; label: string; min: number; max: number; step: number; suffix: string }[] = [
  { key: "opacity", label: "Opacity", min: 0, max: 1, step: 0.01, suffix: "" },
  { key: "x", label: "Move X", min: -400, max: 400, step: 1, suffix: "px" },
  { key: "y", label: "Move Y", min: -400, max: 400, step: 1, suffix: "px" },
  { key: "scale", label: "Scale", min: 0, max: 3, step: 0.01, suffix: "" },
  { key: "rotate", label: "Rotate", min: -360, max: 360, step: 1, suffix: "°" },
  { key: "blur", label: "Blur", min: 0, max: 40, step: 1, suffix: "px" },
];

function KeyframeTimeline({ animation, onChange }: { animation: NodeAnimation; onChange: (keyframes: Keyframe[], coalesce?: string) => void }) {
  const t = useStudioT();
  const frames = animation.keyframes ?? [];
  const [active, setActive] = React.useState(0);
  const trackRef = React.useRef<HTMLDivElement | null>(null);
  const current = frames[Math.min(active, frames.length - 1)];

  const offsetAt = (clientX: number) => {
    const r = trackRef.current!.getBoundingClientRect();
    return Math.round(Math.min(100, Math.max(0, ((clientX - r.left) / r.width) * 100)));
  };

  const update = (index: number, patch: Partial<Keyframe>, coalesce?: string) => {
    const next = frames.map((f, i) => (i === index ? { ...f, ...patch } : f));
    onChange(next, coalesce);
  };

  return (
    <div className="space-y-2 rounded-[10px] border border-[var(--border)] p-2">
      <div className="flex items-center justify-between">
        <span className="text-[11.5px] font-medium">{t("studio.anim.timeline")}</span>
        <span className="font-mono text-[10.5px] text-[var(--muted-foreground)]">{animation.duration}ms</span>
      </div>
      <div
        ref={trackRef}
        role="slider"
        aria-label={t("studio.anim.timeline")}
        aria-valuenow={current?.offset ?? 0}
        tabIndex={0}
        className="relative h-8 cursor-copy rounded-[8px] bg-[var(--surface-2)]"
        onPointerDown={(e) => {
          if (e.target !== e.currentTarget) return;
          const offset = offsetAt(e.clientX);
          const next = [...frames, { offset, opacity: 1 }].sort((x, y) => x.offset - y.offset).slice(0, 12);
          onChange(next);
          setActive(next.findIndex((f) => f.offset === offset));
        }}
      >
        <div className="pointer-events-none absolute inset-x-2 top-1/2 h-px bg-[var(--border-strong)]" />
        {[0, 25, 50, 75, 100].map((tick) => (
          <span key={tick} className="pointer-events-none absolute bottom-0.5 -translate-x-1/2 font-mono text-[8.5px] text-[var(--faint)]" style={{ left: `${tick}%` }}>
            {tick}
          </span>
        ))}
        {frames.map((frame, i) => (
          <button
            key={i}
            type="button"
            aria-label={`Keyframe ${frame.offset}%`}
            onPointerDown={(e) => {
              e.stopPropagation();
              setActive(i);
              const el = e.currentTarget;
              el.setPointerCapture(e.pointerId);
              const move = (ev: PointerEvent) => update(i, { offset: offsetAt(ev.clientX) }, `kf-${i}`);
              const up = () => {
                el.removeEventListener("pointermove", move);
                el.removeEventListener("pointerup", up);
              };
              el.addEventListener("pointermove", move);
              el.addEventListener("pointerup", up);
            }}
            className={cn(
              "absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[2px] border-2 transition-colors",
              i === active ? "border-[var(--primary)] bg-[var(--primary)]" : "border-[var(--primary)] bg-[var(--surface-1)]",
            )}
            style={{ left: `${frame.offset}%` }}
          />
        ))}
      </div>
      <p className="text-[10.5px] text-[var(--muted-foreground)]">{t("studio.anim.timelineHint")}</p>
      {current ? (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="font-mono text-[11px] text-[var(--primary)]">@ {current.offset}%</span>
            {frames.length > 2 ? (
              <SmallButton
                tone="danger"
                title={t("studio.anim.removeKey")}
                onClick={() => {
                  onChange(frames.filter((_, i) => i !== active));
                  setActive(0);
                }}
              >
                <Trash2 className="size-3" />
              </SmallButton>
            ) : null}
          </div>
          {KEY_FIELDS.map((field) => (
            <Row key={field.key} label={field.label}>
              <NumberSlider
                value={current[field.key] ?? (field.key === "opacity" || field.key === "scale" ? 1 : 0)}
                min={field.min}
                max={field.max}
                step={field.step}
                suffix={field.suffix}
                ariaLabel={field.label}
                onChange={(v) => update(active, { [field.key]: v }, `kf-${active}-${field.key}`)}
              />
            </Row>
          ))}
        </div>
      ) : null}
    </div>
  );
}
