import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, internal } from "../_generated/api";
import { auth, withConvex } from "./harness.setup";

const worker = { machineId: "desktop", bootId: "first" };
const summary = (index: number) => ({
  index,
  title: `Result ${index}`,
  summary: "Costs fell by half.",
  url: "https://example.org/result",
  keywords: [],
  category: "research",
});
const edit = (summaryIndex: number, pageId = "page-1") => ({
  summaryIndex,
  pageId,
  topic: "Costs",
  action: "insert",
  pageName: "Notes",
  pageUrl: "https://www.notion.so/page1",
  content: "A change \u2014 half the cost.",
  contextBefore: "## Prices",
  contextAfter: "Next",
});
const config = {
  language: "ja",
  rootPageId: "root",
  databaseId: "db",
  excludePages: [{ id: "PAGE-2", name: "Private" }],
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(Error("offline")));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function setup(type: "paper" | "article" | "newsletter" | "pr-fix" = "paper", connected = true) {
  const t = withConvex();
  const connect = async () => {
    await t.mutation(internal.connectors.saveNotion, {
      name: "Notebook",
      auth: "token",
      secret: { accessToken: "private-token" },
    });
    await t.mutation(api.connectors.setNotionConfig, { ...auth, ...config });
  };
  if (connected) await connect();
  await t.mutation(api.workerDevices.heartbeat, { ...auth, ...worker });
  const jobId = await t.mutation(api.jobs.create, { ...auth, type, url: "", status: "summarizing", createdAt: 1 });
  const job = { ...auth, jobId };
  const claim = { ...job, ...worker, attempt: "one" };
  const add = (...indices: number[]) => t.mutation(api.summaries.addBatch, { ...job, summaries: indices.map(summary) });
  const finish = () => t.mutation(api.jobs.updateStatus, { ...job, status: "suggested" });
  const read = () => t.run((ctx) => ctx.db.get(jobId));
  const queue = () => t.query(api.notionPush.queue, auth);
  const edits = () => t.query(api.suggestions.listByJob, job);
  return { t, job, claim, add, finish, read, queue, edits, connect };
}

it.each(["paper", "article", "newsletter"] as const)("does no filing for a disconnected %s", async (type) => {
  const { t, job, claim, add, finish, read, queue, connect } = await setup(type, false);
  await add(1);
  await finish();
  expect((await read())?.notionPush).toBeUndefined();
  expect(await queue()).toEqual([]);
  expect(await t.mutation(api.notionPush.claim, claim)).toBeNull();
  expect(await t.mutation(api.notionPush.requestAll, { ...auth, type })).toMatchObject({ queued: 0 });
  await connect();
  expect(await queue()).toEqual([]);
  expect(await t.mutation(api.notionPush.requestAll, { ...auth, type })).toMatchObject({ queued: 1 });
  expect(await queue()).toEqual([job.jobId]);
});

it.each(["paper", "article"] as const)(
  "queues a %s separately and saves only the current worker's permitted edits",
  async (type) => {
    const { t, job, claim, add, finish, read, queue, edits } = await setup(type);
    await add(3, 1);
    expect(await queue()).toEqual([]);
    await t.mutation(api.jobs.setTldr, { ...job, tldr: ["Lower cost"] });
    await finish();
    expect(await queue()).toEqual([job.jobId]);
    const task = await t.mutation(api.notionPush.claim, claim);
    expect(task).toMatchObject({
      type,
      output: config,
      items: [summary(1)].map(({ index, title, summary, url }) => ({ index, title, summary, url })),
      tldr: ["Lower cost"],
    });
    expect(JSON.stringify(task)).not.toContain("private-token");
    expect(await t.mutation(api.notionPush.claim, { ...claim, attempt: "two" })).toBeNull();
    expect(await t.query(api.notionPush.wanted, claim)).toBe(true);
    expect(await queue()).toEqual([]);
    const result = { ...claim, suggestions: [edit(1), edit(1, "page2")], none: [] };
    expect(await t.mutation(api.notionPush.save, { ...result, attempt: "two" })).toBe(false);
    expect(await t.mutation(api.notionPush.save, result)).toBe(true);
    expect(await t.mutation(api.notionPush.save, result)).toBe(false);
    expect(await edits()).toMatchObject([{ ...edit(1), content: "A change: half the cost.", status: "pending" }]);
    expect(await read()).toMatchObject({ status: "suggested", notionPush: "done" });
    const feed = await t.query(api.feed.list, auth);
    expect(feed.items[0].notion).toBe(1);
    expect(await queue()).toEqual([]);
    expect(await t.mutation(api.notionPush.requestAll, { ...auth, type, redo: true })).toMatchObject({ queued: 0 });
    expect(fetch).not.toHaveBeenCalled();
    await t.mutation(api.suggestions.rejectAll, job);
    expect((await read())?.status).toBe("done");
  },
);

