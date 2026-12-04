// @vitest-environment jsdom
// Behaviour: the admin "Pricing" tab shows the registry exactly as the server
// returns it (no client-side default price), lists the models that still have
// no price, shows the conversion settings and the real charges next to the
// estimate, and creates a price only from values the administrator typed.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PROVIDER_ID = "11111111-1111-4111-8111-111111111111";
const MODEL_ID = "22222222-2222-4222-8222-222222222222";
const PRICING_ID = "33333333-3333-4333-8333-333333333333";

const REGISTRY = {
  entries: [
    {
      id: PRICING_ID,
      providerId: PROVIDER_ID,
      providerName: "Harnex",
      modelId: MODEL_ID,
      modelName: "GPT-4o mini",
      upstreamId: "gpt-4o-mini",
      inputPerMtok: "0.150000",
      outputPerMtok: "0.600000",
      cachedInputPerMtok: "0.030000",
      cacheWritePerMtok: "3.750000",
      reasoningPerMtok: null,
      otherPrices: { tool_use_input: "3.000000" },
      currency: "USD",
      pricingSource: "provider_pricing_page",
      lastVerifiedAt: "2026-12-01T00:00:00.000Z",
      enabled: true,
      useProviderReportedCost: false,
      creditMultiplier: "2.000",
      notes: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
  ],
  unpricedModels: [
    {
      modelId: "55555555-5555-4555-8555-555555555555",
      providerId: "44444444-4444-4444-8444-444444444444",
      providerName: "Open",
      upstreamId: "claude-haiku-5.5",
      displayName: "Claude Haiku",
      enabled: true,
      sitePaid: false,
    },
    {
      modelId: "55555555-5555-4555-8555-555555555556",
      providerId: "44444444-4444-4444-8444-444444444445",
      providerName: "Google",
      upstreamId: "gemini-3.8-flash",
      displayName: "Gemini Flash",
      enabled: true,
      sitePaid: false,
    },
  ],
  providers: [
    { id: PROVIDER_ID, name: "Harnex", enabled: true },
    { id: "44444444-4444-4444-8444-444444444444", name: "Open", enabled: true },
    { id: "44444444-4444-4444-8444-444444444445", name: "Google", enabled: true },
  ],
  policies: [
    {
      providerId: PROVIDER_ID,
      providerName: "Harnex",
      missingUsagePolicy: "release",
      priceAdjustmentPercent: "2.500",
      minRequestCredits: "0.010000",
      notes: null,
      updatedAt: null,
    },
  ],
  settings: {
    creditsPerUsd: "100.000000",
    marginPercent: "0.000",
    creditQuantum: "0.000001",
    minRequestCredits: "0.000000",
    missingUsagePolicy: "estimate_conservative",
    estimateCharsPerToken: "2.50",
  },
};

const USAGE = {
  days: 30,
  limit: 100,
  truncated: false,
  totals: {
    requests: 2,
    costUsd: "0.000270000000",
    estimatedCostUsd: "0.000426000000",
    credits: "0.042600",
    estimatedCredits: "0.042600",
    actual: 1,
    partial: 0,
    estimated: 1,
    uncertain: 1,
  },
  byModel: [
    {
      model: "gpt-4o-mini",
      requests: 2,
      costUsd: "0.000270000000",
      credits: "0.042600",
      estimatedCredits: "0.042600",
      uncertain: 1,
    },
  ],
  events: [
    {
      id: "u1",
      userId: "user-1",
      providerName: "Harnex",
      modelName: "GPT-4o mini",
      upstreamModelId: "gpt-4o-mini",
      promptTokens: 1000,
      completionTokens: 200,
      cachedTokens: 0,
      reasoningTokens: 0,
      cacheWriteTokens: 0,
      costUsd: "0.000270000000",
      estimatedCostUsd: "0.000270000000",
      estimatedCredits: "0.027000",
      creditsCharged: "0.027000",
      creditsPerUsd: "100.000000",
      marginPercent: "0.000",
      usageSource: "actual",
      settlementStatus: "settled",
      billingFlags: [],
      status: "ok",
      createdAt: "2026-12-03T10:00:00.000Z",
    },
    {
      id: "u2",
      userId: "user-1",
      providerName: "Harnex",
      modelName: "GPT-4o mini",
      upstreamModelId: "gpt-4o-mini",
      promptTokens: 400,
      completionTokens: 160,
      cachedTokens: 0,
      reasoningTokens: 0,
      cacheWriteTokens: 0,
      costUsd: "0.000000000000",
      estimatedCostUsd: "0.000156000000",
      estimatedCredits: "0.015600",
      creditsCharged: "0.015600",
      creditsPerUsd: "100.000000",
      marginPercent: "0.000",
      usageSource: "estimated",
      settlementStatus: "uncertain",
      billingFlags: ["interrupted", "missing_usage:output", "policy:estimate_conservative"],
      status: "interrupted",
      createdAt: "2026-12-03T11:00:00.000Z",
    },
  ],
};

interface Call {
  url: string;
  method: string;
  body: unknown;
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
}

function stubFetch(calls: Call[], registry: unknown = REGISTRY, usage: unknown = USAGE) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
      // `/api/*` wraps every success in `{ data }`; apiFetch unwraps it.
      if (url.startsWith("/api/admin/pricing/usage")) return json({ data: usage });
      if (url === "/api/admin/pricing" && method === "GET") return json({ data: registry });
      if (url === "/api/admin/pricing" && method === "POST") return json({ data: { entry: { id: "new" } } }, 201);
      if (url === `/api/admin/pricing/${PRICING_ID}` && method === "PATCH") {
        return json({ data: { entry: { id: PRICING_ID } } });
      }
      if (url === `/api/admin/pricing/${PRICING_ID}` && method === "DELETE") return json({ data: { ok: true } });
      return json({ error: { message: "unexpected " + method + " " + url, code: "unexpected" } }, 500);
    }),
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
  const { PricingTab } = await import("@/features/admin/PricingTab");
  container = document.createElement("div");
  document.body.appendChild(container);
  const r = createRoot(container);
  await React.act(async () => {
    r.render(React.createElement(PricingTab));
  });
  root = r;
  await flush();
}

