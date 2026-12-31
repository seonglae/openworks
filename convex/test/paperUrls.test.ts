import { afterEach, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import { auth, withConvex } from "./harness.setup";

const week = 7 * 24 * 60 * 60 * 1000;
const title = "Coastal erosion";
const match = { url: "https://archive.example/p?id=71&utm_medium=mail", openAlexId: "https://openalex.org/W71" };
const miss = { url: null, openAlexId: null };

function queue() {
  const t = withConvex();
  const insert = (fields: Partial<Doc<"jobs">> = {}) =>
    t.run((ctx) => ctx.db.insert("jobs", { url: "", title, type: "paper", status: "done", createdAt: 1, ...fields }));
  const claim = () => t.mutation(api.jobs.claimPaperUrl, auth);
  return { t, insert, claim };
}

afterEach(() => {
  vi.useRealTimers();
});

it("checks open papers first, including older rows without an archive flag", async () => {
  const { insert, claim } = queue();
  const archived = await insert({ archived: true });
  const legacy = await insert();
  await insert({ type: "article" });
  await insert({ url: "https://archive.example/linked" });
  const open = await insert({ archived: false });
  expect((await claim())?.jobId).toBe(open);
  expect((await claim())?.jobId).toBe(legacy);
  expect((await claim())?.jobId).toBe(archived);
  expect(await claim()).toBeNull();
});

it("lets just one worker try a paper and waits a week after an interrupted lookup", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { t, insert, claim } = queue();
  const jobId = await insert();
  const attempts = (await Promise.all([claim(), claim()])).filter((c) => c !== null);
  expect(attempts).toEqual([{ jobId, title, expectedOpenAlexId: null, attemptedAt: Date.now() }]);
  vi.setSystemTime(Date.now() + week - 1);
  expect(await claim()).toBeNull();
  vi.setSystemTime(Date.now() + 1);
  expect(await claim()).toMatchObject({ jobId, attemptedAt: Date.now() });
  expect(await t.mutation(api.jobs.savePaperUrl, { ...auth, ...attempts[0], ...match })).toBe(false);
});

it("releases only the failed attempt and keeps the saved work and authors for the retry", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { t, insert, claim } = queue();
  const jobId = await insert({ openAlexId: "W71", authorsResolvedAt: 100 });
  const first = (await claim())!;
  const release = { ...auth, jobId, attemptedAt: first.attemptedAt };
  expect(await t.mutation(api.jobs.releasePaperUrl, release)).toBe(true);
  const paper = await t.run((ctx) => ctx.db.get(jobId));
  expect(paper?.paperUrlAttemptedAt).toBeUndefined();
  expect(paper).toMatchObject({ openAlexId: "W71", authorsResolvedAt: 100 });
  expect(await claim()).toBeNull();

  vi.setSystemTime(Date.now() + 5 * 60_000);
  const retry = (await claim())!;
  expect(retry).toMatchObject({ jobId, expectedOpenAlexId: "W71", attemptedAt: Date.now() });
  expect(await t.mutation(api.jobs.releasePaperUrl, release)).toBe(false);
  expect(await t.mutation(api.jobs.savePaperUrl, { ...auth, ...first, ...miss })).toBe(false);
  expect(await t.mutation(api.jobs.savePaperUrl, { ...auth, ...retry, ...match })).toBe(true);
  expect(await t.mutation(api.jobs.releasePaperUrl, { ...auth, jobId, attemptedAt: retry.attemptedAt })).toBe(false);
});

it("gives other papers a turn even if the oldest paper fails on every request", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { t, insert, claim } = queue();
  const failed = await insert({ archived: false });
  const next = await insert({ archived: false });
  const suggested = await insert({ archived: false, status: "suggested" });
  const archived = await insert({ archived: true });
  const attempt = (await claim())!;
  expect(attempt.jobId).toBe(failed);
  await t.mutation(api.jobs.releasePaperUrl, { ...auth, jobId: failed, attemptedAt: attempt.attemptedAt });
  vi.setSystemTime(Date.now() + 5 * 60_000);
  expect((await claim())?.jobId).toBe(next);
  expect((await claim())?.jobId).toBe(suggested);
  expect((await claim())?.jobId).toBe(archived);
  expect((await claim())?.jobId).toBe(failed);
});

it("does not block the queue on a paste and tries it when the finished paper gets a title", async () => {
  const { t, claim } = queue();
  const jobId = await t.mutation(api.jobs.create, {
    ...auth,
    type: "paper",
    url: "",
    content: "Full text",
    status: "done",
  });
  expect(await claim()).toMatchObject({ jobId, title: "" });
  expect(await claim()).toBeNull();
  await t.mutation(api.jobs.updateTitle, { ...auth, jobId, title });
  expect(await claim()).toMatchObject({ jobId, title });
  await t.mutation(api.jobs.updateTitle, { ...auth, jobId, title });
  expect(await claim()).toBeNull();
});