it("skips unrelated jobs and empty summaries", async () => {
  for (const type of ["pr-fix", "paper"] as const) {
    const { add, finish, read, queue } = await setup(type);
    if (type === "pr-fix") await add(1);
    else await add();
    await finish();
    expect((await read())?.notionPush).toBeUndefined();
    expect(await queue()).toEqual([]);
  }
});

it("requires a connected output even when a deployment token is present", async () => {
  vi.stubEnv("NOTION_TOKEN", "deployment-token");
  const { t, add, finish, claim, queue } = await setup("paper", false);
  await add(0);
  await finish();
  expect(await queue()).toEqual([]);
  await t.mutation(api.connectors.adoptEnvNotion, auth);
  await t.mutation(api.notionPush.requestAll, auth);
  expect((await t.mutation(api.notionPush.claim, claim))?.output).toEqual({ language: "en", excludePages: [] });
  vi.stubEnv("NOTION_TOKEN", "");
  expect(await t.query(api.notionPush.wanted, claim)).toBe(false);
  expect(await t.query(api.connectors.list, auth)).toMatchObject([{ type: "notion", status: "error" }]);
});

it("does not save edits from an older worker without a connected output", async () => {
  vi.stubEnv("NOTION_TOKEN", "deployment-token");
  const { t, job, read, edits, queue } = await setup("newsletter", false);
  await t.mutation(api.suggestions.addBatch, { ...job, suggestions: [edit(0)] });
  expect((await read())?.status).toBe("suggested");
  expect(await edits()).toEqual([]);
  expect(await queue()).toEqual([]);
  await t.mutation(api.connectors.adoptEnvNotion, auth);
  expect(await edits()).toEqual([]);
});

it("resumes a deployment token's queue only when explicitly adopted again", async () => {
  const { t, job, add, finish, queue } = await setup("paper", false);
  vi.stubEnv("NOTION_TOKEN", "deployment-token");
  const id = (await t.mutation(api.connectors.adoptEnvNotion, auth))!;
  await add(0);
  await finish();
  await t.mutation(api.connectors.remove, { ...auth, id });
  expect(await queue()).toEqual([]);
  vi.stubEnv("NOTION_TOKEN", "other-token");
  const other = (await t.mutation(api.connectors.adoptEnvNotion, auth))!;
  expect(other).not.toBe(id);
  expect(await queue()).toEqual([]);
  await t.mutation(api.connectors.remove, { ...auth, id: other });
  vi.stubEnv("NOTION_TOKEN", "deployment-token");
  expect(await t.mutation(api.connectors.adoptEnvNotion, auth)).toBe(id);
  expect(await t.query(internal.connectors.notionSecret, {})).toBeNull();
  expect(await queue()).toEqual([job.jobId]);
});

it("pauses drafts and workflow access if the deployment token changes outside Settings", async () => {
  const { t, add, finish, claim, queue, job } = await setup("paper", false);
  vi.stubEnv("NOTION_TOKEN", "first");
  await t.mutation(api.connectors.adoptEnvNotion, auth);
  await t.mutation(api.connectors.setNotionConfig, { ...auth, ...config });
  await add(0);
  await finish();
  vi.stubEnv("NOTION_TOKEN", "different");
  expect(await queue()).toEqual([]);
  expect(await t.mutation(api.notionPush.claim, claim)).toBeNull();
  expect(await t.query(api.connectors.list, auth)).toMatchObject([{ status: "error" }]);
  await expect(t.query(internal.connectors.notionConfig, {})).rejects.toThrow("not connected");
  vi.stubEnv("NOTION_TOKEN", "first");
  expect(await queue()).toEqual([job.jobId]);
});

