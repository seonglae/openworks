import { v, type ObjectType } from "convex/values";
import { activeEmbedModel } from "@openworks/domain";
import {
  JOIN_SIMILARITY,
  MERGE_SIMILARITY,
  centre,
  cosine,
  dot,
  fold,
  foldMean,
  keywordLabel,
  meanVector,
  merge,
  nearest,
  truncateSafe,
  type Centroid,
} from "@openworks/core";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { requireOwner } from "./auth";
import { byProvider, providersArg, withoutContent } from "./jobRows";
import { isClaimExpired, isCurrentBoot, ownsClaim, readClaimOwners } from "./lib/claimLease";
import { plain } from "./lib/plain";
import { topicKind } from "./validators";

type Topic = Doc<"topics">;
type Kind = Topic["kind"];
type Example = Topic["sample"][number];
type Membership = Pick<Doc<"jobs">, "provider" | "archived">;
type Bucket = Topic["providerCounts"][number];
const model = () => activeEmbedModel(process.env);
const serviceKey = v.optional(v.string());
const byKind = { kind: topicKind, serviceKey };
const byId = { topicId: v.id("topics"), serviceKey };
const size = (topic: Topic) => topic.count + topic.archivedCount;
const direction = (topic: Topic) => ({ id: topic._id, vec: topic.centroid, count: size(topic), topic });

function topics(ctx: QueryCtx, kind: Kind) {
  return ctx.db
    .query("topics")
    .withIndex("by_kind_model", (q) => q.eq("kind", kind).eq("model", model()))
    .collect();
}

function space(ctx: QueryCtx, kind: Kind) {
  return ctx.db
    .query("topicSpaces")
    .withIndex("by_kind_model", (q) => q.eq("kind", kind).eq("model", model()))
    .unique();
}

// A translation and its original get one vote, even if the two vectors
// arrive in different worker batches.
async function documentVector(ctx: QueryCtx, job: Doc<"jobs">) {
  const rows = await ctx.db
    .query("summaries")
    .withIndex("by_jobId", (q) => q.eq("jobId", job._id))
    .collect();
  const vectors: number[][] = [];
  const keywords = new Map<string, string>();
  let title = job.title?.trim();
  for (const row of rows.sort((a, b) => a.index - b.index)) {
    const embedding = await ctx.db
      .query("embeddings")
      .withIndex("by_target_model", (q) =>
        q.eq("targetTable", "summaries").eq("targetId", row._id).eq("model", model()),
      )
      .unique();
    const vec = embedding?.vec640 ?? embedding?.vec;
    if (!vec?.length) continue;
    vectors.push(vec);
    title ||= row.title.trim();
    for (const value of row.keywords) {
      const word = truncateSafe(value.trim(), 60);
      const key = word.toLowerCase();
      if (keywords.size >= 12) break;
      if (key && !keywords.has(key)) keywords.set(key, word);
    }
  }
  const raw = meanVector(vectors);
  if (!raw.some(Boolean)) return;
  const example: Example = {
    jobId: job._id,
    createdAt: job.createdAt,
    archived: !!job.archived,
    provider: job.provider,
    title: truncateSafe(title || job.url, 240),
    keywords: [...keywords.values()],
  };
  return { raw, example };
}

// Topic cards must stay cheap to open even if one agent has read hundreds
// of long papers. Keep counts and the most recent titles with the topic.
const sameList = (a: Membership, b: Membership) => a.provider === b.provider && !!a.archived === !!b.archived;
const contribution = (job: Membership, count = 1): Bucket => ({
  provider: job.provider,
  archived: !!job.archived,
  count,
});

function addToList(buckets: Bucket[], entry: Bucket) {
  const found = buckets.find((bucket) => sameList(bucket, entry));
  if (found) {
    found.count += entry.count;
    return found.count;
  }
  buckets.push({ ...entry });
  return entry.count;
}

function tally(entries: Bucket[]) {
  const buckets: Bucket[] = [];
  let count = 0;
  let archivedCount = 0;
  for (const entry of entries) {
    addToList(buckets, entry);
    if (entry.archived) archivedCount += entry.count;
    else count += entry.count;
  }
  return { count, archivedCount, providerCounts: buckets.filter((bucket) => bucket.count > 0) };
}

function recentSample(examples: Example[]) {
  const lists: Bucket[] = [];
  return examples
    .sort((a, b) => b.createdAt - a.createdAt)
    .filter((row, i) => {
      const rank = addToList(lists, contribution(row));
      return i < 40 || rank <= 3;
    });
}

