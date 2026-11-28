// Tests for the accidental-refresh guard (beforeunload sync).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isBeforeUnloadGuardActive,
  syncBeforeUnloadGuard,
} from "@/lib/streamGuard";

type Handler = (event: { preventDefault: () => void; returnValue: string }) => void;

let handlers: Map<string, Handler>;

function installWindow() {
  handlers = new Map<string, Handler>();
  vi.stubGlobal("window", {
    addEventListener: (name: string, handler: Handler) => void handlers.set(name, handler),
    removeEventListener: (name: string) => void handlers.delete(name),
  });
}

beforeEach(() => {
  installWindow();
});

afterEach(() => {
  // Always leave the module in a clean state between tests.
  syncBeforeUnloadGuard(false);
  vi.unstubAllGlobals();
});

describe("syncBeforeUnloadGuard", () => {
  it("registers a beforeunload handler when a stream starts", () => {
    expect(isBeforeUnloadGuardActive()).toBe(false);
    syncBeforeUnloadGuard(true);
    expect(isBeforeUnloadGuardActive()).toBe(true);
    expect(handlers.has("beforeunload")).toBe(true);
  });

  it("unregisters the handler when the stream ends or errors", () => {
    syncBeforeUnloadGuard(true);
    syncBeforeUnloadGuard(false);
    expect(isBeforeUnloadGuardActive()).toBe(false);
    expect(handlers.has("beforeunload")).toBe(false);
  });

  it("the registered handler calls preventDefault (required for the browser prompt)", () => {
    syncBeforeUnloadGuard(true);
    const handler = handlers.get("beforeunload");
    expect(handler).toBeDefined();
    const event = { preventDefault: vi.fn(), returnValue: "" };
    handler!(event);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(event.returnValue).toBe("");
  });

  it("is idempotent — repeated activations register only one listener", () => {
    syncBeforeUnloadGuard(true);
    const first = handlers.get("beforeunload");
    syncBeforeUnloadGuard(true);
    syncBeforeUnloadGuard(true);
    expect(handlers.get("beforeunload")).toBe(first);
    expect(isBeforeUnloadGuardActive()).toBe(true);
  });

  it("deactivating when inactive is a no-op", () => {
    syncBeforeUnloadGuard(false);
    expect(isBeforeUnloadGuardActive()).toBe(false);
    expect(handlers.size).toBe(0);
  });
});
