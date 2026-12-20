import { ConvexHttpClient } from "convex/browser";
import type { FunctionArgs } from "convex/server";
import { api } from "../../convex/_generated/api";
import { TELEMETRY, TRACKED_PAGES, boundedNumber, clip, parseEvents, record, validId } from "../../convex/telemetry";
import { isBotAgent } from "../../public/telemetry-core.js";

// Only the request, environment and background task hook come from Pages.
export interface Env {
  CONVEX_URL?: string;
  INGEST_KEY?: string;
}

interface Context {
  request: Request & { cf?: Record<string, unknown> };
  env: Env;
  waitUntil(task: Promise<unknown>): void;
}

function attribution(request: Context["request"]) {
  const cf = request.cf ?? {};
  return {
    ip: clip(request.headers.get("CF-Connecting-IP"), 64),
    country: clip(cf.country, 8),
    region: clip(cf.region, 64),
    city: clip(cf.city, 64),
    timezone: clip(cf.timezone, 64),
    asn: typeof cf.asn === "number" && Number.isFinite(cf.asn) ? cf.asn : undefined,
    asOrganization: clip(cf.asOrganization, 120),
    colo: clip(cf.colo, 16),
  };
}

async function forward(env: Env, args: Omit<FunctionArgs<typeof api.events.ingest>, "ingestKey">): Promise<void> {
  if (!env.CONVEX_URL || !env.INGEST_KEY) {
    return;
  }
  try {
    const client = new ConvexHttpClient(env.CONVEX_URL, { logger: false });
    await client.mutation(api.events.ingest, { ...args, ingestKey: env.INGEST_KEY });
  } catch {
    // Never log the payload or the backend error, which may echo arguments.
  }
}

async function readBody(request: Request): Promise<string | undefined> {
  if (Number(request.headers.get("content-length")) > TELEMETRY.maxBodyBytes) {
    return undefined;
  }
  const reader = request.body?.getReader();
  if (!reader) {
    return undefined;
  }
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        return text + decoder.decode();
      }
      bytes += value.byteLength;
      if (bytes > TELEMETRY.maxBodyBytes) {
        await reader.cancel();
        return undefined;
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

const noContent = () => new Response(null, { status: 204, headers: { "cache-control": "no-store" } });

export async function onRequest(ctx: Context): Promise<Response> {
  const { request, env } = ctx;
  try {
    if (
      request.method !== "POST" ||
      request.headers.get("sec-gpc") === "1" ||
      isBotAgent(request.headers.get("user-agent")) ||
      record(request.cf?.botManagement).verifiedBot === true
    ) {
      return noContent();
    }
    if (request.headers.get("origin") !== new URL(request.url).origin) {
      return noContent();
    }
    const fetchSite = request.headers.get("sec-fetch-site");
    if (fetchSite && fetchSite !== "same-origin") {
      return noContent();
    }
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return noContent();
    }
    const raw = await readBody(request);
    if (raw === undefined) {
      return noContent();
    }
    const payload = record(JSON.parse(raw));
    const { articleId, sessionId, visitorId } = payload;
    if (typeof articleId !== "string" || !TRACKED_PAGES.has(articleId) || !validId(sessionId) || !validId(visitorId)) {
      return noContent();
    }
    const events = parseEvents(payload.events);
    if (events.length === 0) {
      return noContent();
    }
    ctx.waitUntil(
      forward(env, {
        articleId,
        sessionId,
        visitorId,
        activeMs: boundedNumber(payload.activeMs, TELEMETRY.maxActiveMs),
        ...attribution(request),
        events,
      }),
    );
  } catch {
    // The response reveals nothing about parsing, configuration or the backend.
  }
  return noContent();
}
