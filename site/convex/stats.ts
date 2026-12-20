import { v } from "convex/values";
import { mutation, query, internalQuery } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { requireOwner, requireReportAccess } from "./auth";
import { TRACKED_PAGES } from "./telemetry";
import { CRAWLER_RULES } from "./crawlers";
import { ipMatcher, ipPrefix, isValidRule } from "./ip";

const MAX_SESSIONS = 4000;
const MAX_EVENTS = 8000;
const DAY_MS = 86400000;
const CONFIG_KEY = "exclusions";

function since(days: number, to = Date.now()): number {
  return to - Math.max(1, Math.min(365, days)) * DAY_MS;
}

function median(values: number[]): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return Math.round((sorted[middle - 1] + sorted[middle]) / 2);
  }
  return sorted[middle];
}

function tally<T>(items: T[], key: (item: T) => string | undefined) {
  const counts = new Map<string, number>();
  for (const item of items) {
    const name = key(item);
    if (!name) {
      continue;
    }
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
}

const LONGFORM_PAGES = new Set([...TRACKED_PAGES].filter((path) => path.startsWith("/docs/")));

function isBounce(session: Doc<"sessions">): boolean {
  return session.maxScroll < 25 && session.activeMs < 10000;
}

function summarize(sessions: Doc<"sessions">[]) {
  const longform = sessions.filter((session) => LONGFORM_PAGES.has(session.articleId));
  let completionRate = 0;
  if (longform.length > 0) {
    completionRate = longform.filter((s) => s.completed).length / longform.length;
  }
  let bounceRate = 0;
  if (sessions.length > 0) {
    bounceRate = sessions.filter(isBounce).length / sessions.length;
  }
  return {
    sessions: sessions.length,
    visitors: new Set(sessions.map((s) => s.visitorId)).size,
    medianActiveMs: median(sessions.map((s) => s.activeMs).filter((ms) => ms > 0)),
    medianScroll: median(longform.map((s) => s.maxScroll)),
    completionRate,
    completionBase: longform.length,
    bounceRate,
    events: sessions.reduce((total, s) => total + s.eventCount, 0),
  };
}

// A pageview and exit alone can be a preview or prefetch.
const FIRST_VIEWPORT_SCROLL = 15;
const NO_ENGAGEMENT_MS = 10000;

function isEmptyVisit(session: Doc<"sessions">): boolean {
  return session.maxScroll <= FIRST_VIEWPORT_SCROLL && session.eventCount <= 2 && session.activeMs < NO_ENGAGEMENT_MS;
}

export type Exclusions = Omit<Doc<"config">, "_id" | "_creationTime" | "key">;
const DEFAULT_EXCLUSIONS: Exclusions = {
  excludeOwner: true,
  excludeEmpty: true,
  excludeCrawlers: true,
  excludedIps: [],
  excludedVisitors: [],
};

async function loadExclusions(ctx: QueryCtx): Promise<Exclusions> {
  const row = await ctx.db
    .query("config")
    .withIndex("by_key", (q) => q.eq("key", CONFIG_KEY))
    .unique();
  if (!row) {
    return DEFAULT_EXCLUSIONS;
  }
  return {
    excludeOwner: row.excludeOwner,
    excludeEmpty: row.excludeEmpty ?? true,
    excludeCrawlers: row.excludeCrawlers ?? true,
    excludedIps: row.excludedIps,
    excludedVisitors: row.excludedVisitors,
  };
}

const crawler = ipMatcher(CRAWLER_RULES);

function excludes(rules: Exclusions) {
  const ip = ipMatcher(rules.excludedIps);
  const visitors = new Set(rules.excludedVisitors);
  return (session: Doc<"sessions">): boolean => {
    if (rules.excludeOwner && session.owner) {
      return true;
    }
    if (rules.excludeEmpty !== false && isEmptyVisit(session)) {
      return true;
    }
    if (rules.excludeCrawlers !== false && crawler(session.ip)) {
      return true;
    }
    if (ip(session.ip)) {
      return true;
    }
    return visitors.has(session.visitorId);
  };
}

// This only describes the caller. All visitor data requires authorization.
export const whoami = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    const configured = Boolean(
      process.env.SEONGLAND_OWNER_EMAIL?.trim() || process.env.SEONGLAND_OWNER_USER_ID?.trim(),
    );
    if (!identity) {
      return { authenticated: false, isOwner: false, configured };
    }
    let isOwner = true;
    try {
      await requireOwner(ctx);
    } catch {
      isOwner = false;
    }
    let email: string | undefined;
    let name: string | undefined;
    if (typeof identity.email === "string") {
      email = identity.email;
    }
    if (typeof identity.name === "string") {
      name = identity.name;
    }
    return { authenticated: true, isOwner, configured, subject: identity.subject, email, name };
  },
});

