import { expect, it } from "vitest";
import { api } from "../_generated/api.js";
import { auth, withConvex } from "./harness.setup.ts";

const owner = { machineId: "one", bootId: "old" };
it("keeps separate heartbeats for both processes and drops stale readiness on restart", async () => {
  const t = withConvex();
  const beat = (args: typeof owner & { process?: string; providers?: { name: string; ready: boolean }[] }) =>
    t.mutation(api.workerDevices.heartbeat, { ...auth, ...args });
  const first = await beat({ ...owner, providers: [{ name: "claude", ready: true }] });
  await beat({ ...owner, process: "agent-worker", bootId: "agent" });
  await beat({ ...owner, machineId: "two" });
  expect(await beat({ ...owner, process: "worker", bootId: "next" })).toBe(first);
  const list = await t.query(api.workerDevices.list, auth);
  expect(list).toHaveLength(3);
  expect(list.find((d) => d._id === first)?.providers).toBeUndefined();
  expect(list.find((d) => d.process === "agent-worker")?.bootId).toBe("agent");
});
it("protects the device list, heartbeats and recovery", async () => {
  const t = withConvex();
  await expect(t.query(api.workerDevices.list, {})).rejects.toThrow();
  await expect(t.mutation(api.workerDevices.heartbeat, owner)).rejects.toThrow();
  await expect(t.mutation(api.jobs.requeueOrphans, owner)).rejects.toThrow();
});
