// Binds inspector controls to the selected nodes at the active breakpoint/state.

import * as React from "react";
import { resolveDecl, styleSource } from "../engine/document";
import type { Breakpoint, StudioNode, StyleState } from "../engine/types";
import { useStudioT } from "../i18n";
import { applyStudioStyles, useStudioStore } from "../state/store";
import { ColorInput, Row, SelectInput, SourceDot, TextInput, ToggleGroup, type SourceKind } from "../ui/controls";
import type { ColorTokenSwatch } from "@/features/preview/StudioColorStudio";

export interface StyleCtxValue {
  ids: string[];
  node: StudioNode;
  bp: Breakpoint;
  state: StyleState;
}

export const StyleCtx = React.createContext<StyleCtxValue | null>(null);

export function useStyleCtx(): StyleCtxValue {
  const ctx = React.useContext(StyleCtx);
  if (!ctx) throw new Error("StyleCtx missing");
  return ctx;
}

export function useStyle(prop: string): {
  value: string;
  source: SourceKind;
  sourceTitle: string;
  set: (value: string | null) => void;
} {
  const { ids, node, bp, state } = useStyleCtx();
  const responsiveOverride = useStudioStore((s) => s.responsiveOverride);
  const t = useStudioT();
  const value = resolveDecl(node, bp, state)[prop] ?? "";
  const effectiveBp = responsiveOverride ? bp : "base";
  const src = styleSource(node, effectiveBp, state, prop);
  const sourceTitle =
    src.kind === "set"
      ? t("studio.src.set")
      : src.kind === "inherited"
        ? t("studio.src.inherited", {
            from: `${t(`studio.bp.${src.from}`)}${src.state !== "default" ? ` · ${t(`studio.state.${src.state}`)}` : src.state !== state ? ` · ${t("studio.state.default")}` : ""}`,
          })
        : t("studio.src.unset");
  const set = React.useCallback(
    (next: string | null) => {
      const store = useStudioStore.getState();
      const targetBp = store.responsiveOverride ? bp : "base";
      store.commit((d) => applyStudioStyles(d, ids, bp, state, { [prop]: next }, store.responsiveOverride), {
        coalesce: `${ids.join(",")}|${targetBp}|${state}|${prop}`,
      });
    },
    [ids, bp, state, prop],
  );
  return { value, source: src.kind, sourceTitle, set };
}

export function useSetStyles(): (decl: Record<string, string | null>, coalesce?: string) => void {
  const { ids, bp, state } = useStyleCtx();
  return React.useCallback(
    (decl, coalesce) => {
      const store = useStudioStore.getState();
      const targetBp = store.responsiveOverride ? bp : "base";
      store.commit(
        (d) => applyStudioStyles(d, ids, bp, state, decl, store.responsiveOverride),
        coalesce ? { coalesce: `${ids.join(",")}|${targetBp}|${state}|${coalesce}` } : undefined,
      );
    },
    [ids, bp, state],
  );
}

function Dot({ prop }: { prop: string }) {
  const { source, sourceTitle, set } = useStyle(prop);
  return <SourceDot kind={source} title={sourceTitle} onReset={() => set(null)} />;
}

export function StyleText({ prop, label, placeholder, numeric = true, keywords }: { prop: string; label: string; placeholder?: string; numeric?: boolean; keywords?: readonly string[] }) {
  const { value, set } = useStyle(prop);
  return (
    <Row label={label} source={<Dot prop={prop} />} keywords={keywords}>
      <TextInput value={value} onCommit={(v) => set(v || null)} placeholder={placeholder ?? "auto"} numeric={numeric} ariaLabel={label} />
    </Row>
  );
}

export function StyleSelect({ prop, label, options, keywords }: { prop: string; label: string; options: { value: string; label: string }[]; keywords?: readonly string[] }) {
  const { value, set } = useStyle(prop);
  return (
    <Row label={label} source={<Dot prop={prop} />} keywords={keywords}>
      <SelectInput value={value} onChange={(v) => set(v || null)} options={[{ value: "", label: "—" }, ...options]} ariaLabel={label} />
    </Row>
  );
}

