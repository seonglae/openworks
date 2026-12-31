import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { chmodSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { resolvePaperUrl as lookupPaper } from "@openworks/node";
import {
  checkProviders,
  providerStatus,
  readOutages,
  recordProviderFailure,
  runActor,
  textProviders,
} from "../scripts/actor.mts";
import { jobCandidates, noteStall } from "../scripts/job-worker.mts";
import { createAgentQueues, createWorkerQueues, createConvexRun } from "../scripts/worker-queues.mts";
import { sendPeriod } from "../scripts/digest-send.mts";
import { ghTokenFor, preparePullRequest, prRoot } from "../scripts/pr-fix.mts";

const owner = { machineId: "local", bootId: "boot" };
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "worker-regressions-"));
  vi.spyOn(process, "cwd").mockReturnValue(root);
  vi.stubEnv("OPENWORKS_MACHINE_ID", owner.machineId);
  vi.stubEnv("AI_PROVIDER", "");
  vi.stubEnv("PATH", root);
  vi.stubEnv("CODEX_HOME", root);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const install = (name: string, mode = 0o755) => writeFileSync(join(root, name), "#!/bin/sh\necho ok\n", { mode });
it("checks executable files at startup and clears only installation and login holds", () => {
  install("codex", 0o644);
  install("claude");
  install("agy");
  recordProviderFailure("claude", "Not signed in");
  recordProviderFailure("antigravity", "Rate limit exceeded");
  checkProviders();
  expect(providerStatus("codex").ready).toBe(false);
  expect(readOutages().codex?.missing).toBe(true);
  expect(providerStatus("claude").ready).toBe(true);
  chmodSync(join(root, "codex"), 0o755);
  checkProviders();
  expect(providerStatus("codex").ready).toBe(true);
  expect(providerStatus("antigravity").ready).toBe(false);
});
it("refreshes login status only after the credential file changes", () => {
  install("codex");
  const file = join(root, "auth.json");
  writeFileSync(file, "{}");
  utimesSync(file, 1, 1);
  recordProviderFailure("codex", "Please run /login");
  expect(providerStatus("codex")).toMatchObject({ ready: false, reason: "Sign-in required" });
  const later = new Date(Date.now() + 10000);
  utimesSync(file, later, later);
  expect(providerStatus("codex").ready).toBe(true);
  expect(readOutages().codex).toBeUndefined();
});
it("uses the next executable on EACCES and saves the outage", async () => {
  install("codex", 0o644);
  install("claude");
  const result = await runActor({ order: ["codex", "claude"], prompt: "x", mode: "agent" });
  expect(result.provider).toBe("claude");
  expect(readOutages().codex?.missing).toBe(true);
});
it("counts distinct unsaved jobs and skips only local failures", () => {
  install("codex");
  install("claude");
  const job = {
    _id: "a",
    failedOn: [
      { machineId: "local", provider: "claude" },
      { machineId: "other", provider: "codex" },
    ],
  };
  for (const id of ["a", "a", "b"]) noteStall("codex", id);
  expect(jobCandidates(job, owner.machineId)).toEqual(["codex"]);
  noteStall("codex", "c");
  expect(jobCandidates(job, owner.machineId)).toEqual([]);
  expect(textProviders("chat")).toContain("codex");
  expect(readOutages().codex?.until).toBeGreaterThan(Date.now() + 29 * 60000);
});

it("distinguishes a missing row from a failed async request in JSON callers", async () => {
  const convex = vi
    .fn()
    .mockResolvedValueOnce({ value: "한글" })
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(new Error("offline"));
  const run = createConvexRun(convex);
  expect(await run("example:get", JSON.stringify({ id: "a" }))).toBe(JSON.stringify({ value: "한글" }));
  expect(convex).toHaveBeenCalledWith("example:get", { id: "a" });
  expect(await run("example:get")).toBe("null");
  expect(await run("example:get")).toBeNull();
});

