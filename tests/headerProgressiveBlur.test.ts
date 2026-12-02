import fs from "node:fs";
import path from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HeaderBlur } from "@/features/layout/HeaderBlur";

const ROOT = path.resolve(__dirname, "..");

describe("Header progressive blur", () => {
  it("renders all 6 progressive blur bands covering both navbar and credit pills (1.5px..24px)", () => {
    const html = renderToStaticMarkup(React.createElement(HeaderBlur));
    expect(html).toContain('class="header-blur"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain("--b:1.5px;--s:78%;--e:100%");
    expect(html).toContain("--b:3px;--s:66%;--e:88%");
    expect(html).toContain("--b:6px;--s:54%;--e:76%");
    expect(html).toContain("--b:10px;--s:44%;--e:66%");
    expect(html).toContain("--b:16px;--s:34%;--e:56%");
    expect(html).toContain("--b:24px;--s:22%;--e:44%");
  });

  it("keeps progressive backdrop-filter active across a compact two-tier header zone on desktop and mobile", () => {
    const css = fs.readFileSync(path.join(ROOT, "src/index.css"), "utf8");
    expect(css).toContain("--header-h: calc(64px + env(safe-area-inset-top, 0px));");
    // User request (2026-12): the frosted band was too tall on phones. 176px -> 128px
    // (desktop) / 100px (phones), still covering navbar pill (~53px) + credit pill (~90px).
    expect(css).toContain("--header-blur-h: 128px;");
    expect(css).toMatch(/@media \(max-width: 640px\) \{\s*\.header-blur \{\s*--header-blur-h: 100px;/);
    // Phones keep a PROGRESSIVE blur (bands 1, 3, 5) — only every 2nd band is dropped, never all.
    expect(css).toMatch(/\.header-blur > i:nth-child\(2n\) \{\s*display: none;/);
    expect(css).not.toMatch(/@media[^{]*\{\s*\.header-blur > i \{\s*display: none/);
    expect(css).toContain("color-mix(in srgb, var(--background) 78%, transparent) 0%");
    expect(css).toContain("color-mix(in srgb, var(--background) 48%, transparent) 42%");
    // Must never kill progressive blur layers on mobile viewports
    expect(css).not.toMatch(/@media\s*\(max-width:\s*639px\)\s*\{\s*\.header-blur\s*>\s*i/);
  });

  it("lets both Chat and Providers scroll all the way behind TopBar and HeaderBlur without outer main clipping", () => {
    const appSrc = fs.readFileSync(path.join(ROOT, "src/App.tsx"), "utf8");
    const providersSrc = fs.readFileSync(
      path.join(ROOT, "src/features/providers/ProvidersPage.tsx"),
      "utf8",
    );
    expect(appSrc).not.toContain('view === "providers" && "pt-[calc(var(--header-h)');
    expect(providersSrc).toContain("pt-[calc(var(--header-h)+44px)]");
  });
});