export const getExclusions = query({
  args: {},
  handler: async (ctx) => {
    await requireOwner(ctx);
    return loadExclusions(ctx);
  },
});

export const setExclusions = mutation({
  args: {
    excludeOwner: v.boolean(),
    excludeEmpty: v.optional(v.boolean()),
    excludeCrawlers: v.optional(v.boolean()),
    excludedIps: v.array(v.string()),
    excludedVisitors: v.array(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx);
    const clean = {
      excludeOwner: args.excludeOwner,
      excludeEmpty: args.excludeEmpty ?? true,
      excludeCrawlers: args.excludeCrawlers ?? true,
      excludedIps: [...new Set(args.excludedIps.map((ip) => ip.trim()).filter(isValidRule))].slice(0, 100),
      excludedVisitors: [...new Set(args.excludedVisitors.map((id) => id.trim()).filter(Boolean))].slice(0, 100),
    };
    const row = await ctx.db
      .query("config")
      .withIndex("by_key", (q) => q.eq("key", CONFIG_KEY))
      .unique();
    if (row) {
      await ctx.db.patch(row._id, clean);
    } else {
      await ctx.db.insert("config", { key: CONFIG_KEY, ...clean });
    }
    return clean;
  },
});

// Append rules without overwriting the rest of the owner configuration.
export const addIpExclusions = mutation({
  args: { secret: v.optional(v.string()), rules: v.array(v.string()) },
  handler: async (ctx, { rules }) => {
    await requireOwner(ctx);
    const clean = [...new Set(rules.map((rule) => rule.trim()).filter(isValidRule))].slice(0, 50);
    if (clean.length === 0) {
      return { added: 0, rules: Array<string>() };
    }
    const row = await ctx.db
      .query("config")
      .withIndex("by_key", (q) => q.eq("key", CONFIG_KEY))
      .unique();
    const current = row?.excludedIps ?? [];
    const merged = [...new Set([...current, ...clean])].slice(0, 100);
    if (row) {
      await ctx.db.patch(row._id, { excludedIps: merged });
    } else {
      await ctx.db.insert("config", {
        key: CONFIG_KEY,
        excludeOwner: true,
        excludeEmpty: true,
        excludeCrawlers: true,
        excludedIps: merged,
        excludedVisitors: [],
      });
    }
    return { added: merged.length - current.length, rules: merged };
  },
});

