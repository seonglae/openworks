import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import { auth, withConvex } from "./harness.setup";

const site = "https://journal.test/";
const story = (index: number, url = site + "page") => ({
  index,
  url,
  title: "Story " + index,
  category: "News",
  summary: "Some facts.",
  keywords: [],
});
const picture = (w = 680, h = 320, type = "image/gif") =>
  new Response(Uint8Array.of(71, 73, 70, 56, 57, 97, w, w >> 8, h, h >> 8), { headers: { "Content-Type": type } });
const fetchMock = vi.fn<(url: string, options: RequestInit) => Promise<Response>>();
const requests = () => fetchMock.mock.calls.map((call) => call[0]);
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetchMock.mockReset().mockRejectedValue(new Error("No response")));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function setup(type: "article" | "newsletter" | "paper" = "newsletter") {
  const t = withConvex();
  const jobId = await t.mutation(api.jobs.create, { ...auth, type, url: "", title: "Today" });
  const job = { jobId, ...auth };
  await t.mutation(api.jobs.setTldr, { ...job, tldr: ["One", "Two", "Three"] });
  return {
    t,
    job,
    jobId,
    summaries: () => t.query(api.summaries.listByJob, job),
    card: async () => (await t.query(api.feed.list, auth)).items[0],
    settle: () => t.finishAllScheduledFunctions(vi.runAllTimers),
  };
}

it.each(["article", "newsletter"] as const)(
  "shows only checked %s pictures, with the short caption on Feed and the full one in detail",
  async (type) => {
    const { t, job, card, summaries, settle } = await setup(type);
    const caption = "One peak — at noon. " + "The second peak is much smaller. ".repeat(7);
    const figures = ["missing", "first plot?w=500", "bad", "fourth"].map((name) => ({
      url: site + name,
      caption,
      width: 10,
    }));
    await t.mutation(api.summaries.addBatch, {
      ...job,
      summaries: [{ ...story(0), figures, insight: "  Time — noon  " }],
    });
    expect((await card()).figure).toBeUndefined();
    expect((await summaries())[0]).not.toHaveProperty("figures");
    expect((await summaries())[0]).not.toHaveProperty("figureCandidates");
    fetchMock.mockImplementation(async (url) => {
      if (url.endsWith("missing")) throw Error();
      if (url.endsWith("bad")) return picture(30, 20);
      if (url.endsWith("page"))
        return new Response('<img src="/first plot?w=800"><img src="/another"><img src="/last">');
      return picture();
    });
    await settle();
    expect(requests()).toEqual(["missing", "first%20plot?w=500", "bad", "page", "another"].map((path) => site + path));
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: "manual", headers: { Range: "bytes=0-131071" } });
    const row = await card();
    expect(row).toMatchObject({
      figure: { url: site + "first%20plot?w=500", width: 680, height: 320 },
      insight: "Time: noon",
    });
    expect(row.card?.find((b) => b.type === "figure")).toMatchObject(row.figure!);
    expect(row.card?.find((b) => b.type === "roles")?.items.at(-1)?.text).toBe("Time: noon");
    expect(row.figure!.caption!.length).toBeLessThanOrEqual(130);
    expect(row.figure!.caption).toMatch(/smaller\.$/);
    const [result] = await summaries();
    expect(result.figures).toHaveLength(2);
    expect(result.figures![0].caption).toBe(caption.trim().replace(" —", ":"));
    expect(result.figures![1].url).toBe(site + "another");
  },
);

