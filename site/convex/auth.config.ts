// Without a configured issuer no Clerk token can sign in.
import type { AuthConfig } from "convex/server";

const issuer = process.env.CLERK_ISSUER_URL?.trim();
const config: AuthConfig = { providers: [] };
if (issuer) {
  config.providers.push({ domain: issuer, applicationID: "convex" });
}

export default config;
