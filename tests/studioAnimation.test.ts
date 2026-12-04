// Harnex Studio M7 — animation parity: every editor capability must survive
// the export pipeline identically, and the exported runtime must degrade
// gracefully (no invisible content). Covers:
//   - keyframes per preset + custom keyframe compilation/clamping
//   - trigger-specific CSS (load / inView / hover / click) + stagger targets
//   - data-hs-trigger attributes in exported HTML
//   - RUNTIME_JS trigger wiring (IntersectionObserver fix, click restart)
//   - noscript fallback + prefers-reduced-motion in exports
//   - self-contained component export (inlined trigger runtime)
//   - canvas preview semantics (nonce keyframes, infinite → 2 iterations)
//   - sanitizeAnimation validation/clamping
import { describe, expect, it } from "vitest";
import {
  DEFAULT_ANIMATION,
  createDocument,
  insertSpec,
  sanitizeAnimation,
  updateNode,
  withDefaults,
} from "../src/features/studio/engine/document";
import {
  RUNTIME_JS,
  RUNTIME_TRIGGER_JS,
  exportComponent,
  exportSite,
  generateNodeCss,
  keyframesCss,
} from "../src/features/studio/engine/render";
import type { NodeAnimation, StudioDocument } from "../src/features/studio/engine/types";

const identity = (html: string) => html;

function docWithSection(children = 2): { doc: StudioDocument; section: string; childIds: string[] } {
  let doc = createDocument("Anim test");
  const { doc: d2, id: section } = insertSpec(doc, withDefaults({ type: "section" }), doc.rootId);
  doc = d2;
  const childIds: string[] = [];
  for (let i = 0; i < children; i++) {
    const { doc: d3, id } = insertSpec(doc, withDefaults({ type: "text" }), section);
    doc = d3;
    childIds.push(id);
  }
  return { doc, section, childIds };
}

const anim = (patch: Partial<NodeAnimation> = {}): NodeAnimation => ({ ...DEFAULT_ANIMATION, ...patch });

describe("keyframesCss", () => {
  it("emits the documented from-frame for every preset", () => {
    expect(keyframesCss("k-fade", anim({ preset: "fade" }))).toContain("opacity: 0;");
    expect(keyframesCss("k-su", anim({ preset: "slide-up", distance: 30 }))).toContain("translateY(30px)");
    expect(keyframesCss("k-sd", anim({ preset: "slide-down", distance: 30 }))).toContain("translateY(-30px)");
    expect(keyframesCss("k-sl", anim({ preset: "slide-left", distance: 30 }))).toContain("translateX(30px)");
    expect(keyframesCss("k-sr", anim({ preset: "slide-right", distance: 30 }))).toContain("translateX(-30px)");
    expect(keyframesCss("k-scale", anim({ preset: "scale" }))).toContain("scale(0.88)");
    expect(keyframesCss("k-rot", anim({ preset: "rotate" }))).toContain("rotate(-10deg) scale(0.96)");
    expect(keyframesCss("k-blur", anim({ preset: "blur" }))).toContain("blur(14px)");
  });

  it("always lands on the fully-visible to-frame", () => {
    const css = keyframesCss("k", anim({ preset: "fade" }));
    expect(css).toContain("to { opacity: 1; transform: none; filter: none; }");
  });

  it("compiles custom keyframes in a stable transform order", () => {
    const css = keyframesCss(
      "k-custom",
      anim({
        preset: "custom",
        keyframes: [
          { offset: 0, opacity: 0, x: 10, y: -5, scale: 1.2, rotate: 30, blur: 4 },
          { offset: 100, opacity: 1 },
        ],
      }),
    );
    expect(css).toContain("0% { transform: translate(10px, -5px) scale(1.2) rotate(30deg); opacity: 0; filter: blur(4px); }");
    expect(css).toContain("100% { opacity: 1; }");
  });

  it("clamps custom keyframe opacity and blur", () => {
    const css = keyframesCss(
      "k-clamp",
      anim({ preset: "custom", keyframes: [{ offset: 0, opacity: 4, blur: -3 }, { offset: 100, opacity: 1 }] }),
    );
    expect(css).toContain("opacity: 1;");
    expect(css).toContain("blur(0px)");
    expect(css).not.toContain("opacity: 4");
  });

  it("falls back to an empty from-frame for custom without keyframes", () => {
    expect(keyframesCss("k-empty", anim({ preset: "custom" }))).toBe("@keyframes k-empty { from {  } to { opacity: 1; transform: none; filter: none; } }");
  });
});

