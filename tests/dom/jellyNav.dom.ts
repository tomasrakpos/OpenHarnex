// @vitest-environment jsdom
// The liquid tab bar (every Tabs / TabsList / TabsTrigger in the app draws with it).
//
// jsdom has no layout, so the offsets the bar reads are stubbed: three tabs 60 / 100 / 80px wide, 2px apart,
// 4px in from the bar's edge, in a 260px bar. What is checked is what the bar must keep doing whatever it
// looks like: the bubble takes the chosen tab's box, a drag drops onto the tab under the pointer, a drag is
// never also a tap, a bar with no chosen tab shows no bubble, and the tabs stay real Radix tabs.

import { afterAll, beforeAll, describe, expect, it } from "vitest";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const WIDTH: Record<string, number> = { a: 60, b: 100, c: 80, d: 50 };
const LEFT: Record<string, number> = { a: 4, b: 66, c: 168, d: 250 };
const BAR_WIDTH = 260;
let frameWidth = 400;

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

beforeAll(() => {
  (globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
  window.matchMedia =
    window.matchMedia ||
    ((q: string) =>
      ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }) as unknown as MediaQueryList);
  Element.prototype.scrollIntoView = Element.prototype.scrollIntoView || function () {};
  const isItem = (el: HTMLElement) => el.hasAttribute("data-jelly-item");
  const isBar = (el: HTMLElement) => el.getAttribute("role") === "tablist";
  stub("offsetWidth", (el) => (isItem(el) ? WIDTH[el.getAttribute("data-jelly-value")!] ?? 0 : isBar(el) ? BAR_WIDTH : 0));
  stub("offsetHeight", (el) => (isItem(el) ? 30 : isBar(el) ? 38 : 0));
  stub("offsetLeft", (el) => (isItem(el) ? LEFT[el.getAttribute("data-jelly-value")!] ?? 0 : 0));
  stub("offsetTop", (el) => (isItem(el) ? 4 : 0));
  // the frame the bar lives in (400px unless a test narrows it)
  stub("clientWidth", () => frameWidth);
  stub("offsetParent", (el) => (isItem(el) ? el.closest('[role="tablist"]') : null));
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
  for (const [name, descriptor] of Object.entries(saved)) {
    if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor);
    else delete proto[name];
  }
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

async function settle(React: typeof import("react"), ms = 60) {
  await React.act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

type Picked = { current: string };

async function mountBar(opts: { initial?: string; onPick?: (v: string) => void; noMatch?: boolean } = {}) {
  frameWidth = 400;
  const { Tabs, TabsList, TabsTrigger } = await import("@/components/ui/tabs");
  const picked: Picked = { current: opts.initial ?? "a" };
  const clicks: string[] = [];
  const m = await mount((React) => {
    function Demo() {
      const [value, setValue] = React.useState(opts.noMatch ? "__none__" : (opts.initial ?? "a"));
      return React.createElement(
        Tabs,
        {
          value,
          onValueChange: (v: string) => {
            picked.current = v;
            opts.onPick?.(v);
            setValue(v);
          },
        },
        React.createElement(
          TabsList,
          { "aria-label": "Demo" },
          ...["a", "b", "c", "d"].map((v) =>
            React.createElement(
              TabsTrigger,
              { key: v, value: v, disabled: v === "d", onClick: () => clicks.push(v) },
              v.toUpperCase(),
            ),
          ),
        ),
      );
    }
    return React.createElement(Demo);
  });
  const bar = m.host.querySelector<HTMLElement>('[role="tablist"]')!;
  const bubble = bar.querySelector<HTMLElement>("[data-jelly-bubble]")!;
  const item = (v: string) => bar.querySelector<HTMLElement>(`[data-jelly-value="${v}"]`)!;
  return { ...m, bar, bubble, item, picked, clicks };
}

function pointer(type: string, init: PointerEventInit & { target?: EventTarget }, to: EventTarget) {
  const { target: _t, ...rest } = init;
  const event = new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, button: 0, ...rest });
  to.dispatchEvent(event);
}

