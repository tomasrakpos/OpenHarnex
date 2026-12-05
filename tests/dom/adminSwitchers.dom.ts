// @vitest-environment jsdom
// The admin panel's three switchers now draw with the liquid tab bar. This drives the REAL AdminPage against a
// stubbed API and checks what an admin relies on: the section tabs change the section, the Users filter
// narrows the list, and a model's Free / Paid / Hidden switch saves ONCE per click with the right body (Radix
// selects a tab on mousedown and again on focus; the bar must not turn that into two saves).

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Call = { path: string; method: string; body: unknown };
const calls: Call[] = [];

const PROVIDERS = [
  {
    id: "p1",
    name: "Acme AI",
    base_url: "https://api.acme.test/v1",
    api_format: "openai",
    enabled: true,
    keyCount: 1,
    healthyKeys: 1,
    keys: [],
  },
];
const MODELS = [
  { id: "m1", display_name: "Acme Small", upstream_id: "acme-small", enabled: true, upstream_verified: true, context_window: 8000, paid: false, pricing: "free" },
  { id: "m2", display_name: "Acme Large", upstream_id: "acme-large", enabled: true, upstream_verified: true, context_window: 32000, paid: true, pricing: "paid" },
];
const NOW = new Date().toISOString();
const USERS = [
  { id: "u1", email: "ada@example.test", display_name: "Ada", role: "user", status: "active", daily_token_limit: null, monthly_token_limit: null, created_at: NOW, last_seen_at: NOW, credits: 5, totalTokens: 0, requests: 0 },
  { id: "u2", email: "bob@example.test", display_name: "Bob", role: "user", status: "blocked", daily_token_limit: null, monthly_token_limit: null, created_at: NOW, last_seen_at: NOW, credits: 0, totalTokens: 0, requests: 0 },
];

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    apiFetch: vi.fn(async (path: string, opts?: { method?: string; body?: unknown }) => {
      const method = opts?.method ?? "GET";
      calls.push({ path, method, body: opts?.body });
      if (method === "GET") {
        if (path === "/api/admin/providers") return { providers: PROVIDERS };
        if (path === "/api/admin/routers") return { routers: [] };
        if (path === "/api/admin/providers/p1/models") return { models: MODELS };
        if (path === "/api/admin/users") return { users: USERS };
      }
      return {};
    }),
  };
});

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeAll(async () => {
  (globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
  window.matchMedia =
    window.matchMedia ||
    ((q: string) =>
      ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }) as unknown as MediaQueryList);
  Element.prototype.scrollIntoView = Element.prototype.scrollIntoView || function () {};
  // the page asks the catalog / routers stores to refresh after a save; they would hit the network
  const { useCatalogStore } = await import("@/stores/catalog");
  const { useRoutersStore } = await import("@/stores/routers");
  useCatalogStore.setState({ refresh: async () => {} } as never);
  useRoutersStore.setState({ refresh: async () => {} } as never);
});

const errors: string[] = [];
const origError = console.error;
beforeAll(() => {
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  };
});
afterAll(() => {
  console.error = origError;
});

async function flush(ms = 40) {
  const { act } = await import("react");
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

/** What a mouse does to a Radix tab: select on mousedown. */
async function press(el: Element) {
  const { act } = await import("react");
  await act(async () => {
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 }));
    (el as HTMLElement).click();
  });
  await flush();
}

const chosen = (list: Element) =>
  Array.from(list.querySelectorAll<HTMLElement>('[role="tab"][aria-selected="true"]')).map((el) => el.dataset.value);

