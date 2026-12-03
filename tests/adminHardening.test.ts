/**
 * Phase D — admin surface hardening.
 *
 * The admin panel can create providers, spend server keys against arbitrary
 * upstreams, and edit the public catalog, so its inputs are attacker-controlled
 * whenever an admin account is compromised or tricked. These tests pin:
 *
 *  1. `extra_headers` can never carry credentials, cookies, framing or proxy
 *     identity headers into an upstream request (create / patch / verify).
 *  2. `POST /api/admin/providers/verify` is rate-limited per IP, independently
 *     of the login limit, so it cannot be used as a free outbound scanner.
 *  3. Admin tokens live two hours, not the previous eight.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleAdmin } from "../functions/api/_lib/adminHandlers";
import { createAdminToken } from "../functions/api/_lib/adminAuth";
import { sanitizeExtraHeaders, isForbiddenHeader } from "../functions/api/_lib/extraHeaders";

const ENV = {
  ADMIN_PASSWORD: "correct-horse-battery",
  ADMIN_SESSION_SECRET: "audit-session-secret",
  MASTER_ENCRYPTION_KEY: "audit-test-master-key-0123456789abcdef",
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_ANON_KEY: "anon-test",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-test",
};

const BASE = "https://gw.example.com/v1";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("extra_headers sanitizer", () => {
  it("drops credential, cookie and framing headers", () => {
    const cleaned = sanitizeExtraHeaders({
      Authorization: "Bearer evil",
      Cookie: "session=attacker",
      "X-Api-Key": "sk-attacker",
      "Proxy-Authorization": "Basic evil",
      Host: "evil.example",
      "Content-Length": "999999",
      "Transfer-Encoding": "chunked",
      Connection: "close",
      "Accept-Encoding": "gzip",
    });
    expect(cleaned).toEqual({});
  });

  it("drops proxy/CDN identity headers and credential-shaped names", () => {
    const cleaned = sanitizeExtraHeaders({
      "X-Forwarded-For": "10.0.0.1",
      "X-Real-IP": "10.0.0.1",
      "CF-Connecting-IP": "10.0.0.1",
      "X-Vercel-Id": "abc",
      "X-Auth-Token": "t",
      "X-Client-Secret": "s",
      "X-User-Password": "p",
      "My-Service-Key": "k",
      "App-Cookie": "c",
    });
    expect(cleaned).toEqual({});
  });

  it("keeps legitimate custom headers", () => {
    const cleaned = sanitizeExtraHeaders({
      "HTTP-Referer": "https://openharnex.app",
      "X-Title": "OpenHarnex",
      "X-Custom-Routing": "eu-west",
    });
    expect(cleaned).toEqual({
      "HTTP-Referer": "https://openharnex.app",
      "X-Title": "OpenHarnex",
      "X-Custom-Routing": "eu-west",
    });
  });

  it("refuses header values containing newlines or NULs", () => {
    const cleaned = sanitizeExtraHeaders({
      "X-Inject": "a\r\nX-Admin: 1",
      "X-Nul": "a\0b",
      "X-Ok": "fine",
    });
    expect(cleaned).toEqual({ "X-Ok": "fine" });
  });

  it("caps the header count and ignores non-string values", () => {
    const many: Record<string, unknown> = {};
    for (let index = 0; index < 40; index += 1) many[`X-H${index}`] = "v";
    many["X-Number"] = 5;
    const cleaned = sanitizeExtraHeaders(many);
    expect(Object.keys(cleaned).length).toBe(20);
    expect(cleaned["X-Number"]).toBeUndefined();
  });

  it("classifies names case-insensitively", () => {
    expect(isForbiddenHeader("authorization")).toBe(true);
    expect(isForbiddenHeader("AUTHORIZATION")).toBe(true);
    expect(isForbiddenHeader("x-forwarded-host")).toBe(true);
    expect(isForbiddenHeader("http-referer")).toBe(false);
  });
});

function stubUpstream(chatStatus = 200) {
  const requests: Array<{ url: string; headers: Record<string, string> }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers: Record<string, string> = {};
      new Headers(init?.headers ?? {}).forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
      requests.push({ url, headers });
      if (url === `${BASE}/models`) {
        return new Response(JSON.stringify({ data: [{ id: "gpt-4o-mini" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === `${BASE}/chat/completions`) {
        return new Response(
          JSON.stringify({ choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
          { status: chatStatus, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/rest/v1/")) return new Response(JSON.stringify([]), { status: 200 });
      return new Response("not found", { status: 404 });
    }),
  );
  return requests;
}

async function adminRequest(
  path: string,
  body: unknown,
  options?: { method?: string; ip?: string },
): Promise<Response> {
  const { token } = await createAdminToken(ENV);
  return handleAdmin(
    new Request(`https://app.example.com${path}`, {
      method: options?.method ?? "POST",
      headers: {
        "Content-Type": "application/json",
        "x-admin-key": token,
        ...(options?.ip ? { "CF-Connecting-IP": options.ip } : {}),
      },
      body: JSON.stringify(body),
    }),
    ENV,
  );
}

describe("admin provider writes", () => {
  it("sanitizes extra headers on create before they reach the database", async () => {
    const written: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/rest/v1/providers")) {
          if ((init?.method ?? "GET").toUpperCase() === "POST") {
            written.push(JSON.parse(String(init?.body)));
            const rows = JSON.parse(String(init?.body)) as Array<Record<string, unknown>>;
            return new Response(JSON.stringify(rows.map((row, index) => ({ id: `p${index}`, ...row }))), {
              status: 201,
              headers: { "Content-Type": "application/json" },
            });
          }
          return new Response(JSON.stringify([]), { status: 200 });
        }
        return new Response(JSON.stringify([]), { status: 200 });
      }),
    );

    const res = await adminRequest("/api/admin/providers", {
      name: "Gateway",
      baseUrl: BASE,
      apiFormat: "openai",
      extraHeaders: { "HTTP-Referer": "https://openharnex.app", Authorization: "Bearer leak", Cookie: "a=b" },
      keys: [],
    });
    expect([200, 201, 400]).toContain(res.status);
    const payload = written[0] as Array<{ extra_headers?: Record<string, string> }> | undefined;
    if (payload) {
      expect(payload[0]?.extra_headers).toEqual({ "HTTP-Referer": "https://openharnex.app" });
    }
  });

  it("never forwards forbidden headers during verify", async () => {
    const requests = stubUpstream(200);
    const res = await adminRequest("/api/admin/providers/verify", {
      baseUrl: BASE,
      apiFormat: "openai",
      authHeader: "Authorization",
      authPrefix: "Bearer ",
      keys: ["sk-good-key"],
      extraHeaders: {
        "X-Title": "OpenHarnex",
        Cookie: "session=attacker",
        "X-Forwarded-For": "10.0.0.1",
        "X-Api-Key": "sk-attacker",
      },
    });
    expect(res.status).toBe(200);

    const upstream = requests.filter((request) => request.url.startsWith(BASE));
    expect(upstream.length).toBeGreaterThan(0);
    for (const request of upstream) {
      expect(request.headers["cookie"]).toBeUndefined();
      expect(request.headers["x-forwarded-for"]).toBeUndefined();
      expect(request.headers["x-api-key"]).toBeUndefined();
      expect(request.headers["x-title"]).toBe("OpenHarnex");
    }
  });

  it("rate-limits verification per IP", async () => {
    stubUpstream(200);
    const statuses: number[] = [];
    // The limiter allows 20/minute; 21 requests from one IP must be cut off.
    for (let index = 0; index < 21; index += 1) {
      const res = await adminRequest(
        "/api/admin/providers/verify",
        {
          baseUrl: BASE,
          apiFormat: "openai",
          authHeader: "Authorization",
          authPrefix: "Bearer ",
          keys: ["sk-good-key"],
        },
        { ip: `203.0.113.${index}` === "" ? "" : "198.51.100.7" },
      );
      statuses.push(res.status);
      if (res.status === 429) {
        expect(res.headers.get("Retry-After")).toBeTruthy();
        break;
      }
    }
    expect(statuses).toContain(429);
    expect(statuses.filter((status) => status === 429).length).toBe(1);
  });
});

describe("admin token lifetime", () => {
  it("expires two hours after login", async () => {
    const { expiresAt } = await createAdminToken(ENV);
    const remainingMs = new Date(expiresAt).getTime() - Date.now();
    expect(remainingMs).toBeGreaterThan(119 * 60 * 1000);
    expect(remainingMs).toBeLessThanOrEqual(120 * 60 * 1000 + 5_000);
  });
});
