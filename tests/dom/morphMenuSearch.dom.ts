// @vitest-environment jsdom
// The chat model menu must not render hundreds of rows at once (froze phones).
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

async function flush(ms = 30) {
  const { act } = await import("react");
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

describe("MorphMenu windowing + search", () => {
  it("opens with 15 rows (+selected), searches the full list, and short menus are unchanged", async () => {
    const React = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { act } = React;
    const { MorphMenu } = await import("@/components/ui/morph-menu");

    const picked: string[] = [];
    const items = Array.from({ length: 300 }, (_, i) => ({
      id: `m${i}`,
      label: i === 222 ? "DeepSeek R1" : `Model ${i}`,
      searchText: i === 222 ? "DeepSeek R1 OpenRouter free" : `Model ${i} Provider`,
      checked: i === 150,
      onSelect: () => picked.push(`m${i}`),
    }));
    const search = {
      placeholder: "Search models…",
      emptyLabel: "No models found",
      moreLabel: (n: number) => `Show more (${n} more)`,
      refineLabel: (a: number, b: number) => `Showing ${a} of ${b}`,
    };

    function Harness({ list, withSearch }: { list: typeof items; withSearch: boolean }) {
      const [open, setOpen] = React.useState(true);
      return React.createElement(MorphMenu, {
        open,
        onOpenChange: setOpen,
        items: list,
        label: "Model",
        search: withSearch ? search : undefined,
        trigger: (props) => React.createElement("button", { ...props, type: "button" }, "trigger"),
      });
    }

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(React.createElement(Harness, { list: items, withSearch: true })));
    await flush();

    const rows = () => document.querySelectorAll('[role="menuitemradio"]');
    expect(rows().length).toBe(16);
    expect(document.body.textContent).toContain("Show more (284 more)");

    const input = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(input).toBeTruthy();
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setValue.call(input, "deepseek free");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flush();
    expect(rows().length).toBe(1);
    expect(rows()[0].textContent).toContain("DeepSeek R1");

    // Enter picks the first match.
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(picked).toEqual(["m222"]);

    await act(async () => root.unmount());

    // Short menus (e.g. Intelligence picker) render exactly as before: no search box.
    const root2 = createRoot(host);
    await act(async () => root2.render(React.createElement(Harness, { list: items.slice(0, 6), withSearch: true })));
    await flush();
    expect(rows().length).toBe(6);
    expect(document.querySelector('input[type="search"]')).toBeNull();
    await act(async () => root2.unmount());
  });
});
