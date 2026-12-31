import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import { auth, connectTestNotion, withConvex } from "./harness.setup";

const first = { machineId: "a", bootId: "1", attempt: "a1" };
const second = { machineId: "b", bootId: "2", attempt: "b2" };
const roles = {
  problem: "  Waste  ",
  motivation: "It grows.",
  solution: "Recycle.",
  result: "Savings — 15%.",
  observation: "Only in winter.",
  insight: "Reuse first.",
};
const summary = {
  title: "Research",
  index: 0,
  category: "Paper",
  keywords: [],
  url: "",
  summary: "The cost is \\(x = a+b\\).",
};
const fetchMock = vi.fn();
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetchMock.mockReset().mockRejectedValue(Error("offline")));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function setup(url = "") {
  const t = withConvex();
  const beat = (worker = first) =>
    t.mutation(api.workerDevices.heartbeat, {
      ...auth,
      machineId: worker.machineId,
      bootId: worker.bootId,
    });
  await beat();
  await beat(second);
  const jobId = await t.mutation(api.jobs.create, { ...auth, type: "paper", url, status: "suggested", createdAt: 1 });
  const job = { jobId, ...auth };
  const claim = { ...job, ...first };
  await t.mutation(api.jobs.setTldr, { ...job, tldr: ["One", "Two", "Three"] });
  await t.mutation(api.summaries.addBatch, { ...job, summaries: [summary] });
  return { t, beat, job, claim, settle: () => t.finishAllScheduledFunctions(vi.runAllTimers) };
}

it("writes a card without requiring a Notion edit and keeps the paper readable while the worker runs", async () => {
  const { t, job, claim, settle } = await setup();
  expect(await t.query(api.paperCards.queue, auth)).toEqual([]);
  await settle();
  expect(await t.query(api.paperCards.queue, auth)).toEqual([job.jobId]);
  expect(await t.mutation(api.paperCards.claim, claim)).toMatchObject({
    title: summary.title,
    summary: summary.summary,
    formula: "x = a+b",
    formulaNote: summary.summary,
  });
  const feed = async () => (await t.query(api.feed.list, auth)).items[0];
  expect((await feed()).card?.map((b) => b.type)).toEqual(["header", "formula", "text", "text", "actions"]);
  expect(await t.mutation(api.paperCards.save, { ...claim, roles, visualCaption: " Sum — $x$. " })).toBe(true);
  const item = await feed();
  expect(item.roles?.problem).toBe("Waste");
  expect(item.card?.map((b) => b.type)).toEqual(["header", "formula", "roles", "actions"]);
  expect(item.card?.[1]).toMatchObject({ caption: "Sum: $x$." });
  expect(item.card?.[2]).toMatchObject({
    items: [
      { label: "Problem" },
      { label: "Motivation" },
      { label: "Method" },
      { label: "Result", text: "Savings: 15%. Only in winter." },
      { label: "Takeaway", text: roles.insight },
    ],
  });
  expect(await t.query(api.paperCards.queue, auth)).toEqual([]);
  expect(await t.mutation(api.paperCards.claim, { ...job, ...second })).toBeNull();
  const [row] = await t.query(api.summaries.listByJob, job);
  await t.mutation(api.summaries.patchScores, { ...auth, summaryId: row._id, reasoning: "New reasoning" });
  expect((await feed()).roles).toEqual(item.roles);
  await t.mutation(api.jobs.retry, job);
  const fresh = await t.run((ctx) => ctx.db.get(job.jobId));
  expect(fresh?.cardRoles).toBeUndefined();
  expect(fresh?.visualCaption).toBeUndefined();
});

