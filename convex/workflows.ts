import {
  connectorOperation,
  DEFAULT_PROVIDER_ORDER,
  agentWorkflow,
  renderedConnectorParams,
  type ProviderName,
} from "@openworks/domain";
import {
  apply,
  next,
  start,
  type JsonObject,
  type JsonValue,
  type RunEvent,
  type RunState,
  type WorkflowCallNode,
  type WorkflowDocument,
} from "@openworks/workflow";
import { v } from "convex/values";
import { z } from "zod";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { requireOwner } from "./auth.ts";
import { workflowVault } from "./connectors.ts";
import { HEARTBEAT_FRESH_MS, isCurrentBoot, readClaimOwners, type ClaimOwners } from "./lib/claimLease.ts";
import { calledWorkflow, parseWorkflow, workflowBySlug } from "./lib/workflowDocument.ts";
import { runWorkflowNotion } from "./notion.ts";
import { saveMemo } from "./researchMemos.ts";
import { agentRunAttachment } from "./validators.ts";

const serviceKey = v.optional(v.string());
const bySlug = { slug: v.string(), serviceKey };
const byRun = { runId: v.id("workflowRuns"), serviceKey };
const runInputs = v.union(v.string(), v.record(v.string(), v.any()));
const worker = { machineId: v.string(), bootId: v.string(), serviceKey };
const claim = { stepId: v.id("workflowSteps"), ...worker };

export const list = query({
  args: { serviceKey },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const rows = await ctx.db
      .query("workflows")
      .withIndex("by_archived_updatedAt", (q) => q.eq("archived", undefined))
      .order("desc")
      .collect();
    return rows.map(({ doc, ...row }) => row);
  },
});

export const get = query({
  args: bySlug,
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const workflow = await workflowBySlug(ctx, args.slug);
    if (!workflow) return null;
    const versions = await ctx.db
      .query("workflowVersions")
      .withIndex("by_workflow_version", (q) => q.eq("workflowId", workflow._id))
      .order("desc")
      .collect();
    return { ...workflow, versions };
  },
});

export const save = mutation({
  args: { doc: v.string(), serviceKey },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const doc = await parseWorkflow(ctx, args.doc);
    const { id: slug, name } = doc;
    const bound = doc.nodes.some((n) => (n.kind === "source" || n.kind === "sink") && n.connectorId);
    const previous = await workflowBySlug(ctx, slug);
    const version = (previous?.version ?? 0) + 1;
    const row = { slug, name, doc: bound ? JSON.stringify(doc) : args.doc, version, updatedAt: Date.now() };
    if (!previous) {
      const workflowId = await ctx.db.insert("workflows", row);
      return { workflowId, slug, version };
    }
    await ctx.db.insert("workflowVersions", {
      workflowId: previous._id,
      version: previous.version,
      doc: previous.doc,
      createdAt: previous.updatedAt,
    });
    await ctx.db.patch(previous._id, { ...row, archived: undefined });
    return { workflowId: previous._id, slug, version };
  },
});

export const archive = mutation({
  args: bySlug,
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const workflow = await workflowBySlug(ctx, args.slug);
    if (!workflow || workflow.archived) return false;
    await ctx.db.patch(workflow._id, { archived: true, updatedAt: Date.now() });
    return true;
  },
});

function stepsForRun(ctx: QueryCtx, runId: Id<"workflowRuns">) {
  return ctx.db.query("workflowSteps").withIndex("by_run", (q) => q.eq("runId", runId));
}

function outputText(output: JsonValue) {
  return typeof output === "string" ? output : JSON.stringify(output);
}

