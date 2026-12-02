import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { backing, hexToRgb, runs, typeStep } from "@/components/ui/halftone-flow-hero";
import { shouldDrainCreditsForStream } from "@/features/layout/CreditJellyGauge";
import { SERVER_PROVIDER_ID } from "@/stores/catalog";
import { isCreditSiteProvider } from "@/stores/chats";

const ROOT = path.resolve(__dirname, "..");

describe("BYOK vs Admin Panel credit drain guard", () => {
  it("never drains credits during user-added BYOK provider streams", () => {
    expect(shouldDrainCreditsForStream({ consumesCredits: false }, 5)).toBe(false);
    expect(shouldDrainCreditsForStream({ consumesCredits: undefined }, 5)).toBe(false);
    expect(shouldDrainCreditsForStream(null, 5)).toBe(false);
  });

  it("drains credits ONLY when streaming an admin-panel site model or admin public router", () => {
    expect(shouldDrainCreditsForStream({ consumesCredits: true }, 5)).toBe(true);
    expect(shouldDrainCreditsForStream({ consumesCredits: true }, 1)).toBe(true);
    expect(shouldDrainCreditsForStream({ consumesCredits: true }, 0)).toBe(false);
  });

  it("classifies site providers strictly vs BYOK user providers", () => {
    expect(isCreditSiteProvider(SERVER_PROVIDER_ID)).toBe(true);
    expect(isCreditSiteProvider("prov_user_openrouter")).toBe(false);
    expect(isCreditSiteProvider("prov_user_openai")).toBe(false);
    expect(isCreditSiteProvider("router")).toBe(false);
  });

  it("sets consumesCredits across all 4 streaming branches in src/stores/chats.ts", () => {
    const chatsSrc = fs
      .readFileSync(path.join(ROOT, "src/stores/chats.ts"), "utf8")
      // Normalise CRLF so the multi-line assertions below work on Windows too.
      .replace(/\r\n/g, "\n");
    // 1) SERVER_PROVIDER_ID & DEMO_PROVIDER_ID -> consumesCredits: true
    const trueMatches = chatsSrc.match(/consumesCredits:\s*true/g) ?? [];
    expect(trueMatches.length).toBe(2);
    // 2) Router branch -> strictly public site-billed admin routers
    expect(chatsSrc).toContain(
      'const routerConsumesCredits =\n        router.billingSource === "site" && router.ownerScope === "public";',
    );
    expect(chatsSrc).toContain("consumesCredits: routerConsumesCredits");
    // 3) Direct / BYOK branch -> false for all user providers (true only for devAdminMeta)
    expect(chatsSrc).toContain("consumesCredits: Boolean(devAdminMeta)");
  });
});

describe("Lobby-only background halo & performance optimizations", () => {
  it("scopes warp-backdrop strictly to Lobby with accent-synced WebGL1 Plasma shader, fades to opacity-0 on chat entry/route/submit, and unmounts", () => {
    const appSrc = fs.readFileSync(path.join(ROOT, "src/App.tsx"), "utf8");
    // The content view is deferred one render behind the navbar (no remount freeze).
    expect(appSrc).toContain('const isLobby = contentView === "chat" && !inConversation && !showLogin;');
    expect(appSrc).toContain("activeThread(messages, activeChat).length > 0");
    expect(appSrc).toContain("hasActiveChatMessages");
    expect(appSrc).toContain("Boolean(routeChatId)");
    expect(appSrc).toContain("lobbySubmitting");
    expect(appSrc).toContain("settings.showBackground && backdropMounted");
    expect(appSrc).toContain('backdropVisible ? "opacity-100" : "opacity-0"');
    expect(appSrc).toContain("<PlasmaShaderBackground");
    expect(appSrc).toContain("active={isLobby && introDone}");
    // Eliminates old HalftoneFlowHero & 6-layer HeaderBlur over the Lobby halo
    expect(appSrc).not.toContain("<HalftoneFlowHero");
    expect(appSrc).toContain("{!isLobby ? <HeaderBlur /> : null}");
    // Old residual chat halo opacity must be completely gone
    expect(appSrc).not.toContain("opacity-[0.12]");
    expect(appSrc).not.toContain("dark:opacity-[0.08]");

    // TopBar LiquidNavbar sleeps at 0 FPS when settled instead of spinning WebGL forever
    const navSrc = fs.readFileSync(
      path.join(ROOT, "src/components/ui/liquid-glass-navbar.tsx"),
      "utf8",
    );
    expect(navSrc).toContain("if (s.visible && busy) s.raf = requestAnimationFrame(tick);");
  });

  it("keeps HalftoneFlowHero WebGL loop ultra-lightweight (20 FPS bg cap, 960x540 pixel budget, 3-octave FRAG_BG, typing pause, low-power GPU)", () => {
    const heroSrc = fs.readFileSync(
      path.join(ROOT, "src/components/ui/halftone-flow-hero.tsx"),
      "utf8",
    );
    expect(heroSrc).toContain("precision mediump float;");
    expect(heroSrc).toContain('powerPreference: "low-power"');
    expect(heroSrc).toContain("const FRAG_BG =");
    expect(heroSrc).toContain("for(int i=1;i<4;i++)");
    expect(heroSrc).toContain("const FRAME_INTERVAL_MS = isBgOnly ? 1000 / 20 : 1000 / 30");
    expect(heroSrc).toContain("const MAX_BG_PIXELS = 960 * 540");
    expect(heroSrc).toContain("!isBgOnly && typeof MutationObserver !== \"undefined\"");
    expect(heroSrc).toContain("onUserInput");
    // Single flow(cs,uTime) evaluation per fragment (no second flow(p,uTime) call)
    expect(heroSrc).toContain("float baseFlow=flow(cs,uTime);");
    expect(heroSrc).not.toContain("flow(p,uTime)");

    // Exported pure helpers remain intact
    expect(hexToRgb("#ff8000")).toEqual([1, 128 / 255, 0]);
    expect(backing(100, 2)).toBe(200);
    expect(runs("Hello *world*")).toEqual([
      { text: "Hello ", em: false },
      { text: "world", em: true },
    ]);
    expect(typeStep("abc", 0, false)).toEqual({
      shown: 1,
      deleting: false,
      wait: 38,
      next: false,
    });
  });
});
