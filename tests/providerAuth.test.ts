/**
 * Regression tests for BYOK provider authentication.
 *
 * User-facing failure: adding a provider and sending a message produced
 *   "Request failed — Missing ClientApiKey. Send \"Authorization: Bearer <key>\" or the \"x-api-key\" header."
 * Root causes covered here:
 *  1. `authHeaders` emitted NO credential at all when the stored provider had
 *     an empty auth header but a valid key (e.g. saved via a no-auth local preset).
 *  2. A provider configured with the wrong auth *style* (Bearer vs x-api-key)
 *     died on a bare 401 even though the key was correct — the client now retries
 *     once with the alternate style before surfacing the error.
 */
import { describe, expect, it, vi, afterEach } from "vitest";
import { authHeaders } from "../src/lib/http";
import {
  alternateAuthProvider,
  matchesAuthRejection,
  streamChat,
} from "../src/lib/chatClient";
import type { ChatParams, Provider } from "../src/lib/types";

function makeProvider(auth: Provider["auth"], extra: Partial<Provider> = {}): Provider {
  return {
    id: "p-test",
    name: "Test Provider",
    baseUrl: "https://gw.example.com/v1",
    apiFormat: "openai",
    auth,
    extraHeaders: {},
    timeoutMs: 30_000,
    useProxy: false,
    enabled: true,
    favorite: false,
    order: 1,
    paths: {},
    hasKey: false,
    createdAt: 0,
    updatedAt: 0,
    ...extra,
  };
}

const PARAMS: ChatParams = { temperature: 0.7, topP: 1, maxTokens: 16 };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("authHeaders", () => {
  it("falls back to Authorization: Bearer when the provider stored an empty auth header but has a key", () => {
    const provider = makeProvider({ header: "", prefix: "" });
    expect(authHeaders(provider, "sk-live-123")).toEqual({ Authorization: "Bearer sk-live-123" });
  });

  it("falls back to Bearer when the auth header is only whitespace", () => {
    const provider = makeProvider({ header: "   ", prefix: "" });
    expect(authHeaders(provider, "sk-live-123").Authorization).toBe("Bearer sk-live-123");
  });

  it("keeps an explicit x-api-key configuration untouched", () => {
    const provider = makeProvider({ header: "x-api-key", prefix: "" });
    expect(authHeaders(provider, "sk-ant-1")).toEqual({ "x-api-key": "sk-ant-1" });
  });

  it("keeps an explicit gemini configuration untouched", () => {
    const provider = makeProvider({ header: "x-goog-api-key", prefix: "" });
    expect(authHeaders(provider, "AIza123")).toEqual({ "x-goog-api-key": "AIza123" });
  });

  it("sends nothing when there is no key (local endpoints)", () => {
    const provider = makeProvider({ header: "", prefix: "" });
    expect(authHeaders(provider, "")).toEqual({});
  });
});

describe("alternateAuthProvider", () => {
  it("flips Bearer to x-api-key", () => {
    const alt = alternateAuthProvider(makeProvider({ header: "Authorization", prefix: "Bearer " }));
    expect(alt.auth).toEqual({ header: "x-api-key", prefix: "" });
  });

  it("flips x-api-key to Bearer", () => {
    const alt = alternateAuthProvider(makeProvider({ header: "x-api-key", prefix: "" }));
    expect(alt.auth).toEqual({ header: "Authorization", prefix: "Bearer " });
  });

  it("maps any other style (e.g. x-goog-api-key) to x-api-key", () => {
    const alt = alternateAuthProvider(makeProvider({ header: "x-goog-api-key", prefix: "" }));
    expect(alt.auth).toEqual({ header: "x-api-key", prefix: "" });
  });

  it("does not mutate the original provider", () => {
    const provider = makeProvider({ header: "Authorization", prefix: "Bearer " });
    alternateAuthProvider(provider);
    expect(provider.auth).toEqual({ header: "Authorization", prefix: "Bearer " });
  });
});

