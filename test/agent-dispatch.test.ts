import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  dispatchAgentRun,
  claimNextAgentRun,
  parsePhaseOutput,
  recordRunError,
  type AgentCompletion,
} from "../scripts/agent-dispatch.mts";
import type { AgentPromptRun } from "../scripts/agent-prompt.mts";
import { ActorStopped } from "../scripts/actor.mts";

const run: AgentPromptRun = {
  _id: "run-1",
  agentId: "reviewer",
  triggerType: "entity.updated",
  triggerEntityType: "memo",
  triggerEntityKey: "memo-1",
  researchSlug: "project-1",
  configSnapshot: '{"instructions":"Check evidence"}',
  sourceRevisionIds: ["revision-1"],
  triggerSnapshot: '{"kind":"memo"}',
};

describe("workflow subscription dispatch", () => {
  const owner = { machineId: "worker", bootId: "first" };
  const review = { ...run, configSnapshot: JSON.stringify({ workflow: "review", instructions: "Check citations" }) };
  function queue() {
    const convex = vi.fn().mockResolvedValueOnce([review]).mockResolvedValueOnce(review);
    const invoke = vi.fn().mockResolvedValue({ provider: "stub", stdout: "A result" });
    const complete = vi.fn();
    const startWorkflow = vi.fn();
    return { convex, invoke, complete, startWorkflow };
  }

  it("hands off the queued snapshot without invoking a provider, even with no local CLI", async () => {
    const b = queue();
    const claimed = await claimNextAgentRun(b.convex, owner, false);
    expect(b.convex.mock.calls).toEqual([
      ["agentSubscriptions:listRuns", { status: "pending", limit: 1, workflowsOnly: true }],
      ["agentSubscriptions:claimRun", { id: run._id, ...owner }],
    ]);
    await dispatchAgentRun(claimed!, b);
    expect(b.startWorkflow).toHaveBeenCalledWith({
      slug: "review",
      attachedTo: { kind: "agentRun", id: run._id },
      inputs: {
        prompt: expect.stringContaining("Check citations"),
        triggerType: run.triggerType,
        triggerEntityType: run.triggerEntityType,
        triggerEntityKey: run.triggerEntityKey,
        projectSlug: run.researchSlug,
        agentId: run.agentId,
      },
    });
    expect(b.startWorkflow.mock.calls[0][0].inputs.prompt).toContain("revision-1");
    expect(b.invoke).not.toHaveBeenCalled();
    expect(b.complete).not.toHaveBeenCalled();
  });

  it("never falls back to a provider on lost ownership or a failed handover", async () => {
    const b = queue();
    b.startWorkflow.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("Unknown workflow"));
    await dispatchAgentRun(review, b);
    expect(b.complete).not.toHaveBeenCalled();
    await dispatchAgentRun(review, b);
    expect(b.complete).toHaveBeenCalledWith({ id: run._id, status: "error", error: "Unknown workflow" });
    expect(b.invoke).not.toHaveBeenCalled();
  });

  it("passes job metadata through the prompt and inputs without asking for a research comment", async () => {
    const b = queue();
    const triggerPayload = { title: "A paper", url: "https://example.org/p", type: "paper" };
    const job = {
      ...review,
      researchSlug: undefined,
      triggerType: "job.summarized",
      triggerEntityType: "paper",
      triggerEntityKey: "job1",
      sourceRevisionIds: [],
      triggerPayload,
    };
    await dispatchAgentRun(job, b);
    const { inputs } = b.startWorkflow.mock.calls[0][0];
    expect(inputs).toMatchObject({ ...triggerPayload, triggerEntityKey: "job1", projectSlug: "" });
    expect(inputs.prompt).toContain(triggerPayload.title);
    expect(inputs.prompt).toContain(triggerPayload.url);
    expect(inputs.prompt).not.toContain("post_comment");
    expect(b.invoke).not.toHaveBeenCalled();
    await dispatchAgentRun({ ...job, configSnapshot: undefined }, b);
    expect(b.complete).toHaveBeenCalledWith(
      expect.objectContaining({ status: "done", result: "A result", outcome: undefined }),
    );
  });

  it("leaves direct work pending with no local provider", async () => {
    const convex = vi.fn().mockResolvedValue([]);
    expect(await claimNextAgentRun(convex, owner, false)).toBeNull();
    expect(convex).toHaveBeenCalledExactlyOnceWith("agentSubscriptions:listRuns", {
      status: "pending",
      limit: 1,
      workflowsOnly: true,
    });
  });
});