function queues(slots = 1) {
  const convex = vi.fn();
  const startJob = vi.fn().mockResolvedValue(undefined);
  const startChat = vi.fn().mockResolvedValue(undefined);
  const startPaperCard = vi.fn();
  const startTopicName = vi.fn();
  const startNotion = vi.fn();
  const resolvePaperUrl = vi.fn();
  const stopping = vi.fn(() => false);
  const wake = vi.fn();
  const q = createWorkerQueues({
    owner,
    convex,
    startJob,
    startChat,
    startPaperCard,
    startTopicName,
    startNotion,
    resolvePaperUrl,
    wake,
    freeSlots: () => slots - q.size,
    stopping,
    readyForText: () => true,
  });
  return {
    q,
    convex,
    startJob,
    startChat,
    startPaperCard,
    startNotion,
    startTopicName,
    resolvePaperUrl,
    stopping,
    wake,
  };
}
it("reserves one slot for a topic and saves the answer against the same claim", async () => {
  const { q, convex, startTopicName, wake } = queues();
  const task = { kind: "article", label: "Transit", titles: ["a", "b", "c"], taken: [] };
  convex
    .mockResolvedValueOnce([{ _id: "t" }, { _id: "other" }])
    .mockResolvedValueOnce(task)
    .mockResolvedValueOnce(true);
  let finish!: () => void;
  startTopicName.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ label: "Rail travel" });
      }),
  );
  await q.runWatch(q.pollTopicNames);
  await q.runWatch(q.pollJobs);
  expect(q.size).toBe(1);
  const args = convex.mock.calls[1][1];
  expect(convex.mock.calls).toEqual([
    ["topics:unlabeled", { limit: 3 }],
    ["topics:claim", { ...owner, topicId: "t", attempt: expect.any(String) }],
  ]);
  expect(startTopicName).toHaveBeenCalledWith(task, expect.anything());
  expect(await startTopicName.mock.calls[0][1].stillWanted()).toBe(true);
  expect(convex).toHaveBeenLastCalledWith("topics:wanted", args);
  finish();
  await vi.waitFor(() => expect(wake).toHaveBeenCalledOnce());
  expect(convex).toHaveBeenLastCalledWith("topics:setLabel", { ...args, label: "Rail travel" });
  expect(q.size).toBe(0);
});

it("releases a topic if naming fails and defers it until the next sweep", async () => {
  const { q, convex, startTopicName } = queues();
  convex.mockImplementation(async (fn) => (fn === "topics:unlabeled" ? [{ _id: "t" }] : {}));
  startTopicName.mockRejectedValue(new Error("Invalid answer"));
  await q.runWatch(q.pollTopicNames);
  await vi.waitFor(() => expect(q.size).toBe(0));
  expect(convex).toHaveBeenLastCalledWith("topics:release", convex.mock.calls[1][1]);
  await q.runWatch(q.pollTopicNames);
  expect(startTopicName).toHaveBeenCalledOnce();
});

it("leaves an empty Notion subscription idle until it reports work", async () => {
  const { q, convex, startNotion } = queues();
  await q.runWatch(q.pollPaperNotion, []);
  await q.runWatch(q.pollPaperNotion);
  expect(convex).not.toHaveBeenCalled();
  expect(startNotion).not.toHaveBeenCalled();
  convex.mockResolvedValueOnce(null);
  await q.runWatch(q.pollPaperNotion, ["j"]);
  expect(convex).toHaveBeenCalledExactlyOnceWith("notionPush:claim", expect.objectContaining({ jobId: "j" }));
});

it("never starts a drafting agent when Notion has revoked the connection", async () => {
  const { q, convex, startNotion, wake } = queues();
  convex.mockResolvedValueOnce({ type: "paper" }).mockRejectedValueOnce(new Error("Notion rejected this token"));
  await q.runWatch(q.pollPaperNotion, ["j"]);
  await vi.waitFor(() => expect(wake).toHaveBeenCalledOnce());
  const claim = convex.mock.calls[0][1];
  expect(startNotion).not.toHaveBeenCalled();
  expect(convex).toHaveBeenNthCalledWith(2, "notionPush:verify", claim);
  expect(convex).toHaveBeenLastCalledWith("notionPush:release", claim);
  expect(q.size).toBe(0);
});

