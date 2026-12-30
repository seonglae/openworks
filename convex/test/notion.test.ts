import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../_generated/api";
import { auth, withConvex } from "./harness.setup.ts";
import { anchorNeedle, blockSearchText, resolveAnchorIndex } from "../notion";

describe("applying a Notion edit", () => {
  beforeEach(() => {
    vi.stubEnv("NOTION_TOKEN", "test-token");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ results: [{ id: "block-1" }, { id: "block-2" }] })),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("links to the first new block once and skips an already resolved edit", async () => {
    const t = withConvex();
    const suggestionId = await t.run(async (ctx) => {
      const jobId = await ctx.db.insert("jobs", { type: "newsletter", url: "", createdAt: 1, status: "suggested" });
      return ctx.db.insert("suggestions", {
        jobId,
        status: "pending",
        summaryIndex: 0,
        topic: "Topic",
        pageName: "Notes",
        pageId: "page-1",
        pageUrl: "",
        action: "append",
        content: "First\nSecond",
      });
    });
    const apply = () => t.action(api.notion.approveAndExecute, { ...auth, suggestionId });
    expect(await apply()).toEqual({ url: "https://www.notion.so/page1#block1" });
    expect(await apply()).toBeNull();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("links to the page when the placement response has no block id", async () => {
    const t = withConvex();
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ results: [] }));
    const insightId = await t.run((ctx) =>
      ctx.db.insert("insights", {
        origin: "manual",
        text: "Note",
        status: "suggested",
        createdAt: 1,
        notionPageId: "page-2",
        notionContent: "Note",
      }),
    );
    expect(await t.action(api.notion.placeInsight, { ...auth, insightId })).toEqual({
      url: "https://www.notion.so/page2",
    });
    expect((await t.run((ctx) => ctx.db.get(insightId)))?.status).toBe("placed");
  });

  it("places the punctuation shown in the Feed and keeps the saved quote in Insights", async () => {
    const t = withConvex();
    const raw = "Field notes \u2014 the river rose";
    const { ids } = await t.mutation(api.insights.add, { ...auth, raw, returnIds: true });
    const [insightId] = ids!;
    await t.mutation(api.insights.completeEnrich, {
      ...auth,
      id: insightId,
      text: raw,
      notionPageId: "page-3",
      notionContent: `> ${raw}\n\u2014 Author`,
    });
    const { items } = await t.query(api.feed.list, auth);
    expect(items[0].place?.content).toBe("> Field notes: the river rose\n\u2014 Author");

    await t.action(api.notion.placeInsight, { ...auth, insightId });
    const [, request] = vi.mocked(fetch).mock.calls[0];
    expect(JSON.parse(String(request?.body)).children).toMatchObject([
      { quote: { rich_text: [{ text: { content: "Field notes: the river rose" } }] } },
      { paragraph: { rich_text: [{ text: { content: "\u2014 Author" } }] } },
    ]);
    expect((await t.query(api.insights.list, auth))[0].text).toBe(raw);
  });
});

