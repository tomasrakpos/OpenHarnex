/**
 * sky.15 regression: the auto-updater failure surface.
 *
 * The settings "Updates" card used to render `String(err.message)` straight
 * into the DOM — an HTTP dump with headers, request ids, absolute paths and
 * stack lines, hundreds of characters long. It must go through the
 * summarizeUpdaterError() sanitizer (one short secret-free line for the
 * message, capped single-line payload for the collapsed technical view).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(path.resolve(__dirname, "..", p), "utf8");
const mainJs = read("desktop/main.js");
const panel = read("src/features/sky/SkySettingsPanel.tsx");
const bridge = read("src/features/sky/desktopBridge.ts");
const i18n = read("src/lib/i18n.ts");

describe("updater error summarizer (desktop/main.js)", () => {
  it("exists and classifies network failures", () => {
    expect(mainJs).toMatch(/function summarizeUpdaterError\(/);
    expect(mainJs).toContain("net:unreachable");
  });

  it("classifies GitHub rate-limit / 4xx pages instead of dumping headers", () => {
    expect(mainJs).toMatch(/http:\$\{status\[1\]\}:github/);
  });

  it("caps the technical payload and the friendly line", () => {
    expect(mainJs).toMatch(/technical = collapsed\.slice\(0, 600\)/);
    expect(mainJs).toMatch(/collapsed\.slice\(0, 160\)/);
  });

  it("never feeds the raw err.message into the UI state again", () => {
    expect(mainJs).not.toMatch(/detail:\s*String\(err\??\.message/);
  });

  it("clears stale error details when a healthy state arrives", () => {
    expect(mainJs).toMatch(/patch\.state && patch\.state !== "error" \? \{ detail: null, technical: null \}/);
  });
});

describe("updates card error UI", () => {
  it("shows a manual-download link on failure", () => {
    expect(panel).toContain('data-testid="sky-update-manual"');
    expect(panel).toContain("/releases/latest");
  });

  it("keeps the HTTP dump collapsed under technical details", () => {
    expect(panel).toContain('data-testid="sky-update-technical"');
    expect(panel).toContain("sky.updates.errorTechnical");
  });

  it("maps GitHub refusals to a friendly line", () => {
    expect(panel).toContain("sky.updates.errorGithub");
    expect(panel).toContain("sky.updates.errorNet");
  });

  it("bridge type carries the technical field", () => {
    expect(bridge).toContain("technical?: string | null;");
  });

  it("i18n ships the new keys in both languages", () => {
    for (const key of [
      "sky.updates.errorNet",
      "sky.updates.errorGithub",
      "sky.updates.errorTechnical",
      "sky.updates.manualLink",
    ]) {
      expect(i18n.split(`"${key}"`).length - 1).toBeGreaterThanOrEqual(2);
    }
  });
});