describe("trigger-specific export CSS", () => {
  it("load: plain animation shorthand on the node class", () => {
    const { doc, section } = docWithSection(0);
    const d = updateNode(doc, section, { animation: anim({ trigger: "load", duration: 600, easing: "ease" }) });
    const css = generateNodeCss(d, { mode: "export" });
    expect(css).toContain(`.hs-${section} { animation: hs-anim-${section} 600ms ease 0ms 1 normal both; }`);
    expect(css).not.toContain("hs-play");
    // (the noscript fallback CSS mentions data-hs-trigger; element attributes
    // serialize with a leading space — match that form only)
    expect(exportSite(d, identity).html).not.toContain(" data-hs-trigger=");
  });

  it("inView: paused until .hs-play, attribute emitted", () => {
    const { doc, section } = docWithSection(0);
    const d = updateNode(doc, section, { animation: anim({ trigger: "inView" }) });
    const css = generateNodeCss(d, { mode: "export" });
    expect(css).toContain(`.hs-${section}[data-hs-trigger="inView"]`);
    expect(css).toContain("animation-play-state: paused;");
    expect(css).toContain(`.hs-${section}.hs-play`);
    expect(css).toContain("animation-play-state: running;");
    expect(exportSite(d, identity).html).toContain(`data-hs-trigger="inView"`);
  });

  it("hover: pure CSS :hover rule, no attribute", () => {
    const { doc, section } = docWithSection(0);
    const d = updateNode(doc, section, { animation: anim({ trigger: "hover" }) });
    const css = generateNodeCss(d, { mode: "export" });
    expect(css).toContain(`.hs-${section}:hover { animation:`);
    expect(exportSite(d, identity).html).not.toContain(" data-hs-trigger=");
  });

  it("click: .hs-play rule + attribute (runtime restarts it)", () => {
    const { doc, section } = docWithSection(0);
    const d = updateNode(doc, section, { animation: anim({ trigger: "click" }) });
    const css = generateNodeCss(d, { mode: "export" });
    expect(css).toContain(`.hs-${section}.hs-play { animation:`);
    expect(exportSite(d, identity).html).toContain(`data-hs-trigger="click"`);
  });

  it("stagger: nth-child targets with increasing delays", () => {
    const { doc, section, childIds } = docWithSection(2);
    const d = updateNode(doc, section, { animation: anim({ trigger: "inView", stagger: 120 }) });
    const css = generateNodeCss(d, { mode: "export" });
    expect(css).toContain(`.hs-${section}[data-hs-trigger="inView"] > :nth-child(2)`);
    expect(css).toContain(`120ms`);
    expect(childIds).toHaveLength(2);
  });

  it("iterations 0 exports as infinite; direction passes through", () => {
    const { doc, section } = docWithSection(0);
    const d = updateNode(doc, section, {
      animation: anim({ trigger: "load", iterations: 0, direction: "alternate-reverse" }),
    });
    const css = generateNodeCss(d, { mode: "export" });
    expect(css).toContain("infinite alternate-reverse both");
  });

  it("preset none / missing animation emits no keyframes", () => {
    const { doc, section } = docWithSection(0);
    const d = updateNode(doc, section, { animation: anim({ preset: "none" }) });
    expect(generateNodeCss(d, { mode: "export" })).not.toContain(`hs-anim-${section}`);
  });
});

