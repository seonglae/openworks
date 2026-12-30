import type { FunctionReturnType } from "convex/server";
import { describe, expect, it } from "vitest";
import { api } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import type { FeedItem } from "../feed";
import { auth, withConvex } from "./harness.setup";

const job = (createdAt: number, type: Doc<"jobs">["type"] = "paper") => ({
  type,
  createdAt,
  status: "done" as const,
  archived: false,
  url: `https://example.org/${createdAt}`,
  tldr: ["Short summary"],
});

const insight = (createdAt: number) => ({
  createdAt,
  text: `Note ${createdAt}`,
  status: "suggested" as const,
  origin: "manual" as const,
});

async function readFeed(t: ReturnType<typeof withConvex>, limit: number, cursor?: string) {
  const pages: FeedItem[][] = [];
  const seen = new Set<string>();
  for (let i = 0; i < 20; i++) {
    const page: FunctionReturnType<typeof api.feed.list> = await t.query(api.feed.list, { ...auth, limit, cursor });
    expect(page.items.length).toBeLessThanOrEqual(limit);
    expect(page.more).toBe(page.cursor !== null);
    pages.push(page.items);
    if (!page.more) return pages;
    expect(page.cursor).toBeTruthy();
    cursor = page.cursor!;
    expect(seen.has(cursor)).toBe(false);
    seen.add(cursor);
  }
  throw new Error("Feed did not end");
}

