import { truncateSafe } from "@openworks/core";
import { isOpenEdit } from "@openworks/domain";
import { v, type ObjectType } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import {
  action,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type QueryCtx,
  type MutationCtx,
} from "./_generated/server";
import { requireOwner } from "./auth";
import { connectedNotion, notionUser, outputToken, rememberNotionIdentity } from "./connectors";
import { isClaimExpired, isCurrentBoot, ownsClaim, readClaimOwners, type ClaimOwners } from "./lib/claimLease";
import { plain } from "./lib/plain";
import {
  eligibleForEdits,
  noticeEdits,
  proposedEdit,
  queueNotion,
  remainingItems,
  saveEdits,
  visibleEdits,
} from "./suggestions";

const attempt = {
  jobId: v.id("jobs"),
  machineId: v.string(),
  bootId: v.string(),
  attempt: v.string(),
  serviceKey: v.optional(v.string()),
};
type Attempt = ObjectType<typeof attempt>;
const retryMs = 5 * 60_000;
const batchSize = 10;

const ready = (job: Doc<"jobs">) => eligibleForEdits(job) && (job.status === "done" || job.status === "suggested");

async function request(ctx: MutationCtx, job: Doc<"jobs">, output: Doc<"connectors">, redo: boolean) {
  if (!ready(job)) return false;
  if (
    job.notionConnectorId === output._id &&
    job.notionPush &&
    !(redo && (job.notionPush === "none" || job.notionPush === "failed"))
  )
    return false;
  // A later batch can fail after earlier stories already have decisions.
  return await queueNotion(ctx, job, output, redo && job.notionPush !== "failed");
}

// Backfill is opt-in. A cursor also covers imports with identical timestamps.
export const requestAll = mutation({
  args: {
    type: v.optional(v.union(v.literal("paper"), v.literal("article"), v.literal("newsletter"))),
    cursor: v.optional(v.string()),
    redo: v.optional(v.boolean()),
    limit: v.optional(v.number()),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const output = await connectedNotion(ctx);
    if (!output) return { queued: 0, next: null };
    const page = await ctx.db
      .query("jobs")
      .withIndex("by_type_createdAt", (q) => q.eq("type", args.type ?? "paper"))
      .order("desc")
      .paginate({ cursor: args.cursor ?? null, numItems: Math.max(1, Math.min(10, Math.floor(args.limit ?? 10))) });
    let queued = 0;
    for (const job of page.page) if (await request(ctx, job, output, !!args.redo)) queued++;
    return { queued, next: page.isDone ? null : page.continueCursor };
  },
});

export const retry = mutation({
  args: { jobId: v.id("jobs"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const output = await connectedNotion(ctx);
    if (!output) return false;
    const job = await ctx.db.get(args.jobId);
    return job ? await request(ctx, job, output, true) : false;
  },
});

function available(job: Doc<"jobs">, output: Doc<"connectors">, workers: ClaimOwners) {
  if (!ready(job) || job.notionConnectorId !== output._id) return false;
  if (job.notionPush === "failed") return !job.notionRetried && (job.notionPushAt ?? 0) <= workers.now - retryMs;
  if (job.notionPush === "running")
    return (
      !job.notionClaim || job.notionClaim.configAt !== output.updatedAt || isClaimExpired(job.notionClaim, workers)
    );
  return job.notionPush === "pending";
}

export const queue = query({
  args: { limit: v.optional(v.number()), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const limit = Math.min(4, Math.floor(args.limit ?? 2));
    const output = await connectedNotion(ctx);
    if (!output || limit <= 0) return [];
    const workers = await readClaimOwners(ctx, "worker");
    const ids = [];
    for (const state of ["pending", "running", "failed"] as const) {
      for (const archived of [false, undefined]) {
        for (const status of ["suggested", "done"] as const) {
          const rows = ctx.db.query("jobs").withIndex("by_notionPush", (q) => {
            const range = q
              .eq("notionConnectorId", output._id)
              .eq("archived", archived)
              .eq("status", status)
              .eq("notionPush", state);
            return state === "failed"
              ? range.eq("notionRetried", undefined).lte("notionPushAt", workers.now - retryMs)
              : range;
          });
          for await (const job of rows) {
            if (available(job, output, workers)) ids.push(job._id);
            if (ids.length === limit) return ids;
          }
        }
      }
    }
    return ids;
  },
});

export const claim = mutation({
  args: attempt,
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const output = await connectedNotion(ctx);
    if (!output) return null;
    const workers = await readClaimOwners(ctx, "worker");
    const job = await ctx.db.get(args.jobId);
    if (!job || !isCurrentBoot(args, workers) || !available(job, output, workers)) return null;
    const { items, edits } = await remainingItems(ctx, job);
    if (!items.length) {
      await ctx.db.patch(job._id, {
        notionPush: edits.length ? "done" : "none",
        notionClaim: undefined,
        notionRetried: undefined,
      });
      await ctx.runMutation(internal.suggestions.markJobDoneIfAllResolved, { jobId: job._id });
      return null;
    }
    await ctx.db.patch(job._id, {
      notionPush: "running",
      notionRetried: job.notionPush === "failed" ? true : job.notionRetried,
      notionPushAt: workers.now,
      notionPushNote: undefined,
      notionClaim: {
        claimedBy: args.machineId,
        claimBoot: args.bootId,
        attempt: args.attempt,
        configAt: output.updatedAt,
      },
    });
    const { rootPageId, databaseId, excludePages, language } = output.config ?? {};
    return {
      type: job.type ?? "newsletter",
      output: { rootPageId, databaseId, excludePages: excludePages ?? [], language: language || "en" },
      tldr: job.tldr ?? [],
      items: items.slice(0, batchSize).map((s) => ({
        index: s.index,
        title: s.title || job.title || job.url,
        url: s.url || (job.type === "newsletter" ? "" : job.url),
        summary: truncateSafe(s.summary, job.type === "newsletter" ? 1200 : 5000),
      })),
    };
  },
});

