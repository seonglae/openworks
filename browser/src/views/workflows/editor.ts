import { connectorNodeError, DEFAULT_PROVIDER_ORDER, workflowConnectorKeys } from "@openworks/domain";
import {
  addNode,
  connect,
  edgeId,
  layout,
  moveNode,
  validate,
  type ValidationProblem,
  type WorkflowDocument,
  type WorkflowNode,
} from "@openworks/workflow";
import type { ConnectorView } from "../../../../convex/connectors";

export const kinds = ["input", "source", "agent", "room", "workflow", "branch", "sink", "output"] as const;
export type WorkflowChoice = { slug: string; name: string };
export type Selection = { nodeId?: string; edgeId?: string };
export type Problem = Pick<ValidationProblem, "nodeId" | "edgeId" | "message">;
export type FieldDraft = Selection & { key: string; text: string; error?: string };
export type Fields = Record<string, FieldDraft>;
export type Edit = (doc: WorkflowDocument, field?: FieldDraft) => void;

export const action = "mono text-[12px] uppercase tracking-wider text-ink-3 hover:text-ink disabled:opacity-40";
export const field =
  "mt-1 block w-full rounded-sm border border-rule-light bg-paper-warm/40 px-2 py-1.5 text-[12px] text-ink outline-none focus:border-rust";

export function newWorkflow(): WorkflowDocument {
  const doc: WorkflowDocument = {
    format: "workflow/v1",
    id: crypto.randomUUID(),
    name: "Untitled workflow",
    inputs: { text: { type: "string" } },
    nodes: [
      { kind: "input", id: "in" },
      { kind: "agent", id: "agent", prompt: "Summarize {{inputs.text}}", output: "text" },
      { kind: "output", id: "out" },
    ],
    edges: [
      { id: "in-agent", from: "in", to: "agent" },
      { id: "agent-out", from: "agent", to: "out" },
    ],
  };
  return layout(doc, { direction: "down" });
}

export function readDocument(raw: string): WorkflowDocument {
  const doc: WorkflowDocument = JSON.parse(raw);
  // Give anonymous edges the validator's ids once, so removing another edge
  // won't move a selection or unfinished map to a different connection.
  doc.edges = doc.edges.map((edge, i) => ({ ...edge, id: edgeId(edge, i) }));
  if (doc.nodes.every((n) => n.ui)) return doc;
  let placed = layout(doc);
  for (const node of doc.nodes) if (node.ui) placed = moveNode(placed, node.id, node.ui);
  return placed;
}

export function insert(doc: WorkflowDocument, kind: (typeof kinds)[number]) {
  let id: string = kind;
  for (let i = 2; doc.nodes.some((n) => n.id === id); i++) id = kind + i;
  const ui = { x: kind === "input" ? 0 : 240, y: Math.max(-120, ...doc.nodes.map((n) => n.ui?.y ?? 0)) + 120 };
  let node: WorkflowNode;
  switch (kind) {
    case "source":
    case "sink":
      node = { id, kind, ui, connector: "", operation: "", params: {} };
      break;
    case "agent":
      node = { id, kind, ui, prompt: "", output: "text" };
      break;
    case "room":
      node = {
        id,
        kind,
        ui,
        brief: "",
        participants: [{ provider: DEFAULT_PROVIDER_ORDER[0], count: 1 }],
        output: "text",
      };
      break;
    case "workflow":
      node = { id, kind, ui, workflowId: "", inputs: {} };
      break;
    case "branch":
      node = { id, kind, ui, on: "inputs." + (Object.keys(doc.inputs)[0] ?? ""), cases: ["yes", "no"] };
      break;
    default:
      node = { id, kind, ui };
  }
  return addNode(doc, node);
}

export function link(doc: WorkflowDocument, from: string, to: string) {
  const source = doc.nodes.find((node) => node.id === from);
  const port =
    source?.kind === "branch"
      ? (source.cases.find((c) => !doc.edges.some((e) => e.from === from && e.port === c)) ?? "default")
      : undefined;
  return connect(doc, { id: crypto.randomUUID(), from, to, port });
}

export function problemsFor(
  doc: WorkflowDocument,
  fields: Fields,
  workflows?: WorkflowChoice[],
  rows: ConnectorView[] = [],
) {
  const problems: Problem[] = validate(doc, {
    providers: [...DEFAULT_PROVIDER_ORDER],
    connectors: workflowConnectorKeys(rows),
  }).filter((p) => p.code !== "unknown_connector");
  if (!doc.name.trim()) problems.push({ message: "Enter a workflow name" });
  for (const node of doc.nodes) {
    if (node.kind === "source" || node.kind === "sink") {
      const message = connectorNodeError(node, rows);
      if (message) problems.push({ nodeId: node.id, message });
    }
    if (node.kind !== "workflow") continue;
    if (!node.workflowId) problems.push({ nodeId: node.id, message: "Choose a workflow" });
    else if (workflows && !workflows.some((item) => item.slug === node.workflowId))
      problems.push({ nodeId: node.id, message: "Called workflow is unavailable" });
  }
  for (const { nodeId, edgeId, error } of Object.values(fields)) {
    if (error) problems.push({ nodeId, edgeId, message: error });
  }
  return problems;
}

export function keepFields(doc: WorkflowDocument, fields: Fields): Fields {
  return Object.fromEntries(
    Object.entries(fields).filter(([, { nodeId, edgeId }]) => {
      if (nodeId !== undefined)
        return doc.nodes.some(
          (n) => n.id === nodeId && (n.kind === "workflow" || (n.kind === "agent" && n.output === "json")),
        );
      if (edgeId !== undefined) return doc.edges.some((e) => e.id === edgeId);
      return true;
    }),
  );
}