async function setInput(selector: string, value: string) {
  const { act } = await import("react");
  const input = container.querySelector<HTMLInputElement>(selector);
  expect(input).not.toBeNull();
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input, value);
    input!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return input!;
}

async function setSelect(selector: string, value: string) {
  const { act } = await import("react");
  const select = container.querySelector<HTMLSelectElement>(selector);
  expect(select).not.toBeNull();
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(select, value);
    select!.dispatchEvent(new Event("change", { bubbles: true }));
  });
  return select!;
}

async function clickLabel(label: string) {
  const { act } = await import("react");
  const node = container.querySelector<HTMLElement>(`[aria-label="${label}"]`);
  expect(node, `element labelled "${label}"`).toBeTruthy();
  await act(async () => {
    node!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  return node!;
}

async function clickButton(text: string) {
  const { act } = await import("react");
  const button = [...container.querySelectorAll("button")].find((node) => node.textContent?.trim() === text);
  expect(button, `button "${text}"`).toBeTruthy();
  await act(async () => {
    button!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  return button!;
}

beforeAll(async () => {
  // jsdom has no IndexedDB; the settings store's Dexie load is irrelevant here.
  const { useSettingsStore } = await import("@/stores/settings");
  useSettingsStore.setState({ load: async () => {} } as never);
  window.matchMedia =
    window.matchMedia ||
    ((q: string) =>
      ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }) as unknown as MediaQueryList);
});

afterEach(() => {
  root?.unmount();
  root = null;
  container?.remove();
  vi.unstubAllGlobals();
});

describe("admin pricing tab", () => {
  it("renders the registry, the unpriced models, the settings and the real charges", async () => {
    const calls: Call[] = [];
    stubFetch(calls);
    await mount();

    const text = container.textContent ?? "";
    // Registry row, exactly as the server returned it.
    expect(text).toContain("GPT-4o mini");
    expect(text).toContain("gpt-4o-mini");
    expect(text).toContain("$0.1500");
    expect(text).toContain("$0.6000");
    // The per-model credit multiplier, as the server returned it.
    expect(text).toContain("×2.000");
    // Every priced category is visible, including the ones the form cannot edit.
    expect(text).toContain("$3.75");
    expect(text).toContain("tool_use_input $3.00");
    expect(text).toContain("provider_pricing_page");
    // The switch is labelled with the column name, not with a toast sentence.
    expect(container.querySelector('[aria-label="Price enabled."]')).toBeNull();
    expect(container.querySelector('[aria-label="Enabled"]')).toBeTruthy();
    // The model that still has no price is offered for pre-filling.
    expect(text).toContain("Models without a price");
    expect(text).toContain("Open · Claude Haiku");
    // Conversion settings come from the database, not from client defaults.
    expect(container.querySelector<HTMLInputElement>("#pricing-credits-per-usd")!.value).toBe("100.000000");
    expect(container.querySelector<HTMLInputElement>("#pricing-margin")!.value).toBe("0.000");
    expect(container.querySelector<HTMLInputElement>("#pricing-quantum")!.value).toBe("0.000001");
    expect(container.querySelector<HTMLSelectElement>("#pricing-policy")!.value).toBe("estimate_conservative");
    // Real charges next to the estimate, and the uncertain settlement flagged.
    expect(text).toContain("0.0426");
    expect(text).toContain("interrupted");
    expect(text).toContain("policy:estimate_conservative");
    expect(text).toContain("uncertain");

    // Only the two reads the tab needs were made.
    expect(calls.map((call) => `${call.method} ${call.url.split("?")[0]}`).sort()).toEqual([
      "GET /api/admin/pricing",
      "GET /api/admin/pricing/usage",
    ]);
  });

  it("creates a price from the typed values and never invents a default", async () => {
    const calls: Call[] = [];
    stubFetch(calls);
    await mount();

    // Pre-fill from the unpriced model, then type the prices.
    await clickButton("Open · Claude Haiku");
    await flush();
    expect(container.querySelector<HTMLInputElement>("#pricing-upstream")!.value).toBe("claude-haiku-5.5");
    expect(container.querySelector<HTMLInputElement>("#pricing-input")!.value).toBe("");
    expect(container.querySelector<HTMLInputElement>("#pricing-output")!.value).toBe("");
    // Where the price comes from and when it was last checked are the
    // administrator's statement: pre-filling them would be a fabricated audit
    // record.
    expect(container.querySelector<HTMLInputElement>("#pricing-source")!.value).toBe("");
    expect(container.querySelector<HTMLInputElement>("#pricing-verified")!.value).toBe("");

    await setInput("#pricing-input", "0.8");
    await setInput("#pricing-output", "4");
    await setInput("#pricing-cached", "0.08");
    await setInput("#pricing-source", "provider_pricing_page");
    await setInput("#pricing-verified", "2026-12-03");
    await flush();
    await clickButton("Add price");
    await flush(60);

    const post = calls.find((call) => call.method === "POST" && call.url === "/api/admin/pricing");
    expect(post).toBeTruthy();
    expect(post!.body).toMatchObject({
      providerId: "44444444-4444-4444-8444-444444444444",
      modelId: "55555555-5555-4555-8555-555555555555",
      upstreamId: "claude-haiku-5.5",
      inputPerMtok: "0.8",
      outputPerMtok: "4",
      cachedInputPerMtok: "0.08",
      cacheWritePerMtok: null,
      reasoningPerMtok: null,
      otherPrices: {},
      pricingSource: "provider_pricing_page",
      lastVerifiedAt: "2026-12-03T00:00:00.000Z",
      enabled: true,
      useProviderReportedCost: false,
    });
    // The registry is reloaded after a successful write.
    expect(calls.filter((call) => call.method === "GET" && call.url === "/api/admin/pricing")).toHaveLength(2);
  });

  it("edits the per-model credit multiplier and refuses a value that is not a number", async () => {
    const calls: Call[] = [];
    stubFetch(calls);
    await mount();

    await clickButton("Open · Claude Haiku");
    await flush();
    // The multiplier starts at 1: exactly the price.
    expect(container.querySelector<HTMLInputElement>("#pricing-multiplier")!.value).toBe("1");
    await setInput("#pricing-input", "0.8");
    await setInput("#pricing-output", "4");
    await setInput("#pricing-source", "admin policy");

    // A typo is refused before anything is sent.
    await setInput("#pricing-multiplier", "double");
    await clickButton("Add price");
    await flush(60);
    expect(calls.some((call) => call.method === "POST")).toBe(false);

    // A premium model: twice the base rate.
    await setInput("#pricing-multiplier", "2");
    await clickButton("Add price");
    await flush(60);
    const post = calls.find((call) => call.method === "POST" && call.url === "/api/admin/pricing");
    expect(post).toBeTruthy();
    expect(post!.body).toMatchObject({ creditMultiplier: "2" });

    // Editing an existing price keeps the multiplier unless it is changed.
    await clickButton("Edit");
    await flush();
    expect(container.querySelector<HTMLInputElement>("#pricing-multiplier")!.value).toBe("2.000");
    await setInput("#pricing-multiplier", "0.5");
    await clickButton("Save changes");
    await flush(60);
    const patch = calls.find((call) => call.method === "PATCH" && call.url === `/api/admin/pricing/${PRICING_ID}`);
    expect(patch!.body).toMatchObject({ creditMultiplier: "0.5" });
  });

  it("editing a price keeps its cache-write price and its extra categories", async () => {
    const calls: Call[] = [];
    stubFetch(calls);
    await mount();

    await clickButton("Edit");
    await flush();
    expect(container.querySelector<HTMLInputElement>("#pricing-upstream")!.value).toBe("gpt-4o-mini");
    expect(container.querySelector<HTMLInputElement>("#pricing-cache-write")!.value).toBe("3.750000");

    await setInput("#pricing-output", "0.7");
    await clickButton("Save changes");
    await flush(60);

    const patch = calls.find((call) => call.method === "PATCH" && call.url === `/api/admin/pricing/${PRICING_ID}`);
    expect(patch).toBeTruthy();
    expect(patch!.body).toMatchObject({
      outputPerMtok: "0.7",
      // Never dropped by an edit that did not touch them.
      cacheWritePerMtok: "3.750000",
      otherPrices: { tool_use_input: "3.000000" },
      creditMultiplier: "2.000",
      pricingSource: "provider_pricing_page",
    });
  });

  it("asks before deleting a price, because a model without one cannot be billed", async () => {
    const calls: Call[] = [];
    stubFetch(calls);
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    await mount();

    await clickLabel("Delete");
    await flush();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);

    confirm.mockReturnValue(true);
    await clickLabel("Delete");
    await flush(60);
    expect(calls.some((call) => call.method === "DELETE" && call.url === `/api/admin/pricing/${PRICING_ID}`)).toBe(true);
  });

  it("filters the models without a price and says when totals do not cover the window", async () => {
    const calls: Call[] = [];
    stubFetch(calls, REGISTRY, { ...USAGE, truncated: true });
    await mount();

    const labels = () => [...container.querySelectorAll("button")].map((node) => node.textContent?.trim() ?? "");
    expect(labels()).toContain("Open · Claude Haiku");
    expect(labels()).toContain("Google · Gemini Flash");
    expect(container.textContent).toContain("Totals cover only the latest 100 requests");

    await setInput("#pricing-unpriced-search", "gemini");
    expect(labels()).not.toContain("Open · Claude Haiku");
    expect(labels()).toContain("Google · Gemini Flash");

    await setInput("#pricing-unpriced-search", "nothing-matches");
    expect(container.textContent).toContain("No model matches the filter.");
  });

  it("refuses a value that is not a number before it reaches the server", async () => {
    const calls: Call[] = [];
    stubFetch(calls);
    await mount();

    // A typo in the conversion settings: nothing is sent.
    await setInput("#pricing-credits-per-usd", "1o0");
    await clickButton("Save");
    await flush(60);
    expect(calls.some((call) => call.method === "PATCH")).toBe(false);

    // The same for a price, even after the required fields are filled.
    await clickButton("Open · Claude Haiku");
    await setInput("#pricing-input", "0.8");
    await setInput("#pricing-output", "4");
    await setInput("#pricing-cached", "0,08");
    await clickButton("Add price");
    await flush(60);
    expect(calls.some((call) => call.method === "POST")).toBe(false);

    // A corrected value is sent unchanged.
    await setInput("#pricing-cached", "0.08");
    await setInput("#pricing-credits-per-usd", "100.000000");
    await clickButton("Add price");
    await flush(60);
    const post = calls.find((call) => call.method === "POST" && call.url === "/api/admin/pricing");
    expect(post).toBeTruthy();
    expect(post!.body).toMatchObject({ inputPerMtok: "0.8", outputPerMtok: "4", cachedInputPerMtok: "0.08" });
  });

  it("shows the server's refusal instead of an empty registry when 0018 is not applied", async () => {
    const calls: Call[] = [];
    stubFetch(calls, {
      error: {
        message: "The model pricing registry is not installed. Apply migration 0018_dynamic_token_billing.sql, then reload.",
        code: "pricing_registry_missing",
        status: 503,
      },
    });
    // The stub answers 200 for the registry; make it a real 503 instead.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/admin/pricing/usage")) return json({ data: USAGE });
        return json(
          {
            error: {
              message: "The model pricing registry is not installed. Apply migration 0018_dynamic_token_billing.sql, then reload.",
              code: "pricing_registry_missing",
              status: 503,
            },
          },
          503,
        );
      }),
    );
    await mount();

    const text = container.textContent ?? "";
    expect(text).toContain("model pricing registry is not installed");
    expect(container.querySelector("#pricing-credits-per-usd")).toBeNull();
    expect(calls).toHaveLength(0);
  });
});
