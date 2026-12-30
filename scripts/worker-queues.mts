import { randomUUID } from "node:crypto";
import { ActorStopped, type ProviderName } from "./actor.mts";
import { jobCandidates, jobOrder } from "./job-worker.mts";
import type { writePaperCard } from "./paper-card.mts";
import type { writeTopicName } from "./topic-name.mts";

type Poll = (value?: unknown) => void | Promise<void>;
type QueueOptions = {
  owner: { machineId: string; bootId: string };
  convex: (fn: string, args?: Record<string, unknown>) => Promise<any>;
  startJob: (job: any, provider: ProviderName, signal: AbortSignal) => Promise<void>;
  startChat: (entry: any, signal: AbortSignal) => Promise<void>;
  startPaperCard: (
    paper: Parameters<typeof writePaperCard>[0],
    controls: Parameters<typeof writePaperCard>[2],
  ) => ReturnType<typeof writePaperCard>;
  startTopicName: (
    topic: Parameters<typeof writeTopicName>[0],
    controls: Parameters<typeof writeTopicName>[2],
  ) => ReturnType<typeof writeTopicName>;
  freeSlots: () => number;
  readyForText: () => boolean;
  stopping: () => boolean;
  wake: () => void;
};

// Keep the JSON contract for callers which distinguish a null row from a failed request.
export function createConvexRun(convexFetch: QueueOptions["convex"]) {
  return async function convexRun(fn: string, args = "{}"): Promise<string | null> {
    try {
      return JSON.stringify((await convexFetch(fn, JSON.parse(args))) ?? null);
    } catch (e) {
      console.warn(`[convex] ${fn}: ${String(e).slice(0, 200)}`);
      return null;
    }
  };
}

