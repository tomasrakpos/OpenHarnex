// Mock (fake) sign-in gate for our own preview servers only.
//
// The instant "sign in with 5 credits" mock account is allowed when ALL of:
//   1. Supabase is NOT configured in the bundle (checked by the caller), and
//   2. either `vite` dev mode, OR a build made with VITE_PREVIEW_MOCK_AUTH=1
//      (`npm run build:preview`) that is served from a preview host
//      (localhost / 127.0.0.1 / *.e2b.app / *.e2b.dev).
// Production (Cloudflare Pages) builds run `npm run build` without the flag and
// with VITE_SUPABASE_* set, so the mock can never activate there.

/** Build-time flag; replaced with a literal by Vite, so prod builds drop it. */
export const PREVIEW_MOCK_AUTH_FLAG: boolean = import.meta.env.VITE_PREVIEW_MOCK_AUTH === "1";

const PREVIEW_HOST_SUFFIXES = [".e2b.app", ".e2b.dev"];

/** True for hostnames that only ever belong to our own preview sandboxes. */
export function isPreviewHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  if (!host) return false;
  if (host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1") return true;
  return PREVIEW_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/** Pure decision helper (unit-tested). */
export function decidePreviewMockAuth(input: {
  dev: boolean;
  flag: boolean;
  hostname: string | null;
}): boolean {
  if (input.dev) return true;
  if (!input.flag) return false;
  return input.hostname !== null && isPreviewHostname(input.hostname);
}

/** Whether this runtime may use the mock sign-in (Supabase check is separate). */
export function previewMockAuthAllowed(): boolean {
  return decidePreviewMockAuth({
    dev: import.meta.env.DEV,
    flag: PREVIEW_MOCK_AUTH_FLAG,
    hostname: typeof window !== "undefined" ? window.location.hostname : null,
  });
}
