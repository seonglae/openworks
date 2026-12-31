import { claimFields, isClaimExpired, isCurrentBoot, ownerArgs, ownsClaim, readClaimOwners } from "./lib/claimLease.ts";
import type { Doc } from "./_generated/dataModel.js";
import type { QueryCtx } from "./_generated/server.js";
import { getDocumentSize, v, type Value } from "convex/values";
import { DIGEST_KINDS, type DigestKind } from "@openworks/domain";
import { mutation, query } from "./_generated/server";
import { requireOwner } from "./auth";
import { literals } from "./validators.ts";
import { matchesNotion, notionScope } from "./connectors";

const KIND = literals(DIGEST_KINDS);

// Limit the detail in the email even when a month holds thousands of items.
const SCAN = 200;
// Summaries carry a 384-float embedding and the full summary text, and Convex
// has no projection, so every row read costs its vectors too. Only this many
// jobs get their summaries pulled for scoring.
const SCORED_JOBS = 80;
// Reserve a full backlog even when the reporting window spans a month.
const RECOMMEND_DAYS = 30;
// How many due cards the mail actually carries. Vocabulary is the tail of this
// digest, not its subject: twelve cards plus a "160 more due" line made the
// study list the longest thing in the mail and buried the work above it. Four
// is a glance, which is all this section is for. The queue itself stays in the
// app, where reviewing them belongs.
const VOCAB_STUDY_N = 4;

type Window = { since: number; until: number };

function inWindow(t: number, w: Window) {
  return t >= w.since && t < w.until;
}

// Declined screenshots still count as archived, but neither they nor
// undecided uploads have anything to read.
const countsAsReading = (job: Doc<"jobs">) => job.status !== "awaiting";

function createdIn(ctx: QueryCtx, { since, until }: Window) {
  return ctx.db
    .query("jobs")
    .withIndex("by_createdAt", (q) => q.gte("createdAt", since).lt("createdAt", until))
    .order("desc");
}

function archivedIn(ctx: QueryCtx, { since, until }: Window) {
  return ctx.db
    .query("jobs")
    .withIndex("by_archived_archivedAt", (q) => q.eq("archived", true).gte("archivedAt", since).lt("archivedAt", until))
    .order("desc");
}

function counts(rows: Doc<"jobs">[]) {
  const byType: Record<string, number> = {};
  for (const j of rows) byType[j.type ?? "unknown"] = (byType[j.type ?? "unknown"] ?? 0) + 1;
  return { total: rows.length, byType, errored: rows.filter((j) => j.status === "error").length };
}

// Most digests fit in one snapshot. If the full text crowds out the counts,
// the worker can finish them in separate transactions without fetching that text.
export const countPage = query({
  args: {
    since: v.number(),
    until: v.number(),
    prevSince: v.number(),
    archived: v.boolean(),
    cursor: v.union(v.null(), v.string()),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const range = { since: args.prevSince, until: args.until };
    const rows = args.archived ? archivedIn(ctx, range) : createdIn(ctx, range);
    const page = await rows.paginate({ cursor: args.cursor, numItems: SCAN * 2, maximumBytesRead: 8_000_000 });
    const items = args.archived ? page.page : page.page.filter(countsAsReading);
    const current = items.filter((j) => (args.archived ? j.archivedAt! : j.createdAt) >= args.since);
    return {
      ...counts(current),
      prevTotal: items.length - current.length,
      next: page.isDone ? null : page.continueCursor,
    };
  },
});

type ReadLimits = { ceilingMiB?: number; limit?: number };

