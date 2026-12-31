import { expect, it } from "vitest";
import { api } from "../_generated/api";
import { auth, withConvex } from "./harness.setup";

const find = (t: ReturnType<typeof withConvex>, query: string) => t.query(api.search.elsewhere, { ...auth, query });

it("finds projects by title or slug, your own insights by their text and plans by title", async () => {
  const t = withConvex();
  await t.mutation(api.research.upsert, {
    ...auth,
    slug: "sea-ice",
    title: "Thinning ice",
    kind: "own",
    phase: "literature",
  });
  await t.mutation(api.insights.addBatchTexts, { ...auth, texts: ["Sea ice reflects light.\nSecond line"] });
  await t.run(async (ctx) => {
    const item = { planSlug: "trip", kind: "todo" as const, order: 0, tags: [], done: false };
    await ctx.db.insert("planItems", { ...item, date: "2027-01-08", title: "Read about SEA ICE" });
    await ctx.db.insert("planItems", { ...item, date: "2027-01-09", title: "Sea ice, archived", tags: ["archived"] });
  });
  expect(await find(t, " sea ice ")).toMatchObject([
    { kind: "insights", title: "Sea ice reflects light." },
    { kind: "plan", title: "Read about SEA ICE", hint: "2027-01-08" },
  ]);
  expect(await find(t, "sea-ice")).toEqual([
    { kind: "research", id: "sea-ice", title: "Thinning ice", hint: "sea-ice" },
  ]);
  expect(await find(t, "s")).toEqual([]);
  await expect(t.query(api.search.elsewhere, { query: "sea ice" })).rejects.toThrow();
});

it("leaves out dismissed and collected insights, and stops at three of a kind", async () => {
  const t = withConvex();
  await t.run(async (ctx) => {
    const row = { text: "Glacier", createdAt: 1, status: "new" as const };
    await ctx.db.insert("insights", { ...row, origin: "manual", status: "dismissed" });
    await ctx.db.insert("insights", { ...row, origin: "newsletter" });
    for (let i = 0; i < 8; i++) await ctx.db.insert("insights", { ...row, origin: "manual", createdAt: i });
  });
  expect(await find(t, "glacier")).toHaveLength(3);
});