it.each(["paste", "screenshot"])("waits for the real title of a labelled %s", async (source) => {
  const { t, claim } = queue();
  const input =
    source === "paste"
      ? { content: "Full text" }
      : { imageId: await t.run((ctx) => ctx.storage.store(new Blob(["image"]))) };
  const jobId = await t.mutation(api.jobs.create, { ...auth, type: "paper", url: "", title: "Diffusion", ...input });
  expect(await claim()).toBeNull();
  expect(await t.mutation(api.jobs.claimJob, { ...auth, jobId })).toMatchObject({ url: "", ...input });
  expect(await claim()).toBeNull();
  await t.mutation(api.jobs.updateTitle, { ...auth, jobId, title });
  expect(await claim()).toBeNull();
  await t.mutation(api.jobs.updateStatus, { ...auth, jobId, status: "suggested" });
  expect(await claim()).toMatchObject({ jobId, title });
});

it("ignores a search still running when Re-process starts", async () => {
  const { t, insert, claim } = queue();
  const jobId = await insert();
  const attempt = (await claim())!;
  await t.mutation(api.jobs.retry, { ...auth, jobId });
  expect(await t.mutation(api.jobs.savePaperUrl, { ...auth, ...attempt, ...match })).toBe(false);
  expect(await t.run((ctx) => ctx.db.get(jobId))).toMatchObject({ url: "", status: "pending" });
});

it("keeps a paste as the source while its title link stays on the paper", async () => {
  const { t, insert, claim } = queue();
  const content = "The original text.";
  const jobId = await insert({ content });
  const ref = { ...auth, jobId };
  await t.mutation(api.jobs.savePaperUrl, { ...auth, ...(await claim())!, ...match });
  await t.mutation(api.jobs.retry, ref);
  expect(await t.mutation(api.jobs.claimJob, ref)).toMatchObject({ url: "", content });
  expect(await t.run((ctx) => ctx.db.get(jobId))).toMatchObject({
    url: "https://archive.example/p?id=71",
    paperUrlFromTitle: true,
    content,
  });

  const url = "https://journal.example/corrected";
  await t.mutation(api.jobs.setUrl, { ...ref, url });
  await t.mutation(api.jobs.retry, ref);
  expect(await t.mutation(api.jobs.claimJob, ref)).toMatchObject({ url, content });
});

it("keeps a long paste through daily cleanup and Re-process when the only arXiv link came from the title", async () => {
  const { t, insert, claim } = queue();
  const content = "Echo\n" + "Unpublished draft. ".repeat(150);
  const jobId = await insert({ title: "Echo", status: "suggested", content });
  const url = "https://arxiv.org/abs/2310.00002v5";
  await t.mutation(api.jobs.savePaperUrl, { ...auth, ...(await claim())!, url, openAlexId: null });

  expect(await t.mutation(internal.cleanup.stripDaily, {})).toMatchObject({ stripped: 0, freedBytes: 0 });
  const paper = await t.run((ctx) => ctx.db.get(jobId));
  expect(paper).toMatchObject({ url, paperUrlFromTitle: true, content });
  expect(paper?.contentStrippedAt).toBeUndefined();
  await t.mutation(api.jobs.retry, { ...auth, jobId });
  expect(await t.mutation(api.jobs.claimJob, { ...auth, jobId })).toMatchObject({ url: "", content });
});

it("only strips a paste once the title link is confirmed and keeps the confirmed arXiv version", async () => {
  const { t, insert } = queue();
  const content = "Full text. ".repeat(200);
  const url = "https://arxiv.org/abs/2310.00002v5";
  const jobId = await insert({ url, paperUrlFromTitle: true, content });
  expect(await t.query(api.cleanup.samplePapers, auth)).toMatchObject({ rows: [{ arxiv: false }] });
  expect(await t.query(api.cleanup.arxivStripStats, auth)).toMatchObject({ candidates: 0, bytes: 0 });
  expect(await t.mutation(api.cleanup.stripArxivContent, auth)).toMatchObject({ stripped: 0 });

  await t.mutation(api.jobs.setUrl, { ...auth, jobId, url });
  expect(await t.query(api.cleanup.arxivStripStats, auth)).toMatchObject({ candidates: 1, bytes: content.length });
  expect(await t.mutation(api.cleanup.stripArxivContent, auth)).toMatchObject({ stripped: 1 });
  await t.mutation(api.jobs.retry, { ...auth, jobId });
  expect(await t.mutation(api.jobs.claimJob, { ...auth, jobId })).toMatchObject({ url });
});

