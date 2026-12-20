import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
});

it("accepts the shared Clerk issuer and convex audience", async () => {
  vi.stubEnv("CLERK_ISSUER_URL", "https://issuer.invalid");
  vi.resetModules();
  const { default: config } = await import("../convex/auth.config");
  expect(config.providers).toEqual([{ domain: "https://issuer.invalid", applicationID: "convex" }]);
});

it("configures no authentication providers when the issuer is absent", async () => {
  vi.stubEnv("CLERK_ISSUER_URL", undefined);
  vi.resetModules();
  const { default: config } = await import("../convex/auth.config");
  expect(config.providers).toEqual([]);
});
