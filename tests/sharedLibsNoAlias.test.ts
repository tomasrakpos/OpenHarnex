// The edge functions are bundled without the "@/" path alias (only Vite and tsc know it). A src/lib file that
// functions/ imports must therefore import only through relative paths, otherwise the deployed API fails to build
// or crashes on first use while every unit test (which does resolve "@/") stays green.
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (full.endsWith(".ts")) out.push(full);
  }
  return out;
}

/** src/lib modules that anything under functions/ and api/ imports, following their own relative imports. */
function sharedModules(): string[] {
  const queue = [...walk(path.join(root, "functions")), ...walk(path.join(root, "api"))];
  const seen = new Set<string>();
  const shared = new Set<string>();
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/from\s+["']([^"']+)["']/g)) {
      const spec = match[1]!;
      if (!spec.startsWith(".")) continue;
      const resolved = path.resolve(path.dirname(file), spec);
      const candidate = [`${resolved}.ts`, path.join(resolved, "index.ts")].find((p) => {
        try {
          return statSync(p).isFile();
        } catch {
          return false;
        }
      });
      if (!candidate) continue;
      if (candidate.startsWith(path.join(root, "src"))) shared.add(candidate);
      queue.push(candidate);
    }
  }
  return [...shared].sort();
}

describe("modules shared between the browser and the edge functions", () => {
  const modules = sharedModules();

  it("finds the shared modules (the scan itself works)", () => {
    const names = modules.map((m) => path.basename(m));
    for (const expected of ["buildIntent.ts", "chatChannels.ts", "coreSystemPrompt.ts", "followUp.ts", "outputLimit.ts"]) {
      expect(names, expected).toContain(expected);
    }
  });

  it("none of them imports through the @/ alias at runtime", () => {
    const offenders: string[] = [];
    for (const file of modules) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(/^import\s+(type\s+)?[^;]*?from\s+["']@\/[^"']*["']/gm)) {
        if (!match[1]) offenders.push(`${path.relative(root, file)}: ${match[0].replace(/\s+/g, " ").slice(0, 100)}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
