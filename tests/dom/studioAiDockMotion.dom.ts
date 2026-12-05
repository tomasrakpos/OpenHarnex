// @vitest-environment jsdom
// The phases of the dock's morph with REAL motion. The other dock test forces reduced motion (everything instant);
// here the animation runs, on a clock this test owns (fake timers: nothing moves unless the test lets time pass, so a
// slow or busy CI machine cannot change what it sees; on the wall clock a loaded runner let the whole 640 ms opening
// play out inside one 260 ms wait). jsdom has no layout, so every size is 0 and nothing can be said about
// pixels — that is covered by tests/studioDockMotion.test.ts (the motion model) and by frame-by-frame captures in a
// real browser. What this checks is the machine around the animation:
//   closed → opening → open, open → closing → closed,
//   the box stays mounted and the bar out of reach for as long as anything moves,
//   a tap in the middle of a move turns it around from where it is (it never jumps to an end),
//   and once settled the inline styles are handed back to plain CSS.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeAll(() => {
  // Installed before the Studio (and framer-motion, which grabs requestAnimationFrame when it loads) is imported.
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame", "performance", "Date"],
  });
  (globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
  window.matchMedia = ((q: string) =>
    ({
      matches: false, // motion is allowed
      media: q,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      onchange: null,
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList) as typeof window.matchMedia;
  Element.prototype.scrollIntoView = Element.prototype.scrollIntoView || function () {};
  if (!window.requestAnimationFrame) window.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0) as unknown as number;
});

const errors: unknown[] = [];
const origError = console.error;
beforeAll(() => {
  console.error = (...args: unknown[]) => {
    const text = args.map(String).join(" ");
    if (/IndexedDB|MissingAPIError|indexedDB|Not implemented/i.test(text)) return; // jsdom has no IndexedDB / layout
    errors.push(text);
  };
});
afterAll(() => {
  console.error = origError;
  vi.useRealTimers();
});

