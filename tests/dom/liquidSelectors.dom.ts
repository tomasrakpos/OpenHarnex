// @vitest-environment jsdom
// The small selectors that used to be hand-made button rows now draw with the liquid tab bar. These tests drive
// the real components and check what each selector must keep doing: which option is marked chosen, and what
// choosing one changes.

import { afterAll, beforeAll, describe, expect, it } from "vitest";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeAll(() => {
  (globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
  window.matchMedia =
    window.matchMedia ||
    ((q: string) =>
      ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }) as unknown as MediaQueryList);
  Element.prototype.scrollIntoView = Element.prototype.scrollIntoView || function () {};
});

const errors: string[] = [];
const origError = console.error;
beforeAll(() => {
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  };
});
afterAll(() => {
  console.error = origError;
});

async function mount(ui: (React: typeof import("react")) => import("react").ReactElement) {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await React.act(async () => {
    root.render(ui(React));
  });
  return {
    host,
    React,
    async unmount() {
      await React.act(async () => root.unmount());
      host.remove();
    },
  };
}

/** What a mouse does to a Radix tab: it selects on mousedown. */
async function press(React: typeof import("react"), el: Element) {
  await React.act(async () => {
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 }));
    (el as HTMLElement).click();
  });
}

const chosen = (list: Element) =>
  Array.from(list.querySelectorAll<HTMLElement>('[role="tab"][aria-selected="true"]')).map((el) => el.dataset.value);
const values = (list: Element) => Array.from(list.querySelectorAll<HTMLElement>('[role="tab"]')).map((el) => el.dataset.value);

describe("Segmented (reasoning effort)", () => {
  it("is a labelled tab list with the chosen option marked, and choosing another reports its value", async () => {
    const { Segmented } = await import("@/components/ui/segmented");
    const picked: string[] = [];
    const m = await mount((React) => {
      function Demo() {
        const [value, setValue] = React.useState("off");
        return React.createElement(Segmented, {
          "aria-label": "Reasoning",
          value,
          onChange: (v: string) => {
            picked.push(v);
            setValue(v);
          },
          options: [
            { value: "off", label: "Off" },
            { value: "low", label: "Low" },
            { value: "medium", label: "Medium" },
            { value: "high", label: "High" },
          ],
        });
      }
      return React.createElement(Demo);
    });
    const list = m.host.querySelector('[role="tablist"]')!;
    expect(list.getAttribute("aria-label")).toBe("Reasoning");
    expect(values(list)).toEqual(["off", "low", "medium", "high"]);
    expect(chosen(list)).toEqual(["off"]);
    expect(list.querySelector("[data-jelly-bubble]")).not.toBeNull();

    await press(m.React, list.querySelector('[data-value="medium"]')!);
    expect(picked).toEqual(["medium"]);
    expect(chosen(list)).toEqual(["medium"]);
    // choosing the chosen option again reports nothing
    await press(m.React, list.querySelector('[data-value="medium"]')!);
    expect(picked).toEqual(["medium"]);
    await m.unmount();
  });
});

describe("colour picker: format and palette selectors", () => {
  it("the format selector switches what the text field shows; the palette selector switches the palette", async () => {
    const { StudioColorStudio } = await import("@/features/preview/StudioColorStudio");
    const changes: string[] = [];
    const m = await mount((React) =>
      React.createElement(StudioColorStudio, {
        title: "Fill",
        value: "#5a45f2",
        tokenColors: [{ name: "--brand", value: "#ff0000" }],
        onChange: (c: string) => changes.push(c),
        onConfirm: () => {},
        onCancel: () => {},
      }),
    );
    const lists = Array.from(m.host.querySelectorAll('[role="tablist"]'));
    expect(lists).toHaveLength(2);
    const [format, palette] = lists as [Element, Element];

    expect(values(format)).toEqual(["hex", "rgb", "hsl"]);
    expect(chosen(format)).toEqual(["hex"]);
    const field = () => m.host.querySelector<HTMLInputElement>('input[type="text"]')!;
    expect(field().value).toMatch(/^#[0-9A-F]{6}$/);

    await press(m.React, format.querySelector('[data-value="rgb"]')!);
    expect(chosen(format)).toEqual(["rgb"]);
    expect(field().value).toMatch(/^rgb\(\d+, \d+, \d+\)$/);

    await press(m.React, format.querySelector('[data-value="hsl"]')!);
    expect(chosen(format)).toEqual(["hsl"]);
    expect(field().value).toMatch(/^hsl\(/);
    // reading a format changes no colour
    expect(changes).toEqual([]);

    // with design tokens in the document, the palette opens on them, and swatches are one press away
    expect(values(palette)).toEqual(["tokens", "swatches"]);
    expect(chosen(palette)).toEqual(["tokens"]);
    expect(m.host.querySelector('[aria-label="--brand"]')).not.toBeNull();
    await press(m.React, palette.querySelector('[data-value="swatches"]')!);
    expect(chosen(palette)).toEqual(["swatches"]);
    expect(m.host.querySelector('[aria-label="--brand"]')).toBeNull();
    await m.unmount();
    expect(errors.filter((e) => !/not wrapped in act|Not implemented/i.test(e))).toEqual([]);
  });
});
