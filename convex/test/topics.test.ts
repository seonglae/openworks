import { activeEmbedModel, embedScope } from "@openworks/domain";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { auth, withConvex } from "./harness.setup";

type Test = ReturnType<typeof withConvex>;
const papers = { ...auth, kind: "paper" as const };
const articles = { ...auth, kind: "article" as const };
const model = activeEmbedModel(process.env);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const settle = (t: Test) => t.finishAllScheduledFunctions(vi.runAllTimers);
async function seed(t: Test, createdAt: number, fields: Partial<Doc<"jobs">> = {}, keywords = ["Soil"]) {
  return t.run(async (ctx) => {
    const title = "Study " + createdAt;
    const jobId = await ctx.db.insert("jobs", {
      url: "",
      status: "done",
      type: "paper",
      title,
      createdAt,
      archived: false,
      ...fields,
    });
    const summaryId = await ctx.db.insert("summaries", {
      jobId,
      title,
      url: "",
      category: "Research",
      index: 0,
      summary: "Seasonal changes",
      keywords,
      figuresCheckedAt: 1,
    });
    return { jobId, summaryId };
  });
}

async function embed(t: Test, summaryId: Id<"summaries">, direction = [1], width = 640, name = model) {
  const vec = Array.from({ length: width }, (_, i) => direction[i] ?? 0);
  await t.mutation(api.embeddings.setEmbedding, {
    ...auth,
    targetTable: "summaries",
    targetId: summaryId,
    model: name,
    vec,
  });
  await settle(t);
}

it("groups active summary writes by kind and model, keeping members in creation order and full text off the wire", async () => {
  const t = withConvex();
  const older = await seed(t, 1, { archived: undefined, title: undefined, content: "a".repeat(119) + "🍎 more" });
  const newer = await seed(t, 3);
  const separate = await seed(t, 5, {}, ["Streams"]);
  const article = await seed(t, 2, { type: "article" });
  const newsletter = await seed(t, 4, { type: "newsletter" });
  await embed(t, older.summaryId, [1], 384, "other");
  await embed(t, newsletter.summaryId);
  expect(await t.query(api.topics.list, papers)).toEqual([]);
  await embed(t, newer.summaryId);
  await embed(t, older.summaryId, [1, 0.2]);
  await embed(t, separate.summaryId, [0, 1]);
  await embed(t, article.summaryId, [1], 384);
  const cards = await t.query(api.topics.list, papers);
  expect(cards.map((c) => [c.label, c.count])).toEqual([
    ["Streams", 1],
    ["Soil", 2],
  ]);
  const card = cards[1];
  expect(card).not.toHaveProperty("centroid");
  expect(card).not.toHaveProperty("sample");
  expect(card.recent.map((item) => item.title)).toEqual(["Study 3", "Study 1"]);
  expect((await t.query(api.topics.list, articles))[0]._id).not.toBe(card._id);
  const members = await t.query(api.topics.members, { ...auth, topicId: card._id });
  expect(members.map((j) => j._id)).toEqual([newer.jobId, older.jobId]);
  expect(members[1].contentPreview).toBe("a".repeat(119));
  expect(members[1]).not.toHaveProperty("content");
  vi.stubEnv("OPENWORKS_EMBED_MODEL", "other");
  expect(await t.query(api.topics.list, papers)).toEqual([]);
  expect(await t.query(api.topics.members, { ...auth, topicId: card._id })).toEqual([]);
  await embed(t, older.summaryId, [1], 384, "other");
  const [moved] = await t.query(api.topics.list, papers);
  expect(moved._id).not.toBe(card._id);
  expect((await t.run((ctx) => ctx.db.get(card._id)))?.count).toBe(1);
});

it("searches titles, summaries, chat and optional full text within one topic and archive state", async () => {
  const t = withConvex();
  const one = await seed(t, 1, { content: "Rain gauge" });
  const two = await seed(t, 2);
  const other = await seed(t, 3);
  const saved = await seed(t, 4, { archived: true });
  await t.run((ctx) =>
    ctx.db.insert("chats", { jobId: one.jobId, role: "user", content: "River levels", createdAt: 8 }),
  );
  for (const item of [one, two, saved]) await embed(t, item.summaryId);
  await embed(t, other.summaryId, [0, 1]);
  const [topic] = await t.query(api.topics.list, papers);
  const search = async (query: string, archived = false, includeContent = false) => {
    const rows = await t.query(api.topics.members, { ...auth, topicId: topic._id, archived, query, includeContent });
    return rows.map((job) => job._id);
  };
  expect(await search("Study 2")).toEqual([two.jobId]);
  expect(await search("Seasonal changes")).toEqual([two.jobId, one.jobId]);
  expect(await search("seasonal", true)).toEqual([saved.jobId]);
  expect(await search(" RIVER ")).toEqual([one.jobId]);
  expect(await search("Rain gauge")).toEqual([]);
  expect(await search("Rain gauge", false, true)).toEqual([one.jobId]);
});