async function finishCall(
  ctx: MutationCtx,
  stepId: Id<"workflowSteps">,
  result: { output: JsonValue } | { error: string },
) {
  const step = await ctx.db.get(stepId);
  if (step?.kind !== "workflow" || step.status !== "running") return;
  const parent = await ctx.db.get(step.runId);
  if (parent?.status !== "running") return;
  const doc: WorkflowDocument = JSON.parse(parent.doc);
  const { nodeId } = step;
  const updatedAt = Date.now();
  let event: RunEvent;
  if ("error" in result) {
    event = { type: "failed", nodeId, error: result.error };
    await ctx.db.patch(stepId, { status: "failed", error: result.error, updatedAt });
  } else {
    event = { type: "succeeded", nodeId, output: result.output };
    await ctx.db.patch(stepId, { status: "done", output: outputText(result.output), updatedAt });
  }
  await advance(ctx, parent, doc, apply(doc, JSON.parse(parent.state), event));
}

async function stopRun(ctx: MutationCtx, runId: Id<"workflowRuns">, reason?: string) {
  const run = await ctx.db.get(runId);
  if (run?.status !== "running") return false;
  const doc: WorkflowDocument = JSON.parse(run.doc);
  await advance(ctx, run, doc, apply(doc, JSON.parse(run.state), { type: "stopped", reason }));
  return true;
}

async function advance(
  ctx: MutationCtx,
  { _id: runId, attachedTo }: Pick<Doc<"workflowRuns">, "_id" | "attachedTo">,
  doc: WorkflowDocument,
  state: RunState,
): Promise<void> {
  const now = Date.now();
  const calls: { stepId: Id<"workflowSteps">; node: WorkflowCallNode; input: JsonObject }[] = [];
  const unavailable: Id<"workflowSteps">[] = [];
  for (const action of next(doc, state)) {
    if (action.type !== "start") continue;
    const { nodeId, input } = action;
    const node = doc.nodes.find((n) => n.id === nodeId);
    if (!node || node.kind === "input" || node.kind === "output" || node.kind === "branch")
      throw new Error(`Unexpected workflow step: ${nodeId}`);
    const connector = node.kind === "source" || node.kind === "sink" ? node : undefined;
    const op = connector && connectorOperation(connector.connector, connector.kind, connector.operation);
    const vault = op?.runsOn === "worker" ? await workflowVault(ctx, connector?.connectorId) : undefined;
    const agent = node.kind === "agent" ? node : undefined;
    const output = node.kind === "room" ? node.output : agent?.output;
    const order = agent
      ? (agent.providers?.order ?? (agent.providers ? [agent.providers.pin] : [...DEFAULT_PROVIDER_ORDER]))
      : [];
    const stepId = await ctx.db.insert("workflowSteps", {
      runId,
      nodeId,
      kind: node.kind,
      input: outputText(input),
      order: order as ProviderName[],
      mode: agent?.mode ?? "agent",
      tools: agent?.tools ?? false,
      outputKind: node.kind === "workflow" ? "json" : (output ?? "text"),
      ...(connector && { connector: connector.connector, operation: connector.operation, connectorId: vault?._id }),
      ...(node.kind === "room" && {
        roomName: `${doc.name} / ${runId} / ${nodeId}`,
        participants: node.participants as Step["participants"],
      }),
      status: node.kind === "workflow" ? "running" : "ready",
      failedOn: [],
      createdAt: now,
      updatedAt: now,
    });
    if (op?.runsOn === "cloud") {
      await ctx.scheduler.runAfter(0, internal.workflows.runCloudStep, { stepId });
    } else if (connector && !vault?.config?.vaultDevices?.length) {
      unavailable.push(stepId);
    } else if (node.kind === "workflow") {
      if (typeof input === "string") throw new Error(`Expected workflow inputs for ${nodeId}`);
      calls.push({ stepId, node, input });
    }
    // The engine hands a node to the queue once. Leaving it ready would
    // enqueue it again whenever a parallel sibling finishes before it is claimed.
    state = apply(doc, state, { type: "started", nodeId });
  }

  // next() reports a stop as a failure action. The state preserves the distinction.
  const output = state.status === "finished" ? outputText(state.output) : undefined;
  const reason = "reason" in state ? state.reason : undefined;
  await ctx.db.patch(runId, {
    state: JSON.stringify(state),
    status: state.status,
    output,
    reason,
    updatedAt: now,
  });

  // A child can finish inside createRun. Persist every sibling first so
  // its callback cannot queue a sibling twice.
  if (state.status === "running") {
    for (const stepId of unavailable) {
      const step = await ctx.db.get(stepId);
      if (step?.status === "ready")
        await recordResult(ctx, step, { error: "No verified worker for this vault. Reconnect it in Settings." });
    }
    for (const { stepId, node, input } of calls) {
      if ((await ctx.db.get(stepId))?.status !== "running") continue;
      const child = await calledWorkflow(ctx, node);
      if (child) await createRun(ctx, child, input, { kind: "workflowStep", id: stepId });
      else await finishCall(ctx, stepId, { error: `Unknown or archived workflow: ${node.workflowId}` });
    }
    return;
  }
  if (state.status !== "finished") {
    for await (const step of stepsForRun(ctx, runId)) {
      if (step.status !== "ready" && step.status !== "running") continue;
      await ctx.db.patch(step._id, { status: "cancelled", updatedAt: now });
      if (step.childRunId) await stopRun(ctx, step.childRunId, reason);
    }
  }
  if (attachedTo?.kind === "workflowStep") {
    await finishCall(
      ctx,
      attachedTo.id,
      state.status === "finished" ? { output: state.output } : { error: state.reason },
    );
  } else if (attachedTo) {
    // Removing a research project can also remove its trigger history.
    const agentRun = await ctx.db.get(attachedTo.id);
    if (agentRun?.status !== "workflow" || agentRun.workflowRunId !== runId) return;
    await ctx.db.patch(attachedTo.id, {
      status: state.status === "finished" ? "done" : "error",
      result: output,
      error: reason,
      completedAt: now,
    });
  }
}