it("only spends a slot on a claimed Notion task and releases it on a failed response", async () => {
  const { q, convex, startNotion, wake } = queues();
  convex.mockResolvedValueOnce(["j"]).mockResolvedValueOnce(null);
  await q.runWatch(q.pollPaperNotion);
  await vi.waitFor(() => expect(wake).toHaveBeenCalledOnce());
  expect(startNotion).not.toHaveBeenCalled();
  q.retryDeferred();
  const task = { type: "article" };
  convex.mockResolvedValueOnce(["j", "b"]).mockResolvedValueOnce(task).mockResolvedValueOnce(true);
  startNotion.mockRejectedValueOnce(new Error("invalid response"));
  await q.runWatch(q.pollPaperNotion);
  await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(2));
  const request = convex.mock.calls[3][1];
  expect(request).toMatchObject({ ...owner, jobId: "j", attempt: expect.any(String) });
  expect(convex).toHaveBeenLastCalledWith("notionPush:release", request);
  expect(startNotion).toHaveBeenCalledOnce();
  expect(q.size).toBe(0);
});

it("stops checking the same Notion work once a slot is reserved and saves under that claim", async () => {
  const { q, convex, startNotion, wake } = queues();
  const result = { suggestions: [], none: [{ summaryIndex: 1, reason: "No page" }] };
  let finish!: () => void;
  startNotion.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(result);
      }),
  );
  convex.mockResolvedValueOnce({ type: "paper" }).mockResolvedValueOnce(true).mockResolvedValueOnce(true);
  await q.runWatch(q.pollPaperNotion, ["j"]);
  await q.runWatch(q.pollJobs);
  const claim = convex.mock.calls[0][1];
  expect(convex).toHaveBeenCalledTimes(2);
  expect(convex).toHaveBeenCalledWith("notionPush:claim", claim);
  expect(convex).toHaveBeenLastCalledWith("notionPush:verify", claim);
  expect(await startNotion.mock.calls[0][1].stillWanted()).toBe(true);
  expect(convex).toHaveBeenLastCalledWith("notionPush:wanted", claim);
  finish();
  await vi.waitFor(() => expect(wake).toHaveBeenCalledOnce());
  expect(convex).toHaveBeenLastCalledWith("notionPush:save", { ...claim, ...result });
});

const paper = { jobId: "p", title: "Sea ice", expectedOpenAlexId: "W3", attemptedAt: 1000 };
const link = { url: "https://archive.example/ice", openAlexId: "W6" };

it("looks up five paper links per sweep without using an agent slot", async () => {
  const { q, convex, resolvePaperUrl, startJob } = queues(0);
  const pending = Array.from({ length: 6 }, (_, i) => ({ ...paper, jobId: String(i) }));
  convex.mockImplementation(async (fn) => (fn === "jobs:claimPaperUrl" ? (pending.shift() ?? null) : true));
  resolvePaperUrl.mockResolvedValue(link);
  await q.runWatch(q.pollPaperUrls);
  expect(resolvePaperUrl).toHaveBeenCalledTimes(5);
  expect(resolvePaperUrl).toHaveBeenCalledWith(paper.title, "W3");
  expect(convex).toHaveBeenLastCalledWith("jobs:savePaperUrl", { ...paper, jobId: "4", ...link });
  await q.runWatch(q.pollPaperUrls);
  expect(resolvePaperUrl).toHaveBeenCalledTimes(6);
  expect(convex).toHaveBeenCalledTimes(13);
  expect(startJob).not.toHaveBeenCalled();
});

