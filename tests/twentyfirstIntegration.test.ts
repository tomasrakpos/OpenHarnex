import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearTwentyFirstServerCaches, handleTwentyFirst } from "../functions/api/_lib/twentyfirstHandler";
import {
  createDocument,
  parseDocument,
  registerExternalComponent,
  registerExternalComponentSafe,
  setProps,
} from "../src/features/studio/engine/document";
import { exportSite, exportTwentyFirstBundle } from "../src/features/studio/engine/render";
import { analyzeComponentSource, buildImportedAsset } from "../src/features/studio/twentyfirst/analyzer";
import { parseManualImport } from "../src/features/studio/twentyfirst/client";
import {
  getNativeComponentBuilt,
  NATIVE_COMPONENTS,
  searchNativeCatalog,
  type NativeCategoryId,
} from "../src/features/studio/twentyfirst/nativeCatalog";
import { compileTwentyFirstSandboxHtml } from "../src/features/studio/twentyfirst/sandboxCompiler";

const SAMPLE_TSX = `
import React from "react";
import { motion } from "framer-motion";
import { ArrowRight, Check } from "lucide-react";
import { cn } from "@/lib/utils";

export interface GlowCardProps {
  title?: string;
  accentColor?: string;
  featured?: boolean;
  variant?: "glass" | "solid" | "outline";
  count?: number;
}

export function GlowCard({
  title = "Launch Faster",
  accentColor = "#ea580c",
  featured = true,
  variant = "glass",
  count = 3,
}: GlowCardProps) {
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      className={cn("rounded-2xl border border-[var(--border)] p-6")}
      style={{ borderColor: accentColor }}
    >
      <h3>{title} ({count})</h3>
      {featured && <Check className="size-4" />}
      <ArrowRight className="size-4" />
    </motion.div>
  );
}
`;

describe("21st.dev analyzer & prop schema extraction", () => {
  it("extracts npm dependencies, icons, animations, CSS vars, and genuine propSchema", () => {
    const analysis = analyzeComponentSource([
      { path: "components/ui/glow-card.tsx", content: SAMPLE_TSX, role: "component" },
    ]);

    expect(analysis.npmPackages).toContain("framer-motion");
    expect(analysis.npmPackages).toContain("lucide-react");
    expect(analysis.iconNames).toEqual(expect.arrayContaining(["ArrowRight", "Check"]));
    expect(analysis.animationLibraries).toContain("framer-motion");
    expect(analysis.styleRequirements.some((s) => s.includes("CSS variables"))).toBe(true);

    const built = buildImportedAsset({
      id: "21st-demo-glow-card",
      source: "21st.dev",
      ref: "demo/glow-card",
      name: "GlowCard",
      author: "demo",
      license: "MIT",
      url: "https://21st.dev/demo/glow-card",
      files: [{ path: "components/ui/glow-card.tsx", content: SAMPLE_TSX, role: "component" }],
    });

    const keys = built.asset.propSchema.map((p) => p.key);
    expect(keys).toEqual(expect.arrayContaining(["title", "accentColor", "featured", "variant", "count"]));
    expect(built.asset.propSchema.find((p) => p.key === "accentColor")?.type).toBe("color");
    expect(built.asset.propSchema.find((p) => p.key === "featured")?.type).toBe("boolean");
    expect(built.asset.propSchema.find((p) => p.key === "variant")?.options).toEqual(["glass", "solid", "outline"]);
    expect(built.asset.variants).toEqual(["glass", "solid", "outline"]);
  });

  it("does not fabricate props when a component exposes no props interface and flags Node-only imports", () => {
    const zeroPropCode = `
      import fs from "fs";
      export function StaticBadge() { return <span>Badge</span>; }
    `;
    const built = buildImportedAsset({
      id: "21st-static",
      source: "manual",
      ref: "static",
      name: "StaticBadge",
      files: [{ path: "components/ui/static-badge.tsx", content: zeroPropCode, role: "component" }],
    });

    expect(built.asset.propSchema).toEqual([]);
    expect(built.analysis.compatibilityWarnings.some((w) => w.includes("Node") || w.includes("fs"))).toBe(true);
  });
});