describe("matchesAuthRejection", () => {
  it("recognises the xKiro missing-key body", async () => {
    const res = new Response(
      JSON.stringify({
        error: {
          message: 'Missing ClientApiKey. Send "Authorization: Bearer <key>" or the "x-api-key" header.',
          type: "authentication_error",
          code: "authentication_error",
        },
      }),
      { status: 401, headers: { "Content-Type": "application/json" } },
    );
    expect(await matchesAuthRejection(res)).toBe(true);
  });

  it("recognises an invalid-key body as auth-related", async () => {
    const res = new Response(JSON.stringify({ error: { message: "Invalid API key." } }), { status: 401 });
    expect(await matchesAuthRejection(res)).toBe(true);
  });

  it("ignores non-auth statuses", async () => {
    const res = new Response(JSON.stringify({ error: { message: "Missing ClientApiKey" } }), { status: 500 });
    expect(await matchesAuthRejection(res)).toBe(false);
  });

  it("does not treat a non-auth 401 body as an auth rejection", async () => {
    const res = new Response(JSON.stringify({ error: { message: "Model not available on your plan" } }), {
      status: 401,
    });
    expect(await matchesAuthRejection(res)).toBe(false);
  });

  it("leaves the original response body readable afterwards", async () => {
    const res = new Response('{"error":{"message":"Missing ClientApiKey"}}', { status: 401 });
    await matchesAuthRejection(res);
    const text = await res.text();
    expect(text).toContain("Missing ClientApiKey");
  });
});

describe("streamChat alternate-auth retry", () => {
  it("retries once with x-api-key after a missing-key 401 and succeeds", async () => {
    const seen: Array<{ header: string | null; value: string | null }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        seen.push({ header: headers.get("x-api-key") !== null ? "x-api-key" : "authorization", value: headers.get("authorization") ?? headers.get("x-api-key") });
        if (headers.get("x-api-key") === "sk-xt-valid") {
          return new Response(
            JSON.stringify({ choices: [{ message: { content: "سلام دنیا" } }] }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            error: {
              message: 'Missing ClientApiKey. Send "Authorization: Bearer <key>" or the "x-api-key" header.',
              type: "authentication_error",
              code: "authentication_error",
            },
          }),
          { status: 401, headers: { "Content-Type": "application/json" } },
        );
      }),
    );

    // Provider configured with a *blank* header — the app must send a usable
    // credential (Bearer fallback), then rescue itself with x-api-key retry.
    const provider = makeProvider({ header: "", prefix: "" });
    const controller = new AbortController();
    const res = await streamChat({
      provider,
      apiKey: "sk-xt-valid",
      modelId: "openai/gpt-5.6-sol",
      messages: [{ role: "user", content: "hi" }],
      params: PARAMS,
      signal: controller.signal,
      onDelta: () => undefined,
    });
    expect(res.text).toBe("سلام دنیا");
    expect(seen).toHaveLength(2);
    expect(seen[0]!.value).toBe("Bearer sk-xt-valid");
    expect(seen[1]!.header).toBe("x-api-key");
    expect(seen[1]!.value).toBe("sk-xt-valid");
  });

  it("retries once with Bearer after an x-api-key missing-key 401 and succeeds", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        if (headers.get("authorization") === "Bearer sk-xt-valid") {
          return new Response(
            JSON.stringify({ choices: [{ message: { content: "ok" } }] }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            error: { message: 'Missing ClientApiKey. Send "Authorization: Bearer <key>" or the "x-api-key" header.', type: "authentication_error" },
          }),
          { status: 401, headers: { "Content-Type": "application/json" } },
        );
      }),
    );

    const provider = makeProvider({ header: "x-api-key", prefix: "" });
    const controller = new AbortController();
    const res = await streamChat({
      provider,
      apiKey: "sk-xt-valid",
      modelId: "openai/gpt-5.6-sol",
      messages: [{ role: "user", content: "hi" }],
      params: PARAMS,
      signal: controller.signal,
      onDelta: () => undefined,
    });
    expect(res.text).toBe("ok");
  });

  it("surfaces the 401 when both auth styles are rejected", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            error: { message: 'Missing ClientApiKey. Send "Authorization: Bearer <key>" or the "x-api-key" header.', type: "authentication_error" },
          }),
          { status: 401, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    const provider = makeProvider({ header: "Authorization", prefix: "Bearer " });
    const controller = new AbortController();
    await expect(
      streamChat({
        provider,
        apiKey: "sk-xt-wrong",
        modelId: "openai/gpt-5.6-sol",
        messages: [{ role: "user", content: "hi" }],
        params: PARAMS,
        signal: controller.signal,
        onDelta: () => undefined,
      }),
    ).rejects.toMatchObject({ status: 401 });
  });
});
