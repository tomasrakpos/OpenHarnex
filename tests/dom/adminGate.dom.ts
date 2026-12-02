// @vitest-environment jsdom
// Behaviour: `/admin` renders ONLY the password form until the server confirms
// the token; a wrong password / rejected token sends the visitor to `/`; a
// server that cannot confirm the token never falls through to the dashboard.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const redirectHome = vi.fn();

vi.mock("@/features/admin/adminGuard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/admin/adminGuard")>();
  return { ...actual, redirectHome: () => redirectHome() };
});

// Stand-in dashboard: if this text ever appears, the gate leaked.
vi.mock("@/features/admin/AdminPage", () => ({
  AdminPage: () => "ADMIN-DASHBOARD",
}));

beforeAll(async () => {
  // jsdom has no IndexedDB; the settings store's Dexie load is irrelevant here.
  const { useSettingsStore } = await import("@/stores/settings");
  useSettingsStore.setState({ load: async () => {} } as never);
  window.matchMedia =
    window.matchMedia ||
    ((q: string) =>
      ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }) as unknown as MediaQueryList);
});

type Route = (url: string, init?: RequestInit) => Response | Promise<Response>;

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
}

const DIAGNOSTICS = {
  ok: true,
  authMode: "password",
  checks: { adminAuth: { ok: true, detail: "password" }, database: { ok: true, detail: "connected" }, encryption: { ok: true, detail: "set" } },
  counts: {},
  checkedAt: new Date().toISOString(),
};

function stubFetch(route: Route) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => route(String(input), init)),
  );
}

async function flush(ms = 30) {
  const { act } = await import("react");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

let container: HTMLDivElement;
let root: { unmount: () => void } | null = null;

async function mount() {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { AdminApp } = await import("@/features/admin/AdminApp");
  const { act } = React;
  container = document.createElement("div");
  document.body.appendChild(container);
  const r = createRoot(container);
  await act(async () => {
    r.render(React.createElement(AdminApp));
  });
  root = r;
  await flush();
}

async function typePasswordAndSubmit(value: string) {
  const { act } = await import("react");
  const input = container.querySelector<HTMLInputElement>("#admin-password");
  expect(input).not.toBeNull();
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await flush(60);
}

function expectOnlyPasswordForm() {
  expect(container.querySelector("#admin-password")).not.toBeNull();
  expect(container.textContent).not.toContain("ADMIN-DASHBOARD");
  expect(container.querySelector("header")).toBeNull();
  expect(container.querySelector('[data-admin-gate="ready"]')).toBeNull();
}

beforeEach(() => {
  redirectHome.mockClear();
  window.sessionStorage.clear();
});

afterEach(() => {
  root?.unmount();
  root = null;
  container?.remove();
  vi.unstubAllGlobals();
});

describe("/admin guard", () => {
  it("shows nothing but the password form without a token, and does not call the API", async () => {
    const fetchSpy = vi.fn(async () => json({}));
    vi.stubGlobal("fetch", fetchSpy);
    await mount();
    expectOnlyPasswordForm();
    expect(fetchSpy.mock.calls.some((call) => String((call as unknown[])[0]).includes("/api/admin/"))).toBe(false);
  });

  it("redirects to / on a wrong password and never shows the dashboard", async () => {
    stubFetch((url) =>
      url.includes("/api/admin/login")
        ? json({ error: { message: "Wrong password.", status: 401 } }, 401)
        : json({ data: DIAGNOSTICS }),
    );
    await mount();
    await typePasswordAndSubmit("not-the-password");
    expect(redirectHome).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain("ADMIN-DASHBOARD");
    expect(window.sessionStorage.getItem("openharnex.admin.token")).toBeNull();
  });

  it("stays on the form (no redirect) when login is rate limited", async () => {
    stubFetch(() => json({ error: { message: "Too many attempts.", status: 429 } }, 429));
    await mount();
    await typePasswordAndSubmit("whatever-123");
    expect(redirectHome).not.toHaveBeenCalled();
    expectOnlyPasswordForm();
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
  });

  it("unlocks the dashboard only after the server confirms the token", async () => {
    const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
    stubFetch((url) => {
      if (url.includes("/api/admin/login")) return json({ data: { token: "v1.payload.sig", expiresAt } });
      if (url.includes("/api/admin/diagnostics")) return json({ data: DIAGNOSTICS });
      return json({ data: {} });
    });
    await mount();
    await typePasswordAndSubmit("correct-horse-battery");
    await flush(60);
    expect(container.textContent).toContain("ADMIN-DASHBOARD");
    expect(container.querySelector('[data-admin-gate="ready"]')).not.toBeNull();
    expect(redirectHome).not.toHaveBeenCalled();
  });

  it("a stored token the server rejects is cleared and sent to /", async () => {
    window.sessionStorage.setItem("openharnex.admin.token", "v1.forged.sig");
    window.sessionStorage.setItem("openharnex.admin.expires", new Date(Date.now() + 3_600_000).toISOString());
    stubFetch(() => json({ error: { message: "The admin session expired.", status: 401, code: "admin_token_invalid" } }, 401));
    await mount();
    await flush(60);
    expect(redirectHome).toHaveBeenCalled();
    expect(container.textContent).not.toContain("ADMIN-DASHBOARD");
    expect(window.sessionStorage.getItem("openharnex.admin.token")).toBeNull();
  });

  it("never falls through to the dashboard when the server cannot confirm the token", async () => {
    window.sessionStorage.setItem("openharnex.admin.token", "v1.payload.sig");
    window.sessionStorage.setItem("openharnex.admin.expires", new Date(Date.now() + 3_600_000).toISOString());
    stubFetch(() => json({ error: { message: "Upstream exploded", status: 500 } }, 500));
    await mount();
    await flush(60);
    expect(redirectHome).not.toHaveBeenCalled();
    expectOnlyPasswordForm();
  });

  it("locks again when an admin call is rejected mid-session", async () => {
    window.sessionStorage.setItem("openharnex.admin.token", "v1.payload.sig");
    window.sessionStorage.setItem("openharnex.admin.expires", new Date(Date.now() + 3_600_000).toISOString());
    stubFetch(() => json({ data: DIAGNOSTICS }));
    await mount();
    await flush(60);
    expect(container.textContent).toContain("ADMIN-DASHBOARD");

    stubFetch(() => json({ error: { message: "expired", status: 401, code: "admin_token_invalid" } }, 401));
    const { apiFetch } = await import("@/lib/api");
    await apiFetch("/api/admin/users").catch(() => undefined);
    await flush(60);
    expectOnlyPasswordForm();
    expect(window.sessionStorage.getItem("openharnex.admin.token")).toBeNull();
  });
});
