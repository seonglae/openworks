import { IMAGE_HEADER_BYTES, imageSize, plainDashes } from "@openworks/core";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type ActionCtx } from "./_generated/server";
import { pictureAddress, pictureKey, storyPictures, webAddress, type Picture } from "./lib/storyPictures";
import { syncSummaryAggregates } from "./summaryAggregates";
import { figure } from "./validators";

const maxFile = 8_000_000;
const batchSize = 4;
const jobArgs = { jobId: v.id("jobs") };

async function request(address: string, range = false) {
  let url = webAddress(address);
  const signal = AbortSignal.timeout(8000);
  for (let hop = 0; url && hop <= 5; hop++) {
    const response = await fetch(url.href, {
      signal,
      redirect: "manual",
      headers: {
        "User-Agent": "Mozilla/5.0 (Openworks)",
        ...(range ? { Range: "bytes=0-" + (IMAGE_HEADER_BYTES - 1) } : {}),
      },
    });
    if (response.ok) return { response, url };
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (!location || response.status < 300 || response.status >= 400) break;
    url = webAddress(location, url.href);
  }
  return null;
}

// Some hosts ignore Range. Stop consuming the stream even if no length was
// advertised, and never save a truncated copy of a signed image.
async function readBytes(response: Response, limit: number, needWhole = false) {
  const reader = response.body?.getReader();
  if (!reader) return;
  const bytes = new Uint8Array(limit);
  let used = 0;
  try {
    while (needWhole || used < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      if (needWhole && used + value.length > limit) return;
      const part = value.subarray(0, limit - used);
      bytes.set(part, used);
      used += part.length;
    }
    return bytes.subarray(0, used);
  } finally {
    await reader.cancel();
  }
}

async function pagePictures(address: string) {
  const source = webAddress(address);
  if (!source) return;
  const host = source.hostname.replace(/^(?:www|m)\./, "");
  const id = /^(?:alpha)?arxiv\.org$/.test(host) && source.pathname.match(/^\/(?:pdf|abs|html)\/(\d{4}\.\d{4,5})/);
  if (!id && /\.pdf$/i.test(source.pathname)) return;
  if (host === "youtu.be" || host === "youtube.com" || host === "youtube-nocookie.com") {
    const key =
      host === "youtu.be"
        ? source.pathname.slice(1)
        : (source.searchParams.get("v") ?? source.pathname.match(/^\/(?:embed|live|shorts)\/([\w-]+)/)?.[1]);
    if (key && /^[\w-]+$/.test(key))
      return { pictures: [{ url: "https://i.ytimg.com/vi/" + key + "/hqdefault.jpg" }], preview: undefined };
  }
  const page = await request(id ? "https://arxiv.org/html/" + id[1] : source.href);
  if (!page) return;
  const { response, url } = page;
  if (/\.pdf$/i.test(url.pathname) || /application\/pdf/i.test(response.headers.get("content-type") ?? "")) {
    await response.body?.cancel();
    return;
  }
  const data = await readBytes(response, 4_000_000);
  if (data) return storyPictures(new TextDecoder().decode(data), url);
}

async function inspect(address: string, copy = false) {
  const result = await request(address, !copy);
  if (!result) return;
  const { response, url } = result;
  const type = response.headers.get("content-type")?.split(";")[0] ?? "";
  const length = response.headers.get("content-range")?.split("/")[1] ?? response.headers.get("content-length");
  if (
    !/^(image\/(?!svg)|(?:binary|application)\/octet-stream)/i.test(type) ||
    Number(length) > maxFile ||
    (copy && response.status === 206)
  ) {
    await response.body?.cancel();
    return;
  }
  const data = await readBytes(response, copy ? maxFile : IMAGE_HEADER_BYTES, copy);
  if (!data) return;
  const size = imageSize(data);
  if (!size || size.width < 320 || size.height < 160) return;
  const ratio = size.width / size.height;
  if (ratio < 0.3 || ratio > 5) return;
  return { url: url.href, size, data, type };
}

type Story = { summaryId: Id<"summaries">; url: string; candidates: Picture[] };
const expires = /[?&](?:expires|oe|jwt|se|x-amz-[\w-]+|x-goog-[\w-]+)=/i;

async function checkStory(ctx: ActionCtx, story: Story) {
  const figures: Picture[] = [];
  const copies: Id<"_storage">[] = [];
  const tried = new Set<string>();
  const accepted = new Set<string>();
  async function tryPicture(candidate: Picture) {
    const address = pictureAddress(candidate.url);
    if (!address || tried.has(address) || accepted.has(pictureKey(address))) return;
    tried.add(address);
    const image = await inspect(address);
    if (!image || accepted.has(pictureKey(image.url))) return;
    let url = address;
    if (expires.test(address) || expires.test(image.url)) {
      const full = await inspect(address, true);
      if (!full || full.size.width !== image.size.width || full.size.height !== image.size.height) return;
      const id = await ctx.storage.store(new Blob([full.data], { type: full.type }));
      const stored = await ctx.storage.getUrl(id);
      if (!stored) {
        await ctx.storage.delete(id);
        return;
      }
      copies.push(id);
      url = stored;
    }
    accepted.add(pictureKey(image.url));
    accepted.add(pictureKey(address));
    figures.push({
      url,
      ...image.size,
      caption: candidate.caption?.trim() ? plainDashes(candidate.caption.trim()) : undefined,
    });
  }
  const tryList = async (items: Picture[]) => {
    for (const picture of items) {
      if (figures.length >= 2) break;
      await tryPicture(picture).catch(() => undefined);
    }
  };
  await tryList(story.candidates);
  if (figures.length < 2 && story.url) {
    const page = await pagePictures(story.url).catch(() => undefined);
    if (page) {
      await tryList(page.pictures.slice(0, 8));
      if (!figures.length && page.preview) await tryList([{ url: page.preview }]);
    }
  }
  return { summaryId: story.summaryId, figures, copies };
}

