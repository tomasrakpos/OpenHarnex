// Tests for the Phase 1 security hardening pass (SSRF, IDOR, token-in-URL,
// anonymous classifier spend, password reset, health probe, migration 0013).
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isPrivateHost, parseIpv6, safeFetch, validateProviderBaseUrl } from "../functions/api/_lib/urlGuard";
import { handleProxy } from "../functions/api/proxy";
import { handleConversations } from "../functions/api/_lib/conversationsHandler";
import { handleAuth } from "../functions/api/_lib/authHandlers";
import { handleHealth } from "../functions/api/_lib/healthHandler";
import { handlePreviewIntent } from "../functions/api/preview-intent";

const ENV = {
  SUPABASE_URL: "https://db.example.supabase.co",
  SUPABASE_ANON_KEY: "anon-key",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
};

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const CONV_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CONV_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const MSG_B = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

let ipSeq = 1;
function nextIp(): string {
  ipSeq += 1;
  return `203.0.113.${ipSeq % 250}`;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("isPrivateHost — IPv6 / alternate encodings (SSRF)", () => {
  it("blocks every private encoding that previously bypassed the guard", () => {
    for (const host of [
      "[::ffff:127.0.0.1]",
      "[::ffff:7f00:1]",
      "[::ffff:169.254.169.254]",
      "[::ffff:a9fe:a9fe]",
      "[::]",
      "::1",
      "[::127.0.0.1]",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "fec0::1",
      "ff02::1",
      "64:ff9b::a9fe:a9fe",
      "2002:a9fe:a9fe::1",
      "2001:db8::1",
      "metadata.google.internal",
      "metadata",
      "service.internal",
      "router.home.arpa",
      "localhost.",
      "224.0.0.1",
      "255.255.255.255",
      "198.18.0.1",
      "2130706433",
      "0x7f.1",
      "1::2::3",
      "zz::1",
    ]) {
      expect(isPrivateHost(host), host).toBe(true);
    }
  });

  it("keeps public hosts and addresses reachable", () => {
    for (const host of [
      "api.openai.com",
      "api.anthropic.com",
      "generativelanguage.googleapis.com",
      "8.8.8.8",
      "1.1.1.1",
      "2606:4700:4700::1111",
      "[2a00:1450:4001:80b::200e]",
      "2002:0808:0808::1",
      "100.63.0.1",
      "172.32.0.1",
    ]) {
      expect(isPrivateHost(host), host).toBe(false);
    }
  });

  it("parses IPv6 literals including embedded IPv4", () => {
    expect(parseIpv6("::1")).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
    expect(parseIpv6("::ffff:127.0.0.1")).toEqual([0, 0, 0, 0, 0, 0xffff, 0x7f00, 1]);
    expect(parseIpv6("fe80::1%eth0")).toEqual([0xfe80, 0, 0, 0, 0, 0, 0, 1]);
    expect(parseIpv6("1:2:3:4:5:6:7:8:9")).toBeNull();
    expect(parseIpv6("example.com")).toBeNull();
  });

  it("validateProviderBaseUrl rejects the bypass hosts after WHATWG URL normalization", () => {
    for (const raw of [
      "https://[::ffff:127.0.0.1]/v1",
      "https://[::ffff:169.254.169.254]/latest",
      "https://[fd00::1]/v1",
      "https://[fe80::1]/v1",
      "https://metadata.google.internal/computeMetadata/v1",
      "https://0x7f.1/v1",
      "https://2130706433/v1",
    ]) {
      expect(validateProviderBaseUrl(raw).ok, raw).toBe(false);
    }
    expect(validateProviderBaseUrl("https://api.openai.com/v1").ok).toBe(true);
  });
});

describe("safeFetch — initial target validation", () => {
  it("refuses a private or insecure initial target without ever calling fetch", async () => {
    const fetchMock = vi.fn(async () => new Response("secret"));
    vi.stubGlobal("fetch", fetchMock);
    for (const target of [
      "https://[::ffff:127.0.0.1]/v1/models",
      "https://169.254.169.254/latest/meta-data",
      "http://api.example.com/v1/models",
      "https://api.example.com:8443/v1/models",
      "https://user:pass@api.example.com/v1/models",
    ]) {
      await expect(safeFetch(new URL(target), { method: "GET" }), target).rejects.toThrow();
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("still fetches a public https target", async () => {
    const fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await safeFetch(new URL("https://api.example.com/v1/models"), { method: "GET" });
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("/api/proxy uses the shared IPv6-aware guard", () => {
  it("blocks an IPv4-mapped IPv6 loopback target", async () => {
    const fetchMock = vi.fn(async () => new Response("secret"));
    vi.stubGlobal("fetch", fetchMock);
    const target = "https://[::ffff:127.0.0.1]/v1/models";
    const res = await handleProxy(new Request(`http://localhost/api/proxy?url=${encodeURIComponent(target)}`));
    expect(res.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

function conversationsFetchMock(opts: {
  conversationOwner?: Record<string, string>;
  messageConversation?: Record<string, string>;
}) {
  const calls: { url: string; method: string; body?: string }[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method, body: typeof init?.body === "string" ? init.body : undefined });
    if (url.endsWith("/auth/v1/user")) {
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      if (auth !== "Bearer jwt-a") return json({ msg: "invalid" }, 401);
      return json({ id: USER_A, email: "a@example.com" });
    }
    if (url.includes("/rest/v1/profiles") && method === "GET") {
      return json([
        {
          id: USER_A,
          email: "a@example.com",
          display_name: "A",
          role: "user",
          status: "active",
          credits: 5,
          last_seen_at: new Date().toISOString(),
        },
      ]);
    }
    if (url.includes("/rest/v1/conversations?select=user_id&id=eq.")) {
      const id = decodeURIComponent(url.split("id=eq.")[1]?.split("&")[0] ?? "");
      const owner = opts.conversationOwner?.[id];
      return json(owner ? [{ user_id: owner }] : []);
    }
    if (url.includes("/rest/v1/conversations?select=*&id=eq.")) {
      const id = decodeURIComponent(url.split("id=eq.")[1]?.split("&")[0] ?? "");
      const owner = opts.conversationOwner?.[id];
      return json(owner === USER_A ? [{ id, user_id: USER_A, title: "t" }] : []);
    }
    if (url.includes("/rest/v1/messages?select=conversation_id&id=eq.")) {
      const id = decodeURIComponent(url.split("id=eq.")[1]?.split("&")[0] ?? "");
      const conv = opts.messageConversation?.[id];
      return json(conv ? [{ conversation_id: conv }] : []);
    }
    if (method === "POST" && url.includes("/rest/v1/conversations?on_conflict=id")) {
      return json(JSON.parse(String(init?.body ?? "[]")), 201);
    }
    if (method === "POST" && url.includes("/rest/v1/messages?on_conflict=id")) {
      return json(JSON.parse(String(init?.body ?? "[]")), 201);
    }
    return json([]);
  });
  vi.stubGlobal("fetch", fn);
  return { calls };
}

function convRequest(pathname: string, init: { method?: string; body?: unknown; token?: string | null } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json", "cf-connecting-ip": nextIp() };
  if (init.token !== null) headers.Authorization = `Bearer ${init.token ?? "jwt-a"}`;
  return new Request(`https://app.example.com${pathname}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

describe("conversations — upsert IDOR and token-in-URL", () => {
  it("rejects creating a conversation with an id that belongs to another user (409, no write)", async () => {
    const { calls } = conversationsFetchMock({ conversationOwner: { [CONV_B]: USER_B } });
    const res = await handleConversations(
      convRequest("/api/conversations", { method: "POST", body: { id: CONV_B, title: "hijack" } }),
      ENV,
    );
    expect(res.status).toBe(409);
    expect(calls.some((c) => c.method === "POST" && c.url.includes("conversations?on_conflict=id"))).toBe(false);
  });

  it("still allows a new id and re-saving the caller's own conversation", async () => {
    conversationsFetchMock({ conversationOwner: { [CONV_A]: USER_A } });
    const own = await handleConversations(
      convRequest("/api/conversations", { method: "POST", body: { id: CONV_A, title: "mine" } }),
      ENV,
    );
    expect(own.status).toBe(201);
    const fresh = await handleConversations(
      convRequest("/api/conversations", { method: "POST", body: { title: "new" } }),
      ENV,
    );
    expect(fresh.status).toBe(201);
  });

  it("rejects a message id that already lives in another conversation (409, no write)", async () => {
    const { calls } = conversationsFetchMock({
      conversationOwner: { [CONV_A]: USER_A, [CONV_B]: USER_B },
      messageConversation: { [MSG_B]: CONV_B },
    });
    const res = await handleConversations(
      convRequest(`/api/conversations/${CONV_A}/messages`, {
        method: "POST",
        body: { id: MSG_B, role: "user", content: "moved" },
      }),
      ENV,
    );
    expect(res.status).toBe(409);
    expect(calls.some((c) => c.method === "POST" && c.url.includes("messages?on_conflict=id"))).toBe(false);
  });

  it("ignores ?access_token= on normal routes (requires the Authorization header)", async () => {
    const { calls } = conversationsFetchMock({ conversationOwner: { [CONV_A]: USER_A } });
    const res = await handleConversations(convRequest("/api/conversations?access_token=jwt-a", { token: null }), ENV);
    expect(res.status).toBe(401);
    expect(calls.some((c) => c.url.endsWith("/auth/v1/user"))).toBe(false);
  });

  it("accepts ?access_token= only for the sendBeacon interrupt route", async () => {
    conversationsFetchMock({ conversationOwner: { [CONV_A]: USER_A } });
    const res = await handleConversations(
      convRequest(`/api/conversations/${CONV_A}/interrupt?access_token=jwt-a`, {
        method: "POST",
        token: null,
        body: { content: "partial" },
      }),
      ENV,
    );
    expect(res.status).toBe(200);
  });
});

describe("/api/preview-intent — anonymous callers cannot spend the server classifier", () => {
  const CLASSIFIER_ENV = {
    ...ENV,
    SKILL_CLASSIFIER_BASE_URL: "https://classifier.example.com/v1",
    SKILL_CLASSIFIER_API_KEY: "sk-server-classifier",
  };
  const body = { skillMode: "auto", messages: [{ role: "user", content: "build me a landing page for a bakery" }] };

  it("does not call the classifier for an anonymous request when accounts are enabled", async () => {
    const fetchMock = vi.fn(async (_input: unknown) =>
      json({ choices: [{ message: { content: "{\"category\":\"website\"}" } }] }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const res = await handlePreviewIntent(
      new Request("https://app.example.com/api/preview-intent", {
        method: "POST",
        headers: { "Content-Type": "application/json", "cf-connecting-ip": nextIp() },
        body: JSON.stringify(body),
      }),
      CLASSIFIER_ENV,
    );
    expect(res.status).toBe(200);
    const classifierCalls = fetchMock.mock.calls.filter((args) => String(args[0]).includes("classifier.example.com"));
    expect(classifierCalls).toHaveLength(0);
  });

  it("does call the classifier for a signed-in request", async () => {
    const fetchMock = vi.fn(async (input: unknown) =>
      String(input).endsWith("/auth/v1/user")
        ? json({ id: USER_A, email: "a@example.com" })
        : json({ choices: [{ message: { content: "{\"category\":\"website\",\"confidence\":0.9}" } }] }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const res = await handlePreviewIntent(
      new Request("https://app.example.com/api/preview-intent", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer jwt-a", "cf-connecting-ip": nextIp() },
        body: JSON.stringify(body),
      }),
      CLASSIFIER_ENV,
    );
    expect(res.status).toBe(200);
    const classifierCalls = fetchMock.mock.calls.filter((args) => String(args[0]).includes("classifier.example.com"));
    expect(classifierCalls).toHaveLength(1);
  });

  it("keeps working with an empty env (self-hosted, no Supabase)", async () => {
    const res = await handlePreviewIntent(
      new Request("https://app.example.com/api/preview-intent", {
        method: "POST",
        headers: { "Content-Type": "application/json", "cf-connecting-ip": nextIp() },
        body: JSON.stringify(body),
      }),
      {},
    );
    expect(res.status).toBe(200);
  });
});

describe("POST /api/auth/reset", () => {
  function resetRequest(email: unknown) {
    return new Request("https://app.example.com/api/auth/reset", {
      method: "POST",
      headers: { "Content-Type": "application/json", "cf-connecting-ip": nextIp() },
      body: JSON.stringify({ email }),
    });
  }

  it("calls Supabase recover with a same-origin redirect and returns a generic message", async () => {
    const fetchMock = vi.fn(async () => json({}));
    vi.stubGlobal("fetch", fetchMock);
    const res = await handleAuth(resetRequest("Someone@Example.com"), ENV);
    expect(res.status).toBe(200);
    const payload = (await res.json()) as { data: { message: string } };
    expect(payload.data.message).toMatch(/If an account exists/);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      `https://db.example.supabase.co/auth/v1/recover?redirect_to=${encodeURIComponent("https://app.example.com/")}`,
    );
    expect(JSON.parse(String(init.body))).toEqual({ email: "someone@example.com" });
  });

  it("returns the same 200 when Supabase errors (no account enumeration)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ msg: "User not found" }, 400)));
    const res = await handleAuth(resetRequest("missing@example.com"), ENV);
    expect(res.status).toBe(200);
  });

  it("validates the email and reports unconfigured deployments", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({})));
    expect((await handleAuth(resetRequest("not-an-email"), ENV)).status).toBe(400);
    expect((await handleAuth(resetRequest("a@example.com"), {})).status).toBe(503);
  });
});

describe("GET /api/health", () => {
  it("reports ok without leaking configuration when Supabase is not configured", async () => {
    const res = await handleHealth(new Request("https://app.example.com/api/health"), {});
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ status: "ok", checks: { database: "unconfigured" } });
    expect(JSON.stringify(body)).not.toMatch(/supabase\.co|key/i);
  });

  it("returns 503 when the database is unreachable and 200 when healthy", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("down"); }));
    const down = await handleHealth(new Request("https://app.example.com/api/health"), ENV);
    expect(down.status).toBe(503);
    vi.stubGlobal("fetch", vi.fn(async () => json({ name: "GoTrue" })));
    const up = await handleHealth(new Request("https://app.example.com/api/health"), ENV);
    expect(up.status).toBe(200);
  });

  it("rejects non-GET methods", async () => {
    const res = await handleHealth(new Request("https://app.example.com/api/health", { method: "POST" }), {});
    expect(res.status).toBe(405);
  });
});