it("uses actual headers, rejects oversized downloads and invalid dimensions, and only then tries the preview", async () => {
  const { t, job, summaries, settle } = await setup("article");
  const broken = ["small", "short", "tall", "wide", "svg", "html", "large", "invalid"];
  fetchMock.mockImplementation(async (url) => {
    const path = url.slice(site.length);
    if (path === "page")
      return new Response(
        '<meta property="og:image" content="/fallback">' +
          broken
            .concat("ninth")
            .map((src) => '<img src="' + src + '">')
            .join(""),
      );
    if (path === "second")
      return new Response('<img src="left"><img src="right"><meta property="og:image" content="/unused">');
    if (path === "small") return picture(319, 180);
    if (path === "short") return picture(400, 159);
    if (path === "tall") return picture(359, 1200);
    if (path === "wide") return picture(801, 160);
    if (path === "svg") return picture(680, 300, "image/svg+xml");
    if (path === "html") return picture(680, 300, "text/html");
    if (path === "large") {
      const res = picture();
      res.headers.set("Content-Range", "bytes 0-131071/9000000");
      return res;
    }
    if (path === "invalid") return new Response("<html>", { headers: { "Content-Type": "image/png" } });
    return path === "left" ? picture(360, 1200) : picture(800, 160, "application/octet-stream");
  });
  await t.mutation(api.summaries.addBatch, { ...job, summaries: [story(0), story(1, site + "second")] });
  await settle();
  expect((await summaries()).map((s) => s.figures?.map((f) => f.url))).toEqual([
    [site + "fallback"],
    [site + "left", site + "right"],
  ]);
  expect(requests()).not.toContain(site + "ninth");
  expect(requests()).not.toContain(site + "unused");
});

it("follows relative redirects, cancels an unbounded response and isolates unavailable stories in a long issue", async () => {
  const { t, job, summaries, settle } = await setup();
  const cancel = vi.fn();
  fetchMock.mockImplementation(async (url) => {
    if (url.endsWith("page")) return new Response(null, { status: 302, headers: { Location: "docs/index" } });
    if (url.endsWith("index"))
      return new Response('<figure><img src="pic"><figcaption>Numbers — 5–8.</figcaption></figure>');
    if (url.endsWith("redirect"))
      return new Response(null, { status: 302, headers: { Location: "http://127.0.0.1/a" } });
    if (!url.endsWith("pic")) throw Error("Unavailable");
    const bytes = new Uint8Array(131072);
    bytes.set(new Uint8Array(await picture().arrayBuffer()));
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(bytes);
        },
        cancel,
      }),
      { headers: { "Content-Type": "image/gif" } },
    );
  });
  const urls = [
    "",
    site + "timeout",
    "file:///private",
    "https://name@journal.test/",
    site + "a.pdf",
    site + "redirect",
    site + "page",
  ];
  await t.mutation(api.summaries.addBatch, { ...job, summaries: urls.map((url, i) => story(i, url)) });
  await settle();
  expect(cancel).toHaveBeenCalledOnce();
  const rows = await summaries();
  expect(rows.slice(0, -1).every((row) => row.figures?.length === 0 && row.figuresCheckedAt !== undefined)).toBe(true);
  expect(rows.at(-1)!.figures).toMatchObject([{ url: site + "docs/pic", caption: "Numbers: 5-8." }]);
  expect(requests().sort()).toEqual(
    ["docs/index", "docs/pic", "page", "redirect", "timeout"].map((path) => site + path),
  );
});

it("keeps a copy of a signed image only for the life of its story", async () => {
  const { t, job, summaries, settle } = await setup();
  const signed = site + "chart?Expires=12345";
  await t.mutation(api.summaries.addBatch, { ...job, summaries: [{ ...story(0, ""), figures: [{ url: signed }] }] });
  fetchMock.mockImplementation(async () => picture());
  await settle();
  const stored = () => t.run((ctx) => ctx.db.system.query("_storage").collect());
  expect(await stored()).toHaveLength(1);
  const [row] = await summaries();
  expect(row.figures![0].url).not.toContain("Expires");
  // A duplicate delivery must leave the copy referenced by this story intact.
  await t.mutation(internal.figures.saveStories, {
    jobId: job.jobId,
    results: [{ summaryId: row._id, figures: row.figures!, copies: [(await stored())[0]._id] }],
  });
  expect(await stored()).toHaveLength(1);
  await t.mutation(api.jobs.retry, job);
  expect(await stored()).toHaveLength(0);
});

