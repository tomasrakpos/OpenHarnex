import { describe, it, expect } from "vitest";
import { isCreditSiteProvider } from "@/stores/chats";
import { SERVER_PROVIDER_ID, DEMO_PROVIDER_ID } from "@/stores/catalog";

describe("isCreditSiteProvider (credit gate)", () => {
  it("treats the server/site provider as credit-consuming", () => {
    expect(isCreditSiteProvider(SERVER_PROVIDER_ID)).toBe(true);
  });

  it("treats the dev demo provider as credit-consuming in DEV", () => {
    expect(import.meta.env.DEV ? isCreditSiteProvider(DEMO_PROVIDER_ID) : true).toBe(true);
  });

  it("never consumes credits for user-added providers", () => {
    expect(isCreditSiteProvider("prov_user_abc123")).toBe(false);
    expect(isCreditSiteProvider("prov_openrouter")).toBe(false);
    expect(isCreditSiteProvider("prov_custom_1")).toBe(false);
  });

  it("never consumes credits for routers (server re-checks site routers)", () => {
    expect(isCreditSiteProvider("router")).toBe(false);
  });
});
