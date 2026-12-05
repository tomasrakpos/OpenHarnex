import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(path.resolve(__dirname, "..", p), "utf8");

/** The rule block of a selector in index.css, up to its closing brace. */
function block(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start, `${selector} must exist in index.css`).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf("\n}", start));
}

describe("nothing in the UI looks like a stock generated template", () => {
  const css = read("src/index.css");

  it("the Studio AI box rim and bloom use the site's accent, not a hard-coded rainbow", () => {
    for (const selector of [".hx-ai-rim::before,\n.hx-ai-rim::after", ".hx-ai-bloom"]) {
      const rule = block(css, selector);
      // Only the colour of the gradient matters here (the #000 in the band mask is not a brand colour).
      const gradient = rule.slice(rule.indexOf("background:"), rule.indexOf(";", rule.indexOf("background:")));
      expect(gradient, selector).toContain("var(--accent-from)");
      expect(gradient, selector).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    }
  });

  it("the lobby headline is not preceded by a badge pill that repeats the subtitle", () => {
    const src = read("src/features/chat/EmptyState.tsx");
    const hero = src.slice(src.indexOf('className="chat-dock-hero flex'), src.indexOf("<h1"));
    expect(hero).not.toContain('t("app.tagline")');
    expect(hero).not.toMatch(/rounded-full[^>]*backdrop-blur/);
  });

  it("no sparkle / wand icons anywhere in the app", () => {
    const files = [
      "src/features/studio/shell/ContextMenu.tsx",
      "src/features/studio/shell/BottomDock.tsx",
      "src/features/studio/shell/ViewportBar.tsx",
      "src/features/chat/EmptyState.tsx",
      "src/components/ui/prompt-composer.tsx",
      "src/features/layout/CornerMenu.tsx",
    ];
    for (const file of files) expect(read(file), file).not.toMatch(/\b(Sparkles?|WandSparkles|Wand2?|Stars)\b/);
  });
});

describe("plain copy", () => {
  const main = read("src/lib/i18n.ts");
  const studio = read("src/features/studio/i18n.ts");

  it("has no filler like \"already ready\", \"never guessed\" or \"right in this browser\"", () => {
    for (const phrase of ["already ready", "Never guessed", "curated registry", "saved right in this browser", "Everything stays editable"]) {
      expect(main, phrase).not.toContain(phrase);
    }
    expect(studio).not.toContain("never triggers site hover");
  });

  it("the empty Providers state says what to do in one plain sentence each", () => {
    expect(main).toContain("The built-in models work without any setup.");
  });
});