it("recomputes the preview in reading order after late batches, a deletion and a retry", async () => {
  const { t, job, jobId, summaries, settle, card } = await setup();
  fetchMock.mockImplementation(async () => picture());
  const add = async (index: number, insight: string, caption?: string) => {
    await t.mutation(api.summaries.addBatch, {
      ...job,
      summaries: [{ ...story(index, ""), figures: [{ url: site + index, caption }], insight }],
    });
    await settle();
  };
  await add(3, "Later", "Third");
  await add(1, "Start");
  expect(await card()).toMatchObject({ figure: { caption: "Third" }, insight: "Later" });
  await add(2, " ", "Second");
  expect(await card()).toMatchObject({ figure: { caption: "Second" }, insight: "Start" });
  const rows = await summaries();
  for (const row of rows.slice(1)) await t.mutation(api.summaries.remove, { ...auth, summaryId: row._id });
  expect(await card()).toMatchObject({ figure: { caption: "Story 1" } });
  const results = [{ summaryId: rows[0]._id, figures: [{ url: site + "late" }] }];
  await t.mutation(internal.figures.saveStories, { jobId, results });
  expect((await card()).figure?.url).toBe(site + "1");
  await t.mutation(api.jobs.retry, job);
  await t.mutation(internal.figures.saveStories, { jobId, results });
  const fresh = await t.run((ctx) => ctx.db.get(jobId));
  expect(fresh?.figure).toBeUndefined();
  expect(fresh?.insight).toBeUndefined();
  expect(requests()).toHaveLength(3);
});

it("can retry an unavailable picture without a source page and keeps its unverified URL out of the item", async () => {
  const { t, job, summaries, settle } = await setup("article");
  const url = site + "chart.png";
  await t.mutation(api.summaries.addBatch, {
    ...job,
    summaries: [{ ...story(0, ""), figures: [{ url, caption: "Two peaks" }] }],
  });
  await settle();
  const [first] = await summaries();
  expect(first.figures).toEqual([]);
  expect(first).not.toHaveProperty("figureCandidates");
  fetchMock.mockImplementation(async () => picture());
  await t.mutation(internal.figures.recheck, { jobId: job.jobId });
  await settle();
  expect((await summaries())[0].figures).toMatchObject([{ url, caption: "Two peaks" }]);
});

it("looks again only at missing pictures unless asked to refresh the whole issue", async () => {
  const { t, job, jobId, settle, summaries } = await setup();
  let offline = true;
  fetchMock.mockImplementation(async (url) => {
    if (url.endsWith("lost") && offline) throw Error();
    return url.endsWith("photo") ? picture() : new Response('<img src="photo">');
  });
  await t.mutation(api.summaries.addBatch, { ...job, summaries: [story(0), story(1, site + "lost")] });
  await settle();
  offline = false;
  for (const all of [false, true]) {
    fetchMock.mockClear();
    await t.mutation(internal.figures.recheck, { jobId, all });
    await settle();
    expect(requests()).toHaveLength(all ? 4 : 2);
    expect((await summaries()).every((row) => row.figures?.length === 1)).toBe(true);
  }
});

it("takes only a static thumbnail for a linked clip and a picture inside the repository article", async () => {
  const { t, job, settle, summaries } = await setup();
  const git = "https://github.com/example/garden";
  const still = "https://i.ytimg.com/vi/id_3/hqdefault.jpg";
  fetchMock.mockImplementation(async (url) =>
    url === git
      ? new Response(
          '<meta property="og:image" content="/repo"><img src="/author"><article class="markdown-body"><a href="/docs"><img src="/guide.png"></a></article>',
        )
      : picture(),
  );
  await t.mutation(api.summaries.addBatch, { ...job, summaries: [story(0, "https://youtu.be/id_3"), story(1, git)] });
  await settle();
  expect(requests().sort()).toEqual([still, git, "https://github.com/guide.png"].sort());
  expect((await summaries()).map((s) => s.figures?.[0]?.url)).toEqual([still, "https://github.com/guide.png"]);
});

