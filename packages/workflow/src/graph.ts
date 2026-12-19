import type { Position, WorkflowDocument, WorkflowEdge, WorkflowNode } from "./types.ts";

export function edgeId(edge: WorkflowEdge, index: number): string {
  return edge.id ?? `edges[${index}]`;
}

export function indexGraph(doc: WorkflowDocument) {
  const nodes = new Map(doc.nodes.map((node) => [node.id, node]));
  const incoming = new Map<string, WorkflowEdge[]>();
  const outgoing = new Map<string, WorkflowEdge[]>();
  for (const id of nodes.keys()) {
    incoming.set(id, []);
    outgoing.set(id, []);
  }
  for (const edge of doc.edges) {
    // A dangling edge is a separate diagnostic. It mustn't make its target look cyclic.
    if (!nodes.has(edge.from) || !nodes.has(edge.to)) continue;
    incoming.get(edge.to)!.push(edge);
    outgoing.get(edge.from)!.push(edge);
  }

  const remaining = new Map<string, number>();
  const order: string[] = [];
  for (const [id, edges] of incoming) {
    remaining.set(id, edges.length);
    if (!edges.length) order.push(id);
  }
  for (const id of order) {
    for (const { to } of outgoing.get(id)!) {
      const count = remaining.get(to)! - 1;
      remaining.set(to, count);
      if (count === 0) order.push(to);
    }
  }
  return { nodes, incoming, outgoing, order };
}

export function addNode(doc: WorkflowDocument, node: WorkflowNode): WorkflowDocument {
  return { ...doc, nodes: [...doc.nodes, node] };
}

export function updateNode(doc: WorkflowDocument, node: WorkflowNode): WorkflowDocument {
  return { ...doc, nodes: doc.nodes.map((current) => (current.id === node.id ? node : current)) };
}

export function removeNode(doc: WorkflowDocument, id: string): WorkflowDocument {
  return {
    ...doc,
    nodes: doc.nodes.filter((node) => node.id !== id),
    edges: doc.edges.filter((edge) => edge.from !== id && edge.to !== id),
  };
}

export function connect(doc: WorkflowDocument, edge: WorkflowEdge): WorkflowDocument {
  return { ...doc, edges: [...doc.edges, edge] };
}

// Reconnecting an edited edge at the end could change which input wins an "any" join.
export function updateEdge(doc: WorkflowDocument, id: string, edge: WorkflowEdge): WorkflowDocument {
  return { ...doc, edges: doc.edges.map((current, index) => (edgeId(current, index) === id ? edge : current)) };
}

export function disconnect(doc: WorkflowDocument, id: string): WorkflowDocument {
  return { ...doc, edges: doc.edges.filter((edge, index) => edgeId(edge, index) !== id) };
}

export function moveNode(doc: WorkflowDocument, id: string, ui: Position): WorkflowDocument {
  return { ...doc, nodes: doc.nodes.map((node) => (node.id === id ? { ...node, ui } : node)) };
}

export function layout(doc: WorkflowDocument, options?: { direction?: "right" | "down" }): WorkflowDocument {
  const { incoming, order } = indexGraph(doc);
  const layers = new Map<string, number>();
  for (const id of order) {
    let layer = 0;
    for (const { from } of incoming.get(id)!) layer = Math.max(layer, layers.get(from)! + 1);
    layers.set(id, layer);
  }

  // Keep document order within each layer, independent of edge order or old positions.
  const counts = new Map<number, number>();
  const nodes = doc.nodes.map((node) => {
    const layer = layers.get(node.id);
    if (layer === undefined) return node;
    const index = counts.get(layer) ?? 0;
    counts.set(layer, index + 1);
    const [column, row] = options?.direction === "down" ? [index, layer] : [layer, index];
    return { ...node, ui: { x: column * 240, y: row * 120 } };
  });
  return { ...doc, nodes };
}
