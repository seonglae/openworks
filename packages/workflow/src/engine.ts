import { indexGraph } from "./graph.ts";
import { schemaError } from "./schema.ts";
import { readPath, render, resolvePath, stepInput } from "./template.ts";
import type {
  JsonObject,
  JsonValue,
  NodeState,
  RunAction,
  RunEvent,
  RunState,
  TemplateScope,
  WorkflowDocument,
  WorkflowEdge,
  WorkflowNode,
} from "./types.ts";

type Steps = RunState["nodes"];
type Delivery = { edge: WorkflowEdge; value: JsonValue };

function failure(node: WorkflowNode, error: string): NodeState {
  if (node.onError === "error") return { status: "failed", error, port: "error", output: { error } };
  if (node.kind === "branch" && node.onError === "continue") {
    return { status: "failed", error, port: "default", output: null };
  }
  return { status: "failed", error, output: null };
}

function arrivals(node: WorkflowNode, edges: WorkflowEdge[], steps: Steps): Delivery[] | undefined {
  const delivered: Delivery[] = [];
  let waiting = false;
  for (const edge of edges) {
    const source = steps[edge.from];
    if (source.status === "skipped") continue;
    if (!("output" in source)) {
      waiting = true;
      continue;
    }
    const selected = source.port === undefined ? edge.port !== "error" : edge.port === source.port;
    if (!selected) continue;
    delivered.push({ edge, value: source.output });
    if (node.join === "any") return delivered;
  }
  // An empty list closes this path. Only an undecided predecessor can keep it open.
  return waiting ? undefined : delivered;
}

function project({ edge, value }: Delivery): JsonValue {
  if (!edge.map) return value;
  return Object.fromEntries(
    Object.entries(edge.map).map(([key, path]) => [key, readPath(value, path.split("."), path)]),
  );
}

function combine(values: [string, JsonValue][]): JsonValue {
  if (!values.length) return null;
  return values.length === 1 ? values[0][1] : Object.fromEntries(values);
}

function resolveNode(
  node: WorkflowNode,
  deliveries: Delivery[],
  outgoing: WorkflowEdge[],
  scope: TemplateScope,
): NodeState {
  if (node.kind === "input") return { status: "succeeded", output: scope.inputs };
  if (!deliveries.length) return { status: "skipped" };
  try {
    const values: [string, JsonValue][] = deliveries.map((delivery) => [delivery.edge.from, project(delivery)]);
    if (node.kind === "output") return { status: "succeeded", output: combine(values) };

    // A projection belongs to this edge. A sibling may need a different view of the same output.
    if (deliveries.some(({ edge }) => edge.map)) {
      const mapped = Object.fromEntries(values.map(([id, output]) => [id, { output }]));
      scope = { inputs: scope.inputs, nodes: { ...scope.nodes, ...mapped } };
    }
    if (node.kind === "branch") {
      const key = String(resolvePath(node.on, scope));
      const matched = key !== "error" && node.cases.includes(key) && outgoing.some((edge) => edge.port === key);
      const port = matched ? key : "default";
      return { status: "succeeded", port, output: combine(values) };
    }
    return { status: "ready", input: stepInput(node, (text) => render(text, scope)) };
  } catch (error) {
    return failure(node, error instanceof Error ? error.message : String(error));
  }
}

function end(inputs: JsonObject, nodes: Steps, status: "failed" | "stopped", reason: string): RunState {
  for (const [id, step] of Object.entries(nodes)) {
    if (step.status === "pending") nodes[id] = { status: "skipped" };
    if (step.status === "running" || step.status === "ready") nodes[id] = { status: "stopped" };
  }
  return { inputs, nodes, status, reason };
}

// Each event can open several paths and close others. In topological order a
// single pass settles all automatic nodes, even through a chain of skipped joins.
function settle(doc: WorkflowDocument, inputs: JsonObject, nodes: Steps): RunState {
  const graph = indexGraph(doc);
  if (graph.order.length !== doc.nodes.length) {
    return end(inputs, nodes, "failed", "Expected a DAG with unique node ids");
  }
  const scope: TemplateScope = { inputs, nodes: Object.create(null) };
  const exits: [string, JsonValue][] = [];
  let active = false;
  for (const id of graph.order) {
    const node = graph.nodes.get(id)!;
    if (nodes[id].status === "pending") {
      const delivered = arrivals(node, graph.incoming.get(id)!, nodes);
      if (delivered) nodes[id] = resolveNode(node, delivered, graph.outgoing.get(id)!, scope);
    }
    const step = nodes[id];
    if (step.status === "failed" && (!node.onError || node.onError === "stop")) {
      return end(inputs, nodes, "failed", step.error);
    }
    if ("output" in step) {
      scope.nodes[id] = step;
      if (node.kind === "output") exits.push([id, step.output]);
    } else if (step.status !== "skipped") {
      active = true;
    }
  }
  return active ? { status: "running", inputs, nodes } : { status: "finished", inputs, nodes, output: combine(exits) };
}

export function start(doc: WorkflowDocument, inputs: JsonObject): RunState {
  const nodes = Object.fromEntries(doc.nodes.map(({ id }) => [id, { status: "pending" } as const]));
  return settle(doc, inputs, nodes);
}

export function next(doc: WorkflowDocument, state: RunState): RunAction[] {
  if (state.status === "finished") return [{ type: "finished", output: state.output }];
  if (state.status !== "running") return [{ type: "failed", reason: state.reason }];
  const actions: RunAction[] = [];
  for (const { id } of doc.nodes) {
    const step = state.nodes[id];
    if (step.status === "ready") actions.push({ type: "start", nodeId: id, input: step.input });
  }
  return actions;
}

export function apply(doc: WorkflowDocument, state: RunState, event: RunEvent): RunState {
  if (state.status !== "running") return state;
  const nodes = { ...state.nodes };
  if (event.type === "stopped") return end(state.inputs, nodes, "stopped", event.reason ?? "stopped");
  const node = doc.nodes.find(({ id }) => id === event.nodeId);
  const step = nodes[event.nodeId];
  if (!node || (step.status !== "ready" && step.status !== "running")) {
    throw new Error(`Node is not ready or running: ${event.nodeId}`);
  }
  if (event.type === "started") {
    nodes[node.id] = { status: "running", input: step.input };
    return { ...state, nodes };
  }
  if (event.type === "failed") {
    nodes[node.id] = failure(node, event.error);
  } else {
    const error = node.kind === "agent" && node.schema ? schemaError(node.schema, event.output) : undefined;
    nodes[node.id] = error ? failure(node, error) : { status: "succeeded", output: event.output };
  }
  return settle(doc, state.inputs, nodes);
}