it.each(["token", "oauth"] as const)(
  "keeps a verified deployment workspace's settings, waiting edits and queue when switching to %s",
  async (method) => {
    const { t, job, claim, add, edits, queue } = await setup("newsletter", false);
    vi.stubEnv("NOTION_TOKEN", "deployment-token");
    const id = (await t.mutation(api.connectors.adoptEnvNotion, auth))!;
    await t.mutation(api.connectors.setNotionConfig, { ...auth, ...config });
    await add(0, 1);
    await t.mutation(api.suggestions.addBatch, { ...job, suggestions: [edit(0)] });
    const waiting = await edits();
    expect(waiting).toHaveLength(1);
    await t.mutation(api.notionPush.claim, claim);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ id: "old-bot", bot: { workspace_id: "work-space" } }));
    expect(await t.action(api.notionPush.verify, claim)).toBe(true);
    expect(await t.query(api.notionPush.wanted, claim)).toBe(true);
    expect(await t.query(internal.connectors.notionSecret, {})).toBeNull();
    expect(JSON.stringify(await t.run((ctx) => ctx.db.get(id)))).not.toContain("deployment-token");
    expect(JSON.stringify(await t.query(api.connectors.list, auth))).not.toMatch(/old-bot|work-space|tokenHash/);

    if (method === "token") {
      vi.mocked(fetch).mockResolvedValueOnce(Response.json({ id: "new-bot", bot: { workspace_id: "WORKSPACE" } }));
      await t.action(api.connectors.connectNotionToken, { ...auth, token: "new-token" });
    } else {
      await t.mutation(internal.connectors.saveNotion, {
        name: "Renamed",
        auth: "oauth",
        secret: { accessToken: "new-token", botId: "new-bot", workspaceId: "WORKSPACE" },
      });
    }
    expect(await t.query(api.connectors.list, auth)).toMatchObject([{ _id: id, auth: method, config }]);
    expect(await t.query(internal.connectors.notionConfig, {})).toEqual(config);
    expect(await t.query(internal.connectors.notionSecret, {})).toBe("new-token");
    expect(await edits()).toEqual(waiting);
    expect(await t.query(api.notionPush.wanted, claim)).toBe(false);
    expect(await queue()).toEqual([job.jobId]);
    const resumed = await t.mutation(api.notionPush.claim, { ...claim, attempt: "resumed" });
    expect(resumed?.items.map((item) => item.index)).toEqual([1]);
  },
);

it("recognizes a verified deployment integration after disconnect and re-adoption without a workspace ID", async () => {
  const { t, add, finish, claim, queue, job } = await setup("paper", false);
  vi.stubEnv("NOTION_TOKEN", "deployment-token");
  const id = (await t.mutation(api.connectors.adoptEnvNotion, auth))!;
  await t.mutation(api.connectors.setNotionConfig, { ...auth, ...config });
  await add(0);
  await finish();
  await t.mutation(api.notionPush.claim, claim);
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ id: "my-bot" }));
  await t.action(api.notionPush.verify, claim);
  await t.mutation(api.connectors.remove, { ...auth, id });
  expect(await queue()).toEqual([]);
  expect(await t.mutation(api.connectors.adoptEnvNotion, auth)).toBe(id);
  await t.mutation(api.connectors.remove, { ...auth, id });
  vi.stubEnv("NOTION_TOKEN", "");
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ id: "my-bot" }));
  await t.action(api.connectors.connectNotionToken, { ...auth, token: "new-token" });
  expect(await t.query(api.connectors.list, auth)).toMatchObject([{ _id: id, config }]);
  expect(await queue()).toEqual([job.jobId]);
});

it("checks a live claim's token before drafting and remembers the workspace of an older token", async () => {
  const { t, add, finish, claim, read, edits } = await setup("article");
  await add(1);
  await finish();
  await t.mutation(api.notionPush.claim, claim);
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ id: "bot", bot: { workspace_id: "notes" } }));
  expect(await t.action(api.notionPush.verify, claim)).toBe(true);
  expect(fetch).toHaveBeenCalledWith(
    "https://api.notion.com/v1/users/me",
    expect.objectContaining({
      headers: expect.objectContaining({ Authorization: "Bearer private-token" }),
    }),
  );
  await t.mutation(api.notionPush.save, { ...claim, suggestions: [edit(1)], none: [] });
  await t.mutation(api.connectors.remove, { ...auth, id: (await read())!.notionConnectorId! });
  expect(await edits()).toEqual([]);
  await t.mutation(internal.connectors.saveNotion, {
    name: "Renamed",
    auth: "oauth",
    secret: { accessToken: "updated", workspaceId: "notes" },
  });
  expect(await edits()).toMatchObject([{ status: "pending", pageId: "page-1" }]);
});

