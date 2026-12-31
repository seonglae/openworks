import { plain } from "./lib/plain";
import { v } from "convex/values";
import { lowestBy } from "@openworks/core";

// Summaries are keyed by `index`, which is not the order they were inserted in.
// Exported because authors.ts needs the same rule, and had a byte-identical copy.
export const headOf = <T extends { index: number }>(sums: readonly T[]) => lowestBy(sums, (s) => s.index);
import { mutation, query, type MutationCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { requireOwner } from "./auth";
import { fanOutJobSummarized } from "./agentTriggers";
import { figure } from "./validators";
import { clearJobOutput, removeSummary, syncSummaryAggregates } from "./summaryAggregates";
import { chartRows, providersArg, scoreCounts } from "./jobRows";
import { patchJob } from "./lib/contentCounts";
import { resetJobFields } from "./lib/claimLease.ts";
import { detachJob } from "./topics";
import { discardNotifications, flushIfReady, queueNotification, RECOMMEND_THRESHOLD } from "./notifications";
import { queueNotion } from "./suggestions";

async function notifyRecommended(
  ctx: MutationCtx,
  job: Doc<"jobs"> | null,
  rows: Pick<Doc<"summaries">, "scores" | "articleScores">[],
) {
  if (!job || job.archived || job.recommendedNotifiedAt !== undefined) return;
  const { type } = job;
  if (type !== "paper" && type !== "article") return;
  const rubric = type === "paper" ? "scores" : "articleScores";
  const overall = Math.max(...rows.map((row) => row[rubric]?.overall ?? 0));
  if (overall >= RECOMMEND_THRESHOLD) {
    await ctx.db.patch(job._id, { recommendedNotifiedAt: Date.now() });
    await queueNotification(ctx, job, { kind: "recommendation", type, overall });
  }
}

// Worker calls this after the agent finishes writing summaries via addBatch,
// to stamp the provider that actually completed the job onto every row.
export const setProviderForJob = mutation({
  args: { jobId: v.id("jobs"), provider: v.string(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const rows = await ctx.db
      .query("summaries")
      .withIndex("by_jobId", (q) => q.eq("jobId", args.jobId))
      .collect();
    for (const r of rows) {
      if (!r.provider) await ctx.db.patch(r._id, { provider: args.provider });
    }
  },
});

export const addBatch = mutation({
  args: {
    jobId: v.id("jobs"),
    summaries: v.array(
      v.object({
        index: v.number(),
        title: v.string(),
        category: v.string(),
        summary: v.string(),
        keywords: v.array(v.string()),
        url: v.string(),
        figures: v.optional(v.array(figure)),
        insight: v.optional(v.string()),
        researchLevel: v.optional(v.string()),
        scores: v.optional(
          v.object({
            soundness: v.number(),
            originality: v.number(),
            experiments: v.number(),
            clarity: v.number(),
            impact: v.number(),
            significance: v.number(),
            overall: v.number(),
            confidence: v.optional(v.number()),
          }),
        ),
        priorWork: v.optional(
          v.array(
            v.object({
              citation: v.string(),
              relation: v.string(),
            }),
          ),
        ),
        reasoning: v.optional(v.string()),
        articleScores: v.optional(
          v.object({
            evidence: v.number(),
            logic: v.number(),
            objectivity: v.number(),
            novelty: v.number(),
            clarity: v.number(),
            impact: v.number(),
            overall: v.number(),
            verdict: v.optional(v.string()),
          }),
        ),
        tldr: v.optional(v.array(v.string())),
        provider: v.optional(v.string()),
      }),
    ),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const job = await ctx.db.get(args.jobId);
    if (job?.status === "awaiting") throw new Error("Screenshot needs review");
    const stories = job?.type === "newsletter" || job?.type === "article";
    for (const { url, title, provider, figures, insight, ...writing } of args.summaries) {
      await ctx.db.insert("summaries", {
        jobId: args.jobId,
        url,
        provider,
        title: job?.type === "paper" ? title : plain(title),
        ...plain(writing),
        insight: stories && insight?.trim() ? plain(insight.trim()) : undefined,
        figureCandidates: stories ? figures?.slice(0, 3) : undefined,
      });
    }
    await syncSummaryAggregates(ctx, args.jobId);
    await notifyRecommended(ctx, job, args.summaries);
    // A newsletter may still supply its own edits after the last story.
    if (
      job &&
      args.summaries.length &&
      (job.type === "paper" || job.type === "article" || job.status === "suggested" || job.status === "done")
    )
      await queueNotion(ctx, job);
    if (stories && args.summaries.length)
      await ctx.scheduler.runAfter(0, internal.figures.fetchStories, { jobId: args.jobId });
  },
});

// Rescore patch: agent re-reads existing summary + full paper content and
// fills only the peer-review structured fields. Used by the worker when a
// job is queued with jobs.scoresOnly === true — we keep the existing
// summary text untouched and only stamp scores/level/priorWork/reasoning
// /tldr on top.
export const patchScores = mutation({
  args: {
    summaryId: v.id("summaries"),
    researchLevel: v.optional(v.string()),
    scores: v.optional(
      v.object({
        soundness: v.number(),
        originality: v.number(),
        experiments: v.number(),
        clarity: v.number(),
        impact: v.number(),
        significance: v.number(),
        overall: v.number(),
        confidence: v.optional(v.number()),
      }),
    ),
    priorWork: v.optional(
      v.array(
        v.object({
          citation: v.string(),
          relation: v.string(),
        }),
      ),
    ),
    reasoning: v.optional(v.string()),
    articleScores: v.optional(
      v.object({
        evidence: v.number(),
        logic: v.number(),
        objectivity: v.number(),
        novelty: v.number(),
        clarity: v.number(),
        impact: v.number(),
        overall: v.number(),
        verdict: v.optional(v.string()),
      }),
    ),
    tldr: v.optional(v.array(v.string())),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const { summaryId, serviceKey: _serviceKey, ...patch } = args;
    const filtered: Record<string, unknown> = {};
    for (const [k, v_] of Object.entries(patch)) {
      if (v_ !== undefined) filtered[k] = plain(v_);
    }
    if (Object.keys(filtered).length === 0) return;
    await ctx.db.patch(summaryId, filtered);
    const patched = await ctx.db.get(summaryId);
    if (!patched) return;
    await syncSummaryAggregates(ctx, patched.jobId);
    if (args.scores || args.articleScores) await notifyRecommended(ctx, await ctx.db.get(patched.jobId), [args]);
  },
});

// Score distribution for paper + article, aggregated in one reactive query so
// archiving / rescoring updates the chart live. Buckets are 0.5-wide over the
// 1-10 overall score for both rubrics (paper `scores`, article `articleScores`).
//
// Reads the scores off the denormalized `jobs.summaryScores` rollup rather than
// querying each job's summaries. The per-job version was an N+1 that took ~7.5s
// on a cache miss, and since Convex delivers a consistent snapshot it dragged
// the row list along with it. Summary rows also carry a 384-d embedding plus
// the full summary prose, so scanning them wholesale is not an option either.
export const scoreStats = query({
  args: { providers: providersArg, archived: v.optional(v.boolean()), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const scores = async (type: "paper" | "article") =>
      scoreCounts(await chartRows(ctx, type, args.archived, args.providers));
    return { paper: await scores("paper"), article: await scores("article") };
  },
});

// Worker link-validation pass: after a job completes, the worker HEAD-checks
// every URL in each summary (inline markdown links + the url field) and
// strips ones that are definitively dead (404/410/NXDOMAIN). This patches
// the cleaned body / url back. Only these two fields are touchable.
export const patchLinks = mutation({
  args: {
    summaryId: v.id("summaries"),
    summary: v.optional(v.string()),
    url: v.optional(v.string()),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const { summaryId, serviceKey: _serviceKey, ...patch } = args;
    const filtered: Record<string, string> = {};
    for (const [k, val] of Object.entries(patch)) {
      if (val !== undefined) filtered[k] = val;
    }
    if (Object.keys(filtered).length === 0) return;
    await ctx.db.patch(summaryId, filtered);
    if (args.summary !== undefined) {
      const row = await ctx.db.get(summaryId);
      if (row && (await ctx.db.get(row.jobId))?.cardSummaryId === summaryId)
        await syncSummaryAggregates(ctx, row.jobId);
    }
  },
});

export const deleteDuplicates = mutation({
  args: { jobId: v.id("jobs"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const all = await ctx.db
      .query("summaries")
      .withIndex("by_jobId", (q) => q.eq("jobId", args.jobId))
      .collect();
    const seen = new Set<number>();
    for (const s of all) {
      if (seen.has(s.index)) {
        await removeSummary(ctx, s);
      } else {
        seen.add(s.index);
      }
    }
    await syncSummaryAggregates(ctx, args.jobId);
  },
});

export const remove = mutation({
  args: { summaryId: v.id("summaries"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const row = await ctx.db.get(args.summaryId);
    // The UI and the worker can both fire this for the same row, so a second
    // delete has to be a no-op rather than an error the caller has to swallow.
    if (!row) return;
    await removeSummary(ctx, row);
    await syncSummaryAggregates(ctx, row.jobId);
  },
});

export const listByJob = query({
  args: { jobId: v.id("jobs"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const results = await ctx.db
      .query("summaries")
      .withIndex("by_jobId", (q) => q.eq("jobId", args.jobId))
      .collect();
    return results
      .sort((a, b) => a.index - b.index)
      .map(({ figureCandidates: _pending, figureCopies: _copies, ...story }) => story);
  },
});

// Similarity search over summarized articles. Pass `query` (free-text topic,
// keywords, or a sentence) and/or `jobId` (find articles like an existing one).
// Ranks by the full-text relevance of the `summary` field, then re-weights by
// keyword overlap so topically-adjacent items rise. Deduped to one entry per
// source job. Used by the `similar_articles` MCP tool so chat / agents can pull
// related reading and connect insights across the archive.
export const findSimilar = query({
  args: {
    query: v.optional(v.string()),
    jobId: v.optional(v.id("jobs")),
    limit: v.optional(v.number()),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const limit = Math.min(Math.max(args.limit ?? 8, 1), 25);

    // Build the query text + the keyword set to re-weight against.
    let queryText = (args.query ?? "").trim();
    const seedKeywords = new Set<string>();
    let excludeJob: string | null = null;
    if (args.jobId) {
      excludeJob = args.jobId.toString();
      const src = await ctx.db
        .query("summaries")
        .withIndex("by_jobId", (q) => q.eq("jobId", args.jobId!))
        .collect();
      const parts: string[] = [];
      for (const s of src) {
        parts.push(s.title);
        for (const k of s.keywords) {
          seedKeywords.add(k.toLowerCase());
          parts.push(k);
        }
      }
      // Prefer the explicit query, but fall back to the seed article's text.
      if (!queryText) queryText = parts.join(" ");
    }
    if (args.query) for (const k of args.query.toLowerCase().split(/[\s,]+/)) if (k) seedKeywords.add(k);
    queryText = queryText.slice(0, 480).trim();
    if (!queryText) return [];

    const hits = await ctx.db
      .query("summaries")
      .withSearchIndex("by_summary_text", (q) => q.search("summary", queryText))
      .take(limit * 6);

    // Collapse to one row per job, keeping the best-scoring summary, and blend
    // the search rank with keyword overlap.
    const byJob = new Map<
      string,
      { jobId: string; title: string; category: string; keywords: string[]; url: string; score: number }
    >();
    hits.forEach((h, rank) => {
      const jid = h.jobId.toString();
      if (jid === excludeJob) return;
      const overlap = h.keywords.reduce((n, k) => n + (seedKeywords.has(k.toLowerCase()) ? 1 : 0), 0);
      const score = (hits.length - rank) / hits.length + overlap * 0.5;
      const prev = byJob.get(jid);
      if (!prev || score > prev.score) {
        byJob.set(jid, {
          jobId: jid,
          title: h.title,
          category: h.category,
          keywords: h.keywords,
          url: h.url,
          score: Math.round(score * 1000) / 1000,
        });
      }
    });
    return [...byJob.values()].sort((a, b) => b.score - a.score).slice(0, limit);
  },
});

// Token-overlap helper used by the mismatch scanner below. Lowercase,
// split on non-word, drop short tokens and obvious Korean particles —
// we want content words only (paper titles like 'Softmax', 'Transformer',
// 'Automata' show up verbatim in the source text so a single hit is enough).
function tokenize(s: string): Set<string> {
  const out = new Set<string>();
  for (const tok of s.toLowerCase().split(/[^a-zA-Z0-9\uAC00-\uD7A3]+/)) {
    if (tok.length < 4) continue;
    out.add(tok);
  }
  return out;
}

// The by_jobId index hands rows back in insertion order, so the first element is
// whichever row was written first, not the job's leading summary. A batch that
// arrived out of order, or a second batch appended later, makes those two
// disagree. Everything that wants "the job's summary" wants the lowest index.
// Find paper jobs whose stored summary doesn't match the paste content
// (token overlap between summary.title and content[0..1500] = 0). Returns
// a preview list so the caller can confirm before mutating.
export const previewMismatched = query({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const papers = await ctx.db
      .query("jobs")
      .withIndex("by_type_createdAt", (q) => q.eq("type", "paper"))
      .collect();
    const mismatched: {
      jobId: string;
      jobTitle: string;
      summaryTitle: string;
      contentHead: string;
      archived: boolean;
      overlap: number;
      titleTokens: number;
      ratio: number;
    }[] = [];
    for (const job of papers) {
      if (!job.content || job.content.length < 50) continue;
      const sums = await ctx.db
        .query("summaries")
        .withIndex("by_jobId", (q) => q.eq("jobId", job._id))
        .collect();
      const head = headOf(sums);
      if (!head) continue;
      // Compare the agent-set English job.title (matches the paper the
      // agent actually summarized) against the user's paste content.
      // Mismatch = less than 30% of title tokens appear anywhere in the
      // content's first ~3000 chars. Looser than strict 0-overlap so we
      // catch cases where one accidental common word ("model", "learning")
      // makes a wrong title look like a match.
      const probe = (job.title ?? "").trim() || head.title;
      const titleTokens = tokenize(probe);
      if (titleTokens.size === 0) continue;
      const contentTokens = tokenize(job.content.slice(0, 3000));
      let overlap = 0;
      for (const t of titleTokens) if (contentTokens.has(t)) overlap++;
      const ratio = overlap / titleTokens.size;
      const isMismatch = ratio < 0.3;
      if (isMismatch) {
        mismatched.push({
          jobId: job._id.toString(),
          jobTitle: job.title ?? "",
          summaryTitle: head.title,
          contentHead: job.content.slice(0, 200),
          archived: job.archived ?? false,
          overlap,
          titleTokens: titleTokens.size,
          ratio,
        });
      }
    }
    // Lowest-overlap first → most confident mismatches at the top.
    mismatched.sort((a, b) => a.ratio - b.ratio);
    return mismatched;
  },
});

// Unarchive every archived paste-mode paper and reset for re-summarization.
// User-facing intent: "those archived ones — most were archived because the
// summaries looked like duplicates, but those summaries were generated by
// the bugged worker, so I want them all redone with new titles + new
// summaries." Deletes existing summaries + suggestions, clears archived,
// sets status='pending' so the worker picks them up.
// Restore archived state on every paste paper currently pending EXCEPT
// the ones in keepIds. Used to undo a blanket unarchive that shouldn't
// have included papers the user had already read + archived.
export const restoreArchiveExcept = mutation({
  args: { keepIds: v.array(v.id("jobs")), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const keep = new Set(args.keepIds.map((i) => i.toString()));
    const pending = await ctx.db
      .query("jobs")
      .withIndex("by_status", (q) => q.eq("status", "pending"))
      .collect();
    let rearchived = 0;
    for (const job of pending) {
      if (job.type !== "paper") continue;
      if (keep.has(job._id.toString())) continue;
      await patchJob(ctx, job, { ...resetJobFields, archived: true, status: "done" });
      await discardNotifications(ctx, job._id);
      await fanOutJobSummarized(ctx, job, "done");
      rearchived++;
    }
    return { rearchived };
  },
});

// Reset every unarchived paste-mode paper: delete summaries + suggestions,
// status='pending'. Used after a prompt change so all currently-visible
// papers get re-summarized under the new rubric.
// Restore summaries from external recovery payload. For each entry,
// inserts the summary rows and sets job.title + status='suggested'.
// Idempotent: deletes any existing summaries for the jobId first so
// double-runs don't accumulate duplicates.
export const restoreBulk = mutation({
  args: {
    entries: v.array(
      v.object({
        jobId: v.id("jobs"),
        title: v.optional(v.string()),
        summaries: v.array(
          v.object({
            index: v.number(),
            title: v.string(),
            category: v.string(),
            summary: v.string(),
            keywords: v.array(v.string()),
            url: v.string(),
          }),
        ),
      }),
    ),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    let restored = 0;
    let summariesInserted = 0;
    for (const e of args.entries) {
      const job = await ctx.db.get(e.jobId);
      if (!job || job.status === "awaiting") continue;
      const existing = await ctx.db
        .query("summaries")
        .withIndex("by_jobId", (q) => q.eq("jobId", e.jobId))
        .collect();
      for (const s of existing) await removeSummary(ctx, s);
      await detachJob(ctx, job);
      for (const s of e.summaries) {
        await ctx.db.insert("summaries", { jobId: e.jobId, ...s });
        summariesInserted++;
      }
      const patch = {
        status: "suggested" as const,
        ...resetJobFields,
        ...(e.title ? { title: e.title } : {}),
      };
      await ctx.db.patch(e.jobId, patch);
      await fanOutJobSummarized(ctx, { ...job, title: patch.title ?? job.title }, patch.status);
      await syncSummaryAggregates(ctx, e.jobId);
      restored++;
    }
    if (restored) await flushIfReady(ctx);
    return { restored, summariesInserted };
  },
});

export const resetUnarchivedPastePapers = mutation({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const papers = await ctx.db
      .query("jobs")
      .withIndex("by_type_archived_createdAt", (q) => q.eq("type", "paper").eq("archived", false))
      .collect();
    let touched = 0;
    let summariesDeleted = 0;
    let suggestionsDeleted = 0;
    for (const job of papers) {
      if (job.status === "awaiting" || !job.content || job.content.length < 50) continue;
      const removed = await clearJobOutput(ctx, job._id);
      await ctx.db.patch(job._id, { ...resetJobFields, status: "pending" });
      await syncSummaryAggregates(ctx, job._id);
      touched++;
      summariesDeleted += removed.summaries;
      suggestionsDeleted += removed.suggestions;
    }
    if (touched) await flushIfReady(ctx);
    return { touched, summariesDeleted, suggestionsDeleted };
  },
});

export const resetArchivedPastePapers = mutation({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const papers = await ctx.db
      .query("jobs")
      .withIndex("by_type_archived_createdAt", (q) => q.eq("type", "paper").eq("archived", true))
      .collect();
    let summariesDeleted = 0;
    let suggestionsDeleted = 0;
    let touched = 0;
    for (const job of papers) {
      if (job.status === "awaiting" || !job.content || job.content.length < 50) continue;
      const removed = await clearJobOutput(ctx, job._id);
      await detachJob(ctx, job);
      await patchJob(ctx, job, { ...resetJobFields, status: "pending", archived: false });
      await syncSummaryAggregates(ctx, job._id);
      summariesDeleted += removed.summaries;
      suggestionsDeleted += removed.suggestions;
      touched++;
    }
    return { touched, summariesDeleted, suggestionsDeleted };
  },
});

// Dump every paste-mode paper's (jobId, title, summary title, content
// head). For external judging: read this list, pick which jobIds are
// mismatched, then call resetByIds with that list.
export const listAllPasteHeads = query({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const papers = await ctx.db
      .query("jobs")
      .withIndex("by_type_createdAt", (q) => q.eq("type", "paper"))
      .collect();
    const out: {
      jobId: string;
      jobTitle: string;
      summaryTitle: string;
      contentHead: string;
      archived: boolean;
    }[] = [];
    for (const job of papers) {
      if (!job.content || job.content.length < 50) continue;
      const sums = await ctx.db
        .query("summaries")
        .withIndex("by_jobId", (q) => q.eq("jobId", job._id))
        .collect();
      out.push({
        jobId: job._id.toString(),
        jobTitle: job.title ?? "",
        summaryTitle: headOf(sums)?.title ?? "",
        contentHead: job.content.slice(0, 400),
        archived: job.archived ?? false,
      });
    }
    return out;
  },
});

// Reset a specific set of jobIds (delete summaries + suggestions,
// unarchive, status='pending'). Pair with listAllPasteHeads when you
// want manual selection instead of heuristic matching.
export const resetByIds = mutation({
  args: { jobIds: v.array(v.id("jobs")), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    let summariesDeleted = 0;
    let suggestionsDeleted = 0;
    for (const id of args.jobIds) {
      const job = await ctx.db.get(id);
      if (!job || job.status === "awaiting") continue;
      const removed = await clearJobOutput(ctx, id);
      await detachJob(ctx, job);
      await patchJob(ctx, job, { ...resetJobFields, status: "pending", archived: false });
      await syncSummaryAggregates(ctx, id);
      summariesDeleted += removed.summaries;
      suggestionsDeleted += removed.suggestions;
    }
    if (args.jobIds.length) await flushIfReady(ctx);
    return { count: args.jobIds.length, summariesDeleted, suggestionsDeleted };
  },
});

// Reset every paste-mode paper job: delete all its summaries +
// suggestions, unarchive, clear job.title, set status='pending' so the
// worker re-runs it from scratch. Use this when the previous run was
// contaminated by the content-stripping bug and you no longer trust the
// heuristic to identify which rows are wrong. dryRun returns counts
// without mutating.
export const resetAllPastePapers = mutation({
  args: { dryRun: v.optional(v.boolean()), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const dry = args.dryRun ?? false;
    const papers = await ctx.db
      .query("jobs")
      .withIndex("by_type_createdAt", (q) => q.eq("type", "paper"))
      .collect();
    let jobsTouched = 0;
    let summariesDeleted = 0;
    let suggestionsDeleted = 0;
    for (const job of papers) {
      if (job.status === "awaiting" || !job.content || job.content.length < 50) continue;
      const removed = await clearJobOutput(ctx, job._id, { dryRun: dry });
      if (!dry) {
        await detachJob(ctx, job);
        await patchJob(ctx, job, { ...resetJobFields, status: "pending", archived: false });
        await syncSummaryAggregates(ctx, job._id);
      }
      jobsTouched++;
      summariesDeleted += removed.summaries;
      suggestionsDeleted += removed.suggestions;
    }
    if (!dry && jobsTouched) await flushIfReady(ctx);
    return { jobsTouched, summariesDeleted, suggestionsDeleted, dryRun: dry };
  },
});

// Reconcile: delete the wrong summaries, unarchive, set status back to
// pending so the worker re-summarizes with the fixed code path. Same
// token-overlap heuristic as previewMismatched.
export const reconcileMismatched = mutation({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const papers = await ctx.db
      .query("jobs")
      .withIndex("by_type_createdAt", (q) => q.eq("type", "paper"))
      .collect();
    const fixed: { jobId: string; oldSummaryTitle: string }[] = [];
    for (const job of papers) {
      if (job.status === "awaiting" || !job.content || job.content.length < 50) continue;
      const sums = await ctx.db
        .query("summaries")
        .withIndex("by_jobId", (q) => q.eq("jobId", job._id))
        .collect();
      const head = headOf(sums);
      if (!head) continue;
      // Compare the agent-set English job.title (matches the paper the
      // agent actually summarized) against the user's paste content.
      // Mismatch = less than 30% of title tokens appear anywhere in the
      // content's first ~3000 chars. Looser than strict 0-overlap so we
      // catch cases where one accidental common word ("model", "learning")
      // makes a wrong title look like a match.
      const probe = (job.title ?? "").trim() || head.title;
      const titleTokens = tokenize(probe);
      if (titleTokens.size === 0) continue;
      const contentTokens = tokenize(job.content.slice(0, 3000));
      let overlap = 0;
      for (const t of titleTokens) if (contentTokens.has(t)) overlap++;
      const ratio = overlap / titleTokens.size;
      const isMismatch = ratio < 0.3;
      if (isMismatch) {
        const oldTitle = head.title;
        await clearJobOutput(ctx, job._id, { summaries: sums });
        await detachJob(ctx, job);
        await patchJob(ctx, job, { ...resetJobFields, status: "pending", archived: false, title: undefined });
        await syncSummaryAggregates(ctx, job._id);
        fixed.push({ jobId: job._id.toString(), oldSummaryTitle: oldTitle });
      }
    }
    if (fixed.length) await flushIfReady(ctx);
    return { count: fixed.length, fixed };
  },
});
