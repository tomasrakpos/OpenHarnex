// Harnex Studio — gradient model + CSS serialization/parsing (pure, no React).
//
// Used by the DesignPanel background gradient editor and covered by
// tests/studioGradient.test.ts. Tolerant parser: understands linear, radial
// and conic gradients with arbitrary stops, angles and positions; returns
// null for anything it cannot safely round-trip.

export interface GradientStop {
  /** Any CSS color the value sanitizer accepts (hex, rgb(a), hsl(a), …). */
  color: string;
  /** Position along the gradient axis, 0–100. */
  pos: number;
}

export type GradientKind = "linear" | "radial" | "conic";

export interface GradientModel {
  kind: GradientKind;
  /** Linear/conic angle in degrees (conic = `from` angle). */
  angle: number;
  /** Radial shape. */
  shape: "circle" | "ellipse";
  /** Radial/conic center, percentages. */
  posX: number;
  posY: number;
  /** Sorted by pos; at least two stops. */
  stops: GradientStop[];
}

export const DEFAULT_GRADIENT: GradientModel = {
  kind: "linear",
  angle: 135,
  shape: "circle",
  posX: 50,
  posY: 50,
  stops: [
    { color: "#5a45f2", pos: 0 },
    { color: "#0e9bab", pos: 100 },
  ],
};

const clampPct = (v: number): number => Math.max(0, Math.min(100, Math.round(v * 10) / 10));
const clampDeg = (v: number): number => (((Math.round(v) % 360) + 360) % 360);

/** Split on commas that are NOT inside parentheses (rgba commas). */
function splitTopLevel(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of input) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** Parse one "color [position]" stop; position defaults by even distribution. */
function parseStop(token: string, index: number, total: number): GradientStop | null {
  const trimmed = token.trim();
  if (!trimmed) return null;
  const posMatch = trimmed.match(/^(.*?)\s+(-?[\d.]+)%\s*$/);
  if (posMatch) {
    const color = posMatch[1]!.trim();
    if (!color) return null;
    return { color, pos: clampPct(parseFloat(posMatch[2]!)) };
  }
  const fallback = total > 1 ? (index / (total - 1)) * 100 : 0;
  return { color: trimmed, pos: clampPct(fallback) };
}

function parseStops(list: string): GradientStop[] | null {
  const tokens = splitTopLevel(list);
  if (tokens.length < 2) return null;
  const stops = tokens
    .map((token, i) => parseStop(token, i, tokens.length))
    .filter((stop): stop is GradientStop => !!stop);
  if (stops.length < 2) return null;
  return stops.sort((a, b) => a.pos - b.pos);
}

const DEG_UNITS = "(deg|turn|rad)?";

function toDegrees(value: number, unit: string | undefined): number {
  const u = (unit ?? "deg").toLowerCase();
  if (u === "turn") return value * 360;
  if (u === "rad") return (value * 180) / Math.PI;
  return value;
}

/** "135deg" | "0.75turn" | "2rad" | "to right" | "to bottom left" → degrees. */
const TO_ANGLES: Record<string, number> = {
  "to top": 0,
  "to right": 90,
  "to bottom": 180,
  "to left": 270,
  "to top right": 45,
  "to right top": 45,
  "to bottom right": 135,
  "to right bottom": 135,
  "to bottom left": 225,
  "to left bottom": 225,
  "to top left": 315,
  "to left top": 315,
};

function parseLinearMeta(chunk: string): { angle: number } | null {
  const trimmed = chunk.trim();
  const degMatch = trimmed.match(new RegExp(`^(-?[\\d.]+)${DEG_UNITS}$`, "i"));
  if (degMatch) {
    const value = parseFloat(degMatch[1]!);
    if (Number.isFinite(value)) return { angle: toDegrees(value, degMatch[2]) };
  }
  const toMatch = trimmed.match(/^to\s+(top|right|bottom|left)(?:\s+(top|right|bottom|left))?$/i);
  if (toMatch) {
    const angle = TO_ANGLES[trimmed.toLowerCase().replace(/\s+/g, " ")];
    if (angle !== undefined) return { angle };
  }
  return null;
}

/** "at 50% 50%" → center; also detects circle/ellipse shape. */
function parseCenterMeta(meta: string): { shape?: "circle" | "ellipse"; posX?: number; posY?: number } {
  const out: { shape?: "circle" | "ellipse"; posX?: number; posY?: number } = {};
  const shapeMatch = meta.match(/^(circle|ellipse)\b/i);
  if (shapeMatch) out.shape = shapeMatch[1]!.toLowerCase() as "circle" | "ellipse";
  const atMatch = meta.match(/\bat\s+(-?[\d.]+)%\s+(-?[\d.]+)%/i);
  if (atMatch) {
    out.posX = clampPct(parseFloat(atMatch[1]!));
    out.posY = clampPct(parseFloat(atMatch[2]!));
  }
  return out;
}

