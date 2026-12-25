import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Regression guard for the sky.11 root cause: preload.js invoked
 * `sky:set-overlay-size` but main.js never registered a handler for it,
 * so every resize call rejected ("No handler registered") and the overlay
 * window stayed stuck at chip size, clipping the bar/panel content.
 * Every ipcRenderer.invoke channel in preload must have a matching
 * ipcMain.handle/on registration in main.js.
 */
const read = (file: string) => readFileSync(path.resolve(__dirname, "..", file), "utf8");
const preloadJs = read("desktop/preload.js");
const mainJs = read("desktop/main.js");

const invoked = [...preloadJs.matchAll(/ipcRenderer\.invoke\(\s*["']([^"']+)["']/g)].map((m) => m[1]);
const handled = new Set(
  [...mainJs.matchAll(/ipcMain\.(?:handle|on)\(\s*["']([^"']+)["']/g)].map((m) => m[1]),
);

describe("desktop IPC channels", () => {
  it("finds invoked channels in preload", () => {
    expect(invoked.length).toBeGreaterThan(3);
  });

  for (const channel of invoked) {
    it(`${channel} has a handler in main.js`, () => {
      expect(
        handled.has(channel),
        `preload.js invokes "${channel}" but main.js never registers ipcMain.handle/on for it — every call rejects at runtime!`,
      ).toBe(true);
    });
  }
});
