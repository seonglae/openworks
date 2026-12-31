import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { auth, connectTestNotion, withConvex } from "./harness.setup";

const deliver = vi.hoisted(() => vi.fn());
vi.mock("../pushNode", async () => {
  const { internalAction } = await import("../_generated/server");
  return { broadcast: internalAction(async (_, notice) => deliver(notice)) };
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  deliver.mockClear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const edit = {
  summaryIndex: 0,
  topic: "Notes",
  pageName: "Index",
  pageId: "index",
  pageUrl: "",
  action: "append",
  content: "An idea",
};
const story = {
  index: 0,
  title: "Story",
  category: "News",
  summary: "Summary",
  keywords: [],
  url: "",
  articleScores: { evidence: 8, logic: 8, objectivity: 8, novelty: 8, clarity: 8, impact: 8, overall: 8.5 },
};
const paper = {
  ...story,
  scores: { soundness: 8, originality: 8, experiments: 8, clarity: 8, impact: 8, significance: 8, overall: 8.5 },
};

function setup() {
  const t = withConvex();
  const job = (title: string, status: Doc<"jobs">["status"], type: Doc<"jobs">["type"] = "newsletter") =>
    t.mutation(api.jobs.create, { ...auth, type, status, title, url: "" });
  // An edit is kept only while Notion is connected.
  let connected: ReturnType<typeof connectTestNotion> | undefined;
  const suggest = async (jobId: Id<"jobs">, suggestions = [edit, edit]) => {
    await (connected ??= connectTestNotion(t));
    return await t.mutation(api.suggestions.addBatch, { ...auth, jobId, suggestions });
  };
  const recommend = (jobId: Id<"jobs">) => t.mutation(api.summaries.addBatch, { ...auth, jobId, summaries: [story] });
  const pending = () => t.run((ctx) => ctx.db.query("pendingNotifications").collect());
  const settle = () => t.finishAllScheduledFunctions(vi.runAllTimers);
  return { t, job, suggest, recommend, pending, settle };
}

it.each(["suggested", "done", "error", "pending", "executing"] as const)(
  "sends one mixed notice when the last summary moves to %s",
  async (status) => {
    const { t, job, suggest, recommend, pending, settle } = setup();
    const issue = await job("Weekly", "suggesting");
    const article = await job("Analysis", "summarizing", "article");
    await job("For later", "pending");
    await suggest(issue);
    await recommend(article);
    await settle();
    expect(deliver).not.toHaveBeenCalled();
    expect(await pending()).toHaveLength(2);
    await t.mutation(api.jobs.updateStatus, { ...auth, jobId: article, status });
    await settle();
    expect(deliver).toHaveBeenCalledExactlyOnceWith({
      title: "1 suggestion · 1 recommendation ready",
      body: "Weekly · Analysis",
      url: "/",
    });
    expect(await pending()).toEqual([]);
  },
);

it("counts items with edits, in the order they finished, and uses the display language at delivery", async () => {
  const { t, job, suggest, settle } = setup();
  const last = await job("Last", "suggesting");
  await suggest(await job("First", "suggesting"));
  await settle();
  expect(deliver).not.toHaveBeenCalled();
  await suggest(last);
  await t.mutation(api.settings.setUiLanguage, { ...auth, uiLanguage: "ko" });
  await settle();
  expect(deliver).toHaveBeenCalledExactlyOnceWith({ title: "제안 2건 준비됨", body: "First · Last", url: "/" });
});

it("ignores archived work and a late batch of edits for an archived item", async () => {
  const { t, job, suggest, settle } = setup();
  const archived = await job("Old", "suggesting");
  await t.run((ctx) => ctx.db.patch(archived, { archived: true }));
  const visible = await job("New", "suggesting");
  await suggest(visible, [edit]);
  await settle();
  expect(deliver).toHaveBeenCalledExactlyOnceWith({
    title: "1 suggestion to review",
    body: "New",
    url: `/?item=${visible}&step=suggestion`,
  });
  await suggest(archived);
  await settle();
  expect(deliver).toHaveBeenCalledTimes(1);
});

it.each(["empty", "duplicate"] as const)("releases a single edit notice after a final %s batch", async (kind) => {
  const { t, job, suggest, settle } = setup();
  const first = await job("Review", "summarizing");
  const last = await job("Last", "suggesting");
  await suggest(first);
  if (kind === "duplicate") await t.run((ctx) => ctx.db.patch(last, { suggestedNotifiedAt: Date.now() }));
  await suggest(last, kind === "empty" ? [] : [edit]);
  await settle();
  expect(deliver).toHaveBeenCalledExactlyOnceWith({
    title: "2 suggestions to review",
    body: "Review",
    url: `/?item=${first}&step=suggestion`,
  });
  await suggest(first);
  await settle();
  expect(deliver).toHaveBeenCalledTimes(1);
});

it("keeps the item link for each kind without repeating the recommendation", async () => {
  const { t, job, suggest, recommend, settle } = setup();
  await t.mutation(api.settings.setUiLanguage, { ...auth, uiLanguage: "ko" });
  const id = await job("A story", "done", "article");
  await recommend(id);
  await settle();
  expect(deliver).toHaveBeenCalledExactlyOnceWith({
    title: "추천 아티클 · 8.5",
    body: "A story",
    url: `/?item=${id}`,
  });
  await recommend(id);
  await suggest(id);
  await settle();
  expect(deliver).toHaveBeenCalledTimes(2);
  expect(deliver).toHaveBeenLastCalledWith({
    title: "검토할 제안 2건",
    body: "A story",
    url: `/?item=${id}&step=suggestion`,
  });
});

it.each([
  ["en", "20 recommendations ready", "+17 more"],
  ["ko", "추천 20건 준비됨", "외 17건"],
] as const)("sends twenty waiting notices in %s even while another job runs", async (uiLanguage, title, more) => {
  const { t, job, recommend, settle, pending } = setup();
  await job("Working", "summarizing");
  for (let n = 1; n < 20; n++) await recommend(await job(String(n), "done", "article"));
  await settle();
  expect(deliver).not.toHaveBeenCalled();
  expect(await pending()).toHaveLength(19);
  await recommend(await job("20", "done", "article"));
  await t.mutation(api.settings.setUiLanguage, { ...auth, uiLanguage });
  await settle();
  expect(deliver).toHaveBeenCalledExactlyOnceWith({ title, body: `1 · 2 · 3 · ${more}`, url: "/" });
  expect(await pending()).toEqual([]);
});

it("sends once even if more than one completion requested delivery", async () => {
  const { job, suggest, pending, settle } = setup();
  await suggest(await job("One", "done"));
  await suggest(await job("Two", "done"));
  await settle();
  expect(deliver).toHaveBeenCalledExactlyOnceWith({ title: "2 suggestions ready", body: "One · Two", url: "/" });
  expect(await pending()).toEqual([]);
});

it("holds a newly queued score if an earlier completion already scheduled a flush", async () => {
  const { t, job, suggest, recommend, settle } = setup();
  await suggest(await job("Weekly", "suggesting"));
  const jobId = await job("Story", "summarizing", "article");
  await recommend(jobId);
  await settle();
  expect(deliver).not.toHaveBeenCalled();
  await t.mutation(api.jobs.updateStatus, { ...auth, jobId, status: "done" });
  await settle();
  expect(deliver).toHaveBeenCalledExactlyOnceWith({
    title: "1 suggestion · 1 recommendation ready",
    body: "Weekly · Story",
    url: "/",
  });
});

it("removing the last active paper clears its topic and sends only the other item's notice", async () => {
  const { t, job, suggest, pending, settle } = setup();
  const jobId = await job("Geometry", "summarizing", "paper");
  await t.mutation(api.summaries.addBatch, { ...auth, jobId, summaries: [paper] });
  const [summary] = await t.query(api.summaries.listByJob, { ...auth, jobId });
  await t.mutation(api.embeddings.setEmbedding, {
    ...auth,
    targetTable: "summaries",
    targetId: summary._id,
    vec: Array(384).fill(1),
  });
  const issue = await job("Weekly", "suggesting");
  await suggest(issue, [edit]);
  await settle();
  const topics = () => t.query(api.topics.list, { ...auth, kind: "paper" });
  expect(await topics()).toMatchObject([{ count: 1, recent: [{ jobId }] }]);
  expect(await pending()).toHaveLength(2);

  await t.mutation(api.jobs.remove, { ...auth, jobId });
  await settle();
  expect(await topics()).toEqual([]);
  expect(deliver).toHaveBeenCalledExactlyOnceWith({
    title: "1 suggestion to review",
    body: "Weekly",
    url: `/?item=${issue}&step=suggestion`,
  });
});

it.each(["resetByIds", "resetAllPastePapers", "resetUnarchivedPastePapers", "reconcileMismatched"] as const)(
  "%s sends only unaffected notices and lets the new results notify again",
  async (operation) => {
    const { t, job, suggest, pending, settle } = setup();
    const jobId = await job("Geometry", "summarizing", "paper");
    await t.mutation(api.jobs.setContent, { ...auth, jobId, content: "Field observations. ".repeat(10) });
    const score = () => t.mutation(api.summaries.addBatch, { ...auth, jobId, summaries: [paper] });
    await score();
    const edits = await job("Topology", "suggesting", "paper");
    await t.mutation(api.jobs.setContent, { ...auth, jobId: edits, content: "Field observations. ".repeat(10) });
    await t.mutation(api.summaries.addBatch, { ...auth, jobId: edits, summaries: [story] });
    await suggest(edits);
    const issue = await job("Weekly", "suggesting");
    await suggest(issue);
    expect(await pending()).toHaveLength(3);
    if (operation === "resetByIds") await t.mutation(api.summaries.resetByIds, { ...auth, jobIds: [edits, jobId] });
    else {
      if (operation === "resetAllPastePapers") {
        await t.mutation(api.summaries.resetAllPastePapers, { ...auth, dryRun: true });
        expect(await pending()).toHaveLength(3);
      }
      await t.mutation(api.summaries[operation], auth);
    }
    await settle();
    expect(deliver).toHaveBeenCalledExactlyOnceWith({
      title: "2 suggestions to review",
      body: "Weekly",
      url: `/?item=${issue}&step=suggestion`,
    });
    await suggest(edits, [edit]);
    await score();
    expect(await pending()).toMatchObject([
      { jobId: edits, title: "1 suggestion to review" },
      { jobId, title: "Recommended paper · 8.5" },
    ]);
  },
);

it.each(["resetArchivedPastePapers", "resetAllPastePapers", "reconcileMismatched"] as const)(
  "%s returns an archived paper to the active count and only announces the new edits",
  async (operation) => {
    const { t, job, suggest, settle } = setup();
    const jobId = await job("Geometry", "suggesting", "paper");
    await t.mutation(api.jobs.setContent, { ...auth, jobId, content: "Field observations. ".repeat(10) });
    await t.mutation(api.summaries.addBatch, { ...auth, jobId, summaries: [story] });
    await suggest(jobId);
    await t.mutation(api.jobs.archive, { ...auth, jobId });
    const count = async (archived: boolean) =>
      (await t.query(api.flow.counts, { ...auth, kind: "paper", archived })).total;
    expect(await count(true)).toBe(1);

    await t.mutation(api.summaries[operation], auth);
    expect(await count(true)).toBe(0);
    expect(await count(false)).toBe(1);
    await settle();
    expect(deliver).not.toHaveBeenCalled();
    await suggest(jobId, [edit]);
    await settle();
    expect(deliver).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ title: "1 suggestion to review", url: `/?item=${jobId}&step=suggestion` }),
    );
  },
);