// Every index returns full documents. A job can carry a whole paper, and
// counting it again in the archive costs another read. Stop below 16 MiB
// so the last document (up to 1 MiB) fits. Earlier ceilings are cumulative
// so small sections leave their unused space for the rest of the email.
function snapshotBudget() {
  let bytes = 0;
  let truncated = false;
  async function read<T extends Record<string, Value>>(
    rows: AsyncIterable<T>,
    { ceilingMiB = 15, limit = SCAN, include }: ReadLimits & { include?: (row: T) => boolean } = {},
  ) {
    const ceiling = ceilingMiB * 1024 * 1024;
    const result: T[] = [];
    if (bytes >= ceiling) return { rows: result, capped: true };
    for await (const row of rows) {
      bytes += getDocumentSize(row);
      // A skipped upload costs bytes but shouldn't take a summary slot.
      const keep = !include || include(row);
      const full = keep && result.length === limit;
      if (keep && !full) result.push(row);
      if (full || bytes >= ceiling) return { rows: result, capped: true, lastRead: row };
    }
    return { rows: result, capped: false };
  }

  // Only lost entries from the reported period warrant a warning. Samples
  // and totals share the byte budget but can be shortened or recounted.
  async function entries<T extends Record<string, Value>>(rows: AsyncIterable<T>, limits?: ReadLimits) {
    const page = await read(rows, limits);
    truncated ||= page.capped;
    return page.rows;
  }
  return {
    read,
    entries,
    get truncated() {
      return truncated;
    },
  };
}

