import { v } from "convex/values";
import { internalMutation, mutation } from "./_generated/server";
import type { MutationCtx } from "./_generated/server";
import { requireIngestKey } from "./auth";
import { TELEMETRY, TRACKED_PAGES, boundedNumber, clip, parseEvents, record, stringMap, validId } from "./telemetry";

const eventValidator = v.object({
  type: v.string(),
  ts: v.number(),
  target: v.optional(v.string()),
  value: v.optional(v.union(v.number(), v.string())),
  meta: v.optional(v.any()),
});

/** Shared, transactional limits survive cold starts and client ID rotation. */
async function takeQuota(ctx: MutationCtx, ip: string | undefined, count: number, now: number): Promise<boolean> {
  const daily = "global";
  const limits = [
    {
      key: daily,
      windowMs: 86400000,
      batches: TELEMETRY.globalBatchesPerDay,
      events: TELEMETRY.globalEventsPerDay,
    },
    {
      key: `ip:${ip ?? "unknown"}`,
      windowMs: 3600000,
      batches: TELEMETRY.ipBatchesPerHour,
      events: TELEMETRY.ipEventsPerHour,
    },
  ];
  const updates = [];
  for (const limit of limits) {
    const row = await ctx.db
      .query("telemetryQuotas")
      .withIndex("by_key", (q) => q.eq("key", limit.key))
      .unique();
    const windowStart = Math.floor(now / limit.windowMs) * limit.windowMs;
    let current;
    if (row?.windowStart === windowStart) {
      current = row;
    }
    const batches = (current?.batches ?? 0) + 1;
    const events = (current?.events ?? 0) + count;
    if (batches > limit.batches || events > limit.events) {
      return false;
    }
    updates.push({
      row,
      value: {
        key: limit.key,
        windowStart,
        batches,
        events,
        expiresAt: windowStart + 2 * limit.windowMs,
      },
    });
  }
  // No writes on rejection, including no new per-IP rows after the global cap.
  for (const { row, value } of updates) {
    if (row) {
      await ctx.db.patch(row._id, value);
    } else {
      await ctx.db.insert("telemetryQuotas", value);
    }
  }
  return true;
}

