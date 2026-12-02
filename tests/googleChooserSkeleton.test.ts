import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decidePreviewMockAuth, isPreviewHostname } from "../src/lib/previewMockAuth";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("Google account-chooser skeleton on the white cover", () => {
  const smoke = read("src/components/ui/smoke-login.tsx");
  const app = read("src/App.tsx");

  it("renders the chooser skeleton inside the white cover only while covering/covered", () => {
    expect(smoke).toContain('data-slot="google-account-chooser-skeleton"');
    expect(smoke).toContain("{showWhiteCover ? <GoogleAccountChooserSkeleton");
    expect(smoke).toContain('data-slot="google-chooser-skeleton-row"');
    expect(smoke).toMatch(/GOOGLE_CHOOSER_SKELETON_ROWS = 8;/);
  });

  it("fades the Back button out with the glow and shows an X that acts as Back", () => {
    expect(app).toContain('data-slot="auth-back-button"');
    expect(app).toContain("pointer-events-none scale-110 opacity-0 blur-[6px] brightness-[2.5] duration-[1080ms]");
    expect(app).toContain('data-slot="auth-close-button"');
    const close = app.slice(app.indexOf('data-slot="auth-close-button"'));
    expect(close.slice(0, 200)).toContain("onClick={handleAuthBack}");
    expect(app).toContain('aria-label={t("common.close")}');
  });

  it("has shimmer styles that respect reduced motion", () => {
    const css = read("src/index.css");
    expect(css).toContain("@keyframes hx-gskel-shimmer");
    expect(css).toMatch(/prefers-reduced-motion: reduce\)\s*\{\s*\.hx-gskel/);
  });
});

describe("preview-only mock sign-in gate", () => {
  it("recognises only our preview hosts", () => {
    expect(isPreviewHostname("localhost")).toBe(true);
    expect(isPreviewHostname("127.0.0.1")).toBe(true);
    expect(isPreviewHostname("4173-abc123.e2b.app")).toBe(true);
    expect(isPreviewHostname("openharnex.pages.dev")).toBe(false);
    expect(isPreviewHostname("openharneks.pages.dev")).toBe(false);
    expect(isPreviewHostname("evil-e2b.app.example.com")).toBe(false);
    expect(isPreviewHostname("")).toBe(false);
  });

  it("is on in dev, and in production builds only with the flag AND a preview host", () => {
    expect(decidePreviewMockAuth({ dev: true, flag: false, hostname: "openharnex.pages.dev" })).toBe(true);
    expect(decidePreviewMockAuth({ dev: false, flag: false, hostname: "localhost" })).toBe(false);
    expect(decidePreviewMockAuth({ dev: false, flag: true, hostname: "openharnex.pages.dev" })).toBe(false);
    expect(decidePreviewMockAuth({ dev: false, flag: true, hostname: "4173-x.e2b.app" })).toBe(true);
    expect(decidePreviewMockAuth({ dev: false, flag: true, hostname: null })).toBe(false);
  });

  it("still requires Supabase to be unconfigured and the prod build script stays flag-free", () => {
    const auth = read("src/stores/auth.ts");
    expect(auth).toContain("return previewMockAuthAllowed() && !supabaseConfigured();");
    expect(auth).not.toContain('function writeDevAccount(snapshot: DevAccountSnapshot | null): void {\n  if (!import.meta.env.DEV) return;');
    const pkg = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
    expect(pkg.scripts.build).not.toContain("VITE_PREVIEW_MOCK_AUTH");
    expect(pkg.scripts["build:preview"]).toContain("VITE_PREVIEW_MOCK_AUTH=1");
  });
});
