import { labelFor, OWN_STATES, REVIEW_STATES } from "@openworks/domain";
import { getConvexSize, v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { query, type QueryCtx } from "./_generated/server";
import { SUMMARIZED } from "./agentTriggers";
import { requireOwner } from "./auth";

const WEEK = 7 * 86_400_000;
const phaseOrder = new Map(
  [...OWN_STATES.map((phase) => `own:${phase}`), ...REVIEW_STATES.map((phase) => `review:${phase}`)].map(
    (key, index) => [key, index] as const,
  ),
);

// Each of the four counts shares a transaction with the project board.
// A few large pastes can exhaust the read budget well before the row cap.
async function bounded<T extends Doc<"jobs"> | Doc<"insights">>(source: AsyncIterable<T>) {
  let bytes = 0;
  const rows: T[] = [];
  for await (const row of source) {
    rows.push(row);
    bytes += getConvexSize(row);
    if (rows.length === 1000 || bytes >= 2_500_000) return { rows, capped: true };
  }
  return { rows, capped: false };
}

async function weekly(ctx: QueryCtx, type: "newsletter" | "article" | "paper", now: number) {
  // Leave the upper end of the index open so a new arrival updates the card.
  const { rows, capped } = await bounded(
    ctx.db
      .query("jobs")
      .withIndex("by_type_createdAt", (q) => q.eq("type", type).gte("createdAt", now - 2 * WEEK))
      .order("desc"),
  );
  let thisWeek = 0;
  let lastWeek = 0;
  for (const job of rows) {
    if (!SUMMARIZED.has(job.status)) continue;
    if (job.createdAt >= now - WEEK) thisWeek++;
    else lastWeek++;
  }
  const last =
    rows.at(0) ??
    (await ctx.db
      .query("jobs")
      .withIndex("by_type_createdAt", (q) => q.eq("type", type).lt("createdAt", now - 2 * WEEK))
      .order("desc")
      .first());
  return { thisWeek, lastWeek, lastAt: last?.createdAt ?? null, capped };
}

async function projectSummary(ctx: QueryCtx) {
  const projects = await ctx.db.query("researchProjects").collect();
  const phases = new Map<string, { key: string; label: string; count: number }>();
  const activity = await Promise.all(
    projects.map(async ({ slug, title, kind, phase, updatedAt }) => {
      const key = `${kind}:${phase}`;
      const label = labelFor(kind, phase);
      phases.set(key, { key, label, count: (phases.get(key)?.count ?? 0) + 1 });

      // An entry on the timeline or a comment can leave the project row untouched.
      const [entry, comment] = await Promise.all([
        ctx.db
          .query("researchTimeline")
          .withIndex("by_research_at", (q) => q.eq("researchSlug", slug))
          .order("desc")
          .first(),
        ctx.db
          .query("comments")
          .withIndex("by_research", (q) => q.eq("researchSlug", slug))
          .order("desc")
          .first(),
      ]);
      const at = Math.max(updatedAt, entry?.at ?? 0, comment?.createdAt ?? 0);
      return { slug, title, label, at };
    }),
  );
  const rank = (key: string) => phaseOrder.get(key) ?? phaseOrder.size;
  return {
    total: projects.length,
    phases: [...phases.values()].sort((a, b) => rank(a.key) - rank(b.key)),
    recent: activity.sort((a, b) => b.at - a.at).slice(0, 3),
  };
}

export const summary = query({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, { serviceKey }) => {
    await requireOwner(ctx, serviceKey);
    const now = Date.now();
    const suggested = ctx.db.query("insights").withIndex("by_status", (q) => q.eq("status", "suggested"));
    const [newsletter, article, papers, projects, insights] = await Promise.all([
      weekly(ctx, "newsletter", now),
      weekly(ctx, "article", now),
      weekly(ctx, "paper", now),
      projectSummary(ctx),
      bounded(suggested),
    ]);
    return {
      productivity: { newsletter, article, insightsAwaiting: insights.rows.length, insightsCapped: insights.capped },
      research: { ...projects, papers },
    };
  },
});
