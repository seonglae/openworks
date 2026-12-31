import { plain } from "./lib/plain";
import {
  canClaim,
  claimFields,
  HEARTBEAT_FRESH_MS,
  isClaimExpired,
  ownerArgs,
  ownsClaim,
  readClaimOwners,
  resetJobFields,
  unclaimed,
  type ClaimOwners,
} from "./lib/claimLease.ts";
import { v, type Infer, type ObjectType } from "convex/values";
import { paginationOptsValidator } from "convex/server";
import { mutation, query, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireOwner } from "./auth";
import { clearPaperAuthors } from "./authors";
import { fanOutJobSummarized } from "./agentTriggers";
import {
  chartRows,
  dateCounts,
  issueCounts,
  matchesDate,
  matchesScore,
  providersArg,
  visibleJobs,
  withoutCaption,
  withoutContent,
} from "./jobRows";
import { insertJob, patchJob, readCounts, removeCounted } from "./lib/contentCounts";
import { cleanPaperUrl, normalizePaperTitle, openAlexWorkId } from "@openworks/core";
import { detachJob, onJobTitle } from "./topics";
import { discardNotifications, flushIfReady } from "./notifications";
import { JOB_STATUSES, JOB_TYPES, isTerminalJobStatus } from "@openworks/domain";
import { literals } from "./validators";
import { clearJobOutput, syncSummaryAggregates } from "./summaryAggregates";
import { connectedNotion } from "./connectors";
import { clearNotion, queueNotion, unfinishedDraft, visibleEdits } from "./suggestions";

// A stopped draft can share a worker boot with the next summary attempt.
const pauseDraft = (job: Doc<"jobs">) =>
  job.notionClaim ? { notionClaim: undefined, notionPush: "pending" as const } : {};

const JOB_TYPE = literals(JOB_TYPES);
const JOB_STATUS = literals(JOB_STATUSES);

// Older callers can pass any tab key. Keep unknown tabs as empty results.
const asJobType = (t: string | undefined) => t as Doc<"jobs">["type"] | undefined;

export const getContent = query({
  args: { jobId: v.id("jobs"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const job = await ctx.db.get(args.jobId);
    return job?.content ?? null;
  },
});

const createArgs = v.object({
  url: v.string(),
  content: v.optional(v.string()),
  title: v.optional(v.string()),
  type: v.optional(JOB_TYPE),
  status: v.optional(JOB_STATUS),
  emailId: v.optional(v.string()),
  imageId: v.optional(v.id("_storage")),
  imageIds: v.optional(v.array(v.id("_storage"))),
  createdAt: v.optional(v.number()),
  serviceKey: v.optional(v.string()),
});

export async function createJob(
  ctx: MutationCtx,
  args: Infer<typeof createArgs> & Pick<Doc<"jobs">, "shareId" | "shareCaption">,
) {
  await requireOwner(ctx, args.serviceKey);
  if (args.emailId) {
    const existing = await ctx.db
      .query("jobs")
      .withIndex("by_emailId", (q) => q.eq("emailId", args.emailId))
      .first();
    if (existing) return { jobId: existing._id, imageId: existing.imageId, created: false };
  }
  // Keep imageId = first attachment for the single-image worker path / old UI.
  const imageIds = args.imageIds && args.imageIds.length > 0 ? args.imageIds : undefined;
  const firstImage = args.imageId ?? imageIds?.[0];
  const jobId = await insertJob(ctx, {
    url: args.url,
    ...(args.content ? { content: args.content } : {}),
    ...(args.title ? { title: args.title } : {}),
    ...(firstImage ? { imageId: firstImage } : {}),
    ...(imageIds ? { imageIds } : {}),
    type: args.type ?? "newsletter",
    archived: false,
    status: args.status ?? "pending",
    shareId: args.shareId,
    shareCaption: args.shareCaption,
    emailId: args.emailId,
    createdAt: args.createdAt ?? Date.now(),
  });
  if (args.status)
    await fanOutJobSummarized(ctx, { _id: jobId, type: args.type, title: args.title, url: args.url }, args.status);
  return { jobId, imageId: firstImage, created: true };
}

export const create = mutation({
  args: createArgs,
  handler: async (ctx, args) => (await createJob(ctx, args)).jobId,
});

export const awaiting = query({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const uploads = await ctx.db
      .query("jobs")
      .withIndex("by_status_archived_createdAt", (q) => q.eq("status", "awaiting").eq("archived", false))
      .order("desc")
      .collect();
    // The phone can paint the cards without making a request for each picture.
    return Promise.all(
      uploads.map(async ({ content, shareCaption, ...job }) => {
        const image = job.imageId ?? job.imageIds?.[0];
        return { ...job, imageUrl: image ? await ctx.storage.getUrl(image) : null };
      }),
    );
  },
});

export const decideIntake = mutation({
  args: {
    jobId: v.id("jobs"),
    approve: v.boolean(),
    type: v.optional(v.union(v.literal("article"), v.literal("paper"))),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, { jobId, approve, type, serviceKey }) => {
    await requireOwner(ctx, serviceKey);
    const job = await ctx.db.get(jobId);
    // A stale card on another screen must not reverse the first decision.
    if (!job || job.status !== "awaiting" || job.archived) return null;
    if (approve) {
      await patchJob(ctx, job, { type: type ?? "article", status: "pending" });
      return "queued";
    }
    // Keep the deduplication key and the picture. Unarchiving restores review.
    await patchJob(ctx, job, { archived: true, archivedAt: Date.now() });
    return "declined";
  },
});

async function deleteUpload(ctx: MutationCtx, job: Doc<"jobs">) {
  const images = new Set(job.imageIds);
  if (job.imageId) images.add(job.imageId);
  for (const image of images) await ctx.storage.delete(image);
  await removeCounted(ctx, job._id);
}