function heading(examples: Example[], named?: Topic) {
  const sample = recentSample(examples);
  const written = named?.labelSource === "agent";
  return {
    sample,
    label: written ? named.label : keywordLabel(sample.slice(0, 40).map((item) => item.keywords)),
    labelSource: written ? ("agent" as const) : ("keyword" as const),
    updatedAt: Date.now(),
  };
}

export async function onJobTitle(ctx: MutationCtx, job: Doc<"jobs">, title: string) {
  if (!job.topicId) return;
  const topic = await ctx.db.get(job.topicId);
  const example = topic?.sample.find((item) => item.jobId === job._id);
  if (!topic || !example) return;
  example.title = truncateSafe(title.trim() || job.url, 240);
  await ctx.db.patch(topic._id, { sample: topic.sample, updatedAt: Date.now() });
}

function memberRanges(ctx: QueryCtx, topicId: Id<"topics">, archived: boolean, agent?: Membership) {
  // Older captures without the flag have their own range in the index.
  const flags = archived ? [true] : [false, undefined];
  return flags.map((flag) =>
    ctx.db
      .query("jobs")
      .withIndex("by_topic", (q) => {
        const list = q.eq("topicId", topicId).eq("archived", flag);
        return agent ? list.eq("provider", agent.provider) : list;
      })
      .order("desc"),
  );
}

async function remainingExamples(ctx: QueryCtx, topic: Topic, job: Doc<"jobs">) {
  const rows = topic.sample.filter((item) => item.jobId !== job._id);
  const count = topic.providerCounts.find((bucket) => sameList(bucket, job))?.count ?? 0;
  if (rows.filter((row) => sameList(row, job)).length < Math.min(3, count - 1)) {
    for (const range of memberRanges(ctx, topic._id, !!job.archived, job)) {
      for (const next of await range.take(3)) {
        if (rows.some((row) => row.jobId === next._id)) continue;
        const doc = await documentVector(ctx, next);
        if (doc) rows.push(doc.example);
      }
    }
  }
  return rows;
}

export async function onJobListChange(ctx: MutationCtx, job: Doc<"jobs">, next: Doc<"jobs">) {
  if (!job.topicId || job.topicId !== next.topicId || sameList(job, next)) return;
  const topic = await ctx.db.get(job.topicId);
  if (!topic) return;
  const rows = await remainingExamples(ctx, topic, job);
  const example = topic.sample.find((row) => row.jobId === job._id) ?? (await documentVector(ctx, next))?.example;
  if (example) rows.push({ ...example, archived: !!next.archived, provider: next.provider });
  await ctx.db.patch(topic._id, {
    ...tally([...topic.providerCounts, contribution(job, -1), contribution(next)]),
    sample: recentSample(rows),
    updatedAt: Date.now(),
  });
}

export async function detachJob(ctx: MutationCtx, job: Doc<"jobs">) {
  if (!job.topicId) return;
  await ctx.db.patch(job._id, { topicId: undefined });
  const topic = await ctx.db.get(job.topicId);
  if (!topic) return;
  if (size(topic) === 1) {
    await ctx.db.delete(topic._id);
    return;
  }
  await ctx.db.patch(topic._id, {
    ...heading(await remainingExamples(ctx, topic, job), topic),
    naming: undefined,
    ...tally([...topic.providerCounts, contribution(job, -1)]),
  });
}

function closest(all: Topic[], vec: number[]) {
  return nearest(all.map(direction), vec);
}

async function combine(ctx: MutationCtx, a: Topic, b: Topic) {
  // Equal-sized topics can be created in the same millisecond during a backfill.
  const [keep, move] = [a, b].sort(
    (x, y) => size(y) - size(x) || x.createdAt - y.createdAt || (x._id < y._id ? -1 : 1),
  );
  const members = await ctx.db
    .query("jobs")
    .withIndex("by_topic", (q) => q.eq("topicId", move._id))
    .collect();
  for (const job of members) await ctx.db.patch(job._id, { topicId: keep._id });
  await ctx.db.patch(keep._id, {
    ...heading([...keep.sample, ...move.sample], keep.labelSource === "agent" ? keep : move),
    ...tally([...keep.providerCounts, ...move.providerCounts]),
    centroid: merge(direction(keep), direction(move)),
    naming: undefined,
  });
  await ctx.db.delete(move._id);
  return keep._id;
}

