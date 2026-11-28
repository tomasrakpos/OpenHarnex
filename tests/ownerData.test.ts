// Tests for per-account local-data isolation (ownerData); the reported bug was
// that logging into a different account revealed the previous account's chats
// and saved providers. These tests pin down the marker/quarantine policy.
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const clearAllData = vi.fn<() => Promise<void>>(() => Promise.resolve());
const clearAllProviders = vi.fn<() => Promise<void>>(() => Promise.resolve());
const clearAllMeta = vi.fn<() => Promise<void>>(() => Promise.resolve());

vi.mock("@/db", () => ({
  clearAllData: () => clearAllData(),
  clearAllProviders: () => clearAllProviders(),
  clearAllMeta: () => clearAllMeta(),
}));

vi.mock("@/lib/accountSync", () => ({
  suspendAccountSync: vi.fn(),
  resumeAccountSync: vi.fn(),
}));

function makeLocalStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
  };
}

let storage: ReturnType<typeof makeLocalStorage>;
let reload: ReturnType<typeof vi.fn>;

function installWindow() {
  storage = makeLocalStorage();
  reload = vi.fn();
  vi.stubGlobal("window", {
    localStorage: storage,
    location: { reload },
  });
}

async function loadModule() {
  vi.resetModules();
  return import("@/lib/ownerData");
}

async function flushMicrotasks() {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

async function flushUntilReload() {
  // The wipe path suspends sync via a dynamic import; give it enough
  // microtask rounds to finish before asserting on the marker.
  for (let i = 0; i < 500 && reload.mock.calls.length === 0; i += 1) {
    await Promise.resolve();
  }
}

beforeEach(() => {
  installWindow();
  clearAllData.mockClear();
  clearAllProviders.mockClear();
  clearAllMeta.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("enforceLocalDataOwnership", () => {
  it("adopts the first account on a fresh browser without wiping", async () => {
    const { enforceLocalDataOwnership, readDataOwner } = await loadModule();
    expect(enforceLocalDataOwnership("user-a")).toBe("adopted");
    expect(readDataOwner()).toBe("user-a");
    expect(clearAllData).not.toHaveBeenCalled();
  });

  it("keeps the same account's data across re-login", async () => {
    const { enforceLocalDataOwnership } = await loadModule();
    enforceLocalDataOwnership("user-a");
    expect(enforceLocalDataOwnership("user-a")).toBe("kept");
    expect(clearAllData).not.toHaveBeenCalled();
  });

  it("wipes when a DIFFERENT account signs in (the reported bug)", async () => {
    const { enforceLocalDataOwnership, readDataOwner } = await loadModule();
    enforceLocalDataOwnership("user-a");
    expect(enforceLocalDataOwnership("user-b")).toBe("wiped");
    await flushUntilReload();
    expect(clearAllData).toHaveBeenCalledTimes(1);
    expect(clearAllProviders).toHaveBeenCalledTimes(1);
    expect(clearAllMeta).toHaveBeenCalledTimes(1);
    expect(readDataOwner()).toBe("user-b");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("signing out (null owner) never wipes", async () => {
    const { enforceLocalDataOwnership, readDataOwner } = await loadModule();
    enforceLocalDataOwnership("user-a");
    expect(enforceLocalDataOwnership(null)).toBe("kept");
    expect(readDataOwner()).toBe("user-a");
    expect(clearAllData).not.toHaveBeenCalled();
  });

  it("same account signs out then back in: data kept", async () => {
    const { enforceLocalDataOwnership } = await loadModule();
    enforceLocalDataOwnership("user-a");
    enforceLocalDataOwnership(null); // signOut
    expect(enforceLocalDataOwnership("user-a")).toBe("kept");
    expect(clearAllData).not.toHaveBeenCalled();
  });

  it("account A -> guest -> A signs back in: data kept (no destruction)", async () => {
    const { enforceLocalDataOwnership, readDataOwner } = await loadModule();
    enforceLocalDataOwnership("user-a");
    expect(enforceLocalDataOwnership("guest")).toBe("adopted");
    expect(clearAllData).not.toHaveBeenCalled();
    expect(enforceLocalDataOwnership("user-a")).toBe("adopted"); // quarantine released to A
    expect(readDataOwner()).toBe("user-a");
    expect(clearAllData).not.toHaveBeenCalled();
  });

  it("account A -> guest -> DIFFERENT account B signs in: wiped", async () => {
    const { enforceLocalDataOwnership, readDataOwner } = await loadModule();
    enforceLocalDataOwnership("user-a");
    enforceLocalDataOwnership(null); // signOut
    enforceLocalDataOwnership("guest"); // continue as guest
    expect(clearAllData).not.toHaveBeenCalled();
    expect(enforceLocalDataOwnership("user-b")).toBe("wiped");
    await flushMicrotasks();
    expect(clearAllData).toHaveBeenCalledTimes(1);
    expect(readDataOwner()).toBe("user-b");
  });

  it("pure guest work is adopted by the first account that signs in", async () => {
    const { enforceLocalDataOwnership } = await loadModule();
    expect(enforceLocalDataOwnership("guest")).toBe("adopted");
    expect(enforceLocalDataOwnership("user-a")).toBe("adopted");
    expect(clearAllData).not.toHaveBeenCalled();
  });

  it("guest session after signOut does not leak when exiting guest straight into account B", async () => {
    const { enforceLocalDataOwnership } = await loadModule();
    enforceLocalDataOwnership("user-a");
    enforceLocalDataOwnership(null);
    enforceLocalDataOwnership("guest");
    // exitGuest() only clears the guest flag; marker stays guest w/ retains=user-a
    expect(enforceLocalDataOwnership("user-b")).toBe("wiped");
    await flushMicrotasks();
    expect(clearAllData).toHaveBeenCalledTimes(1);
  });

  it("clears owner-scoped localStorage caches on wipe", async () => {
    const { enforceLocalDataOwnership } = await loadModule();
    enforceLocalDataOwnership("user-a");
    storage.setItem("openharnex.catalog.v1", "cached-catalog");
    storage.setItem("openharnex.routers.v1", "cached-routers");
    enforceLocalDataOwnership("user-b");
    await flushMicrotasks();
    expect(storage.getItem("openharnex.catalog.v1")).toBeNull();
    expect(storage.getItem("openharnex.routers.v1")).toBeNull();
  });
});
