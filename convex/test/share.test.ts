import type { CaptureKind } from "@openworks/domain";
import type { FunctionArgs } from "convex/server";
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { captureJobContent } from "../../scripts/content-input.mts";
import { api, internal } from "../_generated/api";
import { auth, withConvex } from "./harness.setup";

let t: ReturnType<typeof withConvex>;

beforeEach(() => {
  t = withConvex();
  vi.stubEnv("SCREENSHOT_INGEST_SECRET", "phone-token");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const post = (path: string, body: string, headers: Record<string, string> = {}) =>
  t.fetch(path, {
    method: "POST",
    body,
    headers: {
      Authorization: "Bearer phone-token",
      "Content-Type": path === "/share" ? "application/json" : "image/png",
      ...headers,
    },
  });
const share = (input: unknown, id?: string) => post("/share", JSON.stringify(input), id ? { "X-Share-Id": id } : {});
const image = (kind: string, id = "photo", bytes = "contents") =>
  post("/screenshot", bytes, { "X-Openworks-Kind": kind, "X-Screenshot-Id": id });
const jobs = () => t.run((ctx) => ctx.db.query("jobs").collect());
const insights = () => t.run((ctx) => ctx.db.query("insights").collect());
const files = () => t.run((ctx) => ctx.db.system.query("_storage").collect());

async function expectEmpty() {
  expect(await jobs()).toEqual([]);
  expect(await insights()).toEqual([]);
  expect(await files()).toEqual([]);
}

describe.each(["/share", "/screenshot"])("%s", (path) => {
  it("checks the ingest token before reading the body", async () => {
    for (const Authorization of ["", "phone-token", "Bearer different"]) {
      expect((await post(path, "bad input", { Authorization })).status).toBe(401);
    }
    await expectEmpty();
  });

  it.each(["SCREENSHOT_INGEST_SECRET", "OPENWORKS_SERVICE_KEY"])("stays closed without %s", async (key) => {
    vi.stubEnv(key, "");
    expect((await post(path, "bad input")).status).toBe(503);
    await expectEmpty();
  });
});

it.each([
  ["article", "https://example.org/post", "Read this"],
  ["newsletter", "https://example.org/issue", "This week"],
  ["paper", "https://arxiv.org/abs/2301.12345v2", "A long caption. ".repeat(20).trim()],
  ["paper", "https://example.org/paper", "See the results"],
  ["screenshot", "https://example.org/story", "Read this"],
])("uses the %s link at %s as the worker's source and saves the caption separately", async (type, page, caption) => {
  const url = page + "?id=a%20b&igsh=abc&utm_source=app#page=4";
  const clean = page + "?id=a%20b#page=4";
  const response = await share({ url, type, content: `  ${caption} ${url}  `, status: "done", emailId: "untrusted" });
  expect(response.status).toBe(200);
  const { jobId } = await response.json();
  const list = await t.query(api.jobs.list, {
    ...auth,
    type: type === "screenshot" ? "article" : type,
    paginationOpts: { numItems: 10, cursor: null },
  });
  expect(list.page).toMatchObject([{ _id: jobId, hasShareCaption: true }]);
  expect(list.page[0]).not.toHaveProperty("shareCaption");
  const detail = await t.query(api.jobs.getById, { ...auth, jobId });
  expect(detail?.shareCaption).toBe(`${caption} ${clean}`);
  expect(await insights()).toEqual([]);
  const job = (await t.mutation(api.jobs.claimJob, { ...auth, jobId }))!;
  expect(job.content).toBeUndefined();
  expect(job.emailId).toBeUndefined();
  expect(captureJobContent(job)).toMatchObject([
    {
      completeness: "reference-only",
      source: type === "paper" ? { kind: "paper", reference: clean } : { kind: "link", url: clean },
    },
  ]);
  expect(job).toMatchObject({
    _id: jobId,
    url: clean,
    type: type === "screenshot" ? "article" : type,
    shareCaption: `${caption} ${clean}`,
    status: "pending",
    archived: false,
  });
});

it("recognizes a shared link across tracking tags and keeps different search terms", async () => {
  const send = (query: string) => share({ type: "article", url: "https://example.org/?" + query });
  const [a, b] = await Promise.all([send("s=one&fbclid=a"), send("ref=x&s=one")]);
  expect(await a.json()).toEqual(await b.json());
  await send("s=two");
  expect((await jobs()).map((j) => j.url)).toEqual(["https://example.org/?s=one", "https://example.org/?s=two"]);
});

it("keeps a different reading list or caption for the same link", async () => {
  const url = "https://example.org/story";
  await share({ type: "newsletter", url }, "issue");
  await share({ type: "article", url }, "story");
  const input = { type: "article", url, content: "Excerpt" };
  const first = await share(input, "excerpt");
  const repeat = await share(input, "repeat");
  expect(await repeat.json()).toEqual(await first.json());
  await share({ ...input, content: "Another note" }, "another");
  const rows = await jobs();
  expect(rows).toMatchObject([
    { type: "newsletter" },
    { type: "article" },
    { type: "article", shareCaption: "Excerpt" },
    { type: "article", shareCaption: "Another note" },
  ]);
  expect(rows[0].emailId).toBeUndefined();
});

it("reuses a matching link that is active without an archive flag", async () => {
  const url = "https://example.org/story";
  const jobId = await t.run((ctx) => ctx.db.insert("jobs", { type: "article", url, status: "done", createdAt: 1 }));
  expect(await (await share({ type: "article", url }, "link")).json()).toEqual({ jobId });
  expect((await t.query(api.flow.counts, { ...auth, kind: "article" })).total).toBe(1);
});

it.each(["archived", "failed"])("queues a fresh share when the matching link is %s", async (state) => {
  const input = { type: "article", url: "https://example.org/story", content: "Look at the chart" };
  await share(input, "first");
  const [original] = await jobs();
  const args = { ...auth, jobId: original._id };
  if (state === "archived") await t.mutation(api.jobs.archive, args);
  else await t.mutation(api.jobs.updateStatus, { ...args, status: "error", error: "Page unavailable" });

  const { jobId } = await (await share(input, "second")).json();
  expect(jobId).not.toBe(original._id);
  expect(await (await share(input, "third")).json()).toEqual({ jobId });
  expect(await jobs()).toMatchObject([
    state === "archived" ? { archived: true } : { status: "error", error: "Page unavailable" },
    { _id: jobId, archived: false, status: "pending", shareCaption: input.content },
  ]);
  expect(await t.mutation(api.jobs.claimJob, { ...auth, jobId })).toMatchObject({ _id: jobId });
});

it("leaves an archived feed article in the archive when its link is shared", async () => {
  const url = "https://example.org/feed-story";
  await t.mutation(internal.feeds.ingestItem, { link: url, title: "News", source: "Daily" });
  const [article] = await jobs();
  await t.mutation(api.jobs.archive, { ...auth, jobId: article._id });
  const { jobId } = await (await share({ type: "article", url })).json();
  expect(await jobs()).toMatchObject([
    { _id: article._id, archived: true, source: "Daily" },
    { _id: jobId, archived: false, status: "pending", url },
  ]);
});

it("does not reuse a pasted article for a shared link to the same page", async () => {
  const url = "https://example.org/post";
  const input = { type: "article" as const, url, content: "Read this " + url };
  const pasted = await t.mutation(api.jobs.create, { ...auth, ...input });
  await share({ type: "article", url });
  await share(input);
  const rows = await jobs();
  expect(rows).toHaveLength(3);
  expect(rows[0]).toMatchObject({ _id: pasted, content: input.content });
  expect(rows[1].shareCaption).toBeUndefined();
  expect(rows[2].shareCaption).toBe(input.content);
});

it.each(["article", "paper", "newsletter"])(
  "uses the full text of a %s without a link and deduplicates only retries",
  async (type) => {
    const text = "The examples on example.com are useful.";
    const input = { content: `  ${text}  `, type, url: "" };
    const first = await share(input, "first");
    const retry = await share(input, "first");
    expect(await retry.json()).toEqual(await first.json());
    await share(input, "second");
    const rows = await jobs();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ url: "", content: text, type });
    expect(rows[0].shareCaption).toBeUndefined();
    expect(rows[0].emailId).toBeUndefined();
    expect(captureJobContent(rows[0])).toMatchObject([{ completeness: "text-available", text }]);
  },
);

