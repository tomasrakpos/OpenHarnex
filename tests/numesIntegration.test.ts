import { afterEach, describe, expect, it, vi } from "vitest";
import { handleProxy } from "../functions/api/proxy";
import { inspectProvider } from "../functions/api/_lib/providerInspector";
import { normalizeProviderBaseUrl } from "../functions/api/_lib/urlGuard";
import { normalizeBaseUrl } from "../src/lib/normalize";
import { extractErrorMessage, isServerOnlyCorsHost } from "../src/lib/http";
import { localizeError } from "../src/lib/errors";
import { translate } from "../src/lib/i18n";
import { buildBody, streamChat } from "../src/lib/chatClient";
import type { ChatParams, Provider } from "../src/lib/types";

function makeNumesProvider(overrides: Partial<Provider> = {}): Provider {
  return {
    id: "prov-numes",
    name: "Numes AI",
    baseUrl: "https://api.numes.ai/api/v1",
    apiFormat: "openai",
    auth: { header: "Authorization", prefix: "Bearer " },
    extraHeaders: {},
    timeoutMs: 45_000,
    useProxy: false,
    enabled: true,
    favorite: false,
    order: 1,
    paths: {},
    hasKey: true,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

const DEFAULT_PARAMS: ChatParams = { temperature: 0.7, topP: 1, maxTokens: 4096 };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Numes AI (https://api.numes.ai/api/v1) integration & CORS proxy hardening", () => {
  it("normalizes all Numes URL variants to https://api.numes.ai/api/v1 and detects server-only CORS policy", () => {
    expect(isServerOnlyCorsHost("https://api.numes.ai/api/v1")).toBe(true);
    expect(isServerOnlyCorsHost("https://numes.ai")).toBe(true);
    expect(isServerOnlyCorsHost("https://openrouter.ai/api/v1")).toBe(false);

    expect(normalizeBaseUrl("https://api.numes.ai/api/v1", "openai").baseUrl).toBe("https://api.numes.ai/api/v1");
    expect(normalizeBaseUrl("https://api.numes.ai", "openai").baseUrl).toBe("https://api.numes.ai/api/v1");
    expect(normalizeBaseUrl("https://api.numes.ai/v1", "openai").baseUrl).toBe("https://api.numes.ai/api/v1");
    expect(normalizeBaseUrl("https://numes.ai", "openai").baseUrl).toBe("https://api.numes.ai/api/v1");

    expect(normalizeProviderBaseUrl("https://api.numes.ai/api/v1", "openai")).toBe("https://api.numes.ai/api/v1");
    expect(normalizeProviderBaseUrl("https://api.numes.ai", "openai")).toBe("https://api.numes.ai/api/v1");
    expect(normalizeProviderBaseUrl("https://api.numes.ai/v1", "openai")).toBe("https://api.numes.ai/api/v1");
    expect(normalizeProviderBaseUrl("https://numes.ai", "openai")).toBe("https://api.numes.ai/api/v1");
  });

  it("routes Numes chat directly through /api/proxy with X-Requested-With even if legacy useProxy:false was saved", async () => {
    const called: Array<{ url: string; headers: Headers }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = String(input);
        const h = new Headers(init?.headers);
        called.push({ url: u, headers: h });
        if (!u.startsWith("/api/proxy?")) {
          throw new TypeError("Failed to fetch");
        }
        return new Response(
          ': keepalive\n\ndata: {"id":"gen-1","object":"chat.completion.chunk","created":1,"model":"deepseek/deepseek-v4.1-flash:free","choices":[{"index":0,"delta":{"role":"assistant","content":"سلام از Numes"},"finish_reason":null}]}\n\ndata: {"id":"gen-1","object":"chat.completion.chunk","created":1,"model":"deepseek/deepseek-v4.1-flash:free","choices":[],"usage":{"prompt_tokens":10,"completion_tokens":4,"total_tokens":14,"cost":0}}\n\ndata: [DONE]\n\n',
          {
            status: 200,
            headers: {
              "Content-Type": "text/event-stream",
              "X-OpenHarnex-Proxy": "1",
            },
          },
        );
      }),
    );

    const provider = makeNumesProvider({ useProxy: false });
    const res = await streamChat({
      provider,
      apiKey: "sk-numes-valid-key",
      modelId: "deepseek/deepseek-v4.1-flash:free",
      messages: [{ role: "user", content: "سلام" }],
      params: DEFAULT_PARAMS,
      signal: new AbortController().signal,
      onDelta: () => {},
    });

    // Must NOT waste a doomed direct browser call to api.numes.ai (which returns 403 cors_forbidden)
    expect(called).toHaveLength(1);
    expect(called[0]!.url).toContain("/api/proxy?url=https%3A%2F%2Fapi.numes.ai%2Fapi%2Fv1%2Fchat%2Fcompletions");
    expect(called[0]!.headers.get("x-requested-with")).toBe("OpenHarnex");
    expect(res.text).toBe("سلام از Numes");
    expect(res.usage).toEqual({ promptTokens: 10, completionTokens: 4 });
  });

  it("handleProxy accepts cross-site iframe subrequests with X-Requested-With: OpenHarnex, strips it upstream, and stamps X-OpenHarnex-Proxy: 1", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response('{"error":{"code":403,"message":"verified email required","metadata":{"error_type":"verified_email_required"}}}', {
          status: 403,
          headers: { "Content-Type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const target = "https://api.numes.ai/api/v1/chat/completions";
    const proxyRes = await handleProxy(
      new Request(`https://5173-preview.e2b.app/api/proxy?url=${encodeURIComponent(target)}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer sk-numes-key",
          "Sec-Fetch-Site": "cross-site",
          "X-Requested-With": "OpenHarnex",
        },
        body: JSON.stringify({ model: "deepseek/deepseek-v4.1-flash:free", messages: [{ role: "user", content: "hi" }] }),
      }),
    );

    expect(proxyRes.status).toBe(403);
    expect(proxyRes.headers.get("X-OpenHarnex-Proxy")).toBe("1");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, upstreamInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const forwardedHeaders = new Headers(upstreamInit.headers);
    expect(forwardedHeaders.get("x-requested-with")).toBeNull();
    expect(forwardedHeaders.get("origin")).toBeNull();
  });

  it("surfaces Numes 403 verified_email_required in clear Persian & English instead of masking as serverBusy", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        return new Response(
          JSON.stringify({
            error: {
              code: 403,
              message: "verified email required",
              metadata: { error_type: "verified_email_required" },
            },
          }),
          {
            status: 403,
            headers: {
              "Content-Type": "application/json",
              "X-OpenHarnex-Proxy": "1",
            },
          },
        );
      }),
    );

    await expect(
      streamChat({
        provider: makeNumesProvider({ useProxy: true }),
        apiKey: "sk-numes-unverified",
        modelId: "deepseek/deepseek-v4.1-flash:free",
        messages: [{ role: "user", content: "سلام" }],
        params: DEFAULT_PARAMS,
        signal: new AbortController().signal,
        onDelta: () => {},
      }),
    ).rejects.toMatchObject({
      kind: "auth",
      message: "error.numesVerifyEmail",
    });

    const tFa = (k: string) => translate("fa", k);
    const tEn = (k: string) => translate("en", k);
    expect(localizeError("error.numesVerifyEmail", tFa, "auth")).toContain("numes.ai/dashboard/profile");
    expect(localizeError("error.numesVerifyEmail", tEn, "auth")).toContain("numes.ai/dashboard/profile");
  });

  it("extracts metadata.error_type and clamps max_tokens into Numes [1, 131072] range", () => {
    expect(
      extractErrorMessage({
        error: {
          code: 403,
          message: "origin is not allowed",
          metadata: { error_type: "cors_forbidden" },
        },
      }),
    ).toBe("origin is not allowed (cors_forbidden)");

    const bodyTooHigh = buildBody(
      makeNumesProvider(),
      "deepseek/deepseek-v4.1-flash:free",
      [{ role: "user", content: "hi" }],
      { temperature: 0.7, topP: 1, maxTokens: 500_000 },
      true,
    );
    expect(bodyTooHigh.max_tokens).toBe(131_072);
  });

  it("providerInspector detects 403 verified_email_required on Numes :free models instead of silently swallowing it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = String(input);
        if (u.endsWith("/api/v1/models")) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: "openai/gpt-6-luna",
                  name: "GPT-6 Luna",
                  context_length: 131072,
                  pricing: { prompt: "0.000002", completion: "0.000008" },
                },
                {
                  id: "deepseek/deepseek-v4.1-flash:free",
                  name: "DeepSeek V4.1 Flash (free)",
                  context_length: 1048576,
                  pricing: { prompt: "0", completion: "0" },
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
        if (body.model?.includes(":free")) {
          return new Response(
            JSON.stringify({
              error: {
                code: 403,
                message: "verified email required",
                metadata: { error_type: "verified_email_required" },
              },
            }),
            { status: 403, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            error: {
              code: 402,
              message: "insufficient credits",
              metadata: { error_type: "insufficient_credits" },
            },
          }),
          { status: 402, headers: { "Content-Type": "application/json" } },
        );
      }),
    );

    const report = await inspectProvider({
      baseUrl: "https://api.numes.ai/api/v1",
      apiKey: "sk-numes-test",
    });

    expect(report.summary.freeCount).toBe(1);
    expect(report.keyHealth.status).toBe("forbidden");
    expect(report.keyHealth.message).toContain("numes.ai/dashboard/profile");
  });
});
