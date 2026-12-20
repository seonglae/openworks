import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

// One row per article visit, plus the raw ordered event stream behind it. The
// event envelope stays generic so a new event type never needs a migration.
export default defineSchema({
  sessions: defineTable({
    sessionId: v.string(),
    visitorId: v.string(),
    articleId: v.string(),
    startedAt: v.number(),
    lastAt: v.number(),
    country: v.optional(v.string()),
    region: v.optional(v.string()),
    city: v.optional(v.string()),
    // Used by the quota and network exclusion rules.
    ip: v.optional(v.string()),
    latitude: v.optional(v.number()),
    longitude: v.optional(v.number()),
    timezone: v.optional(v.string()),
    asn: v.optional(v.number()),
    asOrganization: v.optional(v.string()),
    colo: v.optional(v.string()),
    // Trusted owner attribution only. The browser uses a local opt-out.
    owner: v.optional(v.boolean()),
    referrer: v.optional(v.string()),
    language: v.optional(v.string()),
    device: v.optional(v.string()),
    viewport: v.optional(v.string()),
    utm: v.optional(v.record(v.string(), v.string())),
    eventCount: v.number(),
    activeMs: v.number(),
    maxScroll: v.number(),
    deepestSection: v.optional(v.string()),
    completed: v.boolean(),
    expiresAt: v.optional(v.number()),
    lastBatchHash: v.optional(v.string()),
  })
    // A tab (one sessionId) can read several articles, so the pair is the key.
    .index("by_session_article", ["sessionId", "articleId"])
    .index("by_article_started", ["articleId", "startedAt"])
    .index("by_expiry", ["expiresAt"])
    .index("by_started", ["startedAt"]),
  events: defineTable({
    sessionId: v.string(),
    articleId: v.string(),
    seq: v.number(),
    ts: v.number(),
    type: v.string(),
    target: v.optional(v.string()),
    value: v.optional(v.union(v.number(), v.string())),
    meta: v.optional(v.any()),
    expiresAt: v.optional(v.number()),
  })
    .index("by_session_seq", ["sessionId", "seq"])
    .index("by_session_article_seq", ["sessionId", "articleId", "seq"])
    .index("by_article_ts", ["articleId", "ts"])
    .index("by_article_type", ["articleId", "type"])
    .index("by_expiry", ["expiresAt"])
    // Cross-page flow needs every pageview in a window regardless of which page
    // it landed on, which no article-scoped index can answer.
    .index("by_type_ts", ["type", "ts"]),
  telemetryQuotas: defineTable({
    key: v.string(),
    windowStart: v.number(),
    batches: v.number(),
    events: v.number(),
    expiresAt: v.number(),
  })
    .index("by_key", ["key"])
    .index("by_expiry", ["expiresAt"]),
  // Singleton row holding which visits the dashboard should ignore. Exclusions
  // are applied when reading rather than when writing, so editing the list
  // re-scores history instead of only affecting future visits.
  config: defineTable({
    key: v.string(),
    excludeOwner: v.boolean(),
    // Both filters default to enabled.
    excludeEmpty: v.optional(v.boolean()),
    excludeCrawlers: v.optional(v.boolean()),
    excludedIps: v.array(v.string()),
    excludedVisitors: v.array(v.string()),
  }).index("by_key", ["key"]),
});