async function createRun(
  ctx: MutationCtx,
  workflow: Pick<Doc<"workflows">, "_id" | "version" | "doc">,
  rawInputs: unknown,
  attachedTo?: Doc<"workflowRuns">["attachedTo"],
) {
  const doc: WorkflowDocument = JSON.parse(workflow.doc);
  const inputs = z
    .record(z.string(), z.json())
    .parse(typeof rawInputs === "string" ? JSON.parse(rawInputs) : (rawInputs ?? {}));
  const state = start(doc, inputs);
  const now = Date.now();
  const runId = await ctx.db.insert("workflowRuns", {
    workflowId: workflow._id,
    attachedTo,
    version: workflow.version,
    doc: workflow.doc,
    inputs: JSON.stringify(inputs),
    state: JSON.stringify(state),
    status: state.status,
    createdAt: now,
    updatedAt: now,
  });
  // A direct exit or a bad input can settle during the first advance. The
  // handover must precede it and commit with the first steps.
  if (attachedTo?.kind === "workflowStep") {
    await ctx.db.patch(attachedTo.id, { childRunId: runId });
  } else if (attachedTo) {
    await ctx.db.patch(attachedTo.id, {
      status: "workflow",
      workflowRunId: runId,
      claimedBy: undefined,
      claimBoot: undefined,
      claimedAt: undefined,
    });
  }
  await advance(ctx, { _id: runId, attachedTo }, doc, state);
  return { runId };
}

export const startRun = mutation({
  args: { ...bySlug, inputs: v.optional(runInputs) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const workflow = await workflowBySlug(ctx, args.slug);
    if (!workflow || workflow.archived) throw new Error(`Unknown or archived workflow: ${args.slug}`);
    return await createRun(ctx, workflow, args.inputs);
  },
});

