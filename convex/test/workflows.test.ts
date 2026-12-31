import type { RoomNode, SinkNode, SourceNode, WorkflowCallNode, WorkflowDocument } from "@openworks/workflow";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agent, workflow } from "../../packages/workflow/test/fixtures.ts";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { auth, withConvex } from "./harness.setup.ts";

const workflows = api.workflows;
type Harness = ReturnType<typeof withConvex>;
const now = Date.UTC(2026, 11, 18);
const a = { ...auth, machineId: "worker-a", bootId: "boot-a" };
const b = { ...auth, machineId: "worker-b", bootId: "boot-b" };
const single = workflow([agent("draft", "Draft {{inputs.topic}}")]);
const parallel = workflow(
  [agent("left"), agent("right")],
  [
    { from: "in", to: "left" },
    { from: "in", to: "right" },
    { from: "left", to: "out" },
    { from: "right", to: "out" },
  ],
);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
});
afterEach(() => vi.useRealTimers());

function heartbeat(t: Harness, caller: typeof a, ...names: string[]) {
  return t.mutation(api.workerDevices.heartbeat, {
    ...caller,
    providers: names.map((name) => ({ name, ready: true })),
  });
}

function save(t: Harness, doc: WorkflowDocument) {
  return t.mutation(workflows.save, { ...auth, doc: JSON.stringify(doc) });
}

async function queue(t: Harness, doc = single) {
  await save(t, doc);
  const { runId } = await t.mutation(workflows.startRun, { ...auth, slug: doc.id, inputs: { topic: "Ink" } });
  return {
    runId,
    read: () => t.query(workflows.getRun, { ...auth, runId }),
    claim: (caller = a) => t.mutation(workflows.claimStep, caller),
    ready: (caller = a) => t.query(workflows.readyStep, caller),
    complete: (stepId: Id<"workflowSteps">, output: string, caller = a) =>
      t.mutation(workflows.completeStep, { ...caller, stepId, output }),
    fail: (stepId: Id<"workflowSteps">, error: string, caller = a) =>
      t.mutation(workflows.failStep, { ...caller, stepId, error }),
  };
}

describe("workflow documents", () => {
  it("rejects malformed JSON, unusable provider orders and invalid graphs without saving a version", async () => {
    const t = withConvex();
    await save(t, single);
    await expect(t.mutation(workflows.save, { ...auth, doc: "{" })).rejects.toThrow("Invalid workflow JSON");
    await expect(save(t, workflow([{ ...agent("a"), providers: { order: [] } }]))).rejects.toThrow();
    await expect(save(t, workflow([{ ...agent("a"), providers: { pin: "other" } }]))).rejects.toThrow(
      "a: Unknown provider: other",
    );
    await expect(save(t, workflow([agent("bad", "{{inputs.missing}}")]))).rejects.toThrow("Invalid template path");
    await expect(save(t, { ...single, edges: [{ from: "in", to: "missing" }] })).rejects.toThrow("Unknown target");
    expect(await t.query(workflows.get, { ...auth, slug: single.id })).toMatchObject({ version: 1, versions: [] });
  });

  it("names an unsupported node before adapter validation", async () => {
    const t = withConvex();
    const doc = { ...single, nodes: [...single.nodes, { id: "later", kind: "loop" }] };
    await expect(t.mutation(workflows.save, { ...auth, doc: JSON.stringify(doc) })).rejects.toThrow(
      "Node later: kind loop is not supported yet",
    );
    expect(await t.query(workflows.list, auth)).toEqual([]);
  });

  it("keeps prior versions under one slug and hides archived workflows from new runs", async () => {
    const t = withConvex();
    const { workflowId } = await save(t, single);
    const ref = { ...auth, slug: single.id };
    vi.setSystemTime(now + 1000);
    const edited = { ...single, name: "Second" };
    expect(await save(t, edited)).toEqual({ workflowId, slug: single.id, version: 2 });
    await save(t, { ...edited, name: "Third" });
    expect(await t.query(workflows.list, auth)).toMatchObject([{ _id: workflowId, name: "Third", version: 3 }]);
    expect(await t.query(workflows.get, ref)).toMatchObject({
      version: 3,
      versions: [
        { version: 2, doc: JSON.stringify(edited), createdAt: now + 1000 },
        { version: 1, doc: JSON.stringify(single), createdAt: now },
      ],
    });
    await t.mutation(workflows.archive, ref);
    expect(await t.query(workflows.list, auth)).toEqual([]);
    expect(await t.query(workflows.get, ref)).toMatchObject({ archived: true });
    await expect(t.mutation(workflows.startRun, ref)).rejects.toThrow("archived");
  });

  it("requires owner access to documents, runs, claims and results", async () => {
    const t = withConvex();
    const run = await queue(t);
    const stepId = (await run.read())!.steps[0]._id;
    const caller = { machineId: a.machineId, bootId: a.bootId };
    await expect(t.query(workflows.list, {})).rejects.toThrow("auth required");
    await expect(t.mutation(workflows.save, { doc: "{}" })).rejects.toThrow("auth required");
    await expect(t.query(workflows.getRun, { runId: run.runId })).rejects.toThrow("auth required");
    await expect(t.mutation(workflows.cancelRun, { runId: run.runId })).rejects.toThrow("auth required");
    await expect(t.query(workflows.readyStep, caller)).rejects.toThrow("auth required");
    await expect(t.mutation(workflows.claimStep, caller)).rejects.toThrow("auth required");
    await expect(t.mutation(workflows.completeStep, { ...caller, stepId, output: "" })).rejects.toThrow(
      "auth required",
    );
    await expect(t.mutation(workflows.failStep, { ...caller, stepId, error: "" })).rejects.toThrow("auth required");
  });
});

