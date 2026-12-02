import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseReexportBarrel, rewriteBarrelImports } from "../scripts/barrelDirectImports";

const BARREL = `import { A } from "./a/A.js";
import { B, B as B2 } from "./b/B.js";
export {
  A,
  B as OldB,
  B2 as B,
};
//# sourceMappingURL=index.js.map`;

const toPosix = (p: string) => p.split(path.sep).join("/");

describe("barrelDirectImports", () => {
  const map = parseReexportBarrel(BARREL, "/pkg");

  it("maps exported names (including aliases) to concrete files", () => {
    expect(map.get("A")).toEqual({ file: path.resolve("/pkg/a/A.js"), imported: "A" });
    expect(map.get("OldB")).toEqual({ file: path.resolve("/pkg/b/B.js"), imported: "B" });
    expect(map.get("B")).toEqual({ file: path.resolve("/pkg/b/B.js"), imported: "B" });
  });

  it("rewrites value imports, keeps unknown names on the barrel and preserves line count", () => {
    const code = `import { A as A$1,\n  B, Unknown } from 'pkg';\nimport type { T } from "pkg";\nconsole.log(A$1, B);`;
    const out = rewriteBarrelImports(code, "pkg", map)!;
    expect(out).toContain(`import { A as A$1 } from "${toPosix(path.resolve("/pkg/a/A.js"))}";`);
    expect(out).toContain(`import { B } from "${toPosix(path.resolve("/pkg/b/B.js"))}";`);
    expect(out).toContain(`import { Unknown } from "pkg";`);
    expect(out).toContain(`import type { T } from "pkg";`);
    expect(out.split("\n").length).toBe(code.split("\n").length);
  });

  it("returns null when nothing can be rewritten", () => {
    expect(rewriteBarrelImports(`import { Nope } from "pkg";`, "pkg", map)).toBeNull();
    expect(rewriteBarrelImports(`import x from "other";`, "pkg", map)).toBeNull();
  });

  it("parses the real three-stdlib barrel and every target exists", () => {
    const real = path.resolve(__dirname, "../node_modules/three-stdlib/index.js");
    if (!existsSync(real)) return;
    const parsed = parseReexportBarrel(readFileSync(real, "utf8"), path.dirname(real));
    expect(parsed.size).toBeGreaterThan(200);
    for (const name of ["OrbitControls", "RGBELoader", "EXRLoader", "GroundProjectedEnv", "isWebGL2Available"]) {
      const t = parsed.get(name);
      expect(t, name).toBeDefined();
      expect(existsSync(t!.file), name).toBe(true);
    }
  });
});