describe("21st.dev isolated sandbox compiler", () => {
  it("compiles a standalone srcDoc HTML with ErrorBoundary, postMessage bridge, and no host secret leaks", () => {
    const { asset } = buildImportedAsset({
      id: "21st-demo-glow-card",
      source: "21st.dev",
      ref: "demo/glow-card",
      name: "GlowCard",
      files: [{ path: "components/ui/glow-card.tsx", content: SAMPLE_TSX, role: "component" }],
    });

    const html = compileTwentyFirstSandboxHtml({
      asset,
      instanceId: "n_test_1",
      componentProps: { title: "Hello Studio" },
      variantName: "glass",
      themeMode: "dark",
      interactive: true,
    });

    expect(html.toLowerCase()).toContain("<!doctype html>");
    expect(html).toContain("esm.sh");
    expect(html).toContain("__hx21Update");
    expect(html).toContain("n_test_1");
    expect(html).toContain("Hello Studio");
    expect(html).not.toContain("localStorage");
    expect(html).not.toContain("API_KEY_21ST");
  });
});

describe("21st.dev server handler (/api/twentyfirst/*)", () => {
  it("never exposes server API keys in /status and validates MCP JSON-RPC search", async () => {
    const secret = "21st_sk_super_secret_test_token";
    const env = { API_KEY_21ST: secret } as never;

    const statusRes = await handleTwentyFirst(
      new Request("http://localhost/api/twentyfirst/status", { method: "GET" }),
      env,
    );
    expect(statusRes.status).toBe(200);
    const statusText = await statusRes.text();
    expect(statusText).not.toContain(secret);
    expect(JSON.parse(statusText)).toMatchObject({ configured: true, source: "server" });

    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      expect(url).toBe("https://21st.dev/api/mcp");
      expect((init?.headers as Record<string, string>)["x-api-key"]).toBe(secret);
      const rpc = JSON.parse(String(init?.body ?? "{}"));
      expect(rpc.method).toBe("tools/call");
      expect(rpc.params.name).toBe("search");
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            structuredContent: {
              results: [
                {
                  id: "101",
                  name: "Aurora Hero",
                  description: "Animated aurora hero section",
                  author: "aceternity",
                  slug: "aurora-hero",
                  url: "https://21st.dev/aceternity/aurora-hero",
                  type: "component",
                  price: 0,
                },
              ],
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    try {
      const searchRes = await handleTwentyFirst(
        new Request("http://localhost/api/twentyfirst/search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: "aurora hero", limit: 12 }),
        }),
        env,
      );
      expect(searchRes.status).toBe(200);
      const body = (await searchRes.json()) as { results: Array<{ name: string; author: string }> };
      expect(body.results).toHaveLength(1);
      expect(body.results[0]?.name).toBe("Aurora Hero");
      expect(body.results[0]?.author).toBe("aceternity");
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("blocks SSRF / non-HTTPS or private registry URLs on /api/twentyfirst/component", async () => {
    const res = await handleTwentyFirst(
      new Request("http://localhost/api/twentyfirst/component", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ registryUrl: "http://127.0.0.1:8080/internal-secret.json" }),
      }),
      {} as never,
    );
    expect(res.status).toBe(400);
  });
});

