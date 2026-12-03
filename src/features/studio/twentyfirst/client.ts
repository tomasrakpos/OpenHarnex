// Frontend client & cache for Harnex Studio's unified component library (`/api/twentyfirst/*` + offline Native catalog).
//
// Security: 21st.dev API keys are strictly centralized server-side.
// Browser code never stores, reads, or transmits 21st.dev API keys.

import type { ImportedComponentAsset, ImportedComponentFile } from "../engine/types";
import { buildImportedAsset, HOST_PACKAGE_VERSIONS, type ComponentAnalysis } from "./analyzer";

export type ComponentSourceFilter = "all" | "native" | "21st.dev" | "open-source";

export type TwentyFirstDiagnosticStatus =
  | "connected"
  | "not_configured"
  | "invalid_credentials"
  | "rate_limited"
  | "network_error"
  | "service_unavailable"
  | "unverified";

export interface TwentyFirstCategory {
  id: string;
  label: string;
  query: string;
}

export const TWENTYFIRST_CATEGORIES: TwentyFirstCategory[] = [
  { id: "all", label: "All", query: "popular ui component" },
  { id: "buttons", label: "Buttons", query: "button" },
  { id: "cards", label: "Cards", query: "card" },
  { id: "inputs", label: "Inputs", query: "input search select" },
  { id: "dialogs", label: "Dialogs", query: "dialog drawer sheet" },
  { id: "navigation", label: "Navbars", query: "navbar navigation menu" },
  { id: "sidebars", label: "Sidebars", query: "sidebar dashboard" },
  { id: "forms", label: "Forms", query: "form" },
  { id: "hero", label: "Hero Sections", query: "hero section" },
  { id: "pricing", label: "Pricing Sections", query: "pricing section" },
  { id: "dashboards", label: "Dashboards", query: "dashboard sidebar stats" },
  { id: "landing", label: "Landing Blocks", query: "features testimonials footer faq" },
  { id: "backgrounds", label: "Backgrounds", query: "background gradient grid aurora" },
  { id: "animations", label: "Animations", query: "animated motion" },
  { id: "logos", label: "Logos (SVGL)", query: "" },
];

export interface TwentyFirstCatalogItem {
  id: string;
  name: string;
  slug: string;
  author: string;
  demoName?: string;
  description: string;
  previewImage?: string;
  videoUrl?: string;
  url: string;
  registryUrl?: string;
  installCommand?: string;
  type: string;
  category: string;
  tags: string[];
  price: number;
  isPaid: boolean;
  downloads?: number;
  sourceLabel?: string;
}

export interface TwentyFirstLogoItem {
  id?: number | string;
  title: string;
  category?: string | string[];
  route: string | { light?: string; dark?: string };
  url?: string;
}

export interface TwentyFirstStatus {
  configured: boolean;
  source: "server" | "none";
  status: TwentyFirstDiagnosticStatus;
  authValid: boolean | null;
  message?: string;
  latencyMs?: number | null;
  retryAfterSec?: number | null;
  usage: Record<string, unknown> | null;
  checkedAt?: number;
  endpoints: {
    mcp: string;
    registry: string;
    svgl: string;
  };
}

export interface TwentyFirstComponentBundle {
  id: string;
  name: string;
  author: string;
  slug: string;
  description: string;
  license?: string;
  url: string;
  dependencies: string[];
  devDependencies?: string[];
  registryDependencies: string[];
  cssVars?: Record<string, string>;
  files: ImportedComponentFile[];
  locked?: boolean;
  upgradeUrl?: string;
  message?: string;
  quota?: Record<string, unknown> | null;
}

export interface HostDepsStatus {
  devInstallerAvailable: boolean;
  reactVersion: string;
  dependencies: Record<string, string>;
}

