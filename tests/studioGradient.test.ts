// Harnex Studio M6 — color editor upgrades: gradient parse/serialize
// round-trips with multi-stop/conic support, color math, format helpers
// (hex/rgb/hsl/var), recents persistence, and the native-dialog-free
// design panel. Covers tests/studioGradient.test.ts.
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  addGradientStop,
  DEFAULT_GRADIENT,
  parseGradient,
  removeGradientStop,
  serializeGradient,
  type GradientModel,
} from "../src/features/studio/engine/gradient";
import {
  clamp,
  formatCssColor,
  formatInFormat,
  hexToRgb,
  hsvToRgb,
  loadColorRecents,
  parseColorString,
  pushColorRecent,
  rgbToHex,
  rgbToHsl,
  rgbToHsv,
  RECENTS_KEY,
  clearColorRecents,
} from "../src/features/preview/StudioColorStudio";
import {
  createDocument,
  insertSpec,
  setStyles,
  withDefaults,
} from "../src/features/studio/engine/document";
import { generateNodeCss } from "../src/features/studio/engine/render";

afterEach(() => {
  try {
    localStorage.clear();
  } catch {
    // ignore
  }
});

describe("gradient parsing", () => {
  it("parses the canonical two-stop linear gradient", () => {
    const model = parseGradient("linear-gradient(135deg, #5a45f2, #0e9bab)");
    expect(model).not.toBeNull();
    expect(model!.kind).toBe("linear");
    expect(model!.angle).toBe(135);
    expect(model!.stops).toHaveLength(2);
    expect(model!.stops[0]).toEqual({ color: "#5a45f2", pos: 0 });
    expect(model!.stops[1]).toEqual({ color: "#0e9bab", pos: 100 });
  });

  it("parses multi-stop gradients and sorts by position", () => {
    const model = parseGradient("linear-gradient(180deg, #ffffff 0%, #ec4899 40%, #5a45f2 100%)");
    expect(model!.stops).toHaveLength(3);
    expect(model!.stops.map((s) => s.pos)).toEqual([0, 40, 100]);
    expect(model!.stops[1]!.color).toBe("#ec4899");
  });

  it("parses rgb(a) stops with parentheses safely", () => {
    const model = parseGradient("linear-gradient(90deg, rgba(90, 69, 242, 0.8), rgba(14, 155, 171, 0.2))");
    expect(model!.stops).toHaveLength(2);
    expect(model!.stops[0]!.color).toBe("rgba(90, 69, 242, 0.8)");
    expect(model!.stops[1]!.color).toBe("rgba(14, 155, 171, 0.2)");
  });

  it("maps 'to right' keywords and degree units", () => {
    expect(parseGradient("linear-gradient(to right, #000, #fff)")!.angle).toBe(90);
    expect(parseGradient("linear-gradient(to bottom left, #000, #fff)")!.angle).toBe(225);
    expect(parseGradient("linear-gradient(0.25turn, #000, #fff)")!.angle).toBe(90);
    expect(parseGradient("linear-gradient(1.5707963rad, #000, #fff)")!.angle).toBeCloseTo(90, 2);
  });

  it("distributes positions when stops omit them", () => {
    const model = parseGradient("linear-gradient(45deg, #ff0000, #00ff00, #0000ff)");
    expect(model!.stops.map((s) => s.pos)).toEqual([0, 50, 100]);
  });

  it("parses radial gradients with shape and center", () => {
    const model = parseGradient("radial-gradient(circle at 30% 70%, #5a45f2, #0e9bab)");
    expect(model!.kind).toBe("radial");
    expect(model!.shape).toBe("circle");
    expect(model!.posX).toBe(30);
    expect(model!.posY).toBe(70);
    expect(model!.stops).toHaveLength(2);
    const plain = parseGradient("radial-gradient(ellipse, red, blue)");
    expect(plain!.shape).toBe("ellipse");
    expect(plain!.posX).toBe(50);
  });

  it("parses conic gradients with from angle", () => {
    const model = parseGradient("conic-gradient(from 90deg at 50% 50%, red, blue, red)");
    expect(model!.kind).toBe("conic");
    expect(model!.angle).toBe(90);
    expect(model!.stops).toHaveLength(3);
  });

  it("returns null for non-gradient values and degenerate gradients", () => {
    expect(parseGradient("url(x.png)")).toBeNull();
    expect(parseGradient("linear-gradient(red)")).toBeNull();
    expect(parseGradient("")).toBeNull();
    expect(parseGradient("not-a-gradient()")).toBeNull();
  });
});

