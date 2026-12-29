import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../_generated/api.js";
import { auth, withConvex } from "./harness.setup.ts";
import { STALE_RUN_MS, HEARTBEAT_FRESH_MS } from "../lib/claimLease.ts";

const now = 2_000_000_000_000;
const a = { machineId: "first", bootId: "one" };
const b = { machineId: "second", bootId: "two" };
const queues = ["mailbox", "calendar", "citations", "diet", "setup", "phase"] as const;
type Owner = Partial<typeof a>;

async function fixture(queue: (typeof queues)[number]) {
  const t = withConvex();
  const process = queue === "phase" ? "agent-worker" : "worker";
  const beat = (owner: typeof a, kind = process) =>
    t.mutation(api.workerDevices.heartbeat, { ...auth, ...owner, process: kind });
  const base = { createdAt: now, status: "pending" as const };
  const seed = await t.run(async (ctx) => {
    switch (queue) {
      case "mailbox":
        return { queue, id: await ctx.db.insert("mailboxRequests", { ...base, kind: "list" }) } as const;
      case "calendar":
        return {
          queue,
          id: await ctx.db.insert("calendarRequests", { ...base, kind: "syncDay", date: "day", planSlug: "plan" }),
        } as const;
      case "citations":
        return {
          queue,
          id: await ctx.db.insert("citationRequests", { ...base, kind: "sync", researchSlug: "project" }),
        } as const;
      case "diet":
        return { queue, id: await ctx.db.insert("foodEntries", { ...base, date: "day" }) } as const;
      case "phase":
        return { queue, id: await ctx.db.insert("researchPhaseRuns", { ...base, researchSlug: "project" }) } as const;
      case "setup":
        return {
          queue,
          id: await ctx.db.insert("setupRequests", { ...base, kind: "verify_gh", updatedAt: now }),
        } as const;
    }
  });
  const { id } = seed;
  async function claim(owner: Owner = {}) {
    const args = { ...auth, ...owner };
    switch (seed.queue) {
      case "mailbox":
        return !!(await t.mutation(api.mailbox.claimRequest, { ...args, id: seed.id }));
      case "calendar":
        return !!(await t.mutation(api.calendar.claimRequest, { ...args, id: seed.id }));
      case "citations":
        return !!(await t.mutation(api.researchCitations.claimRequest, { ...args, id: seed.id }));
      case "phase":
        return !!(await t.mutation(api.researchPhaseInfer.claimRun, { ...args, id: seed.id }));
      case "setup":
        return !!(await t.mutation(api.setup.claim, args));
      case "diet":
        return t.mutation(api.diet.claimEntry, { ...args, entryId: seed.id });
    }
  }
  async function ready() {
    const args = { ...auth, ...b };
    switch (queue) {
      case "mailbox":
        return (await t.query(api.mailbox.getPendingRequest, args))?._id === id;
      case "calendar":
        return (await t.query(api.calendar.getPendingRequest, args))?._id === id;
      case "citations":
        return (await t.query(api.researchCitations.getPendingRequest, args))?._id === id;
      case "phase":
        return (await t.query(api.researchPhaseInfer.getPendingRun, args))?._id === id;
      case "setup":
        return (await t.query(api.setup.ready, args)) === id;
      case "diet":
        return (await t.query(api.diet.getPending, args)).some((row) => row._id === id);
    }
  }
  return { beat, claim, ready, process, read: () => t.run((ctx) => ctx.db.get(id)) };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
});
afterEach(() => {
  vi.useRealTimers();
});
describe.each(queues)("%s claims", (queue) => {
  it("uses the correct process heartbeat, including the exact freshness boundary", async () => {
    const q = await fixture(queue);
    expect(await q.claim(a)).toBe(false);
    await q.beat(a);
    expect(await q.claim(a)).toBe(true);
    expect(await q.read()).toMatchObject({ claimedBy: a.machineId, claimBoot: a.bootId, claimedAt: now });
    vi.setSystemTime(now + 10 * STALE_RUN_MS);
    await q.beat(a);
    vi.setSystemTime(now + 10 * STALE_RUN_MS + HEARTBEAT_FRESH_MS);
    await q.beat(b);
    expect(await q.ready()).toBe(false);
    expect(await q.claim(b)).toBe(false);
    vi.setSystemTime(Date.now() + 1);
    await q.beat(a, q.process === "worker" ? "agent-worker" : "worker");
    expect(await q.ready()).toBe(true);
    expect(await q.claim(b)).toBe(true);
    expect(await q.read()).toMatchObject({ claimedBy: b.machineId, claimBoot: b.bootId });
  });
  it("honors a restart and rejects the former boot", async () => {
    const q = await fixture(queue);
    await q.beat(a);
    await q.claim(a);
    const next = { ...a, bootId: "new" };
    await q.beat(next);
    expect(await q.claim(a)).toBe(false);
    expect(await q.claim(next)).toBe(true);
    expect(await q.claim(a)).toBe(false);
  });
  it("keeps the legacy thirty-minute boundary", async () => {
    const q = await fixture(queue);
    await q.claim();
    vi.setSystemTime(now + STALE_RUN_MS - 1);
    await q.beat(b);
    expect(await q.ready()).toBe(false);
    expect(await q.claim(b)).toBe(false);
    vi.setSystemTime(now + STALE_RUN_MS);
    expect(await q.ready()).toBe(true);
    expect(await q.claim(b)).toBe(true);
  });
});

it("ignores a delayed completion after the request moved to another process", async () => {
  const t = withConvex();
  const { id } = await t.mutation(api.mailbox.requestList, auth);
  for (const worker of [a, { ...a, bootId: "restart" }]) {
    await t.mutation(api.workerDevices.heartbeat, { ...auth, ...worker });
    await t.mutation(api.mailbox.claimRequest, { ...auth, ...worker, id });
  }
  await t.mutation(api.mailbox.completeRequest, { ...auth, ...a, id, status: "error" });
  expect(await t.query(api.mailbox.getRequest, { ...auth, id })).toMatchObject({
    status: "running",
    claimBoot: "restart",
  });
});
