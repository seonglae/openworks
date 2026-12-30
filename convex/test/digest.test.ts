import type { FunctionReturnType } from "convex/server";
import { expect, it } from "vitest";
import { api } from "../_generated/api.js";
import type { MutationCtx } from "../_generated/server.js";
import { auth, withConvexLimits } from "./harness.setup.ts";

const month = {
  ...auth,
  prevSince: Date.UTC(2026, 3, 1),
  since: Date.UTC(2026, 4, 1),
  until: Date.UTC(2026, 5, 1),
  days: { from: "2026-05-01", through: "2026-05-31" },
};

const day = 86_400_000;
const daily = { ...auth, prevSince: month.since - day, since: month.since, until: month.since + day };

async function reading(
  ctx: MutationCtx,
  type: "paper" | "article" | "newsletter",
  title: string,
  createdAt: number,
  archived?: boolean,
) {
  const url = `https://example.org/${title}`;
  const jobId = await ctx.db.insert("jobs", { type, url, status: "done", createdAt, archived });
  await ctx.db.insert("summaries", { jobId, url, index: 0, title, category: type, summary: title, keywords: [] });
  return jobId;
}

it("keeps a full month's reading separate from unarchived recommendations", async () => {
  const t = withConvexLimits();
  await t.run(async (ctx) => {
    await reading(ctx, "paper", "Too old", month.prevSince - 1, false);
    await reading(ctx, "paper", "Earlier paper", month.prevSince, false);
    await reading(ctx, "article", "Earlier article", month.since - 2);
    await reading(ctx, "newsletter", "Earlier newsletter", month.since - 1, false);
    await reading(ctx, "paper", "Archived", month.since - 1, true);
    for (let i = 0; i < 80; i++) await reading(ctx, "paper", `May ${i}`, month.since + i, false);
    await reading(ctx, "article", "June article", month.until, false);
  });

  const snapshot = await t.query(api.digest.snapshot, month);
  expect(snapshot.recommend.papers.map((p) => p.title)).toEqual(["Earlier paper"]);
  expect(snapshot.recommend.articles.map((a) => a.title)).toEqual(["June article", "Earlier article"]);
  expect(snapshot.recommend.newsletters.map((n) => n.title)).toEqual(["Earlier newsletter"]);
  expect(snapshot.jobs).toMatchObject({ total: 80, prevTotal: 4 });
  expect(snapshot.papers.items[0].title).toBe("May 79");
  expect(snapshot.countsTruncated).toBe(false);
});

it.each([
  { days: 1, rows: 201, size: 0 },
  { days: 7, rows: 70, size: 110_000 },
])("keeps a complete $days-day digest when older recommendations hit the read limit", async ({ days, rows, size }) => {
  const t = withConvexLimits();
  const prevSince = daily.since - days * day;
  const content = "x".repeat(size);
  await t.run(async (ctx) => {
    for (let i = 0; i < rows; i++) {
      await ctx.db.insert("jobs", {
        type: "newsletter",
        url: `https://example.org/${i}`,
        status: "done",
        createdAt: prevSince - i - 1,
        content,
      });
    }
    await reading(ctx, "paper", "Previous", prevSince);
    await reading(ctx, "article", "Current", daily.since);
  });

  const snapshot = await t.query(api.digest.snapshot, { ...daily, prevSince, until: daily.since + days * day });
  expect(snapshot.jobs).toMatchObject({ total: 1, prevTotal: 1 });
  expect(snapshot.recommend.papers[0].title).toBe("Previous");
  expect(snapshot.articles.items[0].title).toBe("Current");
  expect(snapshot).toMatchObject({ truncated: false, countsTruncated: false });
});

it.each([200, 201])("recounts only when the limit cuts into the previous day's %i jobs", async (previous) => {
  const t = withConvexLimits();
  await t.run(async (ctx) => {
    for (let i = 0; i <= 200; i++) {
      await ctx.db.insert("jobs", {
        type: "article",
        url: `https://example.org/${i}`,
        status: "done",
        createdAt: daily.prevSince + previous - i - 1,
      });
    }
    await reading(ctx, "paper", "Current", daily.since);
  });
  const snapshot = await t.query(api.digest.snapshot, daily);
  expect(snapshot.jobs).toMatchObject({ total: 1, prevTotal: 200 });
  expect(snapshot).toMatchObject({ truncated: false, countsTruncated: previous > 200 });
});

it("recounts a large archive without marking the reading list incomplete", async () => {
  const t = withConvexLimits();
  await t.run(async (ctx) => {
    for (let i = 0; i <= 200; i++) {
      await ctx.db.insert("jobs", {
        type: "paper",
        url: `https://example.org/${i}`,
        status: "done",
        createdAt: month.prevSince - 1,
        archived: true,
        archivedAt: daily.since + i,
      });
    }
  });
  const snapshot = await t.query(api.digest.snapshot, daily);
  expect(snapshot.archived.total).toBe(200);
  expect(snapshot).toMatchObject({ truncated: false, countsTruncated: true });
});