/** Curated open-source shadcn-compatible registry components (zero API key required). */
export const OPEN_SOURCE_COMMUNITY_ITEMS: TwentyFirstCatalogItem[] = [
  {
    id: "os-shadcn-button",
    name: "Shadcn UI Button",
    slug: "button",
    author: "shadcn/ui",
    description: "Accessible Tailwind + CVA button primitive from the open-source shadcn/ui registry.",
    url: "https://ui.shadcn.com/docs/components/button",
    registryUrl: "https://ui.shadcn.com/r/styles/new-york-v4/button.json",
    type: "component",
    category: "buttons",
    tags: ["shadcn", "open-source", "button"],
    price: 0,
    isPaid: false,
    sourceLabel: "Open Source",
  },
  {
    id: "os-shadcn-card",
    name: "Shadcn UI Card",
    slug: "card",
    author: "shadcn/ui",
    description: "Composable header, content, and footer card container from shadcn/ui.",
    url: "https://ui.shadcn.com/docs/components/card",
    registryUrl: "https://ui.shadcn.com/r/styles/new-york-v4/card.json",
    type: "component",
    category: "cards",
    tags: ["shadcn", "open-source", "card"],
    price: 0,
    isPaid: false,
    sourceLabel: "Open Source",
  },
  {
    id: "os-shadcn-badge",
    name: "Shadcn UI Badge",
    slug: "badge",
    author: "shadcn/ui",
    description: "Compact status & category badge primitive with outline/secondary variants.",
    url: "https://ui.shadcn.com/docs/components/badge",
    registryUrl: "https://ui.shadcn.com/r/styles/new-york-v4/badge.json",
    type: "component",
    category: "buttons",
    tags: ["shadcn", "open-source", "badge"],
    price: 0,
    isPaid: false,
    sourceLabel: "Open Source",
  },
  {
    id: "os-shadcn-input",
    name: "Shadcn UI Input",
    slug: "input",
    author: "shadcn/ui",
    description: "Styled accessible form input primitive from the official shadcn/ui registry.",
    url: "https://ui.shadcn.com/docs/components/input",
    registryUrl: "https://ui.shadcn.com/r/styles/new-york-v4/input.json",
    type: "component",
    category: "inputs",
    tags: ["shadcn", "open-source", "input"],
    price: 0,
    isPaid: false,
    sourceLabel: "Open Source",
  },
];

const CACHE_TTL_MS = 5 * 60_000;
const searchCache = new Map<string, { at: number; results: TwentyFirstCatalogItem[] }>();
const componentCache = new Map<string, { at: number; data: TwentyFirstComponentBundle }>();

export class TwentyFirstApiError extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number, code: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const body = (await res.json().catch(() => null)) as
    | (T & { error?: { message?: string; code?: string; status?: number } })
    | null;
  if (!res.ok) {
    throw new TwentyFirstApiError(
      body?.error?.message || `Request failed (HTTP ${res.status}).`,
      res.status,
      body?.error?.code || "http_error",
    );
  }
  if (!body) throw new TwentyFirstApiError("Empty server response.", 502, "empty_response");
  return body as T;
}

export async function fetchTwentyFirstStatus(diagnose = false): Promise<TwentyFirstStatus> {
  return apiJson<TwentyFirstStatus>(`/api/twentyfirst/status${diagnose ? "?diagnose=1" : ""}`, {
    method: "GET",
  });
}

export async function runTwentyFirstDiagnostics(fresh = true): Promise<TwentyFirstStatus> {
  return apiJson<TwentyFirstStatus>(`/api/twentyfirst/diagnostics${fresh ? "?fresh=1" : ""}`, {
    method: "GET",
  });
}

export async function searchTwentyFirstCatalog(params: {
  query: string;
  category?: string;
  limit?: number;
  type?: "component" | "theme" | "template" | "all";
  freeOnly?: boolean;
  signal?: AbortSignal;
}): Promise<{ results: TwentyFirstCatalogItem[]; quota?: unknown }> {
  const limit = Math.min(40, Math.max(6, params.limit ?? 16));
  const key = JSON.stringify({
    q: params.query.trim().toLowerCase(),
    c: params.category ?? "all",
    l: limit,
    t: params.type ?? "component",
    f: !!params.freeOnly,
  });
  const cached = searchCache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return { results: cached.results };
  }

  const data = await apiJson<{ results: TwentyFirstCatalogItem[]; quota?: unknown }>("/api/twentyfirst/search", {
    method: "POST",
    signal: params.signal,
    body: JSON.stringify({
      query: params.query.trim() || "ui component",
      type: params.type ?? "component",
      limit,
      ...(params.freeOnly ? { free: true } : {}),
    }),
  });
  searchCache.set(key, { at: Date.now(), results: data.results ?? [] });
  return data;
}