describe("admin panel switchers (liquid tab bar)", () => {
  it("section tabs switch the section; the Users filter narrows the list; a model's visibility saves once per click", async () => {
    const React = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { AdminPage } = await import("@/features/admin/AdminPage");
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await React.act(async () => {
      // the page takes an optional first reading of the system check, which spares a diagnostics request here
      const Page = AdminPage as unknown as import("react").ComponentType<{ initialDiagnostics: unknown }>;
      root.render(
        React.createElement(Page, {
          initialDiagnostics: {
            ok: true,
            authMode: "password",
            checks: { adminAuth: { ok: true, detail: "password" }, database: { ok: true, detail: "connected" }, encryption: { ok: true, detail: "set" } },
            counts: {},
            checkedAt: NOW,
          },
        }),
      );
    });
    await flush(80);

    // ── section tabs ────────────────────────────────────────────────────────
    const sections = host.querySelector<HTMLElement>('[role="tablist"]')!;
    expect(Array.from(sections.querySelectorAll<HTMLElement>('[role="tab"]')).map((t) => t.dataset.value)).toEqual([
      "providers",
      "users",
      "credits",
      "pricing",
      "usage",
      "settings",
    ]);
    expect(chosen(sections)).toEqual(["providers"]);
    expect(host.textContent).toContain("Acme AI");

    // ── a model's Free / Paid / Hidden switch ───────────────────────────────
    const modelsButton = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.trim() === "Models")!;
    await React.act(async () => {
      modelsButton.click();
    });
    await flush(80);
    // a row is found by the model's upstream id (its display name sits in an input, not in the text)
    const switchOf = (upstreamId: string) => {
      const row = Array.from(host.querySelectorAll("li")).find((li) => li.textContent?.includes(upstreamId))!;
      return row.querySelector<HTMLElement>('[role="tablist"]')!;
    };
    const small = switchOf("acme-small");
    const large = switchOf("acme-large");
    expect(Array.from(small.querySelectorAll<HTMLElement>('[role="tab"]')).map((t) => t.dataset.value)).toEqual(["free", "paid", "hidden"]);
    expect(chosen(small)).toEqual(["free"]);
    expect(chosen(large)).toEqual(["paid"]);
    // free = green, paid = amber, as before
    expect(small.style.getPropertyValue("--jn-tone")).toBe("var(--success)");
    expect(large.style.getPropertyValue("--jn-tone")).toBe("var(--warning)");

    const patches = () => calls.filter((c) => c.method === "PATCH" && c.path.startsWith("/api/admin/models/"));
    expect(patches()).toHaveLength(0);

    await press(small.querySelector('[data-value="paid"]')!);
    expect(patches()).toEqual([{ path: "/api/admin/models/m1", method: "PATCH", body: { enabled: true, paid: true } }]);
    expect(chosen(switchOf("acme-small"))).toEqual(["paid"]);
    expect(switchOf("acme-small").style.getPropertyValue("--jn-tone")).toBe("var(--warning)");

    await press(switchOf("acme-small").querySelector('[data-value="hidden"]')!);
    expect(patches()).toHaveLength(2);
    expect(patches()[1]).toEqual({ path: "/api/admin/models/m1", method: "PATCH", body: { enabled: false } });
    expect(chosen(switchOf("acme-small"))).toEqual(["hidden"]);
    expect(switchOf("acme-small").style.getPropertyValue("--jn-tone")).toBe("");

    // pressing the option that is already chosen saves nothing
    await press(switchOf("acme-small").querySelector('[data-value="hidden"]')!);
    expect(patches()).toHaveLength(2);

    // ── Users: the status filter narrows the list ───────────────────────────
    await press(sections.querySelector('[data-value="users"]')!);
    await flush(80);
    expect(chosen(sections)).toEqual(["users"]);
    expect(host.textContent).toContain("ada@example.test");
    expect(host.textContent).toContain("bob@example.test");
    const usersFilter = Array.from(host.querySelectorAll<HTMLElement>('[role="tablist"]')).find((l) =>
      Array.from(l.querySelectorAll<HTMLElement>('[role="tab"]')).some((t) => t.dataset.value === "blocked"),
    )!;
    expect(Array.from(usersFilter.querySelectorAll<HTMLElement>('[role="tab"]')).map((t) => t.dataset.value)).toEqual(["all", "online", "active", "blocked"]);
    expect(chosen(usersFilter)).toEqual(["all"]);
    await press(usersFilter.querySelector('[data-value="blocked"]')!);
    expect(chosen(usersFilter)).toEqual(["blocked"]);
    expect(host.textContent).not.toContain("ada@example.test");
    expect(host.textContent).toContain("bob@example.test");
    await press(usersFilter.querySelector('[data-value="active"]')!);
    expect(host.textContent).toContain("ada@example.test");
    expect(host.textContent).not.toContain("bob@example.test");

    // …and the section tabs bring back the first section
    await press(sections.querySelector('[data-value="providers"]')!);
    expect(chosen(sections)).toEqual(["providers"]);
    expect(host.textContent).toContain("Acme AI");

    await React.act(async () => root.unmount());
    host.remove();
    expect(errors.filter((e) => !/not wrapped in act|Not implemented/i.test(e))).toEqual([]);
  });
});
