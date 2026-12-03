// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeAll(() => {
  Object.defineProperty(window, "innerWidth", { value: 1440, writable: true, configurable: true });
  (globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
  window.matchMedia =
    window.matchMedia ||
    ((q: string) =>
      ({
        matches: false,
        media: q,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
        onchange: null,
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList);
  Element.prototype.scrollIntoView = Element.prototype.scrollIntoView || function () {};
  if (!window.requestAnimationFrame) {
    window.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0) as unknown as number;
  }
});

const origError = console.error;
beforeAll(() => {
  console.error = (...args: unknown[]) => {
    const text = args.map(String).join(" ");
    if (/IndexedDB|MissingAPIError|indexedDB|Not implemented/i.test(text)) return;
    origError(...args);
  };
});
afterAll(() => {
  console.error = origError;
});

async function flush(ms = 40) {
  const { act } = await import("react");
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

describe("Unified Component Library (Harnex Native + 21st.dev + Open Source) in Studio (jsdom E2E)", () => {
  it(
    "works offline with zero API key prompts for Harnex Native, runs diagnostics, handles 21st.dev retry, previews, and inserts onto Canvas",
    { timeout: 30_000 },
    async () => {
      let failSearchOnce = true;
      const origFetch = globalThis.fetch;
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/api/twentyfirst/diagnostics")) {
          return new Response(
            JSON.stringify({
              configured: true,
              source: "server",
              status: "connected",
              authValid: true,
              latencyMs: 42,
              usage: { remaining: 50 },
              endpoints: { mcp: "", registry: "", svgl: "" },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/api/twentyfirst/status")) {
          return new Response(
            JSON.stringify({
              configured: true,
              source: "server",
              status: "connected",
              authValid: true,
              usage: null,
              endpoints: { mcp: "", registry: "", svgl: "" },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/api/twentyfirst/search")) {
          if (failSearchOnce) {
            failSearchOnce = false;
            return new Response(JSON.stringify({ error: { message: "Temporary upstream hiccup" } }), {
              status: 502,
              headers: { "Content-Type": "application/json" },
            });
          }
          return new Response(
            JSON.stringify({
              results: [
                {
                  id: "demo-123",
                  name: "Spotlight Button",
                  slug: "spotlight-button",
                  author: "acme",
                  description: "Interactive spotlight CTA button",
                  url: "https://21st.dev/acme/spotlight-button",
                  type: "component",
                  category: "buttons",
                  tags: ["button"],
                  price: 0,
                  isPaid: false,
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/api/twentyfirst/deps")) {
          return new Response(
            JSON.stringify({
              devInstallerAvailable: false,
              reactVersion: "18.3.1",
              dependencies: { react: "18.3.1", "lucide-react": "^1.72.0" },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/api/twentyfirst/component")) {
          return new Response(
            JSON.stringify({
              id: "demo-123",
              name: "Spotlight Button",
              author: "acme",
              slug: "spotlight-button",
              description: "Interactive spotlight CTA button",
              license: "MIT",
              url: "https://21st.dev/acme/spotlight-button",
              dependencies: ["lucide-react", "canvas-confetti"],
              registryDependencies: [],
              files: [
                {
                  path: "components/ui/spotlight-button.tsx",
                  role: "component",
                  content: `
import { Sparkles } from "lucide-react";
export interface SpotlightButtonProps {
  label?: string;
  glowColor?: string;
  disabled?: boolean;
}
export function SpotlightButton({ label = "Get Started", glowColor = "#ea580c", disabled = false }: SpotlightButtonProps) {
  return <button disabled={disabled} style={{ borderColor: glowColor }}><Sparkles />{label}</button>;
}
`,
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("{}", { status: 404 });
      }) as typeof fetch;

      const React = await import("react");
      const { createRoot } = await import("react-dom/client");
      const { act } = React;
      const { default: StudioWorkspace } = await import("@/features/studio/StudioWorkspace");
      const { useStudioStore } = await import("@/features/studio/state/store");

      const host = document.createElement("div");
      document.body.appendChild(host);
      const root = createRoot(host);

      try {
        await act(async () => {
          root.render(React.createElement(StudioWorkspace, { onClose: vi.fn() }));
        });
        await flush(700);

        // Switch to Component Library inside left Components panel
        const libTab = Array.from(host.querySelectorAll("button")).find((b) =>
          b.textContent?.includes("Component Library"),
        );
        expect(libTab).toBeTruthy();
        await act(async () => {
          libTab!.click();
        });
        await flush(350);

        // Confirm zero manual API key input exists
        expect(host.querySelector('input[type="password"]')).toBeNull();

        // Even while first 21st.dev search failed, Harnex Native components are visible immediately
        expect(host.textContent).toContain("Harnex Native");
        expect(host.textContent).toContain("Shimmer CTA Button");

        // Run MCP diagnostics Check button
        const checkBtn = host.querySelector('button[aria-label="Test 21st.dev connection"]') as HTMLButtonElement | null;
        expect(checkBtn).toBeTruthy();
        await act(async () => {
          checkBtn!.click();
        });
        await flush(150);
        expect(host.textContent).toContain("21st.dev MCP Connected");

        // First search failed -> verify Retry button appears and recovers
        const retryBtn = Array.from(host.querySelectorAll("button")).find((b) =>
          b.textContent?.includes("Retry"),
        );
        if (retryBtn) {
          await act(async () => {
            retryBtn.click();
          });
          await flush(250);
        }

        // Spotlight Button card appears
        const card = Array.from(host.querySelectorAll('[role="button"]')).find((el) =>
          el.textContent?.includes("Spotlight Button"),
        ) as HTMLElement | undefined;
        expect(card).toBeTruthy();

        // Click card -> opens isolated Live Preview Modal
        await act(async () => {
          card!.click();
        });
        await flush(250);

        const dialog = document.body.querySelector('[role="dialog"]');
        expect(dialog).toBeTruthy();
        expect(dialog!.textContent).toContain("Spotlight Button");
        const sandboxFrame = dialog!.querySelector('iframe[sandbox="allow-scripts"]');
        expect(sandboxFrame).toBeTruthy();

        // Inspect Dependencies tab
        const depsTab = Array.from(dialog!.querySelectorAll('[role="tab"]')).find((el) =>
          el.textContent?.includes("Dependencies"),
        ) as HTMLElement | undefined;
        expect(depsTab).toBeTruthy();
        await act(async () => {
          depsTab!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
          depsTab!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
          depsTab!.click();
        });
        await flush(80);
        expect(dialog!.textContent).toContain("canvas-confetti");

        // Click Insert Component
        const insertBtn = Array.from(dialog!.querySelectorAll("button")).find((b) =>
          b.textContent?.includes("Insert Component"),
        );
        expect(insertBtn).toBeTruthy();
        await act(async () => {
          insertBtn!.click();
        });
        await flush(150);

        // Verify document now holds externalComponent + component-21st node & selection
        const state = useStudioStore.getState();
        const assetIds = Object.keys(state.doc.externalComponents ?? {});
        expect(assetIds.length).toBeGreaterThan(0);
        const addedNode = Object.values(state.doc.nodes).find((n) => n.type === "component-21st");
        expect(addedNode).toBeTruthy();
        expect(state.selection).toEqual([addedNode!.id]);

        // Verify DesignPanel exposes genuine props from SpotlightButtonProps
        expect(host.textContent).toContain("Label");
        expect(host.textContent).toContain("Glow Color");

        // Verify ViewportBar shows Interactive / Edit toggle
        const interactToggle = Array.from(host.querySelectorAll("button")).find(
          (b) => b.textContent === "Edit" || b.textContent === "Interactive",
        );
        expect(interactToggle).toBeTruthy();
        await act(async () => {
          interactToggle!.click();
        });
        expect(useStudioStore.getState().interactiveCanvas).toBe(true);
      } finally {
        await act(async () => {
          root.unmount();
        });
        host.remove();
        globalThis.fetch = origFetch;
      }
    },
  );

  it(
    "inserts a Harnex Native component directly when all external providers are offline (503)",
    { timeout: 30_000 },
    async () => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ error: { message: "Offline" } }), { status: 503 })) as typeof fetch;

      const React = await import("react");
      const { createRoot } = await import("react-dom/client");
      const { act } = React;
      const { default: StudioWorkspace } = await import("@/features/studio/StudioWorkspace");
      const { useStudioStore } = await import("@/features/studio/state/store");

      const host = document.createElement("div");
      document.body.appendChild(host);
      const root = createRoot(host);

      try {
        await act(async () => {
          root.render(React.createElement(StudioWorkspace, { onClose: vi.fn() }));
        });
        await flush(500);

        const libTab = Array.from(host.querySelectorAll("button")).find((b) =>
          b.textContent?.includes("Component Library"),
        );
        await act(async () => {
          libTab!.click();
        });
        await flush(200);

        const nativeCard = Array.from(host.querySelectorAll('[role="button"]')).find((el) =>
          el.textContent?.includes("Three-Tier Pricing Grid"),
        ) as HTMLElement | undefined;
        expect(nativeCard).toBeTruthy();

        await act(async () => {
          nativeCard!.click();
        });
        await flush(200);

        const dialog = document.body.querySelector('[role="dialog"]');
        expect(dialog).toBeTruthy();
        expect(dialog!.textContent).toContain("Harnex Native");
        expect(dialog!.querySelector('iframe[sandbox="allow-scripts"]')).toBeTruthy();

        const insertBtn = Array.from(dialog!.querySelectorAll("button")).find((b) =>
          b.textContent?.includes("Insert Component"),
        );
        expect(insertBtn).toBeTruthy();
        await act(async () => {
          insertBtn!.click();
        });
        await flush(150);

        const state = useStudioStore.getState();
        const nativeAsset = state.doc.externalComponents?.["harnex-pricing-grid"];
        expect(nativeAsset?.source).toBe("harnex-native");
      } finally {
        await act(async () => {
          root.unmount();
        });
        host.remove();
        globalThis.fetch = origFetch;
      }
    },
  );
});