it("gives the worker the figure caption and shows one edit with translated labels", async () => {
  const { t, job, claim, settle } = await setup("https://arxiv.org/abs/2501.12345");
  fetchMock
    .mockResolvedValueOnce(
      new Response('<figure class="ltx_figure"><img src="/a"><figcaption>Costs &amp; returns</figcaption></figure>'),
    )
    .mockResolvedValueOnce(
      new Response(Uint8Array.of(71, 73, 70, 56, 57, 97, 0, 4, 0, 2), { headers: { "content-type": "image/gif" } }),
    );
  await settle();
  const input = await t.mutation(api.paperCards.claim, claim);
  expect(input?.figureCaption).toBe("Costs & returns");
  expect(input?.formula).toBeFalsy();
  await t.mutation(api.paperCards.save, { ...claim, roles, visualCaption: "Costs fall." });
  await t.mutation(api.settings.setUiLanguage, { ...auth, uiLanguage: "ko" });
  await connectTestNotion(t);
  const edit = {
    summaryIndex: 0,
    action: "append",
    topic: "costs",
    pageName: "Notes",
    pageId: "page",
    pageUrl: "",
    content: "Cheaper.",
  };
  await t.mutation(api.suggestions.addBatch, { ...job, suggestions: [edit, edit] });
  const [item] = (await t.query(api.feed.list, auth)).items;
  expect(item.figure?.caption).toBe("Costs & returns");
  expect(item.card?.[1]).toMatchObject({ type: "figure", caption: "Costs fall." });
  expect(item.card?.[2]).toMatchObject({ items: ["문제", "동기", "방법", "결과", "통찰"].map((label) => ({ label })) });
  expect(item.card?.[3]).toMatchObject({ type: "diffs", label: "수정 제안 2건", show: 1, total: 2 });
});

it("orders both open ranges together and excludes archived, unfinished and non-paper jobs", async () => {
  const { t, job, settle } = await setup();
  await settle();
  const ids = await t.run(async (ctx) => {
    const insert = (at: number, archived?: boolean) =>
      ctx.db.insert("jobs", {
        type: "paper",
        status: "done",
        tldr: ["Line"],
        url: "",
        createdAt: at,
        archived,
      });
    return [await insert(3), await insert(4, true), await insert(5, false), await insert(6)];
  });
  for (const jobId of ids) await t.mutation(api.summaries.addBatch, { ...auth, jobId, summaries: [summary] });
  await settle();
  await t.mutation(api.jobs.updateType, { ...auth, jobId: ids[3], type: "article" });
  expect(await t.query(api.paperCards.queue, { ...auth, limit: 2 })).toEqual([ids[2], ids[0]]);
  expect(await t.query(api.paperCards.queue, auth)).toEqual([ids[2], ids[0], job.jobId]);
  expect(await t.mutation(api.paperCards.claim, { ...auth, jobId: ids[1], ...first })).toBeNull();
  expect(await t.mutation(api.paperCards.claim, { ...auth, jobId: ids[3], ...first })).toBeNull();
});

it("can reach an older paper past unfinished jobs and papers still waiting on their short summaries", async () => {
  const { t, job, settle } = await setup();
  await settle();
  const later = await t.run(async (ctx) => {
    const ids = [];
    for (let i = 0; i < 105; i++) {
      const jobId = await ctx.db.insert("jobs", {
        type: "paper",
        createdAt: i + 2,
        url: "",
        archived: false,
        status: i % 2 ? "summarizing" : "done",
        tldr: i % 2 ? ["Not ready"] : undefined,
      });
      await ctx.db.insert("summaries", { ...summary, jobId, figuresCheckedAt: 1 });
      ids.push(jobId);
    }
    return ids.at(-1)!;
  });
  await t.mutation(api.summaryAggregates.repair, { ...auth, type: "paper", batch: 110 });
  expect(await t.query(api.paperCards.queue, auth)).toEqual([job.jobId]);
  await t.mutation(api.jobs.setTldr, { ...auth, jobId: later, tldr: ["Ready"] });
  expect(await t.query(api.paperCards.queue, auth)).toEqual([later, job.jobId]);
  await t.mutation(api.jobs.clearAllTldr, { ...auth, type: "paper" });
  expect(await t.query(api.paperCards.queue, auth)).toEqual([]);
});

