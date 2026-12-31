import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, query } from "./_generated/server";
import { requireOwner } from "./auth";
import { providersArg } from "./jobRows";
import { patchInsight, patchJob, readCounts } from "./lib/contentCounts";
import { literals } from "./validators";

export const counts = query({
  args: {
    kind: literals(["newsletter", "paper", "article", "insight"] as const),
    archived: v.optional(v.boolean()),
    includeAwaiting: v.optional(v.boolean()),
    providers: providersArg,
    personal: v.optional(v.boolean()),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    return readCounts(ctx, args.kind, args);
  },
});

type Batch = { table: "jobs" | "insights" };

// Counted rows leave the index range. Starting at the front each time makes
// interrupted upgrades resumable, even when a worker changes a row in between.
export const backfillCounts = internalMutation({
  args: { table: v.optional(v.union(v.literal("jobs"), v.literal("insights"))) },
  handler: async (ctx, { table = "jobs" }): Promise<{ scanned: number; next: Batch | null }> => {
    const opts = { numItems: 100, maximumBytesRead: 2 * 1024 * 1024, cursor: null };
    if (table === "jobs") {
      const page = await ctx.db
        .query("jobs")
        .withIndex("by_bucket_type_archived", (q) => q.eq("countBucket", undefined))
        .paginate(opts);
      for (const job of page.page) await patchJob(ctx, job, {});
      return { scanned: page.page.length, next: { table: page.isDone ? "insights" : table } };
    }
    const page = await ctx.db
      .query("insights")
      .withIndex("by_bucket", (q) => q.eq("countBucket", undefined))
      .paginate(opts);
    for (const row of page.page) await patchInsight(ctx, row, {});
    return { scanned: page.page.length, next: page.isDone ? null : { table } };
  },
});

export const initializeCounts = internalAction({
  args: {},
  handler: async (ctx): Promise<number> => {
    let next: Batch | null = { table: "jobs" };
    let scanned = 0;
    while (next) {
      const page: { scanned: number; next: Batch | null } = await ctx.runMutation(internal.flow.backfillCounts, next);
      scanned += page.scanned;
      next = page.next;
    }
    return scanned;
  },
});
