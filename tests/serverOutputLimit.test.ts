// The site's edge functions: a model that cannot write as much as the request asked for is asked again for what
// it can write, instead of failing a request that was fine apart from that one number.
import { afterEach, describe, expect, it, vi } from "vitest";
import { encryptSecret } from "../functions/api/_lib/crypto";
import { callWithRotation, type ProviderKeyRow, type ProviderRow } from "../functions/api/_lib/providerKeys";
import { buildUpstreamRequest } from "../functions/api/_lib/upstream";

const MASTER = "output-limit-master-key-0123456789abcdef";
const ENV = {
  MASTER_ENCRYPTION_KEY: MASTER,
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_ANON_KEY: "anon-test",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-test",
};

const PROVIDER: ProviderRow = {
  id: "prov-limit-1",
  name: "Limit Provider",
  base_url: "https://api.example.com/v1",
  api_format: "openai",
  auth_header: "Authorization",
  auth_prefix: "Bearer",
  extra_headers: {},
  icon: null,
  color: null,
  notes: null,
  enabled: true,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
};

async function oneKey(): Promise<ProviderKeyRow[]> {
  return [
    {
      id: "k1",
      provider_id: PROVIDER.id,
      ciphertext: await encryptSecret(MASTER, "sk-live-secret123456"),
      label: "primary",
      enabled: true,
      cooldown_until: null,
      fail_count: 0,
      last_error: null,
      created_at: "2026-01-01T00:00:00.000Z",
    },
  ];
}

const build = (maxTokens: number) => (apiKey: string) =>
  Promise.resolve(
    buildUpstreamRequest(PROVIDER, apiKey, { model: "small-model", messages: [{ role: "user", content: "build it" }], stream: true, max_tokens: maxTokens }, true),
  );

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("callWithRotation and an output limit the model cannot meet", () => {
  it("retries once with the length the model supports and does not cool the key down", async () => {
    const sent: number[] = [];
    let cooledDown = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/rest/v1/")) {
          // Success bookkeeping clears the cooldown (cooldown_until: null); only a real cooldown has a date.
          if (init?.method === "PATCH") {
            const patch = JSON.parse(String(init.body ?? "{}")) as { cooldown_until?: string | null };
            if (patch.cooldown_until) cooledDown = true;
          }
          return new Response("", { status: 204 });
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as { max_tokens?: number };
        sent.push(body.max_tokens ?? -1);
        if ((body.max_tokens ?? 0) > 8192) {
          return new Response(JSON.stringify({ error: { message: "max_tokens is too large: 16384. This model supports at most 8192 completion tokens." } }), {
            status: 400,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("data: [DONE]\n\n", { status: 200, headers: { "Content-Type": "text/event-stream" } });
      }),
    );

    const outcome = await callWithRotation(ENV, PROVIDER, await oneKey(), build(16_384));
    expect(outcome.response?.status).toBe(200);
    expect(sent).toEqual([16_384, 8192]);
    expect(cooledDown).toBe(false);
  });

  it("a model that only says 'too many output tokens' (no number) is asked for a length nearly every model accepts", async () => {
    const sent: number[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes("/rest/v1/")) return new Response("", { status: 204 });
        const body = JSON.parse(String(init?.body ?? "{}")) as { max_tokens?: number };
        sent.push(body.max_tokens ?? -1);
        if ((body.max_tokens ?? 0) > 8192) {
          return new Response(JSON.stringify({ error: { message: "Requested max_tokens exceeds what this model can generate" } }), { status: 400, headers: { "Content-Type": "application/json" } });
        }
        return new Response("data: [DONE]\n\n", { status: 200, headers: { "Content-Type": "text/event-stream" } });
      }),
    );
    const outcome = await callWithRotation(ENV, PROVIDER, await oneKey(), build(16_384));
    expect(outcome.response?.status).toBe(200);
    expect(sent).toEqual([16_384, 8192]);
  });

  it("leaves an unrelated 400 alone (one request, the real error comes back)", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/rest/v1/")) return new Response("", { status: 204 });
      return new Response(JSON.stringify({ error: { message: "Invalid request: messages must not be empty" } }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const outcome = await callWithRotation(ENV, PROVIDER, await oneKey(), build(16_384));
    expect(outcome.response).toBeUndefined();
    expect(outcome.failure?.status).toBe(400);
    const upstreamCalls = fetchMock.mock.calls.filter(([input]) => !String(input).includes("/rest/v1/"));
    expect(upstreamCalls).toHaveLength(1);
  });
});
