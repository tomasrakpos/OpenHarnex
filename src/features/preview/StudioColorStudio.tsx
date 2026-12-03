// Bespoke in-frame color studio rendered directly inside the inspector's
// <MenuFrame> card — zero native Windows/Chrome popups.
//
// M6 upgrade: hex/rgb(a)/hsl(a)/transparent/var() input formats with a
// HEX·RGB·HSL format switcher, EyeDropper API support (feature-detected),
// persisted recents, and swatch/token palette tabs. Pure color math and
// recents storage are exported for unit tests.
import { motion } from "framer-motion";
import { ArrowLeft, Ban, Check, Pipette, Trash2 } from "lucide-react";
import * as React from "react";
import { GlassButton } from "@/components/ui/glass-button";
import { useT } from "@/lib/i18n";

const DESIGNER_SWATCHES = [
  "#ffffff",
  "#f1f5f9",
  "#94a3b8",
  "#334155",
  "#0f172a",
  "#000000",
  "#c4b5fd",
  "#9b72ff",
  "#7c4dff",
  "#5b21b6",
  "#ffa066",
  "#e0531a",
  "#fb7185",
  "#ef4444",
  "#f59e0b",
  "#eab308",
  "#84cc16",
  "#10b981",
  "#14b8a6",
  "#06b6d4",
  "#0ea5e9",
  "#2563eb",
  "#6366f1",
  "#ec4899",
];

export const RECENTS_KEY = "openharnex-studio-color-recents";
export const MAX_RECENTS = 24;

export function clamp(v: number, min: number, max: number) {
  return Math.max(min, Math.min(max, v));
}

// ---------------------------------------------------------------------------
// Color math (pure)
// ---------------------------------------------------------------------------
export function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let r = 0,
    g = 0,
    b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

export function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = 60 * (((gn - bn) / d) % 6);
    else if (max === gn) h = 60 * ((bn - rn) / d + 2);
    else h = 60 * ((rn - gn) / d + 4);
  }
  if (h < 0) h += 360;
  const s = max === 0 ? 0 : d / max;
  return [Math.round(h), s, max];
}

export function rgbToHex(r: number, g: number, b: number) {
  return (
    "#" +
    [r, g, b]
      .map((n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, "0"))
      .join("")
  );
}

export function hexToRgb(hex: string): [number, number, number] | null {
  const cleaned = hex.replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(cleaned)) {
    return [
      parseInt(cleaned[0]! + cleaned[0]!, 16),
      parseInt(cleaned[1]! + cleaned[1]!, 16),
      parseInt(cleaned[2]! + cleaned[2]!, 16),
    ];
  }
  if (/^[0-9a-f]{6}$/i.test(cleaned)) {
    return [
      parseInt(cleaned.slice(0, 2), 16),
      parseInt(cleaned.slice(2, 4), 16),
      parseInt(cleaned.slice(4, 6), 16),
    ];
  }
  return null;
}

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  let s = 0;
  if (d !== 0) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rn) h = 60 * (((gn - bn) / d) % 6);
    else if (max === gn) h = 60 * ((bn - rn) / d + 2);
    else h = 60 * ((rn - gn) / d + 4);
  }
  if (h < 0) h += 360;
  return [Math.round(h), s, l];
}

export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0,
    g = 0,
    b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

// ---------------------------------------------------------------------------
// Parsing & formatting (pure)
// ---------------------------------------------------------------------------
export interface ParsedColor {
  kind: "color" | "var" | "transparent";
  h: number;
  s: number;
  v: number;
  a: number;
  hex: string;
  /** Original raw string when kind === "var". */
  raw?: string;
}

const VAR_RE = /^var\(\s*--[\w-]+\s*\)$/i;
const DEFAULT_FALLBACK = { h: 262, s: 0.7, v: 1 };

function fromRgb(r: number, g: number, b: number, a: number): ParsedColor {
  const [h, s, v] = rgbToHsv(r, g, b);
  return { kind: "color", h, s, v, a, hex: rgbToHex(r, g, b) };
}