it.each(["invalid saved work", "rejected query"])(
  "continues with the next paper after a lookup fails (%s)",
  async (problem) => {
    const { q, convex, resolvePaperUrl } = queues();
    const next = { ...paper, jobId: "next" };
    const pending = [paper, next];
    convex.mockImplementation(async (fn) => (fn === "jobs:claimPaperUrl" ? pending.shift() : true));
    const fetchImpl = vi.fn<typeof fetch>();
    if (problem === "rejected query") fetchImpl.mockResolvedValueOnce(new Response(null, { status: 414 }));
    else
      fetchImpl
        .mockResolvedValueOnce(Response.json({ results: [] }))
        .mockResolvedValueOnce(Response.json({ id: "W3" }));
    resolvePaperUrl
      .mockImplementationOnce(() => lookupPaper(paper.title, "W3", { fetchImpl, delayMs: 0 }))
      .mockResolvedValue(link);
    await q.runWatch(q.pollPaperUrls);
    expect(convex.mock.calls).toEqual([
      ["jobs:claimPaperUrl"],
      ["jobs:claimPaperUrl"],
      ["jobs:savePaperUrl", { ...next, ...link }],
      ["jobs:claimPaperUrl"],
    ]);
  },
);

it("releases the failed paper and pauses the whole link queue for longer after repeated failures", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { q, convex, resolvePaperUrl } = queues();
  convex.mockImplementation(async (fn) => (fn === "jobs:claimPaperUrl" ? { ...paper, attemptedAt: Date.now() } : true));
  resolvePaperUrl.mockRejectedValueOnce(Error("timeout")).mockRejectedValue(Error("HTTP 503"));
  for (const wait of [5, 10, 20, 40, 60, 60]) {
    convex.mockClear();
    await q.runWatch(q.pollPaperUrls);
    expect(convex.mock.calls).toEqual([
      ["jobs:claimPaperUrl"],
      ["jobs:releasePaperUrl", { jobId: paper.jobId, attemptedAt: Date.now() }],
    ]);
    vi.setSystemTime(Date.now() + wait * 60_000 - 1);
    await q.runWatch(q.pollPaperUrls);
    expect(convex).toHaveBeenCalledTimes(2);
    vi.setSystemTime(Date.now() + 1);
  }
  await q.runWatch(q.pollPaperUrls);
  expect(resolvePaperUrl).toHaveBeenCalledTimes(7);
});

it.each([30_000, 90 * 60_000])(
  "respects Retry-After of %i ms even if releasing the paper fails",
  async (retryAfterMs) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { q, convex, resolvePaperUrl } = queues();
    convex.mockResolvedValueOnce(paper).mockRejectedValueOnce(Error("offline")).mockResolvedValueOnce(null);
    resolvePaperUrl.mockRejectedValueOnce(Object.assign(Error("HTTP 429"), { retryAfterMs }));
    await q.runWatch(q.pollPaperUrls);
    expect(convex).toHaveBeenLastCalledWith("jobs:releasePaperUrl", {
      jobId: paper.jobId,
      attemptedAt: paper.attemptedAt,
    });
    vi.setSystemTime(Date.now() + Math.max(5 * 60_000, retryAfterMs) - 1);
    await q.runWatch(q.pollPaperUrls);
    expect(convex).toHaveBeenCalledTimes(2);
    vi.setSystemTime(Date.now() + 1);
    await q.runWatch(q.pollPaperUrls);
    expect(convex).toHaveBeenLastCalledWith("jobs:claimPaperUrl");
  },
);