export const discardIntake = mutation({
  args: { jobId: v.id("jobs"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, { jobId, serviceKey }) => {
    await requireOwner(ctx, serviceKey);
    const job = await ctx.db.get(jobId);
    if (!job || job.status !== "awaiting" || job.archived) return null;
    await deleteUpload(ctx, job);
    return "deleted";
  },
});

// Clipboard image upload for paper/article submissions: UI requests an
// upload URL, POSTs the pasted image, and passes the resulting storageId
// to jobs:create as imageId.
export const generateUploadUrl = mutation({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    return await ctx.storage.generateUploadUrl();
  },
});

// Worker resolves the pasted image to a short-lived URL to download it
// into ./tmp before spawning the agent.
export const imageUrl = query({
  args: { jobId: v.id("jobs"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const job = await ctx.db.get(args.jobId);
    if (!job?.imageId) return null;
    return await ctx.storage.getUrl(job.imageId);
  },
});

// All pasted screenshots for a job as short-lived URLs (multi-image paste).
// Falls back to the single imageId for older rows.
export const imageUrls = query({
  args: { jobId: v.id("jobs"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const job = await ctx.db.get(args.jobId);
    if (!job) return [];
    const ids = job.imageIds && job.imageIds.length > 0 ? job.imageIds : job.imageId ? [job.imageId] : [];
    const urls = await Promise.all(ids.map((id) => ctx.storage.getUrl(id)));
    return urls.filter((u): u is string => u !== null);
  },
});

const resetPaperUrlLookup = { paperUrlAttemptedAt: undefined, paperUrlRetryAt: undefined };

export const setUrl = mutation({
  args: { jobId: v.id("jobs"), url: v.string(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const job = await ctx.db.get(args.jobId);
    // The same title search supplied both the link and the work used for credits.
    const corrected = job?.type === "paper" && job.paperUrlFromTitle && job.url !== args.url;
    if (corrected) await clearPaperAuthors(ctx, args.jobId);
    await ctx.db.patch(args.jobId, {
      url: args.url,
      paperUrlFromTitle: undefined,
      ...resetPaperUrlLookup,
      ...(corrected ? { openAlexId: undefined, authorsResolvedAt: undefined } : {}),
    });
  },
});

const PAPER_URL_RETRY_MS = 7 * 24 * 60 * 60_000;
const PAPER_URL_STATUSES = ["done", "suggested"] as const;

async function nextPaperForUrl(ctx: MutationCtx, now: number) {
  // Until the agent finishes, a title can still be a label on a paste or screenshot.
  // Read only the head of each range. Legacy papers have no archive flag.
  let retry: Doc<"jobs"> | null = null;
  for (const archived of [false, undefined, true]) {
    for (const status of PAPER_URL_STATUSES) {
      const paper = await ctx.db
        .query("jobs")
        .withIndex("by_paperUrlResolution", (q) =>
          q.eq("type", "paper").eq("url", "").eq("archived", archived).eq("status", status).lte("paperUrlRetryAt", now),
        )
        .first();
      if (!paper) continue;
      if (paper.paperUrlRetryAt === undefined) return paper;
      if (retry?.paperUrlRetryAt === undefined || paper.paperUrlRetryAt < retry.paperUrlRetryAt) retry = paper;
    }
  }
  return retry;
}

export const claimPaperUrl = mutation({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, { serviceKey }) => {
    await requireOwner(ctx, serviceKey);
    const attemptedAt = Date.now();
    const paper = await nextPaperForUrl(ctx, attemptedAt);
    if (!paper) return null;
    // An interrupted worker leaves the same deadline as a completed miss.
    await ctx.db.patch(paper._id, {
      paperUrlAttemptedAt: attemptedAt,
      paperUrlRetryAt: attemptedAt + PAPER_URL_RETRY_MS,
    });
    return {
      jobId: paper._id,
      attemptedAt,
      title: paper.title ?? "",
      expectedOpenAlexId: paper.openAlexId ?? null,
    };
  },
});

export const releasePaperUrl = mutation({
  args: { jobId: v.id("jobs"), attemptedAt: v.number(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, { jobId, attemptedAt, serviceKey }) => {
    await requireOwner(ctx, serviceKey);
    const paper = await ctx.db.get(jobId);
    if (paper?.type !== "paper" || paper.url !== "" || paper.paperUrlAttemptedAt !== attemptedAt) return false;
    // An empty deadline would send the same failed paper ahead of every newer one.
    await ctx.db.patch(jobId, { paperUrlAttemptedAt: undefined, paperUrlRetryAt: Date.now() + 5 * 60_000 });
    return true;
  },
});

export const savePaperUrl = mutation({
  args: {
    jobId: v.id("jobs"),
    attemptedAt: v.number(),
    title: v.string(),
    expectedOpenAlexId: v.union(v.string(), v.null()),
    url: v.union(v.string(), v.null()),
    openAlexId: v.union(v.string(), v.null()),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const paper = await ctx.db.get(args.jobId);
    // The title, source or author match may have changed during the search.
    if (
      paper?.type !== "paper" ||
      !PAPER_URL_STATUSES.some((status) => status === paper.status) ||
      paper.url !== "" ||
      paper.paperUrlAttemptedAt !== args.attemptedAt ||
      (paper.title ?? "") !== args.title ||
      (paper.openAlexId ?? null) !== args.expectedOpenAlexId
    )
      return false;

    const url = cleanPaperUrl(args.url);
    const openAlexId = openAlexWorkId(args.openAlexId);
    if (args.url !== null && !url) throw new Error("Invalid paper URL");
    if (args.openAlexId !== null && !openAlexId) throw new Error("Invalid OpenAlex ID");
    // A title edit can reopen the lookup while the previous work's credits remain.
    const changed = openAlexWorkId(paper.openAlexId) !== openAlexId;
    if (changed) await clearPaperAuthors(ctx, paper._id);
    await ctx.db.patch(paper._id, {
      url: url ?? "",
      paperUrlFromTitle: url ? true : undefined,
      paperUrlAttemptedAt: undefined,
      paperUrlRetryAt: url ? undefined : paper.paperUrlRetryAt,
      openAlexId: openAlexId ?? undefined,
      ...(changed ? { authorsResolvedAt: undefined } : {}),
    });
    return true;
  },
});

export const getPending = query({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    return await ctx.db
      .query("jobs")
      .withIndex("by_status", (q) => q.eq("status", "pending"))
      .first();
  },
});

export const getAllPending = query({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const all = await ctx.db
      .query("jobs")
      .withIndex("by_status", (q) => q.eq("status", "pending"))
      .collect();
    // Strip large `content` field from the listing for bandwidth. The
    // worker calls jobs:claimJob next, which returns the full job
    // document (including content) — that's what the prompt builder
    // must use. See worker.mts:poll for the pattern.
    return all.filter((job) => !job.archived).map(({ content, shareCaption, ...rest }) => rest);
  },
});

const activeJob = (job: Doc<"jobs">) => !job.archived && (job.status === "summarizing" || job.status === "suggesting");

function availablePairs(job: Doc<"jobs">, order: string[], owners: ClaimOwners) {
  return [...owners.owners.values()]
    .filter((device) => owners.now - device.seenAt <= HEARTBEAT_FRESH_MS)
    .flatMap((device) =>
      (device.providers ?? [])
        .filter((p) => order.includes(p.name))
        .map((p) => ({
          ...p,
          machineId: device.machineId,
          failed: job.failedOn?.some((f) => f.machineId === device.machineId && f.provider === p.name),
        })),
    );
}

function availability(pairs: ReturnType<typeof availablePairs>, job: Doc<"jobs">) {
  if (pairs.some((p) => p.ready && !p.failed)) return { outcome: "ready", error: undefined };
  const blocked = pairs.filter((p) => !p.ready);
  // A missing binary cannot help a job that exhausted every installed CLI.
  if (pairs.some((p) => p.ready && p.failed) && blocked.every((p) => p.reason === "CLI unavailable")) {
    return {
      outcome: "error",
      error: job.failedOn?.map((f) => `${f.provider} on ${f.machineId}: ${f.reason}`).join(" · "),
    };
  }
  const details = blocked
    .filter((p) => p.reason !== "CLI unavailable")
    .map((p) => {
      const until =
        p.until && p.until < 8640000000000000
          ? " until " + new Date(p.until).toISOString().replace("T", " ").slice(0, 16) + " UTC"
          : "";
      return `${p.name} on ${p.machineId}: ${p.reason ?? "unavailable"}${until}`;
    });
  return { outcome: "waiting", error: details.join(" · ") || "No signed-in CLI is available on a live worker" };
}

export const claimJob = mutation({
  args: {
    jobId: v.id("jobs"),
    ...ownerArgs,
    provider: v.optional(v.string()),
    order: v.optional(v.array(v.string())),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const job = await ctx.db.get(args.jobId);
    if (!job || job.archived || job.status !== "pending") return null;
    const owners = await readClaimOwners(ctx, "worker");
    if (!canClaim(job, args, owners)) return null;
    const { provider, order, machineId } = args;
    if ((provider || machineId) && !order) return null;
    if (order) {
      const pairs = availablePairs(job, order, owners);
      if (!provider) {
        // A new installation with no usable CLI still needs a visible reason.
        const { outcome, error } = availability(pairs, job);
        if (outcome !== "ready" && (error !== job.error || outcome === "error"))
          await ctx.db.patch(job._id, { status: outcome === "error" ? "error" : "pending", error });
        return null;
      }
      const rank = order.indexOf(provider);
      if (rank < 0 || !pairs.some((p) => p.machineId === machineId && p.name === provider && p.ready && !p.failed))
        return null;
      if (pairs.some((p) => p.machineId !== machineId && p.ready && !p.failed && order.indexOf(p.name) < rank))
        return null;
    }
    const now = owners.now;
    await patchJob(ctx, job, {
      ...claimFields(args, now),
      status: "summarizing",
      error: undefined,
      provider,
      processAttempts: (job.processAttempts ?? 0) + 1,
      summarizingStartedAt: job.summarizingStartedAt ?? now,
    });
    // A title can match another paper. While the paste or screenshot is still
    // here, that is what the agent reads.
    const ownSource = job.imageId || (job.content && job.contentStrippedAt === undefined);
    return job.paperUrlFromTitle && ownSource ? { ...job, url: "" } : job;
  },
});

const jobOwner = { jobId: v.id("jobs"), machineId: v.string(), bootId: v.string(), serviceKey: v.optional(v.string()) };

export const beginAttempt = mutation({
  args: { ...jobOwner, provider: v.string() },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const job = await ctx.db.get(args.jobId);
    if (!job || !activeJob(job) || !(await ownsClaim(ctx, job, args))) return false;
    // A failed attempt may have appended only part of a batch. A rescore
    // or a TLDR backfill needs the existing summaries as input.
    const full = job.type !== "pr-fix" && !job.scoresOnly && !job.tldrOnly;
    if (full) {
      await clearJobOutput(ctx, job._id);
      await syncSummaryAggregates(ctx, job._id);
    }
    await patchJob(ctx, job, { provider: args.provider, ...(full ? { tldr: undefined } : {}) });
    return true;
  },
});

