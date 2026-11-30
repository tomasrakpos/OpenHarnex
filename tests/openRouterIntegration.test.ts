import { afterEach, describe, expect, it, vi } from "vitest";
import { presetById } from "../src/data/presets";
import { authHeaders, extractErrorMessage, requestHeaders, sanitizeApiKey } from "../src/lib/http";
import { parseModelList, streamChat } from "../src/lib/chatClient";
import { SSEDecoder, parseStreamEvent } from "../src/lib/sse";
import { classifyModelTier, inspectProvider } from "../functions/api/_lib/providerInspector";
import { formatAuthHeaderValue } from "../functions/api/_lib/upstream";
import type { ChatParams, Provider } from "../src/lib/types";

function makeOpenRouterProvider(overrides: Partial<Provider> = {}): Provider {
  const preset = presetById("openrouter")!;
  return {
    id: "prov-openrouter",
    name: preset.name,
    baseUrl: preset.baseUrl,
    apiFormat: preset.apiFormat,
    auth: preset.auth,
    extraHeaders: preset.extraHeaders ?? {},
    timeoutMs: 45_000,
    useProxy: preset.useProxy ?? false,
    enabled: true,
    favorite: false,
    order: 1,
    presetId: "openrouter",
    paths: {},
    hasKey: true,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

const DEFAULT_PARAMS: ChatParams = { temperature: 0.7, topP: 1, maxTokens: 512 };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("OpenRouter preset, headers & RTL/Telegram key sanitization", () => {
  it("uses direct browser CORS by default (useProxy falsy) and attaches HTTP-Referer + X-Title", () => {
    const preset = presetById("openrouter");
    expect(preset).toBeDefined();
    expect(preset?.useProxy).toBeFalsy();

    const provider = makeOpenRouterProvider();
    const headers = requestHeaders(provider, "sk-or-v1-test123456");
    expect(headers.Authorization).toBe("Bearer sk-or-v1-test123456");
    expect(headers["X-Title"]).toBe("OpenHarnex");
    expect(headers["HTTP-Referer"]).toBeTruthy();
  });

  it("strips invisible RTL/ZWNJ/BOM characters, quotes, and duplicate Bearer prefixes from pasted keys", () => {
    const dirtyKey = '\u200F\u200E"Bearer   sk-or-v1-abc123\u200C\uFEFF"\n';
    expect(sanitizeApiKey(dirtyKey, "Bearer ")).toBe("sk-or-v1-abc123");
    expect(formatAuthHeaderValue("Bearer ", dirtyKey)).toBe("Bearer sk-or-v1-abc123");

    const provider = makeOpenRouterProvider();
    expect(authHeaders(provider, dirtyKey).Authorization).toBe("Bearer sk-or-v1-abc123");
  });
});

describe("OpenRouter proxy fallback & free-model upstream compatibility", () => {
  it("falls back directly to openrouter.ai when a legacy useProxy:true provider hits a 403/404/HTML proxy", async () => {
    const calledUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const u = String(input);
        calledUrls.push(u);
        if (u.includes("/api/proxy")) {
          // Simulate cross-site preview iframe Sec-Fetch-Site 403 or static SPA HTML fallback
          return new Response(JSON.stringify({ error: { message: "Forbidden" } }), {
            status: 403,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(
          ': OPENROUTER PROCESSING\n\ndata: {"choices":[{"delta":{"content":"سلام از OpenRouter"}}]}\n\ndata: [DONE]\n\n',
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }),
    );

    const legacyProvider = makeOpenRouterProvider({ useProxy: true });
    const deltas: string[] = [];
    const res = await streamChat({
      provider: legacyProvider,
      apiKey: "sk-or-v1-valid",
      modelId: "google/gemma-4-31b-it:free",
      messages: [{ role: "user", content: "سلام" }],
      params: DEFAULT_PARAMS,
      signal: new AbortController().signal,
      onDelta: (d) => {
        if (d.text) deltas.push(d.text);
      },
    });

    expect(calledUrls).toHaveLength(2);
    expect(calledUrls[0]).toContain("/api/proxy");
    expect(calledUrls[1]).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(res.text).toBe("سلام از OpenRouter");
    expect(deltas.join("")).toBe("سلام از OpenRouter");
  });

  it("auto-folds system prompt into user message when an OpenRouter :free model (e.g. Gemma via Google AI Studio) rejects system instructions", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        bodies.push(parsed);
        if (bodies.length === 1) {
          return new Response(
            JSON.stringify({
              error: {
                message: "Provider returned error",
                code: 400,
                metadata: {
                  provider_name: "Google AI Studio",
                  raw: JSON.stringify({
                    error: {
                      message: "Developer instruction is not enabled for models/gemma-3-27b-it",
                      status: "INVALID_ARGUMENT",
                    },
                  }),
                },
              },
            }),
            { status: 400, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          'data: {"choices":[{"delta":{"content":"پاسخ موفق"}}]}\n\ndata: [DONE]\n\n',
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }),
    );

    const res = await streamChat({
      provider: makeOpenRouterProvider(),
      apiKey: "sk-or-v1-valid",
      modelId: "google/gemma-3-27b-it:free",
      messages: [
        { role: "system", content: "You are Harnex Agent." },
        { role: "user", content: "سلام" },
      ],
      params: DEFAULT_PARAMS,
      signal: new AbortController().signal,
      onDelta: () => undefined,
    });

    expect(res.text).toBe("پاسخ موفق");
    expect(bodies).toHaveLength(2);
    const retriedMessages = bodies[1]!.messages as Array<{ role: string; content: string }>;
    expect(retriedMessages.every((m) => m.role !== "system")).toBe(true);
    expect(retriedMessages[0]!.content).toContain("You are Harnex Agent.");
    expect(retriedMessages[0]!.content).toContain("سلام");
  });

  it("parses OpenRouter reasoning_details chunks and extracts metadata.raw from OpenRouter error payloads", () => {
    const sse = new SSEDecoder();
    const events = sse.push(
      ': OPENROUTER PROCESSING\n\n' +
        'data: {"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.text","text":"در حال تفکر..."}]}}]}\n\n' +
        'data: {"choices":[{"delta":{"content":"جواب نهایی"}}]}\n\n',
    );
    const parsed = events.map((ev) => parseStreamEvent("openai", ev)).filter(Boolean);
    expect(parsed[0]).toEqual({ reasoning: "در حال تفکر..." });
    expect(parsed[1]).toEqual({ text: "جواب نهایی" });

    const errMsg = extractErrorMessage({
      error: {
        message: "Provider returned error",
        metadata: {
          provider_name: "Chutes",
          raw: '{"error":{"message":"Rate limit exceeded for free-models-per-min"}}',
        },
      },
    });
    expect(errMsg).toContain("Chutes");
    expect(errMsg).toContain("Rate limit exceeded for free-models-per-min");
  });
});

describe("OpenRouter model classification & multi-candidate free probe", () => {
  it("excludes non-:free audio models (google/lyria-3-*) from free tier and ignores -1 sentinel pricing", () => {
    const lyriaTier = classifyModelTier(
      {
        id: "google/lyria-3-pro-preview",
        displayName: "Google: Lyria 3 Pro",
        pricing: { prompt: 0, completion: 0 },
        hasNonTextOutput: true,
      },
      "https://openrouter.ai/api/v1",
    );
    expect(lyriaTier.tier).toBe("paid");

    const parsed = parseModelList({
      data: [
        {
          id: "openrouter/auto",
          name: "Auto Router",
          pricing: { prompt: "-1", completion: "-1" },
          architecture: { output_modalities: ["text"] },
        },
        {
          id: "google/lyria-3-pro-preview",
          name: "Lyria 3",
          pricing: { prompt: "0", completion: "0" },
          architecture: { output_modalities: ["text", "audio"] },
        },
        {
          id: "openrouter/free",
          name: "Free Models Router",
          pricing: { prompt: "0", completion: "0" },
          architecture: { output_modalities: ["text"] },
        },
      ],
    });

    const auto = parsed.find((m) => m.id === "openrouter/auto");
    const lyria = parsed.find((m) => m.id === "google/lyria-3-pro-preview");
    const freeRouter = parsed.find((m) => m.id === "openrouter/free");

    expect(auto?.pricing).toBeUndefined();
    expect(lyria?.pricing).toBeUndefined();
    expect(freeRouter?.pricing).toEqual({ prompt: 0, completion: 0 });
    expect(freeRouter?.name).toBe("Free Models Router");
  });

  it("verifies zero-balance OpenRouter key as free_only using max_tokens>=16 and falls back across multiple free models", async () => {
    const probedModels: Array<{ model: string; maxTokens: number }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/models")) {
        return new Response(
          JSON.stringify({
            data: [
              { id: "anthropic/claude-sonnet-4.5", pricing: { prompt: "0.000003", completion: "0.000015" } },
              { id: "baidu/ernie-5.5-flash-preview:free", pricing: { prompt: "0", completion: "0" } },
              { id: "google/gemma-4-31b-it:free", pricing: { prompt: "0", completion: "0" } },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      const body = JSON.parse(String(init?.body ?? "{}")) as { model: string; max_tokens: number };
      probedModels.push({ model: body.model, maxTokens: body.max_tokens });
      if (!body.model.includes(":free")) {
        return new Response(JSON.stringify({ error: { message: "Insufficient credits" } }), { status: 402 });
      }
      // First free model fails upstream (502), second free model succeeds!
      if (body.model === "baidu/ernie-5.5-flash-preview:free") {
        return new Response(JSON.stringify({ error: { message: "Upstream busy" } }), { status: 502 });
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { role: "assistant", content: null, reasoning: "ok" } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const report = await inspectProvider({
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "Bearer sk-or-v1-freeaccount",
      format: "openai",
      verifyKeyLive: true,
    });

    expect(report.ok).toBe(true);
    expect(report.keyHealth.status).toBe("free_only");
    expect(report.keyHealth.freeModelsUsable).toBe(true);
    expect(probedModels.every((p) => p.maxTokens >= 16)).toBe(true);
    expect(probedModels.map((p) => p.model)).toContain("google/gemma-4-31b-it:free");
  });
});
