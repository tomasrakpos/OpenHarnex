import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Regression guards for the sky.13 root cause: the floating overlay window
 * rendered as a solid BLACK box on Windows 11 instead of floating
 * transparently. Two known Electron/Windows causes were fixed:
 *  1. transparent windows MUST set backgroundColor to '#00000000'
 *     (the default '#FFF' breaks layered compositing);
 *  2. setContentProtection (WDA_EXCLUDEFROMCAPTURE) can break
 *     transparent-window compositing.
 */
const mainJs = readFileSync(path.resolve(__dirname, "..", "desktop", "main.js"), "utf8");

describe("overlay window transparency (desktop/main.js)", () => {
  it("sets an explicit fully-transparent backgroundColor on the overlay window", () => {
    expect(mainJs).toMatch(/backgroundColor:\s*["']#00000000["']/);
  });

  it("does not call setContentProtection on the overlay window", () => {
    expect(mainJs).not.toMatch(/\.setContentProtection\(/);
  });
});