it("saves a caption and its attached link together when the sheet sends an insight", async () => {
  const url = "https://example.org/post";
  const result = await share({ type: "insight", url, content: "See the chart" }, "caption");
  expect(await result.json()).toEqual({ added: 1 });
  expect(await insights()).toMatchObject([{ text: `See the chart\n${url}` }]);
  expect(await jobs()).toEqual([]);
});

it("splits insight paragraphs and keeps a link once even if the caption includes it", async () => {
  const url = "https://example.org/p?utm_medium=app";
  const input = { type: "insight", content: "One\n\nTwo " + url, url };
  for (let i = 0; i < 2; i++) {
    expect(await (await share(input, "note")).json()).toEqual({ added: 2 });
  }
  await share({ type: "insight", url: "https://example.org/quote" });
  const notes = await insights();
  expect(notes.map((note) => note.text)).toEqual(["One", "Two https://example.org/p", "https://example.org/quote"]);
  expect(notes.every((note) => note.status === "new" && note.origin === "manual")).toBe(true);
  expect(await jobs()).toEqual([]);
});

it("counts shared text and image insights as personal entries once, even on retry", async () => {
  const text = "We compared prices on Booking.com before leaving.";
  for (let i = 0; i < 2; i++) {
    await share({ type: "insight", content: text, url: "" }, "selection");
    await image("insight");
  }
  expect((await insights()).map((note) => note.text)).toEqual([text, ""]);
  expect(await t.query(api.flow.counts, { ...auth, kind: "insight", personal: true })).toMatchObject({
    total: 2,
    counts: { new: 2 },
  });
  expect(await t.action(internal.flow.initializeCounts, {})).toBe(0);
});

