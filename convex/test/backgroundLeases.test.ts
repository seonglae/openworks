import { expect, it } from "vitest";
import { api } from "../_generated/api.js";
import { auth, withConvex } from "./harness.setup.ts";

const period = { ...auth, kind: "daily" as const, periodKey: "day" };
const a = { machineId: "first", bootId: "one" };
const b = { machineId: "second", bootId: "two" };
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
it("can release an unattempted legacy claim and recover it after thirty minutes", async () => {
  const t = withConvex();
  await t.mutation(api.digest.claimSend, period);
  expect(await t.mutation(api.digest.releaseClaim, period)).toBe(true);
  await t.mutation(api.digest.claimSend, period);
  const [row] = await t.query(api.digest.recentSends, auth);
  await t.run((ctx) => ctx.db.patch(row._id, { claimedAt: Date.now() - 1800000 }));
  expect(await t.mutation(api.digest.claimSend, period)).toBe(true);
});
