/**
 * Abandoned credit holds must not stay open forever.
 *
 * `reserve_user_credits` releases a user's own stale holds lazily, but a user
 * who never returns leaves theirs open. `resolveAuth` therefore sweeps everyone's
 * stale holds in the background on a deterministic cadence.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveAuth, staleReservationSweepDue } from "../functions/api/_lib/auth";
import { flushBackground } from "../functions/api/_lib/background";
import { releaseStaleReservations } from "../functions/api/_lib/credits";

const ENV = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_ANON_KEY: "anon-key",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-test",
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("stale reservation sweeper", () => {
  it("returns null when the RPC is unavailable so callers can ignore it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("boom", { status: 500 })));
    await expect(releaseStaleReservations(ENV)).resolves.toBeNull();
  });

  it("returns the number of released holds", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) => new Response(JSON.stringify(3), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(releaseStaleReservations(ENV)).resolves.toBe(3);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("rpc/release_stale_credit_reservations");
  });

  it("is due exactly once every 50 authenticated requests", () => {
    const due = Array.from({ length: 100 }, () => staleReservationSweepDue());
    expect(due.filter(Boolean)).toHaveLength(2);
    expect(due[49]).toBe(true);
    expect(due[99]).toBe(true);
  });

  it("runs in the background from resolveAuth on the due request", async () => {
    const paths: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        const json = (body: unknown) =>
          new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
        if (url.endsWith("/auth/v1/user")) return json({ id: "user-1", email: "user@example.com" });
        if (url.includes("rpc/release_stale_credit_reservations")) {
          paths.push("sweep");
          return json(1);
        }
        if (url.includes("profiles?")) {
          return json([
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
          ]);
        }
        if (url.includes("app_settings")) return json([{ id: true, signup_open: true }]);
        if (url.includes("rpc/ensure_user_credits")) return json([{ balance: 5, granted: false }]);
        return json([]);
      }),
    );

    const request = new Request("https://app.example.com/api/session", {
      headers: { Authorization: "Bearer jwt" },
    });
    // The counter is process-wide: consume a due tick, then 49 ordinary ones,
    // so the resolveAuth call below is exactly the 50th.
    while (!staleReservationSweepDue()) {
      // advance to the next due request
    }
    for (let i = 0; i < 49; i += 1) staleReservationSweepDue();
    const context = await resolveAuth(request, ENV);
    expect(context?.profile.id).toBe("user-1");
    await flushBackground();
    expect(paths).toEqual(["sweep"]);
  });
});