describe("gradient serialization", () => {
  it("round-trips the default two-stop model", () => {
    const css = serializeGradient(DEFAULT_GRADIENT);
    expect(css).toBe("linear-gradient(135deg, #5a45f2 0%, #0e9bab 100%)");
    expect(serializeGradient(parseGradient(css)!)).toBe(css);
  });

  it("normalizes angles and positions on serialize", () => {
    const model: GradientModel = {
      kind: "linear",
      angle: 450,
      shape: "ellipse",
      posX: 50,
      posY: 50,
      stops: [
        { color: "#000", pos: 120 },
        { color: "#fff", pos: -10 },
      ],
    };
    // 450° wraps to 90°; stops sort and clamp into 0–100%.
    expect(serializeGradient(model)).toBe("linear-gradient(90deg, #fff 0%, #000 100%)");
  });

  it("omits the default radial center but keeps a custom one", () => {
    const base: GradientModel = {
      kind: "radial",
      angle: 0,
      shape: "circle",
      posX: 50,
      posY: 50,
      stops: [
        { color: "red", pos: 0 },
        { color: "blue", pos: 100 },
      ],
    };
    expect(serializeGradient(base)).toBe("radial-gradient(circle, red 0%, blue 100%)");
    expect(serializeGradient({ ...base, posX: 25 })).toBe("radial-gradient(circle at 25% 50%, red 0%, blue 100%)");
  });

  it("serializes conic with its from angle", () => {
    const model: GradientModel = {
      kind: "conic",
      angle: 90,
      shape: "circle",
      posX: 50,
      posY: 50,
      stops: [
        { color: "red", pos: 0 },
        { color: "blue", pos: 50 },
        { color: "red", pos: 100 },
      ],
    };
    expect(serializeGradient(model)).toBe("conic-gradient(from 90deg, red 0%, blue 50%, red 100%)");
  });
});

describe("gradient stop editing", () => {
  it("addGradientStop inserts at the widest gap midpoint", () => {
    const next = addGradientStop(DEFAULT_GRADIENT);
    expect(next.stops).toHaveLength(3);
    expect(next.stops.map((s) => s.pos)).toEqual([0, 50, 100]);
    expect(addGradientStop({ ...DEFAULT_GRADIENT, stops: Array.from({ length: 12 }, (_, i) => ({ color: "#000000", pos: i * 9 })) }).stops).toHaveLength(12);
  });

  it("removeGradientStop keeps at least two stops", () => {
    const two = DEFAULT_GRADIENT;
    // Already at the floor: returned unchanged.
    expect(removeGradientStop(two, 0)).toEqual(two);
    const three = addGradientStop(addGradientStop(two));
    expect(three.stops).toHaveLength(4);
    const after = removeGradientStop(three, 1);
    expect(after.stops).toHaveLength(3);
    const atFloor = removeGradientStop(after, 0);
    expect(atFloor.stops).toHaveLength(2);
    // Below the floor: no removal, model returned unchanged.
    expect(removeGradientStop(atFloor, 1)).toEqual(atFloor);
  });

  it("parse→edit→serialize→parse is stable for a complex gradient", () => {
    const css = "linear-gradient(225deg, rgba(12, 10, 29, 0.9) 0%, #7c4dff 45.5%, #06b6d4 100%)";
    const model = parseGradient(css)!;
    const withStop = addGradientStop(model);
    const css2 = serializeGradient(withStop);
    const model2 = parseGradient(css2)!;
    expect(model2.stops.map((s) => s.pos)).toEqual([0, 45.5, 72.8, 100]);
    expect(serializeGradient(model2)).toBe(css2);
  });
});