// Compare raw sessions with the results of the current exclusion rules.
export const visitorProfile = query({
  args: { secret: v.optional(v.string()), days: v.number(), country: v.optional(v.string()) },
  handler: async (ctx, { days, country }) => {
    await requireOwner(ctx);
    const start = since(days);
    const rows = await ctx.db
      .query("sessions")
      .withIndex("by_started", (q) => q.gte("startedAt", start))
      .order("desc")
      .take(MAX_SESSIONS);
    let sessions = rows;
    if (country) {
      sessions = rows.filter((s) => s.country === country);
    }
    const count = (items: Doc<"sessions">[], key: (item: Doc<"sessions">) => string | undefined) =>
      tally(items, key).map(({ name, count }) => ({ value: name, n: count }));
    const networks = count(sessions, (s) => s.ip && ipPrefix(s.ip));
    const addresses = new Set(sessions.map((s) => s.ip).filter(Boolean));
    const byVisitor = new Map<string, Set<string>>();
    for (const session of sessions) {
      const seen = byVisitor.get(session.visitorId);
      if (seen) {
        seen.add(session.articleId);
      } else {
        byVisitor.set(session.visitorId, new Set([session.articleId]));
      }
    }
    const walkers = [...byVisitor.values()].filter((articles) => articles.size > 1);
    const drop = excludes(await loadExclusions(ctx));
    const kept = sessions.filter((s) => !drop(s));
    const keptSet = new Set(kept);
    return {
      truncated: rows.length >= MAX_SESSIONS,
      sessions: sessions.length,
      visitors: byVisitor.size,
      addresses: addresses.size,
      networks: networks.length,
      topNetworks: networks.slice(0, 25),
      countries: count(sessions, (s) => s.country).slice(0, 25),
      devices: count(sessions, (s) => s.device),
      referrers: count(sessions, (s) => s.referrer ?? "direct").slice(0, 15),
      scroll: count(sessions, (s) => `${Math.floor(s.maxScroll / 5) * 5}%`).slice(0, 12),
      readSeconds: count(sessions, (s) => `${Math.round(s.activeMs / 1000)}s`).slice(0, 12),
      returning: sessions.length - byVisitor.size,
      walkers: walkers.length,
      wouldExclude: {
        total: sessions.length - kept.length,
        empty: sessions.filter(isEmptyVisit).length,
        kept: kept.length,
      },
      keptProfile: {
        sessions: kept.length,
        visitors: new Set(kept.map((s) => s.visitorId)).size,
        referrers: count(kept, (s) => s.referrer ?? "direct").slice(0, 15),
        countries: count(kept, (s) => s.country).slice(0, 12),
        devices: count(kept, (s) => s.device),
        scroll: count(kept, (s) => `${Math.floor(s.maxScroll / 10) * 10}%`).slice(0, 11),
      },
      networkDetail: (() => {
        const byNetwork = new Map<string, Doc<"sessions">[]>();
        for (const s of sessions) {
          if (!s.ip) {
            continue;
          }
          const net = ipPrefix(s.ip);
          const bucket = byNetwork.get(net);
          if (bucket) {
            bucket.push(s);
          } else {
            byNetwork.set(net, [s]);
          }
        }
        return [...byNetwork.entries()]
          .map(([network, rows]) => ({
            network,
            sessions: rows.length,
            addresses: new Set(rows.map((s) => s.ip)).size,
            kept: rows.filter((s) => keptSet.has(s)).length,
            owner: rows.filter((s) => s.owner).length,
            readers: rows.filter((s) => !isEmptyVisit(s)).length,
            countries: [...new Set(rows.map((s) => s.country).filter(Boolean))].slice(0, 4),
          }))
          .sort((a, b) => b.sessions - a.sessions)
          .slice(0, 40);
      })(),
    };
  },
});

function groupByPage(sessions: Doc<"sessions">[]) {
  const byArticle = new Map<string, Doc<"sessions">[]>();
  for (const session of sessions) {
    const bucket = byArticle.get(session.articleId) ?? [];
    bucket.push(session);
    byArticle.set(session.articleId, bucket);
  }
  return byArticle;
}

