/*
 * Regression tests for the theme/typography polish pass.
 *
 * Each case pins one bug that was reproduced in a real Chromium session:
 *
 *  1. `theme: "system"` (and `?theme=` links) resolved the *page* to dark while
 *     the nav pill, the credit gauge and the lobby shader kept reading the
 *     stored preference and stayed light — unreadable text on the pill and a
 *     washed-out, near-white lobby behind a dark page.
 *  2. A lost WebGL context left the plasma canvas frozen on its last frame
 *     (often the previous theme's palette) with no recovery.
 *  3. The credit gauge ran green → amber → red, three hues that matched
 *     neither the ember nor the violet accent.
 *  4. The hero shader sat on `--warp-*` tokens nothing set, so the CSS
 *     fallback gradient was the only thing behind it.
 *  5. Prose and UI text rendered in the pixel display face at 12–14px.
 *
 * The assertions are static (source/CSS contracts) like the rest of the
 * design-system tests in this repo, plus a couple of DOM checks for the
 * server-rendered markup. They fail loudly if a future change re-introduces
 * a second source of truth for the theme.
 */
import fs from "node:fs";
import path from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PlasmaShaderBackground } from "@/components/ui/plasma-shader-background";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("theme: one source of truth (<html>)", () => {
  it("ships a shared theme module that owns the class / data-theme / meta write", async () => {
    const theme = await import("@/lib/theme");
    expect(typeof theme.documentTheme).toBe("function");
    expect(typeof theme.setDocumentTheme).toBe("function");
    expect(typeof theme.readForcedTheme).toBe("function");
    expect(typeof theme.useDocumentThemeTone).toBe("function");
    expect(typeof theme.subscribeDocumentTheme).toBe("function");
  });

  it("reads ?theme=dark|light for this visit and ignores anything else", async () => {
    const { readForcedTheme } = await import("@/lib/theme");
    const prevWindow = globalThis.window;
    const set = (search: string) => {
      (globalThis as unknown as { window: unknown }).window = {
        location: { search },
      };
    };
    try {
      set("?theme=dark");
      expect(readForcedTheme()).toBe("dark");
      set("?theme=light");
      expect(readForcedTheme()).toBe("light");
      set("?theme=blue");
      expect(readForcedTheme()).toBeNull();
      set("");
      expect(readForcedTheme()).toBeNull();
    } finally {
      (globalThis as unknown as { window: unknown }).window = prevWindow;
    }
  });

  it("lets ?theme= outrank the stored preference without persisting it", () => {
    const settings = read("src/stores/settings.ts");
    const index = read("index.html");
    // Store: forced theme wins, stored theme is what gets written back.
    expect(settings).toContain("readForcedTheme() ?? resolvedTheme(settings.theme)");
    // Boot script: the URL parameter is resolved before first paint…
    expect(index).toContain('params.get("theme")');
    expect(index).toContain('if (forcedTheme === "dark" || forcedTheme === "light") theme = forcedTheme;');
    // …and the *resolved* theme is what localStorage receives, so a forced
    // visit can never become the visitor's permanent choice.
    expect(index).toContain('lastSet(accent)');
  });

  it("every material reads the document, not settings.theme", () => {
    // Nav pill + composer glass tone
    const nav = read("src/features/layout/AppNav.tsx");
    expect(nav).toContain("useDocumentThemeTone()");
    expect(nav).not.toMatch(/theme === "dark" \|\| \(theme === "system"/);
    // Credit gauge
    const gauge = read("src/features/layout/CreditJellyGauge.tsx");
    expect(gauge).toContain("useDocumentThemeTone()");
    expect(gauge).not.toContain("settings.theme");
    // Lobby shader palette
    const app = read("src/App.tsx");
    expect(app).toContain("useDocumentThemeTone() === \"light\"");
    expect(app).not.toContain('settings.theme === "system" &&');
  });
});

describe("plasma background: theme-correct and recoverable", () => {
  it("draws the theme's CSS gradient under the canvas", () => {
    const html = renderToStaticMarkup(
      React.createElement(PlasmaShaderBackground, { accent: "ember", light: false }),
    );
    expect(html).toContain('data-slot="plasma-canvas"');
    // The canvas is wrapped in an element carrying the dark fallback gradient,
    // so a dead GPU never leaves a blank band behind the lobby title.
    expect(html).toContain("radial-gradient(");
    expect(html).toContain("#0a0c12");
  });

  it("recovers from a lost / restored WebGL context", () => {
    const src = read("src/components/ui/plasma-shader-background.tsx");
    expect(src).toContain('canvas.addEventListener("webglcontextlost"');
    expect(src).toContain('canvas.addEventListener("webglcontextrestored"');
    expect(src).toContain("event.preventDefault()");
    expect(src).toContain("setContextEpoch");
    expect(src).toContain("canvas.removeEventListener(\"webglcontextlost\"");
    // A GPU that keeps dying must not loop forever: after repeated losses the
    // component gives up and renders the gradient instead.
    expect(src).toMatch(/contextLossesRef\.current > 2/);
  });
});

describe("credit gauge: accent-tinted, semantic only when low", () => {
  it("keeps a full balance in the accent family and drains toward red", () => {
    const src = read("src/features/layout/CreditJellyGauge.tsx");
    // The old palette ran 36° → 142° (emerald) for a healthy balance.
    expect(src).not.toContain("* 106");
    expect(src).toContain("accent: Accent");
    expect(src).toContain('accent === "ember" ? 24 : 265');
    expect(src).toContain("const warnHue = 2;");
    // Both call sites pass the live accent.
    expect(src).toContain("jellyBubbleStyle(percent, accent)");
    expect(src).toContain("waterPalette(percent, accent)");
    expect(src).toContain("useAccent()");
  });
});

describe("performance tier: only real blur utilities are stripped", () => {
  it("does not repaint every element whose class merely mentions a blur", () => {
    const css = read("src/index.css");
    expect(css).not.toContain('[class*="backdrop-blur"]');
    // The enumerated utilities are still switched off on the low tier.
    expect(css).toContain('html[data-perf-tier="low"] .backdrop-blur-xl');
    expect(css).toContain("html.low-end-device .backdrop-blur-xl");
  });
});

describe("typography: display face vs. reading face", () => {
  it("defines separate display, UI and mono families", () => {
    const css = read("src/index.css");
    expect(css).toContain("--font-ui:");
    expect(css).toContain("--font-display:");
    // Body copy is the UI face, never the pixel stack.
    expect(css).toMatch(/body \{[^}]*font-family: var\(--font-ui\)/);
    // Persian gets Vazirmatn directly (the pixel faces have no Arabic glyphs).
    expect(css).toMatch(/:lang\(fa\) \{\s*font-family: "Vazirmatn Variable"/);
  });

  it("keeps the pixel face where it is a statement, not a paragraph", () => {
    const hero = read("src/features/chat/EmptyState.tsx");
    expect(hero).toContain("font-display");
    // The hero must not be 13px UI text.
    expect(hero).toMatch(/font-display text-\[30px\]/);
  });

  it("loads the reading face without blocking the first paint", () => {
    const fonts = read("src/styles/fonts.css");
    const inter = fonts.slice(fonts.indexOf("font-family: 'Inter Variable'"), fonts.indexOf("font-family: 'Pixelify Sans Variable'"));
    expect(inter).toContain("font-display: optional");
  });
});

describe("chat surface: phone safe areas", () => {
  it("keeps the composer clear of a phone's home indicator", () => {
    const composer = read("src/features/chat/ThreadComposer.tsx");
    const lobby = read("src/features/chat/EmptyState.tsx");
    expect(composer).toContain("env(safe-area-inset-bottom");
    expect(lobby).toContain("env(safe-area-inset-bottom");
  });
});

describe("startup: a blank page is impossible", () => {
  it("index.html installs a pre-React guard with a reload action", () => {
    const html = read("index.html");
    expect(html).toContain('data-slot", "boot-error"');
    expect(html).toContain("OpenHarnex could not start");
    expect(html).toContain("window.setTimeout(showBootError, 12000)");
    expect(html).toContain('window.addEventListener("error", onResourceError, true)');
    expect(html).toContain("window.location.reload()");
  });

  it("disarms the guard as soon as React mounts", () => {
    const main = read("src/main.tsx");
    expect(main).toContain("__openharnexBootOk");
    const html = read("index.html");
    // The hook must clear the timer, otherwise a slow first frame would pop
    // the card over a perfectly healthy app.
    expect(html).toContain("window.clearTimeout(bootTimer)");
  });

  it("keeps the boot script from taking the whole page down on a throw", () => {
    const html = read("index.html");
    // Both inline scripts are wrapped in a function scope so a single failure
    // (private mode storage, exotic URLSearchParams) cannot abort the <head>.
    const head = html.slice(0, html.indexOf("</head>"));
    const scripts = [...head.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    expect(scripts.length).toBeGreaterThanOrEqual(2);
    for (const body of scripts) {
      // Every script that runs before the bundle must open with an IIFE.
      expect(body.trimStart().startsWith("(function")).toBe(true);
    }
  });
});