describe("workflow rooms", () => {
  const room: RoomNode = {
    id: "discuss",
    kind: "room",
    brief: "Discuss {{inputs.topic}}",
    participants: [
      { provider: "codex", count: 2 },
      { provider: "claude", count: 1, role: "lead" },
    ],
    output: "json",
  };

  it("validates the room and its providers before saving", async () => {
    const t = withConvex();
    for (const [provider, count, problem] of [
      ["other", 1, "Unknown provider"],
      ["codex", 0, "positive integer"],
    ] as const) {
      await expect(save(t, workflow([{ ...room, participants: [{ provider, count }] }]))).rejects.toThrow(problem);
    }
    await expect(save(t, workflow([{ ...room, brief: "{{inputs.unknown}}" }]))).rejects.toThrow("Invalid template");
  });

  it("requires a room host with every provider ready, then applies the lead's JSON output", async () => {
    const t = withConvex();
    const run = await queue(t, workflow([room, agent("use", "{{nodes.discuss.output.title}}")]));
    await heartbeat(t, a, "codex", "claude");
    await heartbeat(t, b, "agentroom", "claude");
    expect(await run.ready()).toBeNull();
    expect(await run.claim()).toBeNull();
    expect(await run.claim(b)).toBeNull();
    for (const unavailable of ["agentroom", "claude"]) {
      await t.mutation(api.workerDevices.heartbeat, {
        ...a,
        providers: ["agentroom", "codex", "claude"].map((name) => ({ name, ready: name !== unavailable })),
      });
      expect(await run.claim()).toBeNull();
    }
    await heartbeat(t, a, "agentroom", "codex", "claude");
    const step = (await run.claim())!;
    expect(step).toMatchObject({
      kind: "room",
      input: "Discuss Ink",
      participants: room.participants,
      outputKind: "json",
      roomName: `Review / ${run.runId} / discuss`,
      roomId: expect.any(String),
    });
    expect(await run.complete(step._id, '{"title":"Approved"}')).toBe("done");
    expect((await run.read())!.steps[0].roomId).toBe(step.roomId);
    expect(await run.claim()).toMatchObject({ nodeId: "use", input: "Approved" });
  });

  it("uses a fresh room for a retry and ignores a fallback that cannot host the room", async () => {
    const t = withConvex();
    const run = await queue(t, workflow([room]));
    await heartbeat(t, a, "agentroom", "codex", "claude");
    await heartbeat(t, b, "agentroom", "codex", "claude");
    await heartbeat(t, { ...b, machineId: "no-room" }, "codex", "claude");
    const first = (await run.claim())!;
    expect(await run.fail(first._id, "lost seats")).toBe("ready");
    const retry = (await run.claim(b))!;
    expect(retry.roomId).not.toBe(first.roomId);
    expect(await run.complete(first._id, "{}", a)).toBeNull();
    expect(await run.complete(retry._id, "bad JSON", b)).toBe("failed");
    expect(await run.read()).toMatchObject({ status: "failed", reason: "Invalid JSON output from node discuss" });
  });
});

describe("workflow calls", () => {
  const child = { ...single, id: "child" };
  const call: WorkflowCallNode = {
    kind: "workflow",
    id: "call",
    workflowId: child.id,
    inputs: { topic: "About {{inputs.topic}}", nested: [true, "{{inputs.topic}}"] },
  };
  const parent = workflow([call]);

  it("refuses missing, archived, directly recursive and transitively recursive targets", async () => {
    const t = withConvex();
    await expect(save(t, parent)).rejects.toThrow("Unknown workflow: child");
    await expect(save(t, workflow([{ ...call, workflowId: parent.id }]))).rejects.toThrow("Workflow cycle");
    await save(t, child);
    await save(t, parent);
    await save(t, { ...workflow([{ ...call, workflowId: parent.id }]), id: "outer" });
    await expect(save(t, { ...workflow([{ ...call, workflowId: "outer" }]), id: child.id })).rejects.toThrow(
      "Workflow cycle: child -> outer -> review -> child",
    );
    await t.mutation(workflows.archive, { ...auth, slug: child.id });
    await expect(save(t, parent)).rejects.toThrow("Unknown workflow: child");
    const { runId } = await t.mutation(workflows.startRun, { ...auth, slug: parent.id, inputs: { topic: "Ink" } });
    expect(await t.query(workflows.getRun, { ...auth, runId })).toMatchObject({
      status: "failed",
      reason: "Unknown or archived workflow: child",
      steps: [{ status: "failed" }],
    });
  });

  it("starts a linked child with rendered inputs and feeds its typed result to the next step", async () => {
    const t = withConvex();
    await save(t, { ...workflow([{ ...agent("draft", "Draft {{inputs.topic}}"), output: "json" }]), id: child.id });
    const run = await queue(t, workflow([call, agent("delivery", "Send {{nodes.call.output.title}}")]));
    const [step] = (await run.read())!.steps;
    expect(step).toMatchObject({ status: "running", kind: "workflow", childRunId: expect.any(String) });
    const ref = { ...auth, runId: step.childRunId! };
    const snapshot = (await t.query(workflows.getRun, ref))!;
    expect(snapshot.attachedTo).toEqual({ kind: "workflowStep", id: step._id });
    expect(JSON.parse(snapshot.inputs)).toEqual({ topic: "About Ink", nested: [true, "Ink"] });
    await heartbeat(t, a, "codex");
    const draft = (await run.claim())!;
    expect(draft).toMatchObject({ input: "Draft About Ink", runId: ref.runId });
    expect(await run.claim()).toBeNull();
    await run.complete(draft._id, '{"title":"Done"}');
    expect(await t.query(workflows.getRun, ref)).toMatchObject({ status: "finished" });
    expect((await run.read())!.steps[0]).toMatchObject({ status: "done", output: '{"title":"Done"}' });
    const delivery = (await run.claim())!;
    expect(delivery).toMatchObject({ nodeId: "delivery", input: "Send Done", runId: run.runId });
    await run.complete(delivery._id, "sent");
    expect(await run.read()).toMatchObject({ status: "finished", output: "sent" });
  });

  it("joins parallel calls that both exit immediately and respects a pinned older version", async () => {
    const t = withConvex();
    await save(t, { ...workflow([]), id: child.id });
    await save(t, child);
    const pinned = { ...call, version: 1 };
    const run = await queue(
      t,
      workflow(
        [
          { ...pinned, id: "left" },
          { ...pinned, id: "right" },
        ],
        parallel.edges,
      ),
    );
    const result = (await run.read())!;
    expect(result.status).toBe("finished");
    expect(result.steps.map((step) => step.status)).toEqual(["done", "done"]);
    expect(JSON.parse(result.output!)).toMatchObject({ left: { topic: "About Ink" }, right: { topic: "About Ink" } });
    expect(await t.query(workflows.listRuns, { ...auth, slug: child.id })).toMatchObject([
      { version: 1 },
      { version: 1 },
    ]);
    await expect(save(t, workflow([{ ...call, version: 99 }]))).rejects.toThrow("Unknown workflow: child@99");
  });

  it("propagates a child failure through the parent engine, including recovery policies", async () => {
    const t = withConvex();
    await save(t, child);
    const run = await queue(t, parent);
    await heartbeat(t, a, "codex");
    await run.fail((await run.claim())!._id, "draft failed");
    expect(await run.read()).toMatchObject({
      status: "failed",
      reason: "draft failed",
      steps: [{ status: "failed", error: "draft failed" }],
    });
    const recovered = await queue(t, workflow([{ ...call, inputs: {}, onError: "continue" }]));
    expect(await recovered.read()).toMatchObject({
      status: "finished",
      output: "null",
      steps: [{ status: "failed", error: "Unresolved path: inputs.topic" }],
    });
  });

  it("cancels the whole running subtree without a stopped child failing the parent", async () => {
    const t = withConvex();
    await save(t, child);
    await save(t, { ...parent, id: "middle" });
    const run = await queue(t, workflow([{ ...call, workflowId: "middle" }]));
    await heartbeat(t, a, "codex");
    const step = (await run.claim())!;
    const middle = (await run.read())!.steps[0].childRunId!;
    await t.mutation(workflows.cancelRun, { ...auth, runId: run.runId, reason: "enough" });
    for (const runId of [run.runId, middle, step.runId]) {
      expect(await t.query(workflows.getRun, { ...auth, runId })).toMatchObject({
        status: "stopped",
        reason: "enough",
        steps: [{ status: "cancelled" }],
      });
    }
    expect(await run.complete(step._id, "late")).toBeNull();
    expect(await run.claim()).toBeNull();
  });

  it("stops a running sibling when one child fails and rejects its late result", async () => {
    const t = withConvex();
    await save(t, child);
    const run = await queue(
      t,
      workflow(
        [
          { ...call, id: "left" },
          { ...call, id: "right" },
        ],
        parallel.edges,
      ),
    );
    await heartbeat(t, a, "codex");
    const left = (await run.claim())!;
    const right = (await run.claim())!;
    expect(left.runId).not.toBe(right.runId);
    await run.fail(left._id, "no draft");
    expect(await run.read()).toMatchObject({
      status: "failed",
      reason: "no draft",
      steps: [{ status: "failed" }, { status: "cancelled" }],
    });
    expect(await t.query(workflows.getRun, { ...auth, runId: right.runId })).toMatchObject({
      status: "stopped",
      steps: [{ status: "cancelled" }],
    });
    expect(await run.complete(right._id, "late")).toBeNull();
  });

  it("routes a separately cancelled child through the parent's error port", async () => {
    const t = withConvex();
    await save(t, child);
    const run = await queue(
      t,
      workflow(
        [{ ...call, onError: "error" }, agent("recover", "Handle {{nodes.call.output.error}}")],
        [
          { from: "in", to: "call" },
          { from: "call", to: "recover", port: "error" },
          { from: "recover", to: "out" },
        ],
      ),
    );
    const runId = (await run.read())!.steps[0].childRunId!;
    await t.mutation(workflows.cancelRun, { ...auth, runId, reason: "reconsider" });
    await heartbeat(t, a, "codex");
    expect(await run.claim()).toMatchObject({ nodeId: "recover", input: "Handle reconsider" });
  });
});

