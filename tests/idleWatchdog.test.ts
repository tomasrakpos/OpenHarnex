import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createIdleWatchdog } from "../src/lib/idleWatchdog";

function fakeDocument() {
  const listeners = new Set<() => void>();
  const doc = {
    visibilityState: "visible",
    addEventListener: (_: "visibilitychange", l: () => void) => void listeners.add(l),
    removeEventListener: (_: "visibilitychange", l: () => void) => void listeners.delete(l),
    setVisibility(state: "visible" | "hidden") {
      doc.visibilityState = state;
      listeners.forEach((l) => l());
    },
    listenerCount: () => listeners.size,
  };
  return doc;
}

describe("idle watchdog", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("fires after the stream has been silent for the full period", () => {
    const fired = vi.fn();
    const dog = createIdleWatchdog(90_000, fired, fakeDocument());
    vi.advanceTimersByTime(89_000);
    expect(fired).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2_000);
    expect(fired).toHaveBeenCalledTimes(1);
    dog.stop();
  });

  it("every chunk pushes the deadline back", () => {
    const fired = vi.fn();
    const dog = createIdleWatchdog(90_000, fired, fakeDocument());
    for (let i = 0; i < 5; i += 1) {
      vi.advanceTimersByTime(60_000);
      dog.reset();
    }
    expect(fired).not.toHaveBeenCalled();
    vi.advanceTimersByTime(91_000);
    expect(fired).toHaveBeenCalledTimes(1);
  });

  it("does not count the time the page spent in the background", () => {
    const fired = vi.fn();
    const doc = fakeDocument();
    createIdleWatchdog(90_000, fired, doc);
    vi.advanceTimersByTime(30_000);
    doc.setVisibility("hidden");
    vi.advanceTimersByTime(10 * 60_000); // ten minutes in another app
    expect(fired).not.toHaveBeenCalled();
    doc.setVisibility("visible");
    vi.advanceTimersByTime(20_000); // back: the connection gets a moment to deliver what it buffered
    expect(fired).not.toHaveBeenCalled();
  });

  it("after a long absence a connection the phone killed silently is declared dead within ~25 s, not 90", () => {
    const fired = vi.fn();
    const doc = fakeDocument();
    createIdleWatchdog(90_000, fired, doc);
    doc.setVisibility("hidden");
    vi.advanceTimersByTime(3 * 60_000);
    doc.setVisibility("visible");
    vi.advanceTimersByTime(24_000);
    expect(fired).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2_000);
    expect(fired).toHaveBeenCalledTimes(1);
  });

  it("data arriving after the return keeps the stream alive (the connection was fine)", () => {
    const fired = vi.fn();
    const doc = fakeDocument();
    const dog = createIdleWatchdog(90_000, fired, doc);
    doc.setVisibility("hidden");
    vi.advanceTimersByTime(3 * 60_000);
    doc.setVisibility("visible");
    vi.advanceTimersByTime(2_000);
    dog.reset(); // the buffered text arrives
    vi.advanceTimersByTime(80_000);
    expect(fired).not.toHaveBeenCalled();
  });

  it("a glance away (a few seconds) keeps the full period", () => {
    const fired = vi.fn();
    const doc = fakeDocument();
    createIdleWatchdog(90_000, fired, doc);
    doc.setVisibility("hidden");
    vi.advanceTimersByTime(2_000);
    doc.setVisibility("visible");
    vi.advanceTimersByTime(85_000);
    expect(fired).not.toHaveBeenCalled();
    vi.advanceTimersByTime(6_000);
    expect(fired).toHaveBeenCalledTimes(1);
  });

  it("stop() cancels it and removes the listener", () => {
    const fired = vi.fn();
    const doc = fakeDocument();
    const dog = createIdleWatchdog(1_000, fired, doc);
    expect(doc.listenerCount()).toBe(1);
    dog.stop();
    vi.advanceTimersByTime(10_000);
    expect(fired).not.toHaveBeenCalled();
    expect(doc.listenerCount()).toBe(0);
  });

  it("works without a document (workers, tests)", () => {
    const fired = vi.fn();
    createIdleWatchdog(1_000, fired, undefined);
    vi.advanceTimersByTime(1_100);
    expect(fired).toHaveBeenCalledTimes(1);
  });
});

import { readFileSync } from "node:fs";
import path from "node:path";
import { STREAM_IDLE_MS } from "../src/lib/idleWatchdog";

describe("the silence limit of a stream", () => {
  it("lets a model that thinks quietly take a couple of minutes (aborting it would only waste what the provider bills anyway)", () => {
    expect(STREAM_IDLE_MS).toBeGreaterThanOrEqual(120_000);
  });
  it("both stream clients use the one shared limit", () => {
    for (const file of ["src/lib/serverChat.ts", "src/lib/chatClient.ts"]) {
      const source = readFileSync(path.resolve(__dirname, "..", file), "utf8");
      expect(source, file).toContain("createIdleWatchdog(STREAM_IDLE_MS");
      expect(source, file).not.toMatch(/createIdleWatchdog\(\s*90_000/);
    }
  });
});