describe("21st.dev document persistence, isolated export, and ZIP bundle", () => {
  it("persists externalComponents across parseDocument round-trips and emits sandboxed export + attribution", () => {
    const { asset } = buildImportedAsset({
      id: "21st-demo-glow-card",
      source: "21st.dev",
      ref: "demo/glow-card",
      name: "GlowCard",
      author: "demo",
      license: "MIT",
      url: "https://21st.dev/demo/glow-card",
      files: [{ path: "components/ui/glow-card.tsx", content: SAMPLE_TSX, role: "component" }],
      declaredDeps: ["framer-motion", "lucide-react"],
    });

    let doc = createDocument("21st Test");
    doc = registerExternalComponent(doc, asset);
    const nodeId = "n_21st_1";
    doc = {
      ...doc,
      nodes: {
        ...doc.nodes,
        [doc.rootId]: {
          ...doc.nodes[doc.rootId]!,
          children: [...doc.nodes[doc.rootId]!.children, nodeId],
        },
        [nodeId]: {
          id: nodeId,
          type: "component-21st",
          name: asset.name,
          parent: doc.rootId,
          children: [],
          props: {
            assetId: asset.id,
            variantName: "glass",
            themeMode: "dark",
            componentProps: { title: "Persisted Title" },
          },
          styles: { base: { default: {} } },
        },
      },
    };
    doc = setProps(doc, nodeId, { componentProps: { title: "Persisted Title" } });

    // Round-trip serialization (reload / duplication)
    const reloaded = parseDocument(JSON.stringify(doc));
    expect(reloaded.externalComponents?.[asset.id]?.name).toBe("GlowCard");
    expect(reloaded.externalComponents?.[asset.id]?.files).toHaveLength(1);
    expect(reloaded.nodes[nodeId]?.props.assetId).toBe(asset.id);

    // Exported HTML uses sandbox="allow-scripts" WITHOUT allow-same-origin
    const exported = exportSite(reloaded, (s) => s);
    expect(exported.html).toContain('sandbox="allow-scripts"');
    expect(exported.html).not.toContain('sandbox="allow-scripts allow-same-origin"');
    expect(exported.html).toContain("Persisted Title");

    // ZIP Bundle includes source files, merged dependencies, and license attribution
    const bundle = exportTwentyFirstBundle(reloaded);
    const paths = bundle.files.map((f) => f.path);
    expect(paths.some((p) => p.startsWith("components/21st/"))).toBe(true);
    expect(bundle.dependencies["framer-motion"]).toBeTruthy();
    expect(bundle.dependencies["lucide-react"]).toBeTruthy();
    expect(bundle.attribution).toContain("GlowCard");
    expect(bundle.attribution).toContain("demo");
    expect(bundle.attribution).toContain("MIT");
  });

  it("parses manual TSX and shadcn Registry JSON imports", () => {
    const manualTsx = parseManualImport({ name: "MyButton", codeOrJson: SAMPLE_TSX });
    expect(manualTsx.mode).toBe("asset");
    if (manualTsx.mode === "asset") {
      expect(manualTsx.asset.name).toBe("MyButton");
    }

    const urlImport = parseManualImport({ codeOrJson: "https://21st.dev/r/magicui/shimmer-button" });
    expect(urlImport.mode).toBe("registry-url");
    if (urlImport.mode === "registry-url") {
      expect(urlImport.author).toBe("magicui");
      expect(urlImport.slug).toBe("shimmer-button");
    }
  });

  it("never silently overwrites existing project component files on collision", () => {
    const baseAsset = buildImportedAsset({
      id: "21st-acme-hero",
      source: "21st.dev",
      ref: "acme/hero",
      name: "Acme Hero",
      files: [{ path: "components/ui/hero.tsx", content: "export function Hero(){ return <div>v1</div>; }", role: "component" }],
    }).asset;

    const modifiedAsset = buildImportedAsset({
      id: "21st-acme-hero",
      source: "21st.dev",
      ref: "acme/hero",
      name: "Acme Hero Updated",
      files: [{ path: "components/ui/hero.tsx", content: "export function Hero(){ return <div>v2</div>; }", role: "component" }],
    }).asset;

    let doc = createDocument("Safe Collision Test");
    const first = registerExternalComponentSafe(doc, baseAsset);
    doc = first.doc;
    expect(first.assetId).toBe("21st-acme-hero");
    expect(first.reused).toBe(false);

    // Identical import reuses existing asset cleanly
    const same = registerExternalComponentSafe(doc, baseAsset);
    expect(same.assetId).toBe("21st-acme-hero");
    expect(same.reused).toBe(true);

    // Modified code with same id creates versioned asset instead of overwriting
    const collision = registerExternalComponentSafe(doc, modifiedAsset);
    expect(collision.assetId).toBe("21st-acme-hero-v2");
    expect(collision.reused).toBe(false);
    expect(collision.doc.externalComponents?.["21st-acme-hero"]?.files[0]?.content).toContain("v1");
    expect(collision.doc.externalComponents?.["21st-acme-hero-v2"]?.files[0]?.content).toContain("v2");
  });
});

