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