export const snapshot = query({
  args: {
    since: v.number(),
    until: v.number(),
    // Adjacent calendar months can have different lengths.
    prevSince: v.optional(v.number()),
    // Calendar entries use the worker's local dates. Converting midnight to
    // UTC here can move the first day into the preceding month.
    days: v.optional(v.object({ from: v.string(), through: v.string() })),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const w: Window = { since: args.since, until: args.until };
    const prev: Window | null = args.prevSince === undefined ? null : { since: args.prevSince, until: args.since };

    // ── Jobs in the window (papers, newsletters, articles) ────────────────
    const budget = snapshotBudget();
    const { rows: jobs, capped: jobsCapped } = await budget.read(createdIn(ctx, w), {
      ceilingMiB: 4,
      include: countsAsReading,
    });
    const { byType, total, errored } = counts(jobs);

    // Keep the reported period out of both index ranges. Its rows would
    // otherwise use up the shortlist before we got to any recommendations.
    // The older range also covers the comparison period, which can be longer.
    const backlogStart = w.since - RECOMMEND_DAYS * 86_400_000;
    const { rows: arrivals } = await budget.read(
      ctx.db
        .query("jobs")
        .withIndex("by_createdAt", (q) => q.gte("createdAt", w.until))
        .order("desc"),
      { ceilingMiB: 5, include: countsAsReading },
    );
    const earlier = await budget.read(
      createdIn(ctx, { since: Math.min(backlogStart, prev?.since ?? backlogStart), until: w.since }),
      { ceilingMiB: 7, include: countsAsReading },
    );
    const prevTotal = prev ? earlier.rows.filter((j) => inWindow(j.createdAt, prev)).length : null;
    // The index runs newest first. Once we reach older recommendations,
    // the comparison is complete even if the rest of the backlog won't fit.
    const prevCapped =
      prev !== null && earlier.capped && (!earlier.lastRead || earlier.lastRead.createdAt >= prev.since);
    const backlog = [...arrivals, ...earlier.rows].filter((j) => !j.archived && j.createdAt >= backlogStart);

    // A job cleared this month may have been saved much earlier.
    const archive = await budget.read(archivedIn(ctx, w), { ceilingMiB: 9 });
    const archived = counts(archive.rows);
    const archivedPrev = prev ? await budget.read(archivedIn(ctx, prev), { ceilingMiB: 10 }) : null;
    const countsTruncated = jobsCapped || prevCapped || archive.capped || !!archivedPrev?.capped;

    // Notion suggestions the user acted on. `suggestions` carries no timestamp
    // of its own, so the window is taken from _creationTime.
    const scope = await notionScope(ctx);
    const inWin = scope
      ? (
          await budget.entries(
            ctx.db
              .query("suggestions")
              .withIndex("by_creation_time", (q) => q.gte("_creationTime", w.since).lt("_creationTime", w.until))
              .order("desc"),
            { ceilingMiB: 11, limit: SCAN * 2 },
          )
        ).filter((row) => matchesNotion(scope, row))
      : [];
    const suggestions = {
      approved: inWin.filter((r) => r.status === "approved" || r.status === "executed").length,
      rejected: inWin.filter((r) => r.status === "rejected").length,
      pending: inWin.filter((r) => r.status === "pending").length,
    };

    // Summaries, one job at a time. Only paper jobs carry `scores.overall`, so
    // counting scored summaries next to a job count made 13 read / 9 scored
    // look like four papers went unscored when the other four were a newsletter
    // and an article that are not scored at all. Papers and articles are kept
    // apart here so the digest can say that plainly.
    type Item = {
      title: string;
      url: string;
      summary: string;
      overall?: number;
      category: string;
      jobId: string;
      type: string;
      tldr?: string[];
    };
    const papers: Item[] = [];
    // Articles and newsletters used to share one bucket, which put a link roundup
    // next to a piece that was actually read. They are separate sections now, and
    // the reading, papers then articles, outranks the roundup.
    const articles: Item[] = [];
    const newsletters: Item[] = [];

    const itemsOf = async (j: (typeof jobs)[number]): Promise<Item[]> => {
      // Leave room for the remaining tables, including the month's reports.
      const rows = ctx.db.query("summaries").withIndex("by_jobId", (q) => q.eq("jobId", j._id));
      const limits = { ceilingMiB: 12, limit: 100 };
      const sums = inWindow(j.createdAt, w)
        ? await budget.entries(rows, limits)
        : (await budget.read(rows, limits)).rows;
      return sums.map((s) => ({
        title: s.title,
        url: s.url,
        summary: s.summary.slice(0, 1200),
        overall: s.scores?.overall,
        category: s.category,
        // What the piece is about, as opposed to what kind of thing it is.
        // `category` answers "paper or article", which is not a topic, so the
        // digest groups on these instead.
        keywords: s.keywords ?? [],
        jobId: j._id as string,
        type: j.type ?? "unknown",
        // `tldr` belongs to the job, so it only describes this row when the
        // job produced this row alone. A newsletter fans out to a summary per
        // article, and stamping all of them with the newsletter's tldr made
        // eleven different articles read as one repeated blurb while their
        // own summaries went unshown.
        tldr: sums.length === 1 ? j.tldr : undefined,
      }));
    };

    for (const j of jobs.slice(0, SCORED_JOBS)) {
      for (const item of await itemsOf(j)) {
        if (j.type === "paper") papers.push(item);
        else if (j.type === "newsletter") newsletters.push(item);
        else articles.push(item);
      }
    }
    papers.sort((a, b) => (b.overall ?? 0) - (a.overall ?? 0));
    const scored = papers.filter((p) => p.overall !== undefined);
    const scoreMean = scored.length > 0 ? scored.reduce((n, s) => n + (s.overall ?? 0), 0) / scored.length : null;

    // ── What to read today ────────────────────────────────────────────────
    // The window above answers "what did I read yesterday", and on any day
    // nothing was processed that is an empty mail. The reading the digest
    // leads with is a recommendation instead: everything still unarchived in
    // the recent backlog, best first. A quiet day then still arrives with a
    // queue to triage rather than a page of headings with nothing under them.
    const recPapers: Item[] = [];
    const recArticles: Item[] = [];
    const recNewsletters: Item[] = [];
    for (const j of backlog.slice(0, SCORED_JOBS)) {
      for (const item of await itemsOf(j)) {
        if (j.type === "paper") recPapers.push(item);
        else if (j.type === "newsletter") recNewsletters.push(item);
        else recArticles.push(item);
      }
    }
    recPapers.sort((a, b) => (b.overall ?? 0) - (a.overall ?? 0));

    // ── Insights ──────────────────────────────────────────────────────────
    const insights = (
      await budget.entries(
        ctx.db
          .query("insights")
          .withIndex("by_createdAt", (q) => q.gte("createdAt", w.since).lt("createdAt", w.until))
          .order("desc"),
        { ceilingMiB: 13 },
      )
    ).map((i) => ({
      text: i.text,
      source: i.source,
      sourceUrl: i.sourceUrl,
      origin: i.origin,
      status: i.status,
      notionPageName: i.notionPageName,
      notionPageUrl: i.notionPageUrl,
    }));

    // ── Research projects ─────────────────────────────────────────────────
    // Small table, and the digest wants the whole board rather than a window:
    // a project that did not move this week is exactly what the user should
    // see. Embeddings are stripped on the way out.
    const projects = (await budget.entries(ctx.db.query("researchProjects"), { ceilingMiB: 13 })).map((p) => ({
      slug: p.slug,
      title: p.title,
      kind: p.kind,
      phase: p.phase,
      venue: p.venue,
      deadline: p.deadline,
    }));

    const moves = (
      await budget.entries(
        ctx.db
          .query("researchTimeline")
          .withIndex("by_at", (q) => q.gte("at", w.since).lt("at", w.until))
          .order("desc"),
        { ceilingMiB: 13 },
      )
    ).map((t) => ({ researchSlug: t.researchSlug, state: t.state, note: t.note, at: t.at, actor: t.actor }));

    const sinceDay = args.days?.from ?? new Date(w.since).toISOString().slice(0, 10);
    const untilDay = new Date(w.until).toISOString().slice(0, 10);
    const throughDay = args.days?.through ?? untilDay;

    // ── Agent reports ─────────────────────────────────────────────────────
    // What each agent said it did, day by day. `moves` above only exists where
    // a phase changed, which is a minority of days; this is the record of the
    // rest of them. Indexed range rather than a scan, since `day` sorts.
    const reportRows = await budget.entries(
      ctx.db
        .query("researchReports")
        .withIndex("by_day", (q) => q.gte("day", sinceDay).lte("day", throughDay))
        .order("desc"),
      { ceilingMiB: 14 },
    );
    const reports = reportRows.map((r) => ({
      researchSlug: r.researchSlug,
      day: r.day,
      author: r.author,
      body: r.body.slice(0, 1200),
    }));

    // ── Plans ─────────────────────────────────────────────────────────────
    // Older plans must not consume this month's read budget.
    const planRows = await budget.entries(
      ctx.db.query("planItems").withIndex("by_date", (q) => q.gte("date", sinceDay).lte("date", throughDay)),
    );
    const planItems = planRows.map((p) => ({
      title: p.title,
      date: p.date,
      kind: p.kind,
      done: p.done,
      time: p.time,
      tags: p.tags,
    }));

    // ── Diet ──────────────────────────────────────────────────────────────
    const food = (
      await budget.entries(
        ctx.db
          .query("foodEntries")
          .withIndex("by_date", (q) => q.gte("date", sinceDay).lte("date", throughDay))
          .order("desc"),
      )
    ).filter((f) => f.status === "done");
    const dietDays = new Set(food.map((f) => f.date));
    const diet = {
      entries: food.length,
      days: dietDays.size,
      kcal: food.reduce((n, f) => n + (f.kcal ?? 0), 0),
      protein: food.reduce((n, f) => n + (f.protein ?? 0), 0),
      carbs: food.reduce((n, f) => n + (f.carbs ?? 0), 0),
      fat: food.reduce((n, f) => n + (f.fat ?? 0), 0),
    };

    // ── Vocab ─────────────────────────────────────────────────────────────
    const vocabAdded = (
      await budget.entries(
        ctx.db
          .query("expressions")
          .withIndex("by_createdAt", (q) => q.gte("createdAt", w.since).lt("createdAt", w.until))
          .order("desc"),
      )
    ).map((x) => ({ en: x.en, jp: x.jp, meaning: x.meaning, reps: x.reps }));

    // Read the overdue queue last so it cannot crowd out the period's entries.
    const { rows: allDue } = await budget.read(
      ctx.db.query("expressions").withIndex("by_due", (q) => q.lte("due", untilDay)),
      { limit: SCAN * 4 },
    );
    const study = allDue.slice(0, VOCAB_STUDY_N).map((x) => ({
      // Carried so the mail can link a card back to the row it came from.
      id: x._id,
      en: x.en,
      jp: x.jp,
      reading: x.reading,
      meaning: x.meaning,
      example: x.example,
      ipa: x.ipa,
      ko: x.ko,
      due: x.due,
      reps: x.reps,
    }));

    return {
      window: { since: w.since, until: w.until, hasPrev: prev !== null },
      truncated: jobsCapped || budget.truncated || jobs.length > SCORED_JOBS,
      // The headline: what was cleared, not what arrived.
      countsTruncated,
      archived: { total: archived.total, byType: archived.byType, prevTotal: archivedPrev?.rows.length ?? null },
      suggestions,
      jobs: { total, prevTotal, byType, errored },
      papers: { count: byType.paper ?? 0, scored: scored.length, mean: scoreMean, items: papers.slice(0, 10) },
      articles: { count: byType.article ?? 0, items: articles.slice(0, 12) },
      newsletters: { count: byType.newsletter ?? 0, items: newsletters.slice(0, 12) },
      recommend: {
        papers: recPapers.slice(0, 30),
        articles: recArticles.slice(0, 30),
        newsletters: recNewsletters.slice(0, 20),
      },
      insights,
      research: { projects, moves, reports },
      planItems,
      vocab: { added: vocabAdded, due: allDue.length, study, moreDue: Math.max(0, allDue.length - study.length) },
      diet,
    };
  },
});