it("refuses a revoked token and never checks a stale claim against another connection", async () => {
  const { t, add, finish, claim, read } = await setup();
  await add(0);
  await finish();
  await t.mutation(api.notionPush.claim, claim);
  vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 401 }));
  await expect(t.action(api.notionPush.verify, claim)).rejects.toThrow("401");
  await t.mutation(api.connectors.remove, { ...auth, id: (await read())!.notionConnectorId! });
  vi.stubEnv("NOTION_TOKEN", "unrelated");
  expect(await t.action(api.notionPush.verify, claim)).toBe(false);
  expect(fetch).toHaveBeenCalledOnce();
});

it("drops a successful token check if Settings changed while Notion was answering", async () => {
  const { t, add, finish, claim, job, queue } = await setup();
  await add(0);
  await finish();
  await t.mutation(api.notionPush.claim, claim);
  vi.mocked(fetch).mockImplementationOnce(async () => {
    await t.mutation(api.connectors.setNotionConfig, { ...auth, language: "ko" });
    return Response.json({ id: "bot" });
  });
  expect(await t.action(api.notionPush.verify, claim)).toBe(false);
  expect(await queue()).toEqual([job.jobId]);
});

it("closes a newsletter with a complete set of edits without waiting for another worker", async () => {
  const { t, job, add, queue, read } = await setup("newsletter");
  await add(1, 2);
  await t.mutation(api.suggestions.addBatch, { ...job, suggestions: [edit(1), edit(2)] });
  expect(await queue()).toEqual([]);
  await t.mutation(api.suggestions.rejectAll, job);
  expect((await read())?.status).toBe("done");
});

it.each(["status", "edits"])("checks an in-progress newsletter completed through %s", async (mode) => {
  const { t, job, add, connect, claim, finish } = await setup("newsletter", false);
  await add(0, 1);
  await connect();
  if (mode === "edits") await t.mutation(api.suggestions.addBatch, { ...job, suggestions: [edit(0)] });
  else await finish();
  const task = await t.mutation(api.notionPush.claim, claim);
  expect(task?.items.map((item) => item.index)).toEqual(mode === "edits" ? [1] : [0, 1]);
});

it("finishing a short summary for an older issue does not start a draft", async () => {
  const { t, job, add, connect, finish, read, queue } = await setup("newsletter", false);
  await add(1);
  await finish();
  await connect();
  await t.mutation(api.jobs.queueTldrRetry, auth);
  expect((await read())?.tldrOnly).toBe(true);
  await t.mutation(api.jobs.setTldr, { ...job, tldr: ["New short summary"] });
  await finish();
  expect((await read())?.tldrOnly).toBeUndefined();
  expect((await read())?.notionPush).toBeUndefined();
  expect(await queue()).toEqual([]);
});

it("recovers an interrupted draft when the same worker finishes refreshing the summary", async () => {
  const { t, job, add, finish, claim, queue } = await setup();
  await add(1);
  await finish();
  await t.mutation(api.notionPush.claim, claim);
  await t.mutation(api.jobs.updateStatus, { ...job, status: "summarizing" });
  expect(await t.query(api.notionPush.wanted, claim)).toBe(false);
  await finish();
  expect(await t.query(api.notionPush.wanted, claim)).toBe(false);
  expect(await queue()).toEqual([job.jobId]);
});

it("keeps partial newsletters open and records a reason for each story with no match", async () => {
  const { t, job, claim, add, read, edits, queue } = await setup("newsletter");
  await add(5, 0, 2);
  await t.mutation(api.suggestions.addBatch, { ...job, suggestions: [edit(0), edit(2, "page2")] });
  expect(await edits()).toHaveLength(1);
  await t.mutation(api.suggestions.rejectAll, job);
  expect((await read())?.status).toBe("suggested");
  const task = await t.mutation(api.notionPush.claim, claim);
  expect(task?.items.map((i) => i.index)).toEqual([2, 5]);
  await expect(t.mutation(api.notionPush.save, { ...claim, suggestions: [edit(2)], none: [] })).rejects.toThrow();
  expect(await edits()).toHaveLength(1);
  await t.mutation(api.notionPush.save, {
    ...claim,
    suggestions: [edit(2)],
    none: [{ summaryIndex: 5, reason: "Sponsor" }],
  });
  expect((await t.query(api.summaries.listByJob, job)).find((s) => s.index === 5)).toMatchObject({
    notionNote: "Sponsor",
    notionCoveredAt: expect.any(Number),
  });
  expect(await queue()).toEqual([]);
  await t.mutation(api.suggestions.rejectAll, job);
  expect((await read())?.status).toBe("done");
});