it("resets the pause after a completed search even when it found no link", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { q, convex, resolvePaperUrl } = queues();
  const next = { ...paper, jobId: "next" };
  const pending = [paper, paper, next, next];
  convex.mockImplementation(async (fn) => (fn === "jobs:claimPaperUrl" ? pending.shift() : true));
  const miss = { url: null, openAlexId: null };
  resolvePaperUrl
    .mockRejectedValueOnce(Error("HTTP 429"))
    .mockResolvedValueOnce(miss)
    .mockRejectedValueOnce(Error("timeout"))
    .mockResolvedValueOnce(link);
  await q.runWatch(q.pollPaperUrls);
  vi.setSystemTime(Date.now() + 5 * 60_000);
  await q.runWatch(q.pollPaperUrls);
  expect(convex).toHaveBeenCalledWith("jobs:savePaperUrl", { ...paper, ...miss });
  expect(convex).toHaveBeenLastCalledWith("jobs:releasePaperUrl", { jobId: next.jobId, attemptedAt: next.attemptedAt });
  vi.setSystemTime(Date.now() + 5 * 60_000);
  await q.runWatch(q.pollPaperUrls);
  expect(convex).toHaveBeenCalledWith("jobs:savePaperUrl", { ...next, ...link });
});

it("finishes an in-flight paper lookup before reload, without overlapping or claiming another", async () => {
  const { q, convex, resolvePaperUrl, stopping } = queues();
  convex.mockResolvedValue(paper);
  let finish!: (value: typeof link) => void;
  resolvePaperUrl.mockReturnValue(
    new Promise<typeof link>((resolve) => {
      finish = resolve;
    }),
  );
  const sweep = q.runWatch(q.pollPaperUrls);
  await q.runWatch(q.pollPaperUrls);
  expect(convex).toHaveBeenCalledOnce();
  expect(q.size).toBe(0);
  expect(q.busy).toBe(true);
  stopping.mockReturnValue(true);
  finish(link);
  await sweep;
  expect(convex).toHaveBeenLastCalledWith("jobs:savePaperUrl", { ...paper, ...link });
  expect(convex).toHaveBeenCalledTimes(2);
  expect(q.busy).toBe(false);
});

it("shares slots and cancellation with paper cards and saves only the claimed work", async () => {
  const { q, convex, startPaperCard, wake } = queues();
  const task = { title: "Test", summary: "Source" };
  const answer = { roles: { solution: "Method" } };
  let finish!: () => void;
  convex.mockResolvedValueOnce(["paper", "other"]).mockResolvedValueOnce(task).mockResolvedValueOnce(true);
  startPaperCard.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(answer);
      }),
  );
  await q.runWatch(q.pollPaperCards);
  await q.runWatch(q.pollJobs);
  expect(q.size).toBe(1);
  expect(convex).toHaveBeenCalledTimes(2);
  const args = convex.mock.calls[1][1];
  expect(args).toMatchObject({ ...owner, jobId: "paper", attempt: expect.any(String) });
  expect(startPaperCard).toHaveBeenCalledWith(task, expect.anything());
  const options = startPaperCard.mock.calls[0][1];
  expect(await options.stillWanted()).toBe(true);
  expect(convex).toHaveBeenLastCalledWith("paperCards:wanted", args);
  finish();
  await vi.waitFor(() => expect(wake).toHaveBeenCalledOnce());
  expect(convex).toHaveBeenLastCalledWith("paperCards:save", { ...args, ...answer });
  expect(q.size).toBe(0);
});

it("leaves room for other work during a backlog of paper cards", async () => {
  const { q, convex, startPaperCard } = queues(5);
  const jobs = [
    ["a", "b"],
    ["c", "d"],
  ];
  convex.mockImplementation(async (fn) => (fn === "paperCards:queue" ? jobs.shift() : {}));
  startPaperCard.mockImplementation(
    (_, { signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(Error("aborted")))),
  );
  await q.runWatch(q.pollPaperCards);
  await q.runWatch(q.pollPaperCards);
  const count = q.size;
  q.stop();
  await vi.waitFor(() => expect(q.size).toBe(0));
  expect(count).toBe(2);
});

it("releases a card on a lost claim response or a stopped CLI", async () => {
  for (const lost of [true, false]) {
    const { q, convex, startPaperCard, wake } = queues();
    convex.mockResolvedValueOnce(["paper"]);
    if (lost) convex.mockRejectedValueOnce(Error("offline"));
    else convex.mockResolvedValueOnce({ title: "Test", summary: "Summary" });
    startPaperCard.mockImplementationOnce(
      (_, { signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(Error("aborted")))),
    );
    await q.runWatch(q.pollPaperCards);
    q.stop();
    await vi.waitFor(() => expect(wake).toHaveBeenCalledOnce());
    expect(convex).toHaveBeenLastCalledWith("paperCards:release", convex.mock.calls[1][1]);
    expect(q.size).toBe(0);
  }
});

