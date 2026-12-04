import path from "node:path";
import { defineConfig } from "vitest/config";

// SQL tests run against a real PostgreSQL server with all migrations applied.
//   TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/openharnex_test \
//     node scripts/apply-migrations.mjs && npx vitest run --config vitest.sql.config.ts
// Without TEST_DATABASE_URL the suites skip themselves.
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/sql/**/*.sql.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    fileParallelism: false,
  },
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
});