it("restoring summaries releases waiting edits and drops only the replaced scores", async () => {
  const { t, job, suggest, recommend, settle } = setup();
  const last = await job("Last", "summarizing", "article");
  const jobId = await job("Story", "summarizing", "article");
  await recommend(jobId);
  await suggest(jobId);
  await t.mutation(api.summaries.restoreBulk, {
    ...auth,
    entries: [
      { jobId, summaries: [] },
      { jobId: last, summaries: [] },
    ],
  });
  await settle();
  expect(deliver).toHaveBeenCalledExactlyOnceWith({
    title: "2 suggestions to review",
    body: "Story",
    url: `/?item=${jobId}&step=suggestion`,
  });
  expect((await t.run((ctx) => ctx.db.get(jobId)))?.recommendedNotifiedAt).toBeUndefined();
});

it.each(["retry", "archive"] as const)(
  "can announce fresh results after %s discards both waiting notices",
  async (operation) => {
    const { t, job, suggest, recommend, settle } = setup();
    const last = await job("Last", "summarizing");
    const jobId = await job("First", "summarizing", "article");
    await recommend(jobId);
    await suggest(jobId);
    await t.mutation(api.jobs[operation], { ...auth, jobId });
    if (operation === "archive") await t.mutation(api.jobs.unarchive, { ...auth, jobId });
    await suggest(last, []);
    await settle();
    expect(deliver).not.toHaveBeenCalled();

    await t.mutation(api.jobs.updateTitle, { ...auth, jobId, title: "New result" });
    await recommend(jobId);
    await settle();
    expect(deliver).toHaveBeenCalledExactlyOnceWith({
      title: "Recommended article · 8.5",
      body: "New result",
      url: `/?item=${jobId}`,
    });
    await suggest(jobId, [edit]);
    await settle();
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(deliver).toHaveBeenLastCalledWith({
      title: "1 suggestion to review",
      body: "New result",
      url: `/?item=${jobId}&step=suggestion`,
    });
  },
);

