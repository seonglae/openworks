import { shorten, truncateSafe } from "@openworks/core";
import { v, type ObjectType } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { requireOwner } from "./auth";
import { isClaimExpired, isCurrentBoot, ownsClaim, readClaimOwners, type ClaimOwners } from "./lib/claimLease";
import { plain } from "./lib/plain";
import { paperRoles } from "./validators";

// Card writing is independent of the main job and of any suggested edits.
// A live worker can start again on the same job after a new summary arrives.
const attempt = {
  jobId: v.id("jobs"),
  machineId: v.string(),
  bootId: v.string(),
  attempt: v.string(),
  serviceKey: v.optional(v.string()),
};
type Attempt = ObjectType<typeof attempt>;

function pending(job: Doc<"jobs">) {
  return (
    job.type === "paper" &&
    !job.archived &&
    job.cardPending &&
    !job.cardRoles &&
    job.tldr?.length &&
    (job.status === "done" || job.status === "suggested")
  );
}

function available(job: Doc<"jobs">, workers: ClaimOwners) {
  return (
    pending(job) && (job.cardRetryAt ?? 0) <= workers.now && (!job.cardClaim || isClaimExpired(job.cardClaim, workers))
  );
}

export const queue = query({
  args: { limit: v.optional(v.number()), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const limit = Math.min(Math.floor(args.limit ?? 4), 4);
    if (limit <= 0) return [];
    const workers = await readClaimOwners(ctx, "worker");
    const candidates: Doc<"jobs">[] = [];
    // Each range can contribute at most one batch. Keep the original order
    // of papers imported before the archive switch was added.
    for (const archived of [false, undefined]) {
      for (const status of ["suggested", "done"] as const) {
        const jobs = ctx.db
          .query("jobs")
          .withIndex("by_cardQueue", (q) =>
            q.eq("type", "paper").eq("archived", archived).eq("status", status).eq("cardPending", true),
          )
          .order("desc");
        const end = candidates.length + limit;
        let scanned = 0;
        for await (const job of jobs) {
          if (available(job, workers)) candidates.push(job);
          // A long run of claims or retries must not read every pasted paper.
          if (candidates.length === end || ++scanned >= 12) break;
        }
      }
    }
    return candidates
      .sort((a, b) => b.createdAt - a.createdAt || b._creationTime - a._creationTime)
      .slice(0, limit)
      .map((job) => job._id);
  },
});

export const claim = mutation({
  args: attempt,
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const workers = await readClaimOwners(ctx, "worker");
    const job = await ctx.db.get(args.jobId);
    if (!job?.cardSummaryId || !isCurrentBoot(args, workers) || !available(job, workers)) return null;
    const summary = await ctx.db.get(job.cardSummaryId);
    if (!summary || summary.jobId !== job._id) return null;
    await ctx.db.patch(job._id, {
      cardClaim: { claimedBy: args.machineId, claimBoot: args.bootId, attempt: args.attempt },
      cardRetryAt: undefined,
    });
    return {
      title: summary.title || job.title || job.url,
      summary: truncateSafe(summary.summary, 6000),
      figureCaption: job.figure?.caption,
      formula: job.cardFormula,
      formulaNote: job.cardFormulaNote,
    };
  },
});

async function current(ctx: Pick<QueryCtx, "db">, args: Attempt) {
  const job = await ctx.db.get(args.jobId);
  if (!job?.cardClaim || job.cardClaim.attempt !== args.attempt || job.archived || !job.cardPending) return null;
  return (await ownsClaim(ctx, job.cardClaim, args)) ? job : null;
}

export const wanted = query({
  args: attempt,
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    return !!(await current(ctx, args));
  },
});

export const release = mutation({
  args: attempt,
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const job = await current(ctx, args);
    if (!job) return;
    // A malformed answer should not keep every worker busy retrying it.
    await ctx.db.patch(job._id, { cardClaim: undefined, cardRetryAt: Date.now() + 15 * 60_000 });
  },
});

export const save = mutation({
  args: { ...attempt, roles: paperRoles, visualCaption: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const job = await current(ctx, args);
    if (!job) return false;
    const roles = Object.fromEntries(
      Object.entries(args.roles).flatMap(([key, value]) =>
        value?.trim() ? [[key, shorten(plain(value.trim()), 320)]] : [],
      ),
    );
    if (!Object.keys(roles).some((key) => key !== "observation")) throw new Error("Missing paper argument");
    const caption = args.visualCaption?.trim();
    await ctx.db.patch(job._id, {
      cardRoles: roles,
      visualCaption: caption && (job.figure || job.cardFormula) ? shorten(plain(caption), 400) : undefined,
      cardPending: undefined,
      cardClaim: undefined,
    });
    return true;
  },
});