describe("export runtime (RUNTIME_JS)", () => {
  it("composes the trigger wiring first and keeps the rest of the runtime", () => {
    expect(RUNTIME_JS.startsWith(RUNTIME_TRIGGER_JS)).toBe(true);
    expect(RUNTIME_JS).toContain("data-hs-modal-open");
    expect(RUNTIME_JS).toContain("data-hs-tabs");
    expect(RUNTIME_JS).toContain("data-hs-form");
    expect(RUNTIME_JS).toContain("data-hs-reading-progress");
    expect(RUNTIME_JS).toContain("data-hs-gallery");
    expect(RUNTIME_JS).toContain("data-hs-countdown");
  });

  it("IntersectionObserver uses a size-independent threshold (tall-element fix)", () => {
    expect(RUNTIME_TRIGGER_JS).toContain(`threshold: 0, rootMargin: "0px 0px -10% 0px"`);
    expect(RUNTIME_TRIGGER_JS).not.toContain("threshold: 0.15");
    expect(RUNTIME_TRIGGER_JS).toContain("IntersectionObserver");
    expect(RUNTIME_TRIGGER_JS).toContain("hs-play");
  });

  it("click trigger restarts the animation via reflow", () => {
    expect(RUNTIME_TRIGGER_JS).toContain(`data-hs-trigger="click"`);
    expect(RUNTIME_TRIGGER_JS).toContain("el.classList.remove(\"hs-play\"); void el.offsetWidth; el.classList.add(\"hs-play\");");
  });

  it("respects prefers-reduced-motion (skips IO, plays immediately)", () => {
    expect(RUNTIME_TRIGGER_JS).toContain("(prefers-reduced-motion: reduce)");
    expect(RUNTIME_TRIGGER_JS).toContain("el.classList.add(\"hs-play\");");
  });
});

describe("export graceful degradation", () => {
  it("every export carries the noscript inView fallback", () => {
    const { doc, section } = docWithSection(0);
    const d = updateNode(doc, section, { animation: anim({ trigger: "inView" }) });
    const bundle = exportSite(d, identity);
    for (const html of [bundle.html, bundle.singleFile]) {
      expect(html).toContain("<noscript>");
      expect(html).toContain("[data-hs-trigger=\"inView\"]");
      expect(html).toContain("animation-play-state: running !important");
    }
  });

  it("generated CSS neutralizes animations under prefers-reduced-motion", () => {
    const { doc, section } = docWithSection(0);
    const d = updateNode(doc, section, { animation: anim({ trigger: "load" }) });
    expect(generateNodeCss(d, { mode: "export" })).toContain(
      "@media (prefers-reduced-motion: reduce) { [class*=\"hs-\"] { animation: none !important; transition: none !important; } }",
    );
  });
});

describe("self-contained component export", () => {
  it("inlines the trigger runtime when the subtree uses inView/click", () => {
    const { doc, section } = docWithSection(1);
    const d = updateNode(doc, section, { animation: anim({ trigger: "inView" }) });
    const out = exportComponent(d, section, identity);
    expect(out.js).toContain("IntersectionObserver");
    expect(out.js).toContain(`data-hs-trigger="inView"`);
    expect(out.html).toContain(`data-hs-trigger="inView"`);
    expect(out.css).toContain("animation-play-state: paused;");
  });

  it("stays empty for load/hover-only subtrees", () => {
    const { doc, section } = docWithSection(0);
    const load = updateNode(doc, section, { animation: anim({ trigger: "load" }) });
    expect(exportComponent(load, section, identity).js).toBe("");
    const hover = updateNode(doc, section, { animation: anim({ trigger: "hover" }) });
    expect(exportComponent(hover, section, identity).js).toBe("");
    const plain = exportComponent(doc, section, identity);
    expect(plain.js).toBe("");
    expect(plain.css).not.toContain("hs-anim");
  });

  it("click-trigger components also get the wiring", () => {
    const { doc, section } = docWithSection(0);
    const d = updateNode(doc, section, { animation: anim({ trigger: "click" }) });
    expect(exportComponent(d, section, identity).js).toContain(`data-hs-trigger="click"`);
  });
});