export function StyleColor({ prop, label, keywords }: { prop: string; label: string; keywords?: readonly string[] }) {
  const { value, set } = useStyle(prop);
  const tokens = useStudioStore((s) => s.doc.tokens);
  // A var(--hs-tok-*) value shows the token's literal color in the swatch.
  const resolved = React.useMemo(() => {
    const match = value.match(/^var\(\s*(--[\w-]+)\s*\)$/);
    if (!match) return value;
    const token = (tokens ?? []).find((t) => t.varName === match[1]);
    return token?.value ?? value;
  }, [value, tokens]);
  const tokenColors = React.useMemo<ColorTokenSwatch[]>(
    () => (tokens ?? []).filter((t) => t.kind === "color").map((t) => ({ name: t.name, value: t.value })),
    [tokens],
  );
  return (
    <Row label={label} source={<Dot prop={prop} />} keywords={keywords}>
      <ColorInput
        value={value}
        resolvedSwatch={resolved}
        tokenColors={tokenColors}
        onCommit={(v) => set(v || null)}
        ariaLabel={label}
      />
    </Row>
  );
}

export function StyleToggle({
  prop,
  label,
  options,
  keywords,
}: {
  prop: string;
  label: string;
  options: { value: string; label: string; icon?: React.ReactNode }[];
  keywords?: readonly string[];
}) {
  const { value, set } = useStyle(prop);
  return (
    <Row label={label} source={<Dot prop={prop} />} keywords={keywords}>
      <ToggleGroup value={value} options={options} onChange={(v) => set(v || null)} ariaLabel={label} />
    </Row>
  );
}

/** Four-side box (padding / margin) with a combined shorthand input. */
export function BoxSides({ base, label }: { base: "padding" | "margin"; label: string }) {
  const sides = ["top", "right", "bottom", "left"] as const;
  const shorthand = useStyle(base);
  const top = useStyle(`${base}-top`);
  const right = useStyle(`${base}-right`);
  const bottom = useStyle(`${base}-bottom`);
  const left = useStyle(`${base}-left`);
  const map = { top, right, bottom, left };
  const parsed = parseBox(shorthand.value);
  const anySet = [shorthand, top, right, bottom, left].find((s) => s.source === "set");
  const anyInherited = [shorthand, top, right, bottom, left].find((s) => s.source === "inherited");
  const setAll = useSetStyles();
  return (
    <div className="space-y-1">
      <Row
        label={label}
        keywords={[base === "padding" ? "padding" : "margin", "spacing", "box model"]}
        source={
          <SourceDot
            kind={anySet ? "set" : anyInherited ? "inherited" : "unset"}
            title={(anySet ?? anyInherited ?? shorthand).sourceTitle}
            onReset={() => setAll({ [base]: null, [`${base}-top`]: null, [`${base}-right`]: null, [`${base}-bottom`]: null, [`${base}-left`]: null })}
          />
        }
      >
        <TextInput
          value={shorthand.value}
          numeric
          placeholder="0 / 8px 16px"
          ariaLabel={label}
          onCommit={(v) => setAll({ [base]: v || null, [`${base}-top`]: null, [`${base}-right`]: null, [`${base}-bottom`]: null, [`${base}-left`]: null }, base)}
        />
      </Row>
      <div className="grid grid-cols-4 gap-1 pl-[92px]">
        {sides.map((side, i) => (
          <TextInput
            key={side}
            numeric
            value={map[side].value || parsed[i] || ""}
            placeholder={side[0]!.toUpperCase()}
            ariaLabel={`${label} ${side}`}
            className="px-1 text-center"
            onCommit={(v) => map[side].set(v || null)}
          />
        ))}
      </div>
    </div>
  );
}

export function parseBox(value: string): [string, string, string, string] {
  const parts = value.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return ["", "", "", ""];
  if (parts.length === 1) return [parts[0]!, parts[0]!, parts[0]!, parts[0]!];
  if (parts.length === 2) return [parts[0]!, parts[1]!, parts[0]!, parts[1]!];
  if (parts.length === 3) return [parts[0]!, parts[1]!, parts[2]!, parts[1]!];
  return [parts[0]!, parts[1]!, parts[2]!, parts[3]!];
}