export async function fetchTwentyFirstRegistryNamespace(namespace: string): Promise<TwentyFirstCatalogItem[]> {
  const clean = namespace.trim().replace(/^@/, "");
  const data = await apiJson<{ results: TwentyFirstCatalogItem[] }>(
    `/api/twentyfirst/registry?namespace=${encodeURIComponent(clean)}`,
    { method: "GET" },
  );
  return data.results ?? [];
}

export async function fetchTwentyFirstLogos(search: string, limit = 24): Promise<TwentyFirstLogoItem[]> {
  const data = await apiJson<{ results: TwentyFirstLogoItem[] }>(
    `/api/twentyfirst/logos?search=${encodeURIComponent(search.trim())}&limit=${limit}`,
    { method: "GET" },
  );
  return data.results ?? [];
}

export async function fetchTwentyFirstComponent(input: {
  id?: string;
  author?: string;
  slug?: string;
  registryUrl?: string;
}): Promise<TwentyFirstComponentBundle> {
  const cacheKey = JSON.stringify(input);
  const cached = componentCache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return cached.data;
  }

  const data = await apiJson<TwentyFirstComponentBundle>("/api/twentyfirst/component", {
    method: "POST",
    body: JSON.stringify(input),
  });
  if (!data.locked && data.files?.length) {
    componentCache.set(cacheKey, { at: Date.now(), data });
  }
  return data;
}

export async function fetchHostDepsStatus(): Promise<HostDepsStatus> {
  try {
    return await apiJson<HostDepsStatus>("/api/twentyfirst/deps", { method: "GET" });
  } catch {
    return {
      devInstallerAvailable: false,
      reactVersion: HOST_PACKAGE_VERSIONS.react ?? "18.3.1",
      dependencies: HOST_PACKAGE_VERSIONS,
    };
  }
}

export async function installMissingHostDeps(packages: string[]): Promise<{
  devInstallerAvailable: boolean;
  installed: string[];
  skipped: string[];
  blocked: Array<{ name: string; reason: string }>;
  output?: string;
  dependencies: Record<string, string>;
}> {
  return apiJson("/api/twentyfirst/deps/install", {
    method: "POST",
    body: JSON.stringify({ packages }),
  });
}

export function buildAssetFromBundle(
  bundle: TwentyFirstComponentBundle,
  meta?: Partial<TwentyFirstCatalogItem>,
  hostDeps?: Record<string, string>,
): { asset: ImportedComponentAsset; analysis: ComponentAnalysis } {
  const rawSlug = (bundle.slug || meta?.slug || bundle.name || "component")
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const authorClean = (bundle.author || meta?.author || "21st")
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-");
  const isOpenSource = meta?.sourceLabel === "Open Source" || (bundle.url || "").includes("ui.shadcn.com");
  const id = `${isOpenSource ? "os" : "21st"}-${authorClean}-${rawSlug}`.slice(0, 100);
  return buildImportedAsset({
    id,
    source: isOpenSource ? "shadcn-url" : "21st.dev",
    ref: bundle.author && bundle.slug ? `${bundle.author}/${bundle.slug}` : bundle.id,
    name: bundle.name || meta?.name || "External Component",
    description: bundle.description || meta?.description,
    author: bundle.author || meta?.author,
    category: meta?.category || "custom",
    url: bundle.url || meta?.url,
    license: bundle.license || (isOpenSource ? "MIT (Open Source)" : "See component listing"),
    files: bundle.files,
    declaredDeps: [...(bundle.dependencies ?? []), ...(bundle.devDependencies ?? [])],
    registryDependencies: bundle.registryDependencies ?? [],
    cssVars: bundle.cssVars,
    installedHostMap: hostDeps && Object.keys(hostDeps).length ? hostDeps : HOST_PACKAGE_VERSIONS,
  });
}