function visitDetails(s: Doc<"sessions">, excluded: boolean) {
  return {
    _id: s._id,
    sessionId: s.sessionId,
    articleId: s.articleId,
    startedAt: s.startedAt,
    activeMs: s.activeMs,
    maxScroll: s.maxScroll,
    completed: s.completed,
    eventCount: s.eventCount,
    longform: LONGFORM_PAGES.has(s.articleId),
    bounced: isBounce(s),
    city: s.city,
    region: s.region,
    country: s.country,
    ip: s.ip,
    latitude: s.latitude,
    longitude: s.longitude,
    timezone: s.timezone,
    device: s.device,
    viewport: s.viewport,
    utm: s.utm,
    referrer: s.referrer,
    language: s.language,
    visitorId: s.visitorId,
    owner: s.owner === true,
    excluded,
  };
}

export const overview = query({
  args: { days: v.number(), includeExcluded: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx);
    const from = since(args.days);
    const rules = await loadExclusions(ctx);
    const isExcluded = excludes(rules);
    const all = await ctx.db
      .query("sessions")
      .withIndex("by_started", (q) => q.gte("startedAt", from))
      .order("desc")
      .take(MAX_SESSIONS);
    const excluded = new Set(all.filter(isExcluded));
    const sessions = args.includeExcluded ? all : all.filter((s) => !excluded.has(s));
    const byArticle = groupByPage(sessions);
    const visitorSessions = new Map<string, number>();
    for (const session of sessions) {
      visitorSessions.set(session.visitorId, (visitorSessions.get(session.visitorId) ?? 0) + 1);
    }
    const returning = [...visitorSessions.values()].filter((count) => count > 1).length;
    return {
      from,
      truncated: all.length === MAX_SESSIONS,
      excludedCount: excluded.size,
      totals: summarize(sessions),
      articles: [...byArticle.entries()]
        .map(([articleId, rows]) => {
          const returningHere = rows.filter((r) => (visitorSessions.get(r.visitorId) ?? 0) > 1).length;
          return {
            articleId,
            ...summarize(rows),
            returning: returningHere,
            fresh: rows.length - returningHere,
          };
        })
        .sort((a, b) => b.sessions - a.sessions),
      visitors: { returning, fresh: visitorSessions.size - returning },
      // Keep the raw rows flagged so the owner can inspect exclusions.
      sessions: all.map((s) => visitDetails(s, excluded.has(s))),
    };
  },
});

async function articleWindow(ctx: QueryCtx, args: { articleId: string; includeExcluded?: boolean }, from: number) {
  const rules = await loadExclusions(ctx);
  const isExcluded = excludes(rules);
  const all = await ctx.db
    .query("sessions")
    .withIndex("by_article_started", (q) => q.eq("articleId", args.articleId).gte("startedAt", from))
    .order("desc")
    .take(MAX_SESSIONS);
  const excluded = new Set(all.filter(isExcluded));
  const sessions = args.includeExcluded ? all : all.filter((s) => !excluded.has(s));
  const keep = new Set(sessions.map((session) => session.sessionId));
  const allEvents = await ctx.db
    .query("events")
    .withIndex("by_article_ts", (q) => q.eq("articleId", args.articleId).gte("ts", from))
    .order("desc")
    .take(MAX_EVENTS);
  const events = allEvents.filter((event) => keep.has(event.sessionId));
  return { sessions, events, excluded, truncated: all.length === MAX_SESSIONS || allEvents.length === MAX_EVENTS };
}

export const articleDetail = query({
  args: { articleId: v.string(), days: v.number(), includeExcluded: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx);
    const from = since(args.days);
    const { sessions, events, excluded, truncated } = await articleWindow(ctx, args, from);
    const reachedBy = (milestone: number) => sessions.filter((s) => s.maxScroll >= milestone).length;
    const interactions = events.filter((e) => ["click", "copy"].includes(e.type));
    return {
      from,
      truncated,
      summary: summarize(sessions),
      scroll: [25, 50, 75, 100].map((milestone) => ({ milestone, sessions: reachedBy(milestone) })),
      sections: tally(
        events.filter((e) => e.type === "section"),
        (e) => e.target,
      ),
      interactions: tally(interactions, (e) => `${e.type}:${e.target ?? "unknown"}`).slice(0, 30),
      outbound: tally(
        events.filter((e) => e.type === "outbound"),
        (e) => {
          if (typeof e.value === "string") {
            return e.value;
          }
          return e.target;
        },
      ).slice(0, 20),
      countries: tally(sessions, (s) => s.country),
      sessions: sessions.map((s) => visitDetails(s, excluded.has(s))),
    };
  },
});

