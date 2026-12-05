// Harnex Studio UI shell: fit-to-width zoom, closable panels, editor theme.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canvasPad, deviceWidth, fitZoom } from "@/features/studio/canvas/fit";
import { useStudioStore } from "@/features/studio/state/store";

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");

describe("device width (M8 responsive polish)", () => {
  const settings = (tabletMax = 991, mobileMax = 640) => ({ tabletMax, mobileMax });

  it("defaults: desktop 1280, tablet 768, mobile 390", () => {
    expect(deviceWidth(settings(), "base")).toBe(1280);
    expect(deviceWidth(settings(), "tablet")).toBe(768);
    expect(deviceWidth(settings(), "mobile")).toBe(390);
  });

  it("a narrow tabletMax caps the tablet frame", () => {
    expect(deviceWidth(settings(500, 400), "tablet")).toBe(500);
    expect(deviceWidth(settings(500, 400), "mobile")).toBe(390);
    expect(deviceWidth(settings(500, 400), "base")).toBe(1280);
  });

  it("a very narrow mobileMax shrinks the mobile frame", () => {
    expect(deviceWidth(settings(991, 300), "mobile")).toBe(300);
    expect(deviceWidth(settings(991, 300), "tablet")).toBe(768);
  });

  it("a wide tabletMax pushes the desktop frame out", () => {
    expect(deviceWidth(settings(2000, 640), "base")).toBe(2001);
    expect(deviceWidth(settings(2000, 640), "tablet")).toBe(768);
  });

  it("keeps the cascade sane at sanitizer boundaries", () => {
    // document.ts enforces mobileMax <= tabletMax - 1.
    const s = settings(300, 299);
    expect(deviceWidth(s, "mobile")).toBe(299);
    expect(deviceWidth(s, "tablet")).toBe(300);
    expect(deviceWidth(s, "base")).toBe(1280);
    const wide = settings(991, 5000);
    expect(deviceWidth(wide, "mobile")).toBe(390);
  });
});

describe("Canvas fit-to-width", () => {
  it("fits wide frames into the available width and never upscales", () => {
    expect(canvasPad(390)).toBe(12);
    expect(canvasPad(900)).toBe(32);
    expect(fitZoom(900, 1280)).toBeCloseTo((900 - 64) / 1280, 5);
    expect(fitZoom(2000, 1280)).toBe(1);
    expect(fitZoom(390, 1280)).toBeCloseTo((390 - 24) / 1280, 5);
    expect(fitZoom(100, 1280)).toBe(0.25);
  });

  it("auto-fit is on by default; manual zoom turns it off; Fit turns it back on", () => {
    const s = useStudioStore.getState;
    expect(s().autoFit).toBe(true);
    s().applyFitZoom(0.4321);
    expect(s().zoom).toBe(0.43);
    expect(s().autoFit).toBe(true);
    s().setZoom(1.5);
    expect(s().autoFit).toBe(false);
    expect(s().zoom).toBe(1.5);
    s().setAutoFit(true);
    expect(s().autoFit).toBe(true);
    s().applyFitZoom(3);
    expect(s().zoom).toBe(1);
  });

  it("canvas listens for pinch and ctrl/cmd+wheel zoom, and follows width while auto-fit", () => {
    const canvas = src("features/studio/canvas/Canvas.tsx");
    expect(canvas).toContain('addEventListener("wheel", onWheel, { passive: false })');
    expect(canvas).toContain('addEventListener("touchmove", onTouchMove, { passive: false })');
    expect(canvas).toMatch(/if \(!autoFit \|\| scrollW <= 0\) return;/);
  });
});

