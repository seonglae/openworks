import { isTerminalJobStatus } from "@openworks/domain";
import { afterEach, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { auth, withConvex } from "./harness.setup";

const articles = { ...auth, kind: "article" as const };
const articlesWithUploads = { ...articles, includeAwaiting: true };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

function setup() {
  // Inspect scheduled notifications without delivering them.
  vi.useFakeTimers();
  vi.stubEnv("SCREENSHOT_INGEST_SECRET", "shortcut-key");
  const t = withConvex();
  const send = async (body: string, id?: string) => {
    const response = await t.fetch("/screenshot", {
      method: "POST",
      headers: {
        Authorization: "Bearer shortcut-key",
        "Content-Type": "image/png",
        ...(id ? { "X-Screenshot-Id": id } : {}),
      },
      body,
    });
    expect(response.status).toBe(200);
    return (await response.json()) as { jobId: Id<"jobs"> };
  };
  const jobs = () => t.run((ctx) => ctx.db.query("jobs").collect());
  const files = () => t.run((ctx) => ctx.db.system.query("_storage").collect());
  const pushes = () => t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  return { t, send, jobs, files, pushes };
}

it("returns the original job on a screenshot retry and keeps only its first upload", async () => {
  const { send, jobs, files, pushes } = setup();
  const first = await send("original", "photo-1");
  const [job] = await jobs();
  expect(first).toEqual({ jobId: job._id });
  expect(job).toMatchObject({ type: "article", status: "awaiting", emailId: "screenshot:photo-1" });

  expect(await send("replacement", "photo-1")).toEqual(first);
  expect(await jobs()).toEqual([job]);
  expect(await files()).toMatchObject([{ _id: job.imageId }]);
  expect(await pushes()).toMatchObject([
    { name: "pushNode:broadcast", args: [{ title: "Screenshot waiting", url: `/?item=${job._id}` }] },
  ]);
});

it("leaves an earlier shortcut upload alone if only its email ID identifies the retry", async () => {
  const { t, send, jobs, files, pushes } = setup();
  const imageId = await t.run((ctx) => ctx.storage.store(new Blob(["first"])));
  const jobId = await t.mutation(api.jobs.create, {
    ...auth,
    type: "article",
    url: "",
    imageId,
    emailId: "screenshot:photo-1",
    status: "done",
  });
  expect(await send("retry", "photo-1")).toEqual({ jobId });
  expect(await jobs()).toMatchObject([{ _id: jobId, status: "done" }]);
  expect(await files()).toMatchObject([{ _id: imageId }]);
  expect(await pushes()).toHaveLength(0);
});

it("keeps one picture, one article and one alert when uploads arrive together", async () => {
  const { t, jobs, files, pushes } = setup();
  // The storage mock can close a shared transaction while hashing a second
  // blob. Race the two intake mutations once both uploads have finished.
  const images = await t.run(async (ctx) => [
    await ctx.storage.store(new Blob(["image"])),
    await ctx.storage.store(new Blob(["image"])),
  ]);
  const capture = (imageId: Id<"_storage">) =>
    t.mutation(internal.share.capture, {
      ...auth,
      imageId,
      shareId: "screenshot:photo-1",
      type: "screenshot",
      url: "",
      content: "",
    });
  const [first, second] = await Promise.all(images.map(capture));
  expect(second).toEqual(first);
  const rows = await jobs();
  expect(rows).toMatchObject([{ status: "awaiting" }]);
  expect(first).toEqual({ jobId: rows[0]._id });
  // Replaying the winning request with the original file is also a retry.
  expect(await capture(rows[0].imageId!)).toEqual(first);
  expect(await files()).toMatchObject([{ _id: rows[0].imageId }]);
  expect((await t.query(api.flow.counts, articlesWithUploads)).total).toBe(1);
  expect(await t.action(internal.flow.initializeCounts, {})).toBe(0);
  expect(await pushes()).toHaveLength(1);
});

it("discards only the retry when identical images have different or missing IDs", async () => {
  const { send, jobs, files } = setup();
  const first = await send("image", "photo-1");
  await send("image", "photo-2");
  await send("image");
  await send("image");
  expect(await send("image", "photo-1")).toEqual(first);

  const rows = await jobs();
  expect(rows).toHaveLength(4);
  expect((await files()).map((file) => file._id)).toEqual(rows.map((job) => job.imageId));
});

it("shows only undecided uploads, newest first, with a picture even without an upload ID", async () => {
  const { t, send, pushes } = setup();
  const older = await send("first");
  await t.mutation(api.jobs.setContent, { ...auth, ...older, content: "private text" });
  vi.setSystemTime(Date.now() + 1000);
  const newer = await send("second", "photo-2");
  const pasted = await t.run((ctx) => ctx.storage.store(new Blob(["pasted"])));
  const ordinary = await t.mutation(api.jobs.create, { ...auth, url: "", type: "article", imageId: pasted });
  expect(await pushes()).toHaveLength(2);
  const review = await t.query(api.jobs.awaiting, auth);
  expect(review).toMatchObject([
    { _id: newer.jobId, imageUrl: expect.any(String) },
    { _id: older.jobId, imageUrl: expect.any(String) },
  ]);
  expect(review[1]).not.toHaveProperty("content");
  expect((await t.query(api.jobs.getAllPending, auth)).map((j) => j._id)).toEqual([ordinary]);
});

it.each([false, true])("counts screenshots only when the list shows them (archived=%s)", async (archived) => {
  const { t, send } = setup();
  vi.setSystemTime(Date.UTC(2026, 5, 1));
  const article = await t.mutation(api.jobs.create, {
    ...auth,
    type: "article",
    title: "Notes",
    url: "https://example.com",
  });
  if (archived) await t.mutation(api.jobs.archive, { ...auth, jobId: article });
  vi.setSystemTime(Date.now() + 1000);
  const upload = await send("capture");
  await t.mutation(api.jobs.updateTitle, { ...auth, ...upload, title: "Capture" });
  if (archived) await t.mutation(api.jobs.decideIntake, { ...auth, ...upload, approve: false });

  const list = { ...auth, type: "article", archived };
  const paginationOpts = { numItems: 1, cursor: null };
  const dateKey = "2026-06-01";
  // A hidden upload must not consume the only slot on the first page.
  expect((await t.query(api.jobs.list, { ...list, paginationOpts })).page).toMatchObject([{ _id: article }]);
  expect(await t.query(api.jobs.listOffset, { ...list, skip: 0, limit: 1 })).toMatchObject([{ _id: article }]);
  expect(await t.query(api.jobs.listByDate, { ...list, dateKey })).toMatchObject([{ _id: article }]);
  expect(await t.query(api.jobs.count, list)).toBe(1);
  expect(await t.query(api.jobs.providerCounts, list)).toEqual({ total: 1, byProvider: {} });
  expect((await t.query(api.flow.counts, { ...articles, archived })).total).toBe(1);
  expect((await t.query(api.jobs.jobDateStats, list)).created).toEqual([{ date: dateKey, count: 1 }]);
  expect(await t.query(api.jobs.searchWithContent, { ...list, query: "Capture" })).toEqual([]);
  expect(await t.query(api.jobs.getById, { ...auth, ...upload })).toBeNull();

  const review = { ...list, includeAwaiting: true };
  const shot = { _id: upload.jobId, status: "awaiting", archived };
  expect((await t.query(api.jobs.list, { ...review, paginationOpts })).page).toMatchObject([shot]);
  expect(await t.query(api.jobs.listOffset, { ...review, skip: 0, limit: 1 })).toMatchObject([shot]);
  expect(await t.query(api.jobs.listByDate, { ...review, dateKey })).toMatchObject([shot, { _id: article }]);
  expect(await t.query(api.jobs.count, review)).toBe(2);
  expect(await t.query(api.jobs.providerCounts, review)).toEqual({ total: 2, byProvider: {} });
  expect((await t.query(api.flow.counts, { ...articlesWithUploads, archived })).total).toBe(2);
  expect((await t.query(api.jobs.jobDateStats, review)).created).toEqual([{ date: dateKey, count: 2 }]);
  expect(await t.query(api.jobs.searchWithContent, { ...review, query: "Capture" })).toMatchObject([shot]);
  expect(await t.query(api.jobs.getById, { ...auth, ...upload, includeAwaiting: true })).toMatchObject(shot);
});

it("keeps agent filters and totals in sync with review during counter initialization", async () => {
  const { t, send } = setup();
  const article = await t.run((ctx) =>
    ctx.db.insert("jobs", {
      type: "article",
      url: "",
      provider: "claude",
      status: "done",
      createdAt: 1,
    }),
  );
  const upload = await send("capture");
  const args = { ...auth, type: "article", includeAwaiting: true };
  const agents = { ...args, providers: ["claude"] };
  const paginationOpts = { numItems: 1, cursor: null };
  for (const initialized of [false, true]) {
    if (initialized) expect(await t.action(internal.flow.initializeCounts, {})).toBe(1);
    expect(await t.query(api.jobs.count, { ...auth, type: "article" })).toBe(1);
    expect(await t.query(api.jobs.count, args)).toBe(2);
    expect((await t.query(api.jobs.list, { ...args, paginationOpts })).page).toMatchObject([{ _id: upload.jobId }]);
    expect((await t.query(api.jobs.list, { ...agents, paginationOpts })).page).toMatchObject([{ _id: article }]);
    expect(await t.query(api.jobs.listByDate, agents)).toMatchObject([{ _id: article }]);
    expect((await t.query(api.jobs.jobDateStats, agents)).created).toEqual([{ date: "1970-01-01", count: 1 }]);
    expect(await t.query(api.flow.counts, { ...articlesWithUploads, providers: agents.providers })).toMatchObject({
      total: 1,
      providers: { claude: 1 },
    });
  }
});

it("keeps an upload out of worker queues, retries and follow-up runs until a decision", async () => {
  const { t, send, jobs } = setup();
  const ref = { ...auth, ...(await send("capture")) };
  expect(isTerminalJobStatus("awaiting")).toBe(true);
  await t.mutation(api.jobs.retry, ref);
  await t.mutation(api.jobs.updateStatus, { ...ref, status: "pending" });
  await t.mutation(api.jobs.updateType, { ...ref, type: "newsletter" });
  await t.mutation(api.summaries.resetByIds, { ...auth, jobIds: [ref.jobId] });
  await t.mutation(api.summaries.restoreBulk, { ...auth, entries: [{ jobId: ref.jobId, summaries: [] }] });
  await expect(t.mutation(api.chats.send, { ...ref, content: "Read this" })).rejects.toThrow(/review/);
  await expect(t.mutation(api.suggestions.addBatch, { ...ref, suggestions: [] })).rejects.toThrow(/review/);
  await expect(t.mutation(api.summaries.addBatch, { ...ref, summaries: [] })).rejects.toThrow(/review/);
  expect(await t.query(api.jobs.getPending, auth)).toBeNull();
  expect(await t.query(api.jobs.getAllPending, auth)).toEqual([]);
  expect(await t.query(internal.jobs.internalGetAllPending, {})).toEqual([]);
  expect(await t.query(api.jobs.getProcessable, auth)).toEqual([]);
  expect(await t.mutation(api.jobs.claimJob, ref)).toBeNull();
  expect(await jobs()).toMatchObject([{ status: "awaiting", type: "article", archived: false }]);
  expect((await jobs())[0].summarizingCompletedAt).toBeUndefined();
});

it.each(["article", "paper"] as const)("queues the original screenshot once in the %s list", async (type) => {
  const { t, send, jobs, files, pushes } = setup();
  const upload = await send("capture", "id");
  const ref = { ...auth, ...upload };
  const [before] = await jobs();
  const approve = { ...ref, approve: true, ...(type === "paper" ? { type: "paper" as const } : {}) };
  expect(await t.mutation(api.jobs.decideIntake, approve)).toBe("queued");
  expect(await t.query(api.jobs.getById, ref)).toMatchObject({ type, status: "pending" });
  expect(await t.query(api.jobs.count, { ...auth, type })).toBe(1);
  expect((await t.query(api.flow.counts, articles)).total).toBe(type === "article" ? 1 : 0);
  expect((await t.query(api.flow.counts, articlesWithUploads)).total).toBe(type === "article" ? 1 : 0);
  expect((await t.query(api.flow.counts, { ...auth, kind: "paper" })).total).toBe(type === "paper" ? 1 : 0);
  expect(await t.query(api.jobs.listByDate, { ...auth, type })).toMatchObject([{ _id: upload.jobId }]);
  expect(await t.mutation(api.jobs.decideIntake, { ...ref, approve: false })).toBeNull();
  expect(await t.mutation(api.jobs.discardIntake, ref)).toBeNull();
  expect(await send("retry", "id")).toEqual(upload);
  expect(await pushes()).toHaveLength(1);
  expect(await t.query(api.jobs.awaiting, auth)).toEqual([]);
  expect(await t.query(api.jobs.getAllPending, auth)).toMatchObject([
    { _id: upload.jobId, status: "pending", type, imageId: before.imageId },
  ]);
  expect(await files()).toMatchObject([{ _id: before.imageId }]);
  expect(await t.mutation(api.jobs.claimJob, ref)).toMatchObject({ _id: upload.jobId, type });
  expect(await t.mutation(api.jobs.decideIntake, approve)).toBeNull();
});

it("declines without losing the image or retry key, and undo returns it to review", async () => {
  const { t, send, jobs, files, pushes } = setup();
  const upload = await send("capture", "keep");
  const ref = { ...auth, ...upload };
  const [before] = await jobs();
  const total = async (archived: boolean) =>
    (await t.query(api.flow.counts, { ...articlesWithUploads, archived })).total;
  expect(await t.mutation(api.jobs.decideIntake, { ...ref, approve: false })).toBe("declined");
  expect(await send("retry", "keep")).toEqual(upload);
  expect(await pushes()).toHaveLength(1);
  expect(await t.query(api.jobs.awaiting, auth)).toEqual([]);
  expect(await t.mutation(api.jobs.decideIntake, { ...ref, approve: true })).toBeNull();
  expect(await t.mutation(api.jobs.discardIntake, ref)).toBeNull();
  expect(await jobs()).toEqual([
    { ...before, countBucket: expect.any(String), archived: true, archivedAt: expect.any(Number) },
  ]);
  expect(await total(false)).toBe(0);
  expect(await total(true)).toBe(1);
  expect(await files()).toMatchObject([{ _id: before.imageId }]);
  await t.mutation(api.jobs.unarchive, ref);
  expect(await jobs()).toEqual([{ ...before, countBucket: expect.any(String) }]);
  expect(await total(false)).toBe(1);
  expect(await total(true)).toBe(0);
  expect(await t.query(api.jobs.awaiting, auth)).toMatchObject([{ _id: upload.jobId }]);
  expect(await t.query(api.jobs.getAllPending, auth)).toEqual([]);
});

it("counts only approved screenshots as reading in both digest windows", async () => {
  const { t, send } = setup();
  const day = 86_400_000;
  const since = Date.UTC(2026, 5, 1);
  const period = { ...auth, prevSince: since - day, since, until: since + day };
  for (const time of [period.prevSince, period.since]) {
    vi.setSystemTime(time);
    await send("waiting");
    const upload = await send("declined");
    await t.mutation(api.jobs.decideIntake, { ...auth, ...upload, approve: false });
  }

  const before = await t.query(api.digest.snapshot, period);
  expect(before.jobs).toEqual({ total: 0, prevTotal: 0, byType: {}, errored: 0 });
  expect(before.articles.count).toBe(0);
  expect(before.archived).toMatchObject({ total: 1, prevTotal: 1 });
  const recount = (archived: boolean) => t.query(api.digest.countPage, { ...period, archived, cursor: null });
  expect(await recount(false)).toMatchObject(before.jobs);
  expect(await recount(true)).toMatchObject(before.archived);

  for (const job of await t.query(api.jobs.awaiting, auth)) {
    await t.mutation(api.jobs.decideIntake, { ...auth, jobId: job._id, approve: true, type: "paper" });
  }
  const after = await t.query(api.digest.snapshot, period);
  expect(after.jobs).toEqual({ total: 1, prevTotal: 1, byType: { paper: 1 }, errored: 0 });
  expect(await recount(false)).toMatchObject(after.jobs);
});

it("keeps digest summaries and recommendations visible past 200 waiting screenshots", async () => {
  const t = withConvex();
  const since = Date.UTC(2026, 5, 1);
  await t.run(async (ctx) => {
    for (const [type, title, createdAt] of [
      ["article", "Today", since],
      ["paper", "A paper", since - 1000],
      ["article", "An article", since - 1001],
      ["newsletter", "A newsletter", since + 86_400_000],
    ] as const) {
      const url = `https://example.org/${createdAt}`;
      const jobId = await ctx.db.insert("jobs", { type, url, status: "done", archived: false, createdAt });
      await ctx.db.insert("summaries", { jobId, index: 0, title, category: type, summary: "Body", keywords: [], url });
    }
    // Even the extra row used to detect truncation would be a screenshot.
    const waiting = { type: "article", url: "", status: "awaiting", archived: false } as const;
    for (let i = 1; i <= 201; i++) {
      await ctx.db.insert("jobs", { ...waiting, createdAt: since + i });
      await ctx.db.insert("jobs", { ...waiting, createdAt: since - i });
      await ctx.db.insert("jobs", { ...waiting, createdAt: since + 86_400_000 + i });
    }
  });

  const digest = await t.query(api.digest.snapshot, { ...auth, since, until: since + 86_400_000 });
  expect(digest.recommend).toMatchObject({
    papers: [{ title: "A paper" }],
    articles: [{ title: "An article" }],
    newsletters: [{ title: "A newsletter" }],
  });
  expect(digest.articles).toMatchObject({ count: 1, items: [{ title: "Today" }] });
  expect(digest.truncated).toBe(false);
});

it("deletes just the waiting upload and every distinct attachment, then permits a fresh upload", async () => {
  const { t, send, jobs, files } = setup();
  const ref = { ...auth, ...(await send("first", "id")) };
  const [first] = await jobs();
  const next = await send("second");
  await t.run(async (ctx) => {
    const extra = await ctx.storage.store(new Blob(["extra"]));
    await ctx.db.patch(ref.jobId, { imageIds: [first.imageId!, extra, extra] });
  });
  expect(await t.mutation(api.jobs.discardIntake, ref)).toBe("deleted");
  expect(await t.mutation(api.jobs.discardIntake, ref)).toBeNull();
  expect(await t.mutation(api.jobs.decideIntake, { ...ref, approve: true })).toBeNull();
  expect(await jobs()).toMatchObject([{ _id: next.jobId }]);
  expect((await t.query(api.flow.counts, articlesWithUploads)).total).toBe(1);
  expect(await files()).toMatchObject([{ _id: (await jobs())[0].imageId }]);
  expect((await send("new", "id")).jobId).not.toBe(ref.jobId);
});

it("cleans up the single stored picture when a waiting job is removed through the list", async () => {
  const { t, send, files } = setup();
  const upload = await send("capture");
  await t.mutation(api.jobs.remove, { ...auth, ...upload });
  expect(await files()).toHaveLength(0);
  expect(await t.query(api.jobs.awaiting, auth)).toHaveLength(0);
  expect((await t.query(api.flow.counts, articlesWithUploads)).total).toBe(0);
});

it("restricts review to the workspace and approval to reading queues", async () => {
  const { t, send } = setup();
  const upload = await send("capture");
  await expect(t.query(api.jobs.awaiting, {})).rejects.toThrow(/auth required/);
  await expect(t.mutation(api.jobs.decideIntake, { ...upload, approve: false })).rejects.toThrow(/auth required/);
  await expect(t.mutation(api.jobs.discardIntake, upload)).rejects.toThrow(/auth required/);
  await expect(
    t.mutation(api.jobs.decideIntake, { ...auth, ...upload, approve: true, type: "pr-fix" as "article" }),
  ).rejects.toThrow();
  expect(await t.query(api.jobs.awaiting, auth)).toHaveLength(1);
});