describe("Native Harnex Component Library (zero-key & offline)", () => {
  it("covers all required UI & landing categories and searches offline without API keys", () => {
    const requiredCategories: NativeCategoryId[] = [
      "buttons",
      "cards",
      "inputs",
      "dialogs",
      "navigation",
      "sidebars",
      "forms",
      "hero",
      "pricing",
      "dashboards",
      "landing",
    ];
    for (const cat of requiredCategories) {
      const list = searchNativeCatalog({ category: cat });
      expect(list.length).toBeGreaterThan(0);
    }

    const pricing = searchNativeCatalog({ query: "pricing" });
    expect(pricing.some((c) => c.id === "harnex-pricing-grid")).toBe(true);

    const dashboard = searchNativeCatalog({ query: "analytics" });
    expect(dashboard.some((c) => c.id === "harnex-kpi-dashboard")).toBe(true);
  });

  it("builds token-adapted native assets with zero missing host dependencies and valid sandbox compilation", () => {
    for (const def of NATIVE_COMPONENTS) {
      const built = getNativeComponentBuilt(def);
      expect(built.asset.source).toBe("harnex-native");
      expect(built.asset.propSchema.length).toBeGreaterThan(0);
      expect(built.analysis.compatibilityWarnings).toEqual([]);
      const missing = built.analysis.dependencyItems.filter((d) => !d.installedInHost);
      expect(missing).toEqual([]);
    }

    const hero = getNativeComponentBuilt(NATIVE_COMPONENTS.find((c) => c.id === "harnex-split-hero")!);
    const html = compileTwentyFirstSandboxHtml({
      asset: hero.asset,
      instanceId: "n_native_1",
      accentHex: "#10b981",
      fontFamily: "Georgia, serif",
    });
    expect(html).toContain("#10b981");
    expect(html).toContain("Georgia, serif");
    expect(html).toContain("var(--primary)");
  });
});

