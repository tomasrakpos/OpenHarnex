/**
 * Client-address resolution for rate-limit bucketing.
 *
 * Regression guard for the Vercel collapse: before, only `cf-connecting-ip` was
 * trusted, so every caller on Vercel (or any non-Cloudflare runtime) shared the
 * single `unknown-client` bucket and per-IP limits became site-wide limits.
 */
import { describe, expect, it } from "vitest";
import { clientIp } from "../functions/api/security";

function req(headers: Record<string, string>): Request {
  return new Request("https://app.example.com/api/chat", { headers });
}

describe("clientIp", () => {
  it("trusts Cloudflare's cf-connecting-ip above everything else", () => {
    const request = req({
      "cf-connecting-ip": "203.0.113.7",
      "x-vercel-forwarded-for": "198.51.100.9",
      "x-real-ip": "192.0.2.4",
      "x-forwarded-for": "192.0.2.5",
    });
    expect(clientIp(request)).toBe("203.0.113.7");
    expect(clientIp(request, { VERCEL: "1", TRUST_PROXY: "true" })).toBe("203.0.113.7");
  });

  it("ignores x-vercel-forwarded-for unless the runtime is Vercel", () => {
    const request = req({ "x-vercel-forwarded-for": "198.51.100.9" });
    expect(clientIp(request)).toBe("unknown-client");
    expect(clientIp(request, { VERCEL: "0" })).toBe("unknown-client");
    expect(clientIp(request, { VERCEL: "1" })).toBe("198.51.100.9");
  });

  it("uses the last hop of the Vercel chain (the address Vercel observed)", () => {
    const request = req({ "x-vercel-forwarded-for": "1.1.1.1, 198.51.100.9" });
    expect(clientIp(request, { VERCEL: "1" })).toBe("198.51.100.9");
  });

  it("ignores spoofable proxy headers unless TRUST_PROXY is enabled", () => {
    const request = req({ "x-real-ip": "192.0.2.4", "x-forwarded-for": "10.0.0.1, 192.0.2.5" });
    expect(clientIp(request)).toBe("unknown-client");
    expect(clientIp(request, { TRUST_PROXY: "false" })).toBe("unknown-client");
    expect(clientIp(request, { TRUST_PROXY: "1" })).toBe("192.0.2.4");
  });

  it("falls back to the last x-forwarded-for hop behind a trusted proxy", () => {
    const request = req({ "x-forwarded-for": "10.0.0.1, 192.0.2.5" });
    expect(clientIp(request, { TRUST_PROXY: "true" })).toBe("192.0.2.5");
  });

  it("rejects values that are not addresses", () => {
    for (const value of ["evil.example.com", "1.2.3.4; DROP TABLE", "1.2.3.4 5.6.7.8", "x".repeat(80), ""]) {
      expect(clientIp(req({ "cf-connecting-ip": value }))).toBe("unknown-client");
      expect(clientIp(req({ "x-vercel-forwarded-for": value }), { VERCEL: "1" })).toBe("unknown-client");
      expect(clientIp(req({ "x-real-ip": value }), { TRUST_PROXY: "1" })).toBe("unknown-client");
    }
  });

  it("normalises IPv6 and casing", () => {
    expect(clientIp(req({ "cf-connecting-ip": "2001:DB8::1" }))).toBe("2001:db8::1");
  });

  it("returns unknown-client when no trusted header is present", () => {
    expect(clientIp(req({}))).toBe("unknown-client");
  });
});
