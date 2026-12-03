// @vitest-environment jsdom
// Verifies the rewritten native library panel end-to-end in jsdom:
// catalog count, search → click-to-insert on canvas, favorites, recents,
// engine-rendered preview modal, and the Advanced inspector section
// (custom CSS variables reaching the canvas stylesheet).

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeAll(() => {
  Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
  (globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
  window.matchMedia =
    window.matchMedia ||
    ((q: string) =>
      ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, onchange: null, dispatchEvent: () => false }) as unknown as MediaQueryList);
  Element.prototype.scrollIntoView = Element.prototype.scrollIntoView || function () {};
  if (!window.requestAnimationFrame) window.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0) as unknown as number;
});

const errors: unknown[] = [];
const filtered: string[] = [];
const origError = console.error;
beforeAll(() => {
  console.error = (...args: unknown[]) => {
    const text = args.map(String).join(" ");
    if (/IndexedDB|MissingAPIError|indexedDB|Not implemented/i.test(text)) {
      filtered.push(text.slice(0, 200));
      return;
    }
    errors.push(text);
  };
});
afterAll(() => {
  console.error = origError;
});

async function flush(ms = 30) {
  const { act } = await import("react");
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

function setInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

const RE = {
  favorites: /Favorites|علاقه‌مندی‌ها/,
  recents: /Recently used|به‌تازگی استفاده‌شده/,
  advanced: /^Advanced$|پیشرفته/,
  insert: /^Insert$|^درج$/,
  favAdd: /Add to favorites|افزودن به علاقه‌مندی‌ها/,
  preview: /^Preview$|پیش‌نمایش/,
};

describe("Harnex Studio library panel (jsdom)", () => {
  it("searches, inserts, favorites, recents, previews and edits advanced fields", { timeout: 30_000 }, async () => {
    const React = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { act } = React;
    const { default: StudioWorkspace } = await import("@/features/studio/StudioWorkspace");
    const { useStudioStore } = await import("@/features/studio/state/store");

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(React.createElement(StudioWorkspace, { onClose: vi.fn() }));
    });
    await flush(800);

    const store = useStudioStore.getState;
    const leftPanel = host.querySelector("aside")!;
    const canvasFrame = () => host.querySelector("iframe")!;

    // --- Catalog count badge: 162 insertable entries. The engine CATALOG has
    // exactly 163 (138 components + 25 templates — asserted in studioCatalog
    // tests); the page root is the 138th component but is not insertable, so
    // the panel deliberately shows 162. ---
    expect(leftPanel.textContent ?? "").toContain("162 components");

    // --- Search filters to the "Pricing Card" component. ---
    const search = leftPanel.querySelector<HTMLInputElement>("input")!;
    await act(async () => {
      setInputValue(search, "Pricing Card");
    });
    await flush();
    const cards = leftPanel.querySelectorAll<HTMLElement>('[role="button"]');
    expect(cards.length).toBeGreaterThan(0);
    expect(cards[0]!.textContent ?? "").toContain("Pricing Card");

    // --- Click-to-insert places the component on the canvas document. ---
    const before = Object.keys(store().doc.nodes).length;
    await act(async () => {
      cards[0]!.click();
    });
    await flush(80);
    const after = Object.keys(store().doc.nodes).length;
    expect(after).toBe(before + 1); // pricing-card is a leaf
    const insertedType = Object.values(store().doc.nodes).filter((n) => n.type === "pricing-card");
    expect(insertedType).toHaveLength(1);
    const insertedId = insertedType[0]!.id;
    // Canvas actually renders it.
    await flush(80);
    expect(canvasFrame().contentDocument?.querySelector(`[data-hs-id="${insertedId}"]`)).toBeTruthy();

    // --- Clearing the search reveals the Recents section with the item. ---
    await act(async () => {
      setInputValue(search, "");
    });
    await flush();
    const recentsHeader = Array.from(leftPanel.querySelectorAll("div,span")).find((el) => RE.recents.test(el.textContent ?? "") && (el.textContent ?? "").length < 40);
    expect(recentsHeader, "recents section").toBeTruthy();

    // --- Favorite toggle persists to localStorage and shows the Favorites section. ---
    const favCard = Array.from(leftPanel.querySelectorAll<HTMLElement>('[role="button"]')).find((el) => (el.textContent ?? "").includes("Pricing Card"))!;
    const favBtn = Array.from(favCard.querySelectorAll("button")).find((b) => RE.favAdd.test(b.getAttribute("aria-label") ?? b.getAttribute("title") ?? ""));
    expect(favBtn, "favorite button").toBeTruthy();
    await act(async () => {
      favBtn!.click();
    });
    await flush();
    const prefsRaw = window.localStorage.getItem("openharnex-studio-library-prefs") ?? "";
    expect(prefsRaw).toContain("comp:pricing-card");
    expect(leftPanel.textContent ?? "").toMatch(RE.favorites);
    expect(leftPanel.textContent ?? "").toMatch(RE.recents);

    // --- Preview modal renders the real engine output in a script-free iframe. ---
    const previewBtn = Array.from(favCard.querySelectorAll("button")).find((b) => RE.preview.test(b.getAttribute("aria-label") ?? b.getAttribute("title") ?? ""));
    expect(previewBtn, "preview button").toBeTruthy();
    await act(async () => {
      previewBtn!.click();
    });
    await flush(120);
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog, "preview dialog").toBeTruthy();
    const previewFrame = dialog!.querySelector<HTMLIFrameElement>("iframe")!;
    expect(previewFrame.getAttribute("sandbox")).toBe("allow-same-origin");
    expect(previewFrame.getAttribute("sandbox")).not.toContain("allow-scripts");
    const srcdoc = previewFrame.getAttribute("srcdoc") ?? "";
    expect(srcdoc).toContain("<!doctype html>");
    expect(srcdoc).toContain("hs-"); // real engine classes, not a placeholder
    expect(dialog!.textContent ?? "").toContain("pricing-card"); // shows the stable id

    // --- Insert from the modal adds another instance and closes the dialog. ---
    const insertBtn = Array.from(dialog!.querySelectorAll("button")).find((b) => RE.insert.test(b.textContent ?? ""));
    expect(insertBtn, "modal insert button").toBeTruthy();
    const beforeInsert2 = Object.keys(store().doc.nodes).length;
    await act(async () => {
      insertBtn!.click();
    });
    await flush(80);
    expect(Object.keys(store().doc.nodes).length).toBe(beforeInsert2 + 1);
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    // --- Advanced inspector: custom CSS variable reaches the canvas stylesheet. ---
    await act(async () => {
      store().select([insertedId], "replace");
    });
    await flush(80);
    const rightPanel = host.querySelector("aside:last-of-type")!;
    const advHeader = Array.from(rightPanel.querySelectorAll("button")).find((b) => RE.advanced.test((b.textContent ?? "").trim()));
    expect(advHeader, "advanced section header").toBeTruthy();
    await act(async () => {
      advHeader!.click();
    });
    await flush();
    // Draft inputs appear (attribute + CSS variable rows).
    const varName = rightPanel.querySelector<HTMLInputElement>('input[placeholder="--brand-color"]');
    const varValue = rightPanel.querySelector<HTMLInputElement>('input[placeholder="#5a45f2"]');
    expect(varName, "css var name input").toBeTruthy();
    expect(varValue, "css var value input").toBeTruthy();
    await act(async () => {
      setInputValue(varName!, "--brand");
    });
    await flush();
    await act(async () => {
      setInputValue(varValue!, "#ff0000");
    });
    await flush();
    const addVarBtn = varName!.closest("div")!.querySelector("button")!;
    expect(addVarBtn.hasAttribute("disabled")).toBe(false);
    await act(async () => {
      addVarBtn.click();
    });
    await flush(120);
    expect(store().doc.nodes[insertedId]!.cssVars).toEqual({ "--brand": "#ff0000" });
    const css = Array.from(canvasFrame().contentDocument!.querySelectorAll("style"))
      .map((el) => el.textContent)
      .join("\n");
    expect(css).toContain(`--brand: #ff0000`);

    await act(async () => root.unmount());
    if (errors.length) console.log("ERRORS:", errors.map((e) => String(e).slice(0, 800)));
    expect(errors).toEqual([]);
  });
});
