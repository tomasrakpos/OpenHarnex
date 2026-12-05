// @vitest-environment jsdom
// The bottom bar turns into the AI chat box (shell/BottomDock). Mounts the real Studio workspace and drives
// the real controls: the "AI" chip, the box (the site's prompt composer), the × / Escape, the context-menu
// entry, the preview card, and the inspector that no longer has an AI tab.
//
// Reduced motion is forced so the morph finishes instantly; the animation itself (continuity, timing) is
// covered by the frame-by-frame checks done against a real browser, not by jsdom.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Only the network call to the model is replaced; the box, the hook, the patch parser and the engine are real.
vi.mock("@/features/studio/ai/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/features/studio/ai/client")>();
  return { ...real, runStudioCompletion: vi.fn() };
});

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeAll(() => {
  (globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
  window.matchMedia = ((q: string) =>
    ({
      matches: /prefers-reduced-motion/.test(q),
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
});

async function flush(ms = 40) {
  const { act } = await import("react");
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

describe("Studio AI dock (jsdom)", () => {
  it("chip → box → × → bar, Escape, context menu, preview card, and an inspector without an AI tab", { timeout: 40_000 }, async () => {
    const React = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { act } = React;
    const { default: StudioWorkspace } = await import("@/features/studio/StudioWorkspace");
    const { useStudioStore } = await import("@/features/studio/state/store");
    const { TooltipProvider } = await import("@/components/ui/tooltip");
    const { getDef } = await import("@/features/studio/engine/registry");

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(React.createElement(TooltipProvider, null, React.createElement(StudioWorkspace, { onClose: vi.fn() })));
    });
    await flush(700);

    const store = useStudioStore.getState;
    const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
    const phase = () => q("[data-studio-dock]")?.getAttribute("data-phase");

    // ── at rest: the chip says AI, there is no chat box, and the inspector has three tabs, none of them AI ──
    const chip = q<HTMLButtonElement>("[data-studio-ai-chip]");
    expect(chip).toBeTruthy();
    expect(chip!.textContent?.trim()).toBe("AI");
    expect(chip!.getAttribute("aria-expanded")).toBe("false");
    expect(q("[data-studio-ai-chat]")).toBeNull();
    expect(phase()).toBe("closed");
    expect(store().aiOpen).toBe(false);
    const inspectorTabs = Array.from(document.querySelectorAll('[aria-label="Inspector"] [role="tab"]')).map((t) => t.textContent?.trim());
    expect(inspectorTabs).toHaveLength(3);
    expect(inspectorTabs.join("|")).not.toMatch(/\bAI\b|هوش مصنوعی/);
    // the old scope chip is gone from the bar (it still lives in the Design panel)
    expect(q("[data-studio-viewport-bar]")!.textContent).not.toMatch(/All screens|Only |همهٔ سایزها/);

    // ── chip → the bar becomes the chat box ──
    await act(async () => chip!.click());
    await flush(120);
    expect(store().aiOpen).toBe(true);
    expect(phase()).toBe("open");
    expect(chip!.getAttribute("aria-expanded")).toBe("true");
    const chat = q("[data-studio-ai-chat]");
    expect(chat).toBeTruthy();
    // it is the site's composer: an expanded prompt box with a textarea, a model pill and a send button, but no paperclip
    expect(chat!.querySelector("textarea")).toBeTruthy();
    expect(chat!.querySelector('[data-expanded="true"]')).toBeTruthy();
    expect(chat!.querySelector('input[type="file"]')).toBeNull();
    expect(chat!.textContent).toMatch(/Whole page|Generate content/); // suggestions are offered
    // the bar underneath is still there but out of reach while the box is up
    expect(q("[data-studio-viewport-bar]")!.parentElement!.hasAttribute("inert")).toBe(true);
    // the scope label says what the AI will edit; it floats above the box (the status zone), not inside it
    expect(q("[data-studio-dock]")!.textContent).toContain("Whole page");
    const scopeLabel = q("[data-studio-ai-scope]")!;
    expect(scopeLabel.textContent).toContain("Whole page");
    expect(scopeLabel.closest(".hx-ai-status")).toBeTruthy();
    expect(scopeLabel.closest(".hx-ai-clip")).toBeNull();
    // the × that turns the box back into the bar sits inside the composer itself
    expect(chat!.querySelector(".ppc-card [data-studio-ai-close]")).toBeTruthy();
    // the chip is swallowed while the box is up: out of the tab order and out of the way
    expect(q("[data-studio-chip-layer]")!.style.visibility).toBe("hidden");

    // ── typing works, and the global shortcuts do not hijack it ──
    const textarea = chat!.querySelector("textarea") as HTMLTextAreaElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      textarea.focus();
      setValue.call(textarea, "make it 3 times bolder");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flush();
    expect(textarea.value).toBe("make it 3 times bolder");
    const bpBefore = store().breakpoint;
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "3", bubbles: true }));
    });
    expect(store().breakpoint).toBe(bpBefore); // "3" would switch to the mobile template outside a text field

    // ── × turns it back into the bar; the text survives for next time ──
    const closeBtn = q<HTMLButtonElement>("[data-studio-ai-close]");
    expect(closeBtn).toBeTruthy();
    await act(async () => closeBtn!.click());
    await flush(120);
    expect(store().aiOpen).toBe(false);
    expect(phase()).toBe("closed");
    expect(q("[data-studio-ai-chat]")).toBeNull();
    expect(q("[data-studio-viewport-bar]")!.parentElement!.hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(chip); // keyboard users keep their place: focus goes back to the chip
    expect(q("[data-studio-chip-layer]")!.style.visibility).toBe("visible");
    await act(async () => chip!.click());
    await flush(120);
    expect((q("[data-studio-ai-chat] textarea") as HTMLTextAreaElement).value).toBe("make it 3 times bolder");

    // ── Escape closes it too ──
    await act(async () => {
      (q("[data-studio-ai-chat] textarea") as HTMLTextAreaElement).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    await flush(120);
    expect(store().aiOpen).toBe(false);
    expect(phase()).toBe("closed");

    // ── …also while the field is EMPTY (the site's composer would otherwise blur it and swallow the key) ──
    await act(async () => chip!.click());
    await flush(120);
    {
      const ta = q("[data-studio-ai-chat] textarea") as HTMLTextAreaElement;
      await act(async () => {
        setValue.call(ta, "");
        ta.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await flush();
      expect(ta.value).toBe("");
      const esc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      await act(async () => {
        ta.dispatchEvent(esc);
      });
      await flush(120);
      expect(esc.defaultPrevented).toBe(false); // the composer never got the key
      expect(store().aiOpen).toBe(false);
      expect(phase()).toBe("closed");
    }

    // ── a menu that is really open takes Escape first; the app's corner menu (always mounted, inert while shut) does not ──
    await act(async () => chip!.click());
    await flush(120);
    {
      const ta = q("[data-studio-ai-chat] textarea") as HTMLTextAreaElement;
      const corner = document.createElement("div");
      corner.setAttribute("role", "menu");
      corner.setAttribute("inert", "");
      document.body.appendChild(corner);
      const press = async () => {
        await act(async () => {
          ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        });
        await flush(120);
      };
      corner.removeAttribute("inert"); // …an open menu: Escape belongs to it, the box stays up
      await press();
      expect(store().aiOpen).toBe(true);
      expect(phase()).toBe("open");
      corner.setAttribute("inert", ""); // …shut again (as the corner menu is the whole time): Escape closes the box
      await press();
      expect(store().aiOpen).toBe(false);
      expect(phase()).toBe("closed");
      corner.remove();
    }

    // ── a preview card floats above the chip while closed, and moves into the box while it is open ──
    const rootId = store().doc.rootId;
    await act(async () => {
      store().insert(getDef("heading")!.defaults(), rootId);
    });
    await flush();
    const base = store().doc;
    const patch = { summary: "Make the heading bolder", operations: [] as never[] };
    const scope = { rootIds: [rootId], allowStructure: false };
    await act(async () => {
      store().setAiDraft({ before: base, after: base, patch, scope, touched: [], instruction: "bolder", showBefore: false });
    });
    await flush();
    // innermost regions only: the chat box is itself a region and contains the card
    const cards = () =>
      Array.from(document.querySelectorAll('[role="region"]')).filter((el) => /Previewing AI change|پیش‌نمایش تغییر/.test(el.textContent ?? "") && !el.querySelector('[role="region"]'));
    expect(cards()).toHaveLength(1);
    expect(q("[data-studio-ai-chat]")).toBeNull(); // floating one (outside any box)
    await act(async () => chip!.click());
    await flush(120);
    expect(cards()).toHaveLength(1);
    expect(q("[data-studio-ai-chat]")!.contains(cards()[0]!)).toBe(true); // …now inside the box, not duplicated
    await act(async () => store().setAiDraft(null));
    await act(async () => store().setAiOpen(false));
    await flush(120);

    // ── the context menu's "Edit with AI" opens the box (it used to open the AI tab) ──
    const frame = q<HTMLIFrameElement>("iframe")!;
    const target = store().doc.nodes[rootId]!.children.at(-1)!;
    await act(async () => store().select([target], "replace"));
    await flush();
    const el = frame.contentDocument!.querySelector(`[data-hs-id="${target}"]`)!;
    await act(async () => {
      const w = frame.contentWindow as unknown as { MouseEvent: typeof MouseEvent };
      el.dispatchEvent(new w.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    });
    await flush();
    const item = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find((b) => /Edit with AI|ویرایش با هوش مصنوعی/.test(b.textContent ?? ""));
    expect(item).toBeTruthy();
    await act(async () => item!.click());
    await flush(120);
    expect(store().aiOpen).toBe(true);
    expect(phase()).toBe("open");
    expect(store().rightTab).not.toBe("ai");
    // …and the scope pill follows the selection
    expect(q("[data-studio-dock]")!.textContent).not.toContain("Whole page");

    await act(async () => root.unmount());
    expect(errors).toEqual([]);
  });
});

describe("Studio AI chat — the request flow that used to live in the AI tab (jsdom)", () => {
  it("send → thinking (Stop works) → retry → the preview card appears in the box → Accept applies it", { timeout: 40_000 }, async () => {
    const React = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { act } = React;
    const { default: StudioWorkspace } = await import("@/features/studio/StudioWorkspace");
    const { useStudioStore } = await import("@/features/studio/state/store");
    const { TooltipProvider } = await import("@/components/ui/tooltip");
    const { getDef } = await import("@/features/studio/engine/registry");
    const { runStudioCompletion } = await import("@/features/studio/ai/client");
    const completion = vi.mocked(runStudioCompletion);

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(React.createElement(TooltipProvider, null, React.createElement(StudioWorkspace, { onClose: vi.fn() })));
    });
    await flush(700);

    const store = useStudioStore.getState;
    const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
    // the previous test ended with the box open: closing the Studio must have reset that
    expect(store().aiOpen).toBe(false);
    expect(q("[data-studio-ai-chat]")).toBeNull();
    const rootId = store().doc.rootId;
    await act(async () => {
      store().insert(getDef("heading")!.defaults(), rootId);
    });
    const headingId = store().doc.nodes[rootId]!.children.at(-1)!;
    await act(async () => store().select([headingId], "replace"));
    await flush();

    await act(async () => q<HTMLButtonElement>("[data-studio-ai-chip]")!.click());
    await flush(120);
    const type = async (text: string) => {
      const ta = q<HTMLTextAreaElement>("[data-studio-ai-chat] textarea")!;
      const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      await act(async () => {
        setValue.call(ta, text);
        ta.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await flush();
    };
    const send = async () => {
      await act(async () => {
        q<HTMLButtonElement>("[data-studio-ai-chat] .ppc-send")!.click();
      });
      await flush(60);
    };
    // the scope pill names the selected element
    expect(q("[data-studio-dock]")!.textContent).toContain(store().doc.nodes[headingId]!.name);

    // 1) a request that never answers: the box shows "thinking", the send button becomes Stop, and Stop cancels it
    let aborted = false;
    completion.mockImplementationOnce(
      ({ signal }) =>
        new Promise<string>((_, reject) => {
          signal.addEventListener("abort", () => {
            aborted = true;
            reject(new DOMException("aborted", "AbortError"));
          });
        }),
    );
    await type("make it bolder");
    await send();
    expect(completion).toHaveBeenCalledTimes(1);
    expect(completion.mock.calls[0]![0].user).toContain("Instruction: make it bolder");
    expect(q("[data-studio-ai-chat] [role=\"status\"]")?.textContent).toMatch(/Thinking|در حال فکر/);
    expect(q(".hx-ai-rim")!.getAttribute("data-busy")).toBe("true");
    expect(q("[data-studio-ai-chip] .hx-ai-dot")).toBeTruthy(); // the chip shows the work is running
    const stop = q<HTMLButtonElement>("[data-studio-ai-chat] .ppc-send")!;
    expect(stop.getAttribute("data-mode")).toBe("stop"); // while streaming the send button is Stop
    await act(async () => stop.click());
    await flush(60);
    expect(aborted).toBe(true);
    expect(q("[data-studio-ai-chat] [role=\"status\"]")).toBeNull();
    expect(q(".hx-ai-rim")!.getAttribute("data-busy")).toBe("false");
    expect(q("[data-studio-ai-chat] .ppc-send")!.getAttribute("data-mode")).toBe("send");
    expect(store().aiDraft).toBeNull();
    expect(q<HTMLTextAreaElement>("[data-studio-ai-chat] textarea")!.value).toBe("make it bolder"); // kept, so it can be retried

    // 2) closing the box while a request runs does not cancel it, and the chip keeps showing the work
    let resolveReply!: (reply: string) => void;
    completion.mockImplementationOnce(() => new Promise<string>((res) => (resolveReply = res)));
    await send();
    expect(completion).toHaveBeenCalledTimes(2);
    await act(async () => q<HTMLButtonElement>("[data-studio-ai-close]")!.click());
    await flush(120);
    expect(q("[data-studio-ai-chat]")).toBeNull();
    expect(q("[data-studio-ai-chip] .hx-ai-dot")).toBeTruthy();
    expect(store().aiDraft).toBeNull();

    // 3) the answer arrives while the box is closed: a preview floats above the chip; reopening shows it inside the box
    await act(async () => {
      resolveReply(JSON.stringify({ summary: "Bolder heading", operations: [{ op: "setStyles", id: headingId, styles: { "font-weight": "800" } }] }));
    });
    await flush(80);
    expect(store().aiDraft).toBeTruthy();
    expect(store().aiDraft!.instruction).toBe("make it bolder");
    await act(async () => q<HTMLButtonElement>("[data-studio-ai-chip]")!.click());
    await flush(120);
    const card = Array.from(q("[data-studio-ai-chat]")!.querySelectorAll('[role="region"]')).find((el) => /Bolder heading/.test(el.textContent ?? ""));
    expect(card).toBeTruthy();
    expect(q<HTMLTextAreaElement>("[data-studio-ai-chat] textarea")!.value).toBe(""); // ready for the next idea
    expect(q<HTMLTextAreaElement>("[data-studio-ai-chat] textarea")!.disabled).toBe(true); // …but only after the preview is dealt with

    // 3b) Reject hands the instruction back (to refine); sending again gives a new preview
    const reject = Array.from(card!.querySelectorAll<HTMLButtonElement>("button")).find((b) => /Reject|رد$/.test(b.textContent?.trim() ?? ""))!;
    await act(async () => reject.click());
    await flush(80);
    expect(store().aiDraft).toBeNull();
    expect(q<HTMLTextAreaElement>("[data-studio-ai-chat] textarea")!.value).toBe("make it bolder");
    expect(q<HTMLTextAreaElement>("[data-studio-ai-chat] textarea")!.disabled).toBe(false);
    completion.mockResolvedValueOnce(JSON.stringify({ summary: "Bolder heading, take two", operations: [{ op: "setStyles", id: headingId, styles: { "font-weight": "900" } }] }));
    await send();
    await flush(80);
    expect(completion).toHaveBeenCalledTimes(3);
    expect(store().aiDraft?.patch.summary).toBe("Bolder heading, take two");
    const card2 = Array.from(q("[data-studio-ai-chat]")!.querySelectorAll('[role="region"]')).find((el) => /take two/.test(el.textContent ?? ""))!;
    expect(card2).toBeTruthy();

    // 4) Accept applies it for real and shows up in the history (with a way back)
    const before = store().doc;
    const accept = Array.from(card2.querySelectorAll<HTMLButtonElement>("button")).find((b) => /Accept|پذیرش/.test(b.textContent ?? ""))!;
    await act(async () => accept.click());
    await flush(120);
    expect(store().aiDraft).toBeNull();
    expect(store().doc).not.toBe(before);
    expect(store().doc.nodes[headingId]!.styles).toBeTruthy();
    expect(store().aiHistory).toHaveLength(1);
    expect(q<HTMLTextAreaElement>("[data-studio-ai-chat] textarea")!.disabled).toBe(false);
    const historyBtn = q<HTMLButtonElement>('[data-studio-dock] button[aria-label="Accepted AI changes"]');
    expect(historyBtn).toBeTruthy(); // the header only offers History once there is something in it
    await act(async () => historyBtn!.click());
    await flush(120);
    expect(q("[data-studio-ai-chat]")!.textContent).toContain("Bolder heading, take two");
    const revert = Array.from(q("[data-studio-ai-chat]")!.querySelectorAll<HTMLButtonElement>("button")).find((b) => /Revert|برگرداندن/.test(b.textContent ?? ""))!;
    await act(async () => revert.click());
    await flush(80);
    expect(store().doc).toBe(before);
    expect(store().aiHistory).toHaveLength(0);

    await act(async () => root.unmount());
    expect(errors).toEqual([]);
  });
});

describe("Studio AI dock — the on-screen keyboard (jsdom)", () => {
  it("lifts the box above the keyboard while it is open, follows it, and lets go when the box closes", { timeout: 40_000 }, async () => {
    const React = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { act } = React;
    const { default: StudioWorkspace } = await import("@/features/studio/StudioWorkspace");
    const { TooltipProvider } = await import("@/components/ui/tooltip");

    // a phone: the layout viewport stays put when the keyboard opens, the visual viewport shrinks
    const vv = Object.assign(new EventTarget(), { height: window.innerHeight, offsetTop: 0 });
    Object.defineProperty(window, "visualViewport", { configurable: true, value: vv });

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(React.createElement(TooltipProvider, null, React.createElement(StudioWorkspace, { onClose: vi.fn() })));
    });
    await flush(700);

    const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
    const lift = () => parseFloat(q("[data-studio-dock]")!.style.marginBottom || "0");
    const resize = async (keyboard: number) => {
      vv.height = window.innerHeight - keyboard;
      await act(async () => {
        vv.dispatchEvent(new Event("resize"));
      });
    };

    // while the bar is at rest the keyboard is none of the dock's business
    await resize(300);
    expect(lift()).toBe(0);

    await act(async () => q<HTMLButtonElement>("[data-studio-ai-chip]")!.click());
    await flush(120);
    expect(q("[data-studio-dock]")!.getAttribute("data-phase")).toBe("open");
    expect(lift()).toBe(300); // the box rises above the keyboard that is already up…
    await resize(280);
    expect(lift()).toBe(280); // …follows it as it changes…
    await resize(0);
    expect(lift()).toBe(0); // …and comes back down when it goes away

    await resize(300);
    expect(lift()).toBe(300);
    await act(async () => q<HTMLButtonElement>("[data-studio-ai-close]")!.click());
    await flush(120);
    expect(q("[data-studio-dock]")!.getAttribute("data-phase")).toBe("closed");
    expect(lift()).toBe(0); // closing lets go of it at once
    await resize(200);
    expect(lift()).toBe(0); // and a keyboard that comes up for something else no longer moves the bar

    await act(async () => root.unmount());
    delete (window as unknown as { visualViewport?: unknown }).visualViewport;
    expect(errors).toEqual([]);
  });
});
