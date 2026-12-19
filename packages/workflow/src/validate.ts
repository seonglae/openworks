import { edgeId, indexGraph } from "./graph.ts";
import { allowsPath } from "./schema.ts";
import { parsePath, templatePaths } from "./template.ts";
import type {
  JsonSchema,
  WorkflowCallNode,
  WorkflowDocument,
  WorkflowEdge,
  WorkflowHost,
  WorkflowNode,
} from "./types.ts";

export type ValidationProblem = {
  code:
    | "format"
    | "duplicate_node"
    | "duplicate_edge"
    | "missing_input"
    | "multiple_inputs"
    | "missing_output"
    | "dangling_edge"
    | "invalid_edge"
    | "cycle"
    | "unreachable"
    | "branch_port"
    | "error_port"
    | "participant_count"
    | "multiple_leads"
    | "unknown_provider"
    | "unknown_connector"
    | "unknown_workflow"
    | "workflow_cycle"
    | "invalid_path"
    | "not_upstream";
  message: string;
  nodeId?: string;
  edgeId?: string;
};

type Report = (code: ValidationProblem["code"], message: string) => void;

function walk(roots: string[], edges: Map<string, WorkflowEdge[]>, direction: "from" | "to") {
  const seen = new Set(roots);
  for (const id of seen) {
    for (const edge of edges.get(id)!) seen.add(edge[direction]);
  }
  return seen;
}

function outputSchema(doc: WorkflowDocument, node: WorkflowNode, port?: string): JsonSchema | undefined {
  if (port === "error") return { type: "object", properties: { error: { type: "string" } } };
  if (node.kind === "input") return { type: "object", properties: doc.inputs };
  if (node.kind === "agent") return node.schema ?? (node.output === "text" ? { type: "string" } : undefined);
  if (node.kind === "room" && node.output === "text") return { type: "string" };
}

function allowsOutput(doc: WorkflowDocument, source: WorkflowNode, parts: string[], edge?: WorkflowEdge): boolean {
  const schema = outputSchema(doc, source, edge?.port);
  if (!edge?.map || !parts.length) return allowsPath(schema, parts);
  const [alias, ...rest] = parts;
  return Object.hasOwn(edge.map, alias) && allowsPath(schema, [...edge.map[alias].split("."), ...rest]);
}

function checkCalls(doc: WorkflowDocument, call: WorkflowCallNode, host: WorkflowHost, report: Report) {
  // A workflow can call an older, non-recursive version of itself. Only a
  // repeated target on the active path is a cycle, not a shared child.
  const active = new Map([[JSON.stringify([doc.id, null]), doc.id]]);
  const checked = new Set<string>();
  function visit({ workflowId, version }: WorkflowCallNode) {
    const key = JSON.stringify([workflowId, version]);
    const name = version === undefined ? workflowId : `${workflowId}@${version}`;
    if (active.has(key)) {
      report("workflow_cycle", `Workflow cycle: ${[...active.values(), name].join(" -> ")}`);
      return;
    }
    if (!host.resolveWorkflow || checked.has(key)) return;
    const child = host.resolveWorkflow(workflowId, version);
    if (!child) {
      report("unknown_workflow", `Unknown workflow: ${name}`);
      return;
    }
    active.set(key, name);
    for (const node of child.nodes) if (node.kind === "workflow") visit(node);
    active.delete(key);
    checked.add(key);
  }
  visit(call);
}

function checkAdapter(doc: WorkflowDocument, node: WorkflowNode, host: WorkflowHost, report: Report) {
  function provider(name: string) {
    if (!host.providers.includes(name)) report("unknown_provider", `Unknown provider: ${name}`);
  }
  if (node.kind === "agent" && node.providers) {
    for (const name of node.providers.order ?? [node.providers.pin]) provider(name);
  }
  if (node.kind === "room") {
    if (!node.participants.length) report("participant_count", "A room needs participants");
    for (const participant of node.participants) {
      provider(participant.provider);
      if (!Number.isSafeInteger(participant.count) || participant.count < 1) {
        report("participant_count", "Participant count must be a positive integer");
      }
    }
    const leads = node.participants.filter((participant) => participant.role === "lead");
    if (leads.length > 1 || leads[0]?.count > 1) report("multiple_leads", "Only one participant can lead");
  }
  if ((node.kind === "source" || node.kind === "sink") && !host.connectors.includes(node.connector)) {
    report("unknown_connector", `Unknown connector: ${node.connector}`);
  }
  if (node.kind === "workflow") checkCalls(doc, node, host, report);
}