it("distinguishes a failed attempt from no matching page and allows a fresh try", async () => {
  const { t, job, claim, add, finish, read, queue } = await setup();
  await add(1);
  await finish();
  await t.mutation(api.notionPush.claim, claim);
  await t.mutation(api.notionPush.release, claim);
  expect(await read()).toMatchObject({ notionPush: "failed", status: "suggested" });
  expect(await queue()).toEqual([]);
  vi.advanceTimersByTime(5 * 60_000);
  await t.mutation(api.workerDevices.heartbeat, { ...auth, ...worker });
  expect(await queue()).toEqual([job.jobId]);
  const retry = { ...claim, attempt: "retry" };
  await t.mutation(api.notionPush.claim, retry);
  await t.mutation(api.notionPush.save, {
    ...retry,
    suggestions: [],
    none: [{ summaryIndex: 1, reason: "No related page" }],
  });
  expect(await read()).toMatchObject({ notionPush: "none", notionPushNote: "No related page" });
  expect(await queue()).toEqual([]);
  expect(await t.mutation(api.notionPush.retry, job)).toBe(true);
  expect(await queue()).toEqual([job.jobId]);
  expect(await t.mutation(api.notionPush.claim, claim)).not.toBeNull();
});

it("stops after one automatic retry and lets a manual retry start a new attempt", async () => {
  const { t, job, claim, add, finish, queue, read } = await setup();
  await add(1);
  await finish();
  const fail = async (attempt: string) => {
    const args = { ...claim, attempt };
    expect(await t.mutation(api.notionPush.claim, args)).not.toBeNull();
    await t.mutation(api.notionPush.release, args);
    vi.advanceTimersByTime(5 * 60_000);
    await t.mutation(api.workerDevices.heartbeat, { ...auth, ...worker });
  };
  await fail("first");
  expect(await queue()).toEqual([job.jobId]);
  await fail("automatic");
  expect(await queue()).toEqual([]);
  vi.advanceTimersByTime(24 * 60 * 60_000);
  await t.mutation(api.workerDevices.heartbeat, { ...auth, ...worker });
  expect(await t.mutation(api.notionPush.claim, claim)).toBeNull();
  expect(await read()).toMatchObject({ status: "suggested", notionPush: "failed" });
  expect(await t.mutation(api.notionPush.requestAll, auth)).toMatchObject({ queued: 0 });
  expect(await t.mutation(api.notionPush.retry, job)).toBe(true);
  await fail("manual");
  expect(await queue()).toEqual([job.jobId]);
});

it("keeps a newsletter's completed decisions through a failed batch and a manual retry", async () => {
  const { t, job, claim, add, finish, queue } = await setup("newsletter");
  await add(...Array.from({ length: 11 }, (_, i) => i));
  await finish();
  const first = await t.mutation(api.notionPush.claim, claim);
  await t.mutation(api.notionPush.release, claim);
  vi.advanceTimersByTime(5 * 60_000);
  await t.mutation(api.workerDevices.heartbeat, { ...auth, ...worker });
  const retry = { ...claim, attempt: "retry" };
  await t.mutation(api.notionPush.claim, retry);
  await t.mutation(api.notionPush.save, {
    ...retry,
    suggestions: [edit(0)],
    none: first!.items.slice(1).map((item) => ({ summaryIndex: item.index, reason: "Sponsor" })),
  });
  const last = { ...claim, attempt: "last" };
  await t.mutation(api.notionPush.claim, last);
  await t.mutation(api.notionPush.release, last);
  vi.advanceTimersByTime(5 * 60_000);
  await t.mutation(api.workerDevices.heartbeat, { ...auth, ...worker });
  expect(await queue()).toEqual([job.jobId]);
  expect(await t.mutation(api.notionPush.retry, job)).toBe(true);
  expect((await t.mutation(api.notionPush.claim, claim))?.items.map((item) => item.index)).toEqual([10]);
});

