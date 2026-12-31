import { CAPTURE_TYPES } from "@openworks/domain";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { requireOwner } from "./auth";
import { addManualInsights } from "./insights";
import { createJob } from "./jobs";
import { literals } from "./validators";

// A phone can lose the reply after the write. Check both destinations in
// the same transaction as the insert, so even a simultaneous retry is safe.
export const capture = internalMutation({
  args: {
    serviceKey: v.string(),
    type: literals([...CAPTURE_TYPES, "screenshot"] as const),
    url: v.string(),
    content: v.string(),
    imageId: v.optional(v.id("_storage")),
    shareId: v.optional(v.string()),
  },
  handler: async (ctx, { serviceKey, type: kind, url, content, imageId, shareId }) => {
    await requireOwner(ctx, serviceKey);
    if (shareId) {
      const job = await ctx.db
        .query("jobs")
        .withIndex("by_shareId", (q) => q.eq("shareId", shareId))
        .first();
      const notes = await ctx.db
        .query("insights")
        .withIndex("by_shareId", (q) => q.eq("shareId", shareId))
        .collect();
      if (job || notes.length) {
        if (imageId && imageId !== (job ?? notes[0]).imageId) await ctx.storage.delete(imageId);
        if (job) return { jobId: job._id };
        return imageId ? { insightId: notes[0]._id } : { added: notes.length };
      }
    }

    if (kind === "insight") {
      const raw = content.includes(url) ? content : [content, url].filter(Boolean).join("\n");
      const ids = await addManualInsights(ctx, raw, imageId, shareId);
      return imageId ? { insightId: ids[0] } : { added: ids.length };
    }

    // A link or text shared as a screenshot has no picture to review.
    const type = kind === "screenshot" ? "article" : kind;
    const review = kind === "screenshot" && imageId !== undefined;
    // The worker treats content as the full source and can skip fetching the link.
    const input = url ? { shareCaption: content || undefined } : { content };
    if (url) {
      const previous = await ctx.db
        .query("jobs")
        .withIndex("by_url", (q) => q.eq("url", url))
        .filter((q) =>
          q.and(
            q.eq(q.field("type"), type),
            q.neq(q.field("archived"), true),
            q.neq(q.field("status"), "error"),
            q.eq(q.field("shareCaption"), input.shareCaption),
            q.eq(q.field("content"), undefined),
          ),
        )
        .first();
      if (previous) return { jobId: previous._id };
    }
    // Shortcuts use the screenshot key for retries and the phone's last
    // upload. A newsletter with an email ID would trigger a mailbox fetch.
    const emailId = imageId && type === "article" ? shareId : undefined;
    const job = await createJob(ctx, {
      serviceKey,
      url,
      ...input,
      imageId,
      type,
      emailId,
      shareId,
      status: review ? "awaiting" : undefined,
    });
    if (imageId && job.imageId !== imageId) await ctx.storage.delete(imageId);
    if (review && job.created) {
      // Schedule alongside the insert so concurrent retries send just one alert.
      await ctx.scheduler.runAfter(0, internal.pushNode.broadcast, {
        title: "Screenshot waiting",
        body: "Approve it as an article or a paper, or decline it.",
        url: `/?item=${job.jobId}`,
      });
    }
    return { jobId: job.jobId };
  },
});