function checkEdges(doc: WorkflowDocument, nodes: Map<string, WorkflowNode>, problems: ValidationProblem[]) {
  const edgeIds = new Set<string>();
  for (const [index, edge] of doc.edges.entries()) {
    const id = edgeId(edge, index);
    const report = (code: ValidationProblem["code"], message: string) => problems.push({ code, message, edgeId: id });
    if (edgeIds.has(id)) report("duplicate_edge", `Duplicate edge: ${id}`);
    edgeIds.add(id);
    const from = nodes.get(edge.from);
    const to = nodes.get(edge.to);
    if (!from) report("dangling_edge", `Unknown source: ${edge.from}`);
    if (!to) report("dangling_edge", `Unknown target: ${edge.to}`);
    if (from?.kind === "output" || to?.kind === "input") {
      report("invalid_edge", "Cannot leave an output or enter an input");
    }
    if (!from) continue;
    if (edge.port === "error") {
      if (from.onError !== "error") report("error_port", "An error edge requires onError to be error");
    } else if (from.kind === "branch" && edge.port !== "default" && (!edge.port || !from.cases.includes(edge.port))) {
      report("branch_port", `No branch case for port: ${edge.port ?? "(missing)"}`);
    }
    for (const path of Object.values(edge.map ?? {})) {
      if (!allowsPath(outputSchema(doc, from, edge.port), path.split("."))) {
        report("invalid_path", `Invalid map path: ${path}`);
      }
    }
  }
}

export function validate(doc: WorkflowDocument, host: WorkflowHost): ValidationProblem[] {
  const problems: ValidationProblem[] = [];
  const { nodes, incoming, outgoing, order } = indexGraph(doc);
  const entries = doc.nodes.filter((node) => node.kind === "input");
  if (doc.format !== "workflow/v1") problems.push({ code: "format", message: "Expected workflow/v1" });
  if (!entries.length) problems.push({ code: "missing_input", message: "A workflow needs an input" });
  for (const node of entries.slice(1)) {
    problems.push({ code: "multiple_inputs", nodeId: node.id, message: "Only one input is allowed" });
  }
  if (!doc.nodes.some((node) => node.kind === "output")) {
    problems.push({ code: "missing_output", message: "A workflow needs an output" });
  }

  checkEdges(doc, nodes, problems);

  const reachable = walk(
    entries.map((node) => node.id),
    outgoing,
    "to",
  );
  const ordered = new Set(order);
  const nodeIds = new Set<string>();
  for (const node of doc.nodes) {
    const { id } = node;
    const report = (code: ValidationProblem["code"], message: string) => problems.push({ code, message, nodeId: id });
    if (nodeIds.has(id)) report("duplicate_node", `Duplicate node: ${id}`);
    nodeIds.add(id);
    if (!reachable.has(id)) report("unreachable", "No path from an input");
    const edges = incoming.get(id)!;
    let ancestors: Set<string> | undefined;
    function upstream(key: string): boolean {
      ancestors ??= walk(
        edges.map((edge) => edge.from),
        incoming,
        "from",
      );
      return ancestors.has(key);
    }
    // Nodes downstream of a cycle are also missing from the topological order.
    if (!ordered.has(id) && upstream(id)) report("cycle", "Node is part of a cycle");
    if (node.onError === "error" && !outgoing.get(id)!.some((edge) => edge.port === "error")) {
      report("error_port", "Missing outgoing error edge");
    }

    checkAdapter(doc, node, host, report);
    for (const path of templatePaths(node)) {
      const parsed = parsePath(path);
      const invalid = () => report("invalid_path", `Invalid template path: ${path}`);
      if (!parsed) {
        invalid();
        continue;
      }
      const { id: key, parts } = parsed;
      if (parsed.root === "inputs") {
        if (!Object.hasOwn(doc.inputs, key) || !allowsPath(doc.inputs[key], parts)) invalid();
        continue;
      }
      const source = nodes.get(key);
      const direct = edges.filter((edge) => edge.from === key);
      if (!source) invalid();
      else if (key === id || (!direct.length && !upstream(key))) report("not_upstream", `Not upstream: ${key}`);
      else if (direct.length) {
        if (!direct.some((edge) => allowsOutput(doc, source, parts, edge))) invalid();
      } else if (!allowsOutput(doc, source, parts)) invalid();
    }
  }
  return problems;
}