it("keeps topic previews, members and searches in step with the agents and archive selected", async () => {
  const t = withConvex();
  const first = await seed(t, 1, { provider: "claude", archived: undefined });
  const second = await seed(t, 2, { provider: "codex" });
  const third = await seed(t, 3, { provider: "gemini" });
  const unknown = await seed(t, 4);
  for (const item of [first, second, third, unknown]) await embed(t, item.summaryId);
  const providers = ["claude", "codex", "claude"];
  const cards = (archived: boolean) => t.query(api.topics.list, { ...papers, archived, providers });
  const [card] = await cards(false);
  expect(card.count).toBe(2);
  expect(card.recent.map((row) => row.jobId)).toEqual([second.jobId, first.jobId]);
  const topic = { ...auth, topicId: card._id, providers };
  expect((await t.query(api.topics.members, topic)).map((j) => j._id)).toEqual([second.jobId, first.jobId]);
  await t.mutation(api.jobs.archive, { ...auth, jobId: second.jobId });
  expect(await cards(false)).toMatchObject([{ count: 1, archivedCount: 1, lastActivityAt: 1 }]);
  expect(await cards(true)).toMatchObject([{ count: 1, archivedCount: 1, lastActivityAt: 2 }]);
  const search = { ...topic, query: "seasonal" };
  expect(await t.query(api.topics.members, search)).toMatchObject([{ _id: first.jobId }]);
  expect(await t.query(api.topics.members, { ...search, archived: true })).toMatchObject([{ _id: second.jobId }]);
  await t.mutation(api.jobs.setProvider, { ...auth, jobId: first.jobId, provider: "gemini" });
  expect(await cards(false)).toMatchObject([{ count: 0, recent: [] }]);
  expect(await t.query(api.topics.members, search)).toEqual([]);
  expect(await t.query(api.topics.members, { ...topic, providers: [] })).toHaveLength(3);
});

it("reads agent counts and older titles from the topic without fetching every paper body", async () => {
  const t = withConvex();
  for (let i = 1; i <= 44; i++) {
    const { summaryId } = await seed(t, i, { provider: i <= 4 ? "claude" : "codex" });
    await embed(t, summaryId);
  }
  const args = { ...papers, archived: false, providers: ["claude"] };
  const cards = () =>
    t.query((ctx) => ctx.runQuery(api.topics.list, args, { transactionLimits: { documentsRead: 2 } }));
  const [card] = await cards();
  expect(card.count).toBe(4);
  expect(card.recent.map((row) => row.title)).toEqual(["Study 4", "Study 3", "Study 2"]);
  const members = await t.query((ctx) =>
    ctx.runQuery(
      api.topics.members,
      { ...auth, topicId: card._id, providers: args.providers },
      {
        transactionLimits: { documentsRead: 5 },
      },
    ),
  );
  expect(members.map((row) => row.title)).toEqual(["Study 4", "Study 3", "Study 2", "Study 1"]);
  await t.mutation(api.jobs.archive, { ...auth, jobId: card.recent[0].jobId });
  const [after] = await cards();
  expect(after.count).toBe(3);
  expect(after.recent.map((row) => row.title)).toEqual(["Study 3", "Study 2", "Study 1"]);
});

