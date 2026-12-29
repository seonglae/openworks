import { v } from "convex/values";
import {
  AGENT_EVENT_TYPES,
  AGENT_RUN_STATUSES,
  agentTargetTypes,
  agentWorkflow,
  SUBSCRIPTION_SCOPES,
  normalizeAgentConfig,
} from "@openworks/domain";
import { mutation, query } from "./_generated/server";
import { getUserId, requireOwner } from "./auth";
import { agentTargetType, literals } from "./validators";
import { isClaimExpired, isCurrentBoot, readClaimOwners } from "./lib/claimLease";
export { STALE_RUN_MS } from "./lib/claimLease";

const EVENT = literals(AGENT_EVENT_TYPES);

const SCOPE = literals(SUBSCRIPTION_SCOPES);

export const subscribe = mutation({
  args: {
    agentId: v.string(),
    eventType: EVENT,
    targetType: v.optional(agentTargetType),
    scope: SCOPE,
    scopeId: v.optional(v.string()),
    config: v.optional(v.string()),
    enabled: v.optional(v.boolean()),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    if (args.eventType === "job.summarized" && args.scope !== "global")
      throw new Error("job.summarized requires global scope");
    if (args.targetType && !agentTargetTypes(args.eventType).includes(args.targetType))
      throw new Error(`Invalid targetType for ${args.eventType}`);
    if (args.scope !== "global" && !args.scopeId?.trim())
      throw new Error("scopeId is required for a scoped subscription");
    if (args.scope === "global" && args.scopeId !== undefined)
      throw new Error("Global subscriptions cannot have scopeId");
    let scopeId = args.scopeId;
    if (args.scope === "workspace") {
      const id = ctx.db.normalizeId("workspaces", args.scopeId!);
      const workspace = id
        ? await ctx.db.get(id)
        : await ctx.db
            .query("workspaces")
            .withIndex("by_slug", (q) => q.eq("slug", args.scopeId!))
            .unique();
      if (!workspace) throw new Error("Workspace not found");
      scopeId = workspace._id;
    }
    const config = normalizeAgentConfig(args.config);
    const createdBy = (await getUserId(ctx)) ?? undefined;
    const now = Date.now();
    const id = await ctx.db.insert("agentSubscriptions", {
      agentId: args.agentId,
      eventType: args.eventType,
      targetType: args.targetType,
      scope: args.scope,
      scopeId,
      config,
      enabled: args.enabled ?? true,
      createdBy,
      createdAt: now,
      updatedAt: now,
    });
    return { id };
  },
});