export const assignJob = internalMutation({
  args: { jobId: v.id("jobs"), join: v.optional(v.number()), merge: v.optional(v.number()) },
  handler: async (ctx, args): Promise<Id<"topics"> | null> => {
    const job = await ctx.db.get(args.jobId);
    if (!job) return null;
    const kind = job.type;
    if (kind !== "paper" && kind !== "article") {
      await detachJob(ctx, job);
      return null;
    }
    const doc = await documentVector(ctx, job);
    if (!doc) {
      await detachJob(ctx, job);
      return null;
    }
    const { raw, example } = doc;
    const corpus = await space(ctx, kind);
    const seen = corpus?.seen ?? 0;
    const mean = corpus?.mean ?? [];
    const vec = centre(raw, mean, seen);
    const all = await topics(ctx, kind);
    const match = closest(all, vec);
    const target = match && match.similarity >= (args.join ?? JOIN_SIMILARITY) ? match.centroid.topic : undefined;
    if (target && target._id === job.topicId) {
      const rest = target.sample.filter((item) => item.jobId !== job._id);
      await ctx.db.patch(target._id, heading([example, ...rest], target));
      return target._id;
    }

    const now = Date.now();
    // Centre against earlier documents only. A repeated delivery for the
    // same job must not pull the corpus towards it a second time.
    if (!all.some((topic) => topic._id === job.topicId)) {
      const update = { seen: seen + 1, mean: foldMean(mean, seen, raw), updatedAt: now };
      if (corpus) await ctx.db.patch(corpus._id, update);
      else await ctx.db.insert("topicSpaces", { kind, model: model(), ...update });
    }
    await detachJob(ctx, job);
    const values = {
      ...heading([example, ...(target?.sample ?? [])], target),
      centroid: target ? fold(target.centroid, size(target), vec) : vec,
      ...tally([...(target?.providerCounts ?? []), contribution(job)]),
    };
    const id = target?._id ?? (await ctx.db.insert("topics", { ...values, kind, model: model(), createdAt: now }));
    if (target) await ctx.db.patch(id, values);
    await ctx.db.patch(job._id, { topicId: id });

    // Only this centroid moved. Re-read a neighbour that might just have
    // lost the job, so the merge uses the remaining members and counts.
    const other = closest(
      all.filter((topic) => topic._id !== id),
      values.centroid,
    );
    if (other && other.similarity >= (args.merge ?? MERGE_SIMILARITY)) {
      const neighbour = await ctx.db.get(other.centroid.id);
      if (neighbour) return combine(ctx, (await ctx.db.get(id))!, neighbour);
    }
    return id;
  },
});

export const list = query({
  args: { ...byKind, archived: v.optional(v.boolean()), providers: providersArg },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const selected = args.providers?.length ? new Set(args.providers) : null;
    const matchesAgent = (row: Membership) => !selected || selected.has(row.provider ?? "");
    return (await topics(ctx, args.kind))
      .map((topic) => {
        const { _id, label, labelSource, sample } = topic;
        const { count, archivedCount } = selected ? tally(topic.providerCounts.filter(matchesAgent)) : topic;
        const recent = sample
          .filter((row) => matchesAgent(row) && (args.archived === undefined || row.archived === args.archived))
          .slice(0, 3)
          .map(({ jobId, title, createdAt }) => ({ jobId, title, createdAt }));
        return { _id, label, labelSource, count, archivedCount, recent, lastActivityAt: recent[0]?.createdAt ?? 0 };
      })
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  },
});

// A common phrase can fill a tab-wide search page with other topics.
// Start from the selected members so those hits cannot hide a match.
async function matches(ctx: QueryCtx, job: Doc<"jobs">, term: string, includeContent: boolean) {
  const contains = (text?: string) => text?.toLowerCase().includes(term);
  if (contains(job.title) || (includeContent && contains(job.content))) return true;
  for await (const row of ctx.db.query("summaries").withIndex("by_jobId", (q) => q.eq("jobId", job._id))) {
    if (contains(row.summary)) return true;
  }
  for await (const row of ctx.db.query("chats").withIndex("by_jobId", (q) => q.eq("jobId", job._id))) {
    if (contains(row.content)) return true;
  }
  return false;
}