describe("claimed agent run completion", () => {
  it("passes a snapshot-only prompt and exact source IDs through real dispatch logic", async () => {
    const invoke = vi.fn(async () => ({ provider: "stub", stdout: "Comment posted" }));
    const complete = vi.fn(async () => ({}));
    expect(await dispatchAgentRun(run, { invoke, complete })).toEqual({
      status: "done",
      recorded: true,
      provider: "stub",
    });
    expect(invoke).toHaveBeenCalledWith(expect.stringContaining("Check evidence"));
    expect(complete).toHaveBeenCalledWith({
      id: "run-1",
      status: "done",
      outcome: "commented",
      sourceRevisionIds: ["revision-1"],
      result: "Comment posted",
    });
  });

  it.each(["NO_ACTION", " \nNO_ACTION\t", "MCP issues detected. Run /mcp list for status.\nNO_ACTION"])(
    "recognizes only an explicit no-action acknowledgement",
    async (stdout) => {
      const complete = vi.fn(async () => ({}));
      await dispatchAgentRun(run, { invoke: async () => ({ provider: "stub", stdout }), complete });
      expect(complete).toHaveBeenCalledWith(expect.objectContaining({ outcome: "no_action", result: "NO_ACTION" }));
    },
  );

  it.each(["", "no_action", "NO_ACTION because nothing changed", "done"])(
    "does not turn arbitrary stdout into no-action success",
    async (stdout) => {
      const complete = vi.fn(async (args: AgentCompletion) => {
        if (args.status === "done") throw new Error("Attributed comment required");
      });
      const result = await dispatchAgentRun(run, { invoke: async () => ({ provider: "stub", stdout }), complete });
      expect(complete.mock.calls[0][0]).toMatchObject({ status: "done", outcome: "commented" });
      expect(result).toMatchObject({ status: "error", recorded: true, error: "Attributed comment required" });
      expect(complete.mock.calls[1][0]).toMatchObject({ status: "error" });
    },
  );

  it("allows empty stdout only if the backend verifies an actual attributed comment", async () => {
    const complete = vi.fn(async () => ({}));
    const result = await dispatchAgentRun(run, { invoke: async () => ({ provider: "stub", stdout: "" }), complete });
    expect(result.status).toBe("done");
    expect(complete).toHaveBeenCalledWith(expect.objectContaining({ outcome: "commented", result: "" }));
  });

  it("contains a reaped-run completion failure so later queued work still runs", async () => {
    const complete = vi.fn(async () => {
      throw new Error("Run is no longer running");
    });
    const first = await dispatchAgentRun(run, {
      invoke: async () => ({ provider: "stub", stdout: "NO_ACTION" }),
      complete,
    });
    expect(first).toMatchObject({ status: "error", recorded: false, completionError: "Run is no longer running" });
    const secondComplete = vi.fn(async () => ({}));
    const next = await dispatchAgentRun(
      { ...run, _id: "run-2" },
      { invoke: async () => ({ provider: "stub", stdout: "NO_ACTION" }), complete: secondComplete },
    );
    expect(next.status).toBe("done");
    expect(secondComplete).toHaveBeenCalledWith(expect.objectContaining({ id: "run-2" }));
  });

  it("records prompt-validation failures before invoking any provider", async () => {
    const invoke = vi.fn(async () => ({ provider: "stub", stdout: "NO_ACTION" }));
    const complete = vi.fn(async () => ({}));
    const result = await dispatchAgentRun({ ...run, configSnapshot: "private invalid snapshot" }, { invoke, complete });
    expect(result).toMatchObject({ status: "error", recorded: true });
    expect(invoke).not.toHaveBeenCalled();
    expect(JSON.stringify(complete.mock.calls)).not.toContain("private invalid snapshot");
  });

  it("leaves completion to the new owner when a subscription changes hands", async () => {
    const complete = vi.fn();
    const result = await dispatchAgentRun(run, {
      invoke: async () => {
        throw new ActorStopped();
      },
      complete,
    });
    expect(result).toEqual({ status: "stopped", recorded: false });
    expect(complete).not.toHaveBeenCalled();
  });

  it("records provider failures on the claimed run", async () => {
    const complete = vi.fn(async () => ({}));
    const result = await dispatchAgentRun(run, {
      invoke: async () => {
        throw new Error("Provider unavailable");
      },
      complete,
    });
    expect(result).toMatchObject({ status: "error", recorded: true, error: "Provider unavailable" });
    expect(complete).toHaveBeenCalledOnce();
    expect(complete).toHaveBeenCalledWith({ id: "run-1", status: "error", error: "Provider unavailable" });
  });

  it("does not record a malformed provider response as success", async () => {
    const complete = vi.fn(async () => ({}));
    const result = await dispatchAgentRun(run, {
      invoke: async () => ({ provider: "stub", stdout: null as unknown as string }),
      complete,
    });
    expect(result).toMatchObject({ status: "error", recorded: true, error: "Agent output must be text" });
  });

  it("bounds the transcript excerpt while preserving the complete source ID list", async () => {
    const complete = vi.fn(async () => ({}));
    await dispatchAgentRun(run, { invoke: async () => ({ provider: "stub", stdout: "x".repeat(5000) }), complete });
    expect(complete).toHaveBeenCalledWith(
      expect.objectContaining({ result: "x".repeat(4000), sourceRevisionIds: ["revision-1"] }),
    );
    expect(run.sourceRevisionIds).toEqual(["revision-1"]);
  });

  it("contains error acknowledgement failures for either queue", async () => {
    const result = await recordRunError("phase-1", new Error("Invalid phase"), async () => {
      throw new Error("Reaped");
    });
    expect(result).toEqual({ status: "error", recorded: false, error: "Invalid phase", completionError: "Reaped" });
  });
});