export const recordFailure = mutation({
  args: { ...jobOwner, provider: v.string(), reason: v.string() },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const job = await ctx.db.get(args.jobId);
    if (!job || !activeJob(job) || !(await ownsClaim(ctx, job, args))) return null;
    const failedOn = job.failedOn ?? [];
    const { machineId, provider, reason } = args;
    if (!failedOn.some((f) => f.machineId === machineId && f.provider === provider)) {
      await ctx.db.patch(job._id, { failedOn: [...failedOn, { machineId, provider, reason, at: Date.now() }] });
    }
    return true;
  },
});

export const release = mutation({
  args: { ...jobOwner, order: v.array(v.string()), reason: v.string() },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const job = await ctx.db.get(args.jobId);
    if (!job || !activeJob(job) || !(await ownsClaim(ctx, job, args))) return null;
    const owners = await readClaimOwners(ctx, "worker");
    const { outcome, error } = availability(availablePairs(job, args.order, owners), job);
    await ctx.db.patch(job._id, {
      ...unclaimed,
      status: outcome === "error" ? "error" : "pending",
      error: error || args.reason,
      ...(outcome === "error" ? { summarizingCompletedAt: job.summarizingCompletedAt ?? owners.now } : {}),
    });
    await flushIfReady(ctx);
    return outcome;
  },
});