/** Only the Pages Function holds the ingest key and supplies edge attribution. */
export const ingest = mutation({
  args: {
    ingestKey: v.string(),
    articleId: v.string(),
    sessionId: v.string(),
    visitorId: v.string(),
    country: v.optional(v.string()),
    region: v.optional(v.string()),
    city: v.optional(v.string()),
    ip: v.optional(v.string()),
    latitude: v.optional(v.number()),
    longitude: v.optional(v.number()),
    timezone: v.optional(v.string()),
    asn: v.optional(v.number()),
    asOrganization: v.optional(v.string()),
    colo: v.optional(v.string()),
    owner: v.optional(v.boolean()),
    // Engaged time as of this batch. Sent every flush so a session whose exit
    // beacon never lands still records the time it earned.
    activeMs: v.optional(v.number()),
    events: v.array(eventValidator),
  },
  handler: async (ctx, args) => {
    await requireIngestKey(args.ingestKey);
    const now = Date.now();
    const events = parseEvents(args.events, now);
    if (events.length === 0) {
      return { accepted: 0 };
    }
    const { articleId, sessionId, visitorId } = args;
    if (!TRACKED_PAGES.has(articleId) || !validId(sessionId) || !validId(visitorId)) {
      return { accepted: 0 };
    }
    const session = await ctx.db
      .query("sessions")
      .withIndex("by_session_article", (q) => q.eq("sessionId", sessionId).eq("articleId", articleId))
      .unique();
    const base = session?.eventCount ?? 0;
    // A tab can visit several pages but belongs to a single visitor.
    const existing =
      session ??
      (await ctx.db
        .query("sessions")
        .withIndex("by_session_article", (q) => q.eq("sessionId", sessionId))
        .first());
    if (existing && existing.visitorId !== visitorId) {
      return { accepted: 0 };
    }
    if (base + events.length > TELEMETRY.maxSessionEvents) {
      return { accepted: 0 };
    }
    const expiresAt = session?.expiresAt ?? now + TELEMETRY.retentionMs;
    if (expiresAt <= now) {
      return { accepted: 0 };
    }
    // A repeated beacon does not need another set of event rows. Keep only a
    // fixed-size fingerprint on the session rather than an unbounded ID table.
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(events)));
    const batchHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    if (session?.lastBatchHash === batchHash) {
      return { accepted: 0 };
    }
    const ip = clip(args.ip, 64);
    if (!(await takeQuota(ctx, ip, events.length, now))) {
      return { accepted: 0 };
    }
    const timestamps = events.map((event) => event.ts);
    const firstTs = Math.min(...timestamps);
    const lastTs = Math.max(...timestamps);
    const pageview = events.find((event) => event.type === "pageview");
    const pageviewMeta = record(pageview?.meta);
    const exit = events.filter((event) => event.type === "exit").pop();
    const exitMeta = record(exit?.meta);
    const scrollMarks = events
      .filter((event) => event.type === "scroll")
      .map((event) => Number(event.value))
      .filter(Number.isFinite);
    const batchScroll = boundedNumber(Math.max(0, Number(exitMeta.maxScroll) || 0, ...scrollMarks), 100);
    // Client timestamps cannot manufacture elapsed time. The first flush gets
    // one tracker interval of grace; subsequent batches use server row time.
    const activeCeiling = Math.min(
      TELEMETRY.maxActiveMs,
      Math.max(0, now - (session?._creationTime ?? now)) + TELEMETRY.initialActiveMs,
    );
    const batchActiveMs = Math.max(
      boundedNumber(args.activeMs, activeCeiling),
      ...events.filter((event) => event.type === "exit").map((event) => boundedNumber(event.value, activeCeiling)),
    );
    // eventCount is per page. Sequence numbers span the entire tab, so
    // moving between pages does not reset the order in flow and sessionJourney.
    const last = await ctx.db
      .query("events")
      .withIndex("by_session_seq", (q) => q.eq("sessionId", sessionId))
      .order("desc")
      .first();
    const nextSeq = (last?.seq ?? -1) + 1;
    for (const [index, event] of events.entries()) {
      let value = event.value;
      if (event.type === "exit") {
        value = boundedNumber(event.value, activeCeiling);
      }
      await ctx.db.insert("events", {
        sessionId,
        articleId,
        seq: nextSeq + index,
        ts: event.ts,
        type: clip(event.type, 32) ?? "unknown",
        target: clip(event.target, 120),
        value,
        meta: event.meta,
        expiresAt,
      });
    }
    const deepestSection = clip(exitMeta.deepestSection, 120);
    if (session) {
      await ctx.db.patch(session._id, {
        lastAt: Math.max(session.lastAt, lastTs),
        eventCount: base + events.length,
        activeMs: Math.max(boundedNumber(session.activeMs, activeCeiling), batchActiveMs),
        maxScroll: Math.max(boundedNumber(session.maxScroll, 100), batchScroll),
        completed: session.completed || batchScroll >= 100,
        deepestSection: deepestSection ?? session.deepestSection,
        // Attribution comes from the first request, never a later visitor's
        // claim. In particular an anonymous `owner` flag is not identity.
        expiresAt,
        lastBatchHash: batchHash,
      });
      return { accepted: events.length };
    }
    await ctx.db.insert("sessions", {
      sessionId,
      articleId,
      visitorId,
      startedAt: firstTs,
      lastAt: lastTs,
      country: clip(args.country, 8),
      region: clip(args.region, 64),
      city: clip(args.city, 64),
      ip,
      latitude: coordinate(args.latitude, 90),
      longitude: coordinate(args.longitude, 180),
      timezone: clip(args.timezone, 64),
      asn: validAsn(args.asn),
      asOrganization: clip(args.asOrganization, 120),
      colo: clip(args.colo, 16),
      owner: false,
      referrer: clip(pageviewMeta.referrer),
      language: clip(pageviewMeta.language, 16),
      device: clip(pageviewMeta.device, 16),
      viewport: clip(pageviewMeta.viewport, 16),
      utm: stringMap(pageviewMeta.utm),
      eventCount: events.length,
      activeMs: batchActiveMs,
      maxScroll: batchScroll,
      deepestSection,
      completed: batchScroll >= 100,
      expiresAt,
      lastBatchHash: batchHash,
    });
    return { accepted: events.length };
  },
});

/** Bounded work on a fixed schedule, never one cleanup job per public request. */
const EXPIRING_TABLES: Array<"events" | "sessions" | "telemetryQuotas"> = ["events", "sessions", "telemetryQuotas"];

export const prune = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    for (const table of EXPIRING_TABLES) {
      const expired = await ctx.db
        .query(table)
        .withIndex("by_expiry", (q) => q.gt("expiresAt", 0).lte("expiresAt", now))
        .take(TELEMETRY.cleanupBatch);
      for (const row of expired) {
        await ctx.db.delete(row._id);
      }
    }
  },
});

function validAsn(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 4294967295) {
    return undefined;
  }
  return value;
}

function coordinate(value: unknown, max: number): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= max) {
    return value;
  }
  return undefined;
}
