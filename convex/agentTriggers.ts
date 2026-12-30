import {
  readStoredAgentConfig,
  type AgentEventType,
  type EntityType,
  type JobType,
  type JobStatus,
} from "@openworks/domain";
import type { MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { headFor, pinEventSnapshot, pinSource, type ContentIdentity } from "./contentStore";
export type FanOutOpts = {
  entityKey: string;
  entityVenueSlug?: string;
  sourceRevisionIds?: Id<"contentRevisions">[];
  eventSnapshot?: Record<string, unknown>;
  runId?: Id<"agentRuns">;
} & (
  | { eventType: Exclude<AgentEventType, "job.summarized">; entityType: EntityType; researchSlug?: string }
  | { eventType: "job.summarized"; entityType: JobType; researchSlug?: never; title: string; url: string }
);

export const SUMMARIZED = new Set<JobStatus>(["suggested", "executing", "done"]);

type JobTrigger = Pick<Doc<"jobs">, "_id" | "type" | "title" | "url" | "summarizedEventAt"> & { status?: JobStatus };

export async function fanOutJobSummarized(ctx: MutationCtx, before: JobTrigger, status: JobStatus) {
  // A retry can take a job all the way back to pending. Keep the marker even
  // when there were no subscribers at the time of the original summary.
  if (
    !SUMMARIZED.has(status) ||
    before.summarizedEventAt !== undefined ||
    (before.status && SUMMARIZED.has(before.status))
  )
    return;
  await ctx.db.patch(before._id, { summarizedEventAt: Date.now() });
  await fanOut(ctx, {
    eventType: "job.summarized",
    entityType: before.type ?? "newsletter",
    entityKey: before._id,
    title: before.title ?? "",
    url: before.url,
  });
}

async function currentContent(ctx: MutationCtx, opts: FanOutOpts) {
  const r = opts.researchSlug!;
  const k = opts.entityKey;
  const venue = opts.entityVenueSlug;
  switch (opts.entityType) {
    case "memo":
      return ctx.db
        .query("researchMemos")
        .withIndex("by_research_slug", (q) => q.eq("researchSlug", r).eq("memoSlug", k))
        .unique();
    case "experiment":
      return ctx.db
        .query("researchExperiments")
        .withIndex("by_research_slug", (q) => q.eq("researchSlug", r).eq("expSlug", k))
        .unique();
    case "section":
      return ctx.db
        .query("researchSections")
        .withIndex("by_research_venue_section", (q) =>
          q.eq("researchSlug", r).eq("venueSlug", venue).eq("sectionSlug", k),
        )
        .unique();
    case "tex":
      return ctx.db
        .query("researchTex")
        .withIndex("by_research_venue_path", (q) => q.eq("researchSlug", r).eq("venueSlug", venue).eq("texPath", k))
        .unique();
    default:
      return null;
  }
}
export async function fanOut(ctx: MutationCtx, opts: FanOutOpts): Promise<number> {
  // A write made inside an agent run does not fan out, for the same reason an
  // agent's comment does not: the run's output would re-enqueue its own trigger.
  if (opts.runId) return 0;
  const project = opts.researchSlug
    ? await ctx.db
        .query("researchProjects")
        .withIndex("by_slug", (q) => q.eq("slug", opts.researchSlug!))
        .unique()
    : null;
  if (project?.deletionStartedAt !== undefined) throw new Error("Project deletion is in progress");
  const workspace = project?.workspaceId ? await ctx.db.get(project.workspaceId) : null;
  const subs = await ctx.db
    .query("agentSubscriptions")
    .withIndex("by_event", (q) => q.eq("eventType", opts.eventType).eq("enabled", true))
    .collect();
  const matching = subs.filter((s) => {
    if (s.targetType && s.targetType !== opts.entityType) return false;
    if (s.scope === "global") return true;
    if (s.scope === "project") return Boolean(opts.researchSlug && s.scopeId === opts.researchSlug);
    return Boolean(workspace && (s.scopeId === workspace._id || s.scopeId === workspace.slug));
  });
  if (!matching.length) return 0;
  const sources = [...(opts.sourceRevisionIds ?? [])];
  if (opts.researchSlug && !opts.sourceRevisionIds) {
    const row = await currentContent(ctx, opts);
    if (row) {
      const identity = {
        kind: opts.entityType,
        researchSlug: opts.researchSlug,
        key: opts.entityKey,
        venueSlug: opts.entityVenueSlug,
      } as ContentIdentity;
      const head = await headFor(ctx, identity);
      sources.push(head?.revisionId ?? (await pinSource(ctx, identity, row, 0)));
    }
  }
  if (opts.researchSlug && (opts.eventSnapshot || (opts.entityType === "research" && project))) {
    const snapshot = opts.eventSnapshot ?? project!;
    const token = await pinEventSnapshot(
      ctx,
      {
        kind: opts.eventType === "comment.posted" ? "comment" : "research",
        researchSlug: opts.researchSlug,
        key: (opts.eventSnapshot?._id as string) ?? opts.entityKey,
      },
      snapshot,
    );
    sources.push(token.revisionId);
  }
  const triggerSnapshot = JSON.stringify({
    eventType: opts.eventType,
    entityType: opts.entityType,
    entityKey: opts.entityKey,
    entityVenueSlug: opts.entityVenueSlug,
    researchSlug: opts.researchSlug,
    projectId: project?._id,
    stateVersion: project?.stateVersion ?? 0,
    phase: project?.phase,
    sourceRevisionIds: sources,
  });
  for (const subscription of matching) {
    const config = readStoredAgentConfig(subscription.config);
    await ctx.db.insert("agentRuns", {
      subscriptionId: subscription._id,
      agentId: subscription.agentId,
      triggerType: opts.eventType,
      triggerEntityType: opts.entityType,
      triggerEntityKey: opts.entityKey,
      triggerPayload:
        opts.eventType === "job.summarized" ? { type: opts.entityType, title: opts.title, url: opts.url } : undefined,
      triggerEntityVenueSlug: opts.entityVenueSlug,
      researchSlug: opts.researchSlug,
      configSnapshot: config.configSnapshot,
      configDiagnostic: config.issue,
      sourceRevisionIds: sources,
      triggerSnapshot,
      status: "pending",
      createdAt: Date.now(),
    });
  }
  return matching.length;
}
