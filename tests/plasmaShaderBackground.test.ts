import fs from "node:fs";
import path from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  PLASMA_FRAGMENT_SHADER,
  PLASMA_VERTEX_SHADER,
  PlasmaShaderBackground,
  computePlasmaBufferSize,
  getPlasmaPreset,
} from "@/components/ui/plasma-shader-background";

const ROOT = path.resolve(__dirname, "..");

describe("PlasmaShaderBackground — Lobby WebGL1 shader, accent sync & optimizations", () => {
  it("preserves the exact packed WebGL1 Plasma fragment shader and fullscreen triangle vertex shader", () => {
    expect(PLASMA_VERTEX_SHADER).toContain("attribute vec2 a_position;");
    expect(PLASMA_FRAGMENT_SHADER).toContain("uniform vec3 u_colors[8];");
    expect(PLASMA_FRAGMENT_SHADER).toContain("uniform vec4 u_scene;");
    expect(PLASMA_FRAGMENT_SHADER).toContain("uniform vec4 u_shape;");
    expect(PLASMA_FRAGMENT_SHADER).toContain("uniform vec4 u_surface;");
    expect(PLASMA_FRAGMENT_SHADER).toContain("uniform vec4 u_finish;");
    expect(PLASMA_FRAGMENT_SHADER).toContain("uniform vec4 u_transform;");
    expect(PLASMA_FRAGMENT_SHADER).toContain("uniform vec4 u_space;");
    expect(PLASMA_FRAGMENT_SHADER).toContain("uniform vec4 u_cursor;");
    expect(PLASMA_FRAGMENT_SHADER).toContain("vec3 shade(vec2 uv, vec2 p, float t)");
  });

  it("maps ember to warm orange and violet to royal purple with zero blue hue shift and suppressed whitish crests", () => {
    const emberDark = getPlasmaPreset("ember", false);
    const violetDark = getPlasmaPreset("violet", false);

    // Hue rotation removed (0.0 instead of 3.04 rad = 174° blue shift)
    expect(emberDark.finish[0]).toBe(0);
    expect(violetDark.finish[0]).toBe(0);

    // 5-tap blur disabled (0.0 -> 1 shade() tap/pixel fast path) and white grain suppressed (<= 0.05 vs 0.35)
    expect(emberDark.finish[2]).toBe(0);
    expect(violetDark.finish[2]).toBe(0);
    expect(emberDark.finish[3]).toBeLessThanOrEqual(0.05);
    expect(violetDark.finish[3]).toBeLessThanOrEqual(0.05);

    // Ember top crest is orange-dominant (R > G > B) with B < 0.5 so post-contrast/brightness has 0 white floor
    const emberCrest = emberDark.colors[3];
    expect(emberCrest[0]).toBeGreaterThan(emberCrest[1]);
    expect(emberCrest[1]).toBeGreaterThan(emberCrest[2]);
    expect(emberCrest[2]).toBeLessThan(0.5);

    // Violet top crest is purple-dominant (B > R > G) with G < 0.5 so post-contrast/brightness has 0 white floor
    const violetCrest = violetDark.colors[3];
    expect(violetCrest[2]).toBeGreaterThan(violetCrest[0]);
    expect(violetCrest[0]).toBeGreaterThan(violetCrest[1]);
    expect(violetCrest[1]).toBeLessThan(0.5);
  });

  it("caps devicePixelRatio at 2 and enforces pixel budgets to prevent high-DPI lag", () => {
    // Small viewport at DPR 3 -> DPR capped at 2
    const smallRetina = computePlasmaBufferSize(400, 300, 3, false);
    expect(smallRetina.dpr).toBe(2);
    expect(smallRetina.width).toBe(800);
    expect(smallRetina.height).toBe(600);

    // Large 4K/Retina viewport -> bounded within the 2560x1440 pixel budget
    // (raised from 1280x800: the old cap upscaled soft/blurry behind the UI)
    const hiDpi = computePlasmaBufferSize(2560, 1600, 2, false);
    expect(hiDpi.dpr).toBe(2);
    expect(hiDpi.width * hiDpi.height).toBeLessThanOrEqual(2560 * 1440 + 2048);

    // Low-end tier -> tighter 1280x720 pixel budget
    const lowEndBuf = computePlasmaBufferSize(1280, 800, 2, true);
    expect(lowEndBuf.width * lowEndBuf.height).toBeLessThanOrEqual(1280 * 720 + 1024);
  });

  it("renders an absolutely-positioned canvas with accent/theme metadata and pauses RAF when tab is hidden", () => {
    const html = renderToStaticMarkup(
      React.createElement(PlasmaShaderBackground, { accent: "violet", light: false }),
    );
    expect(html).toContain('data-slot="plasma-canvas"');
    expect(html).toContain('data-accent="violet"');
    expect(html).toContain('data-theme="dark"');

    const src = fs.readFileSync(
      path.join(ROOT, "src/components/ui/plasma-shader-background.tsx"),
      "utf8",
    );
    expect(src).toContain("new Float32Array([-1, -1, 3, -1, -1, 3])");
    expect(src).toContain('document.addEventListener("visibilitychange", onVisibilityChange)');
    expect(src).toContain('powerPreference: "low-power"');
  });
});
