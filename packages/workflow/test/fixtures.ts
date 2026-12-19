import type { AgentNode, WorkflowDocument, WorkflowEdge, WorkflowHost, WorkflowNode } from "../src/index.ts";

export const host: WorkflowHost = { providers: ["one", "two"], connectors: ["notes"] };

export function agent(id: string, prompt = id): AgentNode {
  return { id, kind: "agent", prompt };
}

export function workflow(steps: WorkflowNode[], edges?: WorkflowEdge[]): WorkflowDocument {
  const nodes: WorkflowNode[] = [{ id: "in", kind: "input" }, ...steps, { id: "out", kind: "output" }];
  return {
    format: "workflow/v1",
    id: "review",
    name: "Review",
    inputs: { topic: { type: "string" } },
    nodes,
    edges: edges ?? nodes.slice(1).map(({ id }, index) => ({ from: nodes[index].id, to: id })),
  };
}