it("reserves the slot during the claim, skips a refusal and uses the full job", async () => {
  install("claude");
  const { q, convex, startJob } = queues();
  let resolve!: (v: null) => void;
  const full = { _id: "b", content: "source" };
  convex
    .mockResolvedValueOnce([{ _id: "a" }, { _id: "b" }])
    .mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    )
    .mockResolvedValueOnce(full);
  const poll = q.runWatch(q.pollJobs);
  await Promise.resolve();
  expect(q.size).toBe(1);
  await q.runWatch(q.pollJobs);
  await q.runWatch(q.pollChats);
  expect(convex).toHaveBeenCalledTimes(2);
  resolve(null);
  await poll;
  expect(convex).toHaveBeenLastCalledWith("jobs:claimJob", {
    ...owner,
    jobId: "b",
    provider: "claude",
    order: ["codex", "antigravity", "claude"],
  });
  expect(startJob).toHaveBeenCalledWith(full, "claude", expect.any(AbortSignal));
});
it("releases a possible claim after a lost response without replaying it", async () => {
  install("claude");
  const { q, convex, startJob } = queues();
  convex
    .mockResolvedValueOnce([{ _id: "a" }])
    .mockRejectedValueOnce(new Error("Disconnected"))
    .mockResolvedValueOnce("ready");
  await q.runWatch(q.pollJobs);
  expect(convex.mock.calls.map(([fn]) => fn)).toEqual(["jobs:getAllPending", "jobs:claimJob", "jobs:release"]);
  expect(convex.mock.calls[2][1]).toMatchObject({ jobId: "a", ...owner });
  expect(startJob).not.toHaveBeenCalled();
  expect(q.busy).toBe(false);
});
it("holds chat capacity until the reply write settles", async () => {
  const { q, convex, startChat, wake } = queues();
  let release!: () => void;
  startChat.mockImplementation(
    () =>
      new Promise<void>((r) => {
        release = r;
      }),
  );
  convex.mockResolvedValue([{ jobId: "one" }]);
  await q.runWatch(q.pollChats);
  await q.runWatch(q.pollChats);
  expect(q.busy).toBe(true);
  expect(startChat).toHaveBeenCalledOnce();
  release();
  await vi.waitFor(() => expect(wake).toHaveBeenCalledOnce());
  expect(q.busy).toBe(false);
});
it("guards a setup read before the first await and frees the guard on rejection", async () => {
  const { q } = queues();
  const setup = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
  await Promise.all([q.runWatch(setup), q.runWatch(setup)]);
  expect(setup).toHaveBeenCalledOnce();
  await q.runWatch(setup);
  expect(setup).toHaveBeenCalledTimes(2);
});
it("only asks the backend to recover orphans", async () => {
  const { q, convex } = queues();
  convex.mockResolvedValue([]);
  await q.runWatch(q.pollStuck);
  expect(convex.mock.calls).toEqual([["jobs:requeueOrphans", owner]]);
});

it("waits for the agent heartbeat before dispatch or recovery and keeps reporting during a long run", async () => {
  const convex = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(null);
  let finish!: () => void;
  let stopping = false;
  const processOne = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        finish = () => resolve(true);
      }),
  );
  const processPhase = vi.fn();
  const q = createAgentQueues({ owner, convex, processOne, processPhase, stopping: () => stopping });
  await q.sweep();
  await q.drain();
  const beat = ["workerDevices:heartbeat", { ...owner, process: "agent-worker" }];
  expect(convex.mock.calls).toEqual([beat]);
  expect(processOne).not.toHaveBeenCalled();
  await q.sweep();
  await q.sweep();
  const recover = ["agentSubscriptions:reapStaleRuns", owner];
  expect(convex.mock.calls).toEqual([beat, beat, recover, beat, recover]);
  expect(q.busy).toBe(true);
  expect(processOne).toHaveBeenCalledOnce();
  stopping = true;
  await q.sweep();
  expect(convex.mock.calls.at(-1)).toEqual(beat);
  finish();
  await vi.waitFor(() => expect(q.busy).toBe(false));
  expect(processOne).toHaveBeenCalledOnce();
  expect(processPhase).not.toHaveBeenCalled();
});