export const requeueOrphans = mutation({
  args: { machineId: v.string(), bootId: v.string(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const owners = await readClaimOwners(ctx, "worker");
    const requeued: { jobId: Id<"jobs">; reason: string }[] = [];
    for (const status of ["summarizing", "suggesting"] as const) {
      const rows = ctx.db.query("jobs").withIndex("by_status", (q) => q.eq("status", status));
      for await (const job of rows) {
        if (job.archived || !isClaimExpired(job, owners)) continue;
        await ctx.db.patch(job._id, { ...unclaimed, status: "pending" });
        requeued.push({
          jobId: job._id,
          reason: job.claimedBy ? "Worker restarted or stopped reporting" : "Unowned for 30 minutes",
        });
      }
    }
    if (requeued.length) await flushIfReady(ctx);
    return requeued;
  },
});

export const finishClosedPR = mutation({
  args: { ...jobOwner, content: v.string() },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const job = await ctx.db.get(args.jobId);
    if (!job || job.type !== "pr-fix" || !activeJob(job) || !(await ownsClaim(ctx, job, args))) return;
    const now = Date.now();
    await ctx.db.insert("chats", { jobId: job._id, role: "assistant", content: plain(args.content), createdAt: now });
    await ctx.db.patch(job._id, { status: "done", ...resetJobFields, summarizingCompletedAt: now });
    await fanOutJobSummarized(ctx, job, "done");
    await flushIfReady(ctx);
  },
});

// Telemetry: stamp terminal completion timestamp + accumulate per-attempt
// token usage. Worker calls this whenever a spawned agent exits, regardless
// of whether the job advanced; tokens accumulate even on failed attempts
// since input/output were still consumed.
export const recordAttemptResult = mutation({
  args: {
    jobId: v.id("jobs"),
    inputTokens: v.optional(v.number()),
    outputTokens: v.optional(v.number()),
    completed: v.optional(v.boolean()),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const job = await ctx.db.get(args.jobId);
    if (!job) return;
    const patch: Record<string, unknown> = {};
    if (args.inputTokens !== undefined) {
      patch.inputTokens = (job.inputTokens ?? 0) + args.inputTokens;
    }
    if (args.outputTokens !== undefined) {
      patch.outputTokens = (job.outputTokens ?? 0) + args.outputTokens;
    }
    if (args.completed && job.summarizingCompletedAt === undefined) {
      patch.summarizingCompletedAt = Date.now();
    }
    if (Object.keys(patch).length > 0) await ctx.db.patch(args.jobId, patch);
  },
});

export const getProcessable = query({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const [pending, summarizing, suggesting] = await Promise.all([
      ctx.db
        .query("jobs")
        .withIndex("by_status", (q) => q.eq("status", "pending"))
        .collect(),
      ctx.db
        .query("jobs")
        .withIndex("by_status", (q) => q.eq("status", "summarizing"))
        .collect(),
      ctx.db
        .query("jobs")
        .withIndex("by_status", (q) => q.eq("status", "suggesting"))
        .collect(),
    ]);
    return [...pending, ...summarizing, ...suggesting].map(({ content, shareCaption, ...rest }) => rest);
  },
});

export const updateStatus = mutation({
  args: {
    jobId: v.id("jobs"),
    status: JOB_STATUS,
    ...ownerArgs,
    error: v.optional(v.string()),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const job = await ctx.db.get(args.jobId);
    // The worker reports a status after its spawn exits, by which time the user
    // may have deleted the row from the UI. Same contract as recordAttemptResult.
    if (!job || job.status === "awaiting" || args.status === "awaiting") return;
    // An older worker may still try to requeue long-running jobs by age.
    if (args.status === "pending" && args.serviceKey !== undefined && job.claimedBy && !args.machineId) return;
    if (
      (args.machineId !== undefined || args.bootId !== undefined) &&
      (!activeJob(job) || !(await ownsClaim(ctx, job, args)))
    )
      return;
    const terminal = isTerminalJobStatus(args.status);
    const stampCompleted = terminal && job.summarizingCompletedAt === undefined;
    const succeeded = args.status === "suggested" || args.status === "done";
    const retry = args.status === "pending" && args.serviceKey === undefined;
    await ctx.db.patch(args.jobId, {
      status: args.status,
      ...(!succeeded ? pauseDraft(job) : {}),
      // Keep the flag through the decision to request edits for this run.
      ...(succeeded && job.tldrOnly ? { tldrOnly: undefined } : {}),
      ...(succeeded || retry ? resetJobFields : terminal || args.status === "pending" ? unclaimed : {}),
      ...(args.error !== undefined ? { error: args.error } : {}),
      ...(stampCompleted ? { summarizingCompletedAt: Date.now() } : {}),
    });
    if (succeeded && !job.notionPush && !isTerminalJobStatus(job.status) && (job.type ?? "newsletter") === "newsletter")
      await queueNotion(ctx, job);
    await fanOutJobSummarized(ctx, job, args.status);
    if (activeJob(job) && args.status !== "summarizing" && args.status !== "suggesting") await flushIfReady(ctx);
  },
});

