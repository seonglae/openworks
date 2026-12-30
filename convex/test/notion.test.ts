import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import { auth, withConvex } from "./harness.setup.ts";
import { anchorNeedle, blockSearchText, resolveAnchorIndex } from "../notion";

const read = (...results: unknown[]) => Response.json({ results });
const patches = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "PATCH");
const payload = () => JSON.parse(String(patches()[0][1]?.body));

describe("applying a Notion edit", () => {
  beforeEach(() => {
    vi.stubEnv("NOTION_TOKEN", "test-token");
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (_, init) =>
        init?.method === "PATCH" ? read({ id: "block-1" }, { id: "block-2" }) : read(),
      ),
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
    expect(patches()).toHaveLength(1);
  });

  it("links to the page when the placement response has no block id", async () => {
    const t = withConvex();
    vi.mocked(fetch).mockImplementation(async () => read());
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
    expect(payload().children).toMatchObject([
      { quote: { rich_text: [{ text: { content: "Field notes: the river rose" } }] } },
      { paragraph: { rich_text: [{ text: { content: "\u2014 Author" } }] } },
    ]);
    expect((await t.query(api.insights.list, auth))[0].text).toBe(raw);
  });

  it("files an insight before the following passage if the preceding one changed", async () => {
    const t = withConvex();
    const insightId = await t.run((ctx) =>
      ctx.db.insert("insights", {
        origin: "manual",
        text: "Note",
        status: "suggested",
        createdAt: 1,
        notionPageId: "page-2",
        notionContent: "> Note",
        notionContextBefore: "Old introduction",
        notionContextAfter: "## Next",
      }),
    );
    vi.mocked(fetch)
      .mockResolvedValueOnce(read({ id: "intro", ...paragraph("Introduction") }, { id: "next", ...heading("Next") }))
      .mockResolvedValueOnce(read({ id: "intro" }, { id: "added" }));
    await expect(t.action(api.notion.placeInsight, { ...auth, insightId })).resolves.toEqual({
      url: "https://www.notion.so/page2#added",
    });
    expect(payload()).toMatchObject({ after: "intro", children: [{ type: "quote" }] });
  });
});