it("notifies once about replacement edits even when the previous notice went out before Re-process", async () => {
  const { t, job, suggest, settle } = setup();
  const jobId = await job("Weekly", "suggesting");
  await suggest(jobId);
  await settle();
  expect(deliver).toHaveBeenCalledTimes(1);

  await t.mutation(api.jobs.retry, { ...auth, jobId });
  await suggest(jobId, [{ ...edit, content: "A new idea" }]);
  await settle();
  expect(deliver).toHaveBeenCalledTimes(2);
  expect(deliver).toHaveBeenLastCalledWith({
    title: "1 suggestion to review",
    body: "Weekly",
    url: `/?item=${jobId}&step=suggestion`,
  });
  await suggest(jobId, [edit]);
  await settle();
  expect(deliver).toHaveBeenCalledTimes(2);
});

it("keeps a sent recommendation when retry discards only the waiting edits", async () => {
  const { t, job, suggest, recommend, settle } = setup();
  const jobId = await job("Story", "done", "article");
  await recommend(jobId);
  await settle();
  expect(deliver).toHaveBeenCalledTimes(1);
  const last = await job("Last", "suggesting");
  await suggest(jobId);
  await t.mutation(api.jobs.retry, { ...auth, jobId });
  await recommend(jobId);
  await suggest(jobId, [edit]);
  await suggest(last, []);
  await settle();
  expect(deliver).toHaveBeenCalledTimes(2);
  expect(deliver).toHaveBeenLastCalledWith({
    title: "1 suggestion to review",
    body: "Story",
    url: `/?item=${jobId}&step=suggestion`,
  });
});

