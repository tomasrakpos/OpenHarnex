// @vitest-environment jsdom
// Smoke test: mounts the real Harnex Studio workspace in jsdom and drives it
// through the store — catches render loops, crashes in panels, and broken
// wiring that unit tests of the pure engine cannot see.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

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
    // jsdom has no IndexedDB / layout; those are expected in this environment.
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

describe("Harnex Studio workspace (jsdom smoke)", () => {
  it("mounts, edits, and switches every panel without crashing", { timeout: 30_000 }, async () => {
    const React = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { act } = React;
    const { default: StudioWorkspace } = await import("@/features/studio/StudioWorkspace");
    const { useStudioStore } = await import("@/features/studio/state/store");
    const { getDef, TEMPLATES } = await import("@/features/studio/engine/registry");

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const onClose = vi.fn();
    await act(async () => {
      root.render(React.createElement(StudioWorkspace, { onClose }));
    });
    await flush(700);

    const store = useStudioStore.getState;
    expect(store().doc.rootId).toBeTruthy();
    expect(document.documentElement.classList.contains("studio-open")).toBe(true);
    expect(host.querySelector("header")).toBeTruthy();

    // Insert a template and a few primitives.
    const rootId = store().doc.rootId;
    await act(async () => {
      const tpl = TEMPLATES[0]!;
      store().insert(tpl.build(), rootId);
      for (const type of ["heading", "text", "button", "image"]) {
        const def = getDef(type);
        if (def) store().insert(def.defaults(), rootId);
      }
    });
    await flush();
    const count = Object.keys(store().doc.nodes).length;
    expect(count).toBeGreaterThan(5);
    const frame = host.querySelector("iframe");
    expect(frame).toBeTruthy();
    const rendered = frame!.contentDocument?.querySelectorAll("[data-hs-id]").length ?? 0;
    console.log("canvas rendered nodes:", rendered, "doc nodes:", count);
    expect(rendered).toBeGreaterThan(3);

    // Select the last inserted element and visit every inspector tab.
    const last = store().doc.nodes[rootId]!.children.at(-1)!;
    for (const tab of ["design", "interact", "code"] as const) {
      await act(async () => {
        store().select([last], "replace");
        store().setRightTab(tab);
      });
      await flush();
      const panelText = host.querySelector("aside:last-of-type")?.textContent?.length ?? 0;
      console.log("tab", tab, "panel text length", panelText);
      expect(panelText).toBeGreaterThan(20);
    }
    // Responsive + state editing contexts.
    await act(async () => {
      store().setRightTab("design");
      store().setBreakpoint("mobile");
      store().setEditState("hover");
    });
    await flush();
    await act(async () => {
      store().setBreakpoint("base");
      store().setEditState("default");
      store().setLeftTab("layers");
    });
    await flush();

    // Structural ops + undo/redo.
    await act(async () => {
      store().duplicateSelection();
      store().undo();
      store().redo();
      store().copySelection();
      store().paste();
      store().removeSelection();
    });
    await flush();
    expect(Object.keys(store().doc.nodes).length).toBeGreaterThan(3);

    // Keyboard shortcut path (window listener).
    const before = store().past.length;
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }));
    });
    await flush();
    expect(store().past.length).toBeLessThan(before);

    // M8: breakpoint keyboard shortcuts (1/2/3) + ViewportBar width feedback.
    const bar = host.querySelector("[data-studio-viewport-bar]");
    expect(bar).toBeTruthy();
    const bpTabs = Array.from(bar!.querySelectorAll('[aria-label="Breakpoint"] [role="tab"]'));
    expect(bpTabs).toHaveLength(3);
    expect(bpTabs[1]!.getAttribute("title")).toContain("768px");
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "2", bubbles: true }));
    });
    await flush();
    expect(store().breakpoint).toBe("tablet");
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "3", bubbles: true }));
    });
    await flush();
    expect(store().breakpoint).toBe("mobile");
    expect(bar!.textContent).toContain("390px");
    // The bar re-flows into a two-row dock on phones (CSS only): every control must still be in the
    // DOM exactly once — no duplicates for the dock, nothing lost to the regrouping.
    const barButtons = Array.from(bar!.querySelectorAll("button:not([role='tab'])")).map((b) => b.getAttribute("aria-label") ?? "");
    for (const label of [
      "Undo",
      "Redo",
      "Snap to grid",
      "Element outlines",
      "Zoom out (⌘−)",
      "Reset zoom (100%)",
      "Zoom in (⌘+)",
      "Fit to screen (⌘0)",
    ]) {
      expect(barButtons.filter((l) => l === label), `viewport bar control "${label}"`).toHaveLength(1);
    }
    // The three quick tools are tabs of the same liquid bar as the breakpoint switcher, again exactly once each,
    // and choosing one changes the canvas tool.
    const quick = () => Array.from(bar!.querySelectorAll<HTMLElement>('[aria-label="Quick tools"] [role="tab"]'));
    expect(quick().map((b) => b.getAttribute("aria-label"))).toEqual(["Select (V)", "Free Move (M)", "Pan Canvas (H)"]);
    expect(quick().map((b) => b.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);
    expect(store().canvasTool).toBe("select");
    await act(async () => {
      quick()[2]!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    });
    await flush();
    expect(store().canvasTool).toBe("pan");
    expect(quick().map((b) => b.getAttribute("aria-selected"))).toEqual(["false", "false", "true"]);
    // the toolbar's own tool switcher (desktop) follows the same state
    const toolbarTabs = Array.from(host.querySelectorAll<HTMLElement>('[aria-label="Canvas tools"] [role="tab"]'));
    expect(toolbarTabs.map((b) => b.getAttribute("aria-selected"))).toEqual(["false", "false", "true"]);
    await act(async () => {
      quick()[0]!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    });
    await flush();
    expect(store().canvasTool).toBe("select");
    // …and nothing else: the "All screens / Only <screen>" chip left the bar (the screen-scope toggle lives in the
    // Design panel); in its place above the bar floats the "AI" chip that turns the bar into the AI chat box.
    expect(barButtons.filter((l) => /syncing edits across/i.test(l))).toHaveLength(0);
    // 8 buttons (undo, redo, snap, outlines, zoom out / reset / in, fit) + 3 quick tools + 3 breakpoints, nothing more
    expect(barButtons).toHaveLength(8);
    expect(bar!.querySelectorAll('[role="tab"]')).toHaveLength(6);
    const aiChip = document.querySelector("[data-studio-ai-chip]");
    expect(aiChip).toBeTruthy();
    expect(bar!.contains(aiChip)).toBe(false);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "1", bubbles: true }));
    });
    await flush();
    expect(store().breakpoint).toBe("base");
    expect(bar!.textContent).toContain("1280px");

    // Multi-select design panel.
    const kids = store().doc.nodes[rootId]!.children.slice(0, 2);
    await act(async () => {
      store().select(kids, "replace");
    });
    await flush();

    // Style edit reaches the canvas CSS (desktop-first cascade).
    const target = store().doc.nodes[rootId]!.children[0]!;
    const { setStyles } = await import("@/features/studio/engine/document");
    await act(async () => {
      store().select([target], "replace");
      store().commit((d) => setStyles(d, [target], "mobile", "hover", { color: "rgb(1, 2, 3)" }));
    });
    await flush();
    const css = Array.from(frame!.contentDocument!.querySelectorAll("style")).map((el) => el.textContent).join("\n");
    expect(css).toContain("rgb(1, 2, 3)");
    expect(css).toMatch(/@media \(max-width: \d+px\)/);

    // Context menu from the canvas.
    const el = frame!.contentDocument!.querySelector(`[data-hs-id="${target}"]`)!;
    await act(async () => {
      const frameWindow = frame!.contentWindow as unknown as { MouseEvent: typeof MouseEvent };
      el.dispatchEvent(new frameWindow.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    });
    await flush();
    const menu = document.querySelector('[role="menu"]');
    expect(menu).toBeTruthy();
    expect(menu!.querySelectorAll('[role="menuitem"]').length).toBeGreaterThan(8);
    const dup = Array.from(menu!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find((b) => /duplicate|تکثیر/i.test(b.textContent ?? ""));
    const beforeDup = Object.keys(store().doc.nodes).length;
    await act(async () => dup!.click());
    await flush(150);
    expect(Object.keys(store().doc.nodes).length).toBeGreaterThan(beforeDup);
    expect(document.querySelector('[role="menu"]')).toBeNull();

    // AI draft: preview -> compare -> accept -> revert (patch applied by the real engine).
    const { applyAiPatch } = await import("@/features/studio/engine/aiPatch");
    const base = store().doc;
    const patch = { summary: "Make it red", operations: [{ op: "setStyles" as const, id: target, styles: { color: "rgb(200, 0, 0)" } }] };
    const scope = { rootIds: [target], allowStructure: false };
    const result = applyAiPatch(base, patch, scope);
    await act(async () => {
      store().setAiDraft({ before: base, after: result.doc, patch, scope, touched: result.touched, instruction: "red", showBefore: false });
    });
    await flush();
    const cssDraft = Array.from(frame!.contentDocument!.querySelectorAll("style")).map((n) => n.textContent).join("\n");
    expect(cssDraft).toContain("rgb(200, 0, 0)");
    expect(store().doc).toBe(base); // draft is not committed
    expect(store().commit((d) => d)).toBe(false); // edits blocked while previewing
    await act(async () => store().toggleAiCompare());
    await flush();
    const cssBefore = Array.from(frame!.contentDocument!.querySelectorAll("style")).map((n) => n.textContent).join("\n");
    expect(cssBefore).not.toContain("rgb(200, 0, 0)");
    await act(async () => store().acceptAiDraft());
    await flush();
    expect(store().doc).toBe(result.doc);
    expect(store().aiHistory.length).toBe(1);
    await act(async () => store().revertAiChange(0));
    await flush();
    expect(store().doc.nodes[target]!.styles).toEqual(base.nodes[target]!.styles);

    // Out-of-scope AI patch is rejected wholesale.
    const other = store().doc.nodes[rootId]!.children[1]!;
    expect(() => applyAiPatch(store().doc, { summary: "", operations: [{ op: "setProps", id: other, props: { text: "x" } }] }, scope)).toThrow();

    // Toolbar dialogs render.
    const clickByText = async (re: RegExp) => {
      const btn = Array.from(host.querySelectorAll<HTMLButtonElement>("header button")).find((b) => re.test(b.textContent ?? "") || re.test(b.getAttribute("aria-label") ?? ""));
      expect(btn, String(re)).toBeTruthy();
      await act(async () => btn!.click());
      await flush(60);
    };
    await clickByText(/^Preview$|پیش‌نمایش/);
    const preview = document.querySelector<HTMLIFrameElement>('[role="dialog"] iframe');
    expect(preview?.getAttribute("sandbox")).toContain("allow-scripts");
    expect(preview?.getAttribute("sandbox")).not.toContain("allow-same-origin");
    expect(preview?.getAttribute("srcdoc") ?? "").toContain("<!doctype html>");
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await flush(60);
    await clickByText(/^Export$|خروجی/);
    expect(document.querySelector('[role="dialog"]')?.textContent ?? "").toMatch(/zip|ZIP/);
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await flush(60);
    await clickByText(/settings|تنظیمات/i);
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await flush(60);

    await act(async () => root.unmount());
    expect(document.documentElement.classList.contains("studio-open")).toBe(false);
    console.log("filtered console.error:", filtered.length, filtered.slice(0, 3));
    if (errors.length) console.log("ERRORS:", errors.map((e) => String(e).slice(0, 800)));
    expect(errors).toEqual([]);
  });
});