it("uses all embedded summaries once per job and refreshes the preview without adding votes on a retry", async () => {
  const t = withConvex();
  const { jobId, summaryId } = await seed(t, 1);
  const other = await t.run((ctx) =>
    ctx.db.insert("summaries", {
      jobId,
      index: 1,
      title: "Second",
      url: "",
      summary: "Rain",
      keywords: ["Water"],
      category: "Research",
    }),
  );
  for (const [id, v] of [
    [summaryId, [1, 0]],
    [other, [0, 1]],
  ] as const) {
    await t.mutation(api.embeddings.setEmbedding, {
      ...auth,
      targetTable: "summaries",
      targetId: id,
      vec: [...v, ...Array(382).fill(0)],
    });
  }
  await settle(t);
  const [card] = await t.query(api.topics.list, papers);
  const before = await t.run((ctx) => ctx.db.get(card._id));
  expect(before?.centroid[0]).toBeCloseTo(Math.SQRT1_2);
  expect(before?.centroid[1]).toBeCloseTo(Math.SQRT1_2);
  await embed(t, other, [0, 1], 384);
  await t.mutation(api.jobs.updateTitle, { ...auth, jobId, title: "New title" });
  expect(await t.query(api.topics.list, papers)).toMatchObject([{ count: 1, recent: [{ title: "New title" }] }]);
  expect((await t.run((ctx) => ctx.db.get(card._id)))?.centroid).toEqual(before?.centroid);
  expect(await t.run((ctx) => ctx.db.query("topicSpaces").unique())).toMatchObject({ seen: 1 });
});

it("keeps archive counts, previews and rows in step through repeated actions, retyping, retries and deletion", async () => {
  const t = withConvex();
  const one = await seed(t, 1);
  const two = await seed(t, 2);
  await embed(t, one.summaryId);
  await embed(t, two.summaryId);
  const [card] = await t.query(api.topics.list, papers);
  const topic = { ...auth, topicId: card._id };
  const job = { ...auth, jobId: two.jobId };
  for (let i = 0; i < 2; i++) await t.mutation(api.jobs.archive, job);
  expect(await t.query(api.topics.list, { ...papers, archived: false })).toMatchObject([
    { count: 1, archivedCount: 1, recent: [{ jobId: one.jobId }] },
  ]);
  expect(await t.query(api.topics.list, { ...papers, archived: true })).toMatchObject([
    { recent: [{ jobId: two.jobId }] },
  ]);
  expect(await t.query(api.topics.members, topic)).toMatchObject([{ _id: one.jobId }]);
  expect(await t.query(api.topics.members, { ...topic, archived: true })).toMatchObject([{ _id: two.jobId }]);
  for (let i = 0; i < 2; i++) await t.mutation(api.jobs.unarchive, job);
  expect(await t.query(api.topics.list, papers)).toMatchObject([{ count: 2, archivedCount: 0 }]);
  await t.mutation(api.jobs.updateType, { ...job, type: "article" });
  await settle(t);
  expect(await t.query(api.topics.list, papers)).toMatchObject([{ count: 1, lastActivityAt: 1 }]);
  expect(await t.query(api.topics.list, articles)).toMatchObject([{ count: 1 }]);
  await t.mutation(api.jobs.remove, job);
  expect(await t.query(api.topics.list, articles)).toEqual([]);
  await t.mutation(api.jobs.retry, { ...auth, jobId: one.jobId });
  expect(await t.query(api.topics.list, papers)).toEqual([]);
  expect(await t.query(api.topics.members, topic)).toEqual([]);
});

it("removes a reset paper from the correct side of its topic", async () => {
  const t = withConvex();
  const active = await seed(t, 1);
  const pending = await seed(t, 2, { status: "pending" });
  await embed(t, active.summaryId);
  await embed(t, pending.summaryId);
  await t.mutation(api.summaries.restoreArchiveExcept, { ...auth, keepIds: [] });
  expect(await t.query(api.topics.list, papers)).toMatchObject([{ count: 1, archivedCount: 1 }]);
  expect(await t.query(api.flow.counts, { ...papers, archived: true })).toMatchObject({ total: 1 });
  await t.mutation(api.summaries.resetByIds, { ...auth, jobIds: [pending.jobId] });
  expect(await t.query(api.topics.list, papers)).toMatchObject([{ count: 1, archivedCount: 0 }]);
  expect(await t.query(api.flow.counts, { ...papers, archived: true })).toMatchObject({ total: 0 });
  expect(await t.query(api.flow.counts, papers)).toMatchObject({ total: 2 });
});

it("drops the topic when the last embedded summary is removed and reassigns it when another is ready", async () => {
  const t = withConvex();
  const { jobId, summaryId } = await seed(t, 12);
  const next = await t.run((ctx) =>
    ctx.db.insert("summaries", {
      jobId,
      index: 1,
      title: "Water",
      keywords: ["Water"],
      summary: "Rivers",
      url: "",
      category: "Reading",
      figuresCheckedAt: 1,
    }),
  );
  await embed(t, summaryId);
  expect(await t.query(api.topics.list, papers)).toHaveLength(1);
  await t.mutation(api.summaries.remove, { ...auth, summaryId });
  await settle(t);
  expect(await t.query(api.topics.list, papers)).toEqual([]);
  expect((await t.run((ctx) => ctx.db.get(jobId)))?.topicId).toBeUndefined();
  await embed(t, next);
  expect(await t.query(api.topics.list, papers)).toMatchObject([{ label: "Water", count: 1 }]);
});

