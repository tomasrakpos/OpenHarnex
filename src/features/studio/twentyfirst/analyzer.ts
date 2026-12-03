// Pure TypeScript analyzer for 21st.dev / shadcn TSX component sources.
// Extracts real npm dependencies, icon/animation dependencies, CSS/style needs,
// compatibility warnings, and only the props genuinely declared in source.

import type {
  ImportedComponentAsset,
  ImportedComponentFile,
  ImportedPropDef,
  ImportedPropType,
} from "../engine/types";

export const HOST_PACKAGE_VERSIONS: Record<string, string> = {
  react: "18.3.1",
  "react-dom": "18.3.1",
  "lucide-react": "^1.72.0",
  "framer-motion": "^14.12.0",
  clsx: "^2.1.1",
  "tailwind-merge": "^3.7.0",
  "class-variance-authority": "^0.7.1",
  "tw-animate-css": "^1.4.0",
  zod: "^3.24.2",
  cmdk: "^1.1.1",
  recharts: "^3.10.1",
  three: "^0.187.0",
  "@react-three/fiber": "^8.18.0",
  "@react-three/drei": "^9.122.0",
  "@radix-ui/react-alert-dialog": "^1.2.1",
  "@radix-ui/react-checkbox": "^1.4.1",
  "@radix-ui/react-collapsible": "^1.2.1",
  "@radix-ui/react-dialog": "^1.3.1",
  "@radix-ui/react-dropdown-menu": "^2.2.1",
  "@radix-ui/react-label": "^2.1.17",
  "@radix-ui/react-popover": "^1.3.1",
  "@radix-ui/react-progress": "^1.2.1",
  "@radix-ui/react-select": "^2.4.1",
  "@radix-ui/react-slider": "^1.6.1",
  "@radix-ui/react-slot": "^1.5.0",
  "@radix-ui/react-switch": "^1.4.1",
  "@radix-ui/react-tabs": "^1.2.1",
  "@radix-ui/react-tooltip": "^1.4.1",
  sonner: "^2.0.8",
};

export const SANDBOX_SHIMMED_PACKAGES = new Set([
  "react",
  "react-dom",
  "react-dom/client",
  "react/jsx-runtime",
  "lucide-react",
  "framer-motion",
  "motion",
  "motion/react",
  "clsx",
  "tailwind-merge",
  "class-variance-authority",
  "zod",
  "@radix-ui/react-slot",
  "next/image",
  "next/link",
  "next/navigation",
]);

const NODE_ONLY_PACKAGES = new Set([
  "fs",
  "path",
  "child_process",
  "os",
  "net",
  "tls",
  "http",
  "https",
  "node:fs",
  "node:path",
  "node:child_process",
  "next/headers",
  "next/server",
]);

export interface DependencyStatusItem {
  name: string;
  kind: "npm" | "icon" | "animation" | "style" | "internal";
  installedInHost: boolean;
  hostVersion?: string;
  sandboxSupported: "native" | "esm-cdn" | "unsupported";
  note?: string;
}

export interface ComponentAnalysis {
  npmPackages: string[];
  iconNames: string[];
  animationLibraries: string[];
  internalImports: string[];
  missingLocalFiles: string[];
  styleRequirements: string[];
  compatibilityWarnings: string[];
  dependencyItems: DependencyStatusItem[];
  propSchema: ImportedPropDef[];
  variants: string[];
  entryPath: string;
  demoPath?: string;
}

function packageNameFromImport(specifier: string): string | null {
  if (!specifier || specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("@/") || specifier.startsWith("~/")) {
    return null;
  }
  if (specifier.startsWith("@")) {
    const parts = specifier.split("/");
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier;
  }
  return specifier.split("/")[0] ?? null;
}

function normalizePath(p: string): string {
  return p.replace(/^\.?\//, "").replace(/^src\//, "");
}

function resolveLocalFile(fromPath: string, specifier: string, allPaths: Set<string>): boolean {
  const candidates: string[] = [];
  if (specifier.startsWith("@/") || specifier.startsWith("~/")) {
    const rel = specifier.slice(2);
    candidates.push(rel);
  } else if (specifier.startsWith(".")) {
    const baseParts = normalizePath(fromPath).split("/");
    baseParts.pop();
    for (const seg of specifier.split("/")) {
      if (seg === "." || !seg) continue;
      if (seg === "..") baseParts.pop();
      else baseParts.push(seg);
    }
    candidates.push(baseParts.join("/"));
  }
  const exts = ["", ".tsx", ".ts", ".jsx", ".js", ".css", "/index.tsx", "/index.ts"];
  for (const c of candidates) {
    const clean = normalizePath(c);
    if (clean === "lib/utils" || clean === "utils") return true; // Virtual cn() provided by sandbox
    for (const ext of exts) {
      if (allPaths.has(clean + ext)) return true;
    }
  }
  return false;
}

function toLabel(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/^\w/, (c) => c.toUpperCase());
}