describe("a Notion write that fails or never ended", () => {
  const ok = () => Response.json({ results: [{ id: "block-1" }] });
  const refused = () => Response.json({ message: "object_not_found" }, { status: 404 });
  const written = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "PATCH").length;
  beforeEach(() => {
    vi.stubEnv("NOTION_TOKEN", "test-token");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ok()),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  async function edits(...rows: { status: "pending" | "approved"; approvedAt?: number }[]) {
    const t = withConvex();
    const { jobId, ids } = await t.run(async (ctx) => {
      const jobId = await ctx.db.insert("jobs", { type: "newsletter", url: "", createdAt: 1, status: "suggested" });
      const ids = [];
      for (const [i, row] of rows.entries())
        ids.push(
          await ctx.db.insert("suggestions", {
            jobId,
            summaryIndex: i,
            topic: "Topic",
            pageName: `Page ${i}`,
            pageId: `page-${i}`,
            pageUrl: "",
            action: "append",
            content: "Text",
            ...row,
          }),
        );
      return { jobId, ids };
    });
    const apply = (i = 0) => t.action(api.notion.approveAndExecute, { ...auth, suggestionId: ids[i] });
    const statuses = async () => (await t.query(api.suggestions.listByJob, { ...auth, jobId })).map((s) => s.status);
    return { t, jobId, apply, statuses };
  }

  it("puts the edit back to be decided, and the next try writes it", async () => {
    const { apply, statuses } = await edits({ status: "pending" });
    vi.mocked(fetch).mockImplementation(async () => refused());
    await expect(apply()).rejects.toThrow();
    expect(await statuses()).toEqual(["pending"]);
    vi.mocked(fetch).mockImplementation(async () => ok());
    expect(await apply()).toEqual({ url: "https://www.notion.so/page0#block1" });
    expect(await statuses()).toEqual(["executed"]);
  });

  it("writes the text once when it is applied twice at the same moment", async () => {
    const { apply } = await edits({ status: "pending" });
    const results = await Promise.all([apply(), apply()]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(written()).toBe(1);
  });

  it("takes up an edit that was only marked, or whose write died, but not one being written", async () => {
    const { apply, statuses } = await edits(
      { status: "approved" },
      { status: "approved", approvedAt: Date.now() - 10 * 60_000 },
      { status: "approved", approvedAt: Date.now() },
    );
    expect(await apply(0)).not.toBeNull();
    expect(await apply(1)).not.toBeNull();
    expect(await apply(2)).toBeNull();
    expect(await statuses()).toEqual(["executed", "executed", "approved"]);
  });

  it("goes on past a page that refuses, and says so instead of looking finished", async () => {
    const { t, jobId, statuses } = await edits({ status: "pending" }, { status: "pending" }, { status: "approved" });
    vi.mocked(fetch).mockImplementation(async (url) => (String(url).includes("page1") ? refused() : ok()));
    await expect(t.action(api.notion.approveAllAndExecute, { ...auth, jobId })).rejects.toThrow(
      "1 of 3 not written. Page 1:",
    );
    expect(await statuses()).toEqual(["executed", "pending", "executed"]);
    expect((await t.run((ctx) => ctx.db.get(jobId)))?.status).toBe("suggested");
  });
});

// A suggestion's contextBefore is markdown, produced by fetchPageAsMarkdown.
// The insertion anchor is looked up against live Notion blocks. Those are two
// different representations of the same content, and every test here is a
// shape where they disagree: if the two sides are not reduced to a common
// surface, findInsertionBlock returns undefined and Notion appends the
// suggestion at the end of the page instead of at the shown position.
const bookmark = (url: string) => ({ type: "bookmark", bookmark: { url } });
const paragraph = (text: string, href?: string) => ({
  type: "paragraph",
  paragraph: { rich_text: [{ plain_text: text, href: href ?? null }] },
});
const heading = (text: string) => ({ type: "heading_2", heading_2: { rich_text: [{ plain_text: text }] } });
const bullet = (text: string) => ({
  type: "bulleted_list_item",
  bulleted_list_item: { rich_text: [{ plain_text: text }] },
});

// Does the anchor derived from a markdown line find the block it came from?
const finds = (markdownLine: string, block: Record<string, unknown>) => {
  const needle = anchorNeedle(markdownLine);
  const hay = blockSearchText(block);
  return needle.length > 0 && hay.includes(needle);
};

describe("anchoring a suggestion to the block its context came from", () => {
  // The reported bug, with the values observed on dev:example-deployment-123: the
  // whole target page is one bookmark, and a bookmark carries no rich_text at
  // all, so the old text-only comparison saw an empty string and gave up.
  it("anchors a bookmark line to the bookmark block, which has no rich_text", () => {
    const url = "https://github.github.com/gh-stack/introduction/overview/";
    expect(finds(`[Link](${url})`, bookmark(url))).toBe(true);
  });

  it("anchors a linked paragraph, whose markdown carries syntax the block text does not", () => {
    const url = "https://horizon.kias.re.kr/33348/";
    expect(finds(`[Lean overview](${url})`, paragraph("Lean overview", url))).toBe(true);
  });

  it("anchors a list item, whose markdown carries a bullet marker the block text does not", () => {
    expect(finds("- Stacked diffs at GitHub", bullet("Stacked diffs at GitHub"))).toBe(true);
    expect(finds("1. Stacked diffs at GitHub", bullet("Stacked diffs at GitHub"))).toBe(true);
  });

  // Regression guards: the two shapes that already worked must keep working.
  it("still anchors a heading", () => {
    expect(finds("## Today's Papers", heading("Today's Papers"))).toBe(true);
  });

  it("still anchors a plain paragraph", () => {
    expect(finds("Some plain sentence.", paragraph("Some plain sentence."))).toBe(true);
  });

  it("does not anchor to an unrelated block", () => {
    expect(finds("## Today's Papers", heading("Something else entirely"))).toBe(false);
    expect(finds("[Link](https://a.example/one)", bookmark("https://b.example/two"))).toBe(false);
  });

  // Structural markers carry no identity, so they must not become an anchor
  // that matches an arbitrary block.
  it("yields no needle for a marker-only line", () => {
    expect(anchorNeedle("[Database]")).toBe("");
    expect(anchorNeedle("[Breadcrumb]")).toBe("");
    expect(anchorNeedle("---")).toBe("");
  });
});

describe("resolving the insert position", () => {
  // The shape of the real page this was reported on, read back from
  // dev:example-deployment-123: 18 blocks, the anchored bookmark at index 13, a
  // breadcrumb last. Returning undefined here is what sent the insert to the
  // bottom, so the assertion is the index, not merely "found something".
  const realPage = [
    ...Array.from({ length: 4 }, () => paragraph("")),
    paragraph("Leanstral"),
    bookmark("https://mistral.ai/news/leanstral"),
    ...Array.from({ length: 7 }, () => paragraph("")),
    bookmark("https://horizon.kias.re.kr/33348/"),
    ...Array.from({ length: 3 }, () => paragraph("")),
    { type: "breadcrumb", breadcrumb: {} },
  ];

  it("anchors to the bookmark in the middle of the page, not the last block", () => {
    expect(realPage).toHaveLength(18);
    const idx = resolveAnchorIndex(realPage, "[Link](https://horizon.kias.re.kr/33348/)");
    expect(idx).toBe(13);
    expect(idx).not.toBe(realPage.length - 1);
  });

  it("picks the first matching block when a page repeats a URL", () => {
    expect(resolveAnchorIndex(realPage, "[Link](https://mistral.ai/news/leanstral)")).toBe(5);
  });

  it("reports no anchor when the context is absent, so the caller can append", () => {
    expect(resolveAnchorIndex(realPage, undefined)).toBeUndefined();
    expect(resolveAnchorIndex(realPage, "")).toBeUndefined();
  });

  it("reports no anchor when the context names something the page does not have", () => {
    expect(resolveAnchorIndex(realPage, "[Link](https://nowhere.example/missing)")).toBeUndefined();
  });

  // Trailing markers in the context mean the anchor sits that many blocks back.
  it("steps forward past trailing context lines", () => {
    const ctx = "Leanstral\n[Link](https://mistral.ai/news/leanstral)";
    expect(resolveAnchorIndex(realPage, ctx)).toBe(5);
  });
});
