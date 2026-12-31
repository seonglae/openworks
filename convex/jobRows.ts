import { truncateSafe } from "@openworks/core";
import type { OrderedQuery } from "convex/server";
import { v, type Value } from "convex/values";
import type { DataModel, Doc } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";

export const providersArg = v.optional(v.array(v.string()));

// Filter the stream before pagination so a sparse selection still fills a page.
export function byProvider<T extends DataModel["jobs"] | DataModel["insights"]>(
  rows: OrderedQuery<T>,
  providers?: string[],
) {
  if (!providers?.length) return rows;
  const names = [...new Set(providers)];
  return rows.filter((q) => q.or(...names.map((name) => q.eq<Value | undefined>(q.field("provider"), name))));
}

// Filter before pagination so a page of screenshots can't hide older articles.
export function visibleJobs(rows: OrderedQuery<DataModel["jobs"]>, providers?: string[], includeAwaiting = false) {
  const selected = byProvider(rows, providers);
  return includeAwaiting ? selected : selected.filter((q) => q.neq(q.field("status"), "awaiting"));
}

// A caption can be as long as a paste. Only fetch it when the link opens.
export function withoutCaption({ shareCaption, ...job }: Doc<"jobs">) {
  return { ...job, ...(shareCaption ? { hasShareCaption: true } : {}) };
}

export function withoutContent(row: Doc<"jobs">) {
  const { content, ...job } = withoutCaption(row);
  return { ...job, ...(content ? { contentPreview: truncateSafe(content, 120) } : {}) };
}

// Older active jobs can have no archive flag. Both the charts and their
// selections need to see these rows while the counters are being initialized.
export async function chartRows(
  ctx: QueryCtx,
  type: Doc<"jobs">["type"],
  archived = false,
  providers?: string[],
  includeAwaiting = false,
) {
  const rows: Doc<"jobs">[] = [];
  for (const flag of archived ? [true] : [false, undefined]) {
    const range = ctx.db
      .query("jobs")
      .withIndex("by_type_archived_createdAt", (q) => q.eq("type", type).eq("archived", flag))
      .order("desc");
    rows.push(...(await visibleJobs(range, providers, includeAwaiting).collect()));
  }
  return rows;
}

// The newsletter's own issue date (e.g. "TLDR 2026-06-25" -> 2026-06-25), so
// the distribution spreads over when issues were PUBLISHED, not the day a batch
// happened to be added to the queue. Falls back to the created date.
function newsletterIssueDate(title: string | undefined, createdAt: number): string {
  const m = (title ?? "").match(/(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  return new Date(createdAt).toISOString().slice(0, 10);
}

// Best-effort source label for a newsletter, inferred from its title / url.
// Pasted issues (no url, has content) are "paste"; everything else "other".
function newsletterSource(title?: string, url?: string, content?: string): string {
  const t = `${title ?? ""} ${url ?? ""}`.toLowerCase();
  if (t.includes("tldr")) return "tldr";
  if (t.includes("alphasignal")) return "alphasignal";
  if (t.includes("alphaxiv")) return "alphaxiv";
  if (!url && content) return "paste";
  return "other";
}

// The date bucket key for a job under a given basis:
//   issue     -> newsletter issue date parsed from the title (day precision)
//   published -> a paper's publication month parsed from its arXiv id
//                (2406.12345 -> 2024-06); falls back to the upload month
//   created   -> the day it was uploaded to Openworks (day precision)
// Day-precision keys are YYYY-MM-DD; published keys are month-precision YYYY-MM.
function jobDateKey(j: Doc<"jobs">, basis: string): string {
  if (basis === "issue") return newsletterIssueDate(j.title, j.createdAt);
  if (basis === "published") {
    const m = (j.url ?? "").match(/arxiv\.org\/(?:abs|pdf)\/(\d{2})(\d{2})\.\d+/i);
    if (m) return `20${m[1]}-${m[2]}`;
    return new Date(j.createdAt).toISOString().slice(0, 7);
  }
  return new Date(j.createdAt).toISOString().slice(0, 10);
}

export function dateCounts(all: Doc<"jobs">[]) {
  const created: Record<string, number> = {};
  const published: Record<string, number> = {};
  for (const j of all) {
    const c = jobDateKey(j, "created");
    created[c] = (created[c] ?? 0) + 1;
    if (j.type === "paper") {
      const p = jobDateKey(j, "published");
      published[p] = (published[p] ?? 0) + 1;
    }
  }
  const toSorted = (m: Record<string, number>) =>
    Object.entries(m)
      .map(([date, count]) => ({ date, count }))
      .sort((a, b) => a.date.localeCompare(b.date));
  return { created: toSorted(created), published: toSorted(published) };
}

export function matchesDate(
  job: Doc<"jobs">,
  { dateKey, basis, source }: { dateKey?: string; basis?: string; source?: string },
) {
  return (
    (dateKey === undefined || jobDateKey(job, basis ?? "created") === dateKey) &&
    (source === undefined || newsletterSource(job.title, job.url, job.content) === source)
  );
}

export function matchesScore(
  job: Doc<"jobs">,
  { minScore = -Infinity, maxScore = Infinity }: { minScore?: number; maxScore?: number },
) {
  return job.summaryScores?.some((score) => score >= minScore && score <= maxScore) ?? false;
}

export function issueCounts(all: Doc<"jobs">[]) {
  // Per issue-date: `total` = newsletter COUNT (count distribution), `elements`
  // = summarized-item count (data distribution); `srcElements` splits elements
  // by inferred source for the per-source color stack.
  const buckets: Record<
    string,
    { total: number; done: number; elements: number; srcElements: Record<string, number> }
  > = {};
  const bySource: Record<string, number> = {};
  let done = 0;
  let elements = 0;
  for (const j of all) {
    const date = newsletterIssueDate(j.title, j.createdAt);
    const n = j.summaryCount ?? 0;
    const src = newsletterSource(j.title, j.url, j.content);
    const b = buckets[date] ?? { total: 0, done: 0, elements: 0, srcElements: {} };
    b.total++;
    if (j.status === "done") b.done++;
    b.elements += n;
    b.srcElements[src] = (b.srcElements[src] ?? 0) + n;
    buckets[date] = b;
    if (j.status === "done") done++;
    elements += n;
    bySource[src] = (bySource[src] ?? 0) + 1;
  }
  const byDate = Object.entries(buckets)
    .map(([date, b]) => ({ date, total: b.total, done: b.done, elements: b.elements, srcElements: b.srcElements }))
    .sort((a, b) => a.date.localeCompare(b.date));
  return { count: all.length, done, elements, bySource, byDate };
}

export function scoreCounts(rows: Doc<"jobs">[]) {
  const buckets: Record<string, number> = {};
  let count = 0;
  let sum = 0;
  let min = Infinity;
  let max = -Infinity;
  for (const row of rows) {
    for (const score of row.summaryScores ?? []) {
      count++;
      sum += score;
      min = Math.min(min, score);
      max = Math.max(max, score);
      const bin = (Math.floor(score * 2) / 2).toFixed(1);
      buckets[bin] = (buckets[bin] ?? 0) + 1;
    }
  }
  return { count, sum, min: count ? min : null, max: count ? max : null, buckets };
}