it.each(["retryArxivPapersWithoutContent", "restoreArchiveExcept", "resetArchivedPastePapers"] as const)(
  "withdraws a queued recommendation when %s resets or archives its paper",
  async (operation) => {
    const { t, job, suggest, settle } = setup();
    const last = await job("Last", "suggesting");
    const jobId = await job("Paper", "pending", "paper");
    await t.mutation(api.summaries.addBatch, { ...auth, jobId, summaries: [paper] });
    if (operation === "retryArxivPapersWithoutContent") {
      await t.mutation(api.jobs.setUrl, { ...auth, jobId, url: "https://arxiv.org/abs/2406.1" });
      await t.mutation(api.jobs.retryArxivPapersWithoutContent, auth);
    } else if (operation === "restoreArchiveExcept") {
      await t.mutation(api.summaries.restoreArchiveExcept, { ...auth, keepIds: [] });
    } else {
      await t.run((ctx) => ctx.db.patch(jobId, { archived: true, content: "Field observations. ".repeat(10) }));
      await t.mutation(api.summaries.resetArchivedPastePapers, auth);
    }
    await suggest(last, []);
    await settle();
    expect(deliver).not.toHaveBeenCalled();
    expect((await t.run((ctx) => ctx.db.get(jobId)))?.recommendedNotifiedAt).toBeUndefined();
  },
);