export const setContent = mutation({
  args: { jobId: v.id("jobs"), content: v.string(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    await ctx.db.patch(args.jobId, { content: args.content });
  },
});

export const updateTitle = mutation({
  args: { jobId: v.id("jobs"), title: v.string(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const job = await ctx.db.get(args.jobId);
    const paper = job?.type === "paper";
    const title = paper ? args.title : plain(args.title);
    const changed = paper && job.title !== title;
    // The author sweep may have checked a newsletter headline or a personal label.
    const key = changed ? normalizePaperTitle(title) : "";
    const recheck = !!key && key !== normalizePaperTitle(job?.title ?? "");
    await ctx.db.patch(args.jobId, {
      title,
      ...(changed && !job.url ? resetPaperUrlLookup : {}),
      ...(recheck && job?.paperUrlFromTitle ? { url: "", paperUrlFromTitle: undefined } : {}),
      ...(recheck ? { authorsResolvedAt: undefined } : {}),
    });
    if (job?.topicId) await onJobTitle(ctx, job, title);
  },
});

export const setTldr = mutation({
  args: { jobId: v.id("jobs"), tldr: v.array(v.string()), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const job = await ctx.db.get(args.jobId);
    await ctx.db.patch(args.jobId, { tldr: plain(args.tldr), tldrPending: false });
    // A picture check can finish before the agent saves the short summary.
    if (job?.type === "paper" && !!job.tldr?.length !== !!args.tldr.length)
      await syncSummaryAggregates(ctx, args.jobId);
  },
});

export const setTldrPending = mutation({
  args: { jobId: v.id("jobs"), pending: v.boolean(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    await ctx.db.patch(args.jobId, { tldrPending: args.pending });
  },
});

export const clearAllTldr = mutation({
  args: { type: v.string(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const rows = await ctx.db
      .query("jobs")
      .withIndex("by_type_archived_createdAt", (q) => q.eq("type", asJobType(args.type)).eq("archived", false))
      .collect();
    let cleared = 0;
    for (const r of rows) {
      if (r.tldr && r.tldr.length > 0) {
        await ctx.db.patch(r._id, {
          tldr: undefined,
          tldrPending: false,
          cardPending: undefined,
          cardClaim: undefined,
        });
        cleared++;
      }
    }
    return { cleared, total: rows.length };
  },
});

export const listNeedingTldr = query({
  args: { type: v.string(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const all = await ctx.db
      .query("jobs")
      .withIndex("by_type_archived_createdAt", (q) => q.eq("type", asJobType(args.type)).eq("archived", false))
      .order("desc")
      .collect();
    return all
      .filter((j) => (j.status === "suggested" || j.status === "done") && !(j.tldr && j.tldr.length > 0))
      .map((j) => ({ _id: j._id, title: j.title ?? null }));
  },
});

// A tab left open during an update may have no label for "awaiting".
// Let clients opt in once they can display the review controls.
const readArgs = {
  includeAwaiting: v.optional(v.boolean()),
  serviceKey: v.optional(v.string()),
};
const listArgs = { ...readArgs, type: v.optional(v.string()), archived: v.optional(v.boolean()) };

// Smallest candidate window any call gets, and the default page size, so a
// caller asking for 2 rows still looks at as many candidates as the UI does.
const MIN_CANDIDATE_WINDOW = 50;
// summaries and chats rows are small (no `content` blob), so their pool can be
// far wider than the job pools for a fraction of the bytes.
const SMALL_ROW_POOL = 300;

// Convex accepts one provider per search. Take turns so every selected
// agent gets a chance to match within the same budget for full paper reads.
async function takeJobHits(ranges: AsyncIterable<Doc<"jobs">>[], limit: number) {
  const streams = ranges.map((range) => range[Symbol.asyncIterator]());
  const hits: Doc<"jobs">[] = [];
  try {
    while (streams.length && hits.length < limit) {
      const stream = streams[0];
      const hit = await stream.next();
      streams.shift();
      if (!hit.done) {
        hits.push(hit.value);
        streams.push(stream);
      }
    }
  } finally {
    await Promise.all(streams.map((stream) => stream.return?.()));
  }
  return hits;
}

// Full-content search powered by Convex search indexes (inverted indexes
// built at write time). Does NOT scan rows — each branch hits a search index
// directly. Returns only job docs; no summary/chat bodies cross the wire.
export const searchWithContent = query({
  args: {
    ...listArgs,
    type: v.string(),
    query: v.string(),
    providers: providersArg,
    limit: v.optional(v.number()),
    // When true, also search the raw `content` field on jobs via the
    // by_content_text search index. Off by default — title/summary/chat is
    // usually enough and content blobs can be very large.
    includeContent: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const q = args.query.trim();
    if (!q) return [];
    const archived = args.archived ?? false;
    const cap = args.limit ?? 50;
    // `cap` bounds the ANSWER, not the candidates: the exact-phrase re-filter
    // below runs after the index read, so taking only `cap` let a query whose
    // individual tokens are common fill the whole take with noise and return
    // nothing even when an exact match existed. Widen the candidate pools,
    // exact-filter them, sort by recency, and cut to `cap` at the very end.
    //
    // Widening is not free: Convex has no projection, so every job row a search
    // index returns, and every job behind a summary / chat hit, costs its whole
    // `content` blob. At the 100k+ chars schema.ts calls normal for a paper,
    // ~160 job rows already fills the 16MB transaction read budget, and the
    // `cap`-per-branch version could reach 4 * cap = 200 of them at the default
    // cap. So the job-row ceiling here is deliberately NOT raised: it stays at
    // 4 * w (title + content + 2 * lookups), which equals the old 4 * cap for
    // every cap >= 50 and equals the default call's 200 below that. All the
    // extra reach comes from the summaries / chats pools, whose rows carry no
    // content blob and cost a few KB each.
    const w = Math.max(cap, MIN_CANDIDATE_WINDOW);
    // Keep the title window at w even with Detail off. The other 2 * w full
    // job reads go to the parents of matching summaries and chats.
    const extraLookups = 2 * w;
    const rowPool = Math.max(cap, SMALL_ROW_POOL);
    const providers = [...new Set(args.providers)];
    const jobHits = (field: "title" | "content") => {
      const index = field === "title" ? "by_title" : "by_content_text";
      const search = (provider?: string) =>
        ctx.db.query("jobs").withSearchIndex(index, (b) => {
          const hits = b.search(field, q).eq("type", asJobType(args.type)).eq("archived", archived);
          return provider === undefined ? hits : hits.eq("provider", provider);
        });
      if (providers.length <= 1) return search(providers[0]).take(w);
      return takeJobHits(providers.map(search), w);
    };

    // The four indexes are independent, so issue them together instead of
    // paying each round trip in sequence.
    const [titleHits, sumHits, chatHits, contentHits] = await Promise.all([
      jobHits("title"),
      ctx.db
        .query("summaries")
        .withSearchIndex("by_summary_text", (b) => b.search("summary", q))
        .take(rowPool),
      ctx.db
        .query("chats")
        .withSearchIndex("by_content", (b) => b.search("content", q))
        .take(rowPool),
      args.includeContent ? jobHits("content") : [],
    ]);

    // Convex search indexes tokenize the query and OR the tokens — so a
    // 6-word query like "Steered Generation via Gradient-Based
    // Optimization" matches any doc containing "via" or "generation".
    // After the fuzzy union, re-filter every hit against the exact
    // (case-folded) phrase across the fields the user opted into so the
    // result set actually contains what they typed.
    const needle = q.toLowerCase();
    const matches = (hay: string | undefined | null) =>
      typeof hay === "string" && hay.length > 0 && hay.toLowerCase().includes(needle);
    // The re-filter reads only what the search indexes already returned. The
    // previous version re-queried summaries and chats per candidate and
    // re-fetched every candidate job, which meant hundreds of round trips and
    // megabytes of `content` even with Detail off.
    const found = new Map<string, Doc<"jobs">>();
    for (const j of titleHits) if (matches(j.title)) found.set(j._id, j);
    for (const j of contentHits) if (matches(j.content)) found.set(j._id, j);

    // A reply or summary can have a different author, so check the agent on
    // the parent job. Interleave the two lists so a flood of summary matches
    // cannot spend the entire lookup budget before the first chat match.
    const sumIds = sumHits.filter((s) => matches(s.summary)).map((s) => s.jobId);
    const chatIds = chatHits.filter((c) => matches(c.content)).map((c) => c.jobId);
    const extra = new Set<string>();
    for (let i = 0; i < Math.max(sumIds.length, chatIds.length); i++) {
      if (i < sumIds.length && !found.has(sumIds[i])) extra.add(sumIds[i]);
      if (i < chatIds.length && !found.has(chatIds[i])) extra.add(chatIds[i]);
    }
    for (const id of [...extra].slice(0, extraLookups)) {
      const j = await ctx.db.get(id as Id<"jobs">);
      if (!j || j.type !== args.type || (j.archived ?? false) !== archived) continue;
      if (!providers.length || providers.includes(j.provider ?? "")) found.set(j._id, j);
    }

    return [...found.values()]
      .filter((job) => args.includeAwaiting || job.status !== "awaiting")
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, cap)
      .map(withoutContent);
  },
});

export const patchEmailId = mutation({
  args: { jobId: v.id("jobs"), emailId: v.string(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    await ctx.db.patch(args.jobId, { emailId: args.emailId });
  },
});

export const setProvider = mutation({
  args: { ...ownerArgs, jobId: v.id("jobs"), provider: v.string(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    if (args.machineId !== undefined || args.bootId !== undefined) {
      const job = await ctx.db.get(args.jobId);
      if (!job || !activeJob(job) || !(await ownsClaim(ctx, job, args))) return false;
    }
    await patchJob(ctx, args.jobId, { provider: args.provider });
    return true;
  },
});

export const getLatest = query({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    return await ctx.db.query("jobs").withIndex("by_createdAt").order("desc").first();
  },
});

export const getById = query({
  // Accept a raw string (not v.id) so a malformed ?item= from the URL returns
  // null instead of throwing an ArgumentValidationError that would crash the UI.
  args: { jobId: v.string(), ...readArgs },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const id = ctx.db.normalizeId("jobs", args.jobId);
    if (!id) return null;
    const job = await ctx.db.get(id);
    if (job?.status === "awaiting" && !args.includeAwaiting) return null;
    if (job?.notionConnectorId && job.notionConnectorId !== (await connectedNotion(ctx))?._id)
      return { ...job, ...clearNotion };
    return job;
  },
});

// Both axes need the same snapshot when an item is added or archived.
export const jobDateStats = query({
  args: { ...listArgs, type: v.string(), providers: providersArg },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const all = await chartRows(ctx, asJobType(args.type), args.archived, args.providers, args.includeAwaiting);
    return dateCounts(all);
  },
});

// A chart selection returns the whole matching set in creation order.
export const listByDate = query({
  args: {
    ...listArgs,
    type: v.string(),
    basis: v.optional(v.string()),
    dateKey: v.optional(v.string()),
    source: v.optional(v.string()),
    providers: providersArg,
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const all = await chartRows(ctx, asJobType(args.type), args.archived, args.providers, args.includeAwaiting);
    return all
      .filter((job) => matchesDate(job, args))
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(withoutContent);
  },
});

export const listByScore = query({
  args: {
    type: v.union(v.literal("paper"), v.literal("article")),
    archived: v.optional(v.boolean()),
    providers: providersArg,
    minScore: v.optional(v.number()),
    maxScore: v.optional(v.number()),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const rows = await chartRows(ctx, args.type, args.archived, args.providers);
    // A chart counts scores. The list includes each matching item only once.
    return rows
      .filter((job) => matchesScore(job, args))
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(withoutContent);
  },
});

// Full newsletter distribution aggregated in one reactive query so archiving /
// adding a newsletter updates the chart and the source counts live (Convex
// re-runs the query whenever a row in its read set changes). Summarized-item
// counts come from the denormalized `jobs.summaryCount`; querying each job's
// summaries instead was an N+1 that took ~7.5s on a cache miss and, because
// Convex delivers a consistent snapshot, held the newsletter list behind it.
export const newsletterStats = query({
  args: { archived: v.optional(v.boolean()), providers: providersArg, serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const all = await chartRows(ctx, "newsletter", args.archived, args.providers);
    return issueCounts(all);
  },
});

// Lightweight (id, url, title) list of every paper job so the research view
// can match its arxiv papers to a registered paper job by arxiv id and open
// the shared summary modal.
export const listPaperRefs = query({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const papers = await ctx.db
      .query("jobs")
      .withIndex("by_type_archived_createdAt", (q) => q.eq("type", "paper").eq("archived", false))
      .order("desc")
      .take(150);
    return papers.map((j) => ({ jobId: j._id, url: j.url, title: j.title }));
  },
});

async function listStream(
  ctx: QueryCtx,
  { type = "newsletter", archived, providers, includeAwaiting }: ObjectType<typeof listArgs> & { providers?: string[] },
) {
  // Until old rows have been assigned an archive flag, the creation index
  // is the only one that can interleave both active ranges in cursor order.
  if (!archived) {
    const legacy = await ctx.db
      .query("jobs")
      .withIndex("by_type_archived_createdAt", (q) => q.eq("type", asJobType(type)).eq("archived", undefined))
      .first();
    if (legacy) {
      const active = ctx.db
        .query("jobs")
        .withIndex("by_type_createdAt", (q) => q.eq("type", asJobType(type)))
        .order("desc")
        .filter((q) => q.neq(q.field("archived"), true));
      return visibleJobs(active, providers, includeAwaiting);
    }
  }
  // Restoring a job puts it back at its original creation date. In the
  // archive the most recently archived item comes first.
  const rows = archived
    ? ctx.db
        .query("jobs")
        .withIndex("by_type_archived_archivedAt", (q) => q.eq("type", asJobType(type)).eq("archived", true))
    : ctx.db
        .query("jobs")
        .withIndex("by_type_archived_createdAt", (q) => q.eq("type", asJobType(type)).eq("archived", false));
  return visibleJobs(rows.order("desc"), providers, includeAwaiting);
}

export const list = query({
  args: { ...listArgs, paginationOpts: paginationOptsValidator, providers: providersArg },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const rows = await listStream(ctx, args);
    const res = await rows.paginate(args.paginationOpts);
    return { ...res, page: res.page.map(withoutContent) };
  },
});

export const listOffset = query({
  args: { ...listArgs, skip: v.number(), limit: v.number(), providers: providersArg },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const rows = await listStream(ctx, args);
    const window = await rows.take(args.skip + args.limit);
    return window.slice(args.skip).map(withoutCaption);
  },
});

