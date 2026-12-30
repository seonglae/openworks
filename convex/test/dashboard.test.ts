import { describe, expect, it } from "vitest";
import { api } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import { auth, withConvex, withConvexLimits } from "./harness.setup";

const day = 86_400_000;

describe("dashboard summary", () => {
  it("requires access and starts with empty counts and no intake dates", async () => {
    const t = withConvex();
    await expect(t.query(api.dashboard.summary, {})).rejects.toThrow(/auth required/);
    const { productivity, research } = await t.query(api.dashboard.summary, auth);
    expect(productivity.newsletter).toMatchObject({ thisWeek: 0, lastWeek: 0, lastAt: null });
    expect(productivity.insightsAwaiting).toBe(0);
    expect(productivity.insightsCapped).toBe(false);
    expect(research).toMatchObject({ total: 0, phases: [], recent: [] });
  });

  it("compares summarized items by intake date, including archived items, and dates the latest intake even if it failed", async () => {
    const t = withConvex();
    const now = Date.now();
    await t.run(async ({ db }) => {
      const add = (type: Doc<"jobs">["type"], status: Doc<"jobs">["status"], days: number, archived = false) =>
        db.insert("jobs", { url: "", type, status, archived, createdAt: now - days * day });
      await add("newsletter", "done", 2, true);
      await add("newsletter", "suggested", 6);
      await add("newsletter", "pending", 1);
      await add("newsletter", "executing", 8);
      await add("newsletter", "summarizing", 11);
      await add("newsletter", "done", 15);
      await add("article", "error", 18);
      await add("paper", "done", 4);
      await add("paper", "error", 3);
      await add("paper", "suggesting", 10);
      await add("pr-fix", "done", 1);
      for (const status of ["new", "suggested", "placed", "dismissed", "error"] as const) {
        await db.insert("insights", { text: status, origin: "manual", status, createdAt: now });
      }
      await db.insert("insights", { text: "A quote", origin: "paper", status: "suggested", createdAt: now });
    });

    const { productivity, research } = await t.query(api.dashboard.summary, auth);
    expect(productivity.newsletter).toMatchObject({ thisWeek: 2, lastWeek: 1, lastAt: now - day });
    expect(productivity.article).toMatchObject({ thisWeek: 0, lastWeek: 0, lastAt: now - 18 * day });
    expect(research.papers).toMatchObject({ thisWeek: 1, lastWeek: 0, lastAt: now - 3 * day });
    expect(productivity.insightsAwaiting).toBe(2);
    expect(productivity.insightsCapped).toBe(false);
  });

  it("keeps large pasted items within the read budget and flags incomplete counts", async () => {
    const t = withConvexLimits();
    const content = "x".repeat(300_000);
    for (const type of ["newsletter", "article", "paper"] as const) {
      await t.run(async ({ db }) => {
        for (let i = 0; i < 20; i++) {
          await db.insert("jobs", { url: "", type, status: "done", createdAt: Date.now(), content });
        }
      });
    }
    await t.run(async ({ db }) => {
      for (let i = 0; i < 1001; i++) {
        await db.insert("insights", { text: String(i), origin: "manual", status: "suggested", createdAt: i });
      }
    });
    const { productivity, research } = await t.query(api.dashboard.summary, auth);
    for (const week of [productivity.newsletter, productivity.article, research.papers]) {
      expect(week.thisWeek).toBeGreaterThan(0);
      expect(week.thisWeek).toBeLessThan(20);
      expect(week.capped).toBe(true);
    }
    expect(productivity.insightsAwaiting).toBe(1000);
    expect(productivity.insightsCapped).toBe(true);
  });

  it("separates phases by project kind and ranks recent work by edits, timeline events and comments", async () => {
    const t = withConvex();
    await t.run(async ({ db }) => {
      for (const [slug, kind, phase, updatedAt] of [
        ["alpha", "review", "setup", 1],
        ["beta", "own", "writing", 2],
        ["gamma", "own", "earlier-phase", 3],
        ["delta", "own", "setup", 4],
        ["epsilon", "own", "writing", 5],
      ] as const) {
        await db.insert("researchProjects", { slug, kind, phase, updatedAt, title: slug.toUpperCase() });
      }
      await db.insert("researchTimeline", { researchSlug: "alpha", state: "setup", at: 8 });
      await db.insert("researchTimeline", { researchSlug: "alpha", state: "setup", at: 2 });
      await db.insert("comments", {
        researchSlug: "beta",
        targetType: "research",
        targetKey: "beta",
        authorType: "user",
        authorId: "reader",
        body: "A comment",
        createdAt: 7,
        updatedAt: 7,
      });
    });

    const { research } = await t.query(api.dashboard.summary, auth);
    expect(research.total).toBe(5);
    expect(research.phases).toEqual([
      { key: "own:setup", label: "exp setup", count: 1 },
      { key: "own:writing", label: "paper writing", count: 2 },
      { key: "review:setup", label: "pdf setup", count: 1 },
      { key: "own:earlier-phase", label: "earlier-phase", count: 1 },
    ]);
    expect(research.recent).toEqual([
      { slug: "alpha", title: "ALPHA", label: "pdf setup", at: 8 },
      { slug: "beta", title: "BETA", label: "paper writing", at: 7 },
      { slug: "epsilon", title: "EPSILON", label: "paper writing", at: 5 },
    ]);
  });
});
