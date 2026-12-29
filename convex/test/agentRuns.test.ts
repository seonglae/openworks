import { describe, expect, it } from "vitest";
import { api } from "../_generated/api";
import { STALE_RUN_MS } from "../agentSubscriptions";
import { auth, withConvex } from "./harness.setup";

type Harness = ReturnType<typeof withConvex>;

const NOW = 1_700_000_000_000;

async function seedRun(
  t: Harness,
  run: {
    status: "pending" | "running" | "workflow" | "done" | "error";
    agentId?: string;
    researchSlug?: string;
    startedAt?: number;
    createdAt?: number;
  },
) {
  return await t.run(async (ctx) => {
    const agentId = run.agentId ?? "phase-coach";
    const subscriptionId = await ctx.db.insert("agentSubscriptions", {
      agentId,
      eventType: "state.transitioned",
      scope: "global",
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
    });
    return await ctx.db.insert("agentRuns", {
      subscriptionId,
      agentId,
      triggerType: "state.transitioned",
      triggerEntityType: "research",
      triggerEntityKey: run.researchSlug ?? "sae",
      researchSlug: run.researchSlug,
      status: run.status,
      createdAt: run.createdAt ?? NOW,
      startedAt: run.startedAt,
    });
  });
}

async function statusOf(t: Harness, id: string) {
  return await t.run(async (ctx) => {
    const row = await ctx.db.get(id as never);
    return row as { status: string; error?: string; completedAt?: number } | null;
  });
}

describe("worker run reads", () => {
  it("filters by agent before taking the newest matching runs", async () => {
    const t = withConvex();
    const args = { ...auth, agentId: "reviewer", limit: 1 };
    const done = await seedRun(t, { agentId: "reviewer", status: "done", createdAt: 1 });
    const pending = await seedRun(t, { agentId: "reviewer", status: "pending", createdAt: 2 });
    await seedRun(t, { status: "done", createdAt: 3 });

    expect(await t.query(api.agentSubscriptions.listRuns, args)).toMatchObject([{ _id: pending }]);
    expect(await t.query(api.agentSubscriptions.listRuns, { ...args, status: "done" })).toMatchObject([{ _id: done }]);
  });

  it("keeps the agent filter when listing runs for a project", async () => {
    const t = withConvex();
    const filter = { agentId: "reviewer", researchSlug: "project-a" };
    const done = await seedRun(t, { ...filter, status: "done", createdAt: 1 });
    const pending = await seedRun(t, { ...filter, status: "pending", createdAt: 2 });
    await seedRun(t, { researchSlug: "project-a", status: "done", createdAt: 3 });
    await seedRun(t, { ...filter, researchSlug: "project-b", status: "done", createdAt: 4 });

    const args = { ...auth, ...filter };
    expect(await t.query(api.agentSubscriptions.listRuns, args)).toMatchObject([{ _id: pending }, { _id: done }]);
    expect(await t.query(api.agentSubscriptions.listRuns, { ...args, status: "done" })).toMatchObject([{ _id: done }]);
  });

  it("finds a workflow behind a newer pending CLI call during a provider outage", async () => {
    const t = withConvex();
    const workflow = await seedRun(t, { status: "pending", createdAt: 1 });
    await t.run((ctx) => ctx.db.patch(workflow, { configSnapshot: '{"workflow":"review"}' }));
    const direct = await seedRun(t, { status: "pending", createdAt: 2 });
    const args = { ...auth, status: "pending" as const, limit: 1 };
    expect(await t.query(api.agentSubscriptions.listRuns, args)).toMatchObject([{ _id: direct }]);
    expect(await t.query(api.agentSubscriptions.listRuns, { ...args, workflowsOnly: true })).toMatchObject([
      { _id: workflow },
    ]);
  });

  it("rejects an earlier boot trying to complete, reclaim or reap a live run", async () => {
    const t = withConvex();
    const id = await seedRun(t, { status: "pending" });
    const first = { ...auth, machineId: "worker-a", bootId: "first" };
    const next = { ...first, bootId: "second" };
    expect(await t.mutation(api.agentSubscriptions.claimRun, { ...first, id })).toBeNull();
    await t.mutation(api.workerDevices.heartbeat, { ...first, process: "agent-worker" });
    await t.mutation(api.agentSubscriptions.claimRun, { ...first, id });
    await t.mutation(api.workerDevices.heartbeat, { ...next, process: "agent-worker" });
    await expect(t.mutation(api.agentSubscriptions.completeRun, { ...first, id, status: "error" })).rejects.toThrow(
      /claim/,
    );
    expect(await t.mutation(api.agentSubscriptions.claimRun, { ...next, id })).toBeTruthy();
    expect(await t.mutation(api.agentSubscriptions.claimRun, { ...first, id })).toBeNull();
    expect((await t.mutation(api.agentSubscriptions.reapStaleRuns, first)).reaped).toBe(0);
    expect(await statusOf(t, id)).toMatchObject({ status: "running", claimBoot: "second" });
  });

  it("returns an agent run's current claim, requires owner auth, and returns null after removal", async () => {
    const t = withConvex();
    const id = await seedRun(t, { status: "pending" });
    await expect(t.query(api.agentSubscriptions.getRun, { id })).rejects.toThrow();
    await t.mutation(api.workerDevices.heartbeat, {
      ...auth,
      process: "agent-worker",
      machineId: "worker-a",
      bootId: "boot-a",
    });
    await t.mutation(api.agentSubscriptions.claimRun, { ...auth, id, machineId: "worker-a", bootId: "boot-a" });
    expect(await t.query(api.agentSubscriptions.getRun, { ...auth, id })).toMatchObject({
      _id: id,
      status: "running",
      claimedBy: "worker-a",
      claimBoot: "boot-a",
    });
    await t.run((ctx) => ctx.db.patch(id, { status: "done", claimedBy: "worker-b", claimBoot: "boot-b" }));
    expect(await t.query(api.agentSubscriptions.getRun, { ...auth, id })).toMatchObject({
      status: "done",
      claimedBy: "worker-b",
      claimBoot: "boot-b",
    });
    await t.run((ctx) => ctx.db.delete(id));
    expect(await t.query(api.agentSubscriptions.getRun, { ...auth, id })).toBeNull();
  });
});