it("reclaims on restart and drops obsolete results after archive, reprocessing and disconnect", async () => {
  const { t, job, claim, add, finish, queue, read, edits } = await setup();
  await add(1);
  await finish();
  await t.mutation(api.notionPush.claim, claim);
  const second = { ...claim, bootId: "new", attempt: "two" };
  await t.mutation(api.workerDevices.heartbeat, { ...auth, ...worker, bootId: "new" });
  expect(await queue()).toEqual([job.jobId]);
  expect(await t.mutation(api.notionPush.claim, second)).not.toBeNull();
  expect(await t.query(api.notionPush.wanted, claim)).toBe(false);
  await t.mutation(api.jobs.archive, job);
  expect(await t.query(api.notionPush.wanted, second)).toBe(false);
  expect(await queue()).toEqual([]);
  await t.mutation(api.jobs.unarchive, job);
  expect(await queue()).toEqual([job.jobId]);
  await t.mutation(api.notionPush.claim, second);
  await t.mutation(api.jobs.retry, job);
  expect((await read())?.notionPush).toBeUndefined();
  await add(1);
  await finish();
  const third = { ...second, attempt: "three" };
  await t.mutation(api.notionPush.claim, third);
  await t.mutation(api.connectors.remove, { ...auth, id: (await t.query(api.connectors.list, auth))[0]._id });
  expect(await t.query(api.notionPush.wanted, third)).toBe(false);
  expect(await queue()).toEqual([]);
  expect(await t.mutation(api.notionPush.save, { ...third, suggestions: [edit(1)], none: [] })).toBe(false);
  expect(await edits()).toEqual([]);
});

it("keeps a long newsletter available between batches and archives only after the last decision", async () => {
  const { t, job, add, finish, queue, claim, read } = await setup("newsletter");
  await add(...Array.from({ length: 13 }, (_, i) => i));
  await finish();
  const first = await t.mutation(api.notionPush.claim, claim);
  expect(first?.items.length).toBeGreaterThan(6);
  await t.mutation(api.notionPush.save, {
    ...claim,
    suggestions: first!.items.map((item) => edit(item.index)),
    none: [],
  });
  await t.mutation(api.suggestions.rejectAll, job);
  expect(await t.mutation(api.jobs.archive, { ...job, afterReview: true })).toBe(false);
  expect(await t.mutation(api.jobs.archive, job)).toBe(false);
  expect(await queue()).toEqual([job.jobId]);
  const later = { ...claim, attempt: "later" };
  const rest = await t.mutation(api.notionPush.claim, later);
  expect(await t.mutation(api.jobs.archive, job)).toBe(false);
  expect([...first!.items, ...rest!.items].map((item) => item.index)).toEqual(Array.from({ length: 13 }, (_, i) => i));
  await t.mutation(api.notionPush.save, {
    ...later,
    suggestions: [],
    none: rest!.items.map((item) => ({ summaryIndex: item.index, reason: "No match" })),
  });
  expect((await read())?.status).toBe("done");
  expect(await t.mutation(api.jobs.archive, { ...job, afterReview: true })).toBe(true);
  expect((await read())?.archived).toBe(true);
});

it("lets a reader explicitly archive a partial issue while an older phone's automatic archive waits", async () => {
  const { t, job, add, queue, claim, read } = await setup("newsletter");
  await add(0, 1);
  await t.mutation(api.suggestions.addBatch, { ...job, suggestions: [edit(0)] });
  await t.mutation(api.suggestions.rejectAll, job);
  await t.mutation(api.notionPush.claim, claim);
  await t.mutation(api.notionPush.release, claim);
  expect(await t.mutation(api.jobs.archive, job)).toBe(false);
  expect((await read())?.archived).toBe(false);
  expect(await t.mutation(api.jobs.archive, { ...job, afterReview: false })).toBe(true);
  expect(await queue()).toEqual([]);
});

it("keeps a new batch that arrives while an older phone is asking to archive", async () => {
  const { t, job, add, claim, edits } = await setup("newsletter");
  await add(0, 1);
  await t.mutation(api.suggestions.addBatch, { ...job, suggestions: [edit(0)] });
  await t.mutation(api.suggestions.rejectAll, job);
  await t.mutation(api.notionPush.claim, claim);
  await t.mutation(api.notionPush.save, { ...claim, suggestions: [edit(1)], none: [] });
  expect(await t.mutation(api.jobs.archive, job)).toBe(false);
  expect(await edits()).toMatchObject([{ status: "rejected" }, { status: "pending" }]);
  await t.mutation(api.suggestions.rejectAll, job);
  expect(await t.mutation(api.jobs.archive, job)).toBe(true);
});

