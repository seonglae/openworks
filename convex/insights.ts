import { byProvider, providersArg } from "./jobRows";
import { insertInsight, patchInsight, readCounts, removeCounted } from "./lib/contentCounts";
import { plain } from "./lib/plain";
import { v } from "convex/values";
import { paginationOptsValidator } from "convex/server";
import { EDIT_WRITE_MS } from "@openworks/domain";
import { mutation, query, internalMutation, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireOwner } from "./auth";
import { connectedNotion, excludedPage, matchesNotion, notionScope } from "./connectors";
import { rejectReason } from "./validators.ts";

// Display order: whatever still needs the user's attention comes first, then
// recency within each bucket. The paginated list leans on this being a
// concatenation of per-status streams.
const STATUS_RANK = ["suggested", "new", "error", "placed", "dismissed"] as const;

const STATUS = v.union(
  v.literal("new"),
  v.literal("suggested"),
  v.literal("placed"),
  v.literal("dismissed"),
  v.literal("error"),
);

// Manual entry: split the pasted blob on blank lines so each paragraph is one
// insight (an insight is short, at most one paragraph). A multi-line quote with
// no internal blank line stays a single row.
export async function addManualInsights(ctx: MutationCtx, raw: string, imageId?: Id<"_storage">, shareId?: string) {
  const texts = imageId
    ? [""]
    : raw
        .split(/\n\s*\n/)
        .map((s) => s.trim())
        .filter(Boolean);
  const ids: Id<"insights">[] = [];
  for (const text of texts) {
    ids.push(
      await insertInsight(ctx, {
        text,
        imageId,
        shareId,
        origin: "manual",
        status: "new",
        createdAt: Date.now(),
      }),
    );
  }
  return ids;
}

export const add = mutation({
  args: { raw: v.string(), returnIds: v.optional(v.boolean()), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const ids = await addManualInsights(ctx, args.raw);
    return { added: ids.length, ...(args.returnIds ? { ids } : {}) };
  },
});

// Shortest text that can stand on its own as an insight. Both machine-fed
// paths (Notion bulk import, worker harvest) use it: a one- or two-character
// fragment is a list bullet or a stray line-wrap, never a quote, and once it is
// a row it costs an enrichment round trip and a slot in the dedupe set.
// The two human-fed paths stay exempt on purpose: `add` splits text the user
// typed, and `addImage` inserts an empty text the worker fills in from the
// screenshot.
const MIN_INSIGHT_TEXT = 4;

// Bulk import (e.g. every block of a Notion page): one insight per text,
// deduped case-insensitively against existing rows and the input itself.
export const addBatchTexts = mutation({
  args: {
    texts: v.array(v.string()),
    origin: v.optional(v.union(v.literal("manual"), v.literal("notion"))),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const existing = await ctx.db.query("insights").collect();
    const seen = new Set(existing.map((e) => e.text.trim().toLowerCase()).filter(Boolean));
    let added = 0;
    for (const raw of args.texts) {
      const text = raw.trim();
      if (text.length < MIN_INSIGHT_TEXT) continue;
      const key = text.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      await insertInsight(ctx, {
        text,
        origin: args.origin ?? "notion",
        status: "new",
        createdAt: Date.now(),
      });
      added++;
    }
    return { added, skipped: args.texts.length - added };
  },
});

// Image paste: one insight per pasted screenshot. Text starts empty; the worker
// reads the image, extracts the quote verbatim, then enriches like any other.
export const addImage = mutation({
  args: { imageId: v.id("_storage"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const [id] = await addManualInsights(ctx, "", args.imageId);
    return id;
  },
});

export const generateUploadUrl = mutation({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    return await ctx.storage.generateUploadUrl();
  },
});

export const imageUrl = query({
  args: { id: v.id("insights"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const row = await ctx.db.get(args.id);
    if (!row?.imageId) return null;
    return await ctx.storage.getUrl(row.imageId);
  },
});

const clearPlacement = {
  notionConnectorId: undefined,
  notionPageId: undefined,
  notionPageName: undefined,
  notionPageUrl: undefined,
  notionContent: undefined,
  notionContextBefore: undefined,
  notionContextAfter: undefined,
  notionReason: undefined,
};
const placementFields = Object.keys(clearPlacement);
const hasPlacement = (row: object) => placementFields.some((key) => key in row);

// The quote and its interpretation stay readable in every workspace.
async function visibleInsights(ctx: QueryCtx, rows: Doc<"insights">[]): Promise<Doc<"insights">[]> {
  if (!rows.some(hasPlacement)) return rows;
  const scope = await notionScope(ctx);
  return rows.map((row) => (scope && matchesNotion(scope, row) ? row : { ...row, ...clearPlacement }));
}

export const list = query({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const rows = await ctx.db.query("insights").withIndex("by_createdAt").order("desc").collect();
    return await visibleInsights(ctx, rows);
  },
});

