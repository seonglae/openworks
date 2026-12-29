import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ActorStopped, providerStatus, recordProviderFailure, type ProviderName } from "../scripts/actor.mts";
import { createWorkflowWorker } from "../scripts/workflow-worker.mts";

const cwd = process.cwd();
const provider = (name: ProviderName) => ({ name, ready: true });

describe("provider readiness", () => {
  it("publishes only the outage category and rechecks CLI availability after the hold expires", () => {
    const temp = mkdtempSync(join(tmpdir(), "availability-"));
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(temp);
    vi.stubEnv("PATH", "");
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      const unavailable = { name: "codex", ready: false, reason: "CLI unavailable" };
      expect(providerStatus("codex")).toEqual(unavailable);
      recordProviderFailure("codex", "Rate limit exceeded with extra diagnostic details");
      expect(providerStatus("codex")).toEqual({ name: "codex", ready: false, reason: "Rate limited", until: 900_000 });
      vi.setSystemTime(900_000);
      expect(providerStatus("codex")).toEqual(unavailable);
    } finally {
      cwd.mockRestore();
      rmSync(temp, { recursive: true, force: true });
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });
});

describe("workflow step poller", () => {
  const owner = { machineId: "worker-a", bootId: "boot-a" };
  const step = {
    _id: "one",
    order: ["claude", "codex"],
    input: "Rendered prompt",
    mode: "agent",
    tools: true,
    outputKind: "text",
  };

  function batch(steps = [step], draining = false) {
    const runActor = vi.fn().mockResolvedValue({ stdout: "Plain reply\n" });
    const convexFetch = vi.fn(async (fn: string, _args: Record<string, unknown>) => {
      if (fn === "workflows:claimStep") return steps.shift() ?? null;
      return true;
    });
    const w = createWorkflowWorker({ owner, cwd, convex: convexFetch, actor: runActor, provider });
    if (draining) w.stop();
    return { poll: w.pollWorkflowSteps as () => Promise<void>, runActor, convexFetch };
  }

  it("shares the exact claim check with a room and submits its final message without an actor wrapper", async () => {
    const room = {
      ...step,
      kind: "room",
      roomName: "Review / run / discuss",
      roomId: "ar",
      participants: [{ provider: "codex", count: 2 }],
      outputKind: "json",
    };
    const runWorkflowRoom = vi.fn().mockResolvedValue('{"ok":true}');
    const runActor = vi.fn();
    const convexFetch = vi.fn().mockResolvedValueOnce(room).mockResolvedValue(null);
    const w = createWorkflowWorker({
      owner,
      cwd,
      convex: convexFetch,
      actor: runActor,
      room: runWorkflowRoom,
      provider,
    });
    await w.pollWorkflowSteps();
    expect(runActor).not.toHaveBeenCalled();
    expect(runWorkflowRoom).toHaveBeenCalledWith({
      roomName: room.roomName,
      roomId: "ar",
      participants: room.participants,
      outputKind: "json",
      brief: step.input,
      cwd,
      stillWanted: expect.any(Function),
    });
    expect(convexFetch).toHaveBeenCalledWith("workflows:completeStep", {
      ...owner,
      stepId: "one",
      output: '{"ok":true}',
    });
    const { stillWanted } = runWorkflowRoom.mock.calls[0][0];
    const live = { status: "running", claimedBy: owner.machineId, claimBoot: owner.bootId };
    convexFetch.mockResolvedValueOnce(live).mockResolvedValueOnce({ ...live, claimBoot: "other" });
    expect(await stillWanted()).toBe(true);
    expect(await stillWanted()).toBe(false);
    expect(convexFetch).toHaveBeenLastCalledWith("workflows:getStep", { stepId: "one" });
  });

  it("passes the rendered prompt, order, mode and tool choice through runActor and drains newly ready steps", async () => {
    const b = batch([step, { ...step, _id: "two", mode: "chat", tools: false, outputKind: "json" }]);
    b.runActor
      .mockResolvedValueOnce({ stdout: "Plain reply\n" })
      .mockResolvedValueOnce({ stdout: 'Reply:\n{"verdict":"yes"}\nDone' });
    await b.poll();
    expect(b.runActor).toHaveBeenCalledTimes(2);
    expect(b.runActor.mock.calls[0][0]).toMatchObject({
      order: step.order,
      prompt: step.input,
      mode: "agent",
      skipMcp: false,
      stillWanted: expect.any(Function),
    });
    expect(b.runActor.mock.calls[1][0]).toMatchObject({ mode: "chat", skipMcp: true });
    expect(b.convexFetch.mock.calls).toEqual([
      ["workflows:claimStep", owner],
      ["workflows:completeStep", { ...owner, stepId: "one", output: "Plain reply" }],
      ["workflows:claimStep", owner],
      ["workflows:completeStep", { ...owner, stepId: "two", output: '{"verdict":"yes"}' }],
      ["workflows:claimStep", owner],
    ]);
  });

  it("hands on Claude chat's answer as trimmed text, never its result envelope", async () => {
    const b = batch([{ ...step, mode: "chat" }]);
    b.runActor.mockResolvedValue({ provider: "claude", stdout: `${JSON.stringify({ result: "accept\n" })}\n` });
    await b.poll();
    expect(b.convexFetch).toHaveBeenCalledWith("workflows:completeStep", { ...owner, stepId: "one", output: "accept" });
  });

  it("fails a step whose Claude chat reports an error on a zero exit", async () => {
    const b = batch([{ ...step, mode: "chat" }]);
    b.runActor.mockResolvedValue({
      provider: "claude",
      stdout: JSON.stringify({ is_error: true, result: "usage limit reached" }),
    });
    await b.poll();
    expect(b.convexFetch).toHaveBeenCalledWith("workflows:failStep", {
      ...owner,
      stepId: "one",
      error: "usage limit reached",
    });
  });

  it.each([
    ['Here: [{"a":1}]', '[{"a":1}]'],
    ['Here: [{"a":1}, 2].', '[{"a":1}, 2]'],
    ['As in [1]: {"a":[1]}', '{"a":[1]}'],
  ])("keeps the array around an object when it reads %s", async (stdout, output) => {
    const b = batch([{ ...step, outputKind: "json" }]);
    b.runActor.mockResolvedValue({ stdout });
    await b.poll();
    expect(b.convexFetch).toHaveBeenCalledWith("workflows:completeStep", { ...owner, stepId: "one", output });
  });

  it("preserves a fenced JSON array inside Claude chat's result envelope", async () => {
    const b = batch([{ ...step, mode: "chat", outputKind: "json" }]);
    b.runActor.mockResolvedValue({
      provider: "claude",
      stdout: JSON.stringify({ result: '```json\n[{"ok":true}]\n```' }),
    });
    await b.poll();
    expect(b.convexFetch).toHaveBeenCalledWith("workflows:completeStep", {
      ...owner,
      stepId: "one",
      output: '[{"ok":true}]',
    });
  });

  it.each([
    ["provider", "provider failed"],
    ["output", "No JSON in workflow step output"],
    ["completion", "write failed"],
  ])("reports a %s error against the claimed boot", async (stage, error) => {
    const b = batch(stage === "completion" ? [] : [{ ...step, outputKind: "json" }]);
    b.runActor.mockResolvedValue({ stdout: stage === "output" ? "no object" : "{}" });
    if (stage === "provider") b.runActor.mockRejectedValue(new Error("provider failed"));
    if (stage === "completion")
      b.convexFetch.mockResolvedValueOnce(step).mockRejectedValueOnce(new Error("write failed"));
    await b.poll();
    expect(b.convexFetch).toHaveBeenCalledWith("workflows:failStep", { ...owner, stepId: "one", error });
    expect(b.runActor).toHaveBeenCalledOnce();
  });

  it("reserves its guard before claiming and takes no new work while draining", async () => {
    const b = batch();
    const first = b.poll();
    await b.poll();
    await first;
    expect(b.convexFetch.mock.calls.filter(([fn]) => fn === "workflows:claimStep")).toHaveLength(2);
    const stopped = batch([step], true);
    await stopped.poll();
    expect(stopped.convexFetch).not.toHaveBeenCalled();
  });

  it("interrupts an active actor on shutdown without failing or reclaiming its step", async () => {
    const convex = vi.fn().mockResolvedValueOnce(step).mockResolvedValue(null);
    const actor = vi
      .fn()
      .mockImplementation(
        ({ signal }: { signal: AbortSignal }) =>
          new Promise((_, reject) => signal.addEventListener("abort", () => reject(new ActorStopped()))),
      );
    const worker = createWorkflowWorker({ owner, cwd, convex, actor, provider });
    const polling = worker.pollWorkflowSteps();
    await vi.waitFor(() => expect(actor).toHaveBeenCalledOnce());
    worker.stop();
    await polling;
    expect(worker.running).toBe(false);
    expect(convex.mock.calls).toEqual([["workflows:claimStep", owner]]);
  });

  it("checks the current claim on every attempt and never reports stopped work as a failure", async () => {
    const actor = vi.fn().mockRejectedValue(new ActorStopped());
    const convex = vi.fn().mockResolvedValueOnce(step).mockResolvedValue(null);
    const worker = createWorkflowWorker({ owner, cwd, convex, actor, provider });
    await worker.pollWorkflowSteps();
    expect(convex.mock.calls.map(([name]) => name)).toEqual(["workflows:claimStep", "workflows:claimStep"]);
    const { stillWanted } = actor.mock.calls[0][0];
    const live = { status: "running", claimedBy: owner.machineId, claimBoot: owner.bootId };
    for (const row of [
      null,
      { ...live, status: "cancelled" },
      { ...live, claimedBy: "other" },
      { ...live, claimBoot: "other" },
      live,
    ]) {
      convex.mockResolvedValueOnce(row);
      expect(await stillWanted()).toBe(row === live);
      expect(convex).toHaveBeenLastCalledWith("workflows:getStep", { stepId: step._id });
    }
  });

  it("uses only the verified vault and aborts if its path changes", async () => {
    const sink = { ...step, kind: "sink", connector: "obsidian", operation: "writeNote", vaultPath: cwd };
    const convex = vi.fn().mockResolvedValueOnce(sink).mockResolvedValue(null);
    const actor = vi.fn();
    const connector = vi.fn().mockResolvedValue("note.md");
    const worker = createWorkflowWorker({ owner, cwd, convex, actor, connector, provider });
    await worker.pollWorkflowSteps();
    expect(actor).not.toHaveBeenCalled();
    expect(connector).toHaveBeenCalledWith({ ...sink, stillWanted: expect.any(Function) });
    expect(convex).toHaveBeenCalledWith("workflows:completeStep", { ...owner, stepId: step._id, output: "note.md" });
    convex.mockResolvedValueOnce({
      status: "running",
      claimedBy: owner.machineId,
      claimBoot: owner.bootId,
      vaultPath: undefined,
    });
    await expect(connector.mock.calls[0][0].stillWanted()).rejects.toThrow("Vault connection changed");
  });

  it("refreshes AgentRoom and provider readiness on every heartbeat", async () => {
    const convex = vi.fn();
    const roomReady = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const worker = createWorkflowWorker({
      owner,
      cwd,
      convex,
      roomReady,
      provider: (name) => ({ name, ready: name === "codex" }),
    });
    for (const ready of [true, false]) {
      await worker.heartbeat();
      expect(convex).toHaveBeenLastCalledWith("workerDevices:heartbeat", {
        ...owner,
        providers: [
          { name: "codex", ready: true },
          { name: "antigravity", ready: false },
          { name: "claude", ready: false },
          { name: "agentroom", ready },
        ],
      });
    }
  });

  it("skips providers that have gone offline since the last heartbeat", async () => {
    const actor = vi.fn().mockResolvedValue({ stdout: "ok" });
    const convex = vi.fn().mockResolvedValueOnce(step).mockResolvedValue(null);
    await createWorkflowWorker({
      owner,
      cwd,
      convex,
      actor,
      provider: (name) => ({ name, ready: name === "codex" }),
    }).pollWorkflowSteps();
    expect(actor.mock.calls[0][0].order).toEqual(["codex"]);
  });
});

it("finishes a step while draining and leaves the next claim to the replacement worker", async () => {
  const owner = { machineId: "local", bootId: "a" };
  let draining = false;
  const convex = vi.fn().mockResolvedValueOnce({ _id: "one", order: ["claude"], input: "prompt", mode: "agent" });
  const actor = vi.fn().mockImplementation(async () => {
    draining = true;
    return { provider: "claude", stdout: "result" };
  });
  const worker = createWorkflowWorker({ owner, cwd, actor, convex, provider, draining: () => draining });
  await worker.pollWorkflowSteps();
  expect(convex.mock.calls.map(([fn]) => fn)).toEqual(["workflows:claimStep", "workflows:completeStep"]);
});