export const startAttachedRun = mutation({
  args: { ...worker, slug: v.string(), inputs: runInputs, attachedTo: agentRunAttachment },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const run = await ctx.db.get(args.attachedTo.id);
    if (run?.status !== "running" || run.claimedBy !== args.machineId || run.claimBoot !== args.bootId) return null;
    const leases = await readClaimOwners(ctx, "agent-worker");
    if (!isCurrentBoot(args, leases)) return null;
    if (agentWorkflow(run.configSnapshot) !== args.slug)
      throw new Error("Workflow does not match the agent run config");
    const workflow = await workflowBySlug(ctx, args.slug);
    if (!workflow || workflow.archived) {
      await ctx.db.patch(run._id, {
        status: "error",
        error: `Unknown or archived workflow: ${args.slug}`,
        completedAt: Date.now(),
      });
      return null;
    }
    return await createRun(ctx, workflow, args.inputs, args.attachedTo);
  },
});

export const getRun = query({
  args: byRun,
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const run = await ctx.db.get(args.runId);
    if (!run) return null;
    return { ...run, steps: await stepsForRun(ctx, run._id).collect() };
  },
});

export const listRuns = query({
  args: { slug: v.optional(v.string()), limit: v.optional(v.number()), serviceKey },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const workflow = args.slug === undefined ? null : await workflowBySlug(ctx, args.slug);
    if (args.slug !== undefined && !workflow) return [];
    const runs = ctx.db.query("workflowRuns");
    const selected = workflow ? runs.withIndex("by_workflow", (q) => q.eq("workflowId", workflow._id)) : runs;
    const rows = await selected.order("desc").take(args.limit ?? 100);
    return rows.map(({ doc, state, ...row }) => row);
  },
});

export const cancelRun = mutation({
  args: { ...byRun, reason: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    return await stopRun(ctx, args.runId, args.reason);
  },
});

type Worker = { machineId: string; bootId: string };
type Step = Doc<"workflowSteps">;
type VaultDevice = { machineId: string; path: string };

async function vaultDevices(ctx: QueryCtx, step: Step): Promise<VaultDevice[]> {
  if (!step.connectorId) return [];
  const row = await ctx.db.get(step.connectorId);
  return row?.type === "obsidian" && row.status === "connected" ? (row.config?.vaultDevices ?? []) : [];
}

function providerRank(step: Step, device: Doc<"workerDevices">, now: number, vault: VaultDevice[]): number {
  if (now - device.seenAt >= HEARTBEAT_FRESH_MS || step.failedOn.includes(device.machineId)) return Infinity;
  if (step.kind === "workflow") return Infinity;
  if (step.kind === "source" || step.kind === "sink")
    return vault.some((d) => d.machineId === device.machineId) ? 0 : Infinity;
  const ready = (name: string) => device.providers?.some((p) => p.name === name && p.ready);
  if (step.kind === "room")
    return ready("agentroom") && step.participants?.every(({ provider }) => ready(provider)) ? 0 : Infinity;
  const rank = step.order.findIndex(ready);
  return rank < 0 ? Infinity : rank;
}

function hasLiveClaim(step: Step, leases: ClaimOwners) {
  return isCurrentBoot({ machineId: step.claimedBy, bootId: step.claimBoot }, leases);
}

async function claimableStep(ctx: QueryCtx, caller: Worker) {
  const leases = await readClaimOwners(ctx, "worker");
  const device = leases.owners.get(caller.machineId);
  if (!device || device.bootId !== caller.bootId) return null;
  const devices = [...leases.owners.values()];
  for (const status of ["ready", "running"] as const) {
    const rows = ctx.db.query("workflowSteps").withIndex("by_status", (q) => q.eq("status", status));
    for await (const step of rows) {
      if (status === "running" && hasLiveClaim(step, leases)) continue;
      const vault = await vaultDevices(ctx, step);
      const rank = providerRank(step, device, leases.now, vault);
      if (rank === Infinity) continue;
      // A fallback CLI yields to a better one on another eligible machine.
      if (rank > 0 && devices.some((other) => providerRank(step, other, leases.now, vault) < rank)) continue;
      const host = vault.find((d) => d.machineId === caller.machineId);
      return { ...step, ...(host && { vaultPath: host.path }) };
    }
  }
  return null;
}

export const readyStep = query({
  args: worker,
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    return (await claimableStep(ctx, args))?._id ?? null;
  },
});

