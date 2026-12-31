import { plain } from "./lib/plain";
import { v, type Infer } from "convex/values";
import { mutation, query, internalQuery, internalMutation, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  connectedNotion,
  excludedPage,
  matchesNotion,
  notionId,
  notionScope,
  notionTitle,
  requireDraftConnection,
  type NotionScope,
} from "./connectors";
import { requireOwner } from "./auth";
import { fanOutJobSummarized } from "./agentTriggers";
import { isOpenEdit } from "@openworks/domain";
import { rejectReason } from "./validators.ts";
import { resetJobFields } from "./lib/claimLease.ts";
import { discardNotifications, flushIfReady, queueNotification } from "./notifications";

// Reaching a successful terminal owes the same bookkeeping jobs.updateStatus
// does: drop the error a previous failed attempt left behind, so the UI does not
// show it next to a finished run, and stamp the completion the duration readout
// reads. Callers pass the job they already loaded, since a job row carries the
// whole pasted newsletter and is not worth reading twice.
function terminalJobPatch(job: Doc<"jobs">, status: "suggested" | "done") {
  return {
    status,
    ...resetJobFields,
    ...(job.summarizingCompletedAt === undefined ? { summarizingCompletedAt: Date.now() } : {}),
  };
}

export const proposedEdit = v.object({
  summaryIndex: v.number(),
  topic: v.string(),
  pageName: v.string(),
  pageId: v.string(),
  pageUrl: v.string(),
  action: v.string(),
  content: v.string(),
  contextBefore: v.optional(v.string()),
  contextAfter: v.optional(v.string()),
});

export async function saveEdits(
  ctx: MutationCtx,
  job: Doc<"jobs">,
  edits: Infer<typeof proposedEdit>[],
  output: Doc<"connectors">,
) {
  const saved = new Set<number>();
  let count = 0;
  for (const edit of edits) {
    const { pageId, action } = edit;
    if (!edit.content.trim() || excludedPage(output.config, pageId)) continue;
    let createTitle: string | undefined;
    if (action === "create") {
      const db = output.config?.databaseId;
      createTitle = notionTitle(edit.topic);
      if (job.type !== "article" || !db || notionId(db) !== notionId(pageId) || !createTitle) continue;
      // Two jobs can arrive before either page is visible in Notion search.
      const duplicate = await ctx.db
        .query("suggestions")
        .withIndex("by_createTitle", (q) => q.eq("notionConnectorId", output._id).eq("createTitle", createTitle))
        .filter((q) => q.neq(q.field("status"), "rejected"))
        .first();
      if (duplicate) continue;
    }
    await ctx.db.insert("suggestions", {
      ...edit,
      pageId: pageId.trim(),
      jobId: job._id,
      notionConnectorId: output._id,
      createTitle,
      status: "pending",
      content: plain(edit.content),
    });
    saved.add(edit.summaryIndex);
    count++;
  }
  return { saved, count };
}

// One notice for an item's waiting edits, however many batches they come in.
export async function noticeEdits(ctx: MutationCtx, job: Doc<"jobs">, count: number) {
  if (count > 0 && !job.archived && job.suggestedNotifiedAt === undefined) {
    await ctx.db.patch(job._id, { suggestedNotifiedAt: Date.now() });
    await queueNotification(ctx, job, { kind: "suggestions", count });
  } else await flushIfReady(ctx);
}

export async function visibleEdits(ctx: Pick<QueryCtx, "db">, jobId: Id<"jobs">, scope?: NotionScope | null) {
  const active = scope === undefined ? await notionScope(ctx) : scope;
  if (!active) return [];
  const rows = await ctx.db
    .query("suggestions")
    .withIndex("by_jobId", (q) => q.eq("jobId", jobId))
    .collect();
  return rows.filter((row) => matchesNotion(active, row));
}

export async function remainingItems(ctx: MutationCtx, job: Doc<"jobs">, redo = false) {
  const edits = await visibleEdits(ctx, job._id);
  const newsletter = (job.type ?? "newsletter") === "newsletter";
  if (!newsletter && edits.length) return { edits, items: [] };
  const rows = await ctx.db
    .query("summaries")
    .withIndex("by_jobId", (q) => q.eq("jobId", job._id))
    .collect();
  const covered = new Set(edits.map((s) => s.summaryIndex));
  rows.sort((a, b) => a.index - b.index);
  const items = (newsletter ? rows : rows.slice(0, 1)).filter((row) => {
    if (covered.has(row.index) || (!redo && row.notionCoveredAt !== undefined)) return false;
    covered.add(row.index);
    return true;
  });
  return { edits, items };
}