function jobCounts(ctx: QueryCtx, { type = "newsletter", archived, includeAwaiting }: ObjectType<typeof listArgs>) {
  const kind = JOB_TYPES.find((key) => key === type);
  return kind ? readCounts(ctx, kind, { archived, includeAwaiting }) : { total: 0, providers: {} };
}

export const providerCounts = query({
  args: listArgs,
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const { total, providers } = await jobCounts(ctx, args);
    return { total, byProvider: providers };
  },
});

export const count = query({
  args: listArgs,
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    return (await jobCounts(ctx, args)).total;
  },
});

export const backfillArchived = mutation({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const all = await ctx.db.query("jobs").collect();
    let count = 0;
    for (const j of all) {
      if (j.archived === undefined) {
        await patchJob(ctx, j, { archived: false });
        count++;
      }
    }
    return count;
  },
});

export const retry = mutation({
  args: { jobId: v.id("jobs"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    if ((await ctx.db.get(args.jobId))?.status === "awaiting") return;
    await clearJobOutput(ctx, args.jobId);
    await ctx.db.patch(args.jobId, { status: "pending", ...resetJobFields, ...resetPaperUrlLookup });
    await syncSummaryAggregates(ctx, args.jobId);
    await flushIfReady(ctx);
  },
});

// A bulk retry must leave both active claims and undecided uploads alone.
const canRequeue = (status: Doc<"jobs">["status"]) =>
  status === "pending" || (status !== "awaiting" && isTerminalJobStatus(status));

// One-shot bulk retry for paper jobs whose URL is arxiv/alphaxiv and whose
// stored content is empty — those were summarized through the old WebFetch
// path before the worker's pdftotext hook landed. Resets each to pending so
// the worker reprocesses with full PDF text. Skips archived rows.
export const retryArxivPapersWithoutContent = mutation({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const arxivRe = /(?:arxiv|alphaxiv)\.org\/(?:abs|pdf|html)\//i;
    const candidates = await ctx.db
      .query("jobs")
      .withIndex("by_type_archived_createdAt", (q) => q.eq("type", "paper").eq("archived", false))
      .collect();
    let reset = 0;
    for (const j of candidates) {
      if (!j.url || !arxivRe.test(j.url)) continue;
      if (!canRequeue(j.status)) continue;
      if (typeof j.content === "string" && j.content.length > 200) continue;
      await clearJobOutput(ctx, j._id);
      await ctx.db.patch(j._id, { status: "pending", ...resetJobFields, tldr: undefined, tldrPending: false });
      await syncSummaryAggregates(ctx, j._id);
      reset++;
    }
    return { reset, scanned: candidates.length };
  },
});