export const journey = query({
  args: { articleId: v.string(), days: v.number(), includeExcluded: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx);
    const from = since(args.days);
    const { events, truncated } = await articleWindow(ctx, args, from);
    const bySession = new Map<string, Doc<"events">[]>();
    for (const event of events) {
      if (event.type !== "section" || !event.target) {
        continue;
      }
      const bucket = bySession.get(event.sessionId) ?? [];
      bucket.push(event);
      bySession.set(event.sessionId, bucket);
    }
    const nodes = new Map<
      string,
      {
        id: string;
        sessions: number;
        exits: number;
        order: number;
      }
    >();
    const edges = new Map<
      string,
      {
        from: string;
        to: string;
        count: number;
      }
    >();
    for (const bucket of bySession.values()) {
      const path = bucket
        .sort((a, b) => a.seq - b.seq)
        .flatMap((event) => {
          if (event.target) {
            return [event.target];
          }
          return [];
        });
      for (const [index, id] of path.entries()) {
        const node = nodes.get(id) ?? { id, sessions: 0, exits: 0, order: index };
        node.sessions += 1;
        node.order = Math.min(node.order, index);
        if (index === path.length - 1) {
          node.exits += 1;
        }
        nodes.set(id, node);
        if (index === 0) {
          continue;
        }
        const key = `${path[index - 1]} ${id}`;
        const edge = edges.get(key) ?? { from: path[index - 1], to: id, count: 0 };
        edge.count += 1;
        edges.set(key, edge);
      }
    }
    return {
      from,
      truncated,
      sessions: bySession.size,
      nodes: [...nodes.values()].sort((a, b) => a.order - b.order || b.sessions - a.sessions),
      edges: [...edges.values()].sort((a, b) => b.count - a.count),
    };
  },
});

export const sessionJourney = query({
  args: { sessionId: v.string() },
  handler: async (ctx, args) => {
    await requireOwner(ctx);
    const events = await ctx.db
      .query("events")
      .withIndex("by_session_seq", (q) => q.eq("sessionId", args.sessionId))
      .order("asc")
      .take(400);
    const visits = await ctx.db
      .query("sessions")
      .withIndex("by_session_article", (q) => q.eq("sessionId", args.sessionId))
      .collect();
    visits.sort((a, b) => a.startedAt - b.startedAt);
    return {
      sessionId: args.sessionId,
      visitorId: visits[0]?.visitorId,
      country: visits[0]?.country,
      city: visits[0]?.city,
      ip: visits[0]?.ip,
      device: visits[0]?.device,
      language: visits[0]?.language,
      referrer: visits[0]?.referrer,
      startedAt: visits[0]?.startedAt,
      activeMs: visits.reduce((total, v) => total + v.activeMs, 0),
      pages: visits.map((v) => ({
        page: v.articleId,
        startedAt: v.startedAt,
        activeMs: v.activeMs,
        maxScroll: v.maxScroll,
      })),
      viewport: visits[0]?.viewport,
      events: events.map((e) => ({
        seq: e.seq,
        ts: e.ts,
        type: e.type,
        page: e.articleId,
        target: e.target,
        value: e.value,
        meta: e.meta,
      })),
    };
  },
});

// Key nodes by hop as well as page so revisits never form cycles.
const MAX_FLOW_STEPS = 6;