it("limits new arrivals and their summaries without marking the reported day incomplete", async () => {
  const t = withConvexLimits();
  await t.run(async (ctx) => {
    for (let i = 0; i < 200; i++) {
      await ctx.db.insert("jobs", {
        type: "article",
        url: `https://example.org/${i}`,
        status: "done",
        createdAt: daily.until,
      });
    }
    const jobId = await reading(ctx, "newsletter", "Roundup", daily.until + 1);
    for (let i = 1; i <= 100; i++) {
      await ctx.db.insert("summaries", {
        jobId,
        index: i,
        title: `Link ${i}`,
        url: `https://example.org/link/${i}`,
        category: "article",
        summary: "News",
        keywords: [],
      });
    }
  });
  const snapshot = await t.query(api.digest.snapshot, daily);
  expect(snapshot.recommend.newsletters[0].title).toBe("Roundup");
  expect(snapshot).toMatchObject({ truncated: false, countsTruncated: false });
});

it.each([
  { cards: 801, size: 0 },
  { cards: 32, size: 500_000 },
])("keeps the day's meals and a short study list with $cards overdue cards", async ({ cards, size }) => {
  const t = withConvexLimits();
  const example = "x".repeat(size);
  await t.run(async (ctx) => {
    await ctx.db.insert("foodEntries", { date: "2026-05-01", status: "done", createdAt: daily.since, kcal: 540 });
    for (let i = 0; i < cards; i++) {
      await ctx.db.insert("expressions", {
        en: `word ${i}`,
        example,
        createdAt: daily.prevSince,
        due: "2026-04-30",
        intervalDays: 1,
        reps: 1,
        ease: 250,
      });
    }
  });
  const snapshot = await t.query(api.digest.snapshot, daily);
  expect(snapshot.diet.kcal).toBe(540);
  expect(snapshot.vocab.study).toHaveLength(4);
  expect(snapshot).toMatchObject({ truncated: false, countsTruncated: false });
});

it("keeps older phase changes out of the month's read limit", async () => {
  const t = withConvexLimits();
  await t.run(async (ctx) => {
    const move = { researchSlug: "routing", state: "review" };
    await ctx.db.insert("researchTimeline", { ...move, at: month.since });
    for (let i = 0; i < 200; i++) await ctx.db.insert("researchTimeline", { ...move, at: month.since - i - 1 });
  });
  const snapshot = await t.query(api.digest.snapshot, month);
  expect(snapshot.truncated).toBe(false);
  expect(snapshot.research.moves.map((m) => m.at)).toEqual([month.since]);
});

it("delivers a snapshot within the Convex read limit for two months of full-text jobs", async () => {
  const t = withConvexLimits();
  const content = "x".repeat(110_000);
  for (const start of [month.prevSince, month.since]) {
    await t.run(async (ctx) => {
      for (let i = 0; i < 90; i++) {
        const createdAt = start + i * 8 * 3_600_000;
        await ctx.db.insert("jobs", {
          type: "newsletter",
          url: `https://example.org/${createdAt}`,
          status: "done",
          createdAt,
          archived: true,
          archivedAt: createdAt + 1,
          content,
        });
      }
    });
  }
  await t.run(async (ctx) => {
    // The reports fit on their own, but not alongside the job reads.
    for (let i = 0; i < 75; i++) {
      await ctx.db.insert("researchReports", {
        researchSlug: "review",
        author: `agent-${i}`,
        day: i === 74 ? "2026-05-31" : "2026-05-01",
        body: content,
        createdAt: month.since + i,
        updatedAt: month.since + i,
      });
    }
    await reading(ctx, "article", "Still waiting", month.since - 1, false);
    await reading(ctx, "paper", "Latest paper", month.until - 1, false);
    await ctx.db.insert("jobs", {
      type: "article",
      url: "https://example.org/older",
      createdAt: month.prevSince - 1,
      status: "done",
      archived: true,
      archivedAt: month.since,
    });
  });
  const snapshot = await t.query(api.digest.snapshot, month);
  expect(snapshot.truncated).toBe(true);
  expect(snapshot.countsTruncated).toBe(true);
  expect(snapshot.papers.items[0].title).toBe("Latest paper");
  expect(snapshot.recommend.articles[0].title).toBe("Still waiting");
  expect(snapshot.research.reports[0].day).toBe("2026-05-31");
  expect(snapshot.jobs.total).toBeGreaterThan(0);
  expect(snapshot.archived.total).toBeGreaterThan(0);

  const { since, prevSince, until } = month;
  for (const archived of [false, true]) {
    let cursor: string | null = null;
    const pages: FunctionReturnType<typeof api.digest.countPage>[] = [];
    do {
      const page: FunctionReturnType<typeof api.digest.countPage> = await t.query(api.digest.countPage, {
        ...auth,
        since,
        prevSince,
        until,
        archived,
        cursor,
      });
      pages.push(page);
      cursor = page.next;
    } while (cursor);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.reduce((n, page) => n + page.total, 0)).toBe(91);
    expect(pages.reduce((n, page) => n + page.prevTotal, 0)).toBe(archived ? 90 : 91);
    expect(pages.reduce((n, page) => n + (page.byType[archived ? "article" : "paper"] ?? 0), 0)).toBe(1);
    expect(JSON.stringify(pages)).not.toContain("content");
  }
});