// Pushes, sweeps and slot releases can all arrive during one network read.
export function createWorkerQueues({
  owner,
  convex,
  startJob,
  startChat,
  startPaperCard,
  startTopicName,
  freeSlots,
  readyForText,
  stopping,
  wake,
}: QueueOptions) {
  const polling = new Set<Poll>();
  const active = new Map<string, AbortController>();
  const deferred = new Set<string>();

  async function runWatch(run: Poll, pushed?: unknown) {
    if (stopping() || polling.has(run)) return;
    polling.add(run);
    try {
      await run(pushed);
    } catch (e) {
      console.warn(`[worker] ${run.name}: ${String(e).slice(0, 200)}`);
    } finally {
      polling.delete(run);
    }
  }

  function launch(key: string, work: () => Promise<void>) {
    void work()
      .catch((error) => {
        if (error instanceof ActorStopped) return;
        deferred.add(key);
        console.warn(`[worker] ${key}: ${String(error).slice(0, 200)}`);
      })
      .finally(() => {
        active.delete(key);
        wake();
      });
  }

  async function pollJobs() {
    if (freeSlots() <= 0) return;
    const pending = await convex("jobs:getAllPending");
    for (const job of pending) {
      if (stopping() || freeSlots() <= 0) break;
      const jobId = job._id;
      if (active.has(jobId) || deferred.has(jobId)) continue;
      const provider = jobCandidates(job, owner.machineId)[0];
      const order = jobOrder(job);
      const controller = new AbortController();
      active.set(jobId, controller);
      let started = false;
      const release = () =>
        convex("jobs:release", { jobId, ...owner, order, reason: "Could not finish checking the job" }).catch(() => {});
      try {
        const claimed = await convex("jobs:claimJob", { jobId, ...owner, provider, order });
        if (!claimed || !provider) continue;
        started = true;
        launch(jobId, async () => {
          try {
            await startJob(claimed, provider, controller.signal);
          } catch (error) {
            await release();
            throw error;
          }
        });
      } catch (error) {
        // A lost response can leave a claim owned by this still-healthy boot.
        if (provider) await release();
        throw error;
      } finally {
        if (!started) active.delete(jobId);
      }
    }
  }

  async function pollStuck() {
    const rows = await convex("jobs:requeueOrphans", owner);
    for (const row of rows) console.log(`[worker] requeued ${row.jobId}: ${row.reason}`);
  }

  async function pollChats() {
    if (freeSlots() <= 0 || !readyForText()) return;
    for (const entry of await convex("chats:getPending")) {
      if (stopping() || freeSlots() <= 0) break;
      const key = "chat:" + entry.jobId;
      if (active.has(key) || deferred.has(key)) continue;
      const controller = new AbortController();
      active.set(key, controller);
      launch(key, () => startChat(entry, controller.signal));
    }
  }

  // Reserve the slot through the claim, CLI call and save. Both writing
  // queues can be picked up by another computer after a restart.
  function write(
    key: string,
    queue: "paperCards" | "topics",
    id: { jobId: string } | { topicId: string },
    start: QueueOptions["startPaperCard"] | QueueOptions["startTopicName"],
  ) {
    if (active.has(key) || deferred.has(key)) return;
    const controller = new AbortController();
    active.set(key, controller);
    launch(key, async () => {
      const args = { ...id, ...owner, attempt: randomUUID() };
      try {
        const task = await convex(queue + ":claim", args);
        if (!task) {
          deferred.add(key);
          return;
        }
        const answer = await start(task, {
          signal: controller.signal,
          stillWanted: () => convex(queue + ":wanted", args),
        });
        await convex(queue === "topics" ? "topics:setLabel" : "paperCards:save", { ...args, ...answer });
      } catch (error) {
        // Even a failed request may have committed the claim.
        await convex(queue + ":release", args).catch(() => {});
        throw error;
      }
    });
  }

  async function pollTopicNames() {
    if (freeSlots() <= 0 || !readyForText() || [...active.keys()].some((key) => key.startsWith("topic:"))) return;
    const rows = await convex("topics:unlabeled", { limit: 3 });
    for (const { _id: topicId } of rows) {
      if (stopping() || freeSlots() <= 0) return;
      const key = "topic:" + topicId;
      if (deferred.has(key)) continue;
      write(key, "topics", { topicId }, startTopicName);
      return;
    }
  }

  async function pollPaperCards() {
    if (freeSlots() <= 0 || !readyForText()) return;
    // A backfill can trigger another push as soon as the first two claims land.
    const slots = 2 - [...active.keys()].filter((key) => key.startsWith("card:")).length;
    if (slots <= 0) return;
    const ids: string[] = await convex("paperCards:queue", { limit: 2 });
    for (const jobId of ids.slice(0, slots)) {
      if (stopping() || freeSlots() <= 0) break;
      write("card:" + jobId, "paperCards", { jobId }, startPaperCard);
    }
  }

  return {
    runWatch,
    pollJobs,
    pollStuck,
    pollChats,
    pollPaperCards,
    pollTopicNames,
    get size() {
      return active.size;
    },
    get busy() {
      return active.size > 0 || polling.size > 0;
    },
    stop() {
      for (const controller of active.values()) controller.abort();
    },
    // A failed preparation can release a job straight back to this host.
    defer(jobId: string) {
      deferred.add(jobId);
    },
    retryDeferred() {
      deferred.clear();
    },
  };
}

// Heartbeats and recovery must continue even during a long subscription run.
export function createAgentQueues({
  convex,
  owner,
  stopping,
  processOne,
  processPhase,
}: Pick<QueueOptions, "convex" | "owner" | "stopping"> & {
  processOne: () => Promise<boolean>;
  processPhase: () => Promise<boolean>;
}) {
  let online = false;
  let processing = false;
  let checking = false;
  const paused = () => !online || stopping();

  async function drain() {
    if (processing || paused()) return;
    processing = true;
    try {
      while (!paused()) {
        if (await processOne()) continue;
        if (paused() || !(await processPhase())) break;
      }
    } catch (e) {
      console.warn("[agent-worker] Queue check failed", (e as Error).message);
    } finally {
      processing = false;
    }
  }

  async function sweep() {
    if (checking) return;
    checking = true;
    try {
      await convex("workerDevices:heartbeat", { ...owner, process: "agent-worker" });
      online = true;
    } catch (error) {
      online = false;
      console.warn("[agent-worker] Heartbeat failed", (error as Error).message);
      return;
    } finally {
      checking = false;
    }
    if (stopping()) return;
    void drain();
    try {
      const result = await convex("agentSubscriptions:reapStaleRuns", owner);
      if (result?.reaped) console.log(`[agent-worker] Reaped abandoned runs: ${result.ids.join(", ")}`);
    } catch (error) {
      console.warn("[agent-worker] Recovery failed", (error as Error).message);
    }
  }

  return {
    sweep,
    drain,
    paused,
    get busy() {
      return processing;
    },
  };
}