export const flow = query({
  args: {
    days: v.number(),
    start: v.optional(v.string()),
    includeExcluded: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx);
    const from = since(args.days);
    const sessions = await ctx.db
      .query("sessions")
      .withIndex("by_started", (q) => q.gte("startedAt", from))
      .order("desc")
      .take(MAX_SESSIONS);
    const isExcluded = excludes(await loadExclusions(ctx));
    // Skip events outside the bounded set of visits as well as excluded pages.
    const kept = new Set(
      sessions.filter((s) => args.includeExcluded || !isExcluded(s)).map((s) => s.sessionId + s.articleId),
    );
    const events = await ctx.db
      .query("events")
      .withIndex("by_type_ts", (q) => q.eq("type", "pageview").gte("ts", from))
      .order("desc")
      .take(MAX_EVENTS);
    const bySession = new Map<string, Doc<"events">[]>();
    for (const event of events) {
      if (!kept.has(event.sessionId + event.articleId)) {
        continue;
      }
      const bucket = bySession.get(event.sessionId) ?? [];
      bucket.push(event);
      bySession.set(event.sessionId, bucket);
    }
    const nodes = new Map<
      string,
      {
        id: string;
        page: string;
        step: number;
        sessions: number;
        exits: number;
      }
    >();
    const links = new Map<
      string,
      {
        source: string;
        target: string;
        value: number;
      }
    >();
    const pages = new Set<string>();
    let counted = 0;
    for (const bucket of bySession.values()) {
      const ordered = bucket.sort((a, b) => a.seq - b.seq).map((event) => event.articleId);
      let path = ordered.filter((page, index) => index === 0 || page !== ordered[index - 1]);
      for (const page of path) {
        pages.add(page);
      }
      if (args.start) {
        const entry = path.indexOf(args.start);
        if (entry === -1) {
          continue;
        }
        path = path.slice(entry);
      }
      path = path.slice(0, MAX_FLOW_STEPS);
      if (path.length === 0) {
        continue;
      }
      counted += 1;
      for (const [step, page] of path.entries()) {
        const id = `${page}#${step}`;
        const node = nodes.get(id) ?? { id, page, step, sessions: 0, exits: 0 };
        node.sessions += 1;
        if (step === path.length - 1) {
          node.exits += 1;
        }
        nodes.set(id, node);
        if (step === 0) {
          continue;
        }
        const source = `${path[step - 1]}#${step - 1}`;
        const key = `${source}>${id}`;
        const link = links.get(key) ?? { source, target: id, value: 0 };
        link.value += 1;
        links.set(key, link);
      }
    }
    return {
      from,
      truncated: sessions.length === MAX_SESSIONS || events.length === MAX_EVENTS,
      sessions: counted,
      pages: [...pages].sort(),
      nodes: [...nodes.values()].sort((a, b) => a.step - b.step || b.sessions - a.sessions),
      links: [...links.values()].sort((a, b) => b.value - a.value),
    };
  },
});

export const recentSessions = query({
  args: { articleId: v.optional(v.string()), limit: v.number() },
  handler: async (ctx, args) => {
    await requireOwner(ctx);
    const limit = Math.max(1, Math.min(50, args.limit));
    const articleId = args.articleId;
    let sessions: Doc<"sessions">[];
    if (articleId) {
      sessions = await ctx.db
        .query("sessions")
        .withIndex("by_article_started", (q) => q.eq("articleId", articleId))
        .order("desc")
        .take(limit);
    } else {
      sessions = await ctx.db.query("sessions").withIndex("by_started").order("desc").take(limit);
    }
    const out = [];
    for (const session of sessions) {
      const events = await ctx.db
        .query("events")
        .withIndex("by_session_article_seq", (q) =>
          q.eq("sessionId", session.sessionId).eq("articleId", session.articleId),
        )
        .order("asc")
        .take(200);
      out.push({
        session,
        events: events.map((event) => ({
          seq: event.seq,
          ts: event.ts,
          type: event.type,
          target: event.target,
          value: event.value,
        })),
      });
    }
    return out;
  },
});