describe("workflow runs", () => {
  it("settles a direct exit and an unresolved input without waiting for a worker", async () => {
    const t = withConvex();
    const direct = await queue(t, workflow([]));
    expect(await direct.read()).toMatchObject({ status: "finished", output: '{"topic":"Ink"}', steps: [] });
    await save(t, { ...single, id: "missing" });
    const { runId } = await t.mutation(workflows.startRun, { ...auth, slug: "missing", inputs: "{}" });
    expect(await t.query(workflows.getRun, { ...auth, runId })).toMatchObject({
      status: "failed",
      reason: "Unresolved path: inputs.topic",
      steps: [],
    });
    expect(await t.query(workflows.listRuns, { ...auth, slug: "missing" })).toMatchObject([{ _id: runId }]);
    expect(await t.query(workflows.listRuns, { ...auth, limit: 1 })).toHaveLength(1);
    expect(await t.query(workflows.listRuns, { ...auth, slug: "absent" })).toEqual([]);
  });

  it("advances two agents against the snapshot even after an edit", async () => {
    const t = withConvex();
    const doc = workflow([
      { ...agent("draft", "Draft {{inputs.topic}}"), providers: { order: ["codex", "antigravity"] } },
      { ...agent("review", "Review {{nodes.draft.output}}"), providers: { pin: "claude" }, mode: "chat", tools: true },
    ]);
    const run = await queue(t, doc);
    await heartbeat(t, a, "codex", "claude");
    expect(await run.read()).toMatchObject({
      version: 1,
      doc: JSON.stringify(doc),
      inputs: '{"topic":"Ink"}',
      status: "running",
      steps: [
        {
          nodeId: "draft",
          input: "Draft Ink",
          order: ["codex", "antigravity"],
          status: "ready",
          mode: "agent",
          tools: false,
          outputKind: "text",
        },
      ],
    });
    const first = (await run.claim())!;
    await save(t, workflow([]));
    await run.complete(first._id, "My draft");
    expect(await run.complete(first._id, "duplicate")).toBeNull();
    expect(await run.read()).toMatchObject({
      version: 1,
      status: "running",
      steps: [
        { nodeId: "draft", status: "done", output: "My draft" },
        { nodeId: "review", status: "ready", input: "Review My draft", order: ["claude"], mode: "chat", tools: true },
      ],
    });
    const second = (await run.claim())!;
    await run.complete(second._id, "Looks good");
    const finished = (await run.read())!;
    expect(finished).toMatchObject({ status: "finished", output: "Looks good" });
    expect(JSON.parse(finished.state)).toMatchObject({ status: "finished", output: "Looks good" });
    expect(await run.claim()).toBeNull();
    expect(await t.mutation(workflows.cancelRun, { ...auth, runId: run.runId })).toBe(false);
  });

  it.each([
    ["yes", "accept"],
    ["no", "revise"],
  ])("chooses one branch for JSON verdict %s", async (verdict, target) => {
    const t = withConvex();
    const doc = workflow(
      [
        { ...agent("judge"), output: "json" },
        { id: "pick", kind: "branch", on: "nodes.judge.output.verdict", cases: ["yes"] },
        agent("accept", "Accept {{nodes.pick.output.title}}"),
        agent("revise", "Revise {{nodes.pick.output.title}}"),
      ],
      [
        { from: "in", to: "judge" },
        { from: "judge", to: "pick" },
        { from: "pick", to: "accept", port: "yes" },
        { from: "pick", to: "revise", port: "default" },
        { from: "accept", to: "out" },
        { from: "revise", to: "out" },
      ],
    );
    const run = await queue(t, doc);
    await heartbeat(t, a, "codex");
    const judge = (await run.claim())!;
    expect(judge.outputKind).toBe("json");
    await run.complete(judge._id, JSON.stringify({ verdict, title: "Ink" }));
    const next = (await run.claim())!;
    expect(next.nodeId).toBe(target);
    expect(next.input.toLowerCase()).toBe(`${target} ink`);
    await run.complete(next._id, "Done");
    expect(await run.read()).toMatchObject({
      status: "finished",
      output: "Done",
      steps: [{ nodeId: "judge" }, { nodeId: target }],
    });
  });

  it.each([
    ["{", "Invalid JSON"],
    ["{}", "required field missing"],
  ])("fails an invalid JSON result %s", async (output, reason) => {
    const t = withConvex();
    const run = await queue(t, workflow([{ ...agent("judge"), output: "json", schema: { required: ["answer"] } }]));
    await heartbeat(t, a, "codex");
    await run.complete((await run.claim())!._id, output);
    expect(await run.read()).toMatchObject({
      status: "failed",
      reason: expect.stringContaining(reason),
      steps: [{ status: "failed", error: expect.stringContaining(reason) }],
    });
  });

  it("does not enqueue a parallel sibling twice", async () => {
    const t = withConvex();
    const run = await queue(t, parallel);
    await heartbeat(t, a, "codex");
    await run.complete((await run.claim())!._id, "L");
    expect((await run.read())!.steps.map((step) => step.nodeId)).toEqual(["left", "right"]);
    await run.complete((await run.claim())!._id, "R");
    expect(JSON.parse((await run.read())!.state).output).toEqual({ left: "L", right: "R" });
  });

  it("cancels both claimed and queued steps and ignores late writes", async () => {
    const t = withConvex();
    const run = await queue(t, parallel);
    await heartbeat(t, a, "codex");
    const { _id } = (await run.claim())!;
    await t.mutation(workflows.cancelRun, { ...auth, runId: run.runId, reason: "changed plans" });
    expect(await run.complete(_id, "late")).toBeNull();
    expect(await run.fail(_id, "late")).toBeNull();
    const stopped = (await run.read())!;
    expect(stopped).toMatchObject({
      status: "stopped",
      reason: "changed plans",
      steps: [{ status: "cancelled" }, { status: "cancelled" }],
    });
    expect(JSON.parse(stopped.state).status).toBe("stopped");
    expect(await run.claim()).toBeNull();
  });
});

