// @vitest-environment jsdom
// Lobby composer must render expanded with no hover/focus/text; default stays collapsed.
import { beforeAll, describe, expect, it } from "vitest";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.matchMedia =
    window.matchMedia ||
    ((q: string) =>
      ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }) as unknown as MediaQueryList);
});

async function render(alwaysExpanded: boolean) {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const PromptComposer = (await import("@/components/ui/prompt-composer")).default;
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await React.act(async () => {
    root.render(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(PromptComposer, { value: "", onChange: () => {}, alwaysExpanded }),
      ),
    );
    await new Promise((r) => setTimeout(r, 30));
  });
  const states = Array.from(host.querySelectorAll("[data-expanded]")).map((el) => el.getAttribute("data-expanded"));
  await React.act(async () => root.unmount());
  host.remove();
  return states;
}

describe("Lobby composer always expanded", () => {
  it("alwaysExpanded renders expanded at rest; default renders collapsed", async () => {
    const open = await render(true);
    expect(open.length).toBeGreaterThan(0);
    expect(open.every((s) => s === "true")).toBe(true);
    const closed = await render(false);
    expect(closed.length).toBeGreaterThan(0);
    expect(closed.every((s) => s === "false")).toBe(true);
  });
});
