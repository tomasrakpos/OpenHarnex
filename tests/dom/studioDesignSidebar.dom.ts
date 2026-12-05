// @vitest-environment jsdom
// Functional audit of the right-side Design sidebar (Harnex Studio).
//
// These tests drive the ACTUAL rendered sidebar — the real DesignPanel, its
// segmented toggles (ToggleGroup), dropdowns, numeric inputs, sliders, the
// breakpoint switcher and the canvas iframe — through real DOM events
// (mousedown/mouseup/click sequences, keydown, input/change), then assert on
// the store document, the generated canvas CSS, and the controls' own
// active-state ARIA attributes. They are the regression suite for the
// four-option selector bug (selecting an option reverted on the same click)
// and for inspector <-> document <-> canvas sync end to end.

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

// ---------------------------------------------------------------------------
// Event helpers — real event sequences, dispatched inside act().
// ---------------------------------------------------------------------------

type ReactMod = typeof import("react");

async function reactAct(): Promise<ReactMod> {
  const React = await import("react");
  return React;
}

async function act0(fn: () => void): Promise<void> {
  const React = await reactAct();
  await React.act(async () => {
    fn();
  });
}

async function flush(ms = 40): Promise<void> {
  const React = await reactAct();
  await React.act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

/**
 * Full pointer sequence a real browser emits for a click on `el`.
 *
 * Each event gets its own act() batch on purpose: in a real browser React
 * flushes discrete events synchronously, so the component re-renders between
 * mousedown (where Radix selects) and click. Batching all three into one act
 * would hand the click handler a stale closure and mask exactly the class of
 * bug these tests exist to catch.
 */
async function mouseClick(el: Element): Promise<void> {
  const React = await reactAct();
  const win = el.ownerDocument.defaultView!;
  const base = { bubbles: true, cancelable: true, button: 0 } as const;
  await React.act(async () => {
    el.dispatchEvent(new win.MouseEvent("mousedown", base));
  });
  await React.act(async () => {
    el.dispatchEvent(new win.MouseEvent("mouseup", base));
  });
  await React.act(async () => {
    el.dispatchEvent(new win.MouseEvent("click", base));
  });
}

async function keyDown(el: Element, key: string, init: KeyboardEventInit = {}): Promise<void> {
  const React = await reactAct();
  const win = el.ownerDocument.defaultView!;
  await React.act(async () => {
    el.dispatchEvent(new win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  });
}

function nativeSetValue(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string): void {
  const win = el.ownerDocument.defaultView!;
  const proto =
    el instanceof win.HTMLSelectElement
      ? win.HTMLSelectElement.prototype
      : el instanceof win.HTMLTextAreaElement
        ? win.HTMLTextAreaElement.prototype
        : win.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
  setter.call(el, value);
}

/** Types into a React-controlled input (fires onChange) and commits with Enter. */
async function typeAndEnter(el: HTMLInputElement, value: string): Promise<void> {
  const React = await reactAct();
  const win = el.ownerDocument.defaultView!;
  // Separate batches: the Enter handler must see the draft the input event set
  // (a real browser re-renders between the two native events).
  await React.act(async () => {
    nativeSetValue(el, value);
    el.dispatchEvent(new win.Event("input", { bubbles: true }));
  });
  await React.act(async () => {
    el.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
}

async function changeSelect(el: HTMLSelectElement, value: string): Promise<void> {
  const React = await reactAct();
  const win = el.ownerDocument.defaultView!;
  await React.act(async () => {
    nativeSetValue(el, value);
    el.dispatchEvent(new win.Event("change", { bubbles: true }));
  });
}

async function setRange(el: HTMLInputElement, value: string): Promise<void> {
  const React = await reactAct();
  const win = el.ownerDocument.defaultView!;
  await React.act(async () => {
    nativeSetValue(el, value);
    el.dispatchEvent(new win.Event("input", { bubbles: true }));
    el.dispatchEvent(new win.Event("change", { bubbles: true }));
  });
}

// ---------------------------------------------------------------------------
// Part 1 — component-level regression for the exact four-option bug.
// ---------------------------------------------------------------------------

describe("ToggleGroup segmented control (shared inspector primitive)", () => {
  it("keeps every option of a four-option selector selected; clicking the active one clears", async () => {
    const React = await reactAct();
    const { createRoot } = await import("react-dom/client");
    const { ToggleGroup } = await import("@/features/studio/ui/controls");

    const seen: string[] = [];
    function Harness() {
      const [v, setV] = React.useState<"" | "left" | "center" | "right" | "justify">("");
      return React.createElement(ToggleGroup, {
        value: v,
        ariaLabel: "Align",
        options: [
          { value: "left", label: "Left" },
          { value: "center", label: "Center" },
          { value: "right", label: "Right" },
          { value: "justify", label: "Justify" },
        ],
        onChange: (next: string) => {
          seen.push(next);
          setV(next as "" | "left" | "center" | "right" | "justify");
        },
      });
    }

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await React.act(async () => {
      root.render(React.createElement(Harness));
    });
    await flush();

    const tab = (value: string) => host.querySelector<HTMLElement>(`[role="tab"][data-value="${value}"]`)!;
    const activeValues = () =>
      Array.from(host.querySelectorAll<HTMLElement>('[role="tab"][data-state="active"]')).map((el) => el.dataset.value);

    // Radix can deliver the same selection twice per press (its mousedown
    // handler focuses the trigger, and the focus path selects too); both
    // calls carry the identical value, so collapse consecutive duplicates
    // before asserting on the meaningful sequence.
    const distinct = (arr: string[]) => arr.filter((v, i) => i === 0 || arr[i - 1] !== v);

    // The exact reported bug: click each of the four options in turn — every
    // click must stick (previously the same click's toggle-off handler wiped
    // the fresh selection, so nothing ever appeared selected).
    for (const value of ["center", "right", "justify", "left"]) {
      await mouseClick(tab(value));
      expect(activeValues(), `option ${value} must stay selected after its click`).toEqual([value]);
      expect(tab(value)!.getAttribute("aria-selected")).toBe("true");
    }
    expect(distinct(seen)).toEqual(["center", "right", "justify", "left"]);

    // Clicking the already-active option still clears it (toggle-off kept).
    await mouseClick(tab("left"));
    expect(activeValues()).toEqual([]);
    expect(distinct(seen)[distinct(seen).length - 1]).toBe("");
    expect(tab("left")!.getAttribute("aria-selected")).toBe("false");

    // Selecting again after a clear works (the group is not stuck).
    await mouseClick(tab("center"));
    expect(activeValues()).toEqual(["center"]);

    // Keyboard activation selects too (Radix keydown path, no mouse involved).
    await mouseClick(tab("center")); // clear via toggle-off
    expect(activeValues()).toEqual([]);
    await keyDown(tab("right"), "Enter");
    expect(activeValues()).toEqual(["right"]);

    await React.act(async () => root.unmount());
    host.remove();
  });
});

// ---------------------------------------------------------------------------
// Part 2 — the real rendered sidebar inside the real workspace.
// ---------------------------------------------------------------------------

type StudioStore = typeof import("@/features/studio/state/store").useStudioStore;

describe("Studio Design sidebar (rendered workspace)", () => {
  let host!: HTMLDivElement;
  let root!: import("react-dom/client").Root;
  let frame!: HTMLIFrameElement;
  let headingId = "";
  let textId = "";
  let useStudioStoreRef!: StudioStore;

  const store = () => useStudioStoreRef.getState();
  const explicitOf = (id: string, bp: "base" | "tablet" | "mobile" = "base") =>
    store().doc.nodes[id]?.styles?.[bp]?.default ?? {};

  const css = () => Array.from(frame.contentDocument!.querySelectorAll("style")).map((el) => el.textContent).join("\n");
  /** The generated CSS rule(s) for one canvas node — immune to other nodes' styles. */
  const nodeCss = (id: string) => {
    const el = frame.contentDocument!.querySelector<HTMLElement>(`[data-hs-id="${id}"]`);
    const cls = Array.from(el?.classList ?? []).find((c) => c.startsWith("hs-n"));
    if (!cls) return "";
    return Array.from(css().matchAll(new RegExp(`\\.${cls}\\s*\\{[^}]*\\}`, "g"))).map((m) => m[0]).join("\n");
  };

  const tabList = (label: string) => host.querySelector<HTMLElement>(`[role="tablist"][aria-label="${label}"]`)!;
  const tab = (listLabel: string, value: string) =>
    tabList(listLabel).querySelector<HTMLElement>(`[role="tab"][data-value="${value}"]`)!;
  const activeTabs = (listLabel: string) =>
    Array.from(tabList(listLabel).querySelectorAll<HTMLElement>('[role="tab"][data-state="active"]')).map((el) => el.dataset.value);

  beforeAll(async () => {
    const React = await reactAct();
    const { createRoot } = await import("react-dom/client");
    const { default: StudioWorkspace } = await import("@/features/studio/StudioWorkspace");
    const storeMod = await import("@/features/studio/state/store");
    const { getDef } = await import("@/features/studio/engine/registry");
    useStudioStoreRef = storeMod.useStudioStore;

    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await React.act(async () => {
      root.render(React.createElement(StudioWorkspace, { onClose: () => {} }));
    });
    await flush(900);

    frame = host.querySelector("iframe")!;
    expect(frame).toBeTruthy();

    const rootId = store().doc.rootId;
    await React.act(async () => {
      const h = getDef("heading")!;
      headingId = store().insert(h.defaults(), rootId)!;
      const t = getDef("text")!;
      textId = store().insert(t.defaults(), rootId)!;
      store().select([headingId], "replace");
      store().setRightTab("design");
    });
    await flush(150);
  }, 60_000);

  afterAll(async () => {
    const React = await reactAct();
    await React.act(async () => root.unmount());
    host.remove();
    console.log("filtered console.error:", filtered.length);
    if (errors.length) console.log("ERRORS:", errors.map((e) => String(e).slice(0, 800)));
    expect(errors).toEqual([]);
  });

  it("four-option Align selector: every option applies on its first click and reflects on the canvas", async () => {
    // Baseline: heading defaults carry no text-align, so nothing is active.
    expect(explicitOf(headingId)["text-align"]).toBeUndefined();
    expect(activeTabs("Align")).toEqual([]);

    // Click each option — each must stick, mark the trigger active, commit to
    // the document, and reach the canvas CSS.
    const sequence: Array<[string, string]> = [
      ["center", "center"],
      ["right", "right"],
      ["justify", "justify"],
      ["left", "left"],
    ];
    for (const [option, expected] of sequence) {
      await mouseClick(tab("Align", option));
      expect(activeTabs("Align"), `Align/${option} active after click`).toEqual([option]);
      expect(explicitOf(headingId)["text-align"], `Align/${option} committed`).toBe(expected);
    }
    await flush(150);
    expect(nodeCss(headingId)).toMatch(/text-align:\s*left/);

    // Clicking the active option clears the property (toggle-off preserved).
    await mouseClick(tab("Align", "left"));
    expect(activeTabs("Align")).toEqual([]);
    expect(explicitOf(headingId)["text-align"]).toBeUndefined();
    await flush(150);
    expect(nodeCss(headingId)).not.toMatch(/text-align/);
  });

  it("Display/Direction/Wrap segmented controls and Justify dropdown apply and compose", async () => {
    // Display starts unset for a heading (no display in its defaults).
    expect(explicitOf(headingId).display).toBeUndefined();
    expect(activeTabs("Display")).toEqual([]);
    await mouseClick(tab("Display", "flex"));
    expect(explicitOf(headingId).display).toBe("flex");
    expect(activeTabs("Display")).toEqual(["flex"]);

    // Flex-only controls appear.
    expect(tabList("Direction")).toBeTruthy();
    await mouseClick(tab("Direction", "column"));
    expect(explicitOf(headingId)["flex-direction"]).toBe("column");
    // Toggle-off keeps working on the two-option group.
    await mouseClick(tab("Direction", "column"));
    expect(explicitOf(headingId)["flex-direction"]).toBeUndefined();
    await mouseClick(tab("Direction", "column"));
    expect(explicitOf(headingId)["flex-direction"]).toBe("column");

    await mouseClick(tab("Wrap", "wrap"));
    expect(explicitOf(headingId)["flex-wrap"]).toBe("wrap");

    // Justify dropdown (native select) — unrelated properties must survive.
    const justify = host.querySelector<HTMLSelectElement>('select[aria-label="Justify"]')!;
    expect(justify).toBeTruthy();
    await changeSelect(justify, "center");
    expect(explicitOf(headingId)["justify-content"]).toBe("center");
    expect(explicitOf(headingId).display).toBe("flex");
    expect(explicitOf(headingId)["flex-direction"]).toBe("column");
    expect(explicitOf(headingId)["flex-wrap"]).toBe("wrap");
  });

  it("numeric Width input commits on Enter and nudges with ArrowDown", async () => {
    const width = host.querySelector<HTMLInputElement>('input[aria-label="Width"]')!;
    expect(width).toBeTruthy();
    await typeAndEnter(width, "240");
    expect(explicitOf(headingId).width).toBe("240");

    await keyDown(width, "ArrowDown");
    expect(explicitOf(headingId).width).toBe("239px");

    // Unrelated properties are untouched by the dimension edit.
    expect(explicitOf(headingId).display).toBe("flex");
  });

  it("Rotate slider in the Transform section applies and reaches the canvas", async () => {
    // Transform is collapsed by default — open it through its real header.
    const header = Array.from(host.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")).find((b) =>
      /Transform|تبدیل/.test(b.textContent ?? ""),
    );
    expect(header, "Transform section header").toBeTruthy();
    await mouseClick(header!);
    await flush(300);

    const rotate = host.querySelector<HTMLInputElement>('input[type="range"][aria-label="Rotate"]')!;
    expect(rotate, "Rotate slider").toBeTruthy();
    await setRange(rotate, "30");
    expect(explicitOf(headingId).rotate).toBe("30deg");
    await flush(150);
    expect(nodeCss(headingId)).toMatch(/rotate:\s*30deg/);
  });

  it("breakpoint switcher + responsive override scope edits correctly", async () => {
    const bar = host.querySelector("[data-studio-viewport-bar]")!;
    expect(bar).toBeTruthy();
    const bpTab = (bp: string) => bar.querySelector<HTMLElement>(`[role="tab"][data-value="${bp}"]`)!;

    await mouseClick(bpTab("tablet"));
    await flush(150);
    expect(store().breakpoint).toBe("tablet");
    expect(store().responsiveOverride).toBe(false);

    // Override OFF: edits write to base even while tablet is active.
    await mouseClick(tab("Align", "right"));
    expect(explicitOf(headingId)["text-align"]).toBe("right");
    expect(explicitOf(headingId, "tablet")["text-align"]).toBeUndefined();

    // Turn per-breakpoint overrides ON via the real toggle. It lives in the Design panel only: the chip that used to
    // sit above the viewport bar was replaced by the "AI" button, so the bar itself carries no scope control.
    const isScopeToggle = (b: HTMLButtonElement) => /All screens|همهٔ سایزها/.test(b.textContent ?? "");
    expect(Array.from(bar.querySelectorAll<HTMLButtonElement>("button")).filter(isScopeToggle), "no scope toggle in the viewport bar").toHaveLength(0);
    const dockChip = host.querySelector("[data-studio-ai-chip]");
    expect(dockChip, "the AI button above the bar").toBeTruthy();
    expect(isScopeToggle(dockChip as HTMLButtonElement)).toBe(false);
    const scopeBtn = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find((b) => !bar.contains(b) && isScopeToggle(b));
    expect(scopeBtn, "responsive override toggle (Design panel)").toBeTruthy();
    await mouseClick(scopeBtn!);
    await flush(80);
    expect(store().responsiveOverride).toBe(true);

    // Override ON: the edit lands on the tablet override, base keeps its value.
    await mouseClick(tab("Align", "justify"));
    expect(explicitOf(headingId, "tablet")["text-align"]).toBe("justify");
    expect(explicitOf(headingId)["text-align"]).toBe("right");

    // Override OFF again: base edit clears the conflicting tablet override.
    await mouseClick(scopeBtn!);
    await flush(80);
    expect(store().responsiveOverride).toBe(false);
    await mouseClick(tab("Align", "left"));
    expect(explicitOf(headingId)["text-align"]).toBe("left");
    expect(explicitOf(headingId, "tablet")["text-align"]).toBeUndefined();

    // Back to desktop for the remaining tests.
    await mouseClick(bpTab("base"));
    await flush(150);
    expect(store().breakpoint).toBe("base");
  });

  it("switching elements and back retains values; undo/redo via the toolbar", async () => {
    // Put a known value on the heading (outside the coalesce window of any
    // earlier text-align edit so undo has a deterministic single step).
    await flush(800);
    await mouseClick(tab("Align", "center"));
    expect(explicitOf(headingId)["text-align"]).toBe("center");

    // Switch to the text node — its Align group starts empty.
    await act0(() => store().select([textId], "replace"));
    expect(activeTabs("Align")).toEqual([]);
    const widthInput = host.querySelector<HTMLInputElement>('input[aria-label="Width"]')!;
    expect(widthInput.value).toBe("");

    // Switch back — the heading's value is retained in the control.
    await act0(() => store().select([headingId], "replace"));
    expect(activeTabs("Align")).toEqual(["center"]);

    // Undo/redo through the real ViewportBar buttons (spaced past the 700ms
    // coalesce window so the click is its own history entry).
    const bar = host.querySelector("[data-studio-viewport-bar]")!;
    const undoBtn = Array.from(bar.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      /Undo|واگرد/.test(b.getAttribute("aria-label") ?? ""),
    )!;
    const redoBtn = Array.from(bar.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      /Redo|ازنو/.test(b.getAttribute("aria-label") ?? ""),
    )!;
    expect(undoBtn, "undo button").toBeTruthy();
    expect(redoBtn, "redo button").toBeTruthy();

    await flush(800); // let the coalesce window close
    await mouseClick(undoBtn);
    await flush(150);
    expect(explicitOf(headingId)["text-align"]).toBe("left"); // previous value restored

    await mouseClick(redoBtn);
    await flush(150);
    expect(explicitOf(headingId)["text-align"]).toBe("center"); // redo re-applies
  });

  it("save/reload round-trip (serialize -> parse -> load) retains every edited style", async () => {
    const { serializeDocument, parseDocument } = await import("@/features/studio/engine/document");
    const json = serializeDocument(store().doc); // exactly what saveProject stores
    const reloaded = parseDocument(json); // exactly what loadProject reads

    await act0(() => {
      store().load(reloaded);
      store().select([headingId], "replace");
    });
    await flush(250);

    const decl = explicitOf(headingId);
    expect(decl["text-align"]).toBe("center");
    expect(decl.display).toBe("flex");
    expect(decl["flex-direction"]).toBe("column");
    expect(decl["flex-wrap"]).toBe("wrap");
    expect(decl["justify-content"]).toBe("center");
    expect(decl.width).toBe("239px");
    expect(decl.rotate).toBe("30deg");

    // The reloaded document drives the canvas again.
    await flush(150);
    expect(nodeCss(headingId)).toMatch(/text-align:\s*center/);
    expect(nodeCss(headingId)).toMatch(/rotate:\s*30deg/);

    // And the sidebar controls reflect the reloaded values.
    expect(activeTabs("Align")).toEqual(["center"]);
    expect(activeTabs("Display")).toEqual(["flex"]);
  });

  it("content fields (textarea + level select) update props and the canvas element", async () => {
    const textArea = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Text"]')!;
    expect(textArea, "heading text field").toBeTruthy();
    const React = await reactAct();
    const win = textArea.ownerDocument.defaultView!;
    // TextAreaField commits live on every change.
    await React.act(async () => {
      nativeSetValue(textArea, "New headline");
      textArea.dispatchEvent(new win.Event("input", { bubbles: true }));
    });
    expect(store().doc.nodes[headingId]!.props.text).toBe("New headline");

    const level = host.querySelector<HTMLSelectElement>('select[aria-label="Level"]')!;
    expect(level, "heading level select").toBeTruthy();
    await changeSelect(level, "1");
    expect(store().doc.nodes[headingId]!.props.level).toBe("1");

    await flush(200);
    const el = frame.contentDocument!.querySelector<HTMLElement>(`[data-hs-id="${headingId}"]`)!;
    expect(el.textContent).toContain("New headline");
    expect(el.tagName).toBe("H1"); // level 1 re-renders the heading as <h1>
  });

  it("General-section switches (hide / lock) toggle document flags", async () => {
    const label = Array.from(host.querySelectorAll("label")).find((l) =>
      /Hide in editor|پنهان در ویرایشگر/.test(l.textContent ?? ""),
    );
    expect(label, "hide switch label").toBeTruthy();
    const sw = label!.querySelector('[role="switch"]')!;
    expect(sw.getAttribute("aria-checked")).toBe("false");

    await mouseClick(sw);
    expect(store().doc.nodes[headingId]!.hidden).toBe(true);
    expect(sw.getAttribute("aria-checked")).toBe("true");

    await mouseClick(sw);
    // updateNode stores falsy flags as undefined (lean-doc convention).
    expect(Boolean(store().doc.nodes[headingId]!.hidden)).toBe(false);
    expect(sw.getAttribute("aria-checked")).toBe("false");
  });

  it("color input commits a typed color to the document and canvas", async () => {
    const colorInput = host.querySelector<HTMLInputElement>('input[aria-label="Color"]')!;
    expect(colorInput, "typography color input").toBeTruthy();
    await typeAndEnter(colorInput, "#ff0000");
    expect(explicitOf(headingId).color).toBe("#ff0000");
    await flush(150);
    expect(nodeCss(headingId)).toMatch(/color:\s*#ff0000/i);
  });

  it("background gradient flow: Fill dropdown → gradient editor → preset applies", async () => {
    const header = Array.from(host.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")).find((b) =>
      /Background|پس‌زمینه/.test(b.textContent ?? ""),
    );
    expect(header, "Background section header").toBeTruthy();
    await mouseClick(header!);
    await flush(300);

    const fill = host.querySelector<HTMLSelectElement>('select[aria-label="Background fill"]')!;
    expect(fill, "background fill select").toBeTruthy();
    await changeSelect(fill, "gradient");
    expect(explicitOf(headingId)["background-image"]).toContain("linear-gradient");

    // The gradient editor exposes preset swatches; clicking one applies it verbatim.
    const presetValue = "linear-gradient(135deg, #ff6b4a, #f59e0b)";
    const preset = host.querySelector<HTMLButtonElement>(`button[aria-label="Apply gradient ${presetValue}"]`);
    expect(preset, "gradient preset swatch").toBeTruthy();
    await mouseClick(preset!);
    expect(explicitOf(headingId)["background-image"]).toBe(presetValue);
    await flush(150);
    expect(nodeCss(headingId)).toContain(presetValue);
  });

  it("design tokens: adding a color token through the tokens form updates the document", async () => {
    const before = (store().doc.tokens ?? []).length;
    const header = Array.from(host.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")).find((b) =>
      /Design tokens|توکن‌های طراحی/.test(b.textContent ?? ""),
    );
    expect(header, "Design tokens section header").toBeTruthy();
    await mouseClick(header!);
    await flush(300);

    const nameInput = host.querySelector<HTMLInputElement>('input[aria-label="Token name"], input[aria-label="نام توکن"]')!;
    const valueInput = host.querySelector<HTMLInputElement>('input[aria-label="Value"], input[aria-label="مقدار"]')!;
    expect(nameInput && valueInput).toBeTruthy();
    await typeAndEnter(nameInput, "audit-brand");
    await typeAndEnter(valueInput, "#123456");

    const addBtn = Array.from(host.querySelectorAll<HTMLButtonElement>("button[title]")).find((b) =>
      /Add token|افزودن توکن/.test(b.getAttribute("title") ?? ""),
    );
    expect(addBtn, "add token button").toBeTruthy();
    expect(addBtn!.disabled).toBe(false);
    await mouseClick(addBtn!);

    const tokens = store().doc.tokens ?? [];
    expect(tokens.length).toBe(before + 1);
    expect(tokens[tokens.length - 1]!.name).toBe("audit-brand");
    expect(tokens[tokens.length - 1]!.value).toBe("#123456");
  });
});