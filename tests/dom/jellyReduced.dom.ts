// @vitest-environment jsdom
// With "reduce motion" on, the liquid tab bar does not move anything: the bubble is simply on the chosen tab, nothing
// is played by the browser, nothing glows, nothing bounces, and a drag puts the bubble under the finger at once.
// (Separate file: the preference is read once per page, so this has to be set before anything renders.)

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const WIDTH: Record<string, number> = { a: 60, b: 100, c: 80 };
const LEFT: Record<string, number> = { a: 4, b: 66, c: 168 };

const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
const saved: Record<string, PropertyDescriptor | undefined> = {};
function stub(name: string, get: (el: HTMLElement) => unknown) {
  saved[name] = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name);
  Object.defineProperty(proto, name, {
    configurable: true,
    get() {
      return get(this as HTMLElement);
    },
  });
}

const clips: Array<{ target: Element }> = [];
const savedAnimate = Object.getOwnPropertyDescriptor(Element.prototype, "animate");

beforeAll(() => {
  (globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
  window.matchMedia = ((query: string) =>
    ({
      matches: /prefers-reduced-motion/.test(query),
      media: query,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      onchange: null,
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList) as typeof window.matchMedia;
  Element.prototype.scrollIntoView = Element.prototype.scrollIntoView || function () {};
  const isItem = (el: HTMLElement) => el.hasAttribute("data-jelly-item");
  const isBar = (el: HTMLElement) => el.getAttribute("role") === "tablist";
  stub("offsetWidth", (el) => (isItem(el) ? WIDTH[el.getAttribute("data-jelly-value")!] ?? 0 : isBar(el) ? 260 : 0));
  stub("offsetHeight", (el) => (isItem(el) ? 30 : isBar(el) ? 38 : 0));
  stub("offsetLeft", (el) => (isItem(el) ? LEFT[el.getAttribute("data-jelly-value")!] ?? 0 : 0));
  stub("offsetTop", (el) => (isItem(el) ? 4 : 0));
  stub("clientWidth", () => 400);
  stub("offsetParent", (el) => (isItem(el) ? el.closest('[role="tablist"]') : null));
  Object.defineProperty(Element.prototype, "animate", {
    configurable: true,
    writable: true,
    value(this: Element) {
      clips.push({ target: this });
      return { cancel() {}, onfinish: null };
    },
  });
});

afterEach(() => {
  clips.length = 0;
});

afterAll(() => {
  for (const [name, descriptor] of Object.entries(saved)) {
    if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor);
    else delete proto[name];
  }
  if (savedAnimate) Object.defineProperty(Element.prototype, "animate", savedAnimate);
  else delete (Element.prototype as unknown as Record<string, unknown>).animate;
});

function held(css: string): string {
  const probe = document.createElement("span");
  probe.style.transform = css;
  return probe.style.transform;
}

async function mountBar() {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { Tabs, TabsList, TabsTrigger } = await import("@/components/ui/tabs");
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const picked = { current: "a" };
  function Demo() {
    const [value, setValue] = React.useState("a");
    return React.createElement(
      Tabs,
      {
        value,
        onValueChange: (v: string) => {
          picked.current = v;
          setValue(v);
        },
      },
      React.createElement(
        TabsList,
        { "aria-label": "Demo" },
        ...["a", "b", "c"].map((v) => React.createElement(TabsTrigger, { key: v, value: v }, v.toUpperCase())),
      ),
    );
  }
  await React.act(async () => {
    root.render(React.createElement(Demo));
  });
  const bar = host.querySelector<HTMLElement>('[role="tablist"]')!;
  return {
    React,
    bar,
    picked,
    bubble: bar.querySelector<HTMLElement>("[data-jelly-bubble]")!,
    item: (v: string) => bar.querySelector<HTMLElement>(`[data-jelly-value="${v}"]`)!,
    async unmount() {
      await React.act(async () => root.unmount());
      host.remove();
    },
  };
}

async function settle(React: typeof import("react"), ms = 120) {
  await React.act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

function pointer(type: string, init: PointerEventInit, to: EventTarget) {
  to.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, button: 0, ...init }));
}

describe("liquid tab bar with reduced motion", () => {
  it("puts the bubble on the chosen tab at once, and plays nothing: no clip, no glow, no bounce", async () => {
    const b = await mountBar();
    await settle(b.React);
    expect(b.bubble.style.transform).toBe(held("translate(4px, 4px) scale(1, 1)"));
    await b.React.act(async () => {
      b.item("c").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    });
    // no waiting for a frame: it is there when the choice is
    expect(b.picked.current).toBe("c");
    expect(b.bubble.style.transform).toBe(held("translate(168px, 4px) scale(1, 1)"));
    await settle(b.React, 200);
    expect(clips).toHaveLength(0);
    expect(b.bubble.style.width).toBe("80px");
    await b.unmount();
  });

  it("a press does not swell the bubble, and a drag puts it under the finger at once, with no springs", async () => {
    const b = await mountBar();
    await settle(b.React);
    await b.React.act(async () => {
      pointer("pointerdown", { clientX: 30 }, b.item("a"));
    });
    await settle(b.React, 60);
    expect(b.bubble.style.transform).toBe(held("translate(4px, 4px) scale(1, 1)"));
    await b.React.act(async () => {
      pointer("pointermove", { clientX: 120 }, window);
    });
    // at once, with no frame in between: centred on the finger, as wide as the tab under it ("b": 100px).
    // (the element is still as big as the tab it started on, 60px; the scale makes up the difference)
    const [tx, , sx] = (/translate\(([\d.-]+)px, ([\d.-]+)px\) scale\(([\d.]+)/.exec(b.bubble.style.transform) ?? []).slice(1).map(Number);
    expect(tx! + 60 / 2).toBeCloseTo(120, 6);
    expect(60 * sx!).toBeCloseTo(100, 1);
    await b.React.act(async () => {
      pointer("pointerup", { clientX: 120 }, window);
    });
    await settle(b.React, 200);
    expect(b.picked.current).toBe("b");
    expect(b.bubble.style.transform).toBe(held("translate(66px, 4px) scale(1, 1)"));
    expect(clips).toHaveLength(0);
    await b.unmount();
  });
});
