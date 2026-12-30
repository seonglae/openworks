// Bridges @openworks/domain's plain string vocabularies into Convex validators.
// The vocabularies stay dependency-free so plain node and the browser can
// import them; only this file, inside convex/, knows about `v`.

import { ENTITY_TYPES, JOB_TYPES, REJECT_REASONS } from "@openworks/domain";
import { v } from "convex/values";
import type { Validator } from "convex/values";

// v.union needs at least two members and each literal typed individually, so
// the spread is written out rather than mapped through a loose signature.
export function literals<T extends string>(values: readonly T[]) {
  const members = values.map((val) => v.literal(val));
  return v.union(...(members as unknown as [Validator<T>, Validator<T>, ...Validator<T>[]]));
}

export const figure = v.object({
  url: v.string(),
  width: v.optional(v.number()),
  height: v.optional(v.number()),
  caption: v.optional(v.string()),
});

export const paperRoles = v.object({
  problem: v.optional(v.string()),
  motivation: v.optional(v.string()),
  solution: v.optional(v.string()),
  result: v.optional(v.string()),
  observation: v.optional(v.string()),
  insight: v.optional(v.string()),
});

export const topicKind = v.union(v.literal("paper"), v.literal("article"));

export const agentTargetType = literals([...ENTITY_TYPES, ...JOB_TYPES]);
export const rejectReason = literals(REJECT_REASONS);
export const agentRunAttachment = v.object({ kind: v.literal("agentRun"), id: v.id("agentRuns") });
export const workflowAttachment = v.union(
  agentRunAttachment,
  v.object({ kind: v.literal("workflowStep"), id: v.id("workflowSteps") }),
);