export function parseColorString(raw: string): ParsedColor {
  const clean = (raw || "").trim();
  if (!clean || clean.toLowerCase() === "transparent") {
    return { ...DEFAULT_FALLBACK, a: 0, kind: "transparent", hex: "#7c4dff" };
  }
  if (VAR_RE.test(clean)) {
    return { ...DEFAULT_FALLBACK, a: 1, kind: "var", hex: "#7c4dff", raw: clean };
  }
  const rgbaMatch = clean.match(
    /rgba?\(\s*(\d+(?:\.\d+)?%?)\s*[,.\s]\s*(\d+(?:\.\d+)?%?)\s*[,.\s]\s*(\d+(?:\.\d+)?%?)(?:\s*[,/]\s*([\d.]+)%?\s*)?\)/i,
  );
  if (rgbaMatch) {
    const chan = (token: string): number => {
      const n = parseFloat(token);
      return token.includes("%") ? clamp((n / 100) * 255, 0, 255) : clamp(n, 0, 255);
    };
    const r = Math.round(chan(rgbaMatch[1]!));
    const g = Math.round(chan(rgbaMatch[2]!));
    const b = Math.round(chan(rgbaMatch[3]!));
    const rawAlpha = rgbaMatch[4] !== undefined ? parseFloat(rgbaMatch[4]) : 1;
    const a = rgbaMatch[4]?.includes("%") ? clamp(rawAlpha / 100, 0, 1) : clamp(rawAlpha, 0, 1);
    return fromRgb(r, g, b, a);
  }
  const hslaMatch = clean.match(
    /hsla?\(\s*(-?[\d.]+)(?:deg)?\s*[,.\s]\s*([\d.]+)%\s*[,.\s]\s*([\d.]+)%(?:\s*[,/]\s*([\d.]+)%?\s*)?\)/i,
  );
  if (hslaMatch) {
    const h = ((parseFloat(hslaMatch[1]!) % 360) + 360) % 360;
    const s = clamp(parseFloat(hslaMatch[2]!), 0, 100) / 100;
    const l = clamp(parseFloat(hslaMatch[3]!), 0, 100) / 100;
    const rawAlpha = hslaMatch[4] !== undefined ? parseFloat(hslaMatch[4]) : 1;
    const a = hslaMatch[4]?.includes("%") ? clamp(rawAlpha / 100, 0, 1) : clamp(rawAlpha, 0, 1);
    const [r, g, b] = hslToRgb(h, s, l);
    return fromRgb(r, g, b, a);
  }
  const hexClean = clean.replace(/^#/, "");
  if (/^[0-9a-f]{8}$/i.test(hexClean)) {
    const rgb = hexToRgb(hexClean.slice(0, 6));
    if (rgb) return fromRgb(rgb[0], rgb[1], rgb[2], clamp(parseInt(hexClean.slice(6, 8), 16) / 255, 0, 1));
  }
  if (/^[0-9a-f]{4}$/i.test(hexClean)) {
    const r = parseInt(hexClean[0]! + hexClean[0]!, 16);
    const g = parseInt(hexClean[1]! + hexClean[1]!, 16);
    const b = parseInt(hexClean[2]! + hexClean[2]!, 16);
    return fromRgb(r, g, b, clamp(parseInt(hexClean[3]! + hexClean[3]!, 16) / 255, 0, 1));
  }
  const rgb3or6 = hexToRgb(hexClean);
  if (rgb3or6) return fromRgb(rgb3or6[0], rgb3or6[1], rgb3or6[2], 1);
  return { ...DEFAULT_FALLBACK, a: 1, kind: "color", hex: "#7c4dff" };
}

export function formatCssColor(h: number, s: number, v: number, a: number): { css: string; hex: string } {
  const [r, g, b] = hsvToRgb(h, s, v);
  const hex = rgbToHex(r, g, b);
  if (a <= 0.01) return { css: "transparent", hex };
  if (a >= 0.99) return { css: hex, hex };
  return { css: `rgba(${r}, ${g}, ${b}, ${a.toFixed(2)})`, hex };
}

export type ColorFormat = "hex" | "rgb" | "hsl";

/** Format a color in the requested input format (alpha-aware). */
export function formatInFormat(h: number, s: number, v: number, a: number, format: ColorFormat): string {
  const [r, g, b] = hsvToRgb(h, s, v);
  const alpha = clamp(a, 0, 1);
  if (format === "hex") {
    const hex = rgbToHex(r, g, b);
    if (alpha >= 0.99) return hex.toUpperCase();
    const alphaHex = Math.round(alpha * 255)
      .toString(16)
      .padStart(2, "0")
      .toUpperCase();
    return `${hex.toUpperCase()}${alphaHex}`;
  }
  if (format === "rgb") {
    if (alpha >= 0.99) return `rgb(${r}, ${g}, ${b})`;
    return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(2)})`;
  }
  const [hh, sl, l] = rgbToHsl(r, g, b);
  const sPct = Math.round(sl * 100);
  const lPct = Math.round(l * 100);
  if (alpha >= 0.99) return `hsl(${hh}, ${sPct}%, ${lPct}%)`;
  return `hsla(${hh}, ${sPct}%, ${lPct}%, ${alpha.toFixed(2)})`;
}

// ---------------------------------------------------------------------------
// Recents (persisted, localStorage; safe in node/jsdom)
// ---------------------------------------------------------------------------
const HEX_RE = /^#[0-9a-f]{6}$/i;

export function loadColorRecents(): string[] {
  try {
    const raw = localStorage.getItem(RECENTS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && HEX_RE.test(item)).slice(0, MAX_RECENTS);
  } catch {
    return [];
  }
}

export function pushColorRecent(hex: string): string[] {
  const clean = HEX_RE.test(hex) ? hex.toLowerCase() : null;
  if (!clean) return loadColorRecents();
  const next = [clean, ...loadColorRecents().filter((item) => item !== clean)].slice(0, MAX_RECENTS);
  try {
    localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
  } catch {
    // Storage unavailable (private mode / quota) — recents stay session-only.
  }
  return next;
}

export function clearColorRecents(): void {
  try {
    localStorage.removeItem(RECENTS_KEY);
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------------------------
// EyeDropper (feature-detected; Chrome/Edge support the API)
// ---------------------------------------------------------------------------
interface EyeDropperLike {
  open: () => Promise<{ sRGBHex: string }>;
}
type EyeDropperCtor = new () => EyeDropperLike;

function getEyeDropper(): EyeDropperLike | null {
  if (typeof window === "undefined") return null;
  const ctor = (window as unknown as { EyeDropper?: EyeDropperCtor }).EyeDropper;
  if (typeof ctor !== "function") return null;
  try {
    return new ctor();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------
export type ColorTokenSwatch = { name: string; value: string };

export function StudioColorStudio({
  title,
  value,
  allowTransparent,
  tokenColors,
  onChange,
  onConfirm,
  onCancel,
}: {
  title: string;
  value: string;
  allowTransparent?: boolean;
  /** Optional document design tokens (color kind) shown as a palette tab. */
  tokenColors?: ColorTokenSwatch[];
  onChange: (cssColor: string) => void;
  onConfirm: (cssColor: string) => void;
  onCancel: () => void;
}) {
  const t = useT();
  const initial = React.useMemo(() => parseColorString(value), [value]);
  const [h, setH] = React.useState(initial.h);
  const [s, setS] = React.useState(initial.s);
  const [v, setV] = React.useState(initial.v);
  const [a, setA] = React.useState(initial.a);
  const [varRaw, setVarRaw] = React.useState<string | null>(initial.kind === "var" ? (initial.raw ?? null) : null);
  const [format, setFormat] = React.useState<ColorFormat>("hex");
  const [textDraft, setTextDraft] = React.useState(() =>
    initial.kind === "var" ? (initial.raw ?? "") : formatInFormat(initial.h, initial.s, initial.v, initial.a, "hex"),
  );
  const [tab, setTab] = React.useState<"swatches" | "tokens" | "recents">(
    tokenColors && tokenColors.length > 0 ? "tokens" : "swatches",
  );
  const [recents, setRecents] = React.useState<string[]>(() => loadColorRecents());
  const svRef = React.useRef<HTMLDivElement>(null);
  const draggingRef = React.useRef(false);
  const eyedropper = React.useMemo(() => getEyeDropper(), []);

  const emit = React.useCallback(
    (nh: number, ns: number, nv: number, na: number, nextFormat: ColorFormat = format) => {
      const formatted = formatCssColor(nh, ns, nv, na);
      setVarRaw(null);
      setTextDraft(formatInFormat(nh, ns, nv, na, nextFormat));
      onChange(formatted.css);
    },
    [onChange, format],
  );

  const applyParsed = React.useCallback(
    (parsed: ParsedColor, nextFormat: ColorFormat = format) => {
      if (parsed.kind === "var") {
        setVarRaw(parsed.raw ?? "var(--hs-tok-unknown)");
        setTextDraft(parsed.raw ?? "");
        onChange(parsed.raw ?? "");
        return;
      }
      setH(parsed.h);
      setS(parsed.s);
      setV(parsed.v);
      setA(parsed.a);
      setVarRaw(null);
      setTextDraft(formatInFormat(parsed.h, parsed.s, parsed.v, parsed.a, nextFormat));
      onChange(formatCssColor(parsed.h, parsed.s, parsed.v, parsed.a).css);
    },
    [onChange, format],
  );

  const updateSvFromPointer = (clientX: number, clientY: number) => {
    const el = svRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const ns = clamp((clientX - rect.left) / rect.width, 0, 1);
    const nv = clamp(1 - (clientY - rect.top) / rect.height, 0, 1);
    const nextA = a <= 0.01 ? 1 : a;
    setS(ns);
    setV(nv);
    if (nextA !== a) setA(nextA);
    emit(h, ns, nv, nextA);
  };

  const pickSwatch = (hex: string, alpha = 1) => {
    const parsed = parseColorString(hex);
    setH(parsed.h);
    setS(parsed.s);
    setV(parsed.v);
    setA(alpha);
    setVarRaw(null);
    setTextDraft(formatInFormat(parsed.h, parsed.s, parsed.v, alpha, format));
    onChange(alpha >= 0.99 ? hex : `rgba(${hsvToRgb(parsed.h, parsed.s, parsed.v).join(", ")}, ${alpha.toFixed(2)})`);
  };

  const pickToken = (swatch: ColorTokenSwatch) => {
    const parsed = parseColorString(swatch.value);
    if (parsed.kind === "var") {
      applyParsed(parsed);
      return;
    }
    setTab("swatches");
    pickSwatch(parsed.hex, 1);
  };

  const handleEyedropper = async () => {
    const dropper = getEyeDropper();
    if (!dropper) return;
    try {
      const result = await dropper.open();
      const parsed = parseColorString(result.sRGBHex);
      if (parsed.kind !== "color") return;
      const nextA = a <= 0.01 ? 1 : a;
      setH(parsed.h);
      setS(parsed.s);
      setV(parsed.v);
      setA(nextA);
      emit(parsed.h, parsed.s, parsed.v, nextA);
    } catch {
      // User cancelled the eyedropper — keep current color.
    }
  };

  const confirm = () => {
    if (!varRaw) {
      const formatted = formatCssColor(h, s, v, a);
      if (formatted.css !== "transparent") setRecents(pushColorRecent(formatted.hex));
    }
    onConfirm(varRaw ?? formatCssColor(h, s, v, a).css);
  };

  // Only commit fully-formed colors so mid-typing drafts never fire onChange.
  const COMPLETE_RE =
    /^(?:#[0-9a-f]{3}|#[0-9a-f]{4}|#[0-9a-f]{6}|#[0-9a-f]{8}|rgba?\([^()]+\)|hsla?\([^()]+\)|transparent|var\(\s*--[\w-]+\s*\))$/i;

  const current = formatCssColor(h, s, v, a);
  const pureHueHex = formatCssColor(h, 1, 1, 1).hex;
  const tokens = tokenColors ?? [];
  const showTabs = tokens.length > 0 || recents.length > 0;

  return (
    <motion.div
      dir="ltr"
      initial={{ opacity: 0, x: 18 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 18 }}
      transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {/* In-frame header */}
      <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border)] px-3 py-2">
        <button
          type="button"
          onClick={onCancel}
          aria-label={t("common.back")}
          className="grid size-6 shrink-0 place-items-center rounded-[7px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--surface-2)] hover:text-foreground"
        >
          <ArrowLeft className="size-3.5" />
        </button>
        <span className="min-w-0 flex-1 truncate text-[11.5px] font-semibold text-foreground">
          {title}
        </span>
        <span
          className="size-5 shrink-0 rounded-full border border-[var(--border-strong)] shadow-xs"
          style={{
            background: varRaw
              ? "repeating-conic-gradient(#808080 0% 25%, transparent 0% 50%) 50% / 8px 8px"
              : a <= 0.01
                ? "repeating-conic-gradient(#808080 0% 25%, transparent 0% 50%) 50% / 8px 8px"
                : current.css,
          }}
        />
      </div>

      {/* Scrollable color picker canvas + sliders + palettes */}
      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto overscroll-contain p-2.5">
        {varRaw ? (
          <div className="flex items-center gap-2 rounded-[10px] border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5">
            <span className="truncate font-mono text-[11px] text-foreground">{varRaw}</span>
            <span className="ml-auto shrink-0 text-[10px] text-[var(--muted-foreground)]">
              {t("preview.studio.cssVariable")}
            </span>
          </div>
        ) : null}

        {/* 2D Saturation / Brightness pad */}
        <div className="relative">
          <div
            ref={svRef}
            onPointerDown={(e) => {
              e.preventDefault();
              draggingRef.current = true;
              e.currentTarget.setPointerCapture?.(e.pointerId);
              updateSvFromPointer(e.clientX, e.clientY);
            }}
            onPointerMove={(e) => {
              if (draggingRef.current) updateSvFromPointer(e.clientX, e.clientY);
            }}
            onPointerUp={() => {
              draggingRef.current = false;
            }}
            onPointerCancel={() => {
              draggingRef.current = false;
            }}
            className="relative h-[116px] w-full cursor-crosshair touch-none overflow-hidden rounded-[12px] border border-[var(--border-strong)] shadow-inner"
            style={{
              backgroundColor: pureHueHex,
              backgroundImage:
                "linear-gradient(to top, #000000, transparent), linear-gradient(to right, #ffffff, transparent)",
            }}
          >
            <span
              className="pointer-events-none absolute size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1.5px_rgba(0,0,0,0.45),0_4px_10px_rgba(0,0,0,0.45)]"
              style={{
                left: `${(s * 100).toFixed(1)}%`,
                top: `${((1 - v) * 100).toFixed(1)}%`,
                backgroundColor: current.hex,
              }}
            />
          </div>
          {eyedropper ? (
            <button
              type="button"
              onClick={handleEyedropper}
              aria-label={t("preview.studio.eyedropper")}
              title={t("preview.studio.eyedropper")}
              className="absolute bottom-2 right-2 grid size-7 cursor-pointer place-items-center rounded-[9px] border border-white/40 bg-black/35 text-white backdrop-blur-sm transition-transform hover:scale-105"
            >
              <Pipette className="size-3.5" />
            </button>
          ) : null}
        </div>

        {/* Rainbow Hue slider */}
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[10px] text-[var(--muted-foreground)]">
            <span>{t("preview.studio.colorHue")}</span>
            <span className="font-mono tabular-nums">{Math.round(h)}°</span>
          </div>
          <input
            type="range"
            min={0}
            max={360}
            value={h}
            aria-label={t("preview.studio.colorHue")}
            onChange={(e) => {
              const nh = parseFloat(e.target.value);
              const nextA = a <= 0.01 ? 1 : a;
              setH(nh);
              if (nextA !== a) setA(nextA);
              emit(nh, s, v, nextA);
            }}
            className="oh-studio-range"
            style={{
              height: 8,
              background:
                "linear-gradient(90deg, #ff0000 0%, #ffff00 17%, #00ff00 33%, #00ffff 50%, #0000ff 67%, #ff00ff 83%, #ff0000 100%)",
            }}
          />
        </div>

        {/* Alpha / Transparency slider */}
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[10px] text-[var(--muted-foreground)]">
            <span>{t("preview.studio.colorAlpha")}</span>
            <span className="font-mono tabular-nums">{Math.round(a * 100)}%</span>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(a * 100)}
            aria-label={t("preview.studio.colorAlpha")}
            onChange={(e) => {
              const na = parseFloat(e.target.value) / 100;
              setA(na);
              emit(h, s, v, na);
            }}
            className="oh-studio-range"
            style={{
              height: 8,
              background: `linear-gradient(90deg, transparent 0%, ${current.hex} 100%), repeating-conic-gradient(rgba(128,128,128,0.35) 0% 25%, transparent 0% 50%) 50% / 8px 8px`,
            }}
          />
        </div>

        {/* Format switcher + value input + transparent shortcut */}
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5">
            <div
              role="group"
              aria-label={t("preview.studio.formatLabel")}
              className="flex shrink-0 overflow-hidden rounded-[9px] border border-[var(--border-strong)]"
            >
              {(["hex", "rgb", "hsl"] as const).map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  onClick={() => {
                    setFormat(fmt);
                    if (!varRaw) setTextDraft(formatInFormat(h, s, v, a, fmt));
                  }}
                  aria-pressed={format === fmt}
                  className={`px-2 py-1 text-[9.5px] font-bold uppercase tracking-wide transition-colors ${
                    format === fmt
                      ? "bg-[var(--primary)] text-white"
                      : "bg-[color-mix(in_oklab,var(--surface-2)_72%,transparent)] text-[var(--muted-foreground)] hover:text-foreground"
                  }`}
                >
                  {fmt}
                </button>
              ))}
            </div>
            <div className="flex h-8 min-w-0 flex-1 items-center rounded-[10px] border border-[var(--border-strong)] bg-[color-mix(in_oklab,var(--surface-2)_72%,transparent)] px-2.5">
              <input
                type="text"
                value={textDraft}
                onChange={(e) => {
                  const raw = e.target.value;
                  setTextDraft(raw);
                  if (!COMPLETE_RE.test(raw.trim())) return;
                  const parsed = parseColorString(raw);
                  if (parsed.kind === "transparent") {
                    setA(0);
                    setVarRaw(null);
                    onChange("transparent");
                    return;
                  }
                  if (parsed.kind === "var") {
                    setVarRaw(parsed.raw ?? null);
                    onChange(parsed.raw ?? "");
                    return;
                  }
                  setVarRaw(null);
                  onChange(formatCssColor(parsed.h, parsed.s, parsed.v, parsed.a).css);
                }}
                onBlur={() => {
                  if (varRaw) return;
                  setTextDraft(formatInFormat(h, s, v, a, format));
                }}
                spellCheck={false}
                aria-label={t("preview.studio.formatLabel")}
                className="min-w-0 flex-1 bg-transparent font-mono text-[11.5px] text-foreground outline-none"
              />
            </div>
            {allowTransparent ? (
              <button
                type="button"
                onClick={() => {
                  setA(0);
                  setVarRaw(null);
                  onChange("transparent");
                }}
                aria-label={t("preview.studio.transparent")}
                title={t("preview.studio.transparent")}
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-[10px] border border-[var(--border)] bg-[var(--surface-2)] px-2 text-[10.5px] font-medium text-[var(--muted-foreground)] transition-colors hover:border-[var(--border-strong)] hover:text-foreground"
              >
                <Ban className="size-3" />
              </button>
            ) : null}
          </div>
          {varRaw ? (
            <p className="text-[9.5px] leading-snug text-[var(--muted-foreground)]">{t("preview.studio.variableHint")}</p>
          ) : null}
        </div>

        {/* Palette tabs: tokens / recents / designer swatches (swatches always shown) */}
        <div className="space-y-1.5 pt-0.5">
          {showTabs ? (
            <div className="flex items-center gap-1">
              {tokens.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setTab("tokens")}
                  aria-pressed={tab === "tokens"}
                  className={`rounded-full px-2.5 py-1 text-[10px] font-semibold transition-colors ${
                    tab === "tokens"
                      ? "bg-[var(--primary)] text-white"
                      : "bg-[var(--surface-2)] text-[var(--muted-foreground)] hover:text-foreground"
                  }`}
                >
                  {t("preview.studio.tokenPalette")}
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setTab("swatches")}
                aria-pressed={tab === "swatches"}
                className={`rounded-full px-2.5 py-1 text-[10px] font-semibold transition-colors ${
                  tab === "swatches"
                    ? "bg-[var(--primary)] text-white"
                    : "bg-[var(--surface-2)] text-[var(--muted-foreground)] hover:text-foreground"
                }`}
              >
                {t("preview.studio.swatches")}
              </button>
              {recents.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setTab("recents")}
                  aria-pressed={tab === "recents"}
                  className={`rounded-full px-2.5 py-1 text-[10px] font-semibold transition-colors ${
                    tab === "recents"
                      ? "bg-[var(--primary)] text-white"
                      : "bg-[var(--surface-2)] text-[var(--muted-foreground)] hover:text-foreground"
                  }`}
                >
                  {t("preview.studio.recents")}
                </button>
              ) : null}
              {tab === "recents" && recents.length > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    clearColorRecents();
                    setRecents([]);
                    setTab("swatches");
                  }}
                  aria-label={t("preview.studio.clearRecents")}
                  title={t("preview.studio.clearRecents")}
                  className="ml-auto grid size-6 place-items-center rounded-[7px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--surface-2)] hover:text-foreground"
                >
                  <Trash2 className="size-3" />
                </button>
              ) : null}
            </div>
          ) : null}
          {tab === "tokens" && tokens.length > 0 ? (
              <div className="grid grid-cols-6 gap-1.5">
                {tokens.slice(0, 24).map((token) => (
                  <button
                    key={`${token.name}-${token.value}`}
                    type="button"
                    onClick={() => pickToken(token)}
                    aria-label={token.name}
                    title={`${token.name} — ${token.value}`}
                    className="h-6 w-full rounded-[7px] border border-[var(--border-strong)] transition-transform hover:scale-110 active:scale-95"
                    style={{
                      background: parseColorString(token.value).kind === "color" ? token.value : "repeating-conic-gradient(#808080 0% 25%, transparent 0% 50%) 50% / 8px 8px",
                    }}
                  />
                ))}
              </div>
            ) : tab === "recents" && recents.length > 0 ? (
              <div className="grid grid-cols-8 gap-1.5">
                {recents.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => pickSwatch(hex)}
                    aria-label={hex}
                    title={hex}
                    className="h-6 w-full rounded-[7px] border border-[var(--border-strong)] transition-transform hover:scale-110 active:scale-95"
                    style={{ backgroundColor: hex }}
                  />
                ))}
              </div>
          ) : (
            <div className="grid grid-cols-8 gap-1.5">
              {DESIGNER_SWATCHES.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  onClick={() => pickSwatch(hex)}
                  aria-label={hex}
                  className="h-6 w-full rounded-[7px] border border-[var(--border-strong)] transition-transform hover:scale-110 active:scale-95"
                  style={{ backgroundColor: hex }}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Confirm Footer — returns cleanly to inspector */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border)] px-3 py-2">
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium text-[var(--muted-foreground)] transition-colors hover:bg-[var(--surface-2)] hover:text-foreground"
        >
          {t("common.cancel")}
        </button>
        <GlassButton variant="pill" active onClick={confirm}>
          <Check className="size-3.5" />
          <span>{t("preview.studio.colorConfirm")}</span>
        </GlassButton>
      </div>
    </motion.div>
  );
}