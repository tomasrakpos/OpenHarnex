// Build-only Vite plugin: rewrites `import { A, B as C } from "lucide-react"`
// into direct per-icon imports (`lucide-react/dist/esm/icons/a.mjs`).
//
// Why: the lucide-react barrel re-exports ~2,000 icon modules. Rollup has to
// load and parse every one of them before tree-shaking can drop the unused
// ones — that was 2,066 of 4,047 modules (51 %) in this app's production graph
// and the main reason `vite build` ran out of memory / thrashed on small
// build machines. Direct imports keep only the icons the app actually uses.
//
// The name → file map is read from the installed package's own barrel file, so
// aliases (e.g. Loader2 → loader-circle.mjs) and upgrades are handled
// automatically. Anything not found in the map stays on the barrel import, so
// the transform can never break an import — at worst it saves nothing.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { Plugin } from "vite";

export interface LucideExportTarget {
  /** Module specifier to import from. */
  source: string;
  /** Export name inside that module ("default" for icon files). */
  imported: string;
}

const EXPORT_RE = /export\s*\{([^}]*)\}\s*from\s*['"]\.\/([^'"]+)['"]/g;

/** Parses the lucide-react ESM barrel into a name → direct-module map. */
export function parseLucideBarrel(barrelSource: string, pkg = "lucide-react"): Map<string, LucideExportTarget> {
  const map = new Map<string, LucideExportTarget>();
  EXPORT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = EXPORT_RE.exec(barrelSource)) !== null) {
    const file = match[2]!;
    for (const raw of match[1]!.split(",")) {
      const part = raw.trim();
      if (!part) continue;
      const [imported, local] = part.split(/\s+as\s+/).map((s) => s.trim());
      if (!imported) continue;
      map.set(local ?? imported, { source: `${pkg}/dist/esm/${file}`, imported });
    }
  }
  return map;
}

const IMPORT_RE = /import\s*\{([^}]*)\}\s*from\s*(['"])lucide-react\2\s*;?/g;

/**
 * Rewrites named imports from the lucide-react barrel. Returns null when the
 * code has nothing to rewrite.
 */
export function rewriteLucideImports(code: string, map: Map<string, LucideExportTarget>): string | null {
  if (!code.includes("lucide-react")) return null;
  let changed = false;
  let counter = 0;
  const out = code.replace(IMPORT_RE, (full, clause: string) => {
    const direct: string[] = [];
    const residual: string[] = [];
    for (const raw of clause.split(",")) {
      const spec = raw.trim();
      if (!spec) continue;
      if (/^type\s/.test(spec)) {
        residual.push(spec);
        continue;
      }
      const [imported, local] = spec.split(/\s+as\s+/).map((s) => s.trim());
      const target = imported ? map.get(imported) : undefined;
      if (!imported || !target) {
        residual.push(spec);
        continue;
      }
      const binding = local ?? imported;
      if (target.imported === "default") {
        direct.push(`import ${binding} from "${target.source}";`);
      } else {
        direct.push(
          target.imported === binding
            ? `import { ${binding} } from "${target.source}";`
            : `import { ${target.imported} as ${binding} } from "${target.source}";`,
        );
      }
      counter += 1;
    }
    if (direct.length === 0) return full;
    changed = true;
    const rest = residual.length ? `import { ${residual.join(", ")} } from "lucide-react";` : "";
    // Keep the original number of line breaks so line numbers (and any
    // upstream source map) stay accurate for the rest of the file.
    const newlines = "\n".repeat((full.match(/\n/g) ?? []).length);
    return [...direct, rest].filter(Boolean).join(" ") + newlines;
  });
  return changed && counter > 0 ? out : null;
}

export function lucideDirectImports(): Plugin {
  let map: Map<string, LucideExportTarget> | null = null;
  return {
    name: "openharnex-lucide-direct-imports",
    apply: "build",
    buildStart() {
      try {
        const require = createRequire(import.meta.url);
        const pkgJson = require.resolve("lucide-react/package.json");
        const barrel = path.join(path.dirname(pkgJson), "dist", "esm", "lucide-react.mjs");
        map = parseLucideBarrel(readFileSync(barrel, "utf8"));
        if (map.size < 100) {
          this.warn(`lucide barrel parse found only ${map.size} exports; direct imports disabled`);
          map = null;
        }
      } catch (error) {
        this.warn(`lucide direct imports disabled: ${error instanceof Error ? error.message : String(error)}`);
        map = null;
      }
    },
    transform(code, id) {
      if (!map || id.includes("/node_modules/") || !/\.[cm]?[jt]sx?($|\?)/.test(id)) return null;
      const next = rewriteLucideImports(code, map);
      return next === null ? null : { code: next, map: null };
    },
  };
}
