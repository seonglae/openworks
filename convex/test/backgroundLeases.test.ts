import { expect, it } from "vitest";
import { api } from "../_generated/api.js";
import { auth, withConvex } from "./harness.setup.ts";

const period = { ...auth, kind: "daily" as const, periodKey: "day" };
const a = { machineId: "first", bootId: "one" };
const b = { machineId: "second", bootId: "two" };
it("tracks one monthly delivery across workers and allows retries only before an attempt", async () => {
  const t = withConvex();
  for (const worker of [a, b]) await t.mutation(api.workerDevices.heartbeat, { ...worker, ...auth });
  const month = { ...auth, kind: "monthly" as const, periodKey: "2026-12" };
  const first = { ...month, ...a };
  const next = { ...month, ...b };
  expect(await t.mutation(api.digest.claimSend, first)).toBe(true);
  expect(await t.mutation(api.digest.claimSend, next)).toBe(false);
  expect(await t.mutation(api.digest.recordSend, { ...first, error: "Snapshot failed" })).toBe(true);
  expect(await t.mutation(api.digest.retrySend, month)).toBe(true);
  expect(await t.mutation(api.digest.claimSend, next)).toBe(true);
  expect(await t.mutation(api.digest.markAttempt, next)).toBe(true);
  expect(await t.mutation(api.digest.releaseClaim, next)).toBe(false);
  expect(await t.mutation(api.digest.recordSend, { ...next, subject: "December" })).toBe(true);
  expect(await t.mutation(api.digest.retrySend, month)).toBe(false);
  expect(await t.mutation(api.digest.claimSend, first)).toBe(false);
  expect(await t.mutation(api.digest.claimSend, { ...first, periodKey: "2027-01" })).toBe(true);
});

it("uses the reported month's local dates for reports, plans and meals", async () => {
  const t = withConvex();
  await t.run(async (ctx) => {
    for (const date of ["2028-01-31", "2028-02-01", "2028-02-29", "2028-03-01"]) {
      await ctx.db.insert("researchReports", {
        researchSlug: "routing",
        author: "agent",
        day: date,
        body: date,
        createdAt: 1,
        updatedAt: 1,
      });
      await ctx.db.insert("planItems", {
        planSlug: "work",
        kind: "todo",
        title: date,
        done: false,
        order: 1,
        tags: [],
        date,
      });
      await ctx.db.insert("foodEntries", { date, status: "done", createdAt: 1, kcal: date.includes("-02-") ? 1 : 10 });
    }
  });
  const snapshot = await t.query(api.digest.snapshot, {
    ...auth,
    since: Date.parse("2028-02-01T00:00:00+09:00"),
    until: Date.parse("2028-03-01T00:00:00+09:00"),
    days: { from: "2028-02-01", through: "2028-02-29" },
  });
  const expected = ["2028-02-01", "2028-02-29"];
  expect(snapshot.research.reports.map((r) => r.day).sort()).toEqual(expected);
  expect(snapshot.planItems.map((p) => p.date).sort()).toEqual(expected);
  expect(snapshot.diet).toMatchObject({ entries: 2, days: 2, kcal: 2 });
});

it("keeps recent reports and the month's plans when the read limit is reached", async () => {
  const t = withConvex();
  await t.run(async (ctx) => {
    for (let i = 0; i <= 200; i++) {
      await ctx.db.insert("researchReports", {
        researchSlug: "routing",
        author: `agent-${i}`,
        day: i < 200 ? "2026-06-01" : "2026-06-30",
        body: "Progress",
        createdAt: i,
        updatedAt: i,
      });
      await ctx.db.insert("planItems", {
        planSlug: "work",
        kind: "todo",
        title: "Review",
        done: false,
        order: i,
        tags: [],
        date: i < 200 ? "2026-05-31" : "2026-06-01",
      });
    }
  });
  const snapshot = await t.query(api.digest.snapshot, {
    ...auth,
    since: Date.UTC(2026, 5, 1),
    until: Date.UTC(2026, 6, 1),
    days: { from: "2026-06-01", through: "2026-06-30" },
  });
  expect(snapshot.truncated).toBe(true);
  expect(snapshot.research.reports).toHaveLength(200);
  expect(snapshot.research.reports[0].day).toBe("2026-06-30");
  expect(snapshot.planItems.map((p) => p.date)).toEqual(["2026-06-01"]);
});

