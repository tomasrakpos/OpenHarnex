// DOM smoke tests (jsdom). Kept out of the default `vitest run` because the
// installed jsdom requires Node >= 22 while CI runs Node 20.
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