describe("liquid tab bar", () => {
  it("is still a Radix tab list: roles, selection and the data-value hook other code reads", async () => {
    const b = await mountBar();
    expect(b.bar.getAttribute("role")).toBe("tablist");
    expect(b.bar.getAttribute("aria-label")).toBe("Demo");
    const tabs = Array.from(b.bar.querySelectorAll<HTMLElement>('[role="tab"]'));
    expect(tabs.map((t) => t.dataset.value)).toEqual(["a", "b", "c", "d"]);
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["true", "false", "false", "false"]);
    expect(tabs.map((t) => t.dataset.state)).toEqual(["active", "inactive", "inactive", "inactive"]);
    // the bubble is decoration only
    expect(b.bubble.getAttribute("aria-hidden")).toBe("true");
    expect(b.bubble.closest('[role="tab"]')).toBeNull();
    await b.unmount();
  });

  it("puts the bubble on the chosen tab's box, and moves it when another tab is chosen", async () => {
    const b = await mountBar();
    await settle(b.React);
    expect(b.bubble.dataset.ready).toBe("true");
    expect(b.bubble.style.width).toBe("60px");
    expect(b.bubble.style.height).toBe("30px");

    const React = b.React;
    await React.act(async () => {
      b.item("b").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    });
    await settle(b.React);
    expect(b.picked.current).toBe("b");
    expect(b.item("b").getAttribute("aria-selected")).toBe("true");
    expect(b.bubble.style.width).toBe("100px");
    await b.unmount();
  });

  it("reports one press once, although Radix selects on mousedown and again when the press focuses the tab", async () => {
    const calls: string[] = [];
    const b = await mountBar({ onPick: (v) => calls.push(v) });
    await settle(b.React);
    await b.React.act(async () => {
      b.item("b").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    });
    expect(calls).toEqual(["b"]);
    // a later, separate press of another tab is reported as usual
    await b.React.act(async () => {
      b.item("c").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    });
    expect(calls).toEqual(["b", "c"]);
    // …and so is going back to the first one
    await b.React.act(async () => {
      b.item("b").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    });
    expect(calls).toEqual(["b", "c", "b"]);
    await b.unmount();
  });

  it("shows no bubble while no tab is chosen (a toggle group with nothing set)", async () => {
    const b = await mountBar({ noMatch: true });
    await settle(b.React);
    expect(b.bubble.dataset.ready).toBe("false");
    await b.unmount();
  });

  it("a drag that ends over another tab chooses that tab, and the tab under the pointer is not tapped twice", async () => {
    const b = await mountBar();
    await settle(b.React);
    const React = b.React;

    await React.act(async () => {
      pointer("pointerdown", { clientX: 30 }, b.item("a"));
    });
    // below the 6px threshold nothing is a drag yet
    await React.act(async () => {
      pointer("pointermove", { clientX: 33 }, window);
    });
    expect(b.bar.dataset.dragging).toBeUndefined();
    // …beyond it, the bar is being dragged
    await React.act(async () => {
      pointer("pointermove", { clientX: 120 }, window);
    });
    expect(b.bar.dataset.dragging).toBe("true");
    await React.act(async () => {
      pointer("pointermove", { clientX: 200 }, window);
    });
    await React.act(async () => {
      pointer("pointerup", { clientX: 200 }, window);
    });
    await settle(b.React);

    // dropped over "c" (x 168–248)
    expect(b.picked.current).toBe("c");
    expect(b.item("c").getAttribute("aria-selected")).toBe("true");
    expect(b.bar.dataset.dragging).toBeUndefined();

    await b.unmount();
  });

  it("the click a browser sends right after a drag is swallowed once, so letting go on a tab is not also a tap on it", async () => {
    const b = await mountBar();
    await settle(b.React);
    const React = b.React;
    await React.act(async () => {
      pointer("pointerdown", { clientX: 30 }, b.item("a"));
    });
    await React.act(async () => {
      pointer("pointermove", { clientX: 60 }, window);
    });
    await React.act(async () => {
      // released over the same tab it started on; the browser's click follows in the same breath
      pointer("pointerup", { clientX: 40 }, window);
      b.item("a").click();
    });
    expect(b.clicks).toEqual([]);
    // later clicks are ordinary again
    await new Promise((r) => setTimeout(r, 10));
    await React.act(async () => {
      b.item("a").click();
    });
    expect(b.clicks).toEqual(["a"]);
    await b.unmount();
  });

  it("a plain tap (no drag) is never swallowed", async () => {
    const b = await mountBar();
    await settle(b.React);
    const React = b.React;
    await React.act(async () => {
      pointer("pointerdown", { clientX: 30 }, b.item("a"));
      pointer("pointerup", { clientX: 31 }, window);
      b.item("a").click();
    });
    expect(b.clicks).toEqual(["a"]);
    await b.unmount();
  });

  it("dropping a drag on the tab that is already chosen changes nothing", async () => {
    let picks = 0;
    const b = await mountBar({ onPick: () => (picks += 1) });
    await settle(b.React);
    const React = b.React;
    await React.act(async () => {
      pointer("pointerdown", { clientX: 30 }, b.item("a"));
    });
    await React.act(async () => {
      pointer("pointermove", { clientX: 60 }, window);
    });
    await React.act(async () => {
      pointer("pointermove", { clientX: 20 }, window);
    });
    await React.act(async () => {
      pointer("pointerup", { clientX: 20 }, window);
    });
    expect(picks).toBe(0);
    expect(b.picked.current).toBe("a");
    await b.unmount();
  });

  it("a drag released over a disabled tab picks the nearest tab that can be chosen", async () => {
    const b = await mountBar();
    await settle(b.React);
    const React = b.React;
    await React.act(async () => {
      pointer("pointerdown", { clientX: 30 }, b.item("a"));
    });
    await React.act(async () => {
      pointer("pointermove", { clientX: 140 }, window);
    });
    await React.act(async () => {
      pointer("pointermove", { clientX: 270 }, window); // over "d", which is disabled
    });
    await React.act(async () => {
      pointer("pointerup", { clientX: 270 }, window);
    });
    expect(b.picked.current).toBe("c");
    await b.unmount();
  });

  it("a cancelled pointer (a phone call, a scroll takeover) ends the drag without choosing anything", async () => {
    const b = await mountBar();
    await settle(b.React);
    const React = b.React;
    await React.act(async () => {
      pointer("pointerdown", { clientX: 30 }, b.item("a"));
    });
    await React.act(async () => {
      pointer("pointermove", { clientX: 200 }, window);
    });
    expect(b.bar.dataset.dragging).toBe("true");
    await React.act(async () => {
      pointer("pointercancel", { clientX: 200 }, window);
    });
    expect(b.bar.dataset.dragging).toBeUndefined();
    expect(b.picked.current).toBe("a");
    await b.unmount();
  });

  it("ignores a second finger and a non-primary button", async () => {
    const b = await mountBar();
    await settle(b.React);
    const React = b.React;
    await React.act(async () => {
      pointer("pointerdown", { clientX: 30, isPrimary: false }, b.item("a"));
      pointer("pointerdown", { clientX: 30, button: 2 }, b.item("a"));
    });
    await React.act(async () => {
      pointer("pointermove", { clientX: 200 }, window);
    });
    expect(b.bar.dataset.dragging).toBeUndefined();
    await b.unmount();
  });

  it("arrow keys still move the selection (Radix roving focus is untouched)", async () => {
    const b = await mountBar();
    await settle(b.React);
    const React = b.React;
    await React.act(async () => {
      b.item("a").focus();
    });
    await React.act(async () => {
      b.item("a").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    });
    await settle(b.React);
    expect(b.picked.current).toBe("b");
    await b.unmount();
  });

  it("a strip that scrolls sideways cannot be dragged (the sideways move means scrolling there)", async () => {
    frameWidth = 100; // narrower than the 260px bar: the strip overflows
    const { Tabs, TabsList, TabsTrigger } = await import("@/components/ui/tabs");
    const m = await mount((React) =>
      React.createElement(
        Tabs,
        { defaultValue: "a" },
        React.createElement(
          TabsList,
          { "aria-label": "Narrow" },
          ...["a", "b", "c"].map((v) => React.createElement(TabsTrigger, { key: v, value: v }, v)),
        ),
      ),
    );
    await settle(m.React);
    const bar = m.host.querySelector<HTMLElement>('[role="tablist"]')!;
    expect(m.host.querySelector('[aria-label="Scroll tabs right"]')).not.toBeNull();
    await m.React.act(async () => {
      pointer("pointerdown", { clientX: 30 }, bar.querySelector('[data-jelly-value="a"]')!);
    });
    await m.React.act(async () => {
      pointer("pointermove", { clientX: 200 }, window);
    });
    expect(bar.dataset.dragging).toBeUndefined();
    await m.unmount();
  });

  it("unmounting in the middle of a drag leaves no pointer listeners on the window and logs nothing", async () => {
    const live: Record<string, number> = { pointermove: 0, pointerup: 0, pointercancel: 0 };
    const add = window.addEventListener.bind(window);
    const remove = window.removeEventListener.bind(window);
    window.addEventListener = ((type: string, ...rest: unknown[]) => {
      if (type in live) live[type]! += 1;
      return (add as (...a: unknown[]) => void)(type, ...rest);
    }) as typeof window.addEventListener;
    window.removeEventListener = ((type: string, ...rest: unknown[]) => {
      if (type in live) live[type]! -= 1;
      return (remove as (...a: unknown[]) => void)(type, ...rest);
    }) as typeof window.removeEventListener;
    try {
      const b = await mountBar();
      const React = b.React;
      await React.act(async () => {
        pointer("pointerdown", { clientX: 30 }, b.item("a"));
      });
      await React.act(async () => {
        pointer("pointermove", { clientX: 200 }, window);
      });
      expect(live.pointermove).toBe(1);
      await b.unmount();
      expect(live).toEqual({ pointermove: 0, pointerup: 0, pointercancel: 0 });
      expect(() => pointer("pointermove", { clientX: 220 }, window)).not.toThrow();
      expect(() => pointer("pointerup", { clientX: 220 }, window)).not.toThrow();
    } finally {
      window.addEventListener = add as typeof window.addEventListener;
      window.removeEventListener = remove as typeof window.removeEventListener;
    }
    expect(errors.filter((e) => !/not wrapped in act|Not implemented/i.test(e))).toEqual([]);
  });
});