describe("phase output validation before apply", () => {
  it("supports a wrapped JSON response and omits unknown timestamps", () => {
    expect(
      parsePhaseOutput('```json\n{"phase":"writing","history":[{"state":"writing","at":null,"note":"Evidence"}]}\n```'),
    ).toEqual({ phase: "writing", history: [{ state: "writing", note: "Evidence" }] });
  });

  it("preserves valid zero timestamps and empty history", () => {
    expect(parsePhaseOutput('{"phase":"writing","history":[]}')).toEqual({ phase: "writing", history: [] });
    expect(parsePhaseOutput('{"phase":"writing","history":[{"state":"writing","at":0}]}').history[0].at).toBe(0);
  });

  it.each([
    "private model output without JSON",
    "{broken}",
    '{"phase":"writing"}',
    '{"phase":5,"history":[]}',
    '{"phase":"","history":[]}',
    '{"phase":"writing","history":[null]}',
    '{"phase":"writing","history":[{"state":false}]}',
    '{"phase":"writing","history":[{"state":"writing","at":-1}]}',
    '{"phase":"writing","history":[{"state":"writing","at":1.5}]}',
    '{"phase":"writing","history":[{"state":"writing","at":1e999}]}',
    '{"phase":"writing","history":[{"state":"writing","note":7}]}',
  ])("rejects invalid output without partially dropping entries or echoing raw content", (stdout) => {
    expect(() => parsePhaseOutput(stdout)).toThrowError(/(Invalid|Phase inference)/);
    try {
      parsePhaseOutput(stdout);
    } catch (error) {
      expect(String(error)).not.toContain("private model output");
    }
  });

  it("bounds history and output sizes", () => {
    expect(() =>
      parsePhaseOutput(JSON.stringify({ phase: "writing", history: new Array(201).fill({ state: "writing" }) })),
    ).toThrow();
    expect(() => parsePhaseOutput("x".repeat(1_000_001))).toThrow();
  });
});

describe("worker integration", () => {
  const source = readFileSync(resolve(__dirname, "../scripts/agent-worker.mts"), "utf8");
  it("uses the tested dispatcher in the actual agent queue", () => {
    expect(source).toContain("dispatchAgentRun(claimed");
    expect(source).not.toContain("function buildPrompt");
    expect(source).not.toContain('|| "(no output)"');
  });
  it("pins inference to the claimed run and its captured kind", () => {
    expect(source).toContain("statesFor(claimed.kindSnapshot)");
    expect(source).toContain("runId: claimed._id");
    expect(source).toContain("parsePhaseOutput(result.stdout)");
    expect(source).toContain("recordRunError(claimed._id");
  });
});

it("does not claim a subscription when a reload starts during the pending read", async () => {
  const convex = vi.fn().mockResolvedValue([{ _id: "run" }]);
  expect(await claimNextAgentRun(convex, { machineId: "one", bootId: "a" }, true, () => true)).toBeNull();
  expect(convex).toHaveBeenCalledOnce();
});