describe("canvas preview parity", () => {
  it("emits nothing without an active preview", () => {
    const { doc, section } = docWithSection(0);
    const d = updateNode(doc, section, { animation: anim({ trigger: "inView" }) });
    expect(generateNodeCss(d, { mode: "canvas" })).not.toContain(`hs-anim-${section}`);
  });

  it("preview keyframes are nonce-suffixed so replays restart", () => {
    const { doc, section } = docWithSection(0);
    const d = updateNode(doc, section, { animation: anim({ trigger: "inView" }) });
    const css = generateNodeCss(d, { mode: "canvas", animationPreview: { id: section, nonce: 7 } });
    expect(css).toContain(`hs-anim-${section}-p7`);
    expect(css).not.toContain(`[data-hs-trigger="inView"]`);
  });

  it("infinite animations play twice in preview", () => {
    const { doc, section } = docWithSection(0);
    const d = updateNode(doc, section, { animation: anim({ trigger: "load", iterations: 0 }) });
    const css = generateNodeCss(d, { mode: "canvas", animationPreview: { id: section, nonce: 1 } });
    expect(css).toContain(" 2 normal both");
    expect(css).not.toContain("infinite");
  });

  it("preview targets staggered children too", () => {
    const { doc, section } = docWithSection(2);
    const d = updateNode(doc, section, { animation: anim({ trigger: "load", stagger: 90 }) });
    const css = generateNodeCss(d, { mode: "canvas", animationPreview: { id: section, nonce: 3 } });
    expect(css).toContain(`> :nth-child(2)`);
    expect(css).toContain("90ms");
  });
});

describe("sanitizeAnimation", () => {
  it("drops preset none and rejects junk", () => {
    expect(sanitizeAnimation({ preset: "none" })).toBeUndefined();
    expect(sanitizeAnimation(null)).toBeUndefined();
    expect(sanitizeAnimation("fade")).toBeUndefined();
    expect(sanitizeAnimation({})!.preset).toBe("fade");
  });

  it("falls back to safe defaults for invalid enum values", () => {
    const a = sanitizeAnimation({ preset: "fade", trigger: "telepathy", direction: "sideways" })!;
    expect(a.trigger).toBe("inView");
    expect(a.direction).toBe("normal");
  });

  it("clamps numeric ranges to the engine contract", () => {
    const a = sanitizeAnimation({ preset: "fade", duration: 999999, delay: -10, iterations: 500, distance: -5 })!;
    expect(a.duration).toBe(20000);
    expect(a.delay).toBe(0);
    expect(a.iterations).toBe(100);
    expect(a.distance).toBe(0);
  });

  it("keeps valid easings and replaces invalid ones", () => {
    expect(sanitizeAnimation({ preset: "fade", easing: "cubic-bezier(0.22, 1, 0.36, 1)" })!.easing).toBe(
      "cubic-bezier(0.22, 1, 0.36, 1)",
    );
    expect(sanitizeAnimation({ preset: "fade", easing: "ease" })!.easing).toBe("ease");
    expect(sanitizeAnimation({ preset: "fade", easing: "url(evil)" })!.easing).toBe(DEFAULT_ANIMATION.easing);
  });

  it("sorts and caps custom keyframes", () => {
    const a = sanitizeAnimation({
      preset: "custom",
      keyframes: Array.from({ length: 20 }, (_, i) => ({ offset: 100 - i * 5, opacity: 1 })),
    })!;
    expect(a.keyframes).toHaveLength(12);
    const offsets = a.keyframes!.map((k) => k.offset);
    expect(offsets).toEqual([...offsets].sort((x, y) => x - y));
  });

  it("round-trips through a full animation object", () => {
    const original = anim({ preset: "slide-up", trigger: "click", distance: 40, stagger: 80 });
    expect(sanitizeAnimation(original)).toEqual(original);
  });
});