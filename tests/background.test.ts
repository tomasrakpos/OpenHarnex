/**
 * Background-task plumbing. Edge runtimes cancel un-awaited work when the
 * handler returns, so best-effort database writes must be handed to the
 * platform's waitUntil (Cloudflare context / Vercel request context).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cloudflareContext,
  flushBackground,
  pendingBackgroundCount,
  platformWaitUntil,
  runInBackground,
} from "../functions/api/_lib/background";

afterEach(() => {
  vi.restoreAllMocks();
  delete (globalThis as Record<symbol, unknown>)[Symbol.for("@vercel/request-context")];
});

describe("runInBackground", () => {
  it("hands the task to the platform waitUntil", async () => {
    const tasks: Promise<unknown>[] = [];
    const ctx = { waitUntil: (task: Promise<unknown>) => void tasks.push(task) };
    let ran = false;
    runInBackground(ctx, Promise.resolve().then(() => { ran = true; }));
    expect(tasks).toHaveLength(1);
    expect(pendingBackgroundCount()).toBe(0);
    await Promise.all(tasks);
    expect(ran).toBe(true);
  });

  it("keeps the task alive without a platform hook and flushes it on demand", async () => {
    let ran = false;
    runInBackground(undefined, new Promise<void>((resolve) => setTimeout(() => { ran = true; resolve(); }, 15)));
    expect(pendingBackgroundCount()).toBe(1);
    await flushBackground();
    expect(ran).toBe(true);
    expect(pendingBackgroundCount()).toBe(0);
  });

  it("swallows and logs failures instead of rejecting", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const tasks: Promise<unknown>[] = [];
    runInBackground({ waitUntil: (task) => void tasks.push(task) }, Promise.reject(new Error("db down")));
    await expect(Promise.all(tasks)).resolves.toBeDefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("db down"));
  });

  it("falls back to the pending set when waitUntil throws", async () => {
    const ctx = {
      waitUntil: () => {
        throw new Error("context already settled");
      },
    };
    let ran = false;
    runInBackground(ctx, Promise.resolve().then(() => { ran = true; }));
    expect(pendingBackgroundCount()).toBe(1);
    await flushBackground();
    expect(ran).toBe(true);
  });

  it("flushBackground resolves immediately when nothing is pending", async () => {
    await expect(flushBackground(5)).resolves.toBeUndefined();
  });
});

describe("cloudflareContext", () => {
  it("binds waitUntil to the event context", async () => {
    const context = {
      seen: [] as Promise<unknown>[],
      waitUntil(this: { seen: Promise<unknown>[] }, task: Promise<unknown>) {
        this.seen.push(task);
      },
    };
    const ctx = cloudflareContext(context);
    runInBackground(ctx, Promise.resolve("ok"));
    expect(context.seen).toHaveLength(1);
    await expect(context.seen[0]).resolves.toBe("ok");
  });

  it("returns an empty context when the platform has no waitUntil", () => {
    expect(cloudflareContext({})).toEqual({});
  });
});

describe("platformWaitUntil", () => {
  it("is undefined outside Vercel Edge", () => {
    expect(platformWaitUntil()).toBeUndefined();
  });

  it("resolves Vercel's request-context symbol", async () => {
    const seen: Promise<unknown>[] = [];
    (globalThis as Record<symbol, unknown>)[Symbol.for("@vercel/request-context")] = {
      get: () => ({ waitUntil: (task: Promise<unknown>) => void seen.push(task) }),
    };
    const waitUntil = platformWaitUntil();
    expect(typeof waitUntil).toBe("function");
    runInBackground({ waitUntil }, Promise.resolve(1));
    expect(seen).toHaveLength(1);
  });

  it("survives a malformed request context", () => {
    (globalThis as Record<symbol, unknown>)[Symbol.for("@vercel/request-context")] = {
      get: () => {
        throw new Error("no context");
      },
    };
    expect(platformWaitUntil()).toBeUndefined();
  });
});