describe("color math", () => {
  it("hsvToRgb / rgbToHsv round-trip primary colors", () => {
    expect(rgbToHex(...hsvToRgb(0, 1, 1))).toBe("#ff0000");
    expect(rgbToHex(...hsvToRgb(120, 1, 1))).toBe("#00ff00");
    expect(rgbToHex(...hsvToRgb(240, 1, 1))).toBe("#0000ff");
    expect(hsvToRgb(0, 1, 1)).toEqual([255, 0, 0]);
    const [h, s, v] = rgbToHsv(12, 200, 90);
    expect(h).toBeCloseTo(145, 0);
    expect(s).toBeCloseTo(0.94, 1);
    expect(v).toBeCloseTo(0.78, 1);
  });

  it("rgbToHsl matches known values", () => {
    expect(rgbToHsl(255, 0, 0)).toEqual([0, 1, 0.5]);
    expect(rgbToHsl(0, 255, 0)).toEqual([120, 1, 0.5]);
    expect(rgbToHsl(255, 255, 255)).toEqual([0, 0, 1]);
  });

  it("hexToRgb handles 3/6-digit forms and rejects junk", () => {
    expect(hexToRgb("#fff")).toEqual([255, 255, 255]);
    expect(hexToRgb("#5a45f2")).toEqual([90, 69, 242]);
    expect(hexToRgb("nope")).toBeNull();
  });

  it("clamp bounds values", () => {
    expect(clamp(5, 0, 1)).toBe(1);
    expect(clamp(-5, 0, 1)).toBe(0);
    expect(clamp(0.5, 0, 1)).toBe(0.5);
  });
});

describe("parseColorString formats", () => {
  it("parses hex, 8-digit hex, and 4-digit hex with alpha", () => {
    expect(parseColorString("#7c4dff").hex).toBe("#7c4dff");
    expect(parseColorString("#7c4dff80").a).toBeCloseTo(0.502, 2);
    expect(parseColorString("#fff0").a).toBe(0);
    expect(parseColorString("#fff").hex).toBe("#ffffff");
  });

  it("parses rgb()/rgba() with %, spaces and slashes", () => {
    expect(parseColorString("rgb(120, 77, 255)").hex).toBe("#784dff");
    const a = parseColorString("rgba(120, 77, 255, 0.5)");
    expect(a.a).toBe(0.5);
    expect(a.hex).toBe("#784dff");
    expect(parseColorString("rgb(50% 0% 0%)").hex).toBe("#800000");
    expect(parseColorString("rgba(120, 77, 255 / 0.25)").a).toBe(0.25);
  });

  it("parses hsl()/hsla()", () => {
    const h = parseColorString("hsl(262, 100%, 65%)");
    expect(h.kind).toBe("color");
    expect(h.a).toBe(1);
    const hs = parseColorString("hsla(262, 100%, 65%, 0.4)");
    expect(hs.a).toBe(0.4);
    expect(parseColorString("hsl(0, 100%, 50%)").hex).toBe("#ff0000");
  });

  it("parses transparent, var(), and falls back for junk", () => {
    expect(parseColorString("transparent").kind).toBe("transparent");
    expect(parseColorString("").kind).toBe("transparent");
    const v = parseColorString("var(--hs-tok-brand-primary)");
    expect(v.kind).toBe("var");
    expect(v.raw).toBe("var(--hs-tok-brand-primary)");
    expect(parseColorString("not-a-color").hex).toBe("#7c4dff");
  });
});

