// @vitest-environment jsdom
// A decorative piece that cannot start (WebGL off, a chunk that fails to download) must only drop itself.
// Before, the 3D logo on the sign-in screen threw "Error creating WebGL context" straight into the
// app-wide crash page, so a visitor with WebGL blocked could not sign in at all.

import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { SoftBoundary } from "@/components/ui/soft-boundary";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;

const swallowWindowError = (event: ErrorEvent) => event.preventDefault();

beforeAll(() => {
  // React logs (and jsdom reports) every caught render error; the boundary under test is supposed to catch them.
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  window.addEventListener("error", swallowWindowError);
});

afterAll(() => window.removeEventListener("error", swallowWindowError));

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

async function mount(node: React.ReactNode) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(node);
    await Promise.resolve();
  });
  return host;
}

function Broken(): React.ReactElement {
  throw new Error("THREE.WebGLRenderer: Error creating WebGL context.");
}

const h = React.createElement;

describe("SoftBoundary", () => {
  it("renders its children when nothing goes wrong", async () => {
    const el = await mount(h(SoftBoundary, null, h("p", { "data-testid": "logo" }, "logo")));
    expect(el.querySelector("[data-testid=logo]")?.textContent).toBe("logo");
  });

  it("drops only the broken piece; the form next to it keeps working", async () => {
    const el = await mount(
      h(
        "div",
        null,
        h(SoftBoundary, { fallback: h("div", { "data-testid": "plain" }) }, h(Broken)),
        h("button", { type: "button" }, "Continue with Google"),
      ),
    );
    expect(el.querySelector("[data-testid=plain]")).not.toBeNull();
    expect(el.querySelector("button")?.textContent).toBe("Continue with Google");
  });

  it("renders nothing for the broken piece when no fallback is given", async () => {
    const el = await mount(
      h("div", { "data-testid": "outer" }, h(SoftBoundary, null, h(Broken)), h("span", null, "still here")),
    );
    expect(el.querySelector("[data-testid=outer]")?.children.length).toBe(1);
    expect(el.textContent).toBe("still here");
  });

  it("also catches a lazy chunk that fails to download", async () => {
    const Lazy = React.lazy(() => Promise.reject(new Error("Failed to fetch dynamically imported module")));
    const el = await mount(
      h(
        "div",
        null,
        h(
          SoftBoundary,
          { fallback: h("div", { "data-testid": "plain" }) },
          h(React.Suspense, { fallback: h("div", { "data-testid": "loading" }) }, h(Lazy)),
        ),
        h("b", null, "form"),
      ),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(el.querySelector("[data-testid=plain]")).not.toBeNull();
    expect(el.querySelector("[data-testid=loading]")).toBeNull();
    expect(el.querySelector("b")?.textContent).toBe("form");
  });
});
