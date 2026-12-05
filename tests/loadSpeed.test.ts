import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runIdleQueue, type IdleWindow } from "../src/lib/preload";

const read = (p: string) => readFileSync(path.resolve(__dirname, "..", p), "utf8");

/**
 * A fake window whose idle callbacks only run when the test says so, one slice
 * at a time, like a busy page that gets a gap now and then.
 */
function fakeIdleWindow() {
  const pending = new Map<number, () => void>();
  let next = 1;
  const win = {
    requestIdleCallback: (cb: () => void) => {
      const id = next++;
      pending.set(id, cb);
      return id;
    },
    cancelIdleCallback: (id: number) => {
      pending.delete(id);
    },
  } as unknown as IdleWindow;
  const runSlice = async () => {
    const [id, cb] = [...pending.entries()][0] ?? [];
    if (id === undefined || !cb) return false;
    pending.delete(id);
    cb();
    await Promise.resolve();
    return true;
  };
  return { win, runSlice, pendingCount: () => pending.size };
}

describe("idle warm-up queue", () => {
  afterEach(() => vi.restoreAllMocks());

  it("starts exactly one stage per idle slice, in order", async () => {
    const { win, runSlice, pendingCount } = fakeIdleWindow();
    const calls: string[] = [];
    runIdleQueue(win, [() => calls.push("a"), () => calls.push("b"), () => calls.push("c")]);

    expect(calls).toEqual([]);
    await runSlice();
    expect(calls).toEqual(["a"]);
    await runSlice();
    expect(calls).toEqual(["a", "b"]);
    await runSlice();
    expect(calls).toEqual(["a", "b", "c"]);
    expect(pendingCount()).toBe(0);
  });

  it("does not wait for a slow download before scheduling the next stage", async () => {
    const { win, runSlice } = fakeIdleWindow();
    const calls: string[] = [];
    const never = new Promise<void>(() => undefined);
    runIdleQueue(win, [
      () => {
        calls.push("slow");
        return never;
      },
      () => calls.push("next"),
    ]);
    await runSlice();
    await runSlice();
    expect(calls).toEqual(["slow", "next"]);
  });

  it("keeps going when a stage throws or rejects (no WebGL, offline, 404 chunk)", async () => {
    const { win, runSlice } = fakeIdleWindow();
    const calls: string[] = [];
    runIdleQueue(win, [
      () => {
        calls.push("throws");
        throw new Error("no WebGL");
      },
      () => {
        calls.push("rejects");
        return Promise.reject(new Error("chunk 404"));
      },
      () => calls.push("still runs"),
    ]);
    await runSlice();
    await runSlice();
    await runSlice();
    expect(calls).toEqual(["throws", "rejects", "still runs"]);
  });

  it("cancel() stops everything that has not started yet", async () => {
    const { win, runSlice, pendingCount } = fakeIdleWindow();
    const calls: string[] = [];
    const cancel = runIdleQueue(win, [() => calls.push("a"), () => calls.push("b")]);
    await runSlice();
    cancel();
    expect(pendingCount()).toBe(0);
    expect(await runSlice()).toBe(false);
    expect(calls).toEqual(["a"]);
  });

  it("asks the browser for a deadline so a busy page cannot stall the queue", () => {
    const requestIdleCallback = vi.fn(() => 1);
    const win = { requestIdleCallback, cancelIdleCallback: vi.fn() } as unknown as IdleWindow;
    runIdleQueue(win, [() => undefined]);
    expect(requestIdleCallback).toHaveBeenCalledWith(expect.any(Function), { timeout: 700 });
  });
});