export const getStep = query({
  args: { stepId: v.id("workflowSteps"), serviceKey },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const step = await ctx.db.get(args.stepId);
    if (step?.status === "running" && step.claimedBy) {
      // Stop the old process as soon as a replacement reports in, even when
      // the replacement cannot run this node and nobody has reclaimed it yet.
      const { owners } = await readClaimOwners(ctx, "worker");
      if (owners.get(step.claimedBy)?.bootId !== step.claimBoot) return null;
    }
    if (!step?.connectorId || !step.claimedBy) return step;
    const host = (await vaultDevices(ctx, step)).find((d) => d.machineId === step.claimedBy);
    return { ...step, vaultPath: host?.path };
  },
});

export const claimStep = mutation({
  args: worker,
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const step = await claimableStep(ctx, args);
    if (!step) return null;
    const now = Date.now();
    const lease = {
      status: "running" as const,
      // A replacement boot must never accept a FINAL from the previous attempt.
      ...(step.kind === "room" && { roomId: crypto.randomUUID() }),
      claimedBy: args.machineId,
      claimBoot: args.bootId,
      claimedAt: now,
      updatedAt: now,
    };
    await ctx.db.patch(step._id, lease);
    return { ...step, ...lease };
  },
});

function stepEvent(step: Step, result: { output: string } | { error: string }): RunEvent {
  const { nodeId } = step;
  if ("error" in result) return { type: "failed", nodeId, error: result.error };
  if (step.outputKind === "text") return { type: "succeeded", nodeId, output: result.output };
  try {
    return { type: "succeeded", nodeId, output: JSON.parse(result.output) };
  } catch {
    return { type: "failed", nodeId, error: `Invalid JSON output from node ${nodeId}` };
  }
}

async function recordStep(
  ctx: MutationCtx,
  caller: Worker & { stepId: Id<"workflowSteps"> },
  result: { output: string } | { error: string },
) {
  const step = await ctx.db.get(caller.stepId);
  if (step?.status !== "running" || step.claimedBy !== caller.machineId || step.claimBoot !== caller.bootId)
    return null;
  const leases = await readClaimOwners(ctx, "worker");
  if (!hasLiveClaim(step, leases)) return null;
  return await recordResult(ctx, step, result, leases);
}

async function recordResult(
  ctx: MutationCtx,
  step: Step,
  result: { output: string } | { error: string },
  leases?: ClaimOwners,
) {
  const run = await ctx.db.get(step.runId);
  if (run?.status !== "running") return null;
  const doc: WorkflowDocument = JSON.parse(run.doc);
  const state = apply(doc, JSON.parse(run.state), stepEvent(step, result));
  const node = state.nodes[step.nodeId];
  const updatedAt = leases?.now ?? Date.now();
  // Even a zero-exit CLI can have failed the node's output schema. Don't
  // commit the engine transition while a different machine can take a turn.
  if (node.status === "failed") {
    const failedOn = step.claimedBy ? [...step.failedOn, step.claimedBy] : step.failedOn;
    const vault = await vaultDevices(ctx, step);
    const retry =
      leases &&
      [...leases.owners.values()].some(
        (device) => device.machineId !== step.claimedBy && providerRank(step, device, updatedAt, vault) < Infinity,
      );
    if (retry) {
      await ctx.db.patch(step._id, {
        status: "ready",
        failedOn,
        error: node.error,
        claimedBy: undefined,
        claimBoot: undefined,
        claimedAt: undefined,
        updatedAt,
      });
      return "ready";
    }
    await ctx.db.patch(step._id, { status: "failed", failedOn, error: node.error, updatedAt });
  } else if ("output" in result) {
    await ctx.db.patch(step._id, { status: "done", output: result.output, error: undefined, updatedAt });
  }
  await advance(ctx, run, doc, state);
  return node.status === "failed" ? "failed" : "done";
}

export const completeStep = mutation({
  args: { ...claim, output: v.string() },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    return await recordStep(ctx, args, { output: args.output });
  },
});

