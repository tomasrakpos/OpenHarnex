/**
 * Fail-safe credits (spec 4.4): a stream that dies mid-flight must charge
 * exactly zero credits — the reservation is released, never committed — and
 * the usage event records status `interrupted`/`error`, never a charged row.
 * A clean, complete stream commits exactly once.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { encryptSecret } from "../functions/api/_lib/crypto";
import {
  handleServerChat,
  type ChatEnv,
} from "../functions/api/_lib/serverChat";

const MASTER_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const ENV: ChatEnv = {
  SUPABASE_URL: "https://db.example.supabase.co",
  SUPABASE_ANON_KEY: "anon-key",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
  MASTER_ENCRYPTION_KEY: MASTER_KEY,
};

const REQUEST_ID = "123e4567-e89b-42d3-a456-426655440000";

let ipCounter = 40;
function chatRequest(body: unknown, token = "jwt-user-1"): Request {
  ipCounter += 1;
  return new Request("https://app.example.com/api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      "x-request-id": REQUEST_ID,
      "cf-connecting-ip": `203.0.113.${ipCounter % 250}`,
    },
    body: JSON.stringify(body),
  });
}

type StreamKind = "abort" | "streamError" | "clean";

function installFetchMock(kind: StreamKind, siteCiphertext: string) {
  const reserveCalls: Record<string, unknown>[] = [];
  const commitCalls: Record<string, unknown>[] = [];
  const releaseCalls: Record<string, unknown>[] = [];
  const usageRecords: Record<string, unknown>[] = [];

  const sseChunk = (obj: unknown) =>
    new TextEncoder().encode(`data: ${JSON.stringify(obj)}\n\n`);
  const doneChunk = new TextEncoder().encode("data: [DONE]\n\n");

  const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

    if (url.endsWith("/auth/v1/user")) {
      return new Response(
        JSON.stringify({ id: "user-1", email: "user@example.com", user_metadata: { display_name: "Alice" } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    if (url.startsWith(`${ENV.SUPABASE_URL}/rest/v1/`)) {
      const restPath = url.slice(`${ENV.SUPABASE_URL}/rest/v1/`.length);

      if (restPath.startsWith("profiles?")) {
        return new Response(
          JSON.stringify([
            {
              id: "user-1",
              email: "user@example.com",
              display_name: "Alice",
              role: "user",
              status: "active",
              credits: 5,
              daily_token_limit: null,
              monthly_token_limit: null,
              created_at: "2026-01-01T00:00:00.000Z",
              last_seen_at: new Date().toISOString(),
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (restPath.startsWith("app_settings?")) {
        return new Response(
          JSON.stringify([
            {
              id: true,
              signup_open: true,
              default_signup_credits: 5,
              default_daily_token_limit: null,
              default_monthly_token_limit: null,
              updated_at: "2026-01-01T00:00:00.000Z",
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (restPath.startsWith("rpc/user_usage_totals")) {
        return new Response(JSON.stringify([{ input_tokens: 0, output_tokens: 0 }]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (restPath.startsWith("rpc/reserve_user_credits")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        reserveCalls.push(body);
        return new Response(
          JSON.stringify({
            ok: true,
            reservation_id: "res-test-1",
            reserved_amount: 1,
            available_balance: 4,
            balance: 5,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (restPath.startsWith("rpc/commit_credit_reservation")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        commitCalls.push(body);
        return new Response(JSON.stringify({ charged: body.p_actual_amount ?? 0.5, balance: 4.5 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (restPath.startsWith("rpc/release_credit_reservation")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        releaseCalls.push(body);
        return new Response(JSON.stringify(5), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (restPath.startsWith("usage_events")) {
        const rows = JSON.parse(String(init?.body ?? "[]")) as Record<string, unknown>[];
        usageRecords.push(...rows);
        return new Response("", { status: 201 });
      }

      if (restPath.startsWith("catalog_models?")) {
        return new Response(
          JSON.stringify([
            {
              id: "site-model-1",
              display_name: "Site GPT",
              upstream_id: "gpt-4o-mini",
              capabilities: ["text"],
              site_paid: false,
              providers: {
                id: "site-prov-1",
                name: "Site OpenAI",
                base_url: "https://site-upstream.example.com/v1",
                api_format: "openai",
                auth_header: "Authorization",
                auth_prefix: "Bearer ",
                extra_headers: {},
                icon: null,
                color: null,
                notes: null,
                enabled: true,
                created_at: "2026-01-01T00:00:00.000Z",
                updated_at: "2026-01-01T00:00:00.000Z",
              },
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (restPath.startsWith("provider_keys?")) {
        return new Response(
          JSON.stringify([
            {
              id: "site-key-1",
              provider_id: "site-prov-1",
              ciphertext: siteCiphertext,
              label: "Primary",
              enabled: true,
              cooldown_until: null,
              fail_count: 0,
              last_error: null,
              created_at: "2026-01-01T00:00:00.000Z",
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    // Upstream AI provider
    if (url === "https://site-upstream.example.com/v1/chat/completions") {
      if (kind === "abort") {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(sseChunk({ choices: [{ delta: { content: "Hello" } }] }));
            controller.error(new Error("upstream connection reset"));
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        });
      }
      if (kind === "streamError") {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(sseChunk({ choices: [{ delta: { content: "Hello" } }] }));
            controller.enqueue(sseChunk({ error: { message: "provider exploded" } }));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        });
      }
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            sseChunk({
              choices: [{ delta: { content: "Hello there" } }],
            }),
          );
          controller.enqueue(
            sseChunk({
              choices: [{ delta: {}, finish_reason: "stop" }],
              usage: { prompt_tokens: 12, completion_tokens: 6 },
            }),
          );
          controller.enqueue(doneChunk);
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
      });
    }

    return new Response("unexpected fetch " + url, { status: 599 });
  });

  vi.stubGlobal("fetch", mockFetch);
  return { reserveCalls, commitCalls, releaseCalls, usageRecords };
}

async function drain(response: Response): Promise<void> {
  if (!response.body) return;
  const reader = response.body.getReader();
  for (;;) {
    try {
      const { done } = await reader.read();
      if (done) break;
    } catch {
      break;
    }
  }
  // Let the settlement callback (recordUsage / release / commit) finish.
  await new Promise((resolve) => setTimeout(resolve, 20));
}

describe("fail-safe credits: mid-stream failures charge zero", () => {
  it("abort (upstream dies mid-stream) releases the reservation and never commits", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const spy = installFetchMock("abort", siteCiphertext);

    const res = await handleServerChat(
      chatRequest({
        model: "site-model-1",
        messages: [{ role: "user", content: "Hello" }],
        stream: true,
      }),
      ENV,
    );
    expect(res.status).toBe(200);
    await drain(res);

    expect(spy.reserveCalls).toHaveLength(1);
    expect(spy.reserveCalls[0]).toMatchObject({ p_request_id: REQUEST_ID });
    expect(spy.releaseCalls).toHaveLength(1);
    expect(spy.releaseCalls[0]).toMatchObject({ p_reservation_id: "res-test-1" });
    expect(spy.commitCalls).toHaveLength(0);
    expect(spy.usageRecords.at(-1)).toMatchObject({ credits_charged: 0, status: "interrupted" });
  });

  it("mid-stream provider error releases the reservation and records status=error", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const spy = installFetchMock("streamError", siteCiphertext);

    const res = await handleServerChat(
      chatRequest({
        model: "site-model-1",
        messages: [{ role: "user", content: "Hello" }],
        stream: true,
      }),
      ENV,
    );
    expect(res.status).toBe(200);
    await drain(res);

    expect(spy.reserveCalls).toHaveLength(1);
    expect(spy.releaseCalls).toHaveLength(1);
    expect(spy.commitCalls).toHaveLength(0);
    expect(spy.usageRecords.at(-1)).toMatchObject({ credits_charged: 0, status: "error" });
  });

  it("clean complete stream commits exactly one reservation with the request id", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const spy = installFetchMock("clean", siteCiphertext);

    const res = await handleServerChat(
      chatRequest({
        model: "site-model-1",
        messages: [{ role: "user", content: "Hello" }],
        stream: true,
      }),
      ENV,
    );
    expect(res.status).toBe(200);
    await drain(res);

    expect(spy.reserveCalls).toHaveLength(1);
    expect(spy.releaseCalls).toHaveLength(0);
    expect(spy.commitCalls).toHaveLength(1);
    expect(spy.commitCalls[0]).toMatchObject({ p_reservation_id: "res-test-1" });
    expect(spy.usageRecords.at(-1)).toMatchObject({ status: "ok" });
    expect(Number(spy.usageRecords.at(-1)?.credits_charged)).toBeGreaterThan(0);
  });
});