async function current(ctx: Pick<QueryCtx, "db">, args: Attempt) {
  const output = await connectedNotion(ctx);
  const job = await ctx.db.get(args.jobId);
  if (
    !job ||
    !output ||
    !ready(job) ||
    job.notionConnectorId !== output._id ||
    job.notionPush !== "running" ||
    job.notionClaim?.attempt !== args.attempt ||
    job.notionClaim.configAt !== output.updatedAt ||
    !(await ownsClaim(ctx, job.notionClaim, args))
  )
    return null;
  return { job, output };
}

export const wanted = query({
  args: attempt,
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    return !!(await current(ctx, args));
  },
});

export const tokenForClaim = internalQuery({
  args: attempt,
  handler: async (ctx, args) => {
    const output = (await current(ctx, args))?.output;
    if (!output) return null;
    return outputToken(output) ?? null;
  },
});

export const confirmConnection = internalMutation({
  args: { ...attempt, workspaceId: v.optional(v.string()), botId: v.optional(v.string()) },
  handler: async (ctx, { workspaceId, botId, ...args }) => {
    const output = (await current(ctx, args))?.output;
    if (!output) return false;
    await rememberNotionIdentity(ctx, output, workspaceId, botId);
    return true;
  },
});

// Notion can revoke a token without telling the deployment. Check it before
// spending a CLI run, then make sure the same claim still needs the work.
export const verify = action({
  args: attempt,
  handler: async (ctx, args): Promise<boolean> => {
    await requireOwner(ctx, args.serviceKey);
    const token = await ctx.runQuery(internal.notionPush.tokenForClaim, args);
    if (!token) return false;
    const { workspaceId, botId } = await notionUser(token);
    return await ctx.runMutation(internal.notionPush.confirmConnection, { ...args, workspaceId, botId });
  },
});

export const release = mutation({
  args: attempt,
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    if (await current(ctx, args))
      await ctx.db.patch(args.jobId, { notionClaim: undefined, notionPush: "failed", notionPushAt: Date.now() });
  },
});

// Write the decisions and close this attempt in one transaction. A lost
// reply or a late worker can never publish the same batch a second time.
export const save = mutation({
  args: {
    ...attempt,
    suggestions: v.array(proposedEdit),
    none: v.array(v.object({ summaryIndex: v.number(), reason: v.string() })),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const live = await current(ctx, args);
    if (!live) return false;
    const { job, output } = live;
    const { items, edits } = await remainingItems(ctx, job);
    const batch = items.slice(0, batchSize);
    const reasons = new Map(args.none.map((n) => [n.summaryIndex, n.reason.trim()]));
    const proposed = new Set(args.suggestions.map((s) => s.summaryIndex));
    const indices = new Set(batch.map((item) => item.index));
    for (const index of [...proposed, ...reasons.keys()])
      if (!indices.has(index)) throw new Error("Unknown summary index");
    const { saved } = await saveEdits(ctx, job, args.suggestions, output);
    let note;
    for (const row of batch) {
      if (saved.has(row.index)) continue;
      const reason = reasons.get(row.index);
      if (reason === undefined && !proposed.has(row.index)) throw new Error("Missing decision for a summary");
      // Filtered edits have no agent explanation. Let each client use its own language.
      note = reason ? truncateSafe(plain(reason), 300) : undefined;
      await ctx.db.patch(row._id, { notionCoveredAt: Date.now(), notionNote: note });
    }
    const more = items.length > batch.length;
    const any = saved.size > 0 || edits.length > 0;
    await ctx.db.patch(job._id, {
      notionPush: more ? "pending" : any ? "done" : "none",
      notionRetried: undefined,
      notionPushAt: Date.now(),
      notionClaim: undefined,
      notionPushNote: !more && !any ? note : undefined,
      ...(saved.size ? { status: "suggested" as const } : {}),
    });
    if (!more) {
      if (!saved.size && edits.length)
        await ctx.runMutation(internal.suggestions.markJobDoneIfAllResolved, { jobId: job._id });
      await noticeEdits(ctx, job, (await visibleEdits(ctx, job._id)).filter(isOpenEdit).length);
    }
    return true;
  },
});