describe("Feed pages", () => {
  it("keeps an image-only insight and its interpretation in separate blocks", async () => {
    const t = withConvex();
    const url = await t.run(async (ctx) => {
      const imageId = await ctx.storage.store(new Blob(["note"]));
      await ctx.db.insert("insights", { ...insight(1), imageId, text: "", interpretation: "What this means." });
      return ctx.storage.getUrl(imageId);
    });
    const [row] = (await t.query(api.feed.list, auth)).items;
    expect(row.card?.map((block) => block.type)).toEqual(["header", "image", "quote", "actions"]);
    expect(row.card?.[1]).toMatchObject({ url });
    expect(row.card?.[2]).toMatchObject({ text: "What this means." });
  });

  it("resolves the first pasted screenshot when the original has no picture", async () => {
    const t = withConvex();
    const url = await t.run(async (ctx) => {
      const a = await ctx.storage.store(new Blob(["a"]));
      const b = await ctx.storage.store(new Blob(["b"]));
      await ctx.db.insert("jobs", { ...job(3, "article"), imageIds: [a, b] });
      await ctx.db.insert("jobs", { ...job(2), imageId: a });
      await ctx.db.insert("jobs", { ...job(1), imageId: b, figure: { url: "https://journal.test/chart" } });
      return ctx.storage.getUrl(a);
    });
    const { items } = await t.query(api.feed.list, auth);
    for (const row of items.slice(0, 2)) {
      expect(row.image).toBe(url);
      expect(row.card?.[1]).toMatchObject({ type: "image", url });
    }
    expect(items[2].card?.[1]).toMatchObject({ type: "figure", url: "https://journal.test/chart" });
  });

  it("finds a summary on the first page even after the latest 48 jobs were archived", async () => {
    const t = withConvex();
    const id = await t.run(async (ctx) => {
      for (let i = 2; i < 50; i++) await ctx.db.insert("jobs", { ...job(i), archived: true });
      return ctx.db.insert("jobs", { ...job(1), title: "Still to read" });
    });

    const page = await t.query(api.feed.list, auth);
    expect(page).toEqual({
      upcoming: [],
      items: [
        expect.objectContaining({
          key: `job:${id}`,
          jobId: id,
          title: "Still to read",
          lines: ["Short summary"],
          open: { tab: "paper", item: id },
          card: expect.arrayContaining([expect.objectContaining({ type: "header", title: "Still to read" })]),
        }),
      ],
      shorts: [],
      more: false,
      cursor: null,
    });
  });

  it("continues after a full page of insights until the last suggestion", async () => {
    const t = withConvex();
    await t.run(async (ctx) => {
      for (let i = 1; i <= 6; i++) await ctx.db.insert("insights", insight(i));
      await ctx.db.insert("insights", { ...insight(7), status: "dismissed" });
    });

    const pages = await readFeed(t, 2);
    expect(pages.map((page) => page.map((row) => row.at))).toEqual([
      [6, 5],
      [4, 3],
      [2, 1],
    ]);
  });

  it("includes older jobs with no archive flag alongside active jobs from the same import", async () => {
    const t = withConvex();
    await t.run(async (ctx) => {
      await ctx.db.insert("jobs", { ...job(1), archived: undefined, title: "First" });
      await ctx.db.insert("jobs", { ...job(2), archived: undefined, title: "Second" });
      await ctx.db.insert("jobs", { ...job(2), title: "Third" });
      await ctx.db.insert("jobs", { ...job(2), archived: true, title: "Filed" });
    });

    const rows = (await readFeed(t, 1)).flat();
    expect(rows.map((row) => row.at)).toEqual([2, 2, 1]);
    expect(rows.map((row) => row.title).sort()).toEqual(["First", "Second", "Third"]);
  });

  it("resumes below a saved timestamp and keeps the next batch of ties intact", async () => {
    const t = withConvex();
    await t.run(async (ctx) => {
      await ctx.db.insert("jobs", job(5));
      await ctx.db.insert("insights", insight(5));
      for (let i = 0; i < 3; i++) await ctx.db.insert("insights", insight(4));
      await ctx.db.insert("jobs", job(3));
    });

    const pages = await readFeed(t, 2, "5");
    expect(pages.flat().map((row) => row.at)).toEqual([4, 4, 4, 3]);
  });

  it("keeps a new arrival out of later pages even if its source has not contributed an item yet", async () => {
    const t = withConvex();
    await t.run(async (ctx) => {
      await ctx.db.insert("jobs", job(2));
      await ctx.db.insert("insights", insight(2));
      await ctx.db.insert("insights", insight(1));
    });
    const first = await t.query(api.feed.list, { ...auth, limit: 1 });
    expect(first.items.map((row) => row.at)).toEqual([2]);
    await t.run(async (ctx) => ctx.db.insert("insights", insight(3)));
    const second = await t.query(api.feed.list, { ...auth, cursor: first.cursor! });
    expect(second.items.map((row) => row.at)).toEqual([2, 1]);
  });

  it("returns every item in a simultaneous import once, even across several page boundaries", async () => {
    const t = withConvex();
    const ids = await t.run(async (ctx) => {
      const ids: string[] = [];
      for (let i = 0; i < 5; i++) {
        ids.push(await ctx.db.insert("jobs", job(10, "article")));
        ids.push(await ctx.db.insert("insights", insight(10)));
      }
      ids.push(await ctx.db.insert("jobs", job(10, "newsletter")));
      ids.push(await ctx.db.insert("jobs", job(9)));
      return ids;
    });

    const items = (await readFeed(t, 2)).flat();
    expect(items.map((row) => row.jobId ?? row.insightId).sort()).toEqual(ids.sort());
    expect(items.at(-1)?.at).toBe(9);
  });

  it("keeps older sources behind newer rows even when a scan finds no summaries", async () => {
    const t = withConvex();
    await t.run(async (ctx) => {
      for (let i = 0; i < 40; i++) await ctx.db.insert("jobs", { ...job(9), tldr: [] });
      for (const at of [8, 7, 6, 3]) await ctx.db.insert("jobs", job(at));
      await ctx.db.insert("jobs", job(5, "newsletter"));
      await ctx.db.insert("insights", insight(4));
      await ctx.db.insert("jobs", job(2, "article"));
      await ctx.db.insert("insights", insight(1));
    });

    const pages = await readFeed(t, 2);
    expect(pages[0]).toEqual([]);
    expect(pages.flat().map((row) => row.at)).toEqual([8, 7, 6, 5, 4, 3, 2, 1]);
  });
});