describe("Studio shell", () => {
  const ws = src("features/studio/StudioWorkspace.tsx");
  const tb = src("features/studio/shell/Toolbar.tsx");

  it("both panels are toggled from the header and closable from the panel itself", () => {
    expect(tb).toContain("onToggleLeft");
    expect(tb).toContain("onToggleRight");
    expect(ws).toContain('onClose={() => setLeftOpen(false)}');
    expect(ws).toContain('onClose={() => setRightOpen(false)}');
    // drawer mode has a tap-to-close backdrop
    expect(ws).toContain('key="hx-backdrop"');
  });

  it("zoom/breakpoint controls live in an always-visible canvas bar", () => {
    expect(ws).toContain("<BottomDock onFit={fit} />");
    expect(src("features/studio/shell/BottomDock.tsx")).toContain("<ViewportBar onFit={onFit} />");
    const bar = src("features/studio/shell/ViewportBar.tsx");
    expect(bar).not.toMatch(/hidden sm:flex/);
  });

  it("editor chrome has no sparkle/wand 'AI' ornaments", () => {
    for (const f of [
      "features/studio/StudioWorkspace.tsx",
      "features/studio/shell/Toolbar.tsx",
      "features/studio/shell/ContextMenu.tsx",
      "features/studio/shell/BottomDock.tsx",
      "features/studio/shell/AiChat.tsx",
      "features/studio/shell/AiDraftCard.tsx",
      "features/studio/ai/useStudioAi.ts",
      "features/studio/panels/LayersPanel.tsx",
    ]) {
      expect(src(f), f).not.toMatch(/\bSparkles\b|\bWand2\b/);
    }
  });

  it("studio theme is scoped (orange accent, light + dark) and applied to the workspace and its dialogs", () => {
    const css = src("index.css");
    expect(css).toMatch(/\.hx-theme \{[^}]*--primary: #ea580c;/);
    expect(css).toMatch(/\.dark \.hx-theme,\s*\.hx-theme\.dark \{[^}]*--primary: #fb7a24;/);
    expect(ws).toContain('className="hx-theme studio-enter');
    expect((src("features/studio/panels/Dialogs.tsx").match(/hx-theme/g) ?? []).length).toBe(3);
  });
});

describe("Studio viewport bar on phones (mobile dock)", () => {
  const ws = src("features/studio/StudioWorkspace.tsx");
  const bar = src("features/studio/shell/ViewportBar.tsx");
  const canvas = src("features/studio/canvas/Canvas.tsx");
  const tabs = src("components/ui/tabs.tsx");

  it("the canvas area is a size container, so the bar adapts to the room it really has", () => {
    expect(ws).toMatch(/<main className="@container relative /);
    // …and the bar never keys its layout to the viewport width alone for the dock itself
    expect(bar).toContain("@max-[640px]:");
  });

  it("below 640px the bar becomes a full-width, wrapping two-row dock that cannot outgrow its frame", () => {
    for (const cls of [
      "@max-[640px]:w-full",
      "@max-[640px]:max-w-[24rem]",
      "@max-[640px]:flex-wrap",
      "@max-[640px]:justify-between",
    ]) {
      expect(bar, cls).toContain(cls);
    }
    // a hard row break between the tool row and the screen-size/zoom row
    expect(bar).toMatch(/basis-full/);
  });

  it("in the dock, Outlines (directly above Fit) gets its own dashed-square icon instead of the near-twin Scan", () => {
    expect(bar).toContain('<SquareDashed className="hidden @max-[640px]:block" />');
    // the one-row pill keeps the original icon, so tablet/desktop are untouched
    expect(bar).toContain('<Scan className="@max-[640px]:hidden" />');
  });

  it("touch targets grow in the dock, and the bar no longer carries the scope chip (the AI chip took its place)", () => {
    expect(bar).toContain("@max-[640px]:size-9");
    expect(bar).toContain("@max-[340px]:size-8");
    // "All screens / Only <screen>" now lives in the Design panel only
    expect(bar).not.toMatch(/bpScope|setResponsiveOverride|responsiveOverride/);
    expect(src("features/studio/panels/DesignPanel.tsx")).toContain("setResponsiveOverride(!responsiveOverride)");
  });

  it("the Mobile template always gets the dock, so the bar never outgrows the 390px device frame", () => {
    // StudioWorkspace wraps the bar in a phone-wide container while the Mobile template is active; the bar's
    // container-query tiers then see a phone even on a wide desktop canvas.
    expect(ws).toContain('useStudioStore((s) => s.breakpoint === "mobile")');
    expect(ws).toContain('mobileTemplate && "@container mx-auto max-w-[25rem]"');
    // the wrapper must stay padding-free: container queries measure its content box, and the 0.5rem side
    // padding belongs to the inner row (otherwise every breakpoint of the dock would shift by 16px)
    const wrapper = /"pointer-events-none absolute inset-x-0 bottom-3 z-\[2\][^"]*"/.exec(ws)?.[0] ?? "";
    expect(wrapper).not.toMatch(/\bp[xlr]?-\d/);
    expect(ws).toContain('<div className="flex justify-center px-2">');
    // dock cap (rem → px) fits inside the device frame, whatever the user's default mobile width is
    const cap = Number(/@max-\[640px\]:max-w-\[(\d+(?:\.\d+)?)rem\]/.exec(bar)?.[1]) * 16;
    expect(cap).toBeGreaterThan(0);
    expect(cap).toBeLessThanOrEqual(deviceWidth({ tabletMax: 991, mobileMax: 640 }, "mobile"));
    // the live width readout ("390px") stays wherever the bar has room for it — everywhere except real phones
    expect(bar).toContain("sm:@min-[360px]:inline");
    // scroll room under the frame and the AI card both follow the template too
    expect(canvas).toContain('breakpoint === "mobile"');
    expect(canvas).toContain('"pb-[calc(10rem+env(safe-area-inset-bottom,0px))]! @max-[640px]:pb-[calc(10rem+env(safe-area-inset-bottom,0px))]!"');
    expect(ws).toContain("max-lg:bottom-[calc(10rem+env(safe-area-inset-bottom,0px))] lg:bottom-[calc(7.5rem+env(safe-area-inset-bottom,0px))]");
  });

  it("the dock clears the iOS home indicator and the canvas leaves room to scroll the frame above it", () => {
    expect(ws).toContain("bottom-[max(0.75rem,env(safe-area-inset-bottom))]");
    expect(canvas).toContain("@max-[640px]:pb-[calc(10rem+env(safe-area-inset-bottom,0px))]!");
    // the floating AI draft card stays above dock + chip
    expect(ws).toContain("@max-[640px]:bottom-[calc(10rem+env(safe-area-inset-bottom,0px))]");
    expect(src("features/studio/shell/AiDraftCard.tsx")).toContain("glass-card w-[360px] max-w-full");
  });

  it("tablet and desktop keep the original one-row pill (dock rules never apply at >= 640px)", () => {
    // wrapping / spreading the bar is dock-only, so every use must carry the container gate…
    const uses = [...bar.matchAll(/(\S*)(flex-wrap|justify-between)/g)];
    expect(uses.length).toBeGreaterThan(0);
    for (const m of uses) expect(m[1], `${m[2]} must be gated`).toBe("@max-[640px]:");
    // …and the row-break spacer is display:none unless the dock is active
    expect(bar).toContain('className="hidden h-1.5 basis-full max-lg:@max-[640px]:block"');
  });

  it("the tab strip judges overflow by the tabs' own width, not by the animating selection pill", () => {
    expect(tabs).toMatch(/content \? content\.offsetWidth : scroll\.scrollWidth/);
    expect(tabs).not.toMatch(/const overflow = scroll\.scrollWidth > frame\.clientWidth \+ 1/);
  });
});

describe("Studio AI dock (the bottom bar turns into the AI chat box)", () => {
  const ws = src("features/studio/StudioWorkspace.tsx");
  const dock = src("features/studio/shell/BottomDock.tsx");
  const chat = src("features/studio/shell/AiChat.tsx");
  const hook = src("features/studio/ai/useStudioAi.ts");
  const canvas = src("features/studio/canvas/Canvas.tsx");
  const i18n = src("features/studio/i18n.ts");

  it("the chip above the bar says AI (in both languages) and replaced the scope chip", () => {
    expect(i18n.match(/"studio\.ai\.chip": "AI"/g)?.length).toBe(2);
    expect(dock).toContain('data-studio-ai-chip=""');
    expect(dock).toContain('t("studio.ai.chip")');
    expect(dock).toContain("aria-expanded={open}");
    expect(dock).toContain("onClick={() => setOpen(!open)}");
  });

  it("the AI tab is gone from the right panel; the AI opens from the bar, the chip and the context menu", () => {
    expect(ws).not.toMatch(/AiPanel|studio\.right\.ai|value: "ai"/);
    expect(i18n).not.toContain("studio.right.ai");
    expect(src("features/studio/state/store.ts")).toContain('export type RightTab = "design" | "interact" | "code";');
    expect(src("features/studio/shell/ContextMenu.tsx")).toContain("run: () => store.setAiOpen(true)");
    expect(src("features/studio/shell/ContextMenu.tsx")).not.toContain('setRightTab("ai")');
  });

  it("open/closed is store state; the chat is not mounted while the bar is at rest", () => {
    const store = src("features/studio/state/store.ts");
    expect(store).toContain("aiOpen: boolean;");
    expect(store).toContain("setAiOpen: (aiOpen) => set({ aiOpen }),");
    expect(dock).toContain("const mounted = phase !== \"closed\";");
    expect(dock).toContain("{mounted ? (");
  });

  it("the chat box is the site's own prompt composer, text-only, with the Studio's model/structure controls", () => {
    expect(chat).toContain('import PromptComposer from "@/components/ui/prompt-composer";');
    for (const needle of ["alwaysExpanded", "hideAttach", "slashCommands={[]}", "streaming={busy}", "onStop={ai.stop}", "models={ai.options}", "onSubmit={({ prompt }) => void ai.run(prompt)}"]) {
      expect(chat, needle).toContain(needle);
    }
    const composer = src("components/ui/prompt-composer.tsx");
    expect(composer).toContain("hideAttach?: boolean;");
    expect(composer).toContain("{hideAttach ? null : (");
  });

  it("the request flow is a hook owned by the always-mounted dock, so closing the box never cancels a run", () => {
    expect(dock).toContain("const ai = useStudioAi();");
    expect(chat).not.toContain("useStudioAi()");
    expect(hook).toContain("React.useEffect(() => () => abortRef.current?.abort(), []);");
    // the box is ready for the next idea once a request became a preview…
    expect(hook).toContain('setInstruction("");');
    // …and the site's composer empties itself on send, so a failed / stopped / rejected request hands the text back
    expect(hook).toContain("const restore = () => queueMicrotask(() => setInstruction((cur) => cur || prompt));");
    expect(hook).toContain("lastDraft.current.instruction");
  });

  it("one number drives the whole morph, and the shape is written straight to the element (no React size props, no layout animation)", () => {
    expect(dock).toContain("const u = useMotionValue(open ? 1 : 0);");
    expect(dock).toContain('useMotionValueEvent(u, "change", paint);');
    expect(dock).toContain("const f = dockFrame(v, g);");
    // the shape: size, floor, per-corner radii and the CSS variables its content / rim / status zone read, in one pass per frame
    for (const needle of ["s.width =", "s.height =", "s.bottom =", "s.borderRadius =", 's.setProperty("--hx-c"', 's.setProperty("--hx-rim"', 's.setProperty("--hx-s"']) {
      expect(dock, needle).toContain(needle);
    }
    // the chip, the bar and the bloom follow the very same number
    for (const needle of ["chipLayer(v)", "barLayer(v)", "useTransform(u, bloomLayer)"]) expect(dock, needle).toContain(needle);
    // a framer `layout` animation (or popLayout) measures a collapsed frame the moment the box mounts and makes the chip hop
    expect(dock).not.toMatch(/\blayout(Id)?=/);
    expect(dock).not.toContain("AnimatePresence");
    // settled, the inline styles go away and plain CSS lays the box out again (it grows as you type)
    expect(dock).toContain('boxRef.current?.removeAttribute("style")');
  });

  it("nothing that would flatten the liquid-glass composer touches its ancestors; the content fades through its own form", () => {
    // opacity / filter / clip-path / mask / blend on an ancestor of the composer makes it a backdrop root and flattens the glass
    expect(dock).not.toMatch(/clipPath|maskImage|mask:/);
    const css = src("index.css");
    const rule = (selector: string) => {
      const at = css.indexOf(`\n${selector} {`);
      expect(at, `${selector} rule`).toBeGreaterThan(-1);
      return css.slice(at, css.indexOf("}", at));
    };
    const flattening = /opacity|filter|clip-path|mask|mix-blend-mode|will-change/;
    for (const sel of [
      ".hx-ai-box",
      ".hx-ai-clip",
      ".hx-ai-content",
      '.hx-ai-box:not([data-mode="morph"])',
      '.hx-ai-box[data-mode="morph"]',
      '.hx-ai-box[data-mode="morph"] > .hx-ai-clip',
      '.hx-ai-box[data-mode="morph"] .hx-ai-content',
    ]) {
      expect(rule(sel), sel).not.toMatch(flattening);
    }
    // the shape is clipped (overflow only) while it grows — never at rest, where the glow and the shadow must stay whole
    expect(rule(".hx-ai-clip")).not.toContain("overflow");
    expect(rule('.hx-ai-box[data-mode="morph"] > .hx-ai-clip')).toContain("overflow: hidden");
    // the content fades through its own form and glass layer, the status zone through its own wrapper
    expect(rule(".hx-ai-box .ppc-card")).toContain("opacity: var(--hx-c, 1);");
    expect(rule(".hx-ai-box .ppc-card")).toContain("filter: var(--hx-cf, none);");
    expect(rule(".hx-ai-box .ppc-glass")).toContain("opacity: var(--hx-c, 1);");
    expect(rule(".hx-ai-box .hx-ai-status")).toContain("opacity: var(--hx-s, 1);");
    // the clear-glass composer sits on the Studio's solid surface (it is unreadable over dark page content)
    expect(rule(".hx-ai-surface")).toContain("background: var(--surface-1);");
  });

  it("the × inside the composer plays the motion backwards (Escape too); reduced motion skips it; focus goes back to the chip", () => {
    expect(chat).toContain('data-studio-ai-close=""');
    expect(chat).toContain("leadingActions=");
    expect(dock).toContain("onClose={() => setOpen(false)}");
    // the very same number runs the other way, from wherever it is — so a tap in the middle of a move turns it around
    expect(dock).toContain("const from = u.get();");
    expect(dock).toContain("const target = opening ? 1 : 0;");
    expect(dock).toContain("const distance = Math.abs(target - from);");
    expect(dock).toContain("DOCK_OPEN_SECONDS * distance");
    expect(dock).toContain("ease: [...DOCK_CLOSE_EASE]");
    // the geometry is read again only when a move starts from an end (a half-way turn keeps the shape it has)
    expect(dock).toContain("from < 0.001 || from > 0.999");
    // …caught on the way DOWN: the site's composer blurs its field on Escape when it is empty, which would swallow the key
    expect(dock).toContain("onKeyDownCapture={onKeyDownCapture}");
    expect(dock).toContain('e.key !== "Escape"');
    expect(dock).toContain("e.nativeEvent.isComposing"); // an IME owns Escape while a word is being composed
    // …unless a menu is really open (the model picker). The app's corner menu is always mounted — inert while shut —
    // so "a menu exists" is not enough: asking for any [role=menu] made Escape a no-op in the real app.
    expect(dock).toContain("const menuIsOpen = () =>");
    expect(dock).toContain("!el.closest('[inert], [hidden], [aria-hidden=\"true\"]')");
    expect(dock).not.toContain("document.querySelector('[role=\"menu\"], [role=\"listbox\"]')");
    expect(dock).toMatch(/reduce \|\| distance === 0\s*\? INSTANT/);
    expect(dock).toContain("[data-studio-ai-chip]");
    expect(dock).toContain("focus({ preventScroll: true })");
    // the bar under the box is out of reach (keyboard and pointer) from the first frame of the opening to the last of the closing
    expect(dock).toContain('toggleAttribute("inert", phase !== "closed")');
  });

  it("what the AI shows around the box (history, preview card, errors, suggestions, scope) floats above it, in its own zone", () => {
    expect(chat).toContain("export function AiStatusZone");
    expect(chat).toContain("export function AiComposer");
    expect(chat).toContain("bottom-full");
    expect(chat).toContain("data-studio-ai-scope");
    expect(chat).toContain("hx-ai-status");
    expect(dock).toContain("<AiStatusZone ai={ai}");
    expect(dock).toContain("<AiComposer ai={ai}");
  });

  it("the on-screen keyboard cannot cover the box (visualViewport inset), only while it is open", () => {
    const kb = src("features/studio/shell/useKeyboardInset.ts");
    expect(kb).toContain("window.visualViewport");
    expect(kb).toContain("window.innerHeight - vv.height - vv.offsetTop");
    expect(dock).toContain("useKeyboardInset(open)");
    expect(dock).toContain("style={{ marginBottom: keyboard }}");
  });

  it("the floating preview card yields to the open box, and the canvas leaves room for it", () => {
    expect(ws).toContain("{aiDraft && !aiOpen ? (");
    expect(ws).toContain("bottom-28");
    expect(canvas).toContain("aiOpen");
    expect(canvas).toContain("pb-[calc(19rem+env(safe-area-inset-bottom,0px))]!");
    // the chip now floats above the bar in every layout, so the base scroll padding grew with it
    expect(canvas).toContain("padding: `${pad}px ${pad}px ${pad + 84}px`");
  });
});