describe("recovering runs a dead worker left claimed", () => {
  it.each(["workflow", "done", "error"] as const)("does not reclaim or reap %s runs", async (status) => {
    const t = withConvex();
    const id = await seedRun(t, { status, createdAt: 0 });
    expect(await t.mutation(api.agentSubscriptions.claimRun, { ...auth, id })).toBeNull();
    expect((await t.mutation(api.agentSubscriptions.reapStaleRuns, auth)).reaped).toBe(0);
  });

  it("fails a run still claimed long after the spawn could have finished", async () => {
    const t = withConvex();
    const id = await seedRun(t, { status: "running", startedAt: NOW - STALE_RUN_MS - 1 });

    const r = await t.mutation(api.agentSubscriptions.reapStaleRuns, { now: NOW, ...auth });

    expect(r.reaped).toBe(1);
    const row = await statusOf(t, id);
    expect(row?.status).toBe("error");
    expect(row?.completedAt).toBe(NOW);
  });

  it("leaves a run that is merely slow alone", async () => {
    const t = withConvex();
    const id = await seedRun(t, { status: "running", startedAt: NOW - STALE_RUN_MS + 60_000 });

    const r = await t.mutation(api.agentSubscriptions.reapStaleRuns, { now: NOW, ...auth });

    expect(r.reaped).toBe(0);
    expect((await statusOf(t, id))?.status).toBe("running");
  });

  it("reaps a row claimed before startedAt was recorded, dating it from creation", async () => {
    const t = withConvex();
    // The two real rows that sat for three months predate startedAt; falling
    // back to createdAt is the only thing that can date them.
    const id = await seedRun(t, { status: "running", createdAt: NOW - STALE_RUN_MS - 1, startedAt: undefined });

    const r = await t.mutation(api.agentSubscriptions.reapStaleRuns, { now: NOW, ...auth });

    expect(r.reaped).toBe(1);
    expect((await statusOf(t, id))?.status).toBe("error");
  });

  it("does not touch pending work waiting for a live worker", async () => {
    const t = withConvex();
    const id = await seedRun(t, { status: "pending", createdAt: NOW - STALE_RUN_MS * 10 });

    const r = await t.mutation(api.agentSubscriptions.reapStaleRuns, { now: NOW, ...auth });

    expect(r.reaped).toBe(0);
    expect((await statusOf(t, id))?.status).toBe("pending");
  });

  it("does not re-reap a run it already failed", async () => {
    const t = withConvex();
    await seedRun(t, { status: "running", startedAt: NOW - STALE_RUN_MS - 1 });

    expect((await t.mutation(api.agentSubscriptions.reapStaleRuns, { now: NOW, ...auth })).reaped).toBe(1);
    expect((await t.mutation(api.agentSubscriptions.reapStaleRuns, { now: NOW, ...auth })).reaped).toBe(0);
  });

  it("says how long the row was abandoned, so the cause is datable", async () => {
    const t = withConvex();
    await seedRun(t, { status: "running", startedAt: NOW - 90 * 60_000 });

    await t.mutation(api.agentSubscriptions.reapStaleRuns, { now: NOW, ...auth });

    const row = await t.run(async (ctx) => (await ctx.db.query("agentRuns").collect())[0]);
    expect(row.error).toContain("90min");
  });

  it("keeps a reaped run out of the pending queue a worker would pick up", async () => {
    const t = withConvex();
    await seedRun(t, { status: "running", startedAt: NOW - STALE_RUN_MS - 1 });
    await t.mutation(api.agentSubscriptions.reapStaleRuns, { now: NOW, ...auth });

    const pending = await t.query(api.agentSubscriptions.listRuns, { status: "pending", ...auth });
    expect(pending).toHaveLength(0);
  });
});