it("lets only the current owner mark a digest and never reclaims a marked period", async () => {
  const t = withConvex();
  for (const worker of [a, b]) await t.mutation(api.workerDevices.heartbeat, { ...worker, ...auth });
  const first = { ...period, ...a },
    next = { ...period, ...b };
  expect(await t.mutation(api.digest.claimSend, first)).toBe(true);
  const [row] = await t.query(api.digest.recentSends, auth);
  await t.run((ctx) => ctx.db.patch(row._id, { claimedAt: 1 }));
  expect(await t.mutation(api.digest.claimSend, next)).toBe(false);
  await t.mutation(api.workerDevices.heartbeat, { ...auth, ...a, bootId: "restart" });
  expect(await t.mutation(api.digest.claimSend, next)).toBe(true);
  expect(await t.mutation(api.digest.markAttempt, first)).toBe(false);
  expect(await t.mutation(api.digest.releaseClaim, first)).toBe(false);
  expect(await t.mutation(api.digest.markAttempt, next)).toBe(true);
  expect(await t.mutation(api.digest.markAttempt, next)).toBe(false);
  expect(await t.mutation(api.digest.releaseClaim, next)).toBe(false);
  await t.mutation(api.workerDevices.heartbeat, { ...auth, ...b, bootId: "restart" });
  expect(await t.mutation(api.digest.claimSend, { ...next, bootId: "restart" })).toBe(false);
  expect(await t.mutation(api.digest.retrySend, period)).toBe(false);
  expect(await t.query(api.digest.recentSends, auth)).toHaveLength(1);
});
it("allows an explicit retry after preparation failed, never after a successful send", async () => {
  const t = withConvex();
  await t.mutation(api.digest.claimSend, period);
  expect(await t.mutation(api.digest.retrySend, period)).toBe(false);
  await t.mutation(api.digest.recordSend, { ...period, error: "Could not prepare" });
  expect(await t.mutation(api.digest.claimSend, period)).toBe(false);
  expect(await t.mutation(api.digest.retrySend, period)).toBe(true);
  expect(await t.mutation(api.digest.claimSend, period)).toBe(true);
  expect(await t.mutation(api.digest.markAttempt, period)).toBe(true);
  await t.mutation(api.digest.recordSend, { ...period, subject: "Today" });
  expect(await t.mutation(api.digest.retrySend, period)).toBe(false);
  expect(await t.mutation(api.digest.claimSend, period)).toBe(false);
});
it("gives back a period that was claimed and never attempted, for anybody to take", async () => {
  const t = withConvex();
  for (const worker of [a, b]) await t.mutation(api.workerDevices.heartbeat, { ...worker, ...auth });
  expect(await t.mutation(api.digest.claimSend, { ...period, ...a })).toBe(true);
  expect(await t.mutation(api.digest.claimSend, { ...period, ...b })).toBe(false);
  expect(await t.mutation(api.digest.releaseClaim, { ...period, ...a })).toBe(true);
  expect(await t.mutation(api.digest.claimSend, { ...period, ...b })).toBe(true);
});
it("never mails a period again that a worker from before the update has claimed", async () => {
  const t = withConvex();
  await t.mutation(api.workerDevices.heartbeat, { ...a, ...auth });
  // It claims, mails and records, and knows nothing of owners or attempts.
  expect(await t.mutation(api.digest.claimSend, period)).toBe(true);
  const [row] = await t.query(api.digest.recentSends, auth);
  await t.run((ctx) => ctx.db.patch(row._id, { claimedAt: 1 }));
  expect(await t.mutation(api.digest.claimSend, { ...period, ...a })).toBe(false);
  await t.mutation(api.digest.recordSend, { ...period, subject: "Today" });
  const [sent] = await t.query(api.digest.recentSends, auth);
  expect(sent).toMatchObject({ subject: "Today", sentAt: expect.any(Number) });
  expect(await t.mutation(api.digest.claimSend, { ...period, ...a })).toBe(false);
});