export const members = query({
  args: {
    ...byId,
    archived: v.optional(v.boolean()),
    providers: providersArg,
    query: v.optional(v.string()),
    includeContent: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const topic = await ctx.db.get(args.topicId);
    if (!topic || topic.model !== model()) return [];
    const pages = await Promise.all(
      memberRanges(ctx, topic._id, !!args.archived).map((range) => byProvider(range, args.providers).collect()),
    );
    const jobs = pages.flat().sort((a, b) => b.createdAt - a.createdAt);
    const term = args.query?.trim().toLowerCase();
    if (!term) return jobs.map(withoutContent);
    const keep = await Promise.all(jobs.map((job) => matches(ctx, job, term, !!args.includeContent)));
    return jobs.filter((_, i) => keep[i]).map(withoutContent);
  },
});

const attempt = { ...byId, machineId: v.string(), bootId: v.string(), attempt: v.string() };
const needsName = (topic: Topic) => topic.labelSource === "keyword" && size(topic) >= 3 && topic.model === model();
const titlesOf = (topic: Topic, limit = 12) =>
  topic.sample
    .map((item) => item.title)
    .filter(Boolean)
    .slice(0, Math.max(0, limit));

export const titles = query({
  args: { ...byId, limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const topic = await ctx.db.get(args.topicId);
    return topic?.model === model() ? titlesOf(topic, args.limit) : [];
  },
});

export const unlabeled = query({
  args: { serviceKey, limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const all = [...(await topics(ctx, "paper")), ...(await topics(ctx, "article"))].filter(needsName);
    if (!all.length) return [];
    const workers = await readClaimOwners(ctx, "worker");
    return all
      .filter(
        (t) =>
          (t.retryAt ?? 0) <= workers.now &&
          (!t.naming || isClaimExpired(t.naming, workers)) &&
          titlesOf(t, 3).length === 3,
      )
      .sort((a, b) => size(b) - size(a))
      .slice(0, Math.max(0, args.limit ?? 5))
      .map((t) => ({ _id: t._id, kind: t.kind, label: t.label, size: size(t) }));
  },
});

export const claim = mutation({
  args: attempt,
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const topic = await ctx.db.get(args.topicId);
    const workers = await readClaimOwners(ctx, "worker");
    if (
      !topic ||
      !needsName(topic) ||
      !isCurrentBoot(args, workers) ||
      (topic.retryAt ?? 0) > workers.now ||
      (topic.naming && !isClaimExpired(topic.naming, workers))
    )
      return null;
    const titles = titlesOf(topic);
    if (titles.length < 3) return null;
    await ctx.db.patch(topic._id, {
      naming: { claimedBy: args.machineId, claimBoot: args.bootId, attempt: args.attempt },
      retryAt: undefined,
    });
    const taken = (await topics(ctx, topic.kind))
      .filter((t) => t.labelSource === "agent")
      .slice(0, 40)
      .map((t) => t.label);
    return { kind: topic.kind, label: topic.label, titles, taken };
  },
});

async function current(ctx: QueryCtx, args: ObjectType<typeof attempt>) {
  const topic = await ctx.db.get(args.topicId);
  return (
    !!topic?.naming &&
    needsName(topic) &&
    topic.naming.attempt === args.attempt &&
    (await ownsClaim(ctx, topic.naming, args))
  );
}

export const wanted = query({
  args: attempt,
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    return current(ctx, args);
  },
});

export const release = mutation({
  args: attempt,
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    if (await current(ctx, args))
      await ctx.db.patch(args.topicId, { naming: undefined, retryAt: Date.now() + 15 * 60_000 });
  },
});

export const setLabel = mutation({
  args: {
    ...byId,
    label: v.string(),
    machineId: v.optional(v.string()),
    bootId: v.optional(v.string()),
    attempt: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    if (args.attempt !== undefined) {
      const { attempt, machineId, bootId } = args;
      if (!machineId || !bootId || !(await current(ctx, { ...args, machineId, bootId, attempt }))) return false;
    }
    const label = truncateSafe(plain(args.label).trim(), 60);
    if (!label) throw new Error("Missing topic name");
    await ctx.db.patch(args.topicId, {
      label,
      labelSource: "agent",
      naming: undefined,
      retryAt: undefined,
      updatedAt: Date.now(),
    });
    return true;
  },
});

