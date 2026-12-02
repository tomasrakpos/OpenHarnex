import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeSearchText, windowMenuItems } from "../src/lib/menuWindow";
import { buildLatestPingIndex, latestPing } from "../src/lib/ping";
import type { PingResult } from "../src/lib/types";

const read = (p: string) => readFileSync(path.resolve(__dirname, "..", p), "utf8");

describe("menuWindow (model picker windowing + search)", () => {
  const items = Array.from({ length: 400 }, (_, i) => ({
    id: `m${i}`,
    label: i === 250 ? "Claude Sonnet 4" : i === 399 ? "GPT-4o mini" : `Model ${i}`,
    checked: i === 320,
  }));
  const hay = items.map((m) => normalizeSearchText(m.label));

  it("renders only the top N (+ the selected row) when there is no query", () => {
    const r = windowMenuItems(items, hay, "", { initialCount: 15, maxResults: 60 }, (m) => m.checked);
    expect(r.rows.length).toBe(16);
    expect(r.rows.slice(0, 15).map((m) => m.id)).toEqual(items.slice(0, 15).map((m) => m.id));
    expect(r.rows[15].id).toBe("m320");
    expect(r.hidden).toBe(384);
    expect(r.searching).toBe(false);
  });

  it("'show more' extends the window", () => {
    const r = windowMenuItems(items, hay, "  ", { initialCount: 15, extra: 40, maxResults: 60 });
    expect(r.rows.length).toBe(55);
  });

  it("searches the whole list (multi-term, case/punctuation-insensitive) and caps rendered rows", () => {
    expect(windowMenuItems(items, hay, "sonnet CLAUDE", { initialCount: 15, maxResults: 60 }).rows.map((m) => m.id)).toEqual(["m250"]);
    expect(windowMenuItems(items, hay, "gpt 4o", { initialCount: 15, maxResults: 60 }).rows.map((m) => m.id)).toEqual(["m399"]);
    const broad = windowMenuItems(items, hay, "model", { initialCount: 15, maxResults: 60 });
    expect(broad.rows.length).toBe(60);
    expect(broad.total).toBe(398);
    expect(broad.hidden).toBe(338);
  });

  it("normalizes Persian/Arabic letter variants", () => {
    expect(normalizeSearchText("مدل رايگان")).toBe(normalizeSearchText("مدل رایگان"));
  });
});

describe("buildLatestPingIndex", () => {
  it("matches latestPing() for providers and models", () => {
    const pings: PingResult[] = [];
    for (let i = 0; i < 300; i += 1) {
      pings.push({
        id: `p${i}`,
        providerId: `prov${i % 3}`,
        modelId: i % 4 === 0 ? undefined : `model${i % 7}`,
        ok: i % 5 !== 0,
        latencyMs: i,
        at: (i * 7919) % 1000,
      } as PingResult);
    }
    const index = buildLatestPingIndex(pings);
    for (let p = 0; p < 3; p += 1) {
      expect(index.get(`prov${p}`)).toBe(latestPing(pings, `prov${p}`));
      for (let m = 0; m < 7; m += 1) {
        expect(index.get(`prov${p}`, `model${m}`)).toBe(latestPing(pings, `prov${p}`, `model${m}`));
      }
    }
  });
});

