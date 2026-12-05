// How long the edge functions wait for a provider to START answering. The edge platform wants the first byte of
// every response within ~25 s, and the time to the first byte grows with the size of the prompt.
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { encryptSecret } from "../functions/api/_lib/crypto";
import { callWithRotation, type ProviderKeyRow, type ProviderRow } from "../functions/api/_lib/providerKeys";
import { routerAttemptTimeoutMs } from "../functions/api/_lib/serverChat";
import { buildUpstreamRequest } from "../functions/api/_lib/upstream";

describe("routerAttemptTimeoutMs", () => {
  it("is still quick for a tiny prompt (stalled providers fail over fast, as before)", () => {
    const t = routerAttemptTimeoutMs(100, 200);
    expect(t).toBeGreaterThanOrEqual(4_500);
    expect(t).toBeLessThanOrEqual(5_200);
  });

  it("waits longer for a big prompt, which really does take longer to start (a grown project plus skills)", () => {
    const small = routerAttemptTimeoutMs(300, 200);
    const medium = routerAttemptTimeoutMs(4_000, 200);
    const big = routerAttemptTimeoutMs(14_000, 200);
    expect(medium).toBeGreaterThan(small);
    expect(big).toBeGreaterThan(medium);
    expect(big).toBeGreaterThanOrEqual(12_000); // the old fixed 4.5 s could never work for this
  });

  it("each later attempt gets less, and none ever uses more than what is left of the budget", () => {
    const first = routerAttemptTimeoutMs(14_000, 200);
    const later = routerAttemptTimeoutMs(14_000, 14_000);
    expect(later).toBeLessThan(first);
    for (let elapsed = 0; elapsed <= 23_000; elapsed += 500) {
      const t = routerAttemptTimeoutMs(50_000, elapsed);
      if (t > 0) expect(t).toBeLessThanOrEqual(23_000 - elapsed - 1_000);
    }
  });

  it("the first attempt never uses so much of the budget that failing over to another member becomes impossible", () => {
    for (const tokens of [3_000, 14_000, 60_000]) {
      const first = routerAttemptTimeoutMs(tokens, 200);
      expect(routerAttemptTimeoutMs(tokens, 200 + first), `${tokens} tokens`).toBeGreaterThan(0);
    }
  });

  it("says 'no time left' instead of starting an attempt that cannot finish", () => {
    expect(routerAttemptTimeoutMs(1_000, 20_500)).toBe(0);
    expect(routerAttemptTimeoutMs(1_000, 30_000)).toBe(0);
  });

  it("a whole chain of three slow attempts still fits before the platform's own limit", () => {
    for (const tokens of [100, 3_000, 14_000, 60_000]) {
      let elapsed = 200;
      for (let attempt = 0; attempt < 3; attempt += 1) elapsed += routerAttemptTimeoutMs(tokens, elapsed);
      expect(elapsed, `${tokens} tokens`).toBeLessThanOrEqual(25_000);
    }
  });
});

const MASTER = "timeouts-master-key-0123456789abcdef0123";
const ENV = { MASTER_ENCRYPTION_KEY: MASTER, SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "service" };
const PROVIDER: ProviderRow = {
  id: "prov-t", name: "T", base_url: "https://api.example.com/v1", api_format: "openai", auth_header: "Authorization", auth_prefix: "Bearer",
  extra_headers: {}, icon: null, color: null, notes: null, enabled: true, created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z",
};
async function keys(count: number): Promise<ProviderKeyRow[]> {
  return Promise.all(
    Array.from({ length: count }, async (_, i) => ({
      id: `k${i + 1}`, provider_id: PROVIDER.id, ciphertext: await encryptSecret(MASTER, `sk-key-number-${i + 1}-secret`), label: `k${i + 1}`,
      enabled: true, cooldown_until: null, fail_count: i, last_error: null, created_at: `2026-01-0${i + 1}T00:00:00.000Z`,
    })),
  );
}
const build = (apiKey: string) => Promise.resolve(buildUpstreamRequest(PROVIDER, apiKey, { model: "m", messages: [{ role: "user", content: "hi" }], stream: true }, true));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("callWithRotation with a deadline", () => {
  it("a key that never answers gives a clean 504 inside the deadline, and the second key is not started with no time left", async () => {
    const upstreamCalls: number[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes("/rest/v1/")) return Promise.resolve(new Response("", { status: 204 }));
        upstreamCalls.push(Date.now());
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
        });
      }),
    );
    const startedAt = Date.now();
    const outcome = await callWithRotation(ENV, PROVIDER, await keys(2), build, undefined, { deadlineAt: startedAt + 3_600 });
    const took = Date.now() - startedAt;

    expect(outcome.response).toBeUndefined();
    expect(outcome.failure?.status).toBe(504);
    expect(upstreamCalls).toHaveLength(1);
    expect(took).toBeLessThan(3_600); // inside the deadline, not the old 45 s
  }, 10_000);

  it("a key that fails fast still lets the next key try within the deadline", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes("/rest/v1/")) return new Response("", { status: 204 });
        calls += 1;
        return calls === 1
          ? new Response(JSON.stringify({ error: { message: "rate limit" } }), { status: 429, headers: { "Content-Type": "application/json" } })
          : new Response("data: [DONE]\n\n", { status: 200, headers: { "Content-Type": "text/event-stream" } });
      }),
    );
    const outcome = await callWithRotation(ENV, PROVIDER, await keys(2), build, undefined, { deadlineAt: Date.now() + 23_000 });
    expect(outcome.response?.status).toBe(200);
    expect(calls).toBe(2);
  });

  it("without a deadline nothing changes (the old behaviour)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes("/rest/v1/") ? new Response("", { status: 204 }) : new Response("data: [DONE]\n\n", { status: 200, headers: { "Content-Type": "text/event-stream" } }),
      ),
    );
    const outcome = await callWithRotation(ENV, PROVIDER, await keys(1), build);
    expect(outcome.response?.status).toBe(200);
  });
});

describe("the direct (non-router) path is bound by the same deadline", () => {
  it("passes the first-byte deadline to callWithRotation", () => {
    const source = readFileSync(path.resolve(__dirname, "../functions/api/_lib/serverChat.ts"), "utf8");
    expect(source).toContain("{ ctx, deadlineAt: started + FIRST_BYTE_BUDGET_MS }");
  });
});
