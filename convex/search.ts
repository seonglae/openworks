import { v } from "convex/values";
import { shorten } from "@openworks/core";
import { query } from "./_generated/server";
import { requireOwner } from "./auth";
import { isPersonal } from "./lib/contentCounts";

const PER_KIND = 3;
const READ_LIMIT = 1_000;

type Found = { kind: "research" | "insights" | "plan"; id: string; title: string; hint?: string };

// Reads back from the newest row until it has enough of them.
async function take<T>(rows: AsyncIterable<T>, matches: (row: T) => boolean) {
  const hits: T[] = [];
  let read = 0;
  for await (const row of rows) {
    if (matches(row)) hits.push(row);
    if (hits.length === PER_KIND || ++read === READ_LIMIT) break;
  }
  return hits;
}

// Papers, articles and newsletters have search indexes of their own. This
// finds the rest, one person's notes and plans, by reading through them.
export const elsewhere = query({
  args: { query: v.string(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args): Promise<Found[]> => {
    await requireOwner(ctx, args.serviceKey);
    const needle = args.query.trim().toLowerCase();
    if (needle.length < 2) return [];
    const has = (...texts: string[]) => texts.some((text) => text.toLowerCase().includes(needle));

    const projects = await take(
      ctx.db.query("researchProjects").order("desc"),
      (row) => !row.deletionStartedAt && has(row.title, row.slug),
    );
    const insights = await take(
      ctx.db.query("insights").withIndex("by_createdAt").order("desc"),
      (row) => isPersonal(row) && row.status !== "dismissed" && has(row.text),
    );
    const plans = await take(
      ctx.db.query("planItems").withIndex("by_date").order("desc"),
      (row) => !row.tags.includes("archived") && has(row.title),
    );
    return [
      ...projects.map((row) => ({ kind: "research" as const, id: row.slug, title: row.title, hint: row.slug })),
      ...insights.map((row) => ({
        kind: "insights" as const,
        id: row._id,
        title: shorten(row.text.trim().split("\n")[0], 120),
      })),
      ...plans.map((row) => ({ kind: "plan" as const, id: row._id, title: row.title, hint: row.date })),
    ];
  },
});