export const backfill = mutation({
  args: { ...byKind, cursor: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const page = await ctx.db
      .query("jobs")
      .withIndex("by_type_createdAt", (q) => q.eq("type", args.kind))
      .paginate({ cursor: args.cursor ?? null, numItems: 100, maximumBytesRead: 6_000_000 });
    const assigned = new Set((await topics(ctx, args.kind)).map((t) => t._id));
    let scheduled = 0;
    for (const job of page.page) {
      if (job.topicId && assigned.has(job.topicId)) continue;
      // Spread the writes because each one advances the same running mean.
      await ctx.scheduler.runAfter(150 * scheduled++, internal.topics.assignJob, { jobId: job._id });
    }
    return { scheduled, cursor: page.continueCursor, isDone: page.isDone };
  },
});

export const reset = mutation({
  args: { ...byKind, centre: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const all = await topics(ctx, args.kind);
    let jobs = 0;
    for (const topic of all) {
      const members = await ctx.db
        .query("jobs")
        .withIndex("by_topic", (q) => q.eq("topicId", topic._id))
        .collect();
      for (const job of members) await ctx.db.patch(job._id, { topicId: undefined });
      await ctx.db.delete(topic._id);
      jobs += members.length;
    }
    if (args.centre) {
      const corpus = await space(ctx, args.kind);
      if (corpus) await ctx.db.delete(corpus._id);
    }
    return { jobs, topics: all.length };
  },
});

// Compare cutoffs for a local embedding model without having to reset
// existing topics or change the running mean.
const sampling = { kind: topicKind, sample: v.optional(v.number()) };
async function sampleVectors(ctx: QueryCtx, kind: Kind, limit: number) {
  const { page } = await ctx.db
    .query("jobs")
    .withIndex("by_type_createdAt", (q) => q.eq("type", kind))
    .paginate({ cursor: null, numItems: Math.max(1, Math.min(200, Math.floor(limit))), maximumBytesRead: 6_000_000 });
  const raw: number[][] = [];
  let mean: number[] = [];
  for (const job of page) {
    const doc = await documentVector(ctx, job);
    if (!doc) continue;
    mean = foldMean(mean, raw.length, doc.raw);
    raw.push(doc.raw);
  }
  return { raw, mean, centred: raw.map((vec) => centre(vec, mean)) };
}

function percentiles(values: number[]) {
  values.sort((a, b) => a - b);
  return (quantile: number) => values[Math.floor(quantile * values.length)] ?? 0;
}

export const calibrate = internalQuery({
  args: sampling,
  handler: async (ctx, args) => {
    const { raw, mean, centred } = await sampleVectors(ctx, args.kind, args.sample ?? 150);
    const before: number[] = [];
    const after: number[] = [];
    for (let i = 0; i < raw.length; i++) {
      for (let j = 0; j < i; j++) {
        before.push(dot(raw[i], raw[j]));
        after.push(dot(centred[i], centred[j]));
      }
    }
    const initial = percentiles(before);
    const adjusted = percentiles(after);
    return {
      vectors: raw.length,
      pairs: before.length,
      rawP50: initial(0.5),
      rawP99: initial(0.99),
      toCentreP50: percentiles(raw.map((vec) => cosine(vec, mean)))(0.5),
      centredP50: adjusted(0.5),
      centredP95: adjusted(0.95),
      centredP99: adjusted(0.99),
    };
  },
});

export const simulate = internalQuery({
  args: { ...sampling, join: v.number(), merge: v.number() },
  handler: async (ctx, args) => {
    const { centred } = await sampleVectors(ctx, args.kind, args.sample ?? 200);
    const groups: Centroid[] = [];
    for (const [i, vec] of centred.entries()) {
      const match = nearest(groups, vec);
      let changed: Centroid;
      if (match && match.similarity >= args.join) {
        changed = match.centroid;
        changed.vec = fold(changed.vec, changed.count, vec);
        changed.count++;
      } else {
        changed = { id: String(i), count: 1, vec };
        groups.push(changed);
      }
      const other = nearest(
        groups.filter((group) => group !== changed),
        changed.vec,
      );
      if (other && other.similarity >= args.merge) {
        changed.vec = merge(changed, other.centroid);
        changed.count += other.centroid.count;
        groups.splice(groups.indexOf(other.centroid), 1);
      }
    }
    const sizes = groups.map((group) => group.count).sort((a, b) => b - a);
    const singletons = sizes.filter((n) => n === 1).length;
    return {
      documents: centred.length,
      topics: sizes.length,
      largest: sizes[0] ?? 0,
      singletons,
      grouped: centred.length - singletons,
      sizes: sizes.slice(0, 12),
    };
  },
});