export const clearScoresOnly = mutation({
  args: { jobId: v.id("jobs"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    await ctx.db.patch(args.jobId, { scoresOnly: undefined });
  },
});

export const clearTldrOnly = mutation({
  args: { jobId: v.id("jobs"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    await ctx.db.patch(args.jobId, { tldrOnly: undefined });
  },
});

// One-shot backfill: requeue every job that finished (status suggested or
// done) but never got the 3-line job-level tldr. Sets status=pending +
// tldrOnly=true + tldrPending=true so the worker's tldr-only branch picks
// them up. No new summaries / suggestions are written.
export const queueTldrRetry = mutation({
  args: { type: v.optional(v.string()), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const type = args.type ?? "newsletter";
    const candidates = await ctx.db
      .query("jobs")
      .withIndex("by_type_archived_createdAt", (q) => q.eq("type", asJobType(type)).eq("archived", false))
      .collect();
    let marked = 0;
    for (const j of candidates) {
      if (j.tldr && j.tldr.length > 0) continue;
      if (j.status !== "suggested" && j.status !== "done") continue;
      await ctx.db.patch(j._id, {
        status: "pending",
        tldrOnly: true,
        tldrPending: true,
        ...pauseDraft(j),
        ...resetJobFields,
      });
      marked++;
    }
    return { marked, scanned: candidates.length };
  },
});

// One-shot bulk rescore for paper jobs whose summaries are missing
// structured score fields (scores / researchLevel / priorWork / reasoning).
// Marks each job pending with scoresOnly=true. The worker reads the
// existing summary text and full content, then patches only the score
// fields via summaries:patchScores — no re-summarization, no new
// summary rows.
export const retryPaperJobsWithoutScores = mutation({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const candidates = await ctx.db
      .query("jobs")
      .withIndex("by_type_archived_createdAt", (q) => q.eq("type", "paper").eq("archived", false))
      .collect();
    let marked = 0;
    for (const j of candidates) {
      if (!canRequeue(j.status)) continue;
      if (typeof j.content !== "string" || j.content.length < 200) continue; // need full content to rescore
      const sums = await ctx.db
        .query("summaries")
        .withIndex("by_jobId", (q) => q.eq("jobId", j._id))
        .collect();
      if (sums.length === 0) continue;
      const missing = sums.some((s) => !s.scores || !s.researchLevel || !s.reasoning || !s.priorWork);
      if (!missing) continue;
      await ctx.db.patch(j._id, { status: "pending", scoresOnly: true, ...resetJobFields, ...pauseDraft(j) });
      marked++;
    }
    return { marked, scanned: candidates.length };
  },
});

// One-shot bulk rescore for article jobs whose summaries are missing the
// structured articleScores. Mirrors retryPaperJobsWithoutScores: marks each
// job pending with scoresOnly=true; the worker's article-rescore branch
// reads the existing summary (and re-fetches the URL when needed) and
// patches only articleScores — no re-summarization.
export const retryArticleJobsWithoutScores = mutation({
  // force: re-mark even articles that already have articleScores — used
  // after a rubric change so the whole set is rescored under the new caps.
  args: { force: v.optional(v.boolean()), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const candidates = await ctx.db
      .query("jobs")
      .withIndex("by_type_archived_createdAt", (q) => q.eq("type", "article").eq("archived", false))
      .collect();
    let marked = 0;
    for (const j of candidates) {
      if (j.status !== "suggested" && j.status !== "done") continue;
      const sums = await ctx.db
        .query("summaries")
        .withIndex("by_jobId", (q) => q.eq("jobId", j._id))
        .collect();
      if (sums.length === 0) continue;
      if (!args.force && !sums.some((s) => !s.articleScores)) continue;
      await ctx.db.patch(j._id, { status: "pending", scoresOnly: true, ...resetJobFields, ...pauseDraft(j) });
      marked++;
    }
    return { marked, scanned: candidates.length };
  },
});

export const archive = mutation({
  args: { jobId: v.id("jobs"), afterReview: v.optional(v.boolean()), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const job = await ctx.db.get(args.jobId);
    if (!job) return false;
    // Older phones omit the flag after a decision. The next batch may
    // even have arrived since the phone read the empty list.
    const afterReview =
      args.afterReview ??
      ((job.type ?? "newsletter") === "newsletter" &&
        job.notionPush &&
        (await visibleEdits(ctx, job._id)).some((s) => s.status === "rejected" || s.status === "executed"));
    if (afterReview && (job.status !== "done" || unfinishedDraft(job))) return false;
    // The CLI will stop. Restoring the row must not resurrect a claim
    // whose original process may still be sending heartbeats.
    await patchJob(ctx, job, {
      archived: true,
      archivedAt: Date.now(),
      cardClaim: undefined,
      ...pauseDraft(job),
      ...(activeJob(job) ? { ...unclaimed, status: "pending" as const } : {}),
    });
    await discardNotifications(ctx, job._id);
    if (activeJob(job)) await flushIfReady(ctx);
    return true;
  },
});

export const unarchive = mutation({
  args: { jobId: v.id("jobs"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const job = await ctx.db.get(args.jobId);
    if (!job) return;
    await patchJob(ctx, job, { archived: false, archivedAt: undefined });
  },
});

export const updateType = mutation({
  args: {
    jobId: v.id("jobs"),
    type: JOB_TYPE,
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const job = await ctx.db.get(args.jobId);
    if (!job) throw new Error("Job not found");
    if (job.status === "awaiting") return;
    if (job.type !== args.type) {
      await detachJob(ctx, job);
      if (args.type === "paper" || args.type === "article")
        await ctx.scheduler.runAfter(0, internal.topics.assignJob, { jobId: job._id });
    }
    await patchJob(ctx, job, { type: args.type });
    // The rollup reads `scores` for papers and `articleScores` for articles,
    // so retyping a job changes which of them counts.
    await syncSummaryAggregates(ctx, args.jobId);
  },
});

export const listAll = query({
  args: { paginationOpts: paginationOptsValidator, serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    return await ctx.db.query("jobs").withIndex("by_createdAt").order("desc").paginate(args.paginationOpts);
  },
});

export const listAllMeta = query({
  args: { paginationOpts: paginationOptsValidator, serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const result = await ctx.db.query("jobs").withIndex("by_createdAt").order("desc").paginate(args.paginationOpts);
    return {
      ...result,
      page: result.page.map(({ content, shareCaption, ...rest }) => ({
        ...rest,
        contentLength: content ? content.length : 0,
      })),
    };
  },
});

export const remove = mutation({
  args: { jobId: v.id("jobs"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const upload = await ctx.db.get(args.jobId);
    if (upload?.status === "awaiting") return deleteUpload(ctx, upload);
    await clearJobOutput(ctx, args.jobId);
    const job = await ctx.db.get(args.jobId);
    if (job) await detachJob(ctx, job);
    await removeCounted(ctx, args.jobId);
    await flushIfReady(ctx);
  },
});

export const internalGetAllPending = internalQuery({
  args: {},
  handler: async (ctx) => {
    return await ctx.db
      .query("jobs")
      .withIndex("by_status", (q) => q.eq("status", "pending"))
      .collect();
  },
});
