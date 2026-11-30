import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  GLOW_TO_COVER_DELAY_MS,
  WHITE_COVER_FADE_MS,
  WHITE_COVER_HOLD_MS,
} from "@/components/ui/smoke-login";

const ROOT = path.resolve(__dirname, "..");

describe("Google sign-in 3D glow whiteout -> white cover -> delayed sign-up/sign-in", () => {
  it("surges Logo3D HDR glass radiance, bloom, and scene whiteout when glowSurge is active", () => {
    const logoSrc = fs.readFileSync(path.join(ROOT, "src/components/Logo3D.tsx"), "utf8");
    expect(logoSrc).toContain("glowSurge?: boolean;");
    expect(logoSrc).toContain("paused?: boolean;");
    expect(logoSrc).toContain("uniform float uSurge;");
    expect(logoSrc).toContain("float surgeHdr = uSurge * uSurge * 28.0 + uSurge * 2.8;");
    expect(logoSrc).toContain("state.scene.background.lerpColors(baseBg, whiteBg, whiteWash);");
    expect(logoSrc).toContain("frameloop={paused ? 'never' : 'always'}");
  });

  it("expands the 3D logo glow bloom, settles the solid white cover, holds for ~2.2s, and then signs up / signs in", () => {
    const smokeSrc = fs.readFileSync(
      path.join(ROOT, "src/components/ui/smoke-login.tsx"),
      "utf8",
    );
    expect(GLOW_TO_COVER_DELAY_MS).toBeGreaterThanOrEqual(900);
    expect(WHITE_COVER_FADE_MS).toBeGreaterThanOrEqual(450);
    expect(WHITE_COVER_HOLD_MS).toBeGreaterThanOrEqual(1800);
    expect(smokeSrc).toContain('data-slot="logo-glow-bloom"');
    expect(smokeSrc).toContain('data-slot="google-auth-white-cover"');
    expect(smokeSrc).toContain("fixed inset-0 z-30 bg-white");
    expect(smokeSrc).toContain("GLOW_TO_COVER_DELAY_MS + WHITE_COVER_FADE_MS + WHITE_COVER_HOLD_MS");
    expect(smokeSrc).toContain("await onGoogleSignIn();");
  });

  it("completes dev/preview sign-in on signInWithGoogle and smoothly dissolves the white veil into the signed-in app", () => {
    const authSrc = fs.readFileSync(path.join(ROOT, "src/stores/auth.ts"), "utf8");
    expect(authSrc).toContain("if (canUseDevInstantAuth()) {");
    expect(authSrc).not.toContain('get("devAuth")');

    const appSrc = fs.readFileSync(path.join(ROOT, "src/App.tsx"), "utf8");
    expect(appSrc).toContain('data-slot="auth-back-button"');
    expect(appSrc).toContain("fixed start-3 top-3 z-40");
    expect(appSrc).toContain('data-slot="post-auth-white-veil"');
    expect(appSrc).toContain('setPostAuthVeil("solid")');
  });
});