it("passes the saved link through when the paste is no longer available", async () => {
  const { t, insert } = queue();
  const url = "https://journal.example/saved";
  const jobId = await insert({
    status: "pending",
    url,
    paperUrlFromTitle: true,
    content: "Removed",
    contentStrippedAt: 1,
  });
  expect(await t.mutation(api.jobs.claimJob, { ...auth, jobId })).toMatchObject({ url, content: "Removed" });
});

it("reads the screenshot again and looks up a new title only until the link is supplied", async () => {
  const { t, insert, claim } = queue();
  const imageId = await t.run((ctx) => ctx.storage.store(new Blob(["image"])));
  const jobId = await insert({ imageId });
  const ref = { ...auth, jobId };
  await t.mutation(api.jobs.savePaperUrl, { ...auth, ...(await claim())!, ...match });
  await t.mutation(api.jobs.retry, ref);
  expect(await t.mutation(api.jobs.claimJob, ref)).toMatchObject({ url: "", imageId });
  await t.mutation(api.jobs.updateTitle, { ...ref, title: "New title" });
  await t.mutation(api.jobs.updateStatus, { ...ref, status: "done" });
  const attempt = (await claim())!;
  expect(attempt).toMatchObject({ jobId, title: "New title" });
  await t.mutation(api.jobs.savePaperUrl, { ...auth, ...attempt, ...match });
  const manual = "https://archive.example/manual";
  await t.mutation(api.jobs.setUrl, { ...ref, url: manual });
  await t.mutation(api.jobs.updateTitle, { ...ref, title: "Final title" });
  expect((await t.run((ctx) => ctx.db.get(jobId)))?.url).toBe(manual);
  expect(await claim()).toBeNull();
  await t.mutation(api.jobs.retry, ref);
  expect(await t.mutation(api.jobs.claimJob, ref)).toMatchObject({ url: manual, imageId });
});

it("corrects the work and saves a clean source link without reopening the paper", async () => {
  const { t, insert, claim } = queue();
  const jobId = await insert({ archived: true, openAlexId: "W90" });
  const attempt = (await claim())!;
  expect(attempt.expectedOpenAlexId).toBe("W90");
  expect(await t.mutation(api.jobs.savePaperUrl, { ...auth, ...attempt, ...match })).toBe(true);
  expect(await t.run((ctx) => ctx.db.get(jobId))).toMatchObject({
    url: "https://archive.example/p?id=71",
    openAlexId: "W71",
    archived: true,
    status: "done",
    title,
  });
  expect(await claim()).toBeNull();
});

it.each([true, false])(
  "keeps credits when confirming the same link or editing a supplied link (found by title: %s)",
  async (paperUrlFromTitle) => {
    const { t, insert } = queue();
    const url = "https://archive.example/paper";
    const jobId = await insert({ url, paperUrlFromTitle });
    await t.mutation(internal.authors.saveAuthors, {
      jobId,
      openAlexId: "W71",
      authors: [{ authorId: "A5", name: "Ada", position: "first", seq: 0, resolved: true }],
    });
    const verified = paperUrlFromTitle ? url : url + "/full";
    await t.mutation(api.jobs.setUrl, { ...auth, jobId, url: verified });
    const job = await t.run((ctx) => ctx.db.get(jobId));
    expect(job?.paperUrlFromTitle).toBeUndefined();
    expect(job).toMatchObject({ url: verified, openAlexId: "W71", authorsResolvedAt: expect.any(Number) });
    expect(await t.run((ctx) => ctx.db.query("paperAuthors").collect())).toMatchObject([{ jobId, authorId: "A5" }]);
  },
);

it("removes a mismatched work after a confirmed miss and retries in a week", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { t, insert, claim } = queue();
  const jobId = await insert({ openAlexId: "W90" });
  const attempt = (await claim())!;
  expect(await t.mutation(api.jobs.savePaperUrl, { ...auth, ...attempt, ...miss })).toBe(true);
  const paper = await t.run((ctx) => ctx.db.get(jobId));
  expect(paper?.openAlexId).toBeUndefined();
  expect(paper?.url).toBe("");
  expect(await claim()).toBeNull();
  vi.setSystemTime(Date.now() + week);
  expect(await claim()).toMatchObject({ jobId, expectedOpenAlexId: null });
});

