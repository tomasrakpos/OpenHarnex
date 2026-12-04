/**
 * Bugfix guards:
 *  1. Conversation continuity — every request that flows through
 *     `injectSkillSystemPrompt` (all chat/router/BYOK paths) carries the
 *     [CRITICAL CONVERSATION RULES] block exactly once, so models never
 *     re-greet mid-chat or rebuild a project from scratch.
 *  2. The model always sees the FULL prior turns of the conversation.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CONTINUITY_MARKER,
  SKILL_INJECTION_MARKER,
  injectSkillSystemPrompt,
} from "../functions/api/_lib/skills";
import { encryptSecret } from "../functions/api/_lib/crypto";
import { handleServerChat, type ChatEnv } from "../functions/api/_lib/serverChat";
import { createBillingState, pricingRow } from "./helpers/billing";

describe("injectSkillSystemPrompt — continuity contract", () => {
  const history = [
    { role: "user" as const, content: "first question" },
    { role: "assistant" as const, content: "first answer" },
    { role: "user" as const, content: "second question" },
  ];

  it("injects ONLY the continuity block when no skill prompt is provided", () => {
    const out = injectSkillSystemPrompt(history, "");
    expect(out[0]?.role).toBe("system");
    expect(out[0]?.content).toContain(CONTINUITY_MARKER);
    expect(out[0]?.content).toContain("[CRITICAL CONVERSATION RULES]");
    expect(out[0]?.content).toContain("ITERATIVE BUILDING");
    expect(out.slice(1)).toEqual(history);
  });

  it("injects continuity + skill block together, skills after the rules", () => {
    const out = injectSkillSystemPrompt(history, `${SKILL_INJECTION_MARKER}\nActive skill category: website`);
    expect(out[0]?.content).toContain(CONTINUITY_MARKER);
    expect(out[0]?.content).toContain(SKILL_INJECTION_MARKER);
    expect(String(out[0]?.content).indexOf(CONTINUITY_MARKER)).toBeLessThan(
      String(out[0]?.content).indexOf(SKILL_INJECTION_MARKER),
    );
  });

  it("never duplicates continuity or the skill block on re-injection", () => {
    const once = injectSkillSystemPrompt(history, `${SKILL_INJECTION_MARKER}\nActive skill category: website`);
    const twice = injectSkillSystemPrompt(once, `${SKILL_INJECTION_MARKER}\nActive skill category: website`);
    const joined = twice.map((m) => String(m.content)).join("\n");
    expect(joined.split(CONTINUITY_MARKER).length - 1).toBe(1);
    expect(joined.split(SKILL_INJECTION_MARKER).length - 1).toBe(1);
  });

  it("merges into an existing system message instead of adding a second one", () => {
    const withSystem = [{ role: "system" as const, content: "You are helpful." }, ...history];
    const out = injectSkillSystemPrompt(withSystem, "");
    const systemMessages = out.filter((m) => m.role === "system");
    expect(systemMessages).toHaveLength(1);
    expect(String(systemMessages[0]?.content)).toContain("You are helpful.");
    expect(String(systemMessages[0]?.content)).toContain(CONTINUITY_MARKER);
  });

  it("keeps the full prior turns verbatim", () => {
    const out = injectSkillSystemPrompt(history, "");
    expect(out.slice(1).map((m) => [m.role, m.content])).toEqual(
      history.map((m) => [m.role, m.content]),
    );
  });
});

// ---------------------------------------------------------------------------
// End-to-end: the upstream provider receives the full history + continuity rules
// ---------------------------------------------------------------------------
const MASTER_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const ENV: ChatEnv = {
  SUPABASE_URL: "https://db.example.supabase.co",
  SUPABASE_ANON_KEY: "anon-key",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
  MASTER_ENCRYPTION_KEY: MASTER_KEY,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("server chat — history + continuity reach the upstream", () => {
  it("sends a system first message with the continuity rules and the full thread", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    type UpstreamBody = { messages?: Array<{ role: string; content: unknown }> };
    let upstreamBody: UpstreamBody | null = null;
    const billing = createBillingState({
      balance: 5,
      pricing: [pricingRow({ providerId: "site-prov-1", modelId: "site-model-1", upstreamId: "gpt-4o-mini" })],
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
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
          const billingResponse = billing.handle(restPath, init);
          if (billingResponse) return billingResponse;
          if (restPath.startsWith("rpc/user_usage_totals")) {
            return new Response(JSON.stringify([{ input_tokens: 0, output_tokens: 0 }]), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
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

        if (url === "https://site-upstream.example.com/v1/chat/completions") {
          upstreamBody = JSON.parse(String(init?.body ?? "{}")) as UpstreamBody;
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
              usage: { prompt_tokens: 10, completion_tokens: 5 },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("unexpected fetch " + url, { status: 599 });
      }),
    );

    const res = await handleServerChat(
      new Request("https://app.example.com/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer jwt-user-1",
          "cf-connecting-ip": "198.51.100.77",
        },
        body: JSON.stringify({
          model: "site-model-1",
          // B7: continuity (anti-greeting + iterative) is a BUILD contract.
          // A manual website override is a build, so the rules reach upstream.
          skillMode: "website",
          messages: [
            { role: "user", content: "name our startup OpenBeni" },
            { role: "assistant", content: "Noted — OpenBeni it is." },
            { role: "user", content: "give me a tagline" },
          ],
          stream: false,
        }),
      }),
      ENV,
    );

    expect(res.status).toBe(200);
    // The body was captured inside the fetch mock, which TypeScript cannot see
    // as an assignment, so read it back through the declared type.
    const sent = upstreamBody as UpstreamBody | null;
    expect(sent?.messages?.[0]?.role).toBe("system");
    expect(String(sent?.messages?.[0]?.content)).toContain(CONTINUITY_MARKER);
    // Full history survives the whole pipeline, not just the last user message.
    const contents = (sent?.messages ?? []).map((m) => String(m.content));
    expect(contents.some((c) => c.includes("name our startup OpenBeni"))).toBe(true);
    expect(contents.some((c) => c.includes("Noted — OpenBeni it is."))).toBe(true);
    expect(contents.some((c) => c.includes("give me a tagline"))).toBe(true);
  });
});