describe("what the first visit and the first taps wait for", () => {
  it("2D canvases that get read back are CPU-backed (a GPU-backed toDataURL stalled the first visit for ~1s)", () => {
    for (const file of [
      "src/components/ui/apple-tahoe-liquid-glass-button.tsx",
      "src/components/ui/liquid-glass-panel.tsx",
    ]) {
      const src = read(file);
      expect(src, file).toContain("willReadFrequently: true");
      expect(src, file).not.toMatch(/getContext\(\s*["']2d["']\s*\)/);
    }
  });

  it("the shared water engine skips MSAA (pixel-identical on its flat quads) and can be warmed", () => {
    const src = read("src/components/ui/water-ripple-image.tsx");
    expect(src).toMatch(/antialias:\s*false/);
    expect(src).toContain("export function warmWaterEngine");
  });

  it("warms the surfaces behind the main taps, GL context last, sign-in only for guests", () => {
    const src = read("src/lib/preload.ts");
    const stages = src.slice(src.indexOf("const SECONDARY_STAGES"), src.indexOf("export function runIdleQueue"));
    const order = ["loadProviderWizard", "loadSearchDialog", "loadModelPicker", "loadAuthPanel", "loadCommandPalette", "warmSignInForGuests", "warmWaterEngine"];
    let at = -1;
    for (const name of order) {
      const i = stages.indexOf(name, at + 1);
      expect(i, `${name} must come after the previous stage`).toBeGreaterThan(at);
      at = i;
    }
    const guestStage = src.slice(src.indexOf("async function warmSignInForGuests"));
    expect(guestStage.slice(0, 500)).toMatch(/useAuthStore\.getState\(\)\.signedIn\) return/);
  });

  it("Add provider is ready before it is tapped: on the Providers page, the empty chat and the card buttons", () => {
    expect(read("src/features/providers/ProvidersPage.tsx")).toMatch(/React\.useEffect\(\(\) => \{\s*warmWizard\(\);/);
    const empty = read("src/features/chat/EmptyState.tsx");
    expect(empty).toMatch(/onPointerEnter=\{\(\) => void loadProviderWizard\(\)/);
  });

  it("the Sign in buttons start fetching the sign-in screen on hover, press and focus", () => {
    for (const file of ["src/features/layout/CreditJellyGauge.tsx", "src/features/chat/EmptyState.tsx"]) {
      const src = read(file);
      expect(src, file).toContain("onPointerEnter={warmSignIn}");
      expect(src, file).toContain("onPointerDown={warmSignIn}");
      expect(src, file).toContain("onFocus={warmSignIn}");
    }
  });

  it("the first screen's intro chunk and mark image are requested with the entry, not after it runs", () => {
    const vite = read("vite.config.ts");
    expect(vite).toContain("features");
    expect(vite).toMatch(/GlassIntro\\\.tsx/);
    expect(vite).toContain('rel: "modulepreload"');
    expect(vite).toContain("/brand/openharnex-mark.webp");
    expect(read("src/main.tsx")).toMatch(/await Promise\.race\(\[\s*loadGlassIntro\(\)/);
    const app = read("src/App.tsx");
    expect(app).toContain("function IntroGate(");
    expect(app).not.toContain("React.lazy(loadGlassIntro)");
  });

  it("static assets are cached for a year on Vercel too (not only on hosts that read public/_headers)", () => {
    const vercel = JSON.parse(read("vercel.json")) as { headers?: Array<{ source: string; headers: Array<{ key: string; value: string }> }> };
    const assets = vercel.headers?.find((h) => h.source === "/assets/(.*)");
    expect(assets?.headers).toContainEqual({ key: "Cache-Control", value: "public, max-age=31536000, immutable" });
  });
});

describe("a missing WebGL never takes the sign-in screen down", () => {
  it("the 3D logo sits inside a SoftBoundary, so only the decoration is dropped", () => {
    const src = read("src/components/ui/smoke-login.tsx");
    const open = src.indexOf("<SoftBoundary");
    const logo = src.indexOf("<LazyLogo3D");
    const close = src.indexOf("</SoftBoundary>");
    expect(open).toBeGreaterThan(-1);
    expect(logo).toBeGreaterThan(open);
    expect(close).toBeGreaterThan(logo);
  });
});
