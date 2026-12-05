// A message key that is used in code but defined in no dictionary is shown to the user as the raw key
// ("error.network"). That is what a dropped connection looked like on a site model.
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(full)) out.push(full);
  }
  return out;
}

const keysIn = (file: string): Set<string> => new Set([...readFileSync(path.join(root, file), "utf8").matchAll(/"([A-Za-z][A-Za-z0-9_.-]*)":\s*["`]/g)].map((m) => m[1]!));

const mainSource = readFileSync(path.join(root, "src/lib/i18n.ts"), "utf8");
const splitAt = mainSource.search(/\nconst fa\b/);
const en = new Set([...mainSource.slice(0, splitAt).matchAll(/"([A-Za-z][A-Za-z0-9_.-]*)":\s*["`]/g)].map((m) => m[1]!));
const fa = new Set([...mainSource.slice(splitAt).matchAll(/"([A-Za-z][A-Za-z0-9_.-]*)":\s*["`]/g)].map((m) => m[1]!));
const known = new Set([...en, ...keysIn("src/features/admin/adminStrings.ts"), ...keysIn("src/features/studio/i18n.ts")]);

const sources = walk(path.join(root, "src")).filter((f) => !/(i18n|adminStrings)\.ts$/.test(f));

describe("message keys", () => {
  it("every key passed to t(...) exists in a dictionary", () => {
    const missing = new Map<string, string>();
    for (const file of sources) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/(?<![A-Za-z0-9_.])t\(\s*["']([a-z][A-Za-z]*\.[A-Za-z0-9._-]+)["']/g)) {
        if (!known.has(m[1]!)) missing.set(m[1]!, path.relative(root, file));
      }
    }
    expect([...missing].map(([key, file]) => `${key}  (${file})`)).toEqual([]);
  });

  it("every error.* / router.* / attach.* message the code produces exists (they are looked up later, not at the call)", () => {
    const missing = new Map<string, string>();
    for (const file of sources) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/["']((?:error|router|attach)\.[A-Za-z0-9]+)["']/g)) {
        if (!en.has(m[1]!)) missing.set(m[1]!, path.relative(root, file));
      }
    }
    expect([...missing].map(([key, file]) => `${key}  (${file})`)).toEqual([]);
  });

  it("the English and Persian dictionaries define the same keys", () => {
    expect([...en].filter((key) => !fa.has(key))).toEqual([]);
    expect([...fa].filter((key) => !en.has(key))).toEqual([]);
  });

  it("the errors a dropped connection, a sign-out, a block or a limit produce are all readable", () => {
    for (const key of ["error.network", "error.signInRequired", "error.accountBlocked", "error.quotaReached", "error.interrupted", "common.error"]) {
      expect(en.has(key), key).toBe(true);
      expect(fa.has(key), key).toBe(true);
    }
  });
});
