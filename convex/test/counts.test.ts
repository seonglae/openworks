import { describe, expect, it } from "vitest";
import { api, internal } from "../_generated/api";
import { auth, connectTestNotion, withConvex } from "./harness.setup";

describe("list totals", () => {
  it("checks access and keeps unnamed jobs in the total through claims, handoffs, moves and deletion", async () => {
    const t = withConvex();
    await expect(t.query(api.flow.counts, { kind: "paper" })).rejects.toThrow();
    const paper = { ...auth, kind: "paper" as const };
    const input = { ...auth, url: "", type: paper.kind, emailId: "same" };
    const jobId = await t.mutation(api.jobs.create, input);
    expect(await t.mutation(api.jobs.create, input)).toBe(jobId);
    await t.mutation(api.jobs.create, { ...input, emailId: "other" });
    expect(await t.query(api.flow.counts, paper)).toEqual({ total: 2, providers: {}, counts: {} });

    const worker = { ...auth, machineId: "worker", bootId: "boot" };
    await t.mutation(api.workerDevices.heartbeat, { ...worker, providers: [{ name: "claude", ready: true }] });
    await t.mutation(api.jobs.claimJob, { ...worker, jobId, order: ["claude"], provider: "claude" });
    expect(await t.query(api.jobs.providerCounts, { ...auth, type: "paper" })).toEqual({
      total: 2,
      byProvider: { claude: 1 },
    });
    await t.mutation(api.jobs.beginAttempt, { ...worker, jobId, provider: "gemini" });
    expect(await t.query(api.flow.counts, { ...paper, providers: ["claude"] })).toEqual({
      total: 0,
      providers: { gemini: 1 },
      counts: {},
    });
    for (const provider of ["codex", "codex"]) await t.mutation(api.jobs.setProvider, { ...worker, jobId, provider });
    expect(await t.query(api.flow.counts, { ...paper, providers: ["codex", "codex"] })).toMatchObject({
      total: 1,
      providers: { codex: 1 },
    });
    for (let i = 0; i < 2; i++) await t.mutation(api.jobs.archive, { ...auth, jobId });
    expect(await t.query(api.flow.counts, paper)).toMatchObject({ total: 1, providers: {} });
    expect(await t.query(api.flow.counts, { ...paper, archived: true })).toMatchObject({
      total: 1,
      providers: { codex: 1 },
    });
    await t.mutation(api.jobs.updateType, { ...auth, jobId, type: "pr-fix" });
    expect((await t.query(api.flow.counts, { ...paper, archived: true })).total).toBe(0);
    await t.mutation(api.jobs.unarchive, { ...auth, jobId });
    expect(await t.query(api.jobs.count, { ...auth, type: "pr-fix" })).toBe(1);
    for (let i = 0; i < 2; i++) await t.mutation(api.jobs.remove, { ...auth, jobId });
    expect(await t.query(api.jobs.count, { ...auth, type: "pr-fix" })).toBe(0);
    expect(await t.action(internal.flow.initializeCounts, {})).toBe(0);
  });

  it("moves feed items between lists during bulk archive and reset", async () => {
    const t = withConvex();
    await t.mutation(internal.feeds.ingestItem, { title: "Testing", link: "https://example.org/post" });
    expect(await t.query(api.jobs.count, { ...auth, type: "article" })).toBe(1);
    const jobId = (await t.query(api.jobs.getLatest, auth))!._id;
    await t.mutation(api.jobs.updateType, { ...auth, jobId, type: "paper" });
    await t.mutation(api.summaries.restoreArchiveExcept, { ...auth, keepIds: [] });
    const paper = { ...auth, kind: "paper" as const };
    expect((await t.query(api.flow.counts, { ...paper, archived: true })).total).toBe(1);
    await t.mutation(api.summaries.resetByIds, { ...auth, jobIds: [jobId, jobId] });
    expect((await t.query(api.flow.counts, paper)).total).toBe(1);
    expect((await t.query(api.flow.counts, { ...paper, archived: true })).total).toBe(0);
    expect(await t.action(internal.flow.initializeCounts, {})).toBe(0);
  });

  it("tracks insight imports, enrichment, edits, errors and removal in the matching lists", async () => {
    const t = withConvex();
    const all = { ...auth, kind: "insight" as const };
    const personal = { ...all, personal: true };
    const jobId = await t.mutation(api.jobs.create, { ...auth, url: "", type: "newsletter", status: "done" });
    await t.mutation(api.insights.addHarvested, {
      ...auth,
      jobId,
      origin: "newsletter",
      items: [{ text: "Collected" }],
    });
    const imageId = await t.run((ctx) => ctx.storage.store(new Blob(["screenshot"])));
    const image = await t.mutation(api.insights.addImage, { ...auth, imageId });
    await t.mutation(api.insights.addBatchTexts, { ...auth, texts: ["Imported", "Imported"] });
    const { ids } = await t.mutation(api.insights.add, { ...auth, raw: "Thought", returnIds: true });
    const id = ids![0];
    await connectTestNotion(t);
    const target = { notionPageId: "page", notionContent: "> Thought" };
    for (const provider of ["claude", "codex", "codex"])
      await t.mutation(api.insights.completeEnrich, { ...auth, id, provider, ...target });
    await t.mutation(api.insights.completeEnrich, { ...auth, id: image, provider: "claude" });
    await t.mutation(api.insights.setStatus, { ...auth, id: image, status: "dismissed" });
    expect(await t.query(api.flow.counts, all)).toEqual({
      total: 4,
      counts: { new: 2, dismissed: 1, suggested: 1 },
      providers: { claude: 1, codex: 1 },
    });
    expect(await t.query(api.jobs.count, { ...auth, type: "insight" })).toBe(0);
    expect(await t.query(api.flow.counts, personal)).toEqual({
      total: 2,
      counts: { new: 1, dismissed: 1, suggested: 1 },
      providers: { claude: 1, codex: 1 },
    });
    const filter = {
      ...auth,
      personal: true,
      providers: ["claude", "codex"],
      paginationOpts: { numItems: 10, cursor: null },
    };
    expect((await t.query(api.insights.listPaged, filter)).page.map((i) => i._id)).toEqual([id]);
    expect((await t.query(api.insights.listPaged, { ...filter, status: "dismissed" })).page.map((i) => i._id)).toEqual([
      image,
    ]);
    expect(
      (await t.query(api.insights.listPaged, { ...filter, providers: [], status: "new" })).page.map((i) => i.text),
    ).toEqual(["Imported"]);
    await t.mutation(internal.insights.claimPlacement, { id, token: "first" });
    await t.mutation(api.insights.setError, { ...auth, id, error: "Failed" });
    expect(await t.run((ctx) => ctx.db.get(id))).not.toHaveProperty("placementClaim");
    expect((await t.query(api.flow.counts, { ...all, providers: ["codex"] })).counts).toEqual({ error: 1 });
    await t.mutation(api.insights.updateText, { ...auth, id, text: "Changed" });
    expect((await t.query(api.flow.counts, all)).providers).toEqual({ claude: 1 });
    await t.mutation(api.insights.remove, { ...auth, id: image });
    expect(await t.query(api.flow.counts, all)).toEqual({ total: 3, counts: { new: 3 }, providers: {} });
    expect(await t.action(internal.flow.initializeCounts, {})).toBe(0);
  });

  it("moves the agent's count to placed only when the current Notion write succeeds", async () => {
    const t = withConvex();
    await connectTestNotion(t);
    const { ids } = await t.mutation(api.insights.add, { ...auth, raw: "Thought", returnIds: true });
    const id = ids![0];
    await t.mutation(api.insights.completeEnrich, {
      ...auth,
      id,
      provider: "claude",
      notionPageId: "page",
      notionContent: "> Thought",
    });
    const counts = () => t.query(api.flow.counts, { ...auth, kind: "insight", providers: ["claude"] });
    const first = { id, token: "first" };
    const retry = { id, token: "retry" };
    await t.mutation(internal.insights.claimPlacement, first);
    await t.mutation(internal.insights.finishPlacement, { ...first, placed: false });
    await t.mutation(internal.insights.claimPlacement, retry);
    expect(await t.mutation(internal.insights.finishPlacement, { ...first, placed: true })).toBe(false);
    expect((await counts()).counts).toEqual({ suggested: 1 });
    expect(await t.mutation(internal.insights.finishPlacement, { ...retry, placed: true })).toBe(true);
    expect(await counts()).toEqual({ total: 1, counts: { placed: 1 }, providers: { claude: 1 } });
  });

  it.each([false, true])("reads only the requested list before initialization (archived: %s)", async (archived) => {
    const t = withConvex();
    await t.run(async (ctx) => {
      for (const flag of [false, undefined, true]) {
        await ctx.db.insert("jobs", {
          url: "",
          type: "paper",
          status: "done",
          createdAt: 1,
          archived: flag,
          provider: flag ? "claude" : "codex",
          // A single paper from the other list would exhaust the read budget.
          content: !!flag === archived ? "" : "x".repeat(8192),
        });
      }
    });
    const budget = { transactionLimits: { bytesRead: 4096 } };
    const total = archived ? 1 : 2;
    const providers = archived ? { claude: 1 } : { codex: 2 };
    const args = { ...auth, archived, type: "paper" };
    expect(await t.query((ctx) => ctx.runQuery(api.flow.counts, { ...auth, archived, kind: "paper" }, budget))).toEqual(
      {
        total,
        providers,
        counts: {},
      },
    );
    expect(await t.query((ctx) => ctx.runQuery(api.jobs.count, args, budget))).toBe(total);
    expect(await t.query((ctx) => ctx.runQuery(api.jobs.providerCounts, args, budget))).toEqual({
      total,
      byProvider: providers,
    });
  });

  it("resumes a bounded upgrade across concurrent changes and does no work on replay", async () => {
    const t = withConvex();
    const ids = await t.run(async (ctx) => {
      const ids = [];
      for (let i = 0; i < 105; i++)
        ids.push(await ctx.db.insert("jobs", { url: "", type: "paper", status: "done", createdAt: i }));
      await ctx.db.insert("insights", { origin: "manual", status: "new", text: "First", createdAt: 1 });
      return ids;
    });
    const first = await t.mutation(internal.flow.backfillCounts, {});
    expect(first).toEqual({ scanned: 100, next: { table: "jobs" } });
    await t.mutation(api.jobs.archive, { ...auth, jobId: ids[0] });
    await t.mutation(api.jobs.updateType, { ...auth, jobId: ids[102], type: "article" });
    await t.mutation(api.jobs.remove, { ...auth, jobId: ids[104] });
    const paper = { ...auth, kind: "paper" as const };
    expect((await t.query(api.flow.counts, paper)).total).toBe(102);
    const during = await t.query(api.jobs.list, {
      ...auth,
      type: "paper",
      paginationOpts: { numItems: 5, cursor: null },
    });
    expect(during.page.map((j) => j.createdAt)).toEqual([103, 101, 100, 99, 98]);
    expect(await t.action(internal.flow.initializeCounts, {})).toBe(4);
    expect(await t.action(internal.flow.initializeCounts, {})).toBe(0);
    expect(
      (await t.query(api.jobs.list, { ...auth, type: "paper", paginationOpts: { numItems: 110, cursor: null } })).page,
    ).toHaveLength(102);
    const after = await t.query((ctx) =>
      ctx.runQuery(api.flow.counts, paper, { transactionLimits: { documentsRead: 3 } }),
    );
    expect(after.total).toBe(102);
    expect((await t.query(api.flow.counts, { ...paper, archived: true })).total).toBe(1);
    expect((await t.query(api.flow.counts, { ...auth, kind: "article" })).total).toBe(1);
    expect((await t.query(api.flow.counts, { ...auth, kind: "insight" })).total).toBe(1);
  });
});