/** Parse a CSS gradient string into the editable model, or null. */
export function parseGradient(raw: string): GradientModel | null {
  const value = (raw || "").trim();
  if (!value) return null;

  const linear = value.match(/^linear-gradient\((.*)\)$/i);
  if (linear) {
    const chunks = splitTopLevel(linear[1]!);
    let angle = 135;
    let stopList = chunks.join(", ");
    if (chunks.length >= 2) {
      const meta = parseLinearMeta(chunks[0]!);
      if (meta) {
        angle = meta.angle;
        stopList = chunks.slice(1).join(", ");
      }
    }
    const stops = parseStops(stopList);
    if (!stops) return null;
    return { kind: "linear", angle: clampDeg(angle), shape: "circle", posX: 50, posY: 50, stops };
  }

  const radial = value.match(/^radial-gradient\((.*)\)$/i);
  if (radial) {
    const chunks = splitTopLevel(radial[1]!);
    let meta: { shape?: "circle" | "ellipse"; posX?: number; posY?: number } = {};
    let stopList = chunks.join(", ");
    // A leading chunk is metadata when it starts with shape/center/size syntax,
    // never when it starts with a color (#, rgb(, hsl(, or a color name that
    // does not match the metadata prefixes below).
    if (chunks.length >= 2 && /^(circle|ellipse|at\b|closest-|farthest-|contain\b|cover\b|[\d.]+\w)/i.test(chunks[0]!)) {
      meta = parseCenterMeta(chunks[0]!);
      stopList = chunks.slice(1).join(", ");
    }
    const stops = parseStops(stopList);
    if (!stops) return null;
    return {
      kind: "radial",
      angle: 0,
      shape: meta.shape ?? "ellipse",
      posX: meta.posX ?? 50,
      posY: meta.posY ?? 50,
      stops,
    };
  }

  const conic = value.match(/^conic-gradient\((.*)\)$/i);
  if (conic) {
    const chunks = splitTopLevel(conic[1]!);
    let angle = 0;
    let meta: { posX?: number; posY?: number } = {};
    let stopList = chunks.join(", ");
    if (chunks.length >= 2 && /^(from\b|at\b|[\d.]+\w)/i.test(chunks[0]!)) {
      let head = chunks[0]!;
      const fromMatch = head.match(/\bfrom\s+(-?[\d.]+)\s*(deg|turn|rad)?/i);
      if (fromMatch) {
        const parsed = parseFloat(fromMatch[1]!);
        if (Number.isFinite(parsed)) angle = toDegrees(parsed, fromMatch[2]);
        head = head.slice(0, fromMatch.index).trim(); // drop the `from …` prefix
      }
      meta = parseCenterMeta(head);
      stopList = chunks.slice(1).join(", ");
      // (head no longer contains the from-angle token)
    }
    const stops = parseStops(stopList);
    if (!stops) return null;
    return { kind: "conic", angle: clampDeg(angle), shape: "circle", posX: meta.posX ?? 50, posY: meta.posY ?? 50, stops };
  }

  return null;
}

/** Serialize the model back to a CSS gradient string. */
export function serializeGradient(model: GradientModel): string {
  const stops = [...model.stops]
    .sort((a, b) => a.pos - b.pos)
    .map((stop) => `${stop.color} ${clampPct(stop.pos)}%`)
    .join(", ");
  if (model.kind === "linear") {
    return `linear-gradient(${clampDeg(model.angle)}deg, ${stops})`;
  }
  if (model.kind === "radial") {
    const center = model.posX === 50 && model.posY === 50 ? "" : ` at ${clampPct(model.posX)}% ${clampPct(model.posY)}%`;
    return `radial-gradient(${model.shape}${center}, ${stops})`;
  }
  const center = model.posX === 50 && model.posY === 50 ? "" : ` at ${clampPct(model.posX)}% ${clampPct(model.posY)}%`;
  return `conic-gradient(from ${clampDeg(model.angle)}deg${center}, ${stops})`;
}

/** Add a stop between the two stops with the largest gap, at the midpoint. */
export function addGradientStop(model: GradientModel): GradientModel {
  if (model.stops.length >= 12) return model;
  const stops = [...model.stops].sort((a, b) => a.pos - b.pos);
  let gapIndex = 0;
  let gapSize = -1;
  for (let i = 0; i < stops.length - 1; i++) {
    const gap = stops[i + 1]!.pos - stops[i]!.pos;
    if (gap > gapSize) {
      gapSize = gap;
      gapIndex = i;
    }
  }
  const pos = clampPct((stops[gapIndex]!.pos + stops[gapIndex + 1]!.pos) / 2);
  const next = [...stops];
  next.splice(gapIndex + 1, 0, { color: stops[gapIndex + 1]!.color, pos });
  return { ...model, stops: next };
}

/** Remove a stop (never below two). */
export function removeGradientStop(model: GradientModel, index: number): GradientModel {
  if (model.stops.length <= 2) return model;
  const stops = model.stops.filter((_, i) => i !== index);
  return { ...model, stops };
}