describe("migration 0013 security hardening", () => {
  const sql = readFileSync(
    path.resolve(process.cwd(), "supabase/migrations/0013_security_hardening.sql"),
    "utf8",
  ).toLowerCase();

  it("closes the profiles escalation, JWT-metadata admin check and user_providers exposure", () => {
    expect(sql).toContain('drop policy if exists "users access own profile" on public.profiles');
    expect(sql).toContain("revoke insert, delete");
    expect(sql).toContain("grant update (display_name) on public.profiles to authenticated");
    expect(sql).toContain('drop policy if exists "users access own providers" on public.user_providers');
    expect(sql).toContain("revoke all on public.user_providers from anon, authenticated");
    expect(sql).toContain("using (public.is_admin())");
    expect(sql).not.toMatch(/create policy[^;]*user_metadata/);
    expect(sql).toContain("perform public.ensure_user_credits(new.id, v_signup)");
  });

  it("contains no destructive statements", () => {
    expect(sql).not.toMatch(/drop\s+table/);
    expect(sql).not.toMatch(/truncate\s+(table\s+)?public\./);
    expect(sql).not.toMatch(/disable\s+row\s+level\s+security/);
    expect(sql).not.toMatch(/drop\s+column/);
    expect(sql).not.toMatch(/delete\s+from/);
  });
});