describe("workflow subscriptions", () => {
  const doc: WorkflowDocument = {
    ...workflow([agent("draft", "{{inputs.prompt}}")]),
    inputs: { prompt: { type: "string" } },
  };

  async function trigger(t: Harness) {
    const config = JSON.stringify({ workflow: doc.id });
    const { id: subscriptionId } = await t.mutation(api.agentSubscriptions.subscribe, {
      ...auth,
      agentId: "critic",
      eventType: "entity.created",
      targetType: "experiment",
      scope: "project",
      scopeId: "ink",
      config,
    });
    await t.mutation(api.researchExperiments.save, { ...auth, researchSlug: "ink", expSlug: "first" });
    const [run] = await t.query(api.agentSubscriptions.listRuns, { ...auth, status: "pending" });
    expect(run).toMatchObject({ subscriptionId, configSnapshot: config });
    const id = run._id;
    await t.mutation(api.workerDevices.heartbeat, { ...a, process: "agent-worker" });
    expect(await t.mutation(api.agentSubscriptions.claimRun, { ...a, id })).toMatchObject({ _id: id });
    const args = {
      ...a,
      slug: doc.id,
      attachedTo: { kind: "agentRun" as const, id },
      inputs: { prompt: "Review first" },
    };
    return { id, args, read: () => t.query(api.agentSubscriptions.getRun, { ...auth, id }) };
  }

  it("hands off once, survives the dispatcher's lease and returns the workflow output", async () => {
    const t = withConvex();
    await save(t, doc);
    const { id, args, read } = await trigger(t);
    const { runId } = (await t.mutation(workflows.startAttachedRun, args))!;
    expect(await t.query(workflows.getRun, { ...auth, runId })).toMatchObject({
      attachedTo: args.attachedTo,
      steps: [{ input: "Review first" }],
    });
    expect(await read()).toMatchObject({ status: "workflow", workflowRunId: runId });
    expect(await t.query(api.agentSubscriptions.listRuns, { ...auth, status: "workflow" })).toMatchObject([
      { _id: id },
    ]);
    expect(await t.mutation(workflows.startAttachedRun, args)).toBeNull();
    expect(await t.query(workflows.listRuns, auth)).toHaveLength(1);

    vi.setSystemTime(now + 24 * 60 * 60_000);
    expect(await t.mutation(api.agentSubscriptions.claimRun, { ...b, id })).toBeNull();
    expect(await t.mutation(api.agentSubscriptions.claimRun, { ...a, bootId: "new", id })).toBeNull();
    expect(await t.mutation(api.agentSubscriptions.reapStaleRuns, b)).toEqual({ reaped: 0, ids: [] });
    await expect(t.mutation(api.agentSubscriptions.completeRun, { ...a, id, status: "error" })).rejects.toThrow(
      "must be running",
    );
    await heartbeat(t, b, "codex");
    const step = (await t.mutation(workflows.claimStep, b))!;
    await t.mutation(workflows.completeStep, { ...b, stepId: step._id, output: "Looks good" });
    expect(await read()).toMatchObject({
      status: "done",
      result: "Looks good",
      workflowRunId: runId,
      completedAt: Date.now(),
    });
  });

  it.each(["failed", "stopped"])("closes the agent run with the %s workflow's reason", async (status) => {
    const t = withConvex();
    await save(t, doc);
    const { args, read } = await trigger(t);
    const { runId } = (await t.mutation(workflows.startAttachedRun, args))!;
    const reason = status === "failed" ? "no quota" : "changed plans";
    if (status === "stopped") await t.mutation(workflows.cancelRun, { ...auth, runId, reason });
    else {
      await heartbeat(t, b, "codex");
      const step = (await t.mutation(workflows.claimStep, b))!;
      await t.mutation(workflows.failStep, { ...b, stepId: step._id, error: reason });
    }
    expect(await t.query(workflows.getRun, { ...auth, runId })).toMatchObject({ status, reason });
    expect(await read()).toMatchObject({ status: "error", error: reason, workflowRunId: runId, completedAt: now });
  });

  it.each([true, false])("preserves a terminal result reached inside start (direct exit: %s)", async (direct) => {
    const t = withConvex();
    await save(t, direct ? workflow([]) : single);
    const { args, read } = await trigger(t);
    const { runId } = (await t.mutation(workflows.startAttachedRun, args))!;
    expect(await read()).toMatchObject({
      workflowRunId: runId,
      completedAt: now,
      ...(direct
        ? { status: "done", result: JSON.stringify(args.inputs) }
        : { status: "error", error: "Unresolved path: inputs.topic" }),
    });
  });

  it.each(["unknown", "archived"])("records an %s workflow on the agent run without creating a run", async (kind) => {
    const t = withConvex();
    const { args, read } = await trigger(t);
    if (kind === "archived") {
      await save(t, doc);
      await t.mutation(workflows.archive, { ...auth, slug: doc.id });
    }
    expect(await t.mutation(workflows.startAttachedRun, args)).toBeNull();
    expect(await read()).toMatchObject({
      status: "error",
      error: "Unknown or archived workflow: review",
      completedAt: now,
    });
    expect(await t.query(workflows.listRuns, auth)).toEqual([]);
  });

  it("accepts only the current agent worker's claim and the trigger-time workflow", async () => {
    const t = withConvex();
    await save(t, doc);
    const { args, id } = await trigger(t);
    await expect(t.mutation(workflows.startAttachedRun, { ...args, serviceKey: undefined })).rejects.toThrow(
      "auth required",
    );
    await expect(t.mutation(workflows.startAttachedRun, { ...args, slug: "other" })).rejects.toThrow("config");
    expect(await t.mutation(workflows.startAttachedRun, { ...args, ...b })).toBeNull();
    const fresh = { ...a, bootId: "new" };
    await t.mutation(api.workerDevices.heartbeat, { ...fresh, process: "agent-worker" });
    expect(await t.mutation(workflows.startAttachedRun, args)).toBeNull();
    expect(await t.mutation(api.agentSubscriptions.claimRun, { ...fresh, id })).toBeTruthy();
    await expect(t.mutation(api.agentSubscriptions.completeRun, { ...a, id, status: "error" })).rejects.toThrow(
      "claim changed",
    );
    expect(await t.mutation(workflows.startAttachedRun, { ...args, ...fresh })).toBeTruthy();
    expect(await t.query(workflows.listRuns, auth)).toHaveLength(1);
  });

  it("allows linked research writes only while active and suppresses their triggers", async () => {
    const t = withConvex();
    await save(t, doc);
    const { args, id } = await trigger(t);
    const { runId } = (await t.mutation(workflows.startAttachedRun, args))!;
    const { sourceRevisionIds } = (await t.query(api.agentSubscriptions.getRun, { ...auth, id }))!;
    const comment = {
      ...auth,
      runId: id,
      sourceRevisionIds,
      researchSlug: "ink",
      targetType: "experiment" as const,
      targetKey: "first",
      authorType: "agent" as const,
      authorId: "critic",
      body: "Check the baseline",
    };
    await t.mutation(api.comments.post, comment);
    await expect(t.mutation(api.comments.post, { ...comment, targetKey: "other" })).rejects.toThrow("must match");
    await t.mutation(api.researchExperiments.save, {
      ...auth,
      runId: id,
      sourceRevisionIds,
      researchSlug: "ink",
      expSlug: "second",
    });
    expect(await t.query(api.agentSubscriptions.listRuns, auth)).toHaveLength(1);
    await t.mutation(workflows.cancelRun, { ...auth, runId });
    await expect(t.mutation(api.comments.post, comment)).rejects.toThrow("must be running");
  });
});

