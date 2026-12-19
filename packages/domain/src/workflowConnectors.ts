import type { ConnectorType, StoredConnectorKey } from "./connectors.ts";

export type ConnectorOperation = {
  connector: StoredConnectorKey | "openworks";
  direction: "source" | "sink";
  operation: string;
  runsOn: ConnectorType["runsOn"];
  params: Readonly<Record<string, "text" | "multiline" | readonly string[]>>;
};

export const CONNECTOR_OPERATIONS: readonly ConnectorOperation[] = [
  { connector: "notion", direction: "source", operation: "readPage", runsOn: "cloud", params: { page: "text" } },
  {
    connector: "notion",
    direction: "sink",
    operation: "append",
    runsOn: "cloud",
    params: { page: "text", markdown: "multiline" },
  },
  {
    connector: "notion",
    direction: "sink",
    operation: "createPage",
    runsOn: "cloud",
    params: { title: "text", markdown: "multiline" },
  },
  { connector: "obsidian", direction: "source", operation: "readNote", runsOn: "worker", params: { path: "text" } },
  {
    connector: "obsidian",
    direction: "sink",
    operation: "writeNote",
    runsOn: "worker",
    params: { path: "text", markdown: "multiline", mode: ["replace", "append"] },
  },
  {
    connector: "openworks",
    direction: "sink",
    operation: "memo",
    runsOn: "cloud",
    params: { project: "text", title: "text", body: "multiline" },
  },
];

export function connectorOperation(connector: string, direction: string, operation: string) {
  return CONNECTOR_OPERATIONS.find(
    (op) => op.connector === connector && op.direction === direction && op.operation === operation,
  );
}

export function connectorParamError(op: ConnectorOperation, params: unknown, rendered = false): string | undefined {
  if (!params || typeof params !== "object" || Array.isArray(params)) return "Expected an object of parameters";
  for (const key of Object.keys(params)) {
    if (!Object.hasOwn(op.params, key)) return `Unknown parameter: ${key}`;
  }
  for (const [key, type] of Object.entries(op.params)) {
    const value = (params as Record<string, unknown>)[key];
    if (typeof value !== "string" || !value.trim()) return `${key} must be a non-empty string`;
    // An input can supply the mode. Check its actual value before touching the file.
    if (typeof type !== "string" && !type.includes(value) && (rendered || !/^\{\{[^{}]+\}\}$/.test(value)))
      return `${key} must be ${type.join(" or ")}`;
  }
}

export function renderedConnectorParams(op: ConnectorOperation, input: string): Record<string, string> {
  const params = JSON.parse(input);
  const error = connectorParamError(op, params, true);
  if (error) throw new Error(error);
  return params;
}

type Connection = { _id: string; type: string; status: string };
type ConnectorNode = {
  connector: string;
  connectorId?: string;
  kind: "source" | "sink";
  operation: string;
  params?: unknown;
};

export function workflowConnectorKeys(rows: readonly Connection[]) {
  return [...new Set(["openworks", ...rows.filter((r) => r.status === "connected").map((r) => r.type)])];
}

export function connectedVault<T extends Connection>(rows: readonly T[], connectorId?: string) {
  const matches = rows.filter(
    (r) => r.type === "obsidian" && r.status === "connected" && (!connectorId || r._id === connectorId),
  );
  // A key alone is unambiguous only while there is a single connected vault.
  return matches.length === 1 ? matches[0] : undefined;
}

export function connectorNodeError(node: ConnectorNode, rows: readonly Connection[]) {
  const { connector, connectorId, kind, operation, params } = node;
  if (!connector) return "Choose a connector";
  if (!workflowConnectorKeys(rows).includes(connector)) return `Connector is not connected: ${connector}`;
  if (connector === "obsidian" && !connectedVault(rows, connectorId)) return "Choose a connected Obsidian vault";
  if (connector !== "obsidian" && connectorId !== undefined) return "Only Obsidian accepts a vault connection";
  if (!operation) return "Choose an operation";
  const op = connectorOperation(connector, kind, operation);
  if (!op) return `Unknown ${kind} operation: ${connector}.${operation}`;
  return connectorParamError(op, params);
}
