// Keeps `jobs.summaryCount` / `jobs.summaryScores` in step with the job's
// actual `summaries` rows. Lives in its own module so both summaries.ts and
// jobs.ts can call it without an import cycle.

import { v } from "convex/values";
import { lowestBy, paperFormula, shorten } from "@openworks/core";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, type MutationCtx } from "./_generated/server";
import { requireOwner } from "./auth";
import { JOB_TYPES } from "@openworks/domain";
import { literals } from "./validators";
import { detachJob } from "./topics";
import { discardNotifications, RECOMMEND_THRESHOLD } from "./notifications";
import { clearNotion } from "./suggestions";

export async function removeSummary(ctx: MutationCtx, row: Doc<"summaries">) {
  for (const id of row.figureCopies ?? []) await ctx.storage.delete(id);
  await ctx.db.delete(row._id);
}

// A full retry invalidates both kinds of notice, even if other jobs are
// still running and the queue will not flush until later.
export async function clearJobOutput(
  ctx: MutationCtx,
  jobId: Id<"jobs">,
  options: { summaries?: Doc<"summaries">[]; dryRun?: boolean } = {},
) {
  const summaries =
    options.summaries ??
    (await ctx.db
      .query("summaries")
      .withIndex("by_jobId", (q) => q.eq("jobId", jobId))
      .collect());
  const suggestions = await ctx.db
    .query("suggestions")
    .withIndex("by_jobId", (q) => q.eq("jobId", jobId))
    .collect();
  if (!options.dryRun) {
    for (const row of summaries) await removeSummary(ctx, row);
    for (const row of suggestions) await ctx.db.delete(row._id);
    await discardNotifications(ctx, jobId);
    // Replacement edits need a new decision even if the previous notice went out.
    if (suggestions.length) await ctx.db.patch(jobId, { suggestedNotifiedAt: undefined });
  }
  return { summaries: summaries.length, suggestions: suggestions.length };
}

// Prefer a captioned picture in reading order, even when the batches arrived
// in a different order. Only the Feed needs the shorter caption.
function preview(rows: Doc<"summaries">[]) {
  const stories = rows.slice().sort((a, b) => a.index - b.index);
  const pictures = stories.flatMap((story) =>
    story.figuresCheckedAt === undefined ? [] : (story.figures ?? []).map((picture) => ({ picture, story })),
  );
  const selected = pictures.find((pair) => pair.picture.caption?.trim()) ?? pictures[0];
  const insight = selected?.story.insight?.trim() || stories.find((s) => s.insight?.trim())?.insight?.trim();
  const figure = selected
    ? {
        ...selected.picture,
        caption: shorten(selected.picture.caption?.trim() || selected.story.title, 130),
      }
    : undefined;
  return { figure, insight };
}

