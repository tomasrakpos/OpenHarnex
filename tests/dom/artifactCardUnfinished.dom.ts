// @vitest-environment jsdom
// A reply that stopped inside a file used to be shown as "3 steps completed" with a blank white thumbnail of the
// half-written page. The card now says what happened.
import React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { ArtifactCard } from "@/features/chat/ArtifactCard";
import { splitChatAndArtifact } from "@/lib/codefiles";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const realRect = Element.prototype.getBoundingClientRect;
beforeAll(() => {
  // jsdom has no layout; give every element a width so the card measures a thumbnail scale and mounts its iframe.
  Element.prototype.getBoundingClientRect = function () {
    return { x: 0, y: 0, top: 0, left: 0, right: 640, bottom: 360, width: 640, height: 360, toJSON: () => ({}) } as DOMRect;
  };
  (globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }) as unknown as MediaQueryList) as typeof window.matchMedia;
});

let root: Root | null = null;
let host: HTMLElement | null = null;
afterAll(() => {
  Element.prototype.getBoundingClientRect = realRect;
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

function render(unfinished: boolean | undefined, content: string) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const artifact = splitChatAndArtifact(content, false, "en");
  act(() => {
    root!.render(React.createElement(ArtifactCard, { messageId: "m1", artifact, ...(unfinished === undefined ? {} : { unfinished }) }));
  });
  return host;
}

const CUT = "Added it.\n\n```html index.html\n<!doctype html><html><body><div id=\"chat\"></div>\n<script>\nfunction send(msg) {\n  if (!msg) {";
const FULL = "Added it.\n\n```html index.html\n<!doctype html><html><body><div id=\"chat\"></div></body></html>\n```\n";

describe("ArtifactCard", () => {
  it("an unfinished reply says so, shows no thumbnail of the half page, and does not claim steps completed", () => {
    const el = render(true, CUT);
    expect(el.textContent).toContain("Stopped before it finished");
    expect(el.textContent).toContain("Not finished");
    expect(el.textContent).not.toContain("steps completed");
    expect(el.querySelector("iframe")).toBeNull();
    expect(el.querySelector("[data-unfinished]")).not.toBeNull();
  });

  it("a finished reply is unchanged: its steps are reported as completed", () => {
    const el = render(false, FULL);
    expect(el.textContent).toMatch(/\d+ steps? completed/);
    expect(el.textContent).not.toContain("Stopped before it finished");
    expect(el.querySelector("[data-unfinished]")).toBeNull();
    // ... and it still shows its live thumbnail (the check that the unfinished card's missing iframe is deliberate).
    expect(el.querySelector("iframe")).not.toBeNull();
  });

  it("without the prop it behaves exactly as before", () => {
    const el = render(undefined, FULL);
    expect(el.textContent).toMatch(/\d+ steps? completed/);
  });

  it("the chat passes it for a reply that was cut off", async () => {
    const { readFileSync } = await import("node:fs");
    const path = await import("node:path");
    const source = readFileSync(path.resolve(__dirname, "../../src/features/chat/MessageItem.tsx"), "utf8");
    expect(source).toContain("unfinished={!isStreaming && replyIsCutOff(message)}");
  });
});