it("keeps a takeaway while checking pictures and when no page is available", async () => {
  const { t, job, card, settle } = await setup("article");
  await t.mutation(api.summaries.addBatch, { ...job, summaries: [{ ...story(0), insight: "Check early." }] });
  expect((await card()).insight).toBe("Check early.");
  await settle();
  expect((await card()).insight).toBe("Check early.");
  expect((await card()).figure).toBeUndefined();
});

it("looks up the HTML of a linked paper without putting paper jobs in the story queue", async () => {
  const { t, job, settle, summaries } = await setup();
  const url = "https://arxiv.org/pdf/2501.11111.pdf";
  fetchMock.mockImplementation(async (address) =>
    address.endsWith("fig")
      ? picture()
      : new Response('<figure class="ltx_figure"><img src="fig"><figcaption>Diagram</figcaption></figure>'),
  );
  await t.mutation(api.summaries.addBatch, { ...job, summaries: [story(0, url)] });
  await settle();
  expect(requests()).toEqual(["https://arxiv.org/html/2501.11111", "https://arxiv.org/html/fig"]);
  expect((await summaries())[0].figures?.[0].caption).toBe("Diagram");
  const paper = await setup("paper");
  await paper.t.mutation(api.summaries.addBatch, { ...paper.job, summaries: [story(0, url)] });
  expect(await paper.t.query(internal.figures.stories, { jobId: paper.jobId })).toEqual([]);
  const tasks = await paper.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  expect(tasks.map((task) => task.name)).toEqual(["figures:fetchOne"]);
});

it("replaces a paper's equation with its first usable arXiv image, in source order", async () => {
  const { t, job, settle, card, summaries } = await setup("paper");
  const url = "https://www.alphaxiv.org/abs/2501.12345v2";
  fetchMock.mockImplementation(async (address) => {
    if (address.endsWith("12345v2"))
      return new Response(
        '<img src="banner"><figure class="ltx_figure"><svg><image href="x"/></svg></figure>' +
          '<figure class="ltx_figure"><img src="small"></figure>' +
          '<figure class="ltx_figure"><img src="first"></figure>' +
          '<figure class="ltx_figure"><img src="second"><figcaption>Other</figcaption></figure>',
      );
    return address.endsWith("small") ? picture(40, 40) : picture();
  });
  await t.mutation(api.summaries.addBatch, {
    ...job,
    summaries: [{ ...story(0, url), summary: "The cost is \\(x = a+b\\).", figures: [{ url: site + "ignored" }] }],
  });
  expect((await card()).card?.[1]).toMatchObject({
    type: "formula",
    tex: "x = a+b",
    note: "The cost is \\(x = a+b\\).",
  });
  await settle();
  expect(requests()).toEqual(["2501.12345v2", "small", "first"].map((name) => "https://arxiv.org/html/" + name));
  const row = await card();
  expect(row.formula).toBeUndefined();
  expect(row.card?.[1]).toMatchObject({ type: "figure", url: "https://arxiv.org/html/first", width: 680, height: 320 });
  expect((await summaries())[0].figures).toHaveLength(1);
});

it("uses a paper page's verified preview and checks again only on request", async () => {
  const { t, job, jobId, settle, card } = await setup("paper");
  await t.mutation(api.jobs.setUrl, { ...job, url: site + "start" });
  await t.mutation(api.summaries.addBatch, { ...job, summaries: [story(0, "")] });
  fetchMock.mockImplementation(async (url) => {
    if (url.endsWith("start"))
      return new Response(
        '<meta name="twitter:image" content="/second"><meta content="og.png" property="og:image"><img src="other">',
      );
    return new Response(null, { status: 302, headers: { Location: "http://127.0.0.1/plot" } });
  });
  await settle();
  expect(requests()).toEqual([site + "start", site + "og.png"]);
  expect((await card()).figure).toBeUndefined();
  fetchMock.mockImplementation(async (url) =>
    url.endsWith("start") ? new Response('<meta name="twitter:image" content="preview">') : picture(),
  );
  await t.mutation(internal.figures.recheck, { jobId });
  await settle();
  expect((await card()).figure).toMatchObject({ url: site + "preview" });
  expect(requests()).toHaveLength(4);
});