describe("Chat <-> Providers navigation", () => {
  const app = read("src/App.tsx");

  it("renders exactly ONE top-level view at a time (no hidden second page that could overlap)", () => {
    expect(app).not.toContain("KeepAlivePane");
    expect(app).toMatch(/\{contentView === "chat" \? \(\s*<ChatView \/>\s*\) : \(\s*<React\.Suspense fallback=\{<ProvidersSkeleton \/>\}>\s*<ProvidersPage \/>/);
    expect(read("src/index.css")).not.toContain("oh-pane-hidden");
  });

  it("the navbar animates first and the content view follows (deferred)", () => {
    expect(app).toContain("const contentView = React.useDeferredValue(view);");
  });

  it("only pauses the WebGL backdrop while on Providers instead of destroying it", () => {
    expect(app).toContain("keepBackdropPaused");
    expect(app).toMatch(/if \(keepBackdropPaused\) return undefined;/);
  });

  it("warms the Providers chunk in idle time and shows an in-page skeleton", () => {
    expect(app).toContain("scheduleIdleNavPreload(800)");
    expect(read("src/features/layout/AppNav.tsx")).toContain("onPointerDown={warmProviders}");
  });
});

describe("Header blur is compact and lighter on phones", () => {
  const css = read("src/index.css");
  it("shorter band on all screens and half the backdrop-filter layers on phones", () => {
    expect(css).toContain("--header-blur-h: 128px;");
    expect(css).not.toContain("--header-blur-h: 176px;");
    expect(css).toMatch(/@media \(max-width: 640px\) \{\s*\.header-blur \{\s*--header-blur-h: 100px;\s*\}\s*\.header-blur > i:nth-child\(2n\) \{\s*display: none;/);
  });
});

describe("Model menus are windowed", () => {
  it("composer menu passes a search config; picker dialog no longer lets cmdk filter everything", () => {
    expect(read("src/components/ui/prompt-composer.tsx")).toContain("search={modelSearch}");
    const picker = read("src/features/models/ModelPicker.tsx");
    expect(picker).toContain("<Command shouldFilter={false}");
    expect(picker).toContain("windowMenuItems(");
    expect(picker).not.toContain("useProvidersStore((s) => s.pings);\n  const ping = ");
  });
});

describe("Always-on TopBar animations are frame-capped", () => {
  it("SmokyButton (account button on every page) draws at <= 30fps", () => {
    const src = read("src/components/ui/smoky-button.tsx");
    expect(src).toMatch(/const frameMs = lowEnd \? 1000 \/ 20 : 1000 \/ 30;/);
    expect(src).toMatch(/now - lastDraw >= frameMs - 1/);
  });
  it("provider water tiles boot after the first paint", () => {
    const src = read("src/components/ProviderIcon.tsx");
    expect(src).toContain("const waterReady = useAfterFirstPaint(Boolean(waterColors));");
    expect(src).toMatch(/\{waterReady \? \(\s*<span className="oh-water-in/);
  });
});

describe("Navbar Settings item + Lobby composer", () => {
  it("the navbar bubble moves to Settings while the settings dialog is open, and the chunk is warmed", () => {
    const nav = read("src/features/layout/AppNav.tsx");
    expect(nav).toContain("active={settingsOpen ? SETTINGS_INDEX : view === \"chat\" ? 0 : 1}");
    expect(nav).toContain("const SETTINGS_INDEX = 3;");
    expect(nav).toContain("void loadSettingsDialog().catch(() => undefined);");
    expect(read("src/lib/preload.ts")).toMatch(/const run = \(\) => \{\s*void loadProvidersPage\(\)[^}]*void loadSettingsDialog\(\)/);
  });

  it("the Lobby composer is always open; the in-chat composer keeps hover/focus behaviour", async () => {
    const { shouldExpandComposer } = await import("../src/components/ui/prompt-composer");
    const idle = {
      phase: "idle" as const, streaming: false, hasContent: false, menuOpen: false, slashOpen: false,
      childPopupOpen: false, justSubmitted: false, draggingFiles: false, disabled: false,
      hovered: false, focused: false, touchOpen: false, focusWithinKeyboard: false,
    };
    expect(shouldExpandComposer(idle)).toBe(false);
    expect(shouldExpandComposer({ ...idle, alwaysExpanded: true })).toBe(true);
    expect(read("src/features/chat/EmptyState.tsx")).toMatch(/reserveExpandedHeight\s*alwaysExpanded/);
    expect(read("src/features/chat/ThreadComposer.tsx")).not.toContain("alwaysExpanded");
  });
});
