import {
  connectedVault,
  connectorNodeError,
  DEFAULT_PROVIDER_ORDER,
  workflowConnectorKeys,
  WORKFLOW_MODES,
  WORKFLOW_OUTPUT_KINDS,
} from "@openworks/domain";
import { validate, type JsonSchema, type WorkflowCallNode, type WorkflowDocument } from "@openworks/workflow";
import { z } from "zod";
import type { QueryCtx } from "../_generated/server";

// validate() checks a typed graph. Documents from MCP are arbitrary JSON, so
// check the shape first, including fields that won't be read until a later step.
const schema: z.ZodType<JsonSchema> = z.lazy(() =>
  z.object({
    type: z.enum(["null", "boolean", "number", "integer", "string", "array", "object"]).optional(),
    properties: z.record(z.string(), schema).optional(),
    required: z.array(z.string()).optional(),
    items: schema.optional(),
    enum: z.array(z.json()).optional(),
  }),
);
const name = z.string().regex(/\S/);
const node = z.object({
  id: name,
  ui: z.object({ x: z.number(), y: z.number() }).optional(),
  join: z.enum(["all", "any"]).optional(),
  onError: z.enum(["stop", "continue", "error"]).optional(),
});
const connector = node.extend({
  connector: name,
  connectorId: name.optional(),
  operation: name,
  params: z.record(z.string(), z.json()),
});
const document = z.object({
  format: z.literal("workflow/v1"),
  id: name,
  name,
  inputs: z.record(z.string(), schema),
  nodes: z.array(
    z.discriminatedUnion("kind", [
      node.extend({ kind: z.literal("input") }),
      node.extend({ kind: z.literal("output") }),
      connector.extend({ kind: z.literal("source") }),
      connector.extend({ kind: z.literal("sink") }),
      node.extend({ kind: z.literal("branch"), on: z.string(), cases: z.array(z.string()) }),
      node.extend({
        kind: z.literal("agent"),
        prompt: z.string(),
        providers: z.union([z.strictObject({ pin: name }), z.strictObject({ order: z.array(name).min(1) })]).optional(),
        mode: z.enum(WORKFLOW_MODES).optional(),
        tools: z.boolean().optional(),
        output: z.enum(WORKFLOW_OUTPUT_KINDS).optional(),
        schema: schema.optional(),
      }),
      node.extend({
        kind: z.literal("room"),
        brief: z.string(),
        participants: z.array(
          z.strictObject({ provider: name, count: z.number(), role: z.literal("lead").optional() }),
        ),
        output: z.enum(WORKFLOW_OUTPUT_KINDS).optional(),
      }),
      node.extend({
        kind: z.literal("workflow"),
        workflowId: name,
        version: z.union([z.int().positive(), z.string().regex(/^[1-9]\d*$/)]).optional(),
        inputs: z.record(z.string(), z.json()).optional(),
      }),
    ]),
  ),
  edges: z.array(
    z.object({
      id: z.string().optional(),
      from: name,
      to: name,
      port: z.string().optional(),
      map: z.record(z.string(), z.string()).optional(),
    }),
  ),
});

export function workflowBySlug(ctx: QueryCtx, slug: string) {
  return ctx.db
    .query("workflows")
    .withIndex("by_slug", (q) => q.eq("slug", slug))
    .unique();
}

export async function calledWorkflow(ctx: QueryCtx, { workflowId, version }: WorkflowCallNode) {
  const current = await workflowBySlug(ctx, workflowId);
  if (!current || current.archived) return;
  if (version === undefined || current.version === Number(version)) return current;
  const previous = await ctx.db
    .query("workflowVersions")
    .withIndex("by_workflow_version", (q) => q.eq("workflowId", current._id).eq("version", Number(version)))
    .unique();
  if (previous) return { _id: current._id, version: previous.version, doc: previous.doc };
}

async function resolveCalls(ctx: QueryCtx, doc: WorkflowDocument) {
  // The engine walks calls synchronously. Fetch only the reachable versions,
  // and let a back edge see the draft being saved instead of the old head.
  const key = (id: string, version?: number | string) => JSON.stringify([id, version]);
  const documents = new Map<string, WorkflowDocument | undefined>([[key(doc.id), doc]]);
  for (const current of documents.values()) {
    for (const node of current?.nodes ?? []) {
      if (node.kind !== "workflow") continue;
      const target = key(node.workflowId, node.version);
      if (documents.has(target)) continue;
      const row = await calledWorkflow(ctx, node);
      documents.set(target, row && JSON.parse(row.doc));
    }
  }
  return (id: string, version?: number | string) => documents.get(key(id, version));
}

export async function parseWorkflow(ctx: QueryCtx, raw: string): Promise<WorkflowDocument> {
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error("Invalid workflow JSON");
  }
  const parsed = document.safeParse(value);
  if (!parsed.success) {
    const { path, message, code } = parsed.error.issues[0];
    const node = path[0] === "nodes" && typeof path[1] === "number" && value.nodes[path[1]];
    if (!node) throw parsed.error;
    if (code === "invalid_union" && path[2] === "kind")
      throw new Error(`Node ${node.id}: kind ${node.kind} is not supported yet`);
    throw new Error(`Node ${node.id}: ${path.slice(2).join(".")} ${message}`);
  }
  const doc: WorkflowDocument = parsed.data;
  const nodes = doc.nodes.filter((n) => n.kind === "source" || n.kind === "sink");
  const rows = nodes.length ? await ctx.db.query("connectors").collect() : [];
  for (const node of nodes) {
    const error = connectorNodeError(node, rows);
    if (error) throw new Error(`Node ${node.id}: ${error}`);
    // A later replacement vault must not inherit a saved workflow's writes.
    if (node.connector === "obsidian") node.connectorId ??= connectedVault(rows)!._id;
  }
  const problems = validate(doc, {
    providers: [...DEFAULT_PROVIDER_ORDER],
    connectors: workflowConnectorKeys(rows),
    resolveWorkflow: await resolveCalls(ctx, doc),
  });
  if (problems.length)
    throw new Error(problems.map((p) => `${p.nodeId ?? p.edgeId ?? doc.id}: ${p.message}`).join("\n"));
  return doc;
}
