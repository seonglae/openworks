export type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject;
export type JsonObject = { [key: string]: JsonValue };

export type JsonSchema = {
  type?: "null" | "boolean" | "number" | "integer" | "string" | "array" | "object";
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: JsonValue[];
};

export type Position = { x: number; y: number };

type NodeBase = {
  id: string;
  ui?: Position;
  join?: "all" | "any";
  onError?: "stop" | "continue" | "error";
};

export type InputNode = NodeBase & { kind: "input" };
export type OutputNode = NodeBase & { kind: "output" };

export type AgentNode = NodeBase & {
  kind: "agent";
  prompt: string;
  providers?: { order: string[]; pin?: never } | { pin: string; order?: never };
  mode?: "chat" | "agent";
  tools?: boolean;
  output?: "text" | "json";
  schema?: JsonSchema;
};

export type Participant = { provider: string; count: number; role?: "lead" };
export type RoomNode = NodeBase & {
  kind: "room";
  brief: string;
  participants: Participant[];
  output?: "text" | "json";
};

type ConnectorNode = NodeBase & {
  connector: string;
  // A host may have several connections of the same type, such as two vaults.
  connectorId?: string;
  operation: string;
  params?: JsonObject;
};
export type SourceNode = ConnectorNode & { kind: "source" };
export type SinkNode = ConnectorNode & { kind: "sink" };

export type WorkflowCallNode = NodeBase & {
  kind: "workflow";
  workflowId: string;
  version?: number | string;
  inputs?: JsonObject;
};

export type BranchNode = NodeBase & {
  kind: "branch";
  on: string;
  cases: string[];
};

export type WorkflowNode =
  InputNode | OutputNode | AgentNode | RoomNode | SourceNode | SinkNode | WorkflowCallNode | BranchNode;

export type WorkflowEdge = {
  id?: string;
  from: string;
  to: string;
  port?: string;
  // Destination name -> dotted path relative to the sending node's output.
  map?: Record<string, string>;
};

export type WorkflowDocument = {
  format: "workflow/v1";
  id: string;
  name: string;
  inputs: Record<string, JsonSchema>;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
};

export type WorkflowHost = {
  providers: string[];
  connectors: string[];
  resolveWorkflow?(id: string, version?: number | string): WorkflowDocument | null | undefined;
};

export type TemplateScope = {
  inputs: JsonObject;
  nodes: Record<string, { output: JsonValue }>;
};

// Only the rendered prompt, brief, params or child inputs cross the adapter boundary.
export type StepInput = string | JsonObject;

export type NodeState =
  | { status: "pending" | "skipped" | "stopped" }
  | { status: "ready" | "running"; input: StepInput }
  | { status: "succeeded"; output: JsonValue; port?: string }
  | { status: "failed"; error: string; output: JsonValue; port?: string };

export type RunState = {
  inputs: JsonObject;
  nodes: Record<string, NodeState>;
} & (
  { status: "running" } | { status: "finished"; output: JsonValue } | { status: "failed" | "stopped"; reason: string }
);

export type RunAction =
  | { type: "start"; nodeId: string; input: StepInput }
  | { type: "finished"; output: JsonValue }
  | { type: "failed"; reason: string };

export type RunEvent =
  | { type: "started"; nodeId: string }
  | { type: "succeeded"; nodeId: string; output: JsonValue }
  | { type: "failed"; nodeId: string; error: string }
  | { type: "stopped"; nodeId?: string; reason?: string };
