// @vitest-environment jsdom
// SmoothCollapse is what the file-tree folders, the console strip, the version diff, the Studio icon picker and the
// icon style controls now open with (they used to pop in with no animation at all). jsdom has no layout, so this
// checks the contract the animation relies on, not how it looks: it starts closed-and-transparent, the content is
// not built while closed, and on close it stays mounted until the exit has played.

import React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { SmoothCollapse } from "@/components/ui/smooth-collapse";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = React.createElement;
let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

async function render(node: React.ReactNode) {
  if (!host) {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  }
  await act(async () => {
    root!.render(node);
    await Promise.resolve();
  });
  return host;
}

const wait = (ms: number) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

function Probe({ open, built, speed = "quick" }: { open: boolean; built: { count: number }; speed?: "quick" | "calm" }) {
  // Mirrors the call sites: the children are only created while open, so a closed disclosure costs nothing.
  return h(
    SmoothCollapse,
    { open, speed },
    open ? (built.count++, h("p", { "data-testid": "body" }, "content")) : null,
  );
}

describe("SmoothCollapse", () => {
  it("renders nothing while closed and does not build the children", async () => {
    const built = { count: 0 };
    const el = await render(h(Probe, { open: false, built }));
    expect(el.querySelector("[data-testid=body]")).toBeNull();
    expect(built.count).toBe(0);
  });

  it("opens from zero height and zero opacity instead of popping in", async () => {
    const built = { count: 0 };
    await render(h(Probe, { open: false, built }));
    const el = await render(h(Probe, { open: true, built }));
    const wrapper = el.querySelector("[data-testid=body]")!.parentElement as HTMLElement;
    // Right after the first commit the wrapper is still collapsed: that is the start of the animation. (The
    // height itself is checked frame by frame in a real browser; jsdom has no layout to measure "auto" with.)
    expect(wrapper.style.overflow).toBe("hidden");
    expect(parseFloat(wrapper.style.opacity || "1")).toBeLessThan(1);
  });

  it("settles fully open", async () => {
    const built = { count: 0 };
    await render(h(Probe, { open: false, built }));
    const el = await render(h(Probe, { open: true, built }));
    await wait(450);
    const wrapper = el.querySelector("[data-testid=body]")!.parentElement as HTMLElement;
    expect(wrapper.style.opacity).toBe("1");
    expect(wrapper.style.height).toBe("auto");
  });

  it("quick: clips while it moves, then lets focus rings out; calm (Providers cards) keeps clipping as before", async () => {
    const built = { count: 0 };
    await render(h(Probe, { open: false, built }));
    let el = await render(h(Probe, { open: true, built }));
    let wrapper = el.querySelector("[data-testid=body]")!.parentElement as HTMLElement;
    expect(wrapper.style.overflow).toBe("hidden");
    await wait(450);
    wrapper = el.querySelector("[data-testid=body]")!.parentElement as HTMLElement;
    expect(wrapper.style.overflow).toBe("visible");

    await render(h(Probe, { open: false, built, speed: "calm" }));
    el = await render(h(Probe, { open: true, built, speed: "calm" }));
    await wait(550);
    wrapper = el.querySelector("[data-testid=body]")!.parentElement as HTMLElement;
    expect(wrapper.style.overflow).toBe("hidden");
  });

  it("keeps the content on screen while it closes, then removes it", async () => {
    const built = { count: 0 };
    await render(h(Probe, { open: false, built }));
    await render(h(Probe, { open: true, built }));
    await wait(450);
    const el = await render(h(Probe, { open: false, built }));
    // The very next frame: the old content is still there (exit animation running) ...
    expect(el.querySelector("[data-testid=body]")).not.toBeNull();
    // ... and it is gone once the exit has played.
    await wait(450);
    expect(el.querySelector("[data-testid=body]")).toBeNull();
  });
});
