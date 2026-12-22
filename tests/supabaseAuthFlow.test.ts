// Regression: the desktop (PKCE) sign-in flow changed the shared Supabase
// client's auth config. The web Google sign-in must keep working under the
// same config — PKCE with detectSessionInUrl exchanges the returned ?code=
// on the way back from Google on BOTH surfaces. If this test breaks, web
// login needs a deliberate re-check (see docs/SKYHARNESS_TESTING.md).
import { beforeEach, describe, expect, it, vi } from "vitest";

const createClient = vi.fn((..._args: unknown[]) => ({ auth: {} }));

vi.mock("@supabase/supabase-js", () => ({
  createClient: (...args: unknown[]) => createClient(...args),
}));

describe("supabase auth client config", () => {
  beforeEach(() => {
    createClient.mockClear();
    vi.resetModules();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubEnv("VITE_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-test-key");
  });

  it("uses PKCE with detectSessionInUrl (web + desktop share one flow)", async () => {
    const { getSupabaseAsync } = await import("@/lib/supabase");
    const client = await getSupabaseAsync();
    expect(client).not.toBeNull();
    expect(createClient).toHaveBeenCalledTimes(1);
    const call = createClient.mock.calls[0] as [string, string, { auth: Record<string, unknown> }];
    expect(call[2].auth.flowType).toBe("pkce");
    expect(call[2].auth.detectSessionInUrl).toBe(true);
    expect(call[2].auth.persistSession).toBe(true);
    expect(call[2].auth.autoRefreshToken).toBe(true);
  });

  it("stays disabled without Supabase env (BYOK installs)", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "");
    const { getSupabaseAsync, supabaseConfigured } = await import("@/lib/supabase");
    expect(supabaseConfigured()).toBe(false);
    expect(await getSupabaseAsync()).toBeNull();
    expect(createClient).not.toHaveBeenCalled();
  });
});