const period = { ...owner, kind: "daily", periodKey: "today" };
it("survives a lost claim, retries next sweep and marks before sending", async () => {
  const calls: string[] = [];
  const convex = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockImplementation(async (fn) => {
      calls.push(fn);
      return true;
    });
  const send = vi.fn(async () => {
    calls.push("mail");
  });
  const prepare = vi.fn(async () => ({ send, subject: "Daily" }));
  await sendPeriod(period, convex, prepare);
  expect(prepare).not.toHaveBeenCalled();
  await sendPeriod(period, convex, prepare);
  expect(convex).toHaveBeenCalledWith("digest:claimSend", period);
  expect(calls.slice(-4)).toEqual(["digest:claimSend", "digest:markAttempt", "mail", "digest:recordSend"]);
});
it.each([false, true])("never sends without a confirmed mark (transport failure=%s)", async (lost) => {
  const send = vi.fn();
  const convex = vi.fn(async (fn: string) => {
    if (fn === "digest:markAttempt") {
      if (lost) throw new Error("offline");
      return false;
    }
    return true;
  });
  await sendPeriod(period, convex, async () => ({ send, subject: "Daily" }));
  expect(send).not.toHaveBeenCalled();
  expect(convex).toHaveBeenLastCalledWith("digest:releaseClaim", period);
});

function accounts(ownerPresent: boolean, pushers: string[]) {
  return vi.fn(async (args: string[], token?: string) => {
    if (args[1] === "status")
      return ["one", "two", ...(ownerPresent ? ["owner"] : [])].map((name) => "github.com account " + name).join("\n");
    if (args[1] === "token") return args.at(-1);
    if (args[0] === "api") return String(pushers.includes(token!));
    return "CLOSED";
  });
}
it("prefers the owner and declines ambiguous push access or a failed owner lookup", async () => {
  expect(await ghTokenFor("owner/repo", accounts(true, ["one"]))).toBe("owner");
  expect(await ghTokenFor("org/repo", accounts(false, ["one"]))).toBe("one");
  expect(await ghTokenFor("org/repo", accounts(false, ["one", "two"]))).toBeUndefined();
  const failed = accounts(true, ["one"]);
  failed.mockResolvedValueOnce("github.com account owner\ngithub.com account one").mockResolvedValueOnce(undefined);
  expect(await ghTokenFor("owner/repo", failed)).toBeUndefined();
  expect(failed).toHaveBeenCalledTimes(2);
});
it("uses the selected account to check closure before starting a fix", async () => {
  const closed = vi.fn();
  const run = accounts(true, []);
  const info = JSON.stringify({ repo: "owner/repo", number: 42 });
  expect(await preparePullRequest(info, closed, run)).toBeNull();
  expect(run).toHaveBeenLastCalledWith(expect.arrayContaining(["view", "42"]), "owner");
  expect(closed).toHaveBeenCalledWith(expect.stringContaining("closed"));
  vi.stubEnv("OPENWORKS_PR_ROOT", "");
  expect(prRoot()).toBe(join(root, "../PR"));
  vi.stubEnv("OPENWORKS_PR_ROOT", "local work");
  const pr = await preparePullRequest(info, closed, async (args, token) =>
    args[0] === "pr" ? "OPEN" : run(args, token),
  );
  expect(pr).toEqual({ token: "owner", root: join(root, "local work") });
});
