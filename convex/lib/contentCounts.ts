import type { WithoutSystemFields } from "convex/server";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { onJobListChange } from "../topics";

type Job = WithoutSystemFields<Doc<"jobs">>;
type Insight = WithoutSystemFields<Doc<"insights">>;
type Bucket = WithoutSystemFields<Doc<"contentCounts">>;

const listStatus = (archived = false) => (archived ? "archived" : "active");
const reviewStatus = (archived = false) => (archived ? "declined" : "awaiting");

function jobBucket(job: Job): Bucket | null {
  if (!job.type) return null;
  return {
    kind: job.type,
    status: job.status === "awaiting" ? reviewStatus(job.archived) : listStatus(job.archived),
    provider: job.provider ?? "",
    personal: false,
    count: 1,
  };
}

// What someone wrote or brought in, as opposed to what an agent collected.
export const isPersonal = (row: Pick<Insight, "origin">) => row.origin === "manual" || row.origin === "notion";

function insightBucket(row: Insight): Bucket {
  return {
    kind: "insight",
    status: row.status,
    provider: row.provider ?? "",
    personal: isPersonal(row),
    count: 1,
  };
}

async function subtract(ctx: MutationCtx, id: Id<"contentCounts">) {
  const bucket = await ctx.db.get(id);
  if (!bucket) throw new Error("Missing list counter");
  if (bucket.count === 1) await ctx.db.delete(id);
  else await ctx.db.patch(id, { count: bucket.count - 1 });
}

// The pointer records which counter actually includes the row. A write that
// races the migration can only subtract a contribution that already exists.
async function move(ctx: MutationCtx, from: Job["countBucket"], to: Bucket | null) {
  const bucket =
    to &&
    (await ctx.db
      .query("contentCounts")
      .withIndex("by_list", (q) =>
        q.eq("kind", to.kind).eq("status", to.status).eq("provider", to.provider).eq("personal", to.personal),
      )
      .unique());
  if (from && from === bucket?._id) return from;
  if (from) await subtract(ctx, from);
  if (!to) return null;
  if (!bucket) return await ctx.db.insert("contentCounts", to);
  await ctx.db.patch(bucket._id, { count: bucket.count + 1 });
  return bucket._id;
}

export async function insertJob(ctx: MutationCtx, job: Job) {
  const countBucket = await move(ctx, undefined, jobBucket(job));
  return ctx.db.insert("jobs", { ...job, archived: job.archived ?? false, countBucket });
}

export async function patchJob(ctx: MutationCtx, target: Doc<"jobs"> | Id<"jobs">, patch: Partial<Job>) {
  const row = typeof target === "string" ? await ctx.db.get(target) : target;
  if (!row) throw new Error("Job not found");
  const countBucket = await move(ctx, row.countBucket, jobBucket({ ...row, ...patch }));
  await ctx.db.patch(row._id, { ...patch, archived: patch.archived ?? row.archived ?? false, countBucket });
  if (row.topicId && ("archived" in patch || "provider" in patch)) {
    // A retry may have removed the summaries and detached the job already.
    const next = await ctx.db.get(row._id);
    if (next) await onJobListChange(ctx, row, next);
  }
}

export async function insertInsight(ctx: MutationCtx, row: Insight) {
  const countBucket = await move(ctx, undefined, insightBucket(row));
  return ctx.db.insert("insights", { ...row, countBucket: countBucket! });
}

export async function patchInsight(
  ctx: MutationCtx,
  target: Doc<"insights"> | Id<"insights">,
  patch: Partial<Insight>,
) {
  const row = typeof target === "string" ? await ctx.db.get(target) : target;
  if (!row) throw new Error("Insight not found");
  const countBucket = await move(ctx, row.countBucket, insightBucket({ ...row, ...patch }));
  await ctx.db.patch(row._id, { ...patch, countBucket: countBucket! });
}

export async function removeCounted(ctx: MutationCtx, id: Id<"jobs"> | Id<"insights">) {
  const row = await ctx.db.get(id);
  if (!row) return;
  if (row.countBucket) await subtract(ctx, row.countBucket);
  await ctx.db.delete(id);
}

export async function readCounts(
  ctx: QueryCtx,
  kind: NonNullable<Job["type"]> | "insight",
  {
    archived,
    providers,
    personal,
    includeAwaiting,
  }: {
    archived?: boolean;
    providers?: string[];
    personal?: boolean;
    includeAwaiting?: boolean;
  },
) {
  const selected = providers?.length ? new Set(providers) : null;
  const perAgent = new Map<string, number>();
  const counts: Record<string, number> = {};
  let total = 0;
  function add(bucket: Bucket | null) {
    if (!bucket || (kind === "insight" && personal && !bucket.personal)) return;
    const { provider, count } = bucket;
    // Unselected chips still show how many rows choosing them would add.
    if (provider) perAgent.set(provider, (perAgent.get(provider) ?? 0) + count);
    if (selected && !selected.has(provider)) return;
    if (kind === "insight") {
      counts[bucket.status] = (counts[bucket.status] ?? 0) + count;
      if (personal && bucket.status === "dismissed") return;
    }
    total += count;
  }
  // Older clients hide screenshots. Separate counters keep their totals
  // accurate without scanning the pictures on every list refresh.
  const statuses: (string | undefined)[] = kind === "insight" ? [undefined] : [listStatus(archived)];
  if (kind !== "insight" && includeAwaiting) statuses.push(reviewStatus(archived));
  for (const status of statuses) {
    const buckets = ctx.db.query("contentCounts").withIndex("by_list", (q) => {
      const list = q.eq("kind", kind);
      return status === undefined ? list : list.eq("status", status);
    });
    for await (const bucket of buckets) add(bucket);
  }

  // During an upgrade, include only rows that still lack a counter. These
  // index ranges are empty on new installations and after initialization.
  if (kind === "insight") {
    for await (const row of ctx.db.query("insights").withIndex("by_bucket", (q) => q.eq("countBucket", undefined)))
      add(insightBucket(row));
  } else {
    const jobs = ctx.db.query("jobs").withIndex("by_bucket_type_archived", (q) => {
      const uncounted = q.eq("countBucket", undefined).eq("type", kind);
      // Missing flags and false both sort before true. Keep the other list's
      // full paper bodies out of the read budget while initialization runs.
      return archived ? uncounted.eq("archived", true) : uncounted.lt("archived", true);
    });
    for await (const row of jobs) {
      if (includeAwaiting || row.status !== "awaiting") add(jobBucket(row));
    }
  }
  return { total, counts, providers: Object.fromEntries(perAgent) };
}