export function parseManualImport(input: {
  name?: string;
  codeOrJson: string;
  hostDeps?: Record<string, string>;
}):
  | { mode: "registry-url"; author?: string; slug?: string; registryUrl: string }
  | { mode: "asset"; asset: ImportedComponentAsset; analysis: ComponentAnalysis } {
  const trimmed = input.codeOrJson.trim();
  if (!trimmed) throw new Error("Paste a registry URL, author/slug, registry JSON, or TSX code.");

  // 1. URL like https://21st.dev/r/user/slug or https://21st.dev/community/components/user/slug or https://21st.dev/user/slug
  const urlMatch = /^https:\/\/21st\.dev\/(?:r\/|community\/components\/)?([^/?#]+)\/([^/?#]+)/i.exec(trimmed);
  if (urlMatch) {
    const author = decodeURIComponent(urlMatch[1]!);
    const slug = decodeURIComponent(urlMatch[2]!);
    return {
      mode: "registry-url",
      author,
      slug,
      registryUrl: `https://21st.dev/r/${encodeURIComponent(author)}/${encodeURIComponent(slug)}`,
    };
  }

  // 2. Any HTTPS shadcn registry JSON URL
  if (/^https:\/\/[^\s]+\.json(?:\?.*)?$/i.test(trimmed) || /^https:\/\/[^\s]+\/r\/[^\s]+$/i.test(trimmed)) {
    return { mode: "registry-url", registryUrl: trimmed };
  }

  // 3. `author/slug` shorthand
  const pairMatch = /^@?([a-z0-9._-]+)\/([a-z0-9._-]+)$/i.exec(trimmed);
  if (pairMatch) {
    const author = pairMatch[1]!;
    const slug = pairMatch[2]!;
    return {
      mode: "registry-url",
      author,
      slug,
      registryUrl: `https://21st.dev/r/${encodeURIComponent(author)}/${encodeURIComponent(slug)}`,
    };
  }

  // 4. Raw shadcn registry JSON object
  if (trimmed.startsWith("{")) {
    const parsed = JSON.parse(trimmed) as {
      name?: string;
      title?: string;
      description?: string;
      author?: string;
      license?: string;
      dependencies?: string[];
      registryDependencies?: string[];
      files?: Array<{ path?: string; target?: string; content?: string; type?: string }>;
      cssVars?: Record<string, Record<string, string>>;
    };
    const files: ImportedComponentFile[] = (parsed.files ?? [])
      .filter((f) => typeof f.content === "string")
      .map((f, idx) => {
        const p = (f.target || f.path || `components/ui/imported-${idx}.tsx`).replace(/^\/+/, "");
        return {
          path: p,
          content: f.content!,
          role: p.endsWith(".css") ? "style" : p.includes("demo") ? "demo" : "component",
        };
      });
    if (!files.length) throw new Error("Registry JSON contains no component files.");
    const flatVars: Record<string, string> = {};
    for (const scope of Object.values(parsed.cssVars ?? {})) {
      if (scope && typeof scope === "object") {
        for (const [k, v] of Object.entries(scope)) if (typeof v === "string") flatVars[k] = v;
      }
    }
    const cleanName = input.name?.trim() || parsed.title || parsed.name || "Imported Component";
    const id = `manual-${cleanName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${Date.now().toString(36)}`;
    const built = buildImportedAsset({
      id,
      source: "manual",
      ref: parsed.name || cleanName,
      name: cleanName,
      description: parsed.description,
      author: parsed.author,
      license: parsed.license,
      files,
      declaredDeps: parsed.dependencies ?? [],
      registryDependencies: parsed.registryDependencies ?? [],
      cssVars: flatVars,
      installedHostMap: input.hostDeps,
    });
    return { mode: "asset", ...built };
  }

  // 5. Raw TSX / JSX component source code
  const inferredName =
    input.name?.trim() ||
    trimmed.match(/export\s+(?:default\s+)?(?:function|const)\s+([A-Z]\w*)/)?.[1] ||
    "CustomReactComponent";
  const slug = inferredName.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const built = buildImportedAsset({
    id: `manual-${slug}-${Date.now().toString(36)}`,
    source: "manual",
    ref: slug,
    name: inferredName,
    files: [
      {
        path: `components/ui/${slug}.tsx`,
        content: trimmed,
        role: "component",
      },
    ],
    installedHostMap: input.hostDeps,
  });
  return { mode: "asset", ...built };
}

export function clearTwentyFirstCaches(): void {
  searchCache.clear();
  componentCache.clear();
}
