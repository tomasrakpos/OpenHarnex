import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Regression guard for the sky.10 root cause: desktop/main.js used
 * `screen.getPrimaryDisplay()` without destructuring `screen` from
 * "electron". `node --check` cannot catch that (runtime ReferenceError),
 * and the throw happened inside createOverlayWindow — so the floating
 * overlay simply never appeared. Assert every electron API that main.js
 * touches is actually imported.
 */
const mainJs = readFileSync(path.resolve(__dirname, "..", "desktop", "main.js"), "utf8");

const ELECTRON_APIS = [
  "app",
  "BrowserWindow",
  "dialog",
  "ipcMain",
  "nativeImage",
  "protocol",
  "screen",
  "shell",
  "Tray",
  "Menu",
  "Notification",
  "globalShortcut",
  "powerMonitor",
  "clipboard",
  "session",
  "systemPreferences",
  "desktopCapturer",
];

const destructure =
  /const\s*\{([^}]*)\}\s*=\s*require\(["']electron["']\)/.exec(mainJs)?.[1] ?? "";
const imported = new Set(
  destructure
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean),
);

describe("desktop/main.js electron imports", () => {
  it("destructures electron at least once", () => {
    expect(destructure.length).toBeGreaterThan(0);
  });

  for (const api of ELECTRON_APIS) {
    const used = new RegExp(`\\b${api}\\.[A-Za-z]`).test(mainJs);
    it(`${api}${used ? " (used) is imported" : " (unused)"}`, () => {
      if (used) {
        expect(
          imported.has(api),
          `desktop/main.js calls \`${api}.\` but never destructures \`${api}\` from "electron" — it throws ReferenceError at runtime!`,
        ).toBe(true);
      }
    });
  }
});