describe("formatCssColor / formatInFormat", () => {
  it("emits hex at full alpha, transparent at zero, rgba otherwise", () => {
    const [h, s, v] = rgbToHsv(...hexToRgb("#7c4dff")!);
    expect(formatCssColor(h, s, v, 1).css).toBe("#7c4dff");
    expect(formatCssColor(h, s, v, 0).css).toBe("transparent");
    expect(formatCssColor(h, s, v, 0.5).css).toBe("rgba(124, 77, 255, 0.50)");
  });

  it("formats hex with and without alpha suffix", () => {
    expect(formatInFormat(0, 1, 1, 1, "hex")).toBe("#FF0000");
    expect(formatInFormat(0, 1, 1, 0.5, "hex")).toBe("#FF000080");
  });

  it("formats rgb and hsl with alpha variants", () => {
    expect(formatInFormat(0, 1, 1, 1, "rgb")).toBe("rgb(255, 0, 0)");
    expect(formatInFormat(0, 1, 1, 0.5, "rgb")).toBe("rgba(255, 0, 0, 0.50)");
    expect(formatInFormat(0, 1, 1, 1, "hsl")).toBe("hsl(0, 100%, 50%)");
    expect(formatInFormat(0, 1, 1, 0.5, "hsl")).toBe("hsla(0, 100%, 50%, 0.50)");
  });

  it("round-trips parsed colors through the format switcher (±1/255 rounding)", () => {
    const near = (a: string, b: string) => {
      const [r1, g1, b1] = hexToRgb(a)!;
      const [r2, g2, b2] = hexToRgb(b)!;
      expect(Math.max(Math.abs(r1 - r2), Math.abs(g1 - g2), Math.abs(b1 - b2))).toBeLessThanOrEqual(2);
    };
    for (const css of ["#7c4dff", "rgb(12, 200, 90)", "hsl(140, 89%, 42%)", "rgba(255, 0, 128, 0.4)"]) {
      const parsed = parseColorString(css);
      near(parseColorString(formatInFormat(parsed.h, parsed.s, parsed.v, parsed.a, "rgb")).hex, parsed.hex);
      near(parseColorString(formatInFormat(parsed.h, parsed.s, parsed.v, parsed.a, "hsl")).hex, parsed.hex);
      near(parseColorString(formatInFormat(parsed.h, parsed.s, parsed.v, parsed.a, "hex")).hex, parsed.hex);
    }
  });
});

describe("recents storage", () => {
  it("starts empty, pushes and dedupes, caps at 24, clears", () => {
    expect(loadColorRecents()).toEqual([]);
    pushColorRecent("#7c4dff");
    pushColorRecent("#06b6d4");
    pushColorRecent("#7c4dff"); // duplicate → front
    expect(loadColorRecents()).toEqual(["#7c4dff", "#06b6d4"]);
    for (let i = 0; i < 30; i++) pushColorRecent(rgbToHex(i % 256, (i * 7) % 256, (i * 13) % 256));
    expect(loadColorRecents()).toHaveLength(24);
    clearColorRecents();
    expect(loadColorRecents()).toEqual([]);
    expect(localStorage.getItem(RECENTS_KEY)).toBeNull();
  });

  it("rejects non-hex values and survives corrupted storage", () => {
    pushColorRecent("red");
    expect(loadColorRecents()).toEqual([]);
    localStorage.setItem(RECENTS_KEY, "{not json");
    expect(loadColorRecents()).toEqual([]);
    localStorage.setItem(RECENTS_KEY, JSON.stringify(["#123456", 42, null]));
    expect(loadColorRecents()).toEqual(["#123456"]);
  });
});

describe("gradient editor renders without native dialogs", () => {
  it("serialize → generateNodeCss keeps multi-stop gradients intact", () => {
    let doc = createDocument("Gradient test");
    const { doc: d2, id } = insertSpec(doc, withDefaults({ type: "box" }), doc.rootId);
    doc = d2;
    const gradient = serializeGradient(
      addGradientStop(parseGradient("linear-gradient(135deg, #5a45f2, #0e9bab)")!),
    );
    doc = setStyles(doc, [id], "base", "default", { "background-image": gradient });
    const css = generateNodeCss(doc, { mode: "export" });
    expect(css).toContain(gradient);
  });

  it("the design panel source contains no native color inputs", async () => {
    const { readFileSync } = await import("node:fs");
    // jsdom environments expose import.meta.url as http:// — resolve via cwd.
    const src = readFileSync(`${process.cwd()}/src/features/studio/panels/DesignPanel.tsx`, "utf8");
    expect(src).not.toContain('type="color"');
    expect(src).toContain("addGradientStop");
    expect(src).toContain("serializeGradient");
  });
});