export const clearNotion = {
  notionPush: undefined,
  notionConnectorId: undefined,
  notionPushAt: undefined,
  notionRetried: undefined,
  notionPushNote: undefined,
  notionClaim: undefined,
};

export const eligibleForEdits = (job: Doc<"jobs">) =>
  !job.archived && job.type !== "pr-fix" && !job.scoresOnly && !job.tldrOnly;

export const unfinishedDraft = (job: Doc<"jobs">) =>
  job.notionPush === "pending" || job.notionPush === "running" || job.notionPush === "failed";

export async function queueNotion(ctx: MutationCtx, job: Doc<"jobs">, output?: Doc<"connectors">, redo = false) {
  if (!eligibleForEdits(job)) return false;
  const connected = output ?? (await connectedNotion(ctx));
  if (!connected) return false;
  const { items } = await remainingItems(ctx, job, redo);
  if (!items.length) return false;
  if (redo)
    for (const item of items) {
      if (item.notionCoveredAt !== undefined)
        await ctx.db.patch(item._id, { notionCoveredAt: undefined, notionNote: undefined });
    }
  await ctx.db.patch(job._id, {
    ...clearNotion,
    notionConnectorId: connected._id,
    notionPush: "pending",
    notionPushAt: Date.now(),
  });
  return true;
}

export const addBatch = mutation({
  args: {
    jobId: v.id("jobs"),
    suggestions: v.array(proposedEdit),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const job = await ctx.db.get(args.jobId);
    if (!job) throw new Error(`job ${args.jobId} no longer exists`);
    if (job.status === "awaiting") throw new Error("Screenshot needs review");
    const output = await connectedNotion(ctx);
    const count = output ? (await saveEdits(ctx, job, args.suggestions, output)).count : 0;
    // Browser automation can supply some or all of a newsletter's edits.
    if (output && !job.notionPush && (job.type ?? "newsletter") === "newsletter") await queueNotion(ctx, job, output);
    await ctx.db.patch(args.jobId, terminalJobPatch(job, "suggested"));
    await fanOutJobSummarized(ctx, job, "suggested");
    await noticeEdits(ctx, job, count);
  },
});