describe("workflow step routing", () => {
  it("requires a ready provider on the caller's latest worker boot and skips incompatible steps", async () => {
    const t = withConvex();
    const pinned = await queue(t, workflow([{ ...agent("pinned"), providers: { pin: "claude" } }]));
    expect(await pinned.claim()).toBeNull();
    await heartbeat(t, a, "claude");
    expect(await pinned.ready()).toBeTruthy();
    await t.mutation(api.workerDevices.heartbeat, { ...a, bootId: "new" });
    expect(await pinned.claim()).toBeNull();
    expect(await pinned.claim({ ...a, bootId: "new" })).toBeNull();
    await t.mutation(api.workerDevices.heartbeat, {
      ...a,
      providers: [
        { name: "claude", ready: false },
        { name: "codex", ready: true },
      ],
    });
    await t.mutation(api.workerDevices.heartbeat, {
      ...a,
      process: "agent-worker",
      providers: [{ name: "claude", ready: true }],
    });
    expect(await pinned.ready()).toBeNull();
    expect(await pinned.claim()).toBeNull();
    const other = await queue(t);
    expect((await other.claim())?.runId).toBe(other.runId);
    await heartbeat(t, a, "claude");
    expect((await pinned.claim())?.runId).toBe(pinned.runId);
  });

  it("respects provider rank, hands off once per machine and fails only after exhausting the ready workers", async () => {
    const t = withConvex();
    const run = await queue(t);
    await heartbeat(t, a, "claude");
    await heartbeat(t, b, "codex");
    expect(await run.ready(a)).toBeNull();
    expect(await run.claim(a)).toBeNull();
    const first = (await run.claim(b))!;
    expect(first).toMatchObject({
      claimedBy: "worker-b",
      claimBoot: "boot-b",
      status: "running",
      order: ["codex", "antigravity", "claude"],
    });
    expect(await run.fail(first._id, "wrong boot", { ...b, bootId: "old" })).toBeNull();
    expect(await run.fail(first._id, "offline", b)).toBe("ready");
    const retry = await t.query(workflows.getStep, { ...auth, stepId: first._id });
    expect(retry).toMatchObject({ status: "ready", failedOn: ["worker-b"], error: "offline" });
    for (const field of ["claimedBy", "claimBoot", "claimedAt"]) expect(retry).not.toHaveProperty(field);
    expect(await run.claim(b)).toBeNull();
    expect(await run.ready(a)).toBe(first._id);
    const second = (await run.claim(a))!;
    expect(second._id).toBe(first._id);
    expect(await run.complete(first._id, "late", b)).toBeNull();
    expect(await run.fail(second._id, "no quota", a)).toBe("failed");
    expect(await run.read()).toMatchObject({
      status: "failed",
      reason: "no quota",
      steps: [{ status: "failed", failedOn: ["worker-b", "worker-a"], error: "no quota" }],
    });
    expect(await run.claim(b)).toBeNull();
  });

  it("retains a live owner's claim however old and reclaims it once its heartbeat goes stale", async () => {
    const t = withConvex();
    const run = await queue(t);
    await heartbeat(t, a, "codex");
    const step = (await run.claim())!;
    vi.setSystemTime(now + 24 * 60 * 60_000);
    await heartbeat(t, a, "codex");
    await heartbeat(t, b, "codex");
    expect(await run.claim(a)).toBeNull();
    expect(await run.claim(b)).toBeNull();
    vi.setSystemTime(Date.now() + 3 * 60_000);
    await heartbeat(t, b, "codex");
    expect(await run.ready(b)).toBeNull();
    expect(await run.claim(b)).toBeNull();
    vi.setSystemTime(Date.now() + 1);
    expect(await run.complete(step._id, "expired", a)).toBeNull();
    expect(await run.fail(step._id, "expired", a)).toBeNull();
    expect(await run.ready(b)).toBe(step._id);
    expect(await run.claim(b)).toMatchObject({ _id: step._id, claimedBy: "worker-b", claimBoot: "boot-b" });
    expect(await run.complete(step._id, "late", a)).toBeNull();
    expect(await run.fail(step._id, "late", a)).toBeNull();
    await run.complete(step._id, "current", b);
    expect(await run.read()).toMatchObject({ status: "finished", output: "current" });
  });

  it("lets the new boot reclaim immediately and rejects the old boot's writes", async () => {
    const t = withConvex();
    const run = await queue(t);
    await heartbeat(t, a, "codex");
    const { _id } = (await run.claim())!;
    const next = { ...a, bootId: "next" };
    await heartbeat(t, next, "codex");
    expect(await run.claim(next)).toMatchObject({ _id, claimBoot: "next" });
    expect(await run.claim(a)).toBeNull();
    expect(await run.complete(_id, "late", a)).toBeNull();
    expect(await run.fail(_id, "late", a)).toBeNull();
    expect(await run.complete(_id, "current", next)).toBe("done");
  });

  it("releases the previous boot to a different worker when the restarted machine lacks the pinned provider", async () => {
    const t = withConvex();
    const run = await queue(t, workflow([{ ...agent("draft"), providers: { pin: "claude" } }]));
    await heartbeat(t, a, "claude");
    const { _id } = (await run.claim())!;
    const restarted = { ...a, bootId: "next" };
    await heartbeat(t, restarted, "codex");
    await heartbeat(t, b, "claude");
    expect(await t.query(workflows.getStep, { ...auth, stepId: _id })).toBeNull();
    expect(await run.complete(_id, "old boot", a)).toBeNull();
    expect(await run.claim(restarted)).toBeNull();
    expect(await run.ready(b)).toBe(_id);
    expect(await run.claim(b)).toMatchObject({ _id, claimedBy: "worker-b", claimBoot: "boot-b" });
  });

  it("ignores stale, incompatible, unavailable and agent-worker alternatives and stops parallel work", async () => {
    const t = withConvex();
    const run = await queue(t, parallel);
    await heartbeat(t, b, "codex");
    vi.setSystemTime(now + 3 * 60_000);
    await heartbeat(t, a, "codex");
    await heartbeat(t, { ...b, machineId: "other" }, "other-provider");
    await t.mutation(api.workerDevices.heartbeat, {
      ...b,
      machineId: "busy",
      providers: [{ name: "codex", ready: false }],
    });
    await t.mutation(api.workerDevices.heartbeat, {
      ...b,
      process: "agent-worker",
      providers: [{ name: "codex", ready: true }],
    });
    const left = (await run.claim())!;
    const right = (await run.claim())!;
    expect(await run.fail(left._id, "offline")).toBe("failed");
    expect(await run.complete(right._id, "late")).toBeNull();
    expect(await run.read()).toMatchObject({
      status: "failed",
      reason: "offline",
      steps: [{ status: "failed" }, { status: "cancelled" }],
    });
  });

  it("follows the engine's recovery path when a failed node allows continuation", async () => {
    const t = withConvex();
    const run = await queue(
      t,
      workflow([{ ...agent("try"), onError: "continue" }, agent("recover", "Previous: {{nodes.try.output}}")]),
    );
    await heartbeat(t, a, "antigravity");
    await run.fail((await run.claim())!._id, "offline");
    const recovery = (await run.claim())!;
    expect(recovery.input).toBe("Previous: null");
    await run.complete(recovery._id, "recovered");
    expect(await run.read()).toMatchObject({
      status: "finished",
      output: "recovered",
      steps: [{ status: "failed" }, { status: "done" }],
    });
  });
});