async function stored(t: Test, createdAt: number, vec: number[], archived = false) {
  const { jobId, summaryId } = await seed(t, createdAt, { archived });
  await t.run((ctx) =>
    ctx.db.insert("embeddings", {
      targetTable: "summaries",
      targetId: summaryId,
      model,
      scope: embedScope(model, "summaries"),
      vec,
      createdAt,
    }),
  );
  return jobId;
}

it("reads past the card sample and previews an older item archived on its own", async () => {
  const t = withConvex();
  const old = await stored(t, 0, [1, 0]);
  for (let i = 1; i <= 42; i++) await stored(t, i, [1, 0]);
  await t.mutation(api.topics.backfill, papers);
  await settle(t);
  const [card] = await t.query(api.topics.list, papers);
  expect(card.recent.map((row) => row.createdAt)).toEqual([42, 41, 40]);
  const topic = { ...auth, topicId: card._id };
  expect(await t.query(api.topics.titles, topic)).toHaveLength(12);
  expect(await t.query(api.topics.members, topic)).toHaveLength(43);
  await t.mutation(api.jobs.archive, { ...auth, jobId: old });
  expect(await t.query(api.topics.list, { ...papers, archived: true })).toMatchObject([
    { count: 42, archivedCount: 1, recent: [{ jobId: old, title: "Study 0" }] },
  ]);
});

it("compares thresholds against existing vectors without changing the reading list", async () => {
  const t = withConvex();
  await stored(t, 1, [1, 0]);
  await stored(t, 2, [1, 0]);
  await stored(t, 3, [0, 1]);
  const kind = "paper";
  expect(await t.query(internal.topics.calibrate, { kind })).toMatchObject({
    vectors: 3,
    pairs: 3,
    rawP50: 0,
    rawP99: 1,
  });
  expect(await t.query(internal.topics.simulate, { kind, join: 0.5, merge: 0.9 })).toMatchObject({
    documents: 3,
    topics: 2,
    largest: 2,
    singletons: 1,
    grouped: 2,
    sizes: [2, 1],
  });
  expect(await t.query(api.topics.list, papers)).toEqual([]);
  expect(await t.run((ctx) => ctx.db.query("topicSpaces").unique())).toBeNull();
});

it("keeps the smaller id on a tied merge even if it was the second topic to move", async () => {
  const t = withConvex();
  const a = await t.mutation(internal.topics.assignJob, { jobId: await stored(t, 1, [1, 0]) });
  await t.mutation(internal.topics.assignJob, { jobId: await stored(t, 2, [1, 0], true) });
  const b = await t.mutation(internal.topics.assignJob, { jobId: await stored(t, 3, [0, 1]) });
  const chosen = await t.mutation(internal.topics.assignJob, { jobId: await stored(t, 4, [0.6, 0.8]), merge: 0.2 });
  expect(chosen).toBe([a, b].sort()[0]);
  expect(await t.query(api.topics.list, papers)).toMatchObject([{ _id: chosen, count: 3, archivedCount: 1 }]);
});

it("folds matching topics into the larger one, keeping the written heading and both archive counts", async () => {
  const t = withConvex();
  const place = (jobId: Id<"jobs">, merge = 1) => t.mutation(internal.topics.assignJob, { jobId, join: 0.98, merge });
  const first = await place(await stored(t, 1, [1, 0]));
  await place(await stored(t, 2, [1, 0], true));
  const second = await place(await stored(t, 3, [0.8, 0.6]));
  expect(second).not.toBe(first);
  await t.mutation(api.topics.setLabel, { ...auth, topicId: second!, label: "Field observations" });
  expect(await place(await stored(t, 4, [1, 0]), 0.6)).toBe(first);
  expect(await t.query(api.topics.list, papers)).toMatchObject([
    { _id: first, label: "Field observations", labelSource: "agent", count: 3, archivedCount: 1 },
  ]);
  expect(await t.query(api.topics.members, { ...auth, topicId: first! })).toHaveLength(3);
  expect(await t.run((ctx) => ctx.db.get(second!))).toBeNull();
});

