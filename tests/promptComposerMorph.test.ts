import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import PromptComposer, {
  shouldExpandComposer,
  type ComposerExpansionState,
  type PromptComposerProps,
} from "@/components/ui/prompt-composer";

const BASE_STATE: ComposerExpansionState = {
  phase: "idle",
  streaming: false,
  hasContent: false,
  menuOpen: false,
  slashOpen: false,
  childPopupOpen: false,
  justSubmitted: false,
  draggingFiles: false,
  disabled: false,
  hovered: false,
  focused: false,
  touchOpen: false,
  focusWithinKeyboard: false,
};

function renderHtml(props: Partial<PromptComposerProps> = {}): string {
  return renderToStaticMarkup(
    React.createElement(
      TooltipProvider,
      null,
      React.createElement(PromptComposer, {
        models: [{ id: "demo:chat", label: "Demo Model" }],
        leadingActions: React.createElement("button", { type: "button" }, "Mic"),
        trailingActions: React.createElement("button", { type: "button" }, "Auto"),
        modelLeading: React.createElement("button", { type: "button" }, "Medium"),
        stageOverlay: React.createElement("div", { className: "pix-mascot" }),
        reserveExpandedHeight: true,
        ...props,
      }),
    ),
  );
}

describe("PromptComposer open/close morph animation", () => {
  it("renders closed by default with compact pill radius and only attach, input, and send visible", () => {
    const html = renderHtml();

    expect(html).toContain('class="ppc-stage"');
    expect(html).toContain('data-expanded="false"');
    expect(html).toContain('data-reserve-height="true"');
    expect(html).toContain('class="ppc-stage-overlay"');
    expect(html).toContain('class="ppc-attach-motion"');
    expect(html).toContain('class="ppc-input"');
    expect(html).toContain('class="ppc-send"');
    expect(html).toContain('class="ppc-extra ppc-extra-leading" data-expanded="false" aria-hidden="true"');
    expect(html).toContain('class="ppc-extra ppc-extra-start" data-expanded="false" aria-hidden="true"');
    expect(html).toContain('class="ppc-extra ppc-extra-end" data-expanded="false" aria-hidden="true"');
    expect(html).toMatch(/grid-template-areas:(&quot;|")start input end(&quot;|")/);
  });

  it("renders expanded when prompt text, attachments, or streaming are active and reveals inner controls", () => {
    const withText = renderHtml({ value: "Build a shader demo" });
    expect(withText).toContain('class="ppc-stage" data-expanded="true"');
    expect(withText).toContain('class="ppc-extra ppc-extra-start" data-expanded="true"');
    expect(withText).toContain('class="ppc-extra ppc-extra-end" data-expanded="true"');
    expect(withText).not.toContain('aria-hidden="true">Mic');

    const withAttachment = renderHtml({
      attachments: [{ id: "f1", name: "spec.pdf" }],
    });
    expect(withAttachment).toContain('data-expanded="true"');
    expect(withAttachment).toContain('data-has-files="true"');

    const whileStreaming = renderHtml({ streaming: true });
    expect(whileStreaming).toContain('data-expanded="true"');
    expect(whileStreaming).toContain('data-mode="stop"');
  });

  it("evaluates hover, finger tap, focus, portaled menus, and disabled states accurately", () => {
    expect(shouldExpandComposer(BASE_STATE)).toBe(false);

    // Mouse hover opens and mouse leave closes
    expect(shouldExpandComposer({ ...BASE_STATE, hovered: true })).toBe(true);

    // Finger tap / input focus / keyboard focus open
    expect(shouldExpandComposer({ ...BASE_STATE, touchOpen: true })).toBe(true);
    expect(shouldExpandComposer({ ...BASE_STATE, focused: true })).toBe(true);
    expect(shouldExpandComposer({ ...BASE_STATE, focusWithinKeyboard: true })).toBe(true);

    // Portaled dropdown menus (SkillPicker / IntelligencePicker / Model MorphMenu) keep it open
    expect(shouldExpandComposer({ ...BASE_STATE, childPopupOpen: true })).toBe(true);
    expect(shouldExpandComposer({ ...BASE_STATE, menuOpen: true })).toBe(true);
    expect(shouldExpandComposer({ ...BASE_STATE, slashOpen: true })).toBe(true);

    // Disabled composer ignores hover/tap/focus unless content or streaming is present
    expect(
      shouldExpandComposer({
        ...BASE_STATE,
        disabled: true,
        hovered: true,
        touchOpen: true,
        focused: true,
      }),
    ).toBe(false);
    expect(
      shouldExpandComposer({
        ...BASE_STATE,
        disabled: true,
        hasContent: true,
      }),
    ).toBe(true);
  });

  it("prevents FLIP close-frame jump/stretch on PixelMascot and toolbar selector pills", () => {
    const html = renderHtml({ showPlatforms: true });

    // Non-zero 48x32 bounds on .ppc-stage-overlay so Framer Motion inverse-scales PixelMascot on collapse
    expect(html).toMatch(/\.ppc-stage-overlay\{[\s\S]*?width:48px;\s*height:32px;/);
    expect(html).toMatch(/\.ppc-stage-overlay\s*(&gt;|>)\s*\.pix-mascot\{[\s\S]*?position:relative;\s*left:0;\s*bottom:auto;\s*width:100%;/);

    // Layout-projected .ppc-extra with max-content collapsed width + inner .ppc-extra-inner opacity/blur wrapper
    expect(html).toMatch(/\.ppc-extra\[data-expanded=(&quot;|")false(&quot;|")\]\{[\s\S]*?position:absolute;\s*width:max-content;/);
    expect(html).toContain('class="ppc-extra-inner"');
    expect(html).toContain('class="ppc-chips"');
  });
});