const period = { kind: KIND, periodKey: v.string(), serviceKey: v.optional(v.string()) };
const sender = { ...period, ...ownerArgs };

function findPeriod(ctx: QueryCtx, args: { kind: DigestKind; periodKey: string }) {
  return ctx.db
    .query("digestSends")
    .withIndex("by_kind_period", (q) => q.eq("kind", args.kind).eq("periodKey", args.periodKey))
    .unique();
}

export const claimSend = mutation({
  args: sender,
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const row = await findPeriod(ctx, args);
    if (row?.sentAt !== undefined || row?.attemptedAt !== undefined) return false;
    const owners = await readClaimOwners(ctx, "worker");
    if ((args.machineId !== undefined || args.bootId !== undefined) && !isCurrentBoot(args, owners)) return false;
    const claim = claimFields(args, owners.now);
    if (row) {
      // A worker from before claims had owners never says when it starts to
      // mail, so its claim may stand for a message that is already out.
      if (row.claimedBy === undefined || !isClaimExpired(row, owners)) return false;
      await ctx.db.patch(row._id, claim);
    } else {
      await ctx.db.insert("digestSends", { ...claim, kind: args.kind, periodKey: args.periodKey });
    }
    return true;
  },
});

// After this point the mailbox may have accepted the message, even if
// recording the result fails. No second process may cross this boundary.
export const markAttempt = mutation({
  args: sender,
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const row = await findPeriod(ctx, args);
    if (!row || row.attemptedAt !== undefined || row.sentAt !== undefined || !(await ownsClaim(ctx, row, args)))
      return false;
    await ctx.db.patch(row._id, { attemptedAt: Date.now() });
    return true;
  },
});

export const releaseClaim = mutation({
  args: sender,
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const row = await findPeriod(ctx, args);
    if (!row || row.sentAt !== undefined || row.attemptedAt !== undefined || !(await ownsClaim(ctx, row, args)))
      return false;
    await ctx.db.delete(row._id);
    return true;
  },
});

export const recordSend = mutation({
  args: { ...sender, subject: v.optional(v.string()), error: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const row = await findPeriod(ctx, args);
    if (!row || row.sentAt !== undefined || !(await ownsClaim(ctx, row, args))) return false;
    // That worker does not mark an attempt either, only that it is done.
    if (!args.error && row.attemptedAt === undefined && row.claimedBy !== undefined) return false;
    await ctx.db.patch(row._id, { sentAt: Date.now(), subject: args.subject, error: args.error });
    return true;
  },
});

export const retrySend = mutation({
  args: period,
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const row = await findPeriod(ctx, args);
    if (!row?.error || row.attemptedAt !== undefined) return false;
    await ctx.db.delete(row._id);
    return true;
  },
});

export const recentSends = query({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    return await ctx.db.query("digestSends").order("desc").take(20);
  },
});