// Always a full recompute from the summaries rows, never an increment, so a
// call site that gets missed leaves the job merely stale until its next write
// rather than permanently wrong. Cheap: one index query scoped to one job.
export async function syncSummaryAggregates(ctx: MutationCtx, jobId: Id<"jobs">) {
  const job = await ctx.db.get(jobId);
  if (!job) return;
  const rows = await ctx.db
    .query("summaries")
    .withIndex("by_jobId", (q) => q.eq("jobId", jobId))
    .collect();
  if (job.topicId) {
    if (!rows.length) await detachJob(ctx, job);
    // The removed summary may have been the only one with an embedding.
    // Older jobs can lack a saved count to compare against.
    else if (job.summaryCount === undefined || rows.length < job.summaryCount)
      await ctx.scheduler.runAfter(0, internal.topics.assignJob, { jobId });
  }
  const scores: number[] = [];
  for (const r of rows) {
    const overall =
      job.type === "paper" ? r.scores?.overall : job.type === "article" ? r.articleScores?.overall : undefined;
    if (typeof overall === "number") scores.push(overall);
  }
  scores.sort((a, b) => a - b);
  const prev = job.summaryScores ?? [];
  const scoresChanged = prev.length !== scores.length || prev.some((s, i) => s !== scores[i]);
  const patch: Partial<Doc<"jobs">> = {};
  if (job.notionPush && !rows.length) Object.assign(patch, clearNotion);
  const paper = job.type === "paper" ? lowestBy(rows, (r) => r.index) : undefined;
  const story = preview(job.type === "newsletter" || job.type === "article" ? rows : []);
  const figure = paper?.figuresCheckedAt !== undefined ? paper.figures?.[0] : story.figure;
  const insight = story.insight;
  if (paper || job.cardSummaryId) {
    const equation = paper && !figure ? paperFormula(paper.summary) : undefined;
    const changed =
      job.cardSummaryId !== paper?._id || job.figure?.url !== figure?.url || job.cardFormula !== equation?.tex;
    if (changed) {
      // A replacement summary can arrive while a worker still has the old one.
      patch.cardSummaryId = paper?._id;
      patch.cardFormula = equation?.tex;
      patch.cardRoles = undefined;
      patch.visualCaption = undefined;
      patch.cardClaim = undefined;
      patch.cardRetryAt = undefined;
    }
    if (job.cardFormulaNote !== equation?.note) patch.cardFormulaNote = equation?.note;
    // Wait for the image check so the caption describes the winning visual.
    const pending =
      (paper?.figuresCheckedAt !== undefined && !!job.tldr?.length && (changed || !job.cardRoles)) || undefined;
    if (job.cardPending !== pending) patch.cardPending = pending;
    if (!pending && job.cardClaim) patch.cardClaim = undefined;
    if (paper && paper._id !== job.cardSummaryId && paper.figuresCheckedAt === undefined)
      await ctx.scheduler.runAfter(0, internal.figures.fetchOne, { jobId });
  }
  if (job.insight !== insight) patch.insight = insight;
  if (
    job.figure?.url !== figure?.url ||
    job.figure?.caption !== figure?.caption ||
    job.figure?.width !== figure?.width ||
    job.figure?.height !== figure?.height
  )
    patch.figure = figure;
  if (job.summaryCount !== rows.length) patch.summaryCount = rows.length;
  if (scoresChanged) {
    patch.summaryScores = scores;
    // Removing or rescoring one summary can leave another that still qualifies.
    if (job.recommendedNotifiedAt !== undefined && !scores.some((score) => score >= RECOMMEND_THRESHOLD)) {
      await discardNotifications(ctx, jobId, "recommendation");
    }
  }
  // Skip the write when nothing moved — these run inside mutations the worker
  // fires constantly, and a no-op patch would still invalidate every reactive
  // query reading this row.
  if (!Object.keys(patch).length) return;
  await ctx.db.patch(jobId, patch);
}

// Backfill / repair pass. Recomputing a job's rollup reads all of its summary
// rows, and those carry a 384-d embedding plus the full summary prose, so a
// whole job type at once blows the 16MB per-transaction read limit — hence the
// batch. Call repeatedly until `remaining` is 0.
//
// Default `onlyMissing` mode skips jobs that already have a rollup, which makes
// the loop converge and makes re-runs cheap. Pass onlyMissing: false to re-derive
// rows that already have one; `repaired` is then the drift count, and a healthy
// deployment reports 0.
export const repair = mutation({
  args: {
    type: literals(JOB_TYPES),
    archived: v.optional(v.boolean()),
    batch: v.optional(v.number()),
    onlyMissing: v.optional(v.boolean()),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const archived = args.archived ?? false;
    const batch = Math.min(Math.max(args.batch ?? 60, 1), 200);
    const onlyMissing = args.onlyMissing ?? true;
    const jobs = await ctx.db
      .query("jobs")
      .withIndex("by_type_archived_createdAt", (q) => q.eq("type", args.type).eq("archived", archived))
      .collect();
    const todo = onlyMissing ? jobs.filter((j) => j.summaryCount === undefined) : jobs;
    let repaired = 0;
    for (const j of todo.slice(0, batch)) {
      const before = `${j.summaryCount ?? -1}:${(j.summaryScores ?? []).join(",")}`;
      await syncSummaryAggregates(ctx, j._id);
      const after = await ctx.db.get(j._id);
      if (after && `${after.summaryCount ?? -1}:${(after.summaryScores ?? []).join(",")}` !== before) repaired++;
    }
    return {
      type: args.type,
      archived,
      scanned: Math.min(todo.length, batch),
      repaired,
      remaining: Math.max(0, todo.length - batch),
    };
  },
});
