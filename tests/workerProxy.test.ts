/**
 * Security behaviour of the standalone CORS proxy Worker (`worker/proxy.ts`).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../worker/proxy";

type WorkerEnv = Parameters<typeof worker.fetch>[1];

const TOKEN = "shared-proxy-secret-9f3a";

const BASE_ENV: WorkerEnv = {
  ALLOWED_HOSTS: "api.example.com,*.openrouter.ai",
  ALLOWED_ORIGIN: "https://app.example.com",
  PROXY_TOKEN: TOKEN,
};

const TARGET = "https://api.example.com/v1/models";

let ipCounter = 0;
function uniqueIp(): string {
  ipCounter += 1;
  return `198.51.100.${(ipCounter % 250) + 1}`;
}

function proxyRequest(
  options: {
    target?: string | null;
    method?: string;
    token?: string | null;
    origin?: string;
    headers?: Record<string, string>;
    body?: string;
    ip?: string;
    url?: string;
  } = {},
): Request {
  const target = options.target === undefined ? TARGET : options.target;
  const url = options.url ?? `https://proxy.example.workers.dev/${target === null ? "" : `?url=${encodeURIComponent(target)}`}`;
  const headers: Record<string, string> = {
    "cf-connecting-ip": options.ip ?? uniqueIp(),
    ...(options.token === undefined || options.token === null ? {} : { "x-proxy-token": options.token }),
    ...(options.origin ? { Origin: options.origin } : {}),
    ...(options.headers ?? {}),
  };
  return new Request(url, { method: options.method ?? "GET", headers, ...(options.body === undefined ? {} : { body: options.body }) });
}

interface UpstreamCall {
  url: string;
  init: RequestInit;
}

function stubUpstream(respond: (call: UpstreamCall, index: number) => Response | Promise<Response>): UpstreamCall[] {
  const calls: UpstreamCall[] = [];
  const mock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const call = { url, init };
    calls.push(call);
    return respond(call, calls.length - 1);
  });
  vi.stubGlobal("fetch", mock);
  return calls;
}

const okJson = (): Response => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("worker proxy authentication", () => {
  it("stays disabled for non-local callers until PROXY_TOKEN is configured", async () => {
    const calls = stubUpstream(okJson);
    const response = await worker.fetch(proxyRequest({ token: null }), { ALLOWED_HOSTS: "api.example.com" });
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ error: { status: 503 } });
    expect(calls).toHaveLength(0);
  });

  it("allows a tokenless local request so local development keeps working", async () => {
    const calls = stubUpstream(okJson);
    const response = await worker.fetch(
      proxyRequest({ token: null, url: `http://localhost:8787/?url=${encodeURIComponent(TARGET)}` }),
      { ALLOWED_HOSTS: "api.example.com" },
    );
    expect(response.status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  it("requires the token in the header, never in the query string", async () => {
    const calls = stubUpstream(okJson);
    const missing = await worker.fetch(proxyRequest({ token: null }), BASE_ENV);
    expect(missing.status).toBe(401);

    const inQuery = await worker.fetch(
      proxyRequest({ token: null, url: `https://proxy.example.workers.dev/?url=${encodeURIComponent(TARGET)}&x-proxy-token=${TOKEN}` }),
      BASE_ENV,
    );
    expect(inQuery.status).toBe(401);

    const wrong = await worker.fetch(proxyRequest({ token: "not-the-secret" }), BASE_ENV);
    expect(wrong.status).toBe(401);

    // A guess that shares a prefix with the real secret is still just a guess.
    const prefix = await worker.fetch(proxyRequest({ token: TOKEN.slice(0, -1) }), BASE_ENV);
    expect(prefix.status).toBe(401);

    const correct = await worker.fetch(proxyRequest({ token: TOKEN }), BASE_ENV);
    expect(correct.status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  it("compares the token through a digest of both sides instead of `===`", async () => {
    stubUpstream(okJson);
    const digest = vi.spyOn(crypto.subtle, "digest");
    const response = await worker.fetch(proxyRequest({ token: TOKEN }), BASE_ENV);
    expect(response.status).toBe(200);
    const inputs = digest.mock.calls.map((call) => new TextDecoder().decode(call[1] as BufferSource));
    // Both sides are hashed to a fixed length, so the comparison cannot leak the
    // secret's length or stop early at the first differing character.
    expect(inputs).toEqual([TOKEN, TOKEN]);
    expect(digest.mock.calls.every((call) => call[0] === "SHA-256")).toBe(true);
  });

  it("never forwards the proxy token to the upstream", async () => {
    const calls = stubUpstream((_call, index) =>
      index === 0
        ? new Response(null, { status: 302, headers: { Location: "https://api.openrouter.ai/v1/models" } })
        : okJson(),
    );
    const response = await worker.fetch(proxyRequest({ token: TOKEN, headers: { Authorization: "Bearer provider-key" } }), BASE_ENV);
    expect(response.status).toBe(200);
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(new Headers(call.init.headers).get("x-proxy-token")).toBeNull();
    }
    // The first hop keeps the provider credential; the cross-host hop drops it.
    expect(new Headers(calls[0]?.init.headers).get("authorization")).toBe("Bearer provider-key");
    expect(new Headers(calls[1]?.init.headers).get("authorization")).toBeNull();
  });

  it("throttles an address that keeps guessing the token", async () => {
    stubUpstream(okJson);
    const ip = uniqueIp();
    const guesses = Array.from({ length: 20 }, (_, index) => `guess-${index}`);
    for (const guess of guesses) {
      const response = await worker.fetch(proxyRequest({ token: guess, ip }), BASE_ENV);
      expect(response.status).toBe(401);
    }
    // Locked out for the rest of the window — even with the correct token.
    const locked = await worker.fetch(proxyRequest({ token: TOKEN, ip }), BASE_ENV);
    expect(locked.status).toBe(429);
    expect(Number(locked.headers.get("Retry-After"))).toBeGreaterThan(0);

    // The correct token still works from another address.
    const other = await worker.fetch(proxyRequest({ token: TOKEN, ip: uniqueIp() }), BASE_ENV);
    expect(other.status).toBe(200);
  });
});

describe("worker proxy CORS", () => {
  it("echoes only an allowlisted origin and refuses any other browser origin", async () => {
    const calls = stubUpstream(okJson);
    const allowed = await worker.fetch(proxyRequest({ token: TOKEN, origin: "https://app.example.com" }), BASE_ENV);
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("Access-Control-Allow-Origin")).toBe("https://app.example.com");

    const foreign = await worker.fetch(proxyRequest({ token: TOKEN, origin: "https://evil.example.net" }), BASE_ENV);
    expect(foreign.status).toBe(403);
    expect(foreign.headers.get("Access-Control-Allow-Origin")).toBeNull();
    // A foreign origin is refused before the token is even looked at.
    expect(calls).toHaveLength(1);

    // No Origin header: a server-side caller. It gets no CORS header at all —
    // not the first configured origin.
    const server = await worker.fetch(proxyRequest({ token: TOKEN }), BASE_ENV);
    expect(server.status).toBe(200);
    expect(server.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("refuses a preflight from a foreign origin and answers one from an allowed origin", async () => {
    const calls = stubUpstream(okJson);
    const foreign = await worker.fetch(
      proxyRequest({ method: "OPTIONS", token: null, origin: "https://evil.example.net", headers: { "Access-Control-Request-Method": "POST" } }),
      BASE_ENV,
    );
    expect(foreign.status).toBe(403);
    expect(foreign.headers.get("Access-Control-Allow-Origin")).toBeNull();

    const allowed = await worker.fetch(
      proxyRequest({ method: "OPTIONS", token: null, origin: "https://app.example.com", headers: { "Access-Control-Request-Method": "POST" } }),
      BASE_ENV,
    );
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("Access-Control-Allow-Origin")).toBe("https://app.example.com");
    expect(calls).toHaveLength(0);
  });

  it("keeps `*` only when the deployment opted into any origin", async () => {
    stubUpstream(okJson);
    const response = await worker.fetch(proxyRequest({ token: TOKEN, origin: "https://anything.example.net" }), {
      ALLOWED_HOSTS: "api.example.com",
      PROXY_TOKEN: TOKEN,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  it("does not let the upstream replace the CORS policy", async () => {
    stubUpstream(
      () =>
        new Response("{}", {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "https://evil.example.net",
            "Access-Control-Allow-Credentials": "true",
            "Cross-Origin-Resource-Policy": "cross-origin",
            "Set-Cookie": "session=leak",
          },
        }),
    );
    const response = await worker.fetch(proxyRequest({ token: TOKEN, origin: "https://app.example.com" }), BASE_ENV);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("https://app.example.com");
    expect(response.headers.get("Access-Control-Allow-Credentials")).toBeNull();
    expect(response.headers.get("Cross-Origin-Resource-Policy")).toBeNull();
    expect(response.headers.get("Set-Cookie")).toBeNull();
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });
});

describe("worker proxy abuse limits", () => {
  it("rate-limits an address to 120 requests per minute", async () => {
    stubUpstream(okJson);
    const ip = uniqueIp();
    for (let i = 0; i < 120; i += 1) {
      const response = await worker.fetch(proxyRequest({ token: TOKEN, ip }), BASE_ENV);
      expect(response.status).toBe(200);
    }
    const limited = await worker.fetch(proxyRequest({ token: TOKEN, ip }), BASE_ENV);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);

    const other = await worker.fetch(proxyRequest({ token: TOKEN, ip: uniqueIp() }), BASE_ENV);
    expect(other.status).toBe(200);
  });

  it("rejects an oversized declared body before reading it", async () => {
    const calls = stubUpstream(okJson);
    const response = await worker.fetch(
      proxyRequest({ method: "POST", token: TOKEN, headers: { "content-length": String(13 * 1024 * 1024) } }),
      BASE_ENV,
    );
    expect(response.status).toBe(413);
    expect(calls).toHaveLength(0);
  });

  it("rejects a body that is oversized despite a small declared length", async () => {
    const calls = stubUpstream(okJson);
    const oversized = "x".repeat(12 * 1024 * 1024 + 1);
    const request = new Request(`https://proxy.example.workers.dev/?url=${encodeURIComponent(TARGET)}`, {
      method: "POST",
      headers: { "x-proxy-token": TOKEN, "cf-connecting-ip": uniqueIp(), "content-type": "text/plain" },
      body: oversized,
    });
    // The runtime does not set content-length on this request, so only the
    // check on the buffered body can catch it.
    expect(request.headers.get("content-length")).toBeNull();
    const response = await worker.fetch(request, BASE_ENV);
    expect(response.status).toBe(413);
    expect(calls).toHaveLength(0);
  });

  it("accepts a body just under the cap", async () => {
    const calls = stubUpstream(okJson);
    const response = await worker.fetch(
      proxyRequest({ method: "POST", token: TOKEN, headers: { "content-type": "text/plain" }, body: "x".repeat(1024) }),
      BASE_ENV,
    );
    expect(response.status).toBe(200);
    expect(calls[0]?.init.body).toBeInstanceOf(ArrayBuffer);
  });

  it("gives up on an upstream that never sends response headers", async () => {
    const hanging = vi.fn(
      (_input: RequestInfo | URL, init: RequestInit = {}) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    vi.stubGlobal("fetch", hanging);
    vi.useFakeTimers();
    const pending = worker.fetch(proxyRequest({ token: TOKEN }), BASE_ENV);
    // Let the request reach the upstream before moving the clock.
    await vi.waitFor(() => expect(hanging).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(31_000);
    const response = await pending;
    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toMatchObject({ error: { message: expect.stringContaining("timed out") } });
  });

  it("only forwards the methods the proxy is meant for", async () => {
    const calls = stubUpstream(okJson);
    const response = await worker.fetch(proxyRequest({ method: "PROPFIND", token: TOKEN }), BASE_ENV);
    expect(response.status).toBe(405);
    expect(calls).toHaveLength(0);
  });
});

describe("worker proxy target policy", () => {
  it("enforces ALLOWED_HOSTS, blocks private targets, and limits plain http to the allowlist", async () => {
    const calls = stubUpstream(okJson);
    const cases: [string, number][] = [
      ["https://api.openai.com/v1/models", 403],
      ["http://127.0.0.1:8080/v1/models", 403],
      ["http://169.254.169.254/latest/meta-data", 403],
      ["http://[::1]/v1/models", 403],
      ["http://10.0.0.5/v1/models", 403],
      ["ftp://api.example.com/v1/models", 400],
      ["https://user:pass@api.example.com/v1/models", 400],
    ];
    for (const [target, status] of cases) {
      const response = await worker.fetch(proxyRequest({ target, token: TOKEN }), BASE_ENV);
      expect(`${target} -> ${response.status}`).toBe(`${target} -> ${status}`);
    }
    expect(calls).toHaveLength(0);

    // A wildcard covers subdomains, not the apex, and plain http is tolerated
    // only for a host that is on the allowlist by name.
    const wildcard = await worker.fetch(proxyRequest({ target: "https://api.openrouter.ai/api/v1/models", token: TOKEN }), BASE_ENV);
    expect(wildcard.status).toBe(200);
    const apex = await worker.fetch(proxyRequest({ target: "https://openrouter.ai/v1/models", token: TOKEN }), BASE_ENV);
    expect(apex.status).toBe(403);
    const allowlistedHttp = await worker.fetch(proxyRequest({ target: "http://api.example.com/v1/models", token: TOKEN }), BASE_ENV);
    expect(allowlistedHttp.status).toBe(200);
    expect(calls).toHaveLength(2);

    // With no allowlist, any public host is reachable but only over https.
    const openHttp = await worker.fetch(proxyRequest({ target: "http://api.example.com/v1/models", token: TOKEN }), {
      PROXY_TOKEN: TOKEN,
    });
    expect(openHttp.status).toBe(400);
    expect(calls).toHaveLength(2);
    const openPrivate = await worker.fetch(proxyRequest({ target: "https://192.168.1.1/v1/models", token: TOKEN }), {
      PROXY_TOKEN: TOKEN,
    });
    expect(openPrivate.status).toBe(403);
    expect(calls).toHaveLength(2);
  });

  it("re-validates every redirect hop and stops after three", async () => {
    const toPrivate = stubUpstream(() => new Response(null, { status: 302, headers: { Location: "http://127.0.0.1:8080/" } }));
    const blocked = await worker.fetch(proxyRequest({ token: TOKEN }), BASE_ENV);
    expect(blocked.status).toBe(403);
    expect(toPrivate).toHaveLength(1);

    const loop = stubUpstream(() => new Response(null, { status: 302, headers: { Location: "https://api.example.com/v1/other" } }));
    const tooMany = await worker.fetch(proxyRequest({ token: TOKEN }), BASE_ENV);
    expect(tooMany.status).toBe(502);
    expect(loop).toHaveLength(4);
  });

  it("warns once when the deployment has no host allowlist", async () => {
    stubUpstream(okJson);
    // A fresh module instance, so the once-per-isolate warning has not fired yet.
    vi.resetModules();
    const fresh = (await import("../worker/proxy")).default;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const env: WorkerEnv = { PROXY_TOKEN: TOKEN };
    await fresh.fetch(proxyRequest({ token: TOKEN }), env);
    await fresh.fetch(proxyRequest({ token: TOKEN }), env);
    expect(warn.mock.calls.filter((call) => String(call[0]).includes("ALLOWED_HOSTS"))).toHaveLength(1);

    // With an allowlist configured there is nothing to warn about.
    warn.mockRestore();
    vi.resetModules();
    const configured = (await import("../worker/proxy")).default;
    const quiet = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await configured.fetch(proxyRequest({ token: TOKEN }), BASE_ENV);
    expect(quiet.mock.calls.filter((call) => String(call[0]).includes("ALLOWED_HOSTS"))).toHaveLength(0);
  });

  it("streams the upstream body through untouched", async () => {
    stubUpstream(() => new Response("data: {\"x\":1}\n\n", { status: 200, headers: { "Content-Type": "text/event-stream" } }));
    const response = await worker.fetch(proxyRequest({ token: TOKEN }), BASE_ENV);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/event-stream");
    expect(response.headers.get("X-Accel-Buffering")).toBe("no");
    await expect(response.text()).resolves.toBe("data: {\"x\":1}\n\n");
  });
});