it("keeps the current summary's formula after a late result, an earlier index, and a rescore", async () => {
  const { t, job, jobId, settle, card, summaries } = await setup("paper");
  const add = (index: number) =>
    t.mutation(api.summaries.addBatch, {
      ...job,
      summaries: [{ ...story(index, site + "paper.pdf"), summary: "Loss \\[y = " + index + "\\] falls." }],
    });
  await add(3);
  await settle();
  const [old] = await summaries();
  await add(1);
  await settle();
  const [head] = await summaries();
  await t.mutation(api.summaries.patchScores, { ...auth, summaryId: head._id, reasoning: "Updated" });
  expect((await card()).formula).toBe("y = 1");
  await t.mutation(api.summaries.remove, { ...auth, summaryId: head._id });
  expect((await card()).formula).toBe("y = 3");
  await t.mutation(api.jobs.retry, job);
  await t.mutation(internal.figures.saveStories, {
    jobId,
    paper: true,
    results: [{ summaryId: old._id, figures: [{ url: site + "late" }] }],
  });
  const fresh = await t.run((ctx) => ctx.db.get(jobId));
  expect(fresh?.figure).toBeUndefined();
  expect(fresh?.cardFormula).toBeUndefined();
  expect(fetchMock).not.toHaveBeenCalled();
});

it("keeps the formula explanation in step with a link corrected after summarizing", async () => {
  const { t, job, settle, summaries, card } = await setup("paper");
  await t.mutation(api.summaries.addBatch, {
    ...job,
    summaries: [{ ...story(0, ""), summary: "The [model](https://journal.test/old) costs $x = a+b$." }],
  });
  await settle();
  const [head] = await summaries();
  const summary = "The model costs $x = a+b$.";
  await t.mutation(api.summaries.patchLinks, { ...auth, summaryId: head._id, summary });
  expect((await card()).formulaNote).toBe(summary);
});

it("checks older open papers in bounded batches, including papers with no archive flag", async () => {
  const t = withConvex();
  await t.run(async (ctx) => {
    for (const [i, archived] of [undefined, false, true].entries()) {
      const jobId = await ctx.db.insert("jobs", {
        type: "paper",
        url: "",
        createdAt: i,
        status: "done",
        archived,
        tldr: ["Line"],
      });
      await ctx.db.insert("summaries", { ...story(0, site + i), jobId, summary: "$$a=b$$" });
    }
  });
  for (const count of [1, 1, 0]) {
    expect(await t.action(internal.figures.backfill, { limit: 1 })).toBe(count);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  }
  expect(requests()).toEqual([site + 1, site + 0]);
  expect((await t.query(api.feed.list, auth)).items.map((row) => row.formula)).toEqual(["a=b", "a=b"]);
});

it("backfills only unchecked, open stories newest first across pages", async () => {
  const t = withConvex();
  const ids = await t.run(async (ctx) => {
    const insert = async (
      createdAt: number,
      type: "newsletter" | "article" | "paper",
      archived?: boolean,
      checked?: number,
    ) => {
      const jobId = await ctx.db.insert("jobs", { createdAt, type, archived, status: "done", url: "" });
      await ctx.db.insert("summaries", { jobId, ...story(0), figuresCheckedAt: checked });
      return jobId;
    };
    await insert(200, "paper");
    await insert(150, "article", true);
    await insert(130, "newsletter", false, 1);
    for (let i = 0; i < 54; i++)
      await ctx.db.insert("jobs", { type: "newsletter", status: "pending", url: "", createdAt: 20 + i });
    await insert(1, "article");
    return [await insert(100, "article", false), await insert(2, "newsletter")];
  });
  expect(await t.action(internal.figures.backfillStories, { limit: 0 })).toBe(0);
  expect(await t.action(internal.figures.backfillStories, { limit: 2 })).toBe(2);
  const tasks = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  expect(tasks.map((f) => [f.args, f.scheduledTime])).toEqual(
    ids.map((jobId, i) => [[{ jobId }], Date.now() + i * 700]),
  );
  expect(fetchMock).not.toHaveBeenCalled();
});
