// The site has ONE switcher: the liquid tab bar (components/ui/tabs.tsx, drawn by components/ui/jelly-nav.tsx).
// These checks pin where it is used. Selectors that are still hand-made button rows would look and move
// differently from every other one, so each place that was converted is named here, and the places that were
// left alone on purpose are named too.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..", "src");
const src = (file: string) => readFileSync(path.join(root, file), "utf8");

describe("liquid tab bar: the shared pieces", () => {
  const tabs = src("components/ui/tabs.tsx");
  const bar = src("components/ui/jelly-nav.tsx");

  it("Tabs / TabsList / TabsTrigger draw with the bar and keep the hooks other code reads", () => {
    expect(tabs).toContain('from "@/components/ui/jelly-nav"');
    expect(tabs).toContain("<JellyBar ref={list}");
    expect(tabs).toContain("data-value={value}");
    expect(tabs).toContain("<JellyLabel active={active === value}>");
    // the strip's overflow arrows survive, and a strip that scrolls cannot also be dragged
    expect(tabs).toContain("drag={!edges.overflow}");
    expect(tabs).toContain('aria-label="Scroll tabs left"');
  });

  it("the old sliding selection pill is gone (the bar's own bubble replaced it)", () => {
    expect(tabs).not.toMatch(/styles\.selection|measurePill|PillRect/);
    expect(src("components/ui/tabs-utils/tabs.module.css")).not.toMatch(/\.selection\s*\{|\.trigger\s*\{|\.list\s*\{/);
  });

  it("the bar never uses backdrop-filter or an SVG filter, so a dozen bars cost nothing while idle", () => {
    const css = src("components/ui/jelly-nav.module.css").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).not.toMatch(/backdrop-filter|filter:\s*url/);
    expect(bar).not.toMatch(/LiquidGlass|backdropFilter/);
  });

  it("the bubble is moved by the browser's animation engine, not by a script that runs every frame", () => {
    // no framer-motion springs, derived values or animated components in the bar: only its reduced-motion hook
    expect(bar).toMatch(/import \{ useReducedMotion \} from "framer-motion";/);
    expect(bar).not.toMatch(/useSpring|useTransform|useVelocity|useMotionValue|useAnimate|<motion\./);
    const player = src("lib/bubblePlayer.ts");
    expect(player).toContain(".animate(");
    expect(player).toContain('easing: "linear", fill: "both"');
    // the glow is painted once per layer; nothing in the style sheet animates, only opacity is played on the layers
    const css = src("components/ui/jelly-nav.module.css").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).not.toMatch(/@keyframes|animation:/);
    expect(css).toMatch(/\.glow \{[^}]*opacity: 0;[^}]*box-shadow: var\(--jn-glow-shadow\);[^}]*\}/);
    expect(css).toMatch(/\.bubble \{[^}]*will-change: transform;/);
    // a weak device keeps the wash and drops the halo, decided by the style sheet, so it follows the page's tier live
    expect(css).toMatch(/html\[data-perf-tier="low"\]\) \.glow,\s*:global\(html\.low-end-device\) \.glow \{\s*box-shadow: none;/);
  });

  it("the bubble honours reduced motion (no springs, no glow, no bounce)", () => {
    expect(bar).toContain("useReducedMotion");
    expect(bar).toContain("reducedRef.current");
    expect(src("components/ui/jelly-nav.module.css")).toContain("prefers-reduced-motion");
  });
});

