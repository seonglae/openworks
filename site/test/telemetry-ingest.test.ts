import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";
import { TELEMETRY } from "../convex/telemetry";
const modules = import.meta.glob("../convex/**/*.{ts,js}");
const NOW = Date.UTC(2026, 9, 26, 12);
const ingestKey = crypto.randomUUID();
const sessionId = crypto.randomUUID();
const visitorId = crypto.randomUUID();
const batch = (overrides = {}) => ({
  ingestKey,
  articleId: "/docs/agents",
  sessionId,
  visitorId,
  ip: "203.0.113.1",
  events: [{ type: "pageview", ts: Date.now(), meta: { device: "desktop", viewport: "1440x900" } }],
  ...overrides,
});
beforeEach(() => {
  vi.stubEnv("INGEST_KEY", ingestKey);
  vi.spyOn(Date, "now").mockReturnValue(NOW);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
describe("telemetry writer", () => {
  it("stores bounded first-touch attribution and reading progress", async () => {
    const t = convexTest(schema, modules);
    const edge = {
      country: "GB",
      region: "England",
      city: "London",
      timezone: "Europe/London",
      asn: 64496,
      asOrganization: "Example ISP",
      colo: "LHR",
    };
    const meta = {
      referrer: "https://example.org/",
      device: "desktop",
      language: "en",
      viewport: "1440x900",
      utm: { source: "guide", medium: "link", campaign: "launch" },
    };
    expect(
      await t.mutation(
        api.events.ingest,
        batch({
          ...edge,
          events: [
            { type: "pageview", ts: NOW, meta: { ...meta, ignored: "extra" } },
            { type: "scroll", ts: NOW, value: 75 },
          ],
        }),
      ),
    ).toEqual({ accepted: 2 });
    await t.mutation(
      api.events.ingest,
      batch({
        country: "US",
        ip: "192.0.2.1",
        owner: true,
        events: [{ type: "exit", ts: NOW, value: 12_000, meta: { maxScroll: 100, deepestSection: "setup" } }],
      }),
    );
    expect(await t.run((ctx) => ctx.db.query("sessions").unique())).toMatchObject({
      ...edge,
      ...meta,
      ip: "203.0.113.1",
      articleId: "/docs/agents",
      eventCount: 3,
      activeMs: 12_000,
      maxScroll: 100,
      completed: true,
      deepestSection: "setup",
      owner: false,
      expiresAt: NOW + TELEMETRY.retentionMs,
    });
    const events = await t.run((ctx) => ctx.db.query("events").collect());
    expect(events.map((event) => event.seq)).toEqual([0, 1, 2]);
    expect(events[0].meta).toEqual(meta);
  });
  it("fails closed if the deployment has no ingest key", async () => {
    vi.stubEnv("INGEST_KEY", undefined);
    const t = convexTest(schema, modules);
    await expect(t.mutation(api.events.ingest, batch())).rejects.toThrow("not configured");
  });
  it("refuses direct writes without the server credential", async () => {
    const t = convexTest(schema, modules);
    await expect(t.mutation(api.events.ingest, batch({ ingestKey: crypto.randomUUID() }))).rejects.toThrow("forbidden");
    expect(await t.run((ctx) => ctx.db.query("events").collect())).toEqual([]);
  });
  it("bounds both active-time channels and scroll, and ignores owner claims", async () => {
    const t = convexTest(schema, modules);
    expect(
      await t.mutation(
        api.events.ingest,
        batch({
          owner: true,
          activeMs: 1e99,
          events: [{ type: "exit", ts: NOW, value: 1e99, meta: { maxScroll: 1e99 } }],
        }),
      ),
    ).toEqual({ accepted: 1 });
    const session = await t.run((ctx) => ctx.db.query("sessions").unique());
    expect(session).toMatchObject({ activeMs: TELEMETRY.initialActiveMs, maxScroll: 100, owner: false });
    expect(await t.run((ctx) => ctx.db.query("events").unique())).toMatchObject({
      value: TELEMETRY.initialActiveMs,
    });
  });
  it("uses server elapsed time even when all client timestamps are backdated", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(api.events.ingest, batch({ events: [{ type: "pageview", ts: NOW - 240000 }] }));
    vi.mocked(Date.now).mockReturnValue(NOW + 10000);
    await t.mutation(
      api.events.ingest,
      batch({ activeMs: 14400000, events: [{ type: "exit", ts: NOW - 230000, value: 14400000 }] }),
    );
    const session = await t.run((ctx) => ctx.db.query("sessions").unique());
    expect(session!.activeMs).toBeLessThanOrEqual(25000);
    expect(session!.activeMs).toBeGreaterThan(24000);
  });
  it("enforces the absolute time cap even on an old session", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(api.events.ingest, batch());
    vi.mocked(Date.now).mockReturnValue(NOW + 86400000);
    await t.mutation(
      api.events.ingest,
      batch({ activeMs: 1e99, events: [{ type: "exit", ts: Date.now(), value: 1e99 }] }),
    );
    expect(await t.run((ctx) => ctx.db.query("sessions").unique())).toMatchObject({
      activeMs: TELEMETRY.maxActiveMs,
    });
  });
  it("stores only bounded, typed metadata, including finite replay coordinates", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(
      api.events.ingest,
      batch({
        events: [
          {
            type: "click",
            ts: NOW,
            value: Infinity,
            meta: {
              selector: "#x".repeat(1000),
              y: "0); globalThis.injected = true; //",
              h: NaN,
              text: "click\nme",
              arbitrary: { nested: "unbounded" },
              utm: { source: "known", unknown: "drop", campaign: "a".repeat(1000) },
            },
          },
        ],
      }),
    );
    const event = await t.run((ctx) => ctx.db.query("events").unique());
    expect(event!.value).toBeUndefined();
    expect(event!.meta).toEqual({
      selector: "#x".repeat(120),
      text: "click me",
      utm: { source: "known", campaign: "a".repeat(64) },
    });
  });
  it("counts a docs page that is newer than the deployed backend", async () => {
    const t = convexTest(schema, modules);
    expect(await t.mutation(api.events.ingest, batch({ articleId: "/docs/written-tomorrow" }))).toEqual({
      accepted: 1,
    });
  });
  it.each([
    { articleId: "../admin" },
    { articleId: "/demo/" },
    { articleId: "/docs/../admin" },
    { articleId: "/docs/" + "a".repeat(80) },
    { sessionId: "x".repeat(65) },
    { visitorId: "bad\nvisitor" },
    { events: [{ type: "unknown", ts: NOW }] },
    { events: [{ type: "click", ts: NOW - TELEMETRY.maxEventAgeMs - 1 }] },
    { events: [{ type: "click", ts: Infinity }] },
    { events: [{ type: "click", ts: NOW + 60001 }] },
  ])("validates direct mutation input %j", async (override) => {
    const t = convexTest(schema, modules);
    expect(await t.mutation(api.events.ingest, batch(override))).toEqual({ accepted: 0 });
    expect(await t.run((ctx) => ctx.db.query("telemetryQuotas").collect())).toEqual([]);
  });
  it("does not let a different visitor overwrite an existing session", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(api.events.ingest, batch());
    expect(await t.mutation(api.events.ingest, batch({ visitorId: crypto.randomUUID(), owner: true }))).toEqual({
      accepted: 0,
    });
    expect(await t.mutation(api.events.ingest, batch({ visitorId: crypto.randomUUID(), articleId: "/" }))).toEqual({
      accepted: 0,
    });
    expect(await t.run((ctx) => ctx.db.query("sessions").unique())).toMatchObject({
      visitorId,
      owner: false,
      eventCount: 1,
    });
  });
  it("does not duplicate a retried beacon or spend more quota on it", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(api.events.ingest, batch());
    expect(await t.mutation(api.events.ingest, batch())).toEqual({ accepted: 0 });
    expect(await t.run((ctx) => ctx.db.query("events").collect())).toHaveLength(1);
    expect(await t.run((ctx) => ctx.db.query("telemetryQuotas").collect())).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: "global", batches: 1, events: 1 })]),
    );
  });
  it("bounds each visit even across different batches", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(api.events.ingest, batch());
    await t.run(async (ctx) => {
      const session = await ctx.db.query("sessions").unique();
      await ctx.db.patch(session!._id, { eventCount: TELEMETRY.maxSessionEvents });
    });
    expect(await t.mutation(api.events.ingest, batch({ events: [{ type: "click", ts: NOW }] }))).toEqual({
      accepted: 0,
    });
    expect(await t.run((ctx) => ctx.db.query("events").collect())).toHaveLength(1);
  });
  it("caps one IP even as visitor and session IDs rotate, then resets the window", async () => {
    const t = convexTest(schema, modules);
    for (let i = 0; i < TELEMETRY.ipBatchesPerHour; i++) {
      expect(
        await t.mutation(api.events.ingest, batch({ sessionId: crypto.randomUUID(), visitorId: crypto.randomUUID() })),
      ).toEqual({
        accepted: 1,
      });
    }
    const before = await t.run((ctx) => ctx.db.query("telemetryQuotas").collect());
    expect(await t.mutation(api.events.ingest, batch({ sessionId: crypto.randomUUID() }))).toEqual({ accepted: 0 });
    expect(await t.run((ctx) => ctx.db.query("telemetryQuotas").collect())).toEqual(before);
    vi.mocked(Date.now).mockReturnValue(NOW + 3600000);
    expect(await t.mutation(api.events.ingest, batch({ sessionId: crypto.randomUUID() }))).toEqual({ accepted: 1 });
  });
  it("caps event writes per IP as well as the number of requests", async () => {
    const t = convexTest(schema, modules);
    for (let i = 0; i < TELEMETRY.ipEventsPerHour / TELEMETRY.maxBatch; i++) {
      await t.mutation(
        api.events.ingest,
        batch({
          sessionId: crypto.randomUUID(),
          events: Array.from({ length: TELEMETRY.maxBatch }, () => ({ type: "click", ts: NOW })),
        }),
      );
    }
    expect(await t.mutation(api.events.ingest, batch({ sessionId: crypto.randomUUID() }))).toEqual({ accepted: 0 });
    expect(await t.run((ctx) => ctx.db.query("events").collect())).toHaveLength(TELEMETRY.ipEventsPerHour);
  });
  it.each([
    { batches: TELEMETRY.globalBatchesPerDay, events: 0 },
    { batches: 0, events: TELEMETRY.globalEventsPerDay },
  ])("caps the entire site despite IP rotation: %j", async (usage) => {
    const t = convexTest(schema, modules);
    await t.run((ctx) =>
      ctx.db.insert("telemetryQuotas", {
        key: "global",
        windowStart: Math.floor(NOW / 86400000) * 86400000,
        expiresAt: NOW + 86400000,
        ...usage,
      }),
    );
    for (const ip of ["203.0.113.2", "203.0.113.3"]) {
      expect(await t.mutation(api.events.ingest, batch({ ip }))).toEqual({ accepted: 0 });
    }
    expect(await t.run((ctx) => ctx.db.query("telemetryQuotas").collect())).toHaveLength(1);
    expect(await t.run((ctx) => ctx.db.query("sessions").collect())).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("events").collect())).toEqual([]);
  });
  it("expires newly collected data and quota rows without deleting legacy history", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(api.events.ingest, batch());
    const legacy = crypto.randomUUID();
    await t.run((ctx) =>
      ctx.db.insert("events", {
        sessionId: legacy,
        articleId: "/docs/agents",
        ts: 0,
        seq: 0,
        type: "pageview",
      }),
    );
    vi.mocked(Date.now).mockReturnValue(NOW + TELEMETRY.retentionMs + 1);
    await t.mutation(internal.events.prune, {});
    expect(await t.run((ctx) => ctx.db.query("events").collect())).toEqual([
      expect.objectContaining({ sessionId: legacy }),
    ]);
    expect(await t.run((ctx) => ctx.db.query("sessions").collect())).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("telemetryQuotas").collect())).toEqual([]);
  });
  it("bounds cleanup work and preserves unexpired rows", async () => {
    const fresh = crypto.randomUUID();
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      for (let i = 0; i <= TELEMETRY.cleanupBatch; i++) {
        await ctx.db.insert("events", {
          sessionId: crypto.randomUUID(),
          articleId: "/docs/agents",
          seq: i,
          ts: 0,
          type: "click",
          expiresAt: NOW - 1,
        });
      }
      await ctx.db.insert("events", {
        sessionId: fresh,
        articleId: "/docs/agents",
        seq: 0,
        ts: NOW,
        type: "click",
        expiresAt: NOW + 60000,
      });
    });
    await t.mutation(internal.events.prune, {});
    expect(await t.run((ctx) => ctx.db.query("events").collect())).toHaveLength(2);
    await t.mutation(internal.events.prune, {});
    expect(await t.run((ctx) => ctx.db.query("events").collect())).toEqual([
      expect.objectContaining({ sessionId: fresh }),
    ]);
  });
});
