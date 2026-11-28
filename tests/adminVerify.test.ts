/**
 * Admin pre-save provider verification (`POST /api/admin/providers/verify`).
 *
 * The admin panel must never persist a provider whose URL or keys were not
 * just probed live. These tests exercise the real handler end-to-end with a
 * mocked upstream:
 *   online   — /models 200 + 1-token chat probe 200  → 🟢 status "online"
 *   offline  — /models 200 (public catalog) + chat 401 → 🔴 status "offline"
 *   no keys  — rejected before any upstream call        → 400
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleAdmin } from "../functions/api/_lib/adminHandlers";
import { createAdminToken } from "../functions/api/_lib/adminAuth";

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
});

function stubUpstream(chatStatus: number) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url === `${BASE}/models`) {
        // Public catalog — any key (even none) can list models.
        return new Response(JSON.stringify({ data: [{ id: "gpt-4o-mini" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === `${BASE}/chat/completions`) {
        return new Response(
          chatStatus === 200
            ? JSON.stringify({
                choices: [{ message: { content: "ok" } }],
                usage: { prompt_tokens: 1, completion_tokens: 1 },
              })
            : JSON.stringify({ error: { message: "Invalid API key." } }),
          { status: chatStatus, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/rest/v1/")) {
        // No Supabase expectations in these tests.
        return new Response(JSON.stringify([]), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }),
  );
  return calls;
}

async function verifyRequest(body: unknown): Promise<Response> {
  const { token } = await createAdminToken(ENV);
  return handleAdmin(
    new Request("https://app.example.com/api/admin/providers/verify", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-admin-key": token,
      },
      body: JSON.stringify(body),
    }),
    ENV,
  );
}

describe("POST /api/admin/providers/verify", () => {
  it("reports 🟢 online for a healthy key + URL", async () => {
    stubUpstream(200);
    const res = await verifyRequest({
      baseUrl: BASE,
      apiFormat: "openai",
      authHeader: "Authorization",
      authPrefix: "Bearer ",
      keys: ["sk-good-key"],
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: {
        status: string;
        latencyMs: number | null;
        message: string;
        keyHealth: { ok: boolean; status: string };
        models: Array<{ id: string }>;
      };
    };
    expect(body.data.status).toBe("online");
    expect(body.data.keyHealth.ok).toBe(true);
    expect(body.data.models.map((m) => m.id)).toContain("gpt-4o-mini");
  });

  it("reports 🔴 offline when the public /models list works but chat rejects the key", async () => {
    stubUpstream(401);
    const res = await verifyRequest({
      baseUrl: BASE,
      apiFormat: "openai",
      authHeader: "Authorization",
      authPrefix: "Bearer ",
      keys: ["sk-bad-key"],
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: {
        status: string;
        keyHealth: { ok: boolean; httpStatus?: number };
      };
    };
    expect(body.data.status).toBe("offline");
    expect(body.data.keyHealth.ok).toBe(false);
    expect(body.data.keyHealth.httpStatus).toBe(401);
  });

  it("rejects the probe outright when no key is provided", async () => {
    stubUpstream(200);
    const res = await verifyRequest({
      baseUrl: BASE,
      apiFormat: "openai",
      keys: [],
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe("no_key");
  });

  it("rejects invalid base URLs before touching the network", async () => {
    stubUpstream(200);
    const res = await verifyRequest({
      baseUrl: "http://169.254.169.254/latest/meta-data",
      apiFormat: "openai",
      keys: ["sk-any"],
    });
    expect(res.status).toBe(400);
  });

  it("requires the admin gate (no token → not 200)", async () => {
    stubUpstream(200);
    const res = await handleAdmin(
      new Request("https://app.example.com/api/admin/providers/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseUrl: BASE, apiFormat: "openai", keys: ["sk-good-key"] }),
      }),
      ENV,
    );
    expect(res.status).not.toBe(200);
  });
});
