import { resolve } from "path";
import { createConvexClient, loadEnvLocal, resolveConvexUrl } from "@openworks/node";

const ROOT = resolve(import.meta.dirname, "..");
const local = loadEnvLocal(ROOT);
const url = resolveConvexUrl(ROOT, process.env, local);
if (!url) throw new Error("Set CONVEX_URL or CONVEX_DEPLOYMENT in the environment or the checkout's .env.local");

// How the scripts that are run by hand reach the backend. Each used to start
// the convex CLI for itself and left out the service key, which every public
// function asks for.
export const convex = createConvexClient({
  url,
  serviceKey: process.env.OPENWORKS_SERVICE_KEY || local.OPENWORKS_SERVICE_KEY,
  timeoutMs: 60_000,
});