it("does not mistake a completed summary for a completed newsletter review", async () => {
  const { t, job, add, queue } = await setup("newsletter");
  await add(0, 1);
  await t.mutation(api.suggestions.addBatch, { ...job, suggestions: [edit(0)] });
  await t.mutation(api.suggestions.rejectAll, job);
  await t.mutation(api.jobs.updateStatus, { ...job, status: "done" });
  expect(await t.mutation(api.jobs.archive, job)).toBe(false);
  expect(await t.mutation(api.jobs.archive, { ...job, afterReview: true })).toBe(false);
  expect(await queue()).toEqual([job.jobId]);
});

it("restarts a draft with the latest exclusions when a page is excluded by name", async () => {
  const { t, claim, add, finish } = await setup("article");
  await add(1);
  await finish();
  await t.mutation(api.notionPush.claim, claim);
  await t.mutation(api.connectors.setNotionExclusion, {
    ...auth,
    page: "01234567-89AB-CDEF-0123-456789ABCDEF",
    name: "Notes",
    excluded: true,
  });
  expect(await t.query(api.notionPush.wanted, claim)).toBe(false);
  const next = await t.mutation(api.notionPush.claim, { ...claim, attempt: "new" });
  expect(next?.output.excludePages).toEqual([
    ...config.excludePages,
    { id: "0123456789abcdef0123456789abcdef", name: "Notes" },
  ]);
});

it("restarts a draft if its output settings change and hides drafts after disconnect", async () => {
  const { t, claim, add, finish, edits, read, queue, job } = await setup("article");
  await add(1);
  await finish();
  await t.mutation(api.notionPush.claim, claim);
  await t.mutation(api.connectors.setNotionConfig, { ...auth, language: "ko" });
  expect(await t.query(api.notionPush.wanted, claim)).toBe(false);
  expect(await t.mutation(api.notionPush.save, { ...claim, suggestions: [edit(1)], none: [] })).toBe(false);
  expect(await queue()).toEqual([job.jobId]);
  const next = { ...claim, attempt: "new" };
  expect((await t.mutation(api.notionPush.claim, next))?.output).toEqual({ ...config, language: "ko" });
  await t.mutation(api.notionPush.save, { ...next, suggestions: [edit(1)], none: [] });
  expect(await edits()).toHaveLength(1);
  await t.mutation(api.connectors.remove, { ...auth, id: (await read())!.notionConnectorId! });
  expect(await edits()).toHaveLength(0);
  expect((await t.query(api.jobs.getById, job))?.notionPush).toBeUndefined();
  await t.mutation(api.suggestions.approveAll, job);
  await t.mutation(api.suggestions.rejectAll, job);
  expect((await t.run((ctx) => ctx.db.query("suggestions").first()))?.status).toBe("pending");
  expect((await read())?.status).toBe("suggested");
});