it("only reopens author lookup for the work that changed", async () => {
  const { t, insert, claim } = queue();
  const changed = await insert();
  const unchanged = await insert();
  for (const jobId of [changed, unchanged]) {
    await t.mutation(internal.authors.saveAuthors, {
      jobId,
      openAlexId: jobId === changed ? "W90" : "W71",
      authors: [{ authorId: "A5", name: "Ada", position: "first", seq: 0, resolved: true }],
    });
  }
  for (let i = 0; i < 2; i++) await t.mutation(api.jobs.savePaperUrl, { ...auth, ...(await claim())!, ...match });
  const pending = await t.query(internal.authors.jobsNeedingAuthors, { limit: 2 });
  expect(pending.map((row) => row._id)).toEqual([changed]);
  const rows = await t.run((ctx) => ctx.db.query("paperAuthors").collect());
  expect(rows.map((row) => row.jobId)).toEqual([unchanged]);
});

it("shows an older corrected paper as pending even with 600 newer resolved papers", async () => {
  const { t, insert, claim } = queue();
  const jobId = await insert({ archived: true, openAlexId: "W90", authorsResolvedAt: 1 });
  await t.run(async (ctx) => {
    for (let i = 0; i < 600; i++) {
      await ctx.db.insert("jobs", {
        type: "paper",
        url: "https://archive.example/" + i,
        status: "done",
        authorsResolvedAt: 1,
        createdAt: i + 2,
      });
    }
  });
  await t.mutation(api.jobs.savePaperUrl, { ...auth, ...(await claim())!, ...match });
  expect(await t.query(api.authors.resolveProgress, auth)).toMatchObject({ pending: 1 });
  expect(await t.query(internal.authors.jobsNeedingAuthors, { limit: 1 })).toMatchObject([{ _id: jobId }]);
});

it("removes the previous work's credits even when a title change already made the paper pending", async () => {
  const { t, insert, claim } = queue();
  const jobId = await insert({ title: "Other work" });
  await t.mutation(internal.authors.saveAuthors, {
    jobId,
    openAlexId: "W90",
    authors: [{ authorId: "A5", name: "Ada", position: "first", seq: 0, resolved: true }],
  });
  await t.mutation(api.jobs.updateTitle, { ...auth, jobId, title });
  expect(await t.query(api.authors.resolveProgress, auth)).toMatchObject({ pending: 1 });
  await t.mutation(api.jobs.savePaperUrl, { ...auth, ...(await claim())!, ...match });
  expect(await t.run((ctx) => ctx.db.query("paperAuthors").collect())).toEqual([]);
});

it.each([
  { url: "https://archive.example/manual" },
  { title: "Different paper" },
  { openAlexId: "W101" },
  { status: "summarizing" as const },
  { type: "article" as const },
])("keeps an edit made during the lookup %j", async (change) => {
  const { t, insert, claim } = queue();
  const jobId = await insert();
  const attempt = (await claim())!;
  await t.run((ctx) => ctx.db.patch(jobId, change));
  expect(await t.mutation(api.jobs.savePaperUrl, { ...auth, ...attempt, ...match })).toBe(false);
  expect(await t.run((ctx) => ctx.db.get(jobId))).toMatchObject({ url: "", ...change });
});

it("requires authentication for claims, releases and saves and ignores results after deletion", async () => {
  const { t, insert, claim } = queue();
  const jobId = await insert();
  await expect(t.mutation(api.jobs.claimPaperUrl, {})).rejects.toThrow("auth required");
  const result = { ...(await claim())!, ...match };
  const release = { jobId, attemptedAt: result.attemptedAt };
  await expect(t.mutation(api.jobs.savePaperUrl, result)).rejects.toThrow("auth required");
  await expect(t.mutation(api.jobs.releasePaperUrl, release)).rejects.toThrow("auth required");
  await t.run((ctx) => ctx.db.delete(jobId));
  expect(await t.mutation(api.jobs.savePaperUrl, { ...auth, ...result })).toBe(false);
  expect(await t.mutation(api.jobs.releasePaperUrl, { ...auth, ...release })).toBe(false);
});

it("rejects unusable URLs and work IDs at the write boundary", async () => {
  const { t, insert, claim } = queue();
  const id = await insert({ openAlexId: "W90" });
  const result = { ...auth, ...(await claim())!, ...match };
  await expect(t.mutation(api.jobs.savePaperUrl, { ...result, url: "javascript:alert(1)" })).rejects.toThrow(/URL/);
  await expect(t.mutation(api.jobs.savePaperUrl, { ...result, openAlexId: "A1" })).rejects.toThrow(/OpenAlex/);
  expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({ url: "", openAlexId: "W90" });
});
