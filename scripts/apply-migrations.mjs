#!/usr/bin/env node
/**
 * Apply the Supabase compatibility stubs and every migration in
 * `supabase/migrations/` to a plain PostgreSQL server.
 *
 *   TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/openharnex_test \
 *     node scripts/apply-migrations.mjs [--reset]
 *
 * Used by the SQL test-suite (tests/sql, vitest.sql.config.ts) and by CI.
 * Refuses non-local hosts unless ALLOW_REMOTE_MIGRATIONS=true, so it can never
 * be pointed at a production database by accident.
 */
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migrationsDir = path.join(root, "supabase", "migrations");

export function isLocalDatabase(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "postgres" || host === "db";
  } catch {
    return false;
  }
}

export async function applyMigrations(url, options = {}) {
  const log = options.log ?? ((line) => console.log(line));
  if (!isLocalDatabase(url) && process.env.ALLOW_REMOTE_MIGRATIONS !== "true") {
    throw new Error("Refusing to apply migrations to a non-local database. Set ALLOW_REMOTE_MIGRATIONS=true to override.");
  }

  const client = new pg.Client({ connectionString: url });
  await client.connect();
  const applied = [];
  try {
    if (options.reset) {
      log("reset: dropping public/auth/storage schemas");
      await client.query("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;");
      await client.query("DROP SCHEMA IF EXISTS auth CASCADE;");
      await client.query("DROP SCHEMA IF EXISTS storage CASCADE;");
    }

    const bootstrap = await readFile(path.join(root, "scripts", "pg-bootstrap.sql"), "utf8");
    await client.query(bootstrap);
    await client.query(`
      CREATE TABLE IF NOT EXISTS public._applied_migrations (
        name text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      );
    `);

    const files = (await readdir(migrationsDir)).filter((name) => name.endsWith(".sql")).sort();
    for (const name of files) {
      const done = await client.query("SELECT 1 FROM public._applied_migrations WHERE name = $1", [name]);
      if (done.rowCount) continue;
      const sql = await readFile(path.join(migrationsDir, name), "utf8");
      // A file that manages its own transaction is run as-is; everything else
      // is wrapped so a failure never leaves a half-applied migration behind.
      const selfManaged = /^\s*(begin|commit)\s*;/im.test(sql);
      try {
        if (!selfManaged) await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO public._applied_migrations (name) VALUES ($1)", [name]);
        if (!selfManaged) await client.query("COMMIT");
      } catch (error) {
        if (!selfManaged) await client.query("ROLLBACK").catch(() => undefined);
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`Migration ${name} failed: ${message}`, { cause: error });
      }
      applied.push(name);
      log(`applied ${name}`);
    }
  } finally {
    await client.end();
  }
  return applied;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const url = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) {
    console.error("Set TEST_DATABASE_URL (or DATABASE_URL) to a local PostgreSQL database.");
    process.exit(2);
  }
  const applied = await applyMigrations(url, { reset: process.argv.includes("--reset") });
  console.log(applied.length ? `Applied ${applied.length} migration(s).` : "Already up to date.");
}