it.each(["token", "oauth"] as const)(
  "restores only the matching workspace's edits and queue after reconnecting with %s",
  async (method) => {
    const { t, job, claim, add, edits, queue } = await setup("newsletter", false);
    const connect = async (workspaceId: string, token: string) => {
      if (method === "token") {
        vi.mocked(fetch).mockResolvedValueOnce(
          Response.json({
            id: token === "new-token" ? "new-bot" : "first-bot",
            bot: { workspace_name: "Notes", workspace_id: workspaceId },
          }),
        );
        await t.action(api.connectors.connectNotionToken, { ...auth, token });
      } else {
        await t.mutation(internal.connectors.saveNotion, {
          name: "Notes",
          auth: "oauth",
          secret: { accessToken: token, refreshToken: "refresh", workspaceId },
        });
      }
      const rows = await t.query(api.connectors.list, auth);
      expect(rows).toHaveLength(1);
      return rows[0];
    };
    const original = await connect("workspace-a", "old-token");
    await t.mutation(api.connectors.setNotionConfig, { ...auth, ...config });
    await add(0, 1);
    await t.mutation(api.jobs.setTldr, { ...job, tldr: ["News"] });
    await t.mutation(api.suggestions.addBatch, { ...job, suggestions: [edit(0)] });
    const drafts = await edits();
    expect(drafts).toHaveLength(1);
    const pendingId = await t.mutation(api.jobs.create, {
      ...auth,
      type: "paper",
      url: "",
      status: "done",
      createdAt: 2,
    });
    await t.mutation(api.summaries.addBatch, { ...auth, jobId: pendingId, summaries: [summary(0)] });
    expect(await t.mutation(api.notionPush.claim, claim)).not.toBeNull();
    await t.mutation(api.connectors.remove, { ...auth, id: original._id });
    expect(await t.query(api.connectors.list, auth)).toEqual([]);
    expect(await t.query(internal.connectors.notionSecret, {})).toBeNull();
    expect(JSON.stringify(await t.run((ctx) => ctx.db.get(original._id)))).not.toMatch(/old-token|refresh/);
    expect(await queue()).toEqual([]);
    expect(await edits()).toEqual([]);
    const other = await connect("workspace-b", "other-token");
    expect(other._id).not.toBe(original._id);
    expect(other.config).toBeUndefined();
    expect(await queue()).toEqual([]);
    expect(await edits()).toEqual([]);
    await t.mutation(api.connectors.remove, { ...auth, id: other._id });
    const restored = await connect("workspace-a", "new-token");
    expect(restored).toMatchObject({ _id: original._id, config });
    expect(await t.query(internal.connectors.notionSecret, {})).toBe("new-token");
    expect(await edits()).toEqual(drafts);
    expect((await t.query(api.feed.list, auth)).items.find((item) => item.jobId === job.jobId)?.notion).toBe(1);
    expect(await t.query(api.notionPush.wanted, claim)).toBe(false);
    expect(await queue()).toEqual(expect.arrayContaining([job.jobId, pendingId]));
    const resumed = await t.mutation(api.notionPush.claim, { ...claim, attempt: "resumed" });
    expect(resumed?.items.map((item) => item.index)).toEqual([1]);
  },
);

it("pages a backfill over equal timestamps, includes early imports and retries only when requested", async () => {
  const { t, add, finish, connect, job, claim, queue } = await setup("article", false);
  await add(1);
  await finish();
  const older = await t.run(async (ctx) => {
    const id = await ctx.db.insert("jobs", { createdAt: 1, status: "done", type: "article", url: "" });
    await ctx.db.insert("summaries", { ...summary(0), jobId: id });
    return id;
  });
  await connect();
  let cursor: string | undefined;
  let queued = 0;
  do {
    const page = await t.mutation(api.notionPush.requestAll, { ...auth, type: "article", limit: 1, cursor });
    queued += page.queued;
    cursor = page.next ?? undefined;
  } while (cursor);
  expect(queued).toBe(2);
  expect(await queue()).toEqual(expect.arrayContaining([job.jobId, older]));
  await t.mutation(api.notionPush.claim, claim);
  await t.mutation(api.notionPush.save, { ...claim, suggestions: [], none: [{ summaryIndex: 1, reason: "No match" }] });
  expect((await t.mutation(api.notionPush.requestAll, { ...auth, type: "article" })).queued).toBe(0);
  expect((await t.mutation(api.notionPush.requestAll, { ...auth, type: "article", redo: true })).queued).toBe(1);
});

it("sends one notice when the last batch of a newsletter's edits is in, and none for a job without any", async () => {
  const { t, claim, add, finish } = await setup("newsletter");
  const notices = () => t.run((ctx) => ctx.db.query("pendingNotifications").collect());
  const indices = Array.from({ length: 11 }, (_, i) => i);
  await add(...indices);
  await finish();
  await t.mutation(api.notionPush.claim, claim);
  await t.mutation(api.notionPush.save, {
    ...claim,
    suggestions: [edit(0), edit(1)],
    none: indices.slice(2, 10).map((summaryIndex) => ({ summaryIndex, reason: "No page" })),
  });
  expect(await notices()).toEqual([]);
  await t.mutation(api.notionPush.claim, { ...claim, attempt: "two" });
  await t.mutation(api.notionPush.save, { ...claim, attempt: "two", suggestions: [edit(10)], none: [] });
  expect(await notices()).toMatchObject([{ kind: "suggestions", title: "3 suggestions to review" }]);

  const quiet = await setup("paper");
  await quiet.add(0);
  await quiet.finish();
  await quiet.t.mutation(api.notionPush.claim, quiet.claim);
  await quiet.t.mutation(api.notionPush.save, {
    ...quiet.claim,
    suggestions: [],
    none: [{ summaryIndex: 0, reason: "No page" }],
  });
  expect(await quiet.t.run((ctx) => ctx.db.query("pendingNotifications").collect())).toEqual([]);
});