export const setEnabled = mutation({
  args: { id: v.id("agentSubscriptions"), enabled: v.boolean(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    await ctx.db.patch(args.id, { enabled: args.enabled, updatedAt: Date.now() });
  },
});

export const unsubscribe = mutation({
  args: { id: v.id("agentSubscriptions"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    await ctx.db.delete(args.id);
    return { removed: true };
  },
});

export const listAll = query({
  args: { serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const all = await ctx.db.query("agentSubscriptions").collect();
    return all.sort((a, b) => b.updatedAt - a.updatedAt);
  },
});

export const listByAgent = query({
  args: { agentId: v.string(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    return await ctx.db
      .query("agentSubscriptions")
      .withIndex("by_agent", (q) => q.eq("agentId", args.agentId))
      .collect();
  },
});

export const listByScope = query({
  args: { scope: SCOPE, scopeId: v.optional(v.string()), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    if (args.scope === "workspace" && args.scopeId) {
      const id = ctx.db.normalizeId("workspaces", args.scopeId);
      const workspace = id
        ? await ctx.db.get(id)
        : await ctx.db
            .query("workspaces")
            .withIndex("by_slug", (q) => q.eq("slug", args.scopeId!))
            .unique();
      if (!workspace) return [];
      const canonical = await ctx.db
        .query("agentSubscriptions")
        .withIndex("by_scope", (q) => q.eq("scope", "workspace").eq("scopeId", workspace._id))
        .collect();
      const legacy = await ctx.db
        .query("agentSubscriptions")
        .withIndex("by_scope", (q) => q.eq("scope", "workspace").eq("scopeId", workspace.slug))
        .collect();
      return [...new Map([...canonical, ...legacy].map((row) => [row._id, row])).values()];
    }
    return await ctx.db
      .query("agentSubscriptions")
      .withIndex("by_scope", (q) => q.eq("scope", args.scope).eq("scopeId", args.scopeId))
      .collect();
  },
});

export const listRuns = query({
  args: {
    status: v.optional(literals(AGENT_RUN_STATUSES)),
    workflowsOnly: v.optional(v.boolean()),
    researchSlug: v.optional(v.string()),
    agentId: v.optional(v.string()),
    limit: v.optional(v.number()),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const { agentId, researchSlug, status } = args;
    let runs;
    if (researchSlug) {
      runs = await ctx.db
        .query("agentRuns")
        .withIndex("by_research", (q) => q.eq("researchSlug", researchSlug))
        .collect();
      if (agentId !== undefined) runs = runs.filter((run) => run.agentId === agentId);
      if (status) runs = runs.filter((run) => run.status === status);
    } else if (agentId !== undefined) {
      runs = await ctx.db
        .query("agentRuns")
        .withIndex("by_agent_status", (q) => {
          const range = q.eq("agentId", agentId);
          return status ? range.eq("status", status) : range;
        })
        .collect();
    } else if (status) {
      runs = await ctx.db
        .query("agentRuns")
        .withIndex("by_status_createdAt", (q) => q.eq("status", status))
        .collect();
    } else {
      runs = await ctx.db.query("agentRuns").collect();
    }
    if (args.workflowsOnly) runs = runs.filter((run) => agentWorkflow(run.configSnapshot));
    runs.sort((a, b) => b.createdAt - a.createdAt);
    return runs.slice(0, args.limit ?? 100);
  },
});

export const getRun = query({
  args: { id: v.id("agentRuns"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    return await ctx.db.get(args.id);
  },
});

export const claimRun = mutation({
  args: {
    id: v.id("agentRuns"),
    machineId: v.optional(v.string()),
    bootId: v.optional(v.string()),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const run = await ctx.db.get(args.id);
    if (!run || (run.status !== "pending" && run.status !== "running")) return null;
    const owners = await readClaimOwners(ctx, "agent-worker");
    if ((args.machineId !== undefined || args.bootId !== undefined) && !isCurrentBoot(args, owners)) return null;
    if (run.status === "running" && !isClaimExpired(run, owners)) return null;
    const now = Date.now();
    await ctx.db.patch(args.id, {
      status: "running",
      startedAt: now,
      claimedAt: now,
      claimedBy: args.machineId,
      claimBoot: args.bootId,
    });
    return run;
  },
});

// Triggers describe a moment. Fail abandoned runs visibly so the owner can
// decide whether that event still warrants a new comment.
export const reapStaleRuns = mutation({
  args: {
    now: v.optional(v.number()),
    machineId: v.optional(v.string()),
    bootId: v.optional(v.string()),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const now = args.now ?? Date.now();
    const owners = await readClaimOwners(ctx, "agent-worker", now);
    const running = await ctx.db
      .query("agentRuns")
      .withIndex("by_status_createdAt", (q) => q.eq("status", "running"))
      .collect();
    const reaped: string[] = [];
    for (const run of running) {
      if (!isClaimExpired(run, owners)) continue;
      const since = run.claimedAt ?? run.startedAt ?? run.createdAt;
      await ctx.db.patch(run._id, {
        status: "error",
        error: `abandoned: owner unavailable, claimed ${Math.round((now - since) / 60_000)}min ago`,
        completedAt: now,
      });
      reaped.push(run._id);
    }
    return { reaped: reaped.length, ids: reaped };
  },
});

export const completeRun = mutation({
  args: {
    id: v.id("agentRuns"),
    machineId: v.optional(v.string()),
    bootId: v.optional(v.string()),
    status: v.union(v.literal("done"), v.literal("error")),
    result: v.optional(v.string()),
    outcome: v.optional(v.union(v.literal("commented"), v.literal("no_action"))),
    sourceRevisionIds: v.optional(v.array(v.id("contentRevisions"))),
    error: v.optional(v.string()),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const run = await ctx.db.get(args.id);
    if (!run || run.status !== "running") throw new Error("Run must be running before completion");
    if (
      run.claimedBy !== args.machineId ||
      run.claimBoot !== args.bootId ||
      (run.claimedBy !== undefined && !isCurrentBoot(args, await readClaimOwners(ctx, "agent-worker")))
    )
      throw new Error("Agent run claim changed");
    if (args.status === "done") {
      const sources = args.sourceRevisionIds ?? [];
      if (
        sources.length !== (run.sourceRevisionIds ?? []).length ||
        new Set(sources).size !== sources.length ||
        sources.some((id) => !(run.sourceRevisionIds ?? []).includes(id))
      )
        throw new Error("Source revisions must exactly match the run inputs");
      if (run.triggerType === "job.summarized") {
        if (args.outcome === "commented" || (args.outcome === "no_action" && args.result?.trim() !== "NO_ACTION"))
          throw new Error("Invalid job result");
      } else {
        const comment = await ctx.db
          .query("comments")
          .withIndex("by_run", (q) => q.eq("runId", args.id))
          .first();
        if (args.outcome === "commented") {
          if (run.sourceRevisionIds === undefined || !run.triggerSnapshot)
            throw new Error("Legacy run lacks pinned inputs; request a new run or report no action");
          if (!comment || comment.deleted || !comment.body.trim())
            throw new Error("Run has no attributed output comment");
        } else if (args.outcome === "no_action") {
          if (args.result?.trim() !== "NO_ACTION" || comment) throw new Error("Invalid no-action result");
        } else throw new Error("A completed run must declare an output outcome");
      }
    }
    const now = Date.now();
    await ctx.db.patch(args.id, {
      status: args.status,
      outcome: args.outcome,
      result: args.result,
      error: args.error,
      completedAt: now,
    });
  },
});