it("drops a failed attempt's high score before the next provider scores the item lower", async () => {
  const { t, job, recommend, settle } = setup();
  const worker = { ...auth, machineId: "worker", bootId: "one" };
  await t.mutation(api.workerDevices.heartbeat, { ...worker, providers: [{ name: "claude", ready: true }] });
  const jobId = await job("Story", "pending", "article");
  await t.mutation(api.jobs.claimJob, { ...worker, jobId, order: ["claude"], provider: "claude" });
  await recommend(jobId);
  expect(await t.mutation(api.jobs.beginAttempt, { ...worker, jobId, provider: "codex" })).toBe(true);
  expect(await t.run((ctx) => ctx.db.get(jobId))).toMatchObject({ summaryCount: 0, summaryScores: [] });
  expect(await t.query(api.flow.counts, { ...auth, kind: "article" })).toMatchObject({
    total: 1,
    providers: { codex: 1 },
  });
  const articleScores = { ...story.articleScores, overall: 7 };
  await t.mutation(api.summaries.addBatch, { ...auth, jobId, summaries: [{ ...story, articleScores }] });
  await t.mutation(api.jobs.updateStatus, { ...worker, jobId, status: "done" });
  await settle();
  expect(deliver).not.toHaveBeenCalled();
  const [summary] = await t.query(api.summaries.listByJob, { ...auth, jobId });
  await t.mutation(api.summaries.patchScores, {
    ...auth,
    summaryId: summary._id,
    articleScores: { ...articleScores, overall: 9 },
  });
  await settle();
  expect(deliver).toHaveBeenCalledExactlyOnceWith({
    title: "Recommended article · 9.0",
    body: "Story",
    url: `/?item=${jobId}`,
  });
});

it.each(["archive", "remove", "retry", "rejectAll"] as const)(
  "leaves out edits that no longer need a decision after %s",
  async (operation) => {
    const { t, job, suggest, settle } = setup();
    const last = await job("Last", "suggesting");
    const jobId = await job("Earlier", "suggesting");
    await suggest(jobId);
    if (operation === "rejectAll") await t.mutation(api.suggestions.rejectAll, { ...auth, jobId });
    else await t.mutation(api.jobs[operation], { ...auth, jobId });
    await suggest(last, [edit]);
    await settle();
    expect(deliver).toHaveBeenCalledExactlyOnceWith({
      title: "1 suggestion to review",
      body: "Last",
      url: `/?item=${last}&step=suggestion`,
    });
  },
);

it("keeps a waiting recommendation when the edits on that item are resolved", async () => {
  const { t, job, suggest, recommend, settle } = setup();
  const last = await job("Last", "suggesting");
  const jobId = await job("Story", "summarizing", "article");
  await recommend(jobId);
  await suggest(jobId);
  await t.mutation(api.suggestions.rejectAll, { ...auth, jobId });
  await suggest(last, []);
  await settle();
  expect(deliver).toHaveBeenCalledExactlyOnceWith({
    title: "Recommended article · 8.5",
    body: "Story",
    url: `/?item=${jobId}`,
  });
});

it.each(["release", "requeueOrphans", "finishClosedPR", "retry", "archive", "remove"] as const)(
  "a notice does not get stuck when %s stops the last job",
  async (operation) => {
    const { t, job, suggest, settle } = setup();
    const worker = { ...auth, machineId: "worker", bootId: "one" };
    const heartbeat = { ...worker, providers: [{ name: "claude", ready: true }] };
    await t.mutation(api.workerDevices.heartbeat, heartbeat);
    const jobId = await job("Working", "pending", "pr-fix");
    const claim = { ...worker, jobId, order: ["claude"] };
    await t.mutation(api.jobs.claimJob, { ...claim, provider: "claude" });
    const review = await job("Issue", "suggesting");
    await suggest(review, [edit]);
    await settle();
    expect(deliver).not.toHaveBeenCalled();
    if (operation === "release") await t.mutation(api.jobs.release, { ...claim, reason: "retry" });
    else if (operation === "requeueOrphans") {
      await t.mutation(api.workerDevices.heartbeat, { ...heartbeat, bootId: "two" });
      await t.mutation(api.jobs.requeueOrphans, { ...worker, bootId: "two" });
    } else if (operation === "finishClosedPR") {
      await t.mutation(api.jobs.finishClosedPR, { ...worker, jobId, content: "Closed" });
    } else await t.mutation(api.jobs[operation], { ...auth, jobId });
    await settle();
    expect(deliver).toHaveBeenCalledExactlyOnceWith({
      title: "1 suggestion to review",
      body: "Issue",
      url: `/?item=${review}&step=suggestion`,
    });
  },
);
