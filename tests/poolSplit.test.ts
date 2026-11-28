/**
 * Provider pool split (spec 4.2): hiding a provider from the public picker
 * (`is_public_selectable = false` / legacy `enabled = false`) must NOT remove
 * it from the router failover chain. Only `is_active_for_router = false`
 * (migration 0011) does that. Missing column (pre-0011) keeps it active.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isProviderRouterActive,
  resolveRouterForChat,
  type RoutersEnv,
} from "../functions/api/_lib/routersHandler";

const ENV: RoutersEnv = {
  SUPABASE_URL: "https://db.example.supabase.co",
  SUPABASE_ANON_KEY: "anon-key",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
};

afterEach(() => {
  vi.unstubAllGlobals();
});

const ROUTER = {
  id: "router-1",
  owner_user_id: null,
  provider_id: null,
  provider_ids: ["prov-1"],
  user_provider_id: null,
  user_provider_ids: [],
  name: "OpenHarnex Free",
  type: "free",
  enabled: true,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
};

const MEMBER = {
  id: "member-1",
  router_id: "router-1",
  catalog_model_id: "model-1",
  user_model_id: null,
  position: 0,
  enabled: true,
  created_at: "2026-01-01T00:00:00.000Z",
};

function installPoolMock(provider: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (!url.startsWith(`${ENV.SUPABASE_URL}/rest/v1/`)) {
        return new Response("unexpected upstream", { status: 599 });
      }
      const restPath = url.slice(`${ENV.SUPABASE_URL}/rest/v1/`.length);
      if (restPath.startsWith("routers?")) {
        return new Response(JSON.stringify([ROUTER]), { status: 200 });
      }
      if (restPath.startsWith("router_members?")) {
        return new Response(JSON.stringify([MEMBER]), { status: 200 });
      }
      if (restPath.startsWith("catalog_models?")) {
        return new Response(
          JSON.stringify([
            {
              id: "model-1",
              provider_id: "prov-1",
              upstream_id: "gpt-4o-mini",
              display_name: "Site GPT",
              context_window: 128000,
              capabilities: ["text"],
              tier: "free",
              pricing: "free",
              site_paid: false,
              enabled: true,
              upstream_verified: true,
              providers: provider,
            },
          ]),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }),
  );
}

describe("isProviderRouterActive", () => {
  it("treats a missing column / NULL / true as active and only explicit false as inactive", () => {
    expect(isProviderRouterActive(undefined)).toBe(false);
    expect(isProviderRouterActive({})).toBe(true);
    expect(isProviderRouterActive({ is_active_for_router: null })).toBe(true);
    expect(isProviderRouterActive({ is_active_for_router: true })).toBe(true);
    expect(isProviderRouterActive({ is_active_for_router: false })).toBe(false);
  });
});

describe("public-hidden providers keep serving the router pool", () => {
  it("resolves a free member whose provider is disabled for the public picker but active for the router", async () => {
    installPoolMock({
      id: "prov-1",
      name: "Site Provider",
      enabled: false,
      is_public_selectable: false,
      is_active_for_router: true,
    });
    const resolved = await resolveRouterForChat(ENV, "router-1", "user-1");
    expect(resolved?.members.map((m) => m.modelId)).toEqual(["model-1"]);
  });

  it("drops the member when the provider left the router pool (is_active_for_router = false)", async () => {
    installPoolMock({
      id: "prov-1",
      name: "Site Provider",
      enabled: true,
      is_public_selectable: true,
      is_active_for_router: false,
    });
    const resolved = await resolveRouterForChat(ENV, "router-1", "user-1");
    expect(resolved?.members).toEqual([]);
  });

  it("keeps the member on pre-0011 schema (flag missing → active)", async () => {
    installPoolMock({
      id: "prov-1",
      name: "Site Provider",
      enabled: false,
    });
    const resolved = await resolveRouterForChat(ENV, "router-1", "user-1");
    expect(resolved?.members.map((m) => m.modelId)).toEqual(["model-1"]);
  });
});