export const listByJob = query({
  args: { jobId: v.id("jobs"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    return await visibleEdits(ctx, args.jobId);
  },
});

async function editForReview(ctx: MutationCtx, suggestionId: Id<"suggestions">) {
  const edit = await ctx.db.get(suggestionId);
  if (edit) requireDraftConnection(await notionScope(ctx), edit);
  return edit;
}

export const updateStatus = mutation({
  args: {
    suggestionId: v.id("suggestions"),
    status: v.union(v.literal("pending"), v.literal("approved"), v.literal("rejected"), v.literal("executed")),
    reason: v.optional(rejectReason),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const s = await editForReview(ctx, args.suggestionId);
    if (!s) return;
    await ctx.db.patch(args.suggestionId, {
      status: args.status,
      rejectReason: args.status === "rejected" ? args.reason : undefined,
    });
    if (args.status === "rejected" || args.status === "executed") {
      await ctx.runMutation(internal.suggestions.markJobDoneIfAllResolved, { jobId: s.jobId });
    }
  },
});

export const approveAll = mutation({
  args: { jobId: v.id("jobs"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const suggestions = await visibleEdits(ctx, args.jobId);
    for (const s of suggestions) {
      if (s.status === "pending") {
        await ctx.db.patch(s._id, { status: "approved" });
      }
    }
  },
});

export const rejectAll = mutation({
  args: { jobId: v.id("jobs"), reason: v.optional(rejectReason), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const suggestions = await visibleEdits(ctx, args.jobId);
    for (const s of suggestions) {
      if (isOpenEdit(s)) {
        await ctx.db.patch(s._id, { status: "rejected", rejectReason: args.reason });
      }
    }
    await ctx.runMutation(internal.suggestions.markJobDoneIfAllResolved, { jobId: args.jobId });
  },
});

export const getApproved = query({
  args: { jobId: v.id("jobs"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const suggestions = await visibleEdits(ctx, args.jobId);
    return suggestions.filter((s) => s.status === "approved");
  },
});

export const markExecuted = mutation({
  args: { suggestionId: v.id("suggestions"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    // Same contract as updateStatus(status: "executed"): tolerate a row the user
    // deleted mid-execution, and close the parent job when this was the last
    // unresolved suggestion.
    const s = await editForReview(ctx, args.suggestionId);
    if (!s) return;
    await ctx.db.patch(args.suggestionId, { status: "executed", rejectReason: undefined });
    await ctx.runMutation(internal.suggestions.markJobDoneIfAllResolved, { jobId: s.jobId });
  },
});

export const internalGetById = internalQuery({
  args: { suggestionId: v.id("suggestions") },
  handler: async (ctx, args) => {
    return await ctx.db.get(args.suggestionId);
  },
});

export const internalGetPendingByJob = internalQuery({
  args: { jobId: v.id("jobs") },
  handler: async (ctx, args) => {
    const all = await visibleEdits(ctx, args.jobId);
    return all.filter((s) => isOpenEdit(s));
  },
});

function holdsWrite(s: Doc<"suggestions"> | null, approvedAt: number) {
  return s?.status === "approved" && s.approvedAt === approvedAt;
}

// A rate limit can outlast a claim. Before sending a request, renew the
// same claim only if another attempt hasn't taken over in the meantime.
export const claimWrite = internalMutation({
  args: { suggestionId: v.id("suggestions"), renew: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const s = await editForReview(ctx, args.suggestionId);
    if (!s) return null;
    if (args.renew === undefined ? !isOpenEdit(s) : !holdsWrite(s, args.renew)) return null;
    const approvedAt = Date.now();
    await ctx.db.patch(s._id, { status: "approved", approvedAt, rejectReason: undefined });
    return approvedAt;
  },
});

export const internalSetStatus = internalMutation({
  args: {
    suggestionId: v.id("suggestions"),
    pageUrl: v.optional(v.string()),
    approvedAt: v.optional(v.number()),
    status: v.union(v.literal("pending"), v.literal("approved"), v.literal("rejected"), v.literal("executed")),
  },
  handler: async (ctx, args) => {
    if (args.approvedAt !== undefined && !holdsWrite(await ctx.db.get(args.suggestionId), args.approvedAt))
      return false;
    await ctx.db.patch(args.suggestionId, {
      status: args.status,
      rejectReason: undefined,
      approvedAt: undefined,
      ...(args.pageUrl ? { pageUrl: args.pageUrl } : {}),
    });
    return true;
  },
});

// Mark the parent job 'done' when every suggestion on it is resolved
// (executed or rejected — i.e. no pending/approved row left). Called by
// notion.ts after each approve/execute so the queue closes itself once
// the user finishes triaging, instead of agents flipping status:done
// prematurely.
export const markJobDoneIfAllResolved = internalMutation({
  args: { jobId: v.id("jobs") },
  handler: async (ctx, args) => {
    const sugs = await visibleEdits(ctx, args.jobId);
    if (sugs.length === 0) return; // no suggestions to resolve — keep job at 'suggested'
    const unresolved = sugs.some((s) => s.status === "pending" || s.status === "approved");
    if (unresolved) return;
    await discardNotifications(ctx, args.jobId, "suggestions");
    const job = await ctx.db.get(args.jobId);
    if (!job || job.status === "done") return;
    if (unfinishedDraft(job) && (await connectedNotion(ctx))?._id === job.notionConnectorId) return;
    await ctx.db.patch(args.jobId, terminalJobPatch(job, "done"));
    await fanOutJobSummarized(ctx, job, "done");
    await flushIfReady(ctx);
  },
});

export const getMissingContext = query({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    // Scan in batches with early termination instead of full collect
    const results = [];
    const scope = await notionScope(ctx);
    if (!scope) return [];
    const all = await ctx.db.query("suggestions").take(500);
    for (const s of all) {
      if (!matchesNotion(scope, s)) continue;
      // Agents can leave empty strings on both sides. Neither names a block.
      if (!s.contextBefore && !s.contextAfter) {
        results.push({
          _id: s._id,
          pageId: s.pageId,
          pageUrl: s.pageUrl,
          pageName: s.pageName,
          content: s.content,
        });
      }
    }
    return results;
  },
});

export const updateContent = mutation({
  args: {
    suggestionId: v.id("suggestions"),
    content: v.optional(v.string()),
    contextBefore: v.optional(v.string()),
    contextAfter: v.optional(v.string()),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    if (!(await editForReview(ctx, args.suggestionId))) return;
    const patch: Record<string, string> = {};
    if (args.content !== undefined) patch.content = args.content;
    if (args.contextBefore !== undefined) patch.contextBefore = args.contextBefore;
    if (args.contextAfter !== undefined) patch.contextAfter = args.contextAfter;
    await ctx.db.patch(args.suggestionId, patch);
  },
});
