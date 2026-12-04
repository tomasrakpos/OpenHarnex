// DOM smoke tests (jsdom). Kept out of the default `vitest run` on purpose:
// they mount full workspaces in jsdom, which is heavier than the unit suite
// and has its own config. (jsdom 31 requires Node >= 22 — CI runs Node 22.)
// Run with: npm run test:dom   (on Node 22+)
import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
  test: {
    environment: "jsdom",
    include: ["tests/dom/**/*.dom.ts"],
  },
});