// Include empty UTC days touched by the half-open report window.
export function dailyBuckets(sessions: Doc<"sessions">[], from: number, to: number) {
  const rows: {
    day: string;
    sessions: number;
    visitors: number;
  }[] = [];
  const seen = new Map<number, Set<string>>();
  const counts = new Map<number, number>();
  for (const session of sessions) {
    const bucket = Math.floor(session.startedAt / DAY_MS);
    counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
    const visitors = seen.get(bucket) ?? new Set<string>();
    visitors.add(session.visitorId);
    seen.set(bucket, visitors);
  }
  for (let bucket = Math.floor(from / DAY_MS); bucket <= Math.floor((to - 1) / DAY_MS); bucket++) {
    rows.push({
      day: new Date(bucket * DAY_MS).toISOString().slice(0, 10),
      sessions: counts.get(bucket) ?? 0,
      visitors: seen.get(bucket)?.size ?? 0,
    });
  }
  return rows;
}

// The scheduled digest receives aggregates only.
export const periodReport = query({
  args: {
    secret: v.optional(v.string()),
    days: v.optional(v.number()),
    since: v.optional(v.number()),
    until: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await requireReportAccess(ctx, args.secret);
    const to = args.until ?? Date.now();
    const from = args.since ?? since(args.days ?? 7, to);
    if (
      !Number.isFinite(new Date(from).valueOf()) ||
      !Number.isFinite(new Date(to).valueOf()) ||
      from >= to ||
      to - from > 365 * DAY_MS
    ) {
      throw new Error("invalid report window");
    }
    const window = Math.max(1, Math.round((to - from) / DAY_MS));
    const { truncated, visits: sessions } = await reportWindow(ctx, from, to);
    const byArticle = groupByPage(sessions);
    return {
      days: window,
      truncated,
      totals: summarize(sessions),
      daily: dailyBuckets(sessions, from, to),
      topPages: [...byArticle.entries()]
        .map(([articleId, rows]) => ({
          id: articleId,
          title: articleId,
          sessions: rows.length,
          visitors: new Set(rows.map((r) => r.visitorId)).size,
        }))
        .sort((a, b) => b.sessions - a.sessions)
        .slice(0, 10),
      referrers: tally(sessions, (s) => s.referrer).slice(0, 10),
      countries: tally(sessions, (s) => s.country).slice(0, 10),
    };
  },
});

async function reportWindow(ctx: QueryCtx, from: number, to = Date.now()) {
  const all = await ctx.db
    .query("sessions")
    .withIndex("by_started", (q) => q.gte("startedAt", from).lt("startedAt", to))
    .order("desc")
    .take(MAX_SESSIONS);
  const rules = await loadExclusions(ctx);
  const excludeVisit = excludes(rules);
  const visits = all.filter((session) => !excludeVisit(session));
  return { from, to, truncated: all.length >= MAX_SESSIONS, excludedCount: all.length - visits.length, visits };
}

function referrerHost(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  try {
    const url = new URL(value);
    if (url.protocol === "https:" || url.protocol === "http:") {
      return url.hostname.slice(0, 200);
    }
  } catch {
    return undefined;
  }
  return undefined;
}

// Internal CLI query for deployment administrators.
export const summary = internalQuery({
  args: { days: v.number() },
  handler: async (ctx, { days }) => {
    const { from, to, truncated, excludedCount, visits } = await reportWindow(ctx, since(days));
    return {
      from,
      to,
      truncated,
      excludedCount,
      visits: {
        ...summarize(visits),
        byDay: dailyBuckets(visits, from, to),
        byCountry: tally(visits, (s) => s.country ?? "unknown"),
        byReferrerHost: tally(visits, (s) => referrerHost(s.referrer) ?? "direct"),
        byPath: tally(visits, (s) => s.articleId),
      },
    };
  },
});
