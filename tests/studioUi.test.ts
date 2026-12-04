// Harnex Studio UI shell: fit-to-width zoom, closable panels, editor theme.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canvasPad, deviceWidth, fitZoom } from "@/features/studio/canvas/fit";
import { useStudioStore } from "@/features/studio/state/store";

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");

describe("device width (M8 responsive polish)", () => {
  const settings = (tabletMax = 991, mobileMax = 640) => ({ tabletMax, mobileMax });

  it("defaults: desktop 1280, tablet 768, mobile 390", () => {
    expect(deviceWidth(settings(), "base")).toBe(1280);
    expect(deviceWidth(settings(), "tablet")).toBe(768);
    expect(deviceWidth(settings(), "mobile")).toBe(390);
  });

  it("a narrow tabletMax caps the tablet frame", () => {
    expect(deviceWidth(settings(500, 400), "tablet")).toBe(500);
    expect(deviceWidth(settings(500, 400), "mobile")).toBe(390);
    expect(deviceWidth(settings(500, 400), "base")).toBe(1280);
  });

  it("a very narrow mobileMax shrinks the mobile frame", () => {
    expect(deviceWidth(settings(991, 300), "mobile")).toBe(300);
    expect(deviceWidth(settings(991, 300), "tablet")).toBe(768);
  });

  it("a wide tabletMax pushes the desktop frame out", () => {
    expect(deviceWidth(settings(2000, 640), "base")).toBe(2001);
    expect(deviceWidth(settings(2000, 640), "tablet")).toBe(768);
  });

  it("keeps the cascade sane at sanitizer boundaries", () => {
    // document.ts enforces mobileMax <= tabletMax - 1.
    const s = settings(300, 299);
    expect(deviceWidth(s, "mobile")).toBe(299);
    expect(deviceWidth(s, "tablet")).toBe(300);
    expect(deviceWidth(s, "base")).toBe(1280);
    const wide = settings(991, 5000);
    expect(deviceWidth(wide, "mobile")).toBe(390);
  });
});

describe("Canvas fit-to-width", () => {
  it("fits wide frames into the available width and never upscales", () => {
    expect(canvasPad(390)).toBe(12);
    expect(canvasPad(900)).toBe(32);
    expect(fitZoom(900, 1280)).toBeCloseTo((900 - 64) / 1280, 5);
    expect(fitZoom(2000, 1280)).toBe(1);
    expect(fitZoom(390, 1280)).toBeCloseTo((390 - 24) / 1280, 5);
    expect(fitZoom(100, 1280)).toBe(0.25);
  });

  it("auto-fit is on by default; manual zoom turns it off; Fit turns it back on", () => {
    const s = useStudioStore.getState;
    expect(s().autoFit).toBe(true);
    s().applyFitZoom(0.4321);
    expect(s().zoom).toBe(0.43);
    expect(s().autoFit).toBe(true);
    s().setZoom(1.5);
    expect(s().autoFit).toBe(false);
    expect(s().zoom).toBe(1.5);
    s().setAutoFit(true);
    expect(s().autoFit).toBe(true);
    s().applyFitZoom(3);
    expect(s().zoom).toBe(1);
  });

  it("canvas listens for pinch and ctrl/cmd+wheel zoom, and follows width while auto-fit", () => {
    const canvas = src("features/studio/canvas/Canvas.tsx");
    expect(canvas).toContain('addEventListener("wheel", onWheel, { passive: false })');
    expect(canvas).toContain('addEventListener("touchmove", onTouchMove, { passive: false })');
    expect(canvas).toMatch(/if \(!autoFit \|\| scrollW <= 0\) return;/);
  });
});

describe("Studio shell", () => {
  const ws = src("features/studio/StudioWorkspace.tsx");
  const tb = src("features/studio/shell/Toolbar.tsx");

  it("both panels are toggled from the header and closable from the panel itself", () => {
    expect(tb).toContain("onToggleLeft");
    expect(tb).toContain("onToggleRight");
    expect(ws).toContain('onClose={() => setLeftOpen(false)}');
    expect(ws).toContain('onClose={() => setRightOpen(false)}');
    // drawer mode has a tap-to-close backdrop
    expect(ws).toContain('key="hx-backdrop"');
  });

  it("zoom/breakpoint controls live in an always-visible canvas bar", () => {
    expect(ws).toContain("<ViewportBar onFit={fit} />");
    const bar = src("features/studio/shell/ViewportBar.tsx");
    expect(bar).not.toMatch(/hidden sm:flex/);
  });

  it("editor chrome has no sparkle/wand 'AI' ornaments", () => {
    for (const f of [
      "features/studio/StudioWorkspace.tsx",
      "features/studio/shell/Toolbar.tsx",
      "features/studio/shell/ContextMenu.tsx",
      "features/studio/panels/AiPanel.tsx",
      "features/studio/panels/LayersPanel.tsx",
    ]) {
      expect(src(f), f).not.toMatch(/\bSparkles\b|\bWand2\b/);
    }
  });

  it("studio theme is scoped (orange accent, light + dark) and applied to the workspace and its dialogs", () => {
    const css = src("index.css");
    expect(css).toMatch(/\.hx-theme \{[^}]*--primary: #ea580c;/);
    expect(css).toMatch(/\.dark \.hx-theme,\s*\.hx-theme\.dark \{[^}]*--primary: #fb7a24;/);
    expect(ws).toContain('className="hx-theme studio-enter');
    expect((src("features/studio/panels/Dialogs.tsx").match(/hx-theme/g) ?? []).length).toBe(3);
  });
});
