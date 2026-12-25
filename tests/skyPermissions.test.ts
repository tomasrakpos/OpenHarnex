/**
 * sky.14 regression tests:
 *
 * 1. Electron denies every permission by default. With no handler registered,
 *    getUserMedia({ audio: true }) never resolved, so every voice attempt
 *    ended in "No speech was heard. Hold push-to-talk…" (sky.13 bug).
 *    The main process must allow ONLY microphone permissions, and ONLY for
 *    our own app:// windows, via both the request and the pre-flight check.
 *
 * 2. The overlay chip window must stay roomy (152px) so the 3D logo's
 *    coloured bloom is not clipped by the window bounds.
 *
 * 3. DWM acrylic/mica backdrops must stay OUT of the overlay window:
 *    Windows paints the backdrop across the whole rectangular window shape,
 *    which turned the logo-only surface into a visible rounded tile —
 *    explicitly rejected by the owner.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const mainJs = readFileSync(path.join(__dirname, "..", "desktop", "main.js"), "utf8");

describe("desktop microphone permissions (sky.14)", () => {
  it("registers both a request handler and a pre-flight check handler", () => {
    expect(mainJs).toMatch(/setPermissionRequestHandler/);
    expect(mainJs).toMatch(/setPermissionCheckHandler/);
  });

  it("allows microphone permissions only for our own app:// windows", () => {
    expect(mainJs).toMatch(/startsWith\("app:\/\/"\)/);
    expect(mainJs).toMatch(/permission === "media"/);
    expect(mainJs).toMatch(/permission === "audioCapture"/);
  });

  it("never grants a blanket permission grant", () => {
    expect(mainJs).not.toContain("callback(true)");
  });
});

describe("desktop overlay window shape (sky.14)", () => {
  it("keeps the chip window roomy enough for the coloured bloom", () => {
    expect(mainJs).toMatch(/chip:\s*\{\s*width:\s*152,\s*height:\s*152\s*\}/);
  });

  it("does not use a DWM system backdrop (acrylic/mica) on the overlay", () => {
    expect(mainJs).not.toMatch(/setBackgroundMaterial\(/);
    expect(mainJs).not.toMatch(/backgroundMaterial:/);
  });
});