/** Lets `ms` of (fake) time pass, frame by frame, inside act so React is happy. */
async function flush(ms = 40) {
  const { act } = await import("react");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Lets the clock run until the condition holds (time is fake here too, so the timeout is in animation time). */
async function until(what: string, cond: () => boolean, timeout = 4000) {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for: ${what}`);
    await flush(25);
  }
}

describe("Studio AI dock — the morph on the real clock (jsdom)", () => {
  it("opens, settles, closes; a tap mid-move turns it around instead of jumping", { timeout: 60_000 }, async () => {
    const React = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { act } = React;
    const { default: StudioWorkspace } = await import("@/features/studio/StudioWorkspace");
    const { useStudioStore } = await import("@/features/studio/state/store");
    const { TooltipProvider } = await import("@/components/ui/tooltip");

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(React.createElement(TooltipProvider, null, React.createElement(StudioWorkspace, { onClose: vi.fn() })));
    });
    await flush(900);

    const store = useStudioStore.getState;
    const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
    const dock = () => q("[data-studio-dock]")!;
    const phase = () => dock().getAttribute("data-phase");
    const box = () => q("[data-studio-ai-chat]");
    const barInert = () => q("[data-studio-bar-layer]")!.hasAttribute("inert");
    /** The frame the shape is showing, as the CSS variables the dock writes every frame (content, fill, rim, status zone). */
    const frame = () => ["--hx-c", "--hx-fill", "--hx-rim", "--hx-s"].map((name) => box()!.style.getPropertyValue(name));
    /** Every phase the dock goes through, in order (a mutation observer sees what polling would miss). */
    const seen: string[] = [phase()!];
    new MutationObserver(() => {
      const p = phase();
      if (p && seen[seen.length - 1] !== p) seen.push(p);
    }).observe(dock(), { attributes: true, attributeFilter: ["data-phase"] });

    // ── at rest ──
    expect(phase()).toBe("closed");
    expect(box()).toBeNull();
    expect(barInert()).toBe(false);

    // ── opening: the box is there at once, as a shape that is being drawn, and the bar is already out of reach ──
    await act(async () => q<HTMLButtonElement>("[data-studio-ai-chip]")!.click());
    expect(phase()).toBe("opening");
    expect(box()).toBeTruthy();
    expect(box()!.getAttribute("data-mode")).toBe("morph");
    expect(barInert()).toBe(true);
    expect(q("[data-studio-ai-chip]")!.getAttribute("aria-expanded")).toBe("true");
    expect(box()!.style.width).not.toBe(""); // the shape is written straight to the element…
    expect(box()!.style.borderRadius).not.toBe("");
    expect(box()!.style.getPropertyValue("--hx-fill")).not.toBe("");

    // …and it is driven by the clock: a few hundred ms in, the shape has filled and the rim has not come yet
    await flush(260);
    expect(phase()).toBe("opening");
    expect(parseFloat(box()!.style.getPropertyValue("--hx-fill"))).toBe(1);
    expect(parseFloat(box()!.style.getPropertyValue("--hx-rim"))).toBeLessThan(1);

    // ── it settles: plain CSS takes over from the inline styles, the box is in the bar's place ──
    await until("the box to settle", () => phase() === "open");
    expect(box()!.getAttribute("data-mode")).toBe("rest");
    expect(box()!.hasAttribute("style")).toBe(false);
    expect(barInert()).toBe(true);
    expect(store().aiOpen).toBe(true);

    // ── closing from the end: the × starts the motion backwards; the box stays up while it plays ──
    await act(async () => q<HTMLButtonElement>("[data-studio-ai-close]")!.click());
    expect(phase()).toBe("closing");
    expect(box()).toBeTruthy();
    expect(box()!.getAttribute("data-mode")).toBe("morph");
    expect(barInert()).toBe(true); // still out of reach until the chip and the bar are really back
    await until("the box to close", () => phase() === "closed");
    expect(box()).toBeNull();
    expect(barInert()).toBe(false);
    expect(document.activeElement).toBe(q("[data-studio-ai-chip]"));

    // ── a tap in the middle of the OPENING turns it around: opening → closing → closed, never "open" ──
    seen.length = 0;
    seen.push(phase()!);
    await act(async () => q<HTMLButtonElement>("[data-studio-ai-chip]")!.click());
    await flush(150);
    expect(phase()).toBe("opening");
    const midOpening = frame();
    expect(parseFloat(midOpening[2]!)).toBeLessThan(1); // …the rim has not arrived yet: this is not the end of the move
    await act(async () => q<HTMLButtonElement>("[data-studio-ai-close]")!.click());
    expect(phase()).toBe("closing");
    expect(box()).toBeTruthy();
    // the shape it had is the shape it keeps: the closing carries on from where the opening was (the composer only
    // fades further, the shape stays filled) instead of jumping to an end first
    const afterTap = frame();
    expect(parseFloat(afterTap[0]!)).toBeLessThanOrEqual(parseFloat(midOpening[0]!) + 0.15); // (a frame of the old move may still land)
    expect(afterTap[1]).toBe("1.000");
    await until("the box to close", () => phase() === "closed");
    expect(seen).toEqual(["closed", "opening", "closing", "closed"]);
    expect(box()).toBeNull();
    expect(store().aiOpen).toBe(false);

    // ── …and a tap in the middle of the CLOSING turns it around the other way: closing → opening → open ──
    seen.length = 0;
    seen.push(phase()!);
    await act(async () => store().setAiOpen(true));
    await until("the box to settle", () => phase() === "open");
    await act(async () => store().setAiOpen(false));
    await flush(80);
    expect(phase()).toBe("closing");
    const midClosing = frame();
    expect(parseFloat(midClosing[2]!)).toBeLessThan(1); // …the brand rim is already on its way out: not the start of the move
    await act(async () => store().setAiOpen(true));
    expect(phase()).toBe("opening");
    expect(box()).toBeTruthy();
    expect(box()!.getAttribute("data-mode")).toBe("morph");
    // …and turning it around continues from that shape (the composer fades back in, the shape stays filled)
    // instead of restarting from the chip
    const afterTurn = frame();
    expect(parseFloat(afterTurn[0]!)).toBeGreaterThanOrEqual(parseFloat(midClosing[0]!) - 0.15); // (a frame of the old move may still land)
    expect(afterTurn[1]).toBe("1.000");
    await until("the box to settle", () => phase() === "open");
    expect(seen).toEqual(["closed", "opening", "open", "closing", "opening", "open"]);
    expect(box()!.hasAttribute("style")).toBe(false);

    // ── Escape closes it (with the motion), unless a menu is open ──
    await act(async () => {
      q<HTMLTextAreaElement>("[data-studio-ai-chat] textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(phase()).toBe("closing");
    await until("the box to close", () => phase() === "closed");

    await act(async () => root.unmount());
    expect(errors).toEqual([]);
  });
});