it("rejects broken shares and non-web addresses without enqueuing anything", async () => {
  expect((await post("/share", "{")).status).toBe(400);
  for (const input of [
    null,
    [],
    1,
    { content: "note" },
    { type: "insight", content: " \n " },
    { type: "pr-fix", content: "note" },
    { type: "paper", url: 42 },
    { type: "article", content: {} },
    ...["file:///tmp/local", "javascript:void(0)", "missing", "https://id:pass@example.org/"].map((url) => ({
      type: "article",
      url,
      content: "caption",
    })),
  ]) {
    expect((await share(input)).status).toBe(400);
  }
  await expectEmpty();
});

it.each(["paper", "newsletter", "article", "screenshot"])("keeps the first image sent as %s", async (kind) => {
  vi.useFakeTimers();
  const first = await image(kind);
  const retry = await image(kind, "photo", "changed");
  const [job] = await jobs();
  expect(await first.json()).toEqual({ jobId: job._id });
  expect(await retry.json()).toEqual({ jobId: job._id });
  const review = kind === "screenshot";
  expect(job).toMatchObject({ type: review ? "article" : kind, status: review ? "awaiting" : "pending", url: "" });
  expect(await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).toHaveLength(review ? 1 : 0);
  if (kind === "newsletter") expect(job.emailId).toBeUndefined();
  expect(await files()).toMatchObject([{ _id: job.imageId }]);
  const stored = await t.run(async (ctx) => {
    const blob = await ctx.storage.get(job.imageId!);
    return { type: blob?.type, body: await blob?.text() };
  });
  expect(stored).toEqual({ type: "image/png", body: "contents" });
});

it("keeps the original queue or review state when a phone retries with a different type", async () => {
  vi.useFakeTimers();
  const first = await (await image("screenshot")).json();
  for (const kind of ["paper", "insight"]) expect(await (await image(kind)).json()).toEqual(first);
  expect(await t.query(api.jobs.getAllPending, auth)).toEqual([]);
  expect(await insights()).toEqual([]);
  expect(await t.query(api.jobs.awaiting, auth)).toMatchObject([{ _id: first.jobId }]);

  const direct = await (await image("newsletter", "issue")).json();
  expect(await (await image("screenshot", "issue")).json()).toEqual(direct);
  expect(await t.query(api.jobs.getAllPending, auth)).toMatchObject([{ _id: direct.jobId, type: "newsletter" }]);
  expect(await files()).toHaveLength(2);
  expect(await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).toHaveLength(1);
});

it("keeps a batch of ten images separate and recognizes the same ID across types", async () => {
  for (let n = 0; n < 10; n++) await image("paper", String(n));
  const rows = await jobs();
  expect(rows).toHaveLength(10);
  expect(await (await image("insight", "0")).json()).toEqual({ jobId: rows[0]._id });
  expect(await insights()).toEqual([]);
  expect((await files()).map((file) => file._id)).toEqual(rows.map((job) => job.imageId));
});

it("sends image insights for extraction, even if the phone retries before it gets a reply", async () => {
  // The mock's blob writes share a transaction. Race the two saves once
  // the files exist, just as the HTTP action does after each upload.
  const images = await t.run(async (ctx) => [
    await ctx.storage.store(new Blob(["contents"])),
    await ctx.storage.store(new Blob(["contents"])),
  ]);
  const sent = await Promise.all(
    images.map((imageId) =>
      t.mutation(internal.share.capture, {
        ...auth,
        type: "insight",
        imageId,
        shareId: "screenshot:photo",
        url: "",
        content: "",
      }),
    ),
  );
  const notes = await insights();
  expect(notes).toMatchObject([{ text: "", origin: "manual", status: "new" }]);
  for (const response of sent) expect(response).toEqual({ insightId: notes[0]._id });
  expect(await (await image("insight")).json()).toEqual(sent[0]);
  expect(await files()).toMatchObject([{ _id: notes[0].imageId }]);
  expect(await jobs()).toEqual([]);
});

it("validates the selected kind and rejects empty images before writing files", async () => {
  expectTypeOf<FunctionArgs<typeof internal.share.capture>["type"]>().toEqualTypeOf<CaptureKind | "screenshot">();
  for (const kind of ["", "other", "pr-fix"]) expect((await image(kind)).status).toBe(400);
  expect((await image("paper", "empty", "")).status).toBe(400);
  await expectEmpty();
});
