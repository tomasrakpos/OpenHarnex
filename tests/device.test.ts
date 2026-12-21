// Tests for the low-end device gate (device.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function stubNavigator(nav: Record<string, unknown>) {
  vi.stubGlobal("navigator", nav);
}
function stubMatchMedia(reducedMotion: boolean) {
  vi.stubGlobal("window", {
    matchMedia: (query: string) => ({
      matches: query.includes("prefers-reduced-motion") ? reducedMotion : false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
}

async function load() {
  vi.resetModules();
  return import("@/lib/device");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("isLowEndDevice", () => {
  it("flags prefers-reduced-motion", async () => {
    stubMatchMedia(true);
    stubNavigator({ hardwareConcurrency: 8 });
    const { isLowEndDevice } = await load();
    expect(isLowEndDevice()).toBe(true);
  });

  it("flags data-saver connections", async () => {
    stubMatchMedia(false);
    stubNavigator({ hardwareConcurrency: 8, connection: { saveData: true, effectiveType: "4g" } });
    const { isLowEndDevice } = await load();
    expect(isLowEndDevice()).toBe(true);
  });

  it("flags 2g/3g slow connections", async () => {
    stubMatchMedia(false);
    stubNavigator({ hardwareConcurrency: 8, connection: { effectiveType: "3g" } });
    const { isLowEndDevice } = await load();
    expect(isLowEndDevice()).toBe(true);
  });

  it("flags 3 or fewer cores", async () => {
    stubMatchMedia(false);
    stubNavigator({ hardwareConcurrency: 2 });
    const { isLowEndDevice } = await load();
    expect(isLowEndDevice()).toBe(true);
  });

  it("keeps ordinary 4-core desktops on the full experience", async () => {
    stubMatchMedia(false);
    stubNavigator({ hardwareConcurrency: 4, connection: { effectiveType: "4g" } });
    const { isLowEndDevice } = await load();
    expect(isLowEndDevice()).toBe(false);
  });

  it("flags 2GB or less memory (Chromium reports deviceMemory)", async () => {
    stubMatchMedia(false);
    stubNavigator({ hardwareConcurrency: 8, deviceMemory: 2 });
    const { isLowEndDevice } = await load();
    expect(isLowEndDevice()).toBe(true);
  });

  it("keeps strong devices (iPhone/desktop) on the full experience", async () => {
    stubMatchMedia(false);
    stubNavigator({ hardwareConcurrency: 8, connection: { effectiveType: "4g" } });
    const { isLowEndDevice } = await load();
    expect(isLowEndDevice()).toBe(false);
  });

  it("treats missing deviceMemory (iOS Safari) as capable", async () => {
    stubMatchMedia(false);
    stubNavigator({ hardwareConcurrency: 6 });
    const { isLowEndDevice } = await load();
    expect(isLowEndDevice()).toBe(false);
  });
});