// Cursor-paginated feed for the infinite-scroll list. A single status is a
// plain index scan. The unfiltered view is the per-status streams concatenated
// in STATUS_RANK order; Convex allows only one .paginate() per function, so it
// prefixes each stream's cursor with its rank.
export const listPaged = query({
  args: {
    paginationOpts: paginationOptsValidator,
    status: v.optional(STATUS),
    providers: providersArg,
    personal: v.optional(v.boolean()),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    // The phone's Active list contains personal notes and has a separate
    // dismissed filter. The web's All list includes harvested notes too.
    const ranks = args.personal ? (["suggested", "new", "placed", "error"] as const) : STATUS_RANK;
    const stream = (status: (typeof STATUS_RANK)[number]) => {
      const source = ctx.db
        .query("insights")
        .withIndex("by_status_createdAt", (q) => q.eq("status", status))
        .order("desc");
      const rows = args.personal
        ? source.filter((q) => q.or(q.eq(q.field("origin"), "manual"), q.eq(q.field("origin"), "notion")))
        : source;
      return byProvider(rows, args.providers);
    };
    if (args.status) {
      const res = await stream(args.status).paginate(args.paginationOpts);
      return { ...res, page: await visibleInsights(ctx, res.page) };
    }

    const raw = args.paginationOpts.cursor;
    const sep = raw ? raw.indexOf(":") : -1;
    let rankIdx = sep >= 0 ? Number(raw!.slice(0, sep)) || 0 : 0;
    const inner = sep >= 0 ? raw!.slice(sep + 1) || null : null;

    // Skip statuses with no rows so a scroll never spends a round trip on an
    // empty page. Only valid at a stream boundary; mid-stream the cursor
    // already proves the current stream has rows.
    if (inner === null) {
      while (rankIdx < ranks.length && !(await stream(ranks[rankIdx]).first())) rankIdx++;
    }
    if (rankIdx >= ranks.length) {
      return { page: [], isDone: true, continueCursor: `${rankIdx}:` };
    }

    const res = await stream(ranks[rankIdx]).paginate({ ...args.paginationOpts, cursor: inner });

    // Exhausting a stream hands the next page to the following status.
    const nextRank = res.isDone ? rankIdx + 1 : rankIdx;
    return {
      page: await visibleInsights(ctx, res.page),
      isDone: res.isDone && nextRank >= ranks.length,
      continueCursor: `${nextRank}:${res.isDone ? "" : res.continueCursor}`,
    };
  },
});

export const statusCounts = query({
  args: { providers: providersArg, serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const tally = await readCounts(ctx, "insight", false, args.providers);
    return { ...tally, approx: false };
  },
});

export const remove = mutation({
  args: { id: v.id("insights"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    await removeCounted(ctx, args.id);
  },
});

// Rewrite an insight's text (e.g. rejoining Notion line-wrap fragments into
// their preceding row) and re-queue it for enrichment: the previous
// enrichment and Notion target described the partial text, so they're cleared.
// That includes the provider credited for the enrichment and the placement
// stamp, because a row back at status "new" showing "enriched by gemini" or a
// placedAt from the old text is a lie; both are rewritten by the next
// completeEnrich / finishPlacement, as is `source`.
// `sourceUrl` is deliberately kept: addHarvested's insert is the only writer of
// it in the whole repo, so clearing it destroys the harvested quote's link to
// its article forever. `origin` / `originJobId` survive for the same reason.
export const updateText = mutation({
  args: { id: v.id("insights"), text: v.string(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    await patchInsight(ctx, args.id, {
      text: args.text,
      status: "new",
      source: undefined,
      provider: undefined,
      placementClaim: undefined,
      placedAt: undefined,
      rejectReason: undefined,
      interpretation: undefined,
      evaluation: undefined,
      tags: undefined,
      ...clearPlacement,
      error: undefined,
    });
  },
});

export const setStatus = mutation({
  args: { id: v.id("insights"), status: STATUS, reason: v.optional(rejectReason), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    await patchInsight(ctx, args.id, {
      status: args.status,
      placementClaim: undefined,
      rejectReason: args.status === "dismissed" ? args.reason : undefined,
    });
  },
});

// --- worker: enrichment ---

export const listNew = query({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const rows = await ctx.db
      .query("insights")
      .withIndex("by_status", (q) => q.eq("status", "new"))
      .collect();
    return await visibleInsights(ctx, rows);
  },
});

// The folded title is the user's original text. Enrichment may only replace it
// with a grammar/typo/spacing-level cleanup of itself (or fill an empty image
// row) — never a paraphrase, translation, or summary. Enforced here by edit
// distance so no caller can rewrite a title beyond typo range.
function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[] = new Array(n + 1);
  for (let j = 0; j <= n; j++) dp[j] = j;
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[n];
}