it("backfills existing vectors once in creation order and can keep the learned centre for a rebuild", async () => {
  const t = withConvex();
  await stored(t, 2, [0, 1], true);
  await stored(t, 1, [1, 0]);
  await seed(t, 3);
  await expect(t.mutation(api.topics.backfill, papers)).resolves.toMatchObject({ scheduled: 3, isDone: true });
  await settle(t);
  const cards = await t.query(api.topics.list, papers);
  expect(cards.map((c) => [c.count, c.archivedCount])).toEqual([
    [0, 1],
    [1, 0],
  ]);
  expect(await t.mutation(api.topics.backfill, papers)).toMatchObject({ scheduled: 1 });
  await settle(t);
  expect(await t.mutation(api.topics.reset, papers)).toMatchObject({ jobs: 2, topics: 2 });
  const space = () => t.run((ctx) => ctx.db.query("topicSpaces").unique());
  expect(await space()).toMatchObject({ seen: 2, mean: [0.5, 0.5] });
  expect(await t.query(api.topics.list, papers)).toEqual([]);
  await t.mutation(api.topics.reset, { ...papers, centre: true });
  expect(await space()).toBeNull();
});

it("requires credentials for the cards, their contents and maintenance", async () => {
  const t = withConvex();
  await expect(t.query(api.topics.list, { kind: "paper" })).rejects.toThrow(/auth required/);
  await expect(t.mutation(api.topics.backfill, { kind: "article" })).rejects.toThrow(/auth required/);
  await expect(t.mutation(api.topics.reset, { kind: "article" })).rejects.toThrow(/auth required/);
  await expect(t.query(api.topics.unlabeled, {})).rejects.toThrow(/auth required/);
});

it("lets only the current worker name a topic after three items and keeps that name on new arrivals", async () => {
  const t = withConvex();
  for (const at of [1, 2]) await embed(t, (await seed(t, at)).summaryId);
  expect(await t.query(api.topics.unlabeled, auth)).toEqual([]);
  await embed(t, (await seed(t, 3, { archived: true })).summaryId);
  const [task] = await t.query(api.topics.unlabeled, auth);
  expect(task).toMatchObject({ label: "Soil", kind: "paper", size: 3 });
  const topic = { ...auth, topicId: task._id };
  expect(await t.query(api.topics.titles, { ...topic, limit: 2 })).toEqual(["Study 3", "Study 2"]);
  await expect(t.query(api.topics.members, { topicId: task._id })).rejects.toThrow(/auth required/);
  await expect(t.mutation(api.topics.setLabel, { ...topic, label: " " })).rejects.toThrow(/Missing topic/);
  const first = { ...topic, machineId: "first", bootId: "one", attempt: "1" };
  const next = { ...topic, machineId: "second", bootId: "two", attempt: "2" };
  for (const { machineId, bootId } of [first, next])
    await t.mutation(api.workerDevices.heartbeat, { ...auth, machineId, bootId });
  expect(await t.mutation(api.topics.claim, first)).toMatchObject({ titles: ["Study 3", "Study 2", "Study 1"] });
  expect(await t.mutation(api.topics.claim, next)).toBeNull();
  expect(await t.query(api.topics.wanted, first)).toBe(true);
  await t.mutation(api.workerDevices.heartbeat, { ...auth, machineId: "first", bootId: "replacement" });
  expect(await t.query(api.topics.wanted, first)).toBe(false);
  expect(await t.mutation(api.topics.claim, next)).toBeTruthy();
  expect(await t.mutation(api.topics.setLabel, { ...first, label: "Late answer" })).toBe(false);
  await t.mutation(api.topics.release, next);
  expect(await t.query(api.topics.unlabeled, auth)).toEqual([]);
  vi.advanceTimersByTime(15 * 60_000);
  await t.mutation(api.workerDevices.heartbeat, { ...auth, machineId: "second", bootId: "two" });
  expect(await t.mutation(api.topics.claim, next)).toBeTruthy();
  expect(await t.mutation(api.topics.setLabel, { ...next, label: "  Soil \u2014 moisture  " })).toBe(true);
  await embed(t, (await seed(t, 4, {}, ["Water"])).summaryId);
  expect(await t.query(api.topics.unlabeled, auth)).toEqual([]);
  expect(await t.query(api.topics.list, papers)).toMatchObject([{ label: "Soil: moisture", labelSource: "agent" }]);
});