export const stories = internalQuery({
  args: jobArgs,
  handler: async (ctx, { jobId }): Promise<Story[]> => {
    const job = await ctx.db.get(jobId);
    if (job?.type !== "article" && job?.type !== "newsletter") return [];
    const pending = await ctx.db
      .query("summaries")
      .withIndex("by_jobId_figuresCheckedAt", (q) => q.eq("jobId", jobId).eq("figuresCheckedAt", undefined))
      .take(batchSize + 1);
    return pending.map((row) => ({
      summaryId: row._id,
      url: row.url.trim() || (job.type === "article" ? job.url : ""),
      candidates: row.figureCandidates ?? [],
    }));
  },
});

export const saveStories = internalMutation({
  args: {
    ...jobArgs,
    results: v.array(
      v.object({
        summaryId: v.id("summaries"),
        figures: v.array(figure),
        copies: v.optional(v.array(v.id("_storage"))),
      }),
    ),
  },
  handler: async (ctx, { jobId, results }) => {
    const job = await ctx.db.get(jobId);
    for (const { summaryId, figures, copies } of results) {
      const row = await ctx.db.get(summaryId);
      // Reprocessing can remove the story while its download is in flight.
      if (
        (job?.type !== "newsletter" && job?.type !== "article") ||
        row?.jobId !== jobId ||
        row.figuresCheckedAt !== undefined
      ) {
        for (const id of copies ?? []) {
          if (!row?.figureCopies?.includes(id)) await ctx.storage.delete(id);
        }
        continue;
      }
      await ctx.db.patch(summaryId, {
        figures,
        figureCopies: copies?.length ? copies : undefined,
        figuresCheckedAt: Date.now(),
        // Without a page to rediscover a missing image, a retry needs the original candidate.
        figureCandidates: figures.length ? undefined : row.figureCandidates,
      });
    }
    await syncSummaryAggregates(ctx, jobId);
  },
});

export const fetchStories = internalAction({
  args: jobArgs,
  handler: async (ctx, args): Promise<void> => {
    const pending: Story[] = await ctx.runQuery(internal.figures.stories, args);
    if (!pending.length) return;
    // Give each group its own time limit even for a very long issue.
    const results = await Promise.all(pending.slice(0, batchSize).map((story) => checkStory(ctx, story)));
    await ctx.runMutation(internal.figures.saveStories, { ...args, results });
    if (pending.length > batchSize) await ctx.scheduler.runAfter(0, internal.figures.fetchStories, args);
  },
});

export const recheck = internalMutation({
  args: { ...jobArgs, all: v.optional(v.boolean()) },
  handler: async (ctx, { jobId, all }) => {
    const job = await ctx.db.get(jobId);
    if (job?.type !== "article" && job?.type !== "newsletter") return;
    const summaries = await ctx.db
      .query("summaries")
      .withIndex("by_jobId", (q) => q.eq("jobId", jobId))
      .collect();
    for (const row of summaries) {
      if (row.figuresCheckedAt === undefined || (!all && row.figures?.length)) continue;
      for (const id of row.figureCopies ?? []) await ctx.storage.delete(id);
      await ctx.db.patch(row._id, { figures: undefined, figureCopies: undefined, figuresCheckedAt: undefined });
    }
    await syncSummaryAggregates(ctx, jobId);
    await ctx.scheduler.runAfter(0, internal.figures.fetchStories, { jobId });
  },
});

export const uncheckedStories = internalQuery({
  args: { cursor: v.union(v.null(), v.string()) },
  handler: async (ctx, { cursor }) => {
    const jobs = await ctx.db
      .query("jobs")
      .withIndex("by_createdAt")
      .order("desc")
      .paginate({ cursor, numItems: 50, maximumBytesRead: 4_000_000 });
    const ids: Id<"jobs">[] = [];
    for (const job of jobs.page) {
      if (job.archived || (job.type !== "newsletter" && job.type !== "article")) continue;
      const unchecked = await ctx.db
        .query("summaries")
        .withIndex("by_jobId_figuresCheckedAt", (q) => q.eq("jobId", job._id).eq("figuresCheckedAt", undefined))
        .first();
      if (unchecked) ids.push(job._id);
    }
    return { ids, next: jobs.isDone ? null : jobs.continueCursor };
  },
});

export const backfillStories = internalAction({
  args: { limit: v.number() },
  handler: async (ctx, { limit }): Promise<number> => {
    let cursor: string | null = null;
    let count = 0;
    const target = Math.floor(limit);
    while (count < target) {
      const page: { ids: Id<"jobs">[]; next: string | null } = await ctx.runQuery(internal.figures.uncheckedStories, {
        cursor,
      });
      for (const jobId of page.ids) {
        await ctx.scheduler.runAfter(700 * count, internal.figures.fetchStories, { jobId });
        if (++count >= target) return count;
      }
      if (!page.next) break;
      cursor = page.next;
    }
    return count;
  },
});