describe("writing to Notion", () => {
  const ok = () => read({ id: "block-1" });
  const refused = () => Response.json({ message: "object_not_found" }, { status: 404 });
  beforeEach(() => {
    vi.stubEnv("NOTION_TOKEN", "test-token");
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (_, init) => (init?.method === "PATCH" ? ok() : read())),
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  async function edits(
    ...rows: {
      status: "pending" | "approved";
      approvedAt?: number;
      content?: string;
      contextBefore?: string;
      contextAfter?: string;
    }[]
  ) {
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
    const exclude = async (id: string) => {
      await t.mutation(api.connectors.adoptEnvNotion, auth);
      await t.mutation(api.connectors.setNotionConfig, { ...auth, excludePages: [{ id, name: "Private" }] });
    };
    return { t, jobId, ids, apply, statuses, exclude };
  }

  async function placement() {
    const t = withConvex();
    const id = await t.run((ctx) =>
      ctx.db.insert("insights", {
        origin: "manual",
        text: "Note",
        status: "suggested",
        createdAt: 1,
        notionPageId: "page-1",
        notionContent: "> Note",
      }),
    );
    const place = () => t.action(api.notion.placeInsight, { ...auth, insightId: id });
    const dismiss = () => t.mutation(api.insights.setStatus, { ...auth, id, status: "dismissed", reason: "duplicate" });
    const row = () => t.run((ctx) => ctx.db.get(id));
    return { place, dismiss, row };
  }

  const busy = (seconds: number) => new Response("Busy", { status: 429, headers: { "Retry-After": String(seconds) } });

  it("places a quote once when Place is pressed again after a client timeout", async () => {
    const { place, row } = await placement();
    vi.useFakeTimers();
    vi.mocked(fetch).mockResolvedValueOnce(read()).mockResolvedValueOnce(busy(30));
    const first = place();
    await vi.advanceTimersByTimeAsync(26_000);
    await expect(place()).rejects.toThrow(/already being placed/);
    expect(patches()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await first).toEqual({ url: "https://www.notion.so/page1#block1" });
    expect((await row())?.status).toBe("placed");
    await expect(place()).rejects.toThrow(/no longer suggested/);
    expect(patches()).toHaveLength(2);
    expect(patches()[1]).toEqual(patches()[0]);
  });

  it("stops a waiting placement when the insight is dismissed", async () => {
    const { place, dismiss, row } = await placement();
    vi.useFakeTimers();
    vi.mocked(fetch).mockResolvedValueOnce(read()).mockResolvedValueOnce(busy(30));
    const first = place();
    await vi.advanceTimersByTimeAsync(26_000);
    await dismiss();
    await Promise.all([expect(first).rejects.toThrow(/no longer active/), vi.advanceTimersByTimeAsync(4_000)]);
    expect(patches()).toHaveLength(1);
    expect(await row()).toMatchObject({ status: "dismissed", rejectReason: "duplicate" });
  });

  it("cannot retry or release a newer placement even while the insight is still suggested", async () => {
    const { place, row } = await placement();
    vi.useFakeTimers();
    vi.mocked(fetch)
      .mockResolvedValueOnce(read())
      .mockResolvedValueOnce(busy(150))
      .mockResolvedValueOnce(read())
      .mockResolvedValueOnce(busy(40));
    const first = place();
    await vi.advanceTimersByTimeAsync(125_000);
    const second = place();
    await Promise.all([expect(first).rejects.toThrow(/no longer active/), vi.advanceTimersByTimeAsync(25_000)]);
    expect(patches()).toHaveLength(2);
    await expect(place()).rejects.toThrow(/already being placed/);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await second).toEqual({ url: "https://www.notion.so/page1#block1" });
    expect(patches()).toHaveLength(3);
    expect((await row())?.status).toBe("placed");
  });

  it("renews a placement after a long wait and releases it when Notion refuses the retry", async () => {
    const { place, row } = await placement();
    vi.useFakeTimers();
    vi.mocked(fetch)
      .mockResolvedValueOnce(read())
      .mockResolvedValueOnce(busy(150))
      .mockResolvedValueOnce(busy(5))
      .mockResolvedValueOnce(refused());
    const first = place();
    await vi.advanceTimersByTimeAsync(150_000);
    expect(patches()).toHaveLength(2);
    await expect(place()).rejects.toThrow(/already being placed/);
    await Promise.all([expect(first).rejects.toThrow(/404/), vi.advanceTimersByTimeAsync(5_000)]);
    expect((await row())?.status).toBe("suggested");
    expect(await place()).toEqual({ url: "https://www.notion.so/page1#block1" });
    expect(patches()).toHaveLength(4);
  });

  it("keeps a dismissal made while a successful write was in flight", async () => {
    const { place, dismiss, row } = await placement();
    vi.mocked(fetch)
      .mockResolvedValueOnce(read())
      .mockImplementationOnce(async () => {
        await dismiss();
        return ok();
      });
    await expect(place()).rejects.toThrow(/check the page/i);
    expect(patches()).toHaveLength(1);
    expect(await row()).toMatchObject({ status: "dismissed", rejectReason: "duplicate" });
  });

  it("puts the edit back to be decided, and the next try writes it", async () => {
    const { apply, statuses } = await edits({ status: "pending" });
    vi.mocked(fetch).mockResolvedValueOnce(read()).mockResolvedValueOnce(refused());
    await expect(apply()).rejects.toThrow();
    expect(patches()).toHaveLength(1);
    expect(await statuses()).toEqual(["pending"]);
    expect(await apply()).toEqual({ url: "https://www.notion.so/page0#block1" });
    expect(await statuses()).toEqual(["executed"]);
  });

  it("returns a previously approved edit to review when the connection is missing", async () => {
    const { apply, statuses } = await edits({ status: "approved" });
    vi.stubEnv("NOTION_TOKEN", undefined);
    await expect(apply()).rejects.toThrow(/not connected/);
    expect(fetch).not.toHaveBeenCalled();
    expect(await statuses()).toEqual(["pending"]);
  });

  it("writes the text once when it is applied twice at the same moment", async () => {
    const { apply } = await edits({ status: "pending" });
    const results = await Promise.all([apply(), apply()]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(patches()).toHaveLength(1);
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

  it("holds the claim and retries only the rate-limited request after the requested delay", async () => {
    const { apply, statuses } = await edits({ status: "pending" });
    vi.useFakeTimers();
    vi.mocked(fetch)
      .mockResolvedValueOnce(read({ id: "last", ...paragraph("Last") }))
      .mockResolvedValueOnce(new Response("Busy", { status: 429, headers: { "Retry-After": "3" } }));
    const attempt = apply();
    await vi.advanceTimersByTimeAsync(2999);
    expect(patches()).toHaveLength(1);
    expect(await statuses()).toEqual(["approved"]);
    expect(await apply()).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(await attempt).toEqual({ url: "https://www.notion.so/page0#block1" });
    expect(patches()).toHaveLength(2);
    expect(patches()[1]).toEqual(patches()[0]);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(await statuses()).toEqual(["executed"]);
  });

  it("does not repeat or reopen an edit another attempt finished during a long wait", async () => {
    const { apply, statuses } = await edits({ status: "pending" });
    vi.useFakeTimers();
    vi.mocked(fetch)
      .mockResolvedValueOnce(read())
      .mockResolvedValueOnce(new Response("Busy", { status: 429, headers: { "Retry-After": "150" } }));
    const first = apply();
    await vi.advanceTimersByTimeAsync(125_000);
    expect(await apply()).toEqual({ url: "https://www.notion.so/page0#block1" });
    await vi.advanceTimersByTimeAsync(25_000);
    expect(await first).toBeNull();
    expect(patches()).toHaveLength(2);
    expect(await statuses()).toEqual(["executed"]);
  });

  it("keeps a delayed retry exclusive while its response is in flight", async () => {
    const { apply } = await edits({ status: "pending" });
    vi.useFakeTimers();
    let finish!: (response: Response) => void;
    const retry = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    vi.mocked(fetch)
      .mockResolvedValueOnce(read())
      .mockResolvedValueOnce(new Response("Busy", { status: 429, headers: { "Retry-After": "150" } }))
      .mockReturnValueOnce(retry);
    const first = apply();
    await vi.advanceTimersByTimeAsync(150_000);
    const second = await apply();
    finish(ok());
    expect(await first).toEqual({ url: "https://www.notion.so/page0#block1" });
    expect(second).toBeNull();
    expect(patches()).toHaveLength(2);
  });

  it("stops after four retries and releases the edit if Notion is still busy", async () => {
    const { apply, statuses } = await edits({ status: "pending" });
    vi.useFakeTimers();
    vi.mocked(fetch)
      .mockResolvedValueOnce(read())
      .mockImplementation(async () => new Response("Busy", { status: 429 }));
    const failure = expect(apply()).rejects.toThrow("429");
    await vi.runAllTimersAsync();
    await failure;
    expect(patches()).toHaveLength(5);
    expect(await statuses()).toEqual(["pending"]);
  });

  it.each(["connection", "server"])("does not replay a write after a %s error", async (failure) => {
    const { apply, statuses } = await edits({ status: "pending" });
    vi.mocked(fetch).mockResolvedValueOnce(read());
    if (failure === "connection") vi.mocked(fetch).mockRejectedValueOnce(new Error("Connection closed"));
    else vi.mocked(fetch).mockResolvedValueOnce(new Response("Server error", { status: 500 }));
    await expect(apply()).rejects.toThrow(/Connection closed|500/);
    expect(patches()).toHaveLength(1);
    expect(await statuses()).toEqual(["pending"]);
  });

  it("checks exclusions again for saved edits, including in a batch, and still writes the others", async () => {
    const { t, jobId, apply, statuses, exclude } = await edits({ status: "pending" }, { status: "pending" });
    await exclude("PAGE0");
    await expect(apply()).rejects.toThrow(/Private.*excluded/);
    expect(fetch).not.toHaveBeenCalled();
    await expect(t.action(api.notion.approveAllAndExecute, { ...auth, jobId })).rejects.toThrow(/1 of 2 not written/);
    expect(patches().map(([url]) => String(url))).toEqual(["https://api.notion.com/v1/blocks/page1/children"]);
    expect(await statuses()).toEqual(["pending", "executed"]);
    expect((await t.run((ctx) => ctx.db.get(jobId)))?.status).toBe("suggested");
  });

  it("blocks a saved edit even while writes fall back to the deployment token after disconnect", async () => {
    const { t, apply, exclude, statuses } = await edits({ status: "pending" }, { status: "pending" });
    await exclude("page-0");
    await t.mutation(internal.connectors.saveNotion, {
      name: "Notes",
      auth: "token",
      secret: { accessToken: "workspace-token" },
    });
    const [workspace] = await t.query(api.connectors.list, auth);
    await t.mutation(api.connectors.remove, { ...auth, id: workspace._id });
    await expect(apply()).rejects.toThrow(/Private.*excluded/);
    expect(fetch).not.toHaveBeenCalled();
    await apply(1);
    expect(patches()[0][1]?.headers).toMatchObject({ Authorization: "Bearer test-token" });
    expect(await statuses()).toEqual(["pending", "executed"]);
  });

  it("keeps a new exclusion in force while a rate-limited request waits", async () => {
    const { apply, statuses, exclude } = await edits({ status: "pending" });
    vi.useFakeTimers();
    vi.mocked(fetch)
      .mockResolvedValueOnce(read())
      .mockResolvedValueOnce(new Response("Busy", { status: 429 }));
    const failure = expect(apply()).rejects.toThrow(/excluded/);
    await vi.advanceTimersByTimeAsync(500);
    await exclude("page-0");
    await vi.runAllTimersAsync();
    await failure;
    expect(patches()).toHaveLength(1);
    expect(await statuses()).toEqual(["pending"]);
  });

  it("blocks direct inserts, insight placements and vocabulary exports to excluded destinations", async () => {
    const { t, ids, exclude, statuses } = await edits({ status: "pending" });
    await exclude("pa-ge0");
    const insightId = await t.run((ctx) =>
      ctx.db.insert("insights", {
        origin: "manual",
        text: "Note",
        status: "suggested",
        createdAt: 1,
        notionPageId: "PAGE0",
        notionContent: "Note",
      }),
    );
    await expect(
      t.action(api.notion.executeNotionInsert, {
        ...auth,
        suggestionId: ids[0],
        pageId: "page-0",
        content: "Text",
      }),
    ).rejects.toThrow(/excluded/);
    await expect(t.action(api.notion.placeInsight, { ...auth, insightId })).rejects.toThrow(/excluded/);
    await expect(t.action(api.notion.exportVocab, { ...auth, databaseId: "page0" })).rejects.toThrow(/excluded/);
    expect((await t.run((ctx) => ctx.db.get(insightId)))?.status).toBe("suggested");
    expect(await statuses()).toEqual(["pending"]);
    expect(fetch).not.toHaveBeenCalled();
    vi.mocked(fetch).mockResolvedValueOnce(read(paragraph("Still readable")));
    await expect(t.action(api.notion.fetchPageAsMarkdown, { ...auth, pageId: "page0" })).resolves.toContain(
      "Still readable",
    );
  });

  it("writes Markdown beside the nested bookmark and links to the new block on the original page", async () => {
    const { apply } = await edits({
      status: "pending",
      contextBefore: '## Reading\n<bookmark source="https://example.org/book" />',
      content: [
        "### Notes",
        "- [Read](https://example.org/report)",
        "  See [appendix](https://example.org/data).",
        "1. Compare $x$ with **costs** of $2 and $10.",
        "$$",
        "y = x^2",
        "$$",
        "[Source](https://example.org)",
      ].join("\n"),
    });
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        read(
          { id: "heading", ...heading("Reading") },
          { id: "other", type: "child_page", has_children: true },
          { id: "toggle", type: "toggle", has_children: true },
          { id: "end", ...paragraph("End") },
        ),
      )
      .mockResolvedValueOnce(
        read({ id: "link", ...bookmark("https://example.org/book") }, { id: "later", ...bullet("Next") }),
      )
      .mockResolvedValueOnce(read({ id: "link" }, { id: "added" }));
    expect(await apply()).toEqual({ url: "https://www.notion.so/page0#added" });
    expect(vi.mocked(fetch).mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      "/v1/blocks/page0/children",
      "/v1/blocks/toggle/children",
      "/v1/blocks/toggle/children",
    ]);
    expect(payload()).toMatchObject({
      after: "link",
      children: [
        { type: "heading_3" },
        {
          bulleted_list_item: {
            rich_text: [{ text: { content: "Read", link: { url: "https://example.org/report" } } }],
            children: [
              {
                paragraph: {
                  rich_text: [
                    { text: { content: "See " } },
                    { text: { content: "appendix", link: { url: "https://example.org/data" } } },
                    { text: { content: "." } },
                  ],
                },
              },
            ],
          },
        },
        {
          numbered_list_item: {
            rich_text: [
              { type: "text" },
              { equation: { expression: "x" } },
              { type: "text" },
              { annotations: { bold: true } },
              { text: { content: " of $2 and $10." } },
            ],
          },
        },
        { equation: { expression: "y = x^2" } },
        { bookmark: { url: "https://example.org" } },
      ],
    });
  });

  it("reads and writes the full destination of a Markdown link containing parentheses", async () => {
    const url = "https://en.wikipedia.org/wiki/Attention_(machine_learning)";
    const { apply, t, ids } = await edits({
      status: "pending",
      content: `[Source](${url})\n- See [paper](${url}) and [notes](${url}/notes).`,
    });
    const blocks = [
      { id: "papers", ...heading("Papers") },
      { id: "other", ...bookmark(`${url}/notes`) },
      { id: "paper", ...bookmark(url) },
      { id: "end", ...paragraph("Next") },
    ];
    vi.mocked(fetch)
      .mockResolvedValueOnce(read(...blocks.slice(0, 3)))
      .mockResolvedValueOnce(read(...blocks));
    const contextBefore = await t.action(api.notion.fetchPageAsMarkdown, { ...auth, pageId: "page-0" });
    await t.mutation(api.suggestions.updateContent, { ...auth, suggestionId: ids[0], contextBefore });
    await apply();
    expect(payload()).toMatchObject({
      after: "paper",
      children: [
        { bookmark: { url } },
        {
          bulleted_list_item: {
            rich_text: [
              { text: { content: "See " } },
              { text: { content: "paper", link: { url } } },
              { text: { content: " and " } },
              { text: { content: "notes", link: { url: `${url}/notes` } } },
              { text: { content: "." } },
            ],
          },
        },
      ],
    });
  });

  it("uses the database URL in Notion Markdown even when a paragraph repeats the title", async () => {
    const id = "01234567-89ab-cdef-0123-456789abcdef";
    const { apply } = await edits({
      status: "pending",
      contextBefore:
        '## Reading\n<database url="https://www.notion.so/0123456789ABCDEF0123456789ABCDEF?v=1" inline="true">Papers</database>',
    });
    vi.mocked(fetch).mockResolvedValueOnce(
      read(
        { id: "title", ...heading("Reading") },
        { id: "text", ...paragraph("Papers") },
        { id, type: "child_database", child_database: { title: "Papers" } },
        { id: "next", ...heading("Books") },
      ),
    );
    await apply();
    expect(payload().after).toBe(id);
  });

  it("places an edit after the child database named under a heading in a toggle", async () => {
    const { apply } = await edits({ status: "pending", contextBefore: "## Papers\n\n[Database]\n\n" });
    vi.mocked(fetch)
      .mockResolvedValueOnce(read({ id: "toggle", type: "toggle", has_children: true }))
      .mockResolvedValueOnce(
        read(
          { id: "title", ...heading("Papers") },
          { id: "papers", type: "child_database" },
          { id: "next", ...heading("Books") },
        ),
      );
    await apply();
    expect(patches()[0][0]).toBe("https://api.notion.com/v1/blocks/toggle/children");
    expect(payload().after).toBe("papers");
  });

  it.each([
    ["Last line of A\n---", "middle"],
    ["Last line of B\n---\n[Breadcrumb]", "b"],
  ])(
    "steps past an interior divider but keeps the closing divider below the edit for %s",
    async (contextBefore, id) => {
      const { apply } = await edits({ status: "pending", contextBefore });
      vi.mocked(fetch).mockResolvedValueOnce(
        read(
          { id: "a", ...paragraph("Last line of A") },
          { id: "middle", type: "divider" },
          { id: "b", ...paragraph("Last line of B") },
          { id: "closing", type: "divider" },
          { id: "trail", type: "breadcrumb" },
        ),
      );
      await apply();
      expect(payload().after).toBe(id);
    },
  );

  it("uses the last content block across pages of results when there is no context", async () => {
    const { apply } = await edits({ status: "pending" });
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        Response.json({ results: [{ id: "old", ...paragraph("Old") }], has_more: true, next_cursor: "more" }),
      )
      .mockResolvedValueOnce(
        read(
          { id: "last", ...paragraph(""), has_children: true },
          { id: "blank", ...paragraph("  ") },
          { id: "line", type: "divider" },
          { id: "contents", type: "table_of_contents" },
          { id: "trail", type: "breadcrumb" },
        ),
      );
    await apply();
    expect(payload().after).toBe("last");
    expect(vi.mocked(fetch).mock.calls[1][0]).toContain("start_cursor=more");
  });

  it("inserts above a closing divider even if the page has no other content", async () => {
    const { apply } = await edits({ status: "pending", contextBefore: "Gone\n---" });
    vi.mocked(fetch).mockResolvedValueOnce(read({ id: "line", type: "divider" }, { id: "trail", type: "breadcrumb" }));
    await apply();
    expect(payload()).toMatchObject({ position: { type: "start" }, children: [{ type: "paragraph" }] });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("honours context after a direct insert even when it names the first block", async () => {
    const { t, ids, statuses } = await edits({ status: "pending" });
    vi.mocked(fetch).mockResolvedValueOnce(
      read({ id: "first", ...heading("First") }, { id: "last", ...paragraph("Last") }),
    );
    await t.action(api.notion.executeNotionInsert, {
      ...auth,
      suggestionId: ids[0],
      pageId: "page-0",
      content: "Preface",
      contextAfter: "## First",
    });
    expect(payload().position).toEqual({ type: "start" });
    expect(await statuses()).toEqual(["executed"]);
  });
});

// Each example pairs a line of page Markdown with the block Notion returns.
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
  it.each([
    ["The __init__ method", "The init method"],
    ["Set $HOME and $PATH", "Set HOME and PATH"],
    ["Save <file> before closing", "Save before closing"],
    ["<placeholder>", "Example"],
  ])("prefers the literal page text in %s over a similar passage", (line, similar) => {
    const blocks = [paragraph(similar), paragraph(line), paragraph("Next")];
    expect(resolveAnchorIndex(blocks, line)).toBe(1);
    expect(resolveAnchorIndex(blocks, undefined, line)).toBe(0);
  });

  it("compares formatting on both sides and prefers a literal heading even if it has a link", () => {
    const text = "The __init__ method";
    const linked = { type: "heading_2", heading_2: { rich_text: [{ plain_text: text, href: "https://example.org" }] } };
    expect(resolveAnchorIndex([paragraph("The init method"), linked], `## ${text}`)).toBe(1);
    expect(resolveAnchorIndex([linked], "## <b>The</b> __init__ method")).toBe(0);
  });

  it("follows a database tag with no usable ID only next to its matching passage", () => {
    const blocks = [heading("Reading"), { type: "child_database" }, heading("Next")];
    const tag = '<database url="https://notion.so/notes">Papers</database>';
    expect(resolveAnchorIndex(blocks, `## Reading\n${tag}`)).toBe(1);
    expect(resolveAnchorIndex(blocks, tag)).toBeUndefined();
  });

  it("follows trailing markers only while they match the blocks after the passage", () => {
    const blocks = [heading("Papers"), { type: "child_database" }, { type: "divider" }, paragraph("Books")];
    expect(resolveAnchorIndex(blocks, "## Papers\n[Database]")).toBe(1);
    expect(resolveAnchorIndex(blocks, "## Papers\n[Database]\n---")).toBe(2);
    expect(resolveAnchorIndex(blocks, "## Papers\n---")).toBe(0);
    expect(resolveAnchorIndex(blocks, "[Database]\n---")).toBeUndefined();
  });

  it("uses the database to pick the right repeated heading even across a blank paragraph", () => {
    const blocks = [
      heading("Papers"),
      paragraph("Old list"),
      heading("Papers"),
      paragraph(""),
      { type: "child_database" },
    ];
    expect(resolveAnchorIndex(blocks, "## Papers\n\n[Database]")).toBe(4);
    expect(resolveAnchorIndex(blocks, "## Papers")).toBe(0);
  });

  it("matches link previews, escaped headings and tasks written in Notion Markdown", () => {
    const url = "https://example.org/a_b";
    const blocks = [paragraph("Article", url), heading("A [small] example"), bullet("Read it now")];
    expect(resolveAnchorIndex(blocks, `- See <link-preview url="https://example.org/other" source="${url}" />`)).toBe(
      0,
    );
    expect(resolveAnchorIndex(blocks, "### <b>A \\[small\\] example</b>")).toBe(1);
    expect(resolveAnchorIndex(blocks, "  - [x] **Read** it   now")).toBe(2);
    expect(resolveAnchorIndex(blocks, "2) Read it now")).toBe(2);
  });

  it("matches a block by its fragment and ignores unnamed and decorative lines", () => {
    const id = "01234567-89ab-cdef-0123-456789abcdef";
    const url = `https://example.org/page#${id.replace(/-/g, "")}`;
    const blocks = [paragraph("Start"), { type: "unsupported", id }, paragraph("End")];
    expect(resolveAnchorIndex(blocks, `<unknown url="${url}" alt="unsupported" />`)).toBe(1);
    expect(resolveAnchorIndex(blocks, `Start\n<p />\n---\n<unknown url="${url}" alt="breadcrumb" />`)).toBe(0);
    expect(anchorNeedle("<empty-block />")).toBe("");
  });

  it("uses nearby lines to distinguish repeated links and falls back to the following passage", () => {
    const url = "https://example.org/one";
    const blocks = [heading("First"), bookmark(url), heading("Second"), bookmark(url), paragraph("Last")];
    expect(resolveAnchorIndex(blocks, `## Second\n<bookmark source="${url}" />`)).toBe(3);
    expect(resolveAnchorIndex(blocks, "Missing", "## Second")).toBe(1);
    expect(resolveAnchorIndex(blocks, undefined, "## First")).toBe(-1);
  });

  it("matches the words after a bare URL at the start of a list item", () => {
    const url = "https://example.org/a";
    const blocks = [heading("Papers"), bullet(`${url} first draft`), bullet(`${url} great paper`), paragraph("Next")];
    expect(resolveAnchorIndex(blocks, `## Papers\n- ${url} great paper`)).toBe(2);
    expect(resolveAnchorIndex(blocks, `- ${url} **great** paper`)).toBe(2);
    expect(resolveAnchorIndex(blocks, undefined, `- ${url} great paper`)).toBe(1);
  });

  it("distinguishes similar URLs and matches emphasis split between text runs", () => {
    const url = "https://example.org/part_1";
    const blocks = [
      bookmark(`${url}0`),
      paragraph("Part one", url),
      {
        type: "paragraph",
        paragraph: { rich_text: [{ plain_text: "A " }, { plain_text: "short" }, { plain_text: " note" }] },
      },
    ];
    expect(resolveAnchorIndex(blocks, `[Part](${url})`)).toBe(1);
    expect(resolveAnchorIndex(blocks, "A _short_ note")).toBe(2);
  });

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

  it("prefers the last matching line before the edit", () => {
    const ctx = "Leanstral\n[Link](https://mistral.ai/news/leanstral)";
    expect(resolveAnchorIndex(realPage, ctx)).toBe(5);
  });
});