function parseLiteralValue(raw: string): unknown {
  const t = raw.trim();
  if (t === "true") return true;
  if (t === "false") return false;
  if (/^-?\d+(?:\.\d+)?$/.test(t)) return Number(t);
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")) || (t.startsWith("`") && t.endsWith("`"))) {
    return t.slice(1, -1);
  }
  return undefined;
}

function inferPropType(key: string, tsType: string, defaultValue: unknown): { type: ImportedPropType; options?: string[] } {
  const lowerKey = key.toLowerCase();
  const cleanType = tsType.replace(/\s+/g, " ").trim();

  // Union of string literals -> select dropdown
  const unionMatches = Array.from(cleanType.matchAll(/["']([^"']+)["']/g)).map((m) => m[1]!);
  if (unionMatches.length >= 2 && /^[\s|"'a-zA-Z0-9_-]+$/.test(cleanType)) {
    return { type: "select", options: Array.from(new Set(unionMatches)) };
  }

  if (cleanType === "boolean" || typeof defaultValue === "boolean") return { type: "boolean" };
  if (cleanType === "number" || typeof defaultValue === "number") return { type: "number" };
  if (/color|bg|background|tint|glow|accent|stroke/i.test(lowerKey) && (typeof defaultValue === "string" || cleanType.includes("string"))) {
    if (typeof defaultValue === "string" && /^#[0-9a-f]{3,8}$|^rgb|^hsl/i.test(defaultValue)) {
      return { type: "color" };
    }
  }
  if (/^(href|url|src|link|image|avatar|video)/i.test(lowerKey) || /url$|src$|href$/i.test(lowerKey)) {
    return { type: "url" };
  }
  if (/^(description|subtitle|bio|summary|body|content|quote|caption)$/i.test(lowerKey)) {
    return { type: "textarea" };
  }
  return { type: "string" };
}

function extractCvaVariants(code: string): { propOptions: Record<string, string[]>; variantsList: string[] } {
  const propOptions: Record<string, string[]> = {};
  const variantsList: string[] = [];
  const cvaIdx = code.indexOf("variants:");
  if (cvaIdx === -1) return { propOptions, variantsList };
  const slice = code.slice(cvaIdx, Math.min(code.length, cvaIdx + 1800));
  const groupRe = /\b([a-zA-Z_]\w*)\s*:\s*\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = groupRe.exec(slice)) !== null) {
    const groupName = m[1]!;
    if (groupName === "variants" || groupName === "defaultVariants") continue;
    const body = m[2]!;
    const keys = Array.from(body.matchAll(/(?:^|[,{\n])\s*["']?([a-zA-Z0-9_-]+)["']?\s*:/gm)).map((k) => k[1]!);
    if (keys.length >= 2) {
      propOptions[groupName] = Array.from(new Set(keys));
      if (groupName === "variant") variantsList.push(...propOptions[groupName]!);
    }
  }
  return { propOptions, variantsList: Array.from(new Set(variantsList)) };
}

export function extractPropsFromSource(code: string): { propSchema: ImportedPropDef[]; variants: string[] } {
  const propsMap = new Map<string, ImportedPropDef>();
  const { propOptions, variantsList } = extractCvaVariants(code);

  // 1. Parse `interface FooProps { ... }` or `type FooProps = { ... }`
  const typeBlockRe = /(?:interface\s+\w*Props\w*(?:\s+extends\s+[^{]+)?|type\s+\w*Props\w*\s*=\s*(?:[^{]*&\s*)?)\s*\{([\s\S]{0,4000}?)\n\}/g;
  let blockMatch: RegExpExecArray | null;
  while ((blockMatch = typeBlockRe.exec(code)) !== null) {
    const body = blockMatch[1] ?? "";
    const lineRe = /^\s*(?:\/\*\*?([\s\S]*?)\*\/\s*)?([a-zA-Z_]\w*)\??\s*:\s*([^;\n]+)/gm;
    let lineMatch: RegExpExecArray | null;
    while ((lineMatch = lineRe.exec(body)) !== null) {
      const key = lineMatch[2]!;
      const tsType = (lineMatch[3] ?? "").trim();
      if (/^(children|className|style|ref|key|on[A-Z]\w*)$/.test(key)) continue;
      if (/=>|React\.ReactNode|ReactNode|JSX\.Element|ReactElement|ComponentType/.test(tsType)) continue;
      const inferred = inferPropType(key, tsType, undefined);
      const options = propOptions[key] ?? inferred.options;
      propsMap.set(key, {
        key,
        label: toLabel(key),
        type: options?.length ? "select" : inferred.type,
        ...(options?.length ? { options } : {}),
        ...(lineMatch[1] ? { description: lineMatch[1].replace(/\*/g, "").trim() } : {}),
      });
    }
  }

  // 2. Capture cva variant props even if interface extends VariantProps<typeof ...>
  for (const [key, opts] of Object.entries(propOptions)) {
    if (!propsMap.has(key) && opts.length >= 2) {
      propsMap.set(key, {
        key,
        label: toLabel(key),
        type: "select",
        options: opts,
        defaultValue: opts[0],
      });
    }
  }

  // 3. Parse destructured function defaults `{ title = "Hello", size = "md", disabled = false }`
  const fnArgsRe = /(?:function\s+[A-Z]\w*|const\s+[A-Z]\w*\s*=[^=]*)\(\s*\{([\s\S]{0,1600}?)\}/g;
  let fnMatch: RegExpExecArray | null;
  while ((fnMatch = fnArgsRe.exec(code)) !== null) {
    const params = fnMatch[1] ?? "";
    const defRe = /\b([a-zA-Z_]\w*)\s*=\s*("[^"]*"|'[^']*'|`[^`]*`|true|false|-?\d+(?:\.\d+)?)/g;
    let dm: RegExpExecArray | null;
    while ((dm = defRe.exec(params)) !== null) {
      const key = dm[1]!;
      if (/^(children|className|style|ref|key|on[A-Z]\w*)$/.test(key)) continue;
      const val = parseLiteralValue(dm[2]!);
      if (val === undefined) continue;
      const existing = propsMap.get(key);
      if (existing) {
        if (existing.defaultValue === undefined) existing.defaultValue = val;
        if (typeof val === "string" && /^#[0-9a-f]{3,8}$/i.test(val) && /color|bg|glow|accent/i.test(key)) {
          existing.type = "color";
        }
      } else {
        const inferred = inferPropType(key, typeof val, val);
        propsMap.set(key, {
          key,
          label: toLabel(key),
          type: inferred.type,
          defaultValue: val,
          ...(inferred.options ? { options: inferred.options } : {}),
        });
      }
    }
  }

  const finalVariants =
    variantsList.length > 0
      ? variantsList
      : (propsMap.get("variant")?.options ?? []);

  return {
    propSchema: Array.from(propsMap.values()).slice(0, 20),
    variants: finalVariants,
  };
}

export function analyzeComponentSource(
  files: ImportedComponentFile[],
  declaredDeps: string[] = [],
  cssVars?: Record<string, string>,
  installedHostMap: Record<string, string> = HOST_PACKAGE_VERSIONS,
): ComponentAnalysis {
  const npmSet = new Set<string>(declaredDeps.map((d) => d.trim()).filter(Boolean));
  const iconSet = new Set<string>();
  const animSet = new Set<string>();
  const internalSet = new Set<string>();
  const missingLocalSet = new Set<string>();
  const styleSet = new Set<string>();
  const warningSet = new Set<string>();

  const allPaths = new Set(files.map((f) => normalizePath(f.path)));
  const componentFile = files.find((f) => f.role === "component") ?? files[0];
  const demoFile = files.find((f) => f.role === "demo");

  for (const file of files) {
    const code = file.content;

    // Runtime imports (skip `import type`)
    const importRe = /^\s*import\s+(?!type\b)(?:([\s\S]*?)\s+from\s+)?["']([^"']+)["']\s*;?/gm;
    let im: RegExpExecArray | null;
    while ((im = importRe.exec(code)) !== null) {
      const clause = (im[1] ?? "").trim();
      const spec = im[2]!.trim();

      if (spec.endsWith(".css")) {
        styleSet.add(spec);
      }

      if (spec.startsWith(".") || spec.startsWith("@/") || spec.startsWith("~/")) {
        internalSet.add(spec);
        if (!resolveLocalFile(file.path, spec, allPaths)) {
          missingLocalSet.add(spec);
        }
        continue;
      }

      const pkg = packageNameFromImport(spec);
      if (!pkg) continue;
      if (pkg !== "react" && pkg !== "react-dom") npmSet.add(pkg);

      if (pkg === "lucide-react" && clause) {
        const named = clause.match(/\{([\s\S]*?)\}/)?.[1] ?? "";
        for (const token of named.split(",")) {
          const clean = token.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]?.trim();
          if (clean && /^[A-Z]/.test(clean)) iconSet.add(clean);
        }
      }

      if (pkg === "framer-motion" || pkg === "motion") {
        animSet.add(spec);
      }
      if (pkg === "gsap" || pkg === "lottie-react" || pkg === "@react-spring/web") {
        animSet.add(pkg);
      }
      if (NODE_ONLY_PACKAGES.has(spec) || NODE_ONLY_PACKAGES.has(pkg)) {
        warningSet.add(`"${spec}" requires a Node/Next.js server runtime and cannot run directly in a static browser sandbox.`);
      } else if (pkg === "remotion") {
        warningSet.add("Remotion components require a Remotion bundler and may carry Remotion commercial license terms.");
      } else if (spec === "next/image" || spec === "next/link" || spec === "next/navigation") {
        warningSet.add(`"${spec}" is automatically shimmed in Harnex Studio's browser preview; Next.js projects can use native imports.`);
      }
    }

    if (/tailwindcss-animate|tw-animate-css|\banimate-in\b|\bfade-in\b|\bslide-in-from-/i.test(code)) {
      animSet.add("tw-animate-css");
      styleSet.add("tw-animate-css animation utilities");
    }
    if (/@keyframes\s+[\w-]+/.test(code)) {
      styleSet.add("Custom @keyframes CSS");
    }
    if (/var\(--[a-z0-9-]+\)/i.test(code)) {
      styleSet.add("shadcn/Tailwind CSS variables");
    }
  }

  if (cssVars && Object.keys(cssVars).length > 0) {
    styleSet.add(`${Object.keys(cssVars).length} CSS theme variable(s)`);
  }
  if (missingLocalSet.size > 0) {
    warningSet.add(`Missing local/registry helper(s): ${Array.from(missingLocalSet).join(", ")}`);
  }

  const dependencyItems: DependencyStatusItem[] = [];
  for (const pkg of Array.from(npmSet).sort()) {
    const installedInHost = pkg in installedHostMap || pkg.startsWith("next/");
    const isNodeOnly = NODE_ONLY_PACKAGES.has(pkg);
    const sandboxSupported: DependencyStatusItem["sandboxSupported"] = isNodeOnly
      ? "unsupported"
      : SANDBOX_SHIMMED_PACKAGES.has(pkg) || pkg === "motion"
        ? "native"
        : "esm-cdn";
    dependencyItems.push({
      name: pkg,
      kind: pkg === "lucide-react" ? "icon" : animSet.has(pkg) || pkg === "framer-motion" || pkg === "motion" ? "animation" : "npm",
      installedInHost,
      hostVersion: installedHostMap[pkg],
      sandboxSupported,
      note:
        sandboxSupported === "native"
          ? "Built into Harnex Studio sandbox"
          : sandboxSupported === "esm-cdn"
            ? "Loaded safely via esm.sh in isolated iframe"
            : "Incompatible with browser-only runtime",
    });
  }

  const propResult = componentFile ? extractPropsFromSource(componentFile.content) : { propSchema: [], variants: [] };

  return {
    npmPackages: Array.from(npmSet).sort(),
    iconNames: Array.from(iconSet).sort(),
    animationLibraries: Array.from(animSet).sort(),
    internalImports: Array.from(internalSet).sort(),
    missingLocalFiles: Array.from(missingLocalSet).sort(),
    styleRequirements: Array.from(styleSet).sort(),
    compatibilityWarnings: Array.from(warningSet),
    dependencyItems,
    propSchema: propResult.propSchema,
    variants: propResult.variants,
    entryPath: componentFile?.path ?? "components/ui/component.tsx",
    demoPath: demoFile?.path,
  };
}

export function buildDependenciesRecord(packages: string[], hostMap = HOST_PACKAGE_VERSIONS): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pkg of packages) {
    out[pkg] = hostMap[pkg] ?? "latest";
  }
  return out;
}

export function buildImportedAsset(params: {
  id: string;
  source: ImportedComponentAsset["source"];
  ref: string;
  name: string;
  description?: string;
  author?: string;
  category?: string;
  url?: string;
  license?: string;
  files: ImportedComponentFile[];
  declaredDeps?: string[];
  registryDependencies?: string[];
  cssVars?: Record<string, string>;
  installedHostMap?: Record<string, string>;
}): { asset: ImportedComponentAsset; analysis: ComponentAnalysis } {
  const analysis = analyzeComponentSource(
    params.files,
    params.declaredDeps ?? [],
    params.cssVars,
    params.installedHostMap ?? HOST_PACKAGE_VERSIONS,
  );
  const customCss = params.files
    .filter((f) => f.role === "style" || f.path.endsWith(".css"))
    .map((f) => f.content)
    .join("\n\n");

  const asset: ImportedComponentAsset = {
    id: params.id,
    source: params.source,
    ref: params.ref,
    name: params.name,
    description: params.description,
    author: params.author,
    category: params.category,
    url: params.url,
    license: params.license,
    files: params.files,
    entryPath: analysis.entryPath,
    demoPath: analysis.demoPath,
    dependencies: buildDependenciesRecord(analysis.npmPackages, params.installedHostMap),
    registryDependencies: params.registryDependencies ?? [],
    cssVars: params.cssVars,
    customCss: customCss || undefined,
    propSchema: analysis.propSchema,
    variants: analysis.variants,
    installedAt: Date.now(),
  };

  return { asset, analysis };
}
