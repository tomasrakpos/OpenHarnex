import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseLucideBarrel, rewriteLucideImports } from "../scripts/lucideDirectImports";

const root = path.resolve(__dirname, "..");
const barrel = readFileSync(path.join(root, "node_modules/lucide-react/dist/esm/lucide-react.mjs"), "utf8");
const map = parseLucideBarrel(barrel);

describe("lucide direct imports (build plugin)", () => {
  it("parses the installed barrel, including aliases and non-icon exports", () => {
    expect(map.size).toBeGreaterThan(1000);
    expect(map.get("Loader2")).toEqual({ source: "lucide-react/dist/esm/icons/loader-circle.mjs", imported: "default" });
    expect(map.get("LoaderCircle")?.source).toBe(map.get("Loader2")?.source);
    expect(map.get("createLucideIcon")).toEqual({ source: "lucide-react/dist/esm/createLucideIcon.mjs", imported: "default" });
    expect(map.get("LucideProvider")).toEqual({ source: "lucide-react/dist/esm/context.mjs", imported: "LucideProvider" });
    // every mapped icon file really exists on disk
    for (const name of ["Check", "X", "Loader2", "PanelsTopLeft", "Sparkles"]) {
      const target = map.get(name)!;
      expect(existsSync(path.join(root, "node_modules", target.source))).toBe(true);
    }
  });

  it("rewrites named imports, keeps aliases, types and unknown names on the barrel", () => {
    const code = `import { Check, Loader2 as Spinner, type LucideIcon, NotARealIcon } from "lucide-react";\nconst a = 1;`;
    const out = rewriteLucideImports(code, map)!;
    expect(out).toContain('import Check from "lucide-react/dist/esm/icons/check.mjs";');
    expect(out).toContain('import Spinner from "lucide-react/dist/esm/icons/loader-circle.mjs";');
    expect(out).toContain('import { type LucideIcon, NotARealIcon } from "lucide-react";');
    // line count preserved so downstream source maps stay line-accurate
    expect(out.split("\n").length).toBe(code.split("\n").length);
  });

  it("handles multi-line imports and named non-default exports", () => {
    const code = `import {\n  Check,\n  LucideProvider as P,\n} from 'lucide-react';`;
    const out = rewriteLucideImports(code, map)!;
    expect(out).toContain('import Check from "lucide-react/dist/esm/icons/check.mjs";');
    expect(out).toContain('import { LucideProvider as P } from "lucide-react/dist/esm/context.mjs";');
    expect(out).not.toMatch(/from ['"]lucide-react['"]/);
    expect(out.split("\n").length).toBe(code.split("\n").length);
  });

  it("leaves unrelated code and other lucide entry points untouched", () => {
    expect(rewriteLucideImports(`import x from "react";`, map)).toBeNull();
    expect(rewriteLucideImports(`import { DynamicIcon } from "lucide-react/dynamic";`, map)).toBeNull();
    expect(rewriteLucideImports(`import { OnlyUnknown } from "lucide-react";`, map)).toBeNull();
  });
});
