import { asUiLanguage, uiLabel, type UiLanguage } from "@openworks/domain";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";

// A continuously busy queue should still let the reader know what's ready.
const BATCH_LIMIT = 20;
export const RECOMMEND_THRESHOLD = 8;

async function displayLanguage(ctx: MutationCtx) {
  const settings = await ctx.db
    .query("appSettings")
    .withIndex("by_slug", (q) => q.eq("slug", "default"))
    .first();
  return asUiLanguage(settings?.uiLanguage);
}

type Notice =
  { kind: "suggestions"; count: number } | { kind: "recommendation"; type: "paper" | "article"; overall: number };

function itemText(lang: UiLanguage, notice: Notice) {
  if (notice.kind === "suggestions") {
    const n = notice.count;
    return {
      title: lang === "ko" ? `검토할 제안 ${n}건` : `${n} ${n === 1 ? "suggestion" : "suggestions"} to review`,
      fallback: lang === "ko" ? "제안을 검토할 수 있어요" : "Suggestions ready to review",
    };
  }
  const label = lang === "ko" ? `추천 ${uiLabel(notice.type, lang)}` : `Recommended ${notice.type}`;
  return {
    title: `${label} · ${notice.overall.toFixed(1)}`,
    fallback: lang === "ko" ? "새 추천 글" : "New recommended read",
  };
}

export async function queueNotification(ctx: MutationCtx, job: Doc<"jobs">, notice: Notice) {
  const { title, fallback } = itemText(await displayLanguage(ctx), notice);
  await ctx.db.insert("pendingNotifications", {
    jobId: job._id,
    kind: notice.kind,
    title,
    body: job.title || job.url || fallback,
    url: `/?item=${job._id}${notice.kind === "suggestions" ? "&step=suggestion" : ""}`,
  });
  await flushIfReady(ctx);
}

// A cancelled notice leaves the next qualifying result eligible for delivery.
export async function discardNotifications(ctx: MutationCtx, jobId: Id<"jobs">, kind?: Notice["kind"]) {
  const rows = await ctx.db
    .query("pendingNotifications")
    .withIndex("by_jobId", (q) => q.eq("jobId", jobId))
    .collect();
  const patch: Partial<Doc<"jobs">> = {};
  for (const row of rows) {
    if (kind && row.kind !== kind) continue;
    await ctx.db.delete(row._id);
    if (row.kind === "suggestions") patch.suggestedNotifiedAt = undefined;
    else patch.recommendedNotifiedAt = undefined;
  }
  if (Object.keys(patch).length) await ctx.db.patch(jobId, patch);
}

async function ready(ctx: MutationCtx, count: number) {
  if (!count) return false;
  if (count >= BATCH_LIMIT) return true;
  for (const status of ["summarizing", "suggesting"] as const) {
    const active = await ctx.db
      .query("jobs")
      .withIndex("by_status", (q) => q.eq("status", status))
      .filter((q) => q.neq(q.field("archived"), true))
      .first();
    if (active) return false;
  }
  return true;
}

export async function flushIfReady(ctx: MutationCtx) {
  const pending = await ctx.db.query("pendingNotifications").take(BATCH_LIMIT);
  if (await ready(ctx, pending.length)) await ctx.scheduler.runAfter(0, internal.notifications.flush, {});
}

function batchText(rows: Doc<"pendingNotifications">[], lang: UiLanguage) {
  const suggestions = rows.filter((row) => row.kind === "suggestions").length;
  const recommendations = rows.length - suggestions;
  const count = (n: number, en: string, ko: string) =>
    lang === "ko" ? `${ko} ${n}건` : `${n} ${en}${n === 1 ? "" : "s"}`;
  const parts = [];
  if (suggestions) parts.push(count(suggestions, "suggestion", "제안"));
  if (recommendations) parts.push(count(recommendations, "recommendation", "추천"));
  const titles = rows.slice(0, 3).map((row) => row.body);
  const more = rows.length - titles.length;
  if (more) titles.push(lang === "ko" ? `외 ${more}건` : `+${more} more`);
  return {
    title: `${parts.join(" · ")} ${lang === "ko" ? "준비됨" : "ready"}`,
    body: titles.join(" · "),
    url: "/",
  };
}

export const flush = internalMutation({
  args: {},
  handler: async (ctx): Promise<void> => {
    // Concurrent completions can each request a flush. Removing the rows and
    // scheduling the broadcast in one transaction gives them a single sender.
    const rows = await ctx.db.query("pendingNotifications").collect();
    // Another job may have started and queued a score since this was scheduled.
    if (!(await ready(ctx, rows.length))) return;
    const { title, body, url } = rows[0];
    const notice = rows.length === 1 ? { title, body, url } : batchText(rows, await displayLanguage(ctx));
    for (const row of rows) await ctx.db.delete(row._id);
    await ctx.scheduler.runAfter(0, internal.pushNode.broadcast, notice);
  },
});
