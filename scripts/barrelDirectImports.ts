/**
 * Build-only Vite plugin: rewrite named imports from an "import-then-export"
 * barrel (e.g. `three-stdlib/index.js`) to the concrete module files.
 *
 * Why: `@react-three/drei/core/*` imports a couple of helpers from the
 * `three-stdlib` barrel. Rollup tree-shakes the unused exports from the
 * OUTPUT, but it still has to load + parse every one of the barrel's ~280
 * modules (4.5 MB of source) into memory first. That alone pushed the
 * production build past Node's default heap on 2 GB build machines.
 *
 * Safety:
 * - Only `import { … } from "<pkg>"` value imports are rewritten; `import type`,
 *   namespace/default imports and `export … from` are left untouched.
 * - Any specifier we cannot map stays on the original barrel import, so an
 *   unknown/renamed export degrades to the old behaviour instead of breaking.
 * - The newline count of every rewritten statement is preserved.
 * - If the barrel cannot be parsed (format changed), the plugin disables itself.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";

export interface BarrelTarget {
  /** absolute module file */
  file: string;
  /** the name exported by that module */
  imported: string;
}

const IMPORT_RE = /^import\s*\{([^}]*)\}\s*from\s*["'](\.[^"']+)["'];?\s*$/gm;
const EXPORT_BLOCK_RE = /^export\s*\{([^}]*)\};?/m;

function splitSpecifiers(list: string): Array<{ name: string; alias: string }> {
  return list
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const m = /^([A-Za-z0-9_$]+)(?:\s+as\s+([A-Za-z0-9_$]+))?$/.exec(s);
      return m ? { name: m[1], alias: m[2] ?? m[1] } : null;
    })
    .filter((x): x is { name: string; alias: string } => x !== null);
}

/** exported name -> concrete file + imported name. */
export function parseReexportBarrel(source: string, barrelDir: string): Map<string, BarrelTarget> {
  const locals = new Map<string, BarrelTarget>();
  for (const m of source.matchAll(IMPORT_RE)) {
    const file = path.resolve(barrelDir, m[2]);
    for (const { name, alias } of splitSpecifiers(m[1])) locals.set(alias, { file, imported: name });
  }
  const map = new Map<string, BarrelTarget>();
  const block = EXPORT_BLOCK_RE.exec(source);
  if (!block) return map;
  for (const { name, alias } of splitSpecifiers(block[1])) {
    const target = locals.get(name);
    if (target) map.set(alias, target);
  }
  return map;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Returns rewritten code, or null when nothing changed. */
export function rewriteBarrelImports(
  code: string,
  pkg: string,
  map: Map<string, BarrelTarget>,
): string | null {
  if (!code.includes(pkg)) return null;
  const re = new RegExp(`import\\s*\\{([^}]*)\\}\\s*from\\s*["']${escapeRe(pkg)}["'];?`, "g");
  let changed = false;
  const out = code.replace(re, (stmt, list: string) => {
    const byFile = new Map<string, string[]>();
    const leftovers: string[] = [];
    for (const raw of list.split(",").map((s) => s.trim()).filter(Boolean)) {
      const m = /^([A-Za-z0-9_$]+)(?:\s+as\s+([A-Za-z0-9_$]+))?$/.exec(raw);
      const target = m ? map.get(m[1]) : undefined;
      if (!m || !target) {
        leftovers.push(raw);
        continue;
      }
      const local = m[2] ?? m[1];
      const spec = target.imported === local ? local : `${target.imported} as ${local}`;
      const specs = byFile.get(target.file) ?? [];
      specs.push(spec);
      byFile.set(target.file, specs);
    }
    if (byFile.size === 0) return stmt;
    changed = true;
    const parts = [...byFile].map(
      ([file, specs]) => `import { ${specs.join(", ")} } from ${JSON.stringify(file.split(path.sep).join("/"))};`,
    );
    if (leftovers.length) parts.push(`import { ${leftovers.join(", ")} } from ${JSON.stringify(pkg)};`);
    const newlines = (stmt.match(/\n/g) ?? []).length;
    return parts.join(" ") + "\n".repeat(newlines);
  });
  return changed ? out : null;
}

/**
 * @param pkg       bare package specifier, e.g. "three-stdlib"
 * @param barrel    path of the ESM barrel relative to the package root
 * @param minExports sanity floor; below it the plugin disables itself
 */
export function barrelDirectImports(pkg: string, barrel: string, minExports = 50): Plugin {
  let map = new Map<string, BarrelTarget>();
  return {
    name: `openharnex-barrel-direct-imports:${pkg}`,
    apply: "build",
    configResolved(config) {
      const barrelPath = path.resolve(config.root, "node_modules", pkg, barrel);
      if (!existsSync(barrelPath)) {
        config.logger.warn(`[barrel-direct-imports] ${pkg}: ${barrel} not found, plugin disabled`);
        return;
      }
      const parsed = parseReexportBarrel(readFileSync(barrelPath, "utf8"), path.dirname(barrelPath));
      const allExist = [...parsed.values()].every((t) => existsSync(t.file));
      if (parsed.size < minExports || !allExist) {
        config.logger.warn(`[barrel-direct-imports] ${pkg}: unexpected barrel format, plugin disabled`);
        return;
      }
      map = parsed;
    },
    transform(code, id) {
      if (map.size === 0 || !/\.[cm]?[jt]sx?$/.test(id.split("?")[0])) return null;
      // never rewrite inside the package itself
      if (id.includes(`/node_modules/${pkg}/`)) return null;
      const out = rewriteBarrelImports(code, pkg, map);
      return out === null ? null : { code: out, map: null };
    },
  };
}