it("can start again after an image recheck interrupted the previous caption", async () => {
  const { t, job, claim, settle } = await setup();
  await settle();
  expect(await t.mutation(api.paperCards.claim, claim)).toBeTruthy();
  await t.mutation(internal.figures.recheck, { jobId: job.jobId });
  expect(await t.query(api.paperCards.wanted, claim)).toBe(false);
  await settle();
  expect(await t.query(api.paperCards.queue, auth)).toEqual([job.jobId]);
  expect(await t.mutation(api.paperCards.save, { ...claim, roles })).toBe(false);
});

it("reclaims a lost worker's card and ignores late writes and releases", async () => {
  const { t, job, claim, beat, settle } = await setup();
  await settle();
  await t.mutation(api.paperCards.claim, claim);
  const takeover = { ...job, ...second };
  expect(await t.mutation(api.paperCards.claim, takeover)).toBeNull();
  expect(await t.query(api.paperCards.queue, auth)).toEqual([]);
  vi.advanceTimersByTime(4 * 60_000);
  await beat(second);
  expect(await t.mutation(api.paperCards.claim, claim)).toBeNull();
  expect(await t.mutation(api.paperCards.claim, takeover)).toBeTruthy();
  await t.mutation(api.paperCards.release, claim);
  expect(await t.mutation(api.paperCards.save, { ...claim, roles })).toBe(false);
  expect(await t.query(api.paperCards.wanted, takeover)).toBe(true);
  await t.mutation(api.jobs.archive, job);
  expect(await t.query(api.paperCards.wanted, takeover)).toBe(false);
  await t.mutation(api.jobs.unarchive, job);
  expect(await t.mutation(api.paperCards.save, { ...takeover, roles })).toBe(false);
  expect(await t.query(api.paperCards.queue, auth)).toEqual([job.jobId]);
});

it("backs off after failure, but a new summary can start immediately on the same worker", async () => {
  const { t, job, claim, beat, settle } = await setup();
  await settle();
  await t.mutation(api.paperCards.claim, claim);
  await expect(t.mutation(api.paperCards.save, { ...claim, roles: { problem: " " } })).rejects.toThrow();
  await t.mutation(api.paperCards.release, claim);
  expect(await t.query(api.paperCards.queue, auth)).toEqual([]);
  expect(await t.mutation(api.paperCards.claim, claim)).toBeNull();
  vi.advanceTimersByTime(15 * 60_000);
  await beat();
  expect(await t.mutation(api.paperCards.claim, claim)).toBeTruthy();
  await t.mutation(api.summaries.addBatch, { ...job, summaries: [{ ...summary, index: -1, summary: "New paper." }] });
  await settle();
  const next = { ...claim, attempt: "next" };
  expect(await t.mutation(api.paperCards.claim, next)).toMatchObject({ summary: "New paper." });
  expect(await t.mutation(api.paperCards.save, { ...claim, roles })).toBe(false);
  expect(await t.mutation(api.paperCards.save, { ...next, roles, visualCaption: "No image" })).toBe(true);
  expect((await t.query(api.feed.list, auth)).items[0].visualCaption).toBeUndefined();
});

it("requires authentication for every step", async () => {
  const { t, job } = await setup();
  const input = { jobId: job.jobId, ...first };
  await expect(t.query(api.paperCards.queue, {})).rejects.toThrow(/auth required/);
  await expect(t.mutation(api.paperCards.claim, input)).rejects.toThrow(/auth required/);
  await expect(t.query(api.paperCards.wanted, input)).rejects.toThrow(/auth required/);
  await expect(t.mutation(api.paperCards.save, { ...input, roles })).rejects.toThrow(/auth required/);
  await expect(t.mutation(api.paperCards.release, input)).rejects.toThrow(/auth required/);
});
