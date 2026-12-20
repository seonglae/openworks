import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";
import * as stats from "../convex/stats";

const modules = import.meta.glob("../convex/**/*.{ts,js}");
const NOW = Date.UTC(2026, 11, 11, 12);
const owner = { subject: crypto.randomUUID(), email: crypto.randomUUID() };
const stranger = { subject: crypto.randomUUID(), email: crypto.randomUUID() };
const reader = crypto.randomUUID();
const ingestKey = crypto.randomUUID();
const reportSecret = crypto.randomUUID();
const visit = (sessionId: string, overrides = {}) => ({
  ingestKey,
  articleId: "/docs/agents",
  sessionId,
  visitorId: sessionId,
  country: "FR",
  ip: "192.0.2.1",
  activeMs: 15_000,
  events: [{ type: "pageview", ts: NOW, meta: { referrer: "https://example.org/article?ignored=1" } }],
  ...overrides,
});
beforeEach(() => {
  vi.stubEnv("INGEST_KEY", ingestKey);
  vi.stubEnv("REPORT_SECRET", undefined);
  vi.stubEnv("SEONGLAND_OWNER_EMAIL", owner.email);
  vi.stubEnv("SEONGLAND_OWNER_USER_ID", "");
  vi.spyOn(Date, "now").mockReturnValue(NOW);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function testBackend() {
  return convexTest(schema, modules);
}

type StatsClient = Pick<ReturnType<typeof testBackend>, "query" | "mutation">;

const gated = [
  {
    name: "getExclusions",
    run: (t: StatsClient) => t.query(api.stats.getExclusions, {}),
    expected: { excludeOwner: true },
  },
  {
    name: "setExclusions",
    run: (t: StatsClient) =>
      t.mutation(api.stats.setExclusions, {
        excludeOwner: true,
        excludedIps: [],
        excludedVisitors: [],
      }),
    expected: { excludeOwner: true },
  },
  {
    name: "addIpExclusions",
    run: (t: StatsClient) => t.mutation(api.stats.addIpExclusions, { rules: ["203.0.113."] }),
    expected: { added: 1, rules: ["203.0.113."] },
  },
  {
    name: "visitorProfile",
    run: (t: StatsClient) => t.query(api.stats.visitorProfile, { days: 7, country: "FR" }),
    expected: { sessions: 1 },
  },
  {
    name: "overview",
    run: (t: StatsClient) => t.query(api.stats.overview, { days: 7, includeExcluded: false }),
    expected: { totals: { sessions: 1 } },
  },
  {
    name: "articleDetail",
    run: (t: StatsClient) =>
      t.query(api.stats.articleDetail, {
        articleId: "/docs/agents",
        days: 7,
        includeExcluded: false,
      }),
    expected: { summary: { sessions: 1 } },
  },
  {
    name: "journey",
    run: (t: StatsClient) => t.query(api.stats.journey, { articleId: "/docs/agents", days: 7 }),
    expected: { sessions: 1, nodes: [{ id: "intro", sessions: 1, exits: 1, order: 0 }] },
  },
  {
    name: "sessionJourney",
    run: (t: StatsClient) => t.query(api.stats.sessionJourney, { sessionId: reader }),
    expected: { sessionId: reader, visitorId: reader, pages: [{ page: "/docs/agents" }] },
  },
  {
    name: "flow",
    run: (t: StatsClient) => t.query(api.stats.flow, { days: 7, start: "/docs/agents", includeExcluded: false }),
    expected: { sessions: 1, pages: ["/docs/agents"] },
  },
  {
    name: "recentSessions",
    run: (t: StatsClient) => t.query(api.stats.recentSessions, { articleId: "/docs/agents", limit: 10 }),
    expected: [{ session: { sessionId: reader }, events: [{ type: "pageview" }, { type: "section" }] }],
  },
  {
    name: "periodReport",
    run: (t: StatsClient) => t.query(api.stats.periodReport, { since: NOW - 86_400_000, until: NOW + 1000 }),
    expected: { totals: { sessions: 1 }, topPages: [{ id: "/docs/agents", sessions: 1 }] },
  },
];

describe.each(gated)("owner gate: $name", ({ name, run, expected }) => {
  it("is public but refuses anonymous callers", async () => {
    const fn = Reflect.get(stats, name);
    expect(Reflect.get(fn, "isPublic")).toBe(true);
    expect(Reflect.get(fn, "isInternal")).not.toBe(true);
    await expect(run(testBackend())).rejects.toThrow("not authenticated");
  });

  it("refuses a signed-in non-owner", async () => {
    const t = testBackend().withIdentity(stranger);
    await expect(run(t)).rejects.toThrow("forbidden");
  });

  it("fails closed when owner configuration is missing", async () => {
    vi.stubEnv("SEONGLAND_OWNER_EMAIL", "");
    const t = testBackend().withIdentity(owner);
    await expect(run(t)).rejects.toThrow("owner not configured");
  });

  it.each(["email", "user id"])("returns data to the owner matched by %s", async (match) => {
    if (match === "user id") {
      vi.stubEnv("SEONGLAND_OWNER_EMAIL", "");
      vi.stubEnv("SEONGLAND_OWNER_USER_ID", owner.subject);
    }
    const t = testBackend();
    await t.mutation(
      api.events.ingest,
      visit(reader, {
        events: [
          { type: "pageview", ts: NOW },
          { type: "section", target: "intro", ts: NOW + 1 },
        ],
      }),
    );
    vi.mocked(Date.now).mockReturnValue(NOW + 1000);
    const identity = { subject: owner.subject, email: owner.email.toUpperCase() };
    if (match === "user id") {
      identity.email = stranger.email;
    }
    await expect(run(t.withIdentity(identity))).resolves.toMatchObject(expected);
  });
});

describe("whoami", () => {
  it("reports anonymous, non-owner and owner identities without gating", async () => {
    const t = testBackend();
    expect(await t.query(api.stats.whoami, {})).toEqual({
      authenticated: false,
      isOwner: false,
      configured: true,
    });
    for (const identity of [stranger, { ...owner, email: owner.email.toUpperCase() }]) {
      expect(await t.withIdentity(identity).query(api.stats.whoami, {})).toEqual({
        authenticated: true,
        isOwner: identity.subject === owner.subject,
        configured: true,
        ...identity,
      });
    }
  });

  it("recognizes an id-only owner and reports missing owner configuration", async () => {
    vi.stubEnv("SEONGLAND_OWNER_EMAIL", "");
    vi.stubEnv("SEONGLAND_OWNER_USER_ID", owner.subject);
    const t = testBackend().withIdentity({ subject: owner.subject });
    expect(await t.query(api.stats.whoami, {})).toMatchObject({
      authenticated: true,
      isOwner: true,
      configured: true,
    });
    vi.stubEnv("SEONGLAND_OWNER_USER_ID", "");
    expect(await t.query(api.stats.whoami, {})).toMatchObject({
      authenticated: true,
      isOwner: false,
      configured: false,
    });
    expect(await testBackend().query(api.stats.whoami, {})).toEqual({
      authenticated: false,
      isOwner: false,
      configured: false,
    });
  });
});

describe("owner CLI stats", () => {
  it("is an internal query so anonymous browser callers cannot read analytics", () => {
    expect(Reflect.get(stats.summary, "isInternal")).toBe(true);
    expect(Reflect.get(stats.summary, "isPublic")).not.toBe(true);
  });

  it("groups visits with the configured and default exclusions", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(api.events.ingest, visit(reader));
    await t.mutation(
      api.events.ingest,
      visit(crypto.randomUUID(), {
        articleId: "/",
        country: "KR",
        events: [{ type: "pageview", ts: NOW }],
      }),
    );
    await t.mutation(api.events.ingest, visit(crypto.randomUUID(), { activeMs: 0 }));
    await t.mutation(api.events.ingest, visit(crypto.randomUUID(), { ip: "2a03:2887:ff2c::1" }));
    await t.mutation(api.events.ingest, visit(crypto.randomUUID(), { ip: "203.0.113.1" }));
    const excludedVisitor = crypto.randomUUID();
    const markedSession = crypto.randomUUID();
    await t.mutation(api.events.ingest, visit(excludedVisitor));
    await t.mutation(api.events.ingest, visit(markedSession));
    await t.run(async (ctx) => {
      const marked = await ctx.db
        .query("sessions")
        .withIndex("by_session_article", (q) => q.eq("sessionId", markedSession))
        .unique();
      await ctx.db.patch(marked!._id, { owner: true });
    });
    await t.run((ctx) =>
      ctx.db.insert("config", {
        key: "exclusions",
        excludeOwner: true,
        excludedIps: ["203.0.113."],
        excludedVisitors: [excludedVisitor],
      }),
    );
    vi.mocked(Date.now).mockReturnValue(NOW + 1000);
    const result = await t.query(internal.stats.summary, { days: 7 });
    expect(result.truncated).toBe(false);
    expect(result.excludedCount).toBe(5);
    expect(result.visits).toMatchObject({
      sessions: 2,
      visitors: 2,
      byCountry: expect.arrayContaining([
        { name: "FR", count: 1 },
        { name: "KR", count: 1 },
      ]),
      byReferrerHost: expect.arrayContaining([
        { name: "example.org", count: 1 },
        { name: "direct", count: 1 },
      ]),
      byPath: expect.arrayContaining([
        { name: "/docs/agents", count: 1 },
        { name: "/", count: 1 },
      ]),
    });
    expect(result.visits.byDay.at(-1)).toMatchObject({ day: "2026-12-11", sessions: 2 });
    expect(result.visits.byDay[0].sessions).toBe(0);
    expect(result.visits.byDay.reduce((sum, day) => sum + day.sessions, 0)).toBe(2);
    expect(JSON.stringify(result)).not.toContain("192.0.2.1");
    const dashboard = await t.withIdentity(owner).query(api.stats.overview, { days: 7 });
    expect(dashboard.excludedCount).toBe(5);
    expect(dashboard.totals.sessions).toBe(2);
    expect(dashboard.sessions.filter((row) => row.excluded)).toHaveLength(5);
    vi.stubEnv("REPORT_SECRET", reportSecret);
    const digest = await t.query(api.stats.periodReport, {
      secret: reportSecret,
      since: result.from,
      until: result.to,
    });
    expect(digest.totals).toEqual(dashboard.totals);
    expect(digest.daily).toEqual(result.visits.byDay);
  });

  it("updates crawler exclusions retroactively without resetting the other rules", async () => {
    const t = testBackend();
    const client = t.withIdentity(owner);
    await t.mutation(api.events.ingest, visit(reader, { ip: "57.144.1.1" }));
    vi.mocked(Date.now).mockReturnValue(NOW + 1000);
    expect((await t.query(internal.stats.summary, { days: 1 })).visits.sessions).toBe(0);
    await client.mutation(api.stats.setExclusions, {
      excludeOwner: true,
      excludeCrawlers: false,
      excludedIps: ["203.0.113.", "bad"],
      excludedVisitors: [],
    });
    expect((await t.query(internal.stats.summary, { days: 1 })).visits.sessions).toBe(1);
    expect(await client.mutation(api.stats.addIpExclusions, { rules: [" 57.144. ", "203.0.113.", "bad"] })).toEqual({
      added: 1,
      rules: ["203.0.113.", "57.144."],
    });
    expect((await t.query(internal.stats.summary, { days: 1 })).visits.sessions).toBe(0);
    expect(await client.query(api.stats.getExclusions, {})).toMatchObject({
      excludeCrawlers: false,
      excludeOwner: true,
      excludeEmpty: true,
    });
  });
});

describe("periodReport", () => {
  it("returns the digest shape with just the matching secret, including empty UTC days", async () => {
    vi.stubEnv("REPORT_SECRET", reportSecret);
    vi.stubEnv("SEONGLAND_OWNER_EMAIL", undefined);
    const t = testBackend();
    const since = Date.UTC(2026, 11, 9);
    const until = Date.UTC(2026, 11, 12);
    await t.run(async (ctx) => {
      for (const startedAt of [since - 1, since, NOW, until]) {
        await ctx.db.insert("sessions", {
          sessionId: crypto.randomUUID(),
          visitorId: reader,
          articleId: "/docs/agents",
          startedAt,
          lastAt: startedAt,
          country: "GB",
          ip: "192.0.2.1",
          referrer: "https://example.org/guide",
          activeMs: 12000,
          maxScroll: 100,
          completed: true,
          eventCount: 3,
        });
      }
    });
    const report = await t.query(api.stats.periodReport, { secret: reportSecret, since, until });
    expect(report).toEqual({
      days: 3,
      truncated: false,
      totals: {
        sessions: 2,
        visitors: 1,
        events: 6,
        medianActiveMs: 12000,
        medianScroll: 100,
        completionRate: 1,
        completionBase: 2,
        bounceRate: 0,
      },
      daily: [
        { day: "2026-12-09", sessions: 1, visitors: 1 },
        { day: "2026-12-10", sessions: 0, visitors: 0 },
        { day: "2026-12-11", sessions: 1, visitors: 1 },
      ],
      topPages: [{ id: "/docs/agents", title: "/docs/agents", sessions: 2, visitors: 1 }],
      referrers: [{ name: "https://example.org/guide", count: 2 }],
      countries: [{ name: "GB", count: 2 }],
    });
    expect(JSON.stringify(report)).not.toContain(reader);
    expect(JSON.stringify(report)).not.toContain("192.0.2.1");
  });

  it("allows Clerk ownership independently of the report credential", async () => {
    vi.stubEnv("REPORT_SECRET", reportSecret);
    const t = testBackend().withIdentity(owner);
    expect((await t.query(api.stats.periodReport, {})).days).toBe(7);
    expect((await t.query(api.stats.periodReport, { secret: crypto.randomUUID(), days: 2 })).days).toBe(2);
  });

  it("denies missing, wrong, partial and extended secrets to non-owners", async () => {
    vi.stubEnv("REPORT_SECRET", reportSecret);
    const t = testBackend();
    for (const secret of [undefined, "", ingestKey, reportSecret.slice(0, -1), reportSecret + "x"]) {
      await expect(t.query(api.stats.periodReport, { secret })).rejects.toThrow("not authenticated");
      await expect(t.withIdentity(stranger).query(api.stats.periodReport, { secret })).rejects.toThrow("forbidden");
    }
  });

  it("cannot use an empty deployment secret or substitute the ingest key", async () => {
    const t = testBackend();
    for (const expected of [undefined, ""]) {
      vi.stubEnv("REPORT_SECRET", expected);
      for (const secret of ["", ingestKey]) {
        await expect(t.query(api.stats.periodReport, { secret })).rejects.toThrow("not authenticated");
      }
    }
  });

  it("does not grant raw reads, writes or ingest to the digest caller", async () => {
    vi.stubEnv("REPORT_SECRET", reportSecret);
    const t = testBackend();
    await expect(t.query(api.stats.visitorProfile, { days: 1, secret: reportSecret })).rejects.toThrow(
      "not authenticated",
    );
    await expect(t.mutation(api.stats.addIpExclusions, { rules: [], secret: reportSecret })).rejects.toThrow(
      "not authenticated",
    );
    await expect(t.mutation(api.events.ingest, visit(reader, { ingestKey: reportSecret }))).rejects.toThrow(
      "forbidden",
    );
  });

  it("rejects inverted and unbounded explicit windows before generating buckets", async () => {
    const t = testBackend().withIdentity(owner);
    for (const since of [NOW + 1, -Infinity, NOW - 366 * 86400000]) {
      await expect(t.query(api.stats.periodReport, { since, until: NOW })).rejects.toThrow("invalid report window");
    }
  });
});

it("keeps the order across page changes, reloads and a return to the first page", async () => {
  const t = testBackend();
  const pages = ["/docs/agents", "/", "/", "/docs/agents"];
  for (const [index, articleId] of pages.entries()) {
    const ts = NOW + index * 1000;
    vi.mocked(Date.now).mockReturnValue(ts);
    await t.mutation(api.events.ingest, visit(reader, { articleId, events: [{ type: "pageview", ts }] }));
  }
  const client = t.withIdentity(owner);
  const detail = await client.query(api.stats.sessionJourney, { sessionId: reader });
  expect(detail.events.map((event) => event.page)).toEqual(pages);
  expect(detail.events.map((event) => event.seq)).toEqual([0, 1, 2, 3]);
  expect(detail.pages.map((page) => page.page)).toEqual(["/docs/agents", "/"]);
  const flow = await client.query(api.stats.flow, { days: 1 });
  expect(flow.nodes.map((node) => node.page)).toEqual(["/docs/agents", "/", "/docs/agents"]);
  expect(flow.links).toHaveLength(2);
  const [home] = await client.query(api.stats.recentSessions, { articleId: "/", limit: 1 });
  expect(home.events.map((event) => event.seq)).toEqual([1, 2]);
});

it("excludes crawler and owner-selected sessions from section and page journeys", async () => {
  const t = testBackend();
  const client = t.withIdentity(owner);
  const events = [
    { type: "pageview", ts: NOW },
    { type: "section", target: "intro", ts: NOW },
  ];
  await t.mutation(api.events.ingest, visit(reader, { events }));
  await t.mutation(api.events.ingest, visit(crypto.randomUUID(), { ip: "57.144.1.1", events }));
  await client.mutation(api.stats.setExclusions, { excludeOwner: true, excludedVisitors: [reader], excludedIps: [] });
  const args = { articleId: "/docs/agents", days: 1 };
  expect((await client.query(api.stats.journey, args)).sessions).toBe(0);
  expect((await client.query(api.stats.flow, { days: 1 })).sessions).toBe(0);
  expect((await client.query(api.stats.articleDetail, args)).summary.sessions).toBe(0);
  expect((await client.query(api.stats.journey, { ...args, includeExcluded: true })).sessions).toBe(2);
});