export const completeEnrich = mutation({
  args: {
    id: v.id("insights"),
    text: v.optional(v.string()),
    source: v.optional(v.string()),
    interpretation: v.optional(v.string()),
    evaluation: v.optional(v.string()),
    tags: v.optional(v.array(v.string())),
    provider: v.optional(v.string()),
    notionConnectorId: v.optional(v.id("connectors")),
    notionPageId: v.optional(v.string()),
    notionPageName: v.optional(v.string()),
    notionPageUrl: v.optional(v.string()),
    notionContent: v.optional(v.string()),
    notionContextBefore: v.optional(v.string()),
    notionContextAfter: v.optional(v.string()),
    notionReason: v.optional(v.string()),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const { id, serviceKey: _sk, text, ...fields } = args;
    const patch: Record<string, unknown> = {
      ...clearPlacement,
      ...fields,
      status: "suggested",
      placementClaim: undefined,
      rejectReason: undefined,
    };
    for (const field of ["interpretation", "evaluation", "tags", "notionContent", "notionReason", "source"] as const) {
      if (fields[field] !== undefined) patch[field] = plain(fields[field]);
    }
    if (hasPlacement(fields)) {
      const output = await connectedNotion(ctx);
      if (
        !output ||
        (fields.notionConnectorId && fields.notionConnectorId !== output._id) ||
        (fields.notionPageId && excludedPage(output.config, fields.notionPageId))
      ) {
        Object.assign(patch, clearPlacement);
      } else patch.notionConnectorId = output._id;
    }
    const incoming = typeof text === "string" ? text.trim() : "";
    if (incoming) {
      const row = await ctx.db.get(id);
      const current = (row?.text ?? "").trim();
      const grammarFix =
        current.length > 0 && editDistance(incoming, current) <= Math.max(4, Math.ceil(current.length * 0.2));
      if (!current || grammarFix) patch.text = incoming;
    }
    await patchInsight(ctx, id, patch);
  },
});