describe("workflow connectors", () => {
  const source: SourceNode = {
    kind: "source",
    id: "read",
    connector: "notion",
    operation: "readPage",
    params: { page: "{{inputs.topic}}" },
  };
  const append: SinkNode = {
    kind: "sink",
    id: "publish",
    connector: "notion",
    operation: "append",
    params: { page: "dest", markdown: "Review\n{{nodes.read.output}}" },
  };
  const create: SinkNode = {
    ...append,
    operation: "createPage",
    params: { title: "{{inputs.topic}}", markdown: "New note" },
  };
  const note: SourceNode = {
    ...source,
    connector: "obsidian",
    operation: "readNote",
    params: { path: "{{inputs.topic}}.md" },
  };
  const http = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  beforeEach(() => {
    http.mockReset();
    vi.stubGlobal("fetch", http);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const mockToken = crypto.randomUUID();
  function notion(t: Harness) {
    return t.mutation(internal.connectors.saveNotion, {
      name: "Lab",
      auth: "token",
      secret: { accessToken: mockToken },
    });
  }

  async function vault(t: Harness, caller: typeof a, vaultPath = "~/Vault") {
    const id = await t.mutation(api.connectors.addObsidian, { ...auth, vaultPath });
    const request = (await t.mutation(api.setup.claim, caller))!;
    await t.mutation(api.setup.complete, {
      ...caller,
      id: request._id,
      status: "done",
      result: JSON.stringify({ isVault: true, path: vaultPath.replace("~", "/" + caller.machineId) }),
    });
    return id;
  }

  it("names disconnected connectors, incorrect directions, unknown operations and malformed params on save", async () => {
    const t = withConvex();
    await expect(save(t, workflow([source]))).rejects.toThrow(/Node read: .*not connected.*notion/);
    await expect(save(t, workflow([{ ...source, connector: "gmail" }]))).rejects.toThrow(/Node read: .*gmail/);
    await notion(t);
    await expect(save(t, workflow([source, append]))).resolves.toMatchObject({ version: 1 });
    await expect(save(t, workflow([{ ...source, operation: "append" }]))).rejects.toThrow(
      /Node read: .*source.*append/,
    );
    await expect(save(t, workflow([{ ...append, operation: "delete" }]))).rejects.toThrow(/Node publish: .*delete/);
    await expect(save(t, workflow([{ ...append, params: { page: "one" } }]))).rejects.toThrow(
      /Node publish: .*markdown/,
    );
    await expect(save(t, workflow([{ ...source, params: { page: false } }]))).rejects.toThrow(/Node read: .*page/);
    await expect(save(t, workflow([{ ...source, params: undefined }]))).rejects.toThrow(/Node read: .*params/);
    await expect(save(t, workflow([{ ...source, params: { page: "{{inputs.missing}}" } }]))).rejects.toThrow(
      /read: Invalid template/,
    );
    await t.mutation(api.connectors.addObsidian, { ...auth, vaultPath: "~/Checking" });
    await expect(save(t, workflow([note]))).rejects.toThrow(/Node read: .*not connected/);
    expect(http).not.toHaveBeenCalled();
  });

  it("schedules a paginated Notion read and appends its rendered Markdown without handing either to a worker", async () => {
    const t = withConvex();
    await notion(t);
    await heartbeat(t, a, "codex");
    const heading = { type: "heading_2", heading_2: { rich_text: [{ plain_text: "Ink" }] } };
    const body = { type: "paragraph", paragraph: { rich_text: [{ plain_text: "Hello" }] } };
    http
      .mockResolvedValueOnce(Response.json({ results: [heading], has_more: true, next_cursor: "next" }))
      .mockResolvedValueOnce(Response.json({ results: [body] }))
      .mockResolvedValueOnce(
        Response.json({
          results: [
            { id: "last", ...body },
            { id: "footer", type: "divider" },
          ],
        }),
      )
      .mockResolvedValueOnce(Response.json({ results: [{ id: "added" }] }));
    const run = await queue(t, workflow([source, append]));
    expect(await run.ready()).toBeNull();
    expect(await run.claim()).toBeNull();
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const result = await run.read();
    expect(result).toMatchObject({
      status: "finished",
      output: "https://www.notion.so/dest",
      steps: [
        { status: "done", kind: "source", input: '{"page":"Ink"}', output: "## Ink\n\nHello" },
        { status: "done", kind: "sink", input: JSON.stringify({ page: "dest", markdown: "Review\n## Ink\n\nHello" }) },
      ],
    });
    expect(JSON.stringify(result)).not.toContain(mockToken);
    expect(http.mock.calls.map(([url, init]) => [init.method, new URL(url).pathname])).toEqual([
      ["GET", "/v1/blocks/Ink/children"],
      ["GET", "/v1/blocks/Ink/children"],
      ["GET", "/v1/blocks/dest/children"],
      ["PATCH", "/v1/blocks/dest/children"],
    ]);
    expect(http.mock.calls[1][0]).toContain("start_cursor=next");
    const patch = http.mock.calls[3][1];
    expect(patch.headers).toMatchObject({ Authorization: `Bearer ${mockToken}` });
    expect(JSON.parse(patch.body as string)).toMatchObject({
      after: "last",
      children: [
        { type: "paragraph" },
        { type: "heading_2" },
        { paragraph: { rich_text: [{ text: { content: "Hello" } }] } },
      ],
    });
    await t.action(internal.workflows.runCloudStep, { stepId: result!.steps[1]._id });
    expect(http).toHaveBeenCalledTimes(4);
  });

  it("creates a page in the configured database and returns its URL", async () => {
    const t = withConvex();
    await notion(t);
    const missing = await queue(t, workflow([create]));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await missing.read()).toMatchObject({ status: "failed", reason: expect.stringContaining("database") });
    expect(http).not.toHaveBeenCalled();
    await t.mutation(api.connectors.setNotionConfig, { ...auth, databaseId: "db" });
    http
      .mockResolvedValueOnce(Response.json({ results: [] }))
      .mockResolvedValueOnce(Response.json({ properties: { Topic: { type: "title" } } }))
      .mockResolvedValueOnce(Response.json({ id: "new-page" }));
    const run = await queue(t, workflow([create]));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await run.read()).toMatchObject({ status: "finished", output: "https://www.notion.so/newpage" });
    expect(JSON.parse(http.mock.calls[2][1].body as string)).toMatchObject({
      parent: { database_id: "db" },
      properties: { Topic: { title: [{ text: { content: "Ink" } }] } },
    });
  });

  it.each([{ ...append, params: { page: "dest", markdown: "New note" } }, create])(
    "retries a rate-limited Notion $operation only while the run is active",
    async (node) => {
      const t = withConvex();
      await notion(t);
      await t.mutation(api.connectors.setNotionConfig, { ...auth, databaseId: "db" });
      http.mockResolvedValueOnce(Response.json({ results: [] }));
      if (node.operation === "createPage")
        http.mockResolvedValueOnce(Response.json({ properties: { Topic: { type: "title" } } }));
      http.mockImplementation(async () => new Response("Busy", { status: 429, headers: { "Retry-After": "3" } }));
      const writes = () => http.mock.calls.filter(([url, init]) => init.method === "PATCH" || url.endsWith("/pages"));

      const run = await queue(t, workflow([node]));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(writes()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(writes()).toHaveLength(2);
      expect(writes()[1]).toEqual(writes()[0]);
      expect(await t.mutation(workflows.cancelRun, { ...auth, runId: run.runId })).toBe(true);
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(writes()).toHaveLength(2);
      expect(await run.read()).toMatchObject({ status: "stopped", steps: [{ status: "cancelled" }] });
    },
  );

  it("keeps workflow exclusions and the database when replacing a deployment token", async () => {
    const t = withConvex();
    vi.stubEnv("NOTION_TOKEN", "deployment-token");
    await t.mutation(api.connectors.adoptEnvNotion, auth);
    await t.mutation(api.connectors.setNotionConfig, {
      ...auth,
      databaseId: "words",
      excludePages: [{ id: "dest", name: "Private" }],
    });
    http
      .mockResolvedValueOnce(Response.json({ id: "new", bot: { workspace_id: "notes" } }))
      .mockResolvedValueOnce(Response.json({ id: "original", bot: { workspace_id: "notes" } }));
    await t.action(api.connectors.connectNotionToken, { ...auth, token: mockToken });
    http.mockClear();
    const blocked = await queue(t, workflow([{ ...append, params: { page: "dest", markdown: "Blocked" } }]));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await blocked.read()).toMatchObject({ status: "failed", reason: expect.stringContaining("Private") });
    expect(http).not.toHaveBeenCalled();
    http
      .mockResolvedValueOnce(Response.json({ results: [] }))
      .mockResolvedValueOnce(Response.json({ properties: { Term: { type: "title" } } }))
      .mockResolvedValueOnce(Response.json({ id: "added" }));
    const run = await queue(t, workflow([create]));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await run.read()).toMatchObject({ status: "finished" });
    const request = http.mock.calls[2][1];
    expect(request.headers).toMatchObject({ Authorization: `Bearer ${mockToken}` });
    expect(JSON.parse(String(request.body)).parent).toEqual({ database_id: "words" });
  });

  it("keeps the existing page address readable in a failed create step", async () => {
    const t = withConvex();
    await notion(t);
    await t.mutation(api.connectors.setNotionConfig, { ...auth, databaseId: "db" });
    const url = "https://www.notion.so/ink";
    http.mockResolvedValueOnce(
      Response.json({
        results: [{ id: "ink", url, properties: { Topic: { type: "title", title: [{ plain_text: "Ink" }] } } }],
      }),
    );
    const run = await queue(t, workflow([create]));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await run.read()).toMatchObject({
      status: "failed",
      steps: [{ error: `A page titled "Ink" already exists. ${url}` }],
    });
    expect(http).toHaveBeenCalledOnce();
  });

  it("honours exclusions, cancellation and the engine's failure policies for cloud operations", async () => {
    const t = withConvex();
    await notion(t);
    await heartbeat(t, a, "codex");
    await t.mutation(api.connectors.setNotionConfig, {
      ...auth,
      databaseId: "db",
      excludePages: [
        { id: "d-b", name: "Private" },
        { id: "dest", name: "Notes" },
      ],
    });
    const excluded = await queue(t, workflow([{ ...create, onError: "continue" }]));
    const blocked = await queue(t, workflow([{ ...append, params: { page: "dest", markdown: "Blocked" } }]));
    const cancelled = await queue(t, workflow([source]));
    await t.mutation(workflows.cancelRun, { ...auth, runId: cancelled.runId });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await excluded.read()).toMatchObject({
      status: "finished",
      output: "null",
      steps: [{ status: "failed", failedOn: [], error: expect.stringContaining("Private") }],
    });
    expect(await blocked.read()).toMatchObject({ status: "failed", reason: expect.stringContaining("Notes") });
    expect(await cancelled.read()).toMatchObject({ status: "stopped", steps: [{ status: "cancelled" }] });
    expect(http).not.toHaveBeenCalled();
    http.mockResolvedValueOnce(new Response("Read denied", { status: 403 }));
    const failed = await queue(
      t,
      workflow(
        [{ ...source, onError: "error" }, agent("recover", "{{nodes.read.output.error}}")],
        [
          { from: "in", to: "read" },
          { from: "read", to: "recover", port: "error" },
          { from: "recover", to: "out" },
        ],
      ),
    );
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await failed.claim()).toMatchObject({ nodeId: "recover", input: "Notion API 403: Read denied" });
  });

  it("saves a versioned Openworks memo and passes its id through the workflow", async () => {
    const t = withConvex();
    const memo: SinkNode = {
      id: "file",
      kind: "sink",
      connector: "openworks",
      operation: "memo",
      params: { project: "review", title: "{{inputs.topic}}", body: "About {{inputs.topic}}" },
    };
    await t.mutation(api.agentSubscriptions.subscribe, {
      ...auth,
      agentId: "reviewer",
      scope: "global",
      eventType: "entity.created",
      targetType: "memo",
      config: JSON.stringify({ workflow: single.id }),
    });
    const run = await queue(t, workflow([memo]));
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const [saved] = await t.query(api.researchMemos.list, { ...auth, researchSlug: "review" });
    expect(saved).toMatchObject({ title: "Ink", content: "About Ink" });
    expect(
      await t.query(api.researchMemos.get, { ...auth, researchSlug: "review", memoSlug: saved.memoSlug }),
    ).toMatchObject({ revision: 1 });
    expect(await t.query(api.agentSubscriptions.listRuns, auth)).toHaveLength(0);
    const revision = await t.run((ctx) => ctx.db.query("contentRevisions").unique());
    expect(revision?.workflowStepId).toBe((await run.read())!.steps[0]._id);
    expect(await run.read()).toMatchObject({
      status: "finished",
      output: saved._id,
      steps: [{ status: "done", output: saved._id }],
    });
    expect(http).not.toHaveBeenCalled();
  });

  it("routes reads and writes only to a verified host of the selected vault, even on failure", async () => {
    const t = withConvex();
    await heartbeat(t, a, "codex");
    await heartbeat(t, b);
    await vault(t, a, "~/Other");
    const connectorId = await vault(t, b);
    await expect(save(t, workflow([note]))).rejects.toThrow(/Node read: .*vault/);
    const run = await queue(
      t,
      workflow([
        { ...note, connectorId },
        {
          kind: "sink",
          id: "write",
          connector: "obsidian",
          connectorId,
          operation: "writeNote",
          params: { path: "copy.md", markdown: "{{nodes.read.output}}", mode: "replace" },
        },
      ]),
    );
    expect(await run.ready(a)).toBeNull();
    expect(await run.claim(a)).toBeNull();
    const step = (await run.claim(b))!;
    expect(step).toMatchObject({
      kind: "source",
      input: '{"path":"Ink.md"}',
      connectorId,
      vaultPath: "/worker-b/Vault",
    });
    expect(await t.query(workflows.getStep, { ...auth, stepId: step._id })).toMatchObject({
      vaultPath: "/worker-b/Vault",
    });
    await run.complete(step._id, "Some text", b);
    expect(await run.claim(a)).toBeNull();
    const write = (await run.claim(b))!;
    expect(write).toMatchObject({ kind: "sink", operation: "writeNote", vaultPath: "/worker-b/Vault" });
    expect(JSON.parse(write.input)).toEqual({ path: "copy.md", mode: "replace", markdown: "Some text" });
    expect(await run.fail(write._id, "read only", b)).toBe("failed");
    expect(await run.read()).toMatchObject({ status: "failed", reason: "read only" });
  });

  it("recovers a vault check after a restart and ignores progress and results from the old process", async () => {
    const t = withConvex();
    await heartbeat(t, a);
    await t.mutation(api.connectors.addObsidian, { ...auth, vaultPath: "~/Vault" });
    const id = await t.query(api.setup.ready, a);
    expect(await t.mutation(api.setup.claim, a)).toMatchObject({ _id: id });
    expect(await t.query(api.setup.ready, a)).toBeNull();
    const next = { ...a, bootId: "restart" };
    await heartbeat(t, next);
    expect(await t.query(api.setup.ready, next)).toBe(id);
    expect(await t.mutation(api.setup.claim, next)).toMatchObject({ _id: id });
    await t.mutation(api.setup.setProgress, { ...a, id: id!, stdout: "outdated" });
    await t.mutation(api.setup.complete, { ...a, id: id!, status: "error" });
    const request = await t.query(api.setup.getRequest, { ...auth, id: id! });
    expect(request).toMatchObject({ status: "running", claimBoot: next.bootId });
    expect(request?.stdout).toBeUndefined();
    await t.mutation(api.setup.complete, {
      ...next,
      id: id!,
      status: "done",
      result: JSON.stringify({ isVault: true, path: "/vault" }),
    });
    expect(await t.query(api.setup.getRequest, { ...auth, id: id! })).toMatchObject({ status: "done" });
  });

  it("retries on a second verified worker using that machine's own path", async () => {
    const t = withConvex();
    await heartbeat(t, a);
    await heartbeat(t, b);
    await vault(t, a);
    await vault(t, b);
    const run = await queue(t, workflow([note]));
    const first = (await run.claim(a))!;
    expect(first).toMatchObject({ vaultPath: "/worker-a/Vault" });
    expect(await run.fail(first._id, "offline")).toBe("ready");
    expect(await run.claim(a)).toBeNull();
    expect(await run.claim(b)).toMatchObject({ _id: first._id, vaultPath: "/worker-b/Vault", failedOn: ["worker-a"] });
    expect(await run.complete(first._id, "late", a)).toBeNull();
    await run.complete(first._id, "Found", b);
    expect(await run.read()).toMatchObject({ status: "finished", output: "Found" });
  });

  it("recovers a pre-workflow vault from the worker that actually verified it", async () => {
    const t = withConvex();
    await heartbeat(t, a);
    await heartbeat(t, b);
    const id = await vault(t, b);
    await t.run((ctx) => ctx.db.patch(id, { config: { vaultPath: "~/Vault" } }));
    const run = await queue(t, workflow([note]));
    expect(await run.claim(a)).toBeNull();
    expect(await run.claim(b)).toMatchObject({ connectorId: id, vaultPath: "/worker-b/Vault" });
    expect(await t.query(api.connectors.list, auth)).toMatchObject([
      { config: { vaultDevices: [{ machineId: b.machineId, path: "/worker-b/Vault" }] } },
    ]);
  });

  it("settles queued and claimed steps on disconnect and never switches a saved workflow to a replacement vault", async () => {
    const t = withConvex();
    await heartbeat(t, a);
    const id = await vault(t, a);
    const running = await queue(t, workflow([note]));
    const claimed = (await running.claim())!;
    const waiting = await queue(t, workflow([{ ...note, onError: "continue" }]));
    await t.mutation(api.connectors.remove, { ...auth, id });
    await vault(t, a, "~/Replacement");
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await running.read()).toMatchObject({ status: "failed", reason: "Obsidian vault disconnected" });
    expect(await running.complete(claimed._id, "late")).toBeNull();
    expect(await waiting.read()).toMatchObject({ status: "finished", output: "null", steps: [{ status: "failed" }] });
    const { runId } = await t.mutation(workflows.startRun, { ...auth, slug: single.id, inputs: { topic: "Ink" } });
    expect(await t.query(workflows.getRun, { ...auth, runId })).toMatchObject({
      status: "finished",
      steps: [{ status: "failed", error: expect.stringContaining("No verified worker") }],
    });
    expect(await waiting.claim()).toBeNull();
  });
});