describe("Centralized 21st.dev MCP diagnostics, security & external failure handling", () => {
  beforeEach(() => {
    clearTwentyFirstServerCaches();
  });

  it("ignores browser-supplied x-21st-api-key headers and reports not_configured when server env is empty", async () => {
    const statusRes = await handleTwentyFirst(
      new Request("http://localhost/api/twentyfirst/status", {
        method: "GET",
        headers: { "x-21st-api-key": "21st_sk_forged_browser_key" },
      }),
      {} as never,
    );
    expect(statusRes.status).toBe(200);
    const statusBody = (await statusRes.json()) as { configured: boolean; source: string; status: string };
    expect(statusBody.configured).toBe(false);
    expect(statusBody.source).toBe("none");
    expect(statusBody.status).toBe("not_configured");

    const searchRes = await handleTwentyFirst(
      new Request("http://localhost/api/twentyfirst/search", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-21st-api-key": "21st_sk_forged_browser_key",
        },
        body: JSON.stringify({ query: "button" }),
      }),
      {} as never,
    );
    expect(searchRes.status).toBe(503);
    const errBody = (await searchRes.json()) as { error?: { code?: string } };
    expect(errBody.error?.code).toBe("not_configured");
  });

  it("classifies real MCP diagnostics states: connected, invalid_credentials, rate_limited, network_error, service_unavailable", async () => {
    const secret = "21st_sk_server_only_secret";
    const env = { API_KEY_21ST: secret } as never;
    const origFetch = globalThis.fetch;

    try {
      // 1. Connected via MCP get_usage
      globalThis.fetch = vi.fn(async () =>
        new Response(
          JSON.stringify({ jsonrpc: "2.0", id: 1, result: { structuredContent: { remaining: 42 } } }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ) as typeof fetch;
      const okRes = await handleTwentyFirst(
        new Request("http://localhost/api/twentyfirst/diagnostics?fresh=1", { method: "GET" }),
        env,
      );
      const okJson = (await okRes.json()) as { status: string; authValid: boolean; usage: { remaining: number } };
      expect(okJson.status).toBe("connected");
      expect(okJson.authValid).toBe(true);
      expect(okJson.usage.remaining).toBe(42);
      expect(JSON.stringify(okJson)).not.toContain(secret);

      // 2. Invalid credentials (HTTP 401)
      clearTwentyFirstServerCaches();
      globalThis.fetch = vi.fn(async () => new Response("Unauthorized", { status: 401 })) as typeof fetch;
      const authErrRes = await handleTwentyFirst(
        new Request("http://localhost/api/twentyfirst/diagnostics?fresh=1", { method: "GET" }),
        env,
      );
      const authErrJson = (await authErrRes.json()) as { status: string; authValid: boolean };
      expect(authErrJson.status).toBe("invalid_credentials");
      expect(authErrJson.authValid).toBe(false);

      // 3. Rate limited (HTTP 429 + Retry-After)
      clearTwentyFirstServerCaches();
      globalThis.fetch = vi.fn(
        async () => new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "30" } }),
      ) as typeof fetch;
      const rateRes = await handleTwentyFirst(
        new Request("http://localhost/api/twentyfirst/diagnostics?fresh=1", { method: "GET" }),
        env,
      );
      const rateJson = (await rateRes.json()) as { status: string; retryAfterSec: number };
      expect(rateJson.status).toBe("rate_limited");
      expect(rateJson.retryAfterSec).toBe(30);

      // 4. Network error / timeout
      clearTwentyFirstServerCaches();
      globalThis.fetch = vi.fn(async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch;
      const netRes = await handleTwentyFirst(
        new Request("http://localhost/api/twentyfirst/diagnostics?fresh=1", { method: "GET" }),
        env,
      );
      const netJson = (await netRes.json()) as { status: string; authValid: boolean };
      expect(netJson.status).toBe("network_error");
      expect(netJson.authValid).toBe(false);

      // 5. Service unavailable (HTTP 503)
      clearTwentyFirstServerCaches();
      globalThis.fetch = vi.fn(async () => new Response("Service Unavailable", { status: 503 })) as typeof fetch;
      const downRes = await handleTwentyFirst(
        new Request("http://localhost/api/twentyfirst/diagnostics?fresh=1", { method: "GET" }),
        env,
      );
      const downJson = (await downRes.json()) as { status: string; authValid: boolean };
      expect(downJson.status).toBe("service_unavailable");
      expect(downJson.authValid).toBe(false);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("caches repeated /search queries server-side within TTL", async () => {
    const env = { API_KEY_21ST: "21st_sk_cache_test" } as never;
    const origFetch = globalThis.fetch;
    const fetchSpy = vi.fn(async () =>
      new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            structuredContent: {
              results: [{ id: "c1", name: "Cached Button", author: "demo", slug: "cached-button" }],
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    globalThis.fetch = fetchSpy as typeof fetch;

    try {
      const req1 = new Request("http://localhost/api/twentyfirst/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: "cached button", limit: 10 }),
      });
      const req2 = new Request("http://localhost/api/twentyfirst/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: "cached button", limit: 10 }),
      });
      const r1 = await handleTwentyFirst(req1, env);
      const r2 = await handleTwentyFirst(req2, env);
      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