describe("selectors that were hand-made button rows now use it", () => {
  it("Segmented (chat reasoning effort) is a tab bar", () => {
    const seg = src("components/ui/segmented.tsx");
    expect(seg).toContain('from "@/components/ui/tabs"');
    expect(seg).not.toContain("useJellyStretch");
    expect(seg).not.toContain("aria-selected={active}");
  });

  it("Admin: the section tabs, the users filter and each model's free / paid / hidden switch", () => {
    const admin = src("features/admin/AdminPage.tsx");
    expect(admin).toContain('import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";');
    expect(admin).toContain("<Tabs value={tab} onValueChange={(next) => setTab(next as Tab)}");
    expect(admin).toContain("<Tabs value={status} onValueChange={(next) => setStatus(next as typeof status)}>");
    expect(admin).toContain('onValueChange={(next) => onSetModelVisibility(model, next as "free" | "paid" | "hidden")}');
    expect(admin).not.toMatch(/aria-pressed=\{(tab === entry\.id|visState === "(free|paid|hidden)")\}/);
    // the three states keep their colours: green free, amber paid, neutral hidden
    expect(admin).toContain('"--jn-tone": visState === "free" ? "var(--success)" : visState === "paid" ? "var(--warning)" : undefined');
    expect(src("components/ui/jelly-nav.module.css")).toContain("var(--jn-tone, transparent)");
    expect(src("features/admin/adminStrings.ts").match(/"admin\.modelAvailability"/g)?.length).toBe(2);
  });

  it("Providers: the All / Free / Paid model filter is a tab bar, and its old CSS is gone", () => {
    const pm = src("features/providers/ProviderManager.tsx");
    expect(pm).toContain('import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";');
    expect(pm).toContain("<TabsList aria-label={t.modelsBtn}>");
    expect(pm).not.toContain("pm-seg");
    expect(pm).not.toContain("SPRING_PILL");
    expect(src("features/providers/provider-manager.css")).not.toContain("pm-seg");
  });

  it("Colour picker: the hex / rgb / hsl switch and the palette tabs are tab bars", () => {
    const cs = src("features/preview/StudioColorStudio.tsx");
    expect(cs).toContain('import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";');
    expect(cs).toContain('aria-label={t("preview.studio.formatLabel")}');
    expect(cs).toContain('aria-label={t("preview.studio.paletteLabel")}');
    expect(cs).not.toMatch(/aria-pressed=\{(format === fmt|tab === "(tokens|swatches|recents)")\}/);
    expect(src("lib/i18n.ts").match(/"preview\.studio\.paletteLabel"/g)?.length).toBe(2);
  });

  it("Icon picker: All sets / Recents / Favorites / Brands / Custom is a tab bar", () => {
    const ip = src("features/studio/panels/IconPicker.tsx");
    expect(ip).toContain('import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";');
    expect(ip).not.toContain("tabBtn");
    expect(ip).toContain('aria-label={t("studio.icons.lists")}');
    expect(src("features/studio/i18n.ts").match(/"studio\.icons\.lists"/g)?.length).toBe(2);
  });

  it("Studio phone dock: the quick tools (select / move / pan) are a tab bar, hidden on desktop by a wrapper", () => {
    const vb = src("features/studio/shell/ViewportBar.tsx");
    expect(vb).toMatch(/<div className="flex items-center lg:hidden">\s*<Tabs value=\{canvasTool\}/);
    expect(vb).toContain('aria-label="Quick tools"');
    // the old tinted tool buttons are gone…
    expect(vb).not.toMatch(/active=\{canvasTool === tool\}/);
    // …and lg:hidden never sits on the Tabs root: the unlayered tab styles would beat it and the bar would stay on desktop
    const open = vb.indexOf("<Tabs value={canvasTool}");
    expect(open).toBeGreaterThan(-1);
    expect(vb.slice(open, vb.indexOf("<TabsList", open))).not.toContain("lg:hidden");
    // same item sizes as the breakpoint bar next to it
    expect((vb.match(/@max-\[640px\]:\[&_\[role=tab\]\]:min-h-8!/g) ?? []).length).toBe(2);
  });

  it("the places that already used Tabs (theme, accent, language, settings, Studio) did not need touching", () => {
    for (const [file, count] of [
      ["features/layout/TopBar.tsx", 3],
      ["features/settings/SettingsDialog.tsx", 2],
    ] as const) {
      expect((src(file).match(/<TabsList/g) ?? []).length, file).toBe(count);
    }
  });
});

describe("left alone on purpose", () => {
  it("the main top navbar (AppNav and its glass bar) is untouched by this work", () => {
    for (const file of ["features/layout/AppNav.tsx", "components/ui/liquid-glass-navbar.tsx"]) {
      expect(src(file), file).not.toMatch(/jelly-nav|JellyBar|liquidTabs/);
    }
  });
});
