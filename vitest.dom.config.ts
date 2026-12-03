// DOM smoke tests (jsdom). Kept out of the default `vitest run` because they
// need a browser-like environment and the installed jsdom requires Node >= 22.
// Run with: npm run test:dom   (on Node 22+, which is what CI uses)
import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
  test: {
    environment: "jsdom",
    include: ["tests/dom/**/*.dom.ts"],
  },
});