export const failStep = mutation({
  args: { ...claim, error: v.string() },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    return await recordStep(ctx, args, { error: args.error });
  },
});

// A disconnected vault has no eligible worker left to report the failure.
export const vaultDisconnected = internalMutation({
  args: { connectorId: v.id("connectors") },
  handler: async (ctx, { connectorId }): Promise<void> => {
    if ((await ctx.db.get(connectorId))?.status === "connected") return;
    for (const status of ["ready", "running"] as const) {
      const steps = ctx.db
        .query("workflowSteps")
        .withIndex("by_connector_status", (q) => q.eq("connectorId", connectorId).eq("status", status));
      for await (const step of steps) await recordResult(ctx, step, { error: "Obsidian vault disconnected" });
    }
  },
});

function cloudOperation(step: Step) {
  if (step.kind !== "source" && step.kind !== "sink") return;
  const op = connectorOperation(step.connector ?? "", step.kind, step.operation ?? "");
  return op?.runsOn === "cloud" ? op : undefined;
}

const cloudStep = { stepId: v.id("workflowSteps") };

export const claimCloudStep = internalMutation({
  args: cloudStep,
  handler: async (ctx, { stepId }) => {
    const step = await ctx.db.get(stepId);
    if (step?.status !== "ready" || !cloudOperation(step)) return null;
    // Cancellation and duplicate deliveries must lose the claim before any I/O.
    await ctx.db.patch(stepId, { status: "running", updatedAt: Date.now() });
    return step;
  },
});

export const cloudStepRunning = internalQuery({
  args: cloudStep,
  handler: async (ctx, { stepId }) => {
    const step = await ctx.db.get(stepId);
    return step?.status === "running" && (await ctx.db.get(step.runId))?.status === "running";
  },
});

export const recordCloudStep = internalMutation({
  args: {
    ...cloudStep,
    result: v.union(
      v.object({ output: v.string() }),
      v.object({ error: v.string() }),
      v.object({ memo: v.object({ project: v.string(), title: v.string(), body: v.string() }) }),
    ),
  },
  handler: async (ctx, { stepId, result }): Promise<void> => {
    const step = await ctx.db.get(stepId);
    if (step?.status !== "running" || !cloudOperation(step)) return;
    if ("memo" in result) {
      // Commit the revision and its receipt together. A later run with the
      // same title must not overwrite a memo from an earlier run.
      const { id } = await saveMemo(ctx, {
        researchSlug: result.memo.project,
        memoSlug: `workflow-${stepId}`,
        title: result.memo.title,
        content: result.memo.body,
        expectedRevision: 0,
        workflowStepId: stepId,
      });
      await recordResult(ctx, step, { output: id });
    } else {
      await recordResult(ctx, step, result);
    }
  },
});

export const runCloudStep = internalAction({
  args: cloudStep,
  handler: async (ctx, { stepId }): Promise<void> => {
    const step = await ctx.runMutation(internal.workflows.claimCloudStep, { stepId });
    if (!step) return;
    try {
      const op = cloudOperation(step)!;
      const params = renderedConnectorParams(op, step.input);
      if (op.connector === "openworks" && op.operation === "memo") {
        const { project, title, body } = params;
        await ctx.runMutation(internal.workflows.recordCloudStep, {
          stepId,
          result: { memo: { project, title, body } },
        });
      } else if (op.connector === "notion") {
        const output = await runWorkflowNotion(ctx, op.operation, params, async () => {
          if (!(await ctx.runQuery(internal.workflows.cloudStepRunning, { stepId })))
            throw new Error("Workflow step is no longer running");
        });
        await ctx.runMutation(internal.workflows.recordCloudStep, { stepId, result: { output } });
      } else {
        throw new Error(`Unknown cloud operation: ${op.connector}.${op.operation}`);
      }
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      await ctx.runMutation(internal.workflows.recordCloudStep, { stepId, result: { error } });
    }
  },
});