export const setError = mutation({
  args: { id: v.id("insights"), error: v.string(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    await patchInsight(ctx, args.id, {
      status: "error",
      error: args.error.slice(0, 500),
      placementClaim: undefined,
      rejectReason: undefined,
    });
  },
});

// A connection can change while the worker is reading the summaries.
async function canHarvest(ctx: Pick<QueryCtx, "db">, jobId: Id<"jobs">) {
  const job = await ctx.db.get(jobId);
  return (
    job?.status === "done" &&
    (job.type === "newsletter" || job.type === "paper") &&
    !job.archived &&
    job.insightsHarvestedAt === undefined &&
    !job.notionConnectorId &&
    !(await connectedNotion(ctx))
  );
}

export const harvestWanted = query({
  args: { jobId: v.id("jobs"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    return await canHarvest(ctx, args.jobId);
  },
});

export const addHarvested = mutation({
  args: {
    jobId: v.id("jobs"),
    origin: v.union(v.literal("newsletter"), v.literal("paper")),
    items: v.array(v.object({ text: v.string(), source: v.optional(v.string()), sourceUrl: v.optional(v.string()) })),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    if (!(await canHarvest(ctx, args.jobId))) return { added: 0 };
    const existing = await ctx.db.query("insights").collect();
    const seen = new Set(existing.map((e) => e.text.trim().toLowerCase()).filter(Boolean));
    let added = 0;
    for (const it of args.items) {
      const text = it.text.trim();
      if (text.length < MIN_INSIGHT_TEXT) continue;
      const key = text.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      await insertInsight(ctx, {
        text,
        source: it.source,
        sourceUrl: it.sourceUrl,
        origin: args.origin,
        originJobId: args.jobId,
        status: "new",
        createdAt: Date.now(),
      });
      added++;
    }
    return { added };
  },
});

// Nothing but markHarvested ever sets insightsHarvestedAt, so a job the worker
// never reaches stays harvestable forever. Scanning a window of recent jobs and
// filtering in memory starved those rows permanently once enough newer jobs
// existed. Keep every eligibility check in the index so we only read the
// requested jobs, even with a backlog of newsletters waiting for review.
// Rows predating the `archived` field have no key at all, which the index sorts
// as `undefined` rather than `false`, so both values are walked: those legacy
// rows are exactly the oldest unharvested jobs this queue exists to rescue.
// The clamp is a read-size cap, not a paging knob: these are job rows carrying
// the full pasted `content` (100k+ chars is normal, papers more), and a Convex
// transaction may read 16MB. 25 x 100KB = 2.5MB leaves room for job rows several
// times the normal size.
const HARVESTABLE_LIMIT = 25;

export const listHarvestable = query({
  args: { limit: v.optional(v.number()), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    if (await connectedNotion(ctx)) return [];
    const limit = Math.min(Math.max(Math.floor(args.limit ?? 1), 1), HARVESTABLE_LIMIT);
    const out: { jobId: string; type: string }[] = [];
    for (const type of ["newsletter", "paper"] as const) {
      for (const archived of [false, undefined]) {
        const jobs = await ctx.db
          .query("jobs")
          .withIndex("by_type_archived_status_harvested", (q) =>
            q
              .eq("type", type)
              .eq("archived", archived)
              .eq("status", "done")
              .eq("insightsHarvestedAt", undefined)
              .eq("notionConnectorId", undefined),
          )
          .order("desc")
          .take(limit - out.length);
        for (const job of jobs) out.push({ jobId: job._id, type });
        if (out.length >= limit) return out;
      }
    }
    return out;
  },
});

export const markHarvested = mutation({
  args: { jobId: v.id("jobs"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    if (await canHarvest(ctx, args.jobId)) await ctx.db.patch(args.jobId, { insightsHarvestedAt: Date.now() });
  },
});

// --- internal (used by notion.placeInsight) ---

const placement = { id: v.id("insights"), token: v.string() };

function holdsPlacement(row: Doc<"insights"> | null, token: string) {
  return row?.status === "suggested" && row.placementClaim?.token === token;
}

// Keep the insight dismissible while Notion makes us wait. Read the target
// in the same transaction so an older attempt cannot claim a revised quote.
export const claimPlacement = internalMutation({
  args: placement,
  handler: async (ctx, { id, token }) => {
    const row = await ctx.db.get(id);
    if (!row) throw new Error("Insight not found");
    if (row.status !== "suggested") throw new Error("Insight is no longer suggested");
    if (!row.notionPageId || !row.notionContent) throw new Error("Insight has no Notion target to place");
    const now = Date.now();
    if (row.placementClaim && now - row.placementClaim.renewedAt <= EDIT_WRITE_MS)
      throw new Error("This insight is already being placed");
    await ctx.db.patch(id, { placementClaim: { token, renewedAt: now } });
    return {
      _creationTime: row._creationTime,
      notionConnectorId: row.notionConnectorId,
      pageId: row.notionPageId,
      content: row.notionContent,
      contextBefore: row.notionContextBefore,
      contextAfter: row.notionContextAfter,
    };
  },
});

export const renewPlacement = internalMutation({
  args: placement,
  handler: async (ctx, { id, token }) => {
    if (!holdsPlacement(await ctx.db.get(id), token)) throw new Error("This placement is no longer active");
    await ctx.db.patch(id, { placementClaim: { token, renewedAt: Date.now() } });
  },
});

export const finishPlacement = internalMutation({
  args: { ...placement, placed: v.boolean() },
  handler: async (ctx, { id, token, placed }) => {
    const row = await ctx.db.get(id);
    if (!row || !holdsPlacement(row, token)) return false;
    await patchInsight(ctx, row, {
      placementClaim: undefined,
      ...(placed && { status: "placed" as const, placedAt: Date.now(), rejectReason: undefined }),
    });
    return true;
  },
});
