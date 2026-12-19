import type { JsonObject, JsonSchema, JsonValue, NodeState, RunState, WorkflowDocument } from "@openworks/workflow";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import type { api } from "../../../../convex/_generated/api";
import { action, field, type Selection } from "./editor";

type Run = NonNullable<FunctionReturnType<typeof api.workflows.getRun>>;
type Status = Run["steps"][number]["status"] | "skipped" | "pending";
export type Result = {
  status: Status;
  input?: JsonValue;
  output?: JsonValue;
  error?: string;
  port?: string;
  roomId?: string;
  host?: string;
  childRunId?: Run["_id"];
};

export const statusClass: Record<Status, string> = {
  ready: "text-ochre",
  running: "text-slate",
  done: "text-sage",
  failed: "text-decline",
  skipped: "text-ink-4",
  cancelled: "text-ink-4",
  pending: "text-ink-4",
};

function engineStatus(state: NodeState): Status {
  if (state.status === "succeeded") return "done";
  if (state.status === "stopped") return "cancelled";
  return state.status;
}

export function resultsFor(doc: WorkflowDocument, run: Run) {
  const state: RunState = JSON.parse(run.state);
  const steps = new Map(run.steps.map((step) => [step.nodeId, step]));
  const results = new Map<string, Result>();
  for (const { id, kind } of doc.nodes) {
    const step = steps.get(id);
    const node = state.nodes[id];
    // Only the queue distinguishes a ready step from a claimed one and
    // retains the rendered inputs after completion.
    const output = node && "output" in node ? node.output : step?.output;
    const input = step
      ? kind === "workflow" || kind === "source" || kind === "sink"
        ? JSON.parse(step.input)
        : step.input
      : node && "input" in node
        ? node.input
        : undefined;
    results.set(id, {
      status: step?.status ?? (node ? engineStatus(node) : "pending"),
      input:
        kind === "input"
          ? state.inputs
          : (kind === "output" || kind === "branch") && node?.status === "succeeded"
            ? output
            : input,
      output,
      error: step?.error ?? (node && "error" in node ? node.error : undefined),
      port: node && "port" in node ? node.port : undefined,
      roomId: step?.roomId,
      host: step?.claimedBy,
      childRunId: step?.childRunId,
    });
  }
  return results;
}

function inputValue(name: string, schema: JsonSchema, text: string): JsonValue {
  if (schema.type === "string") return text;
  let value: JsonValue;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`Enter valid JSON for ${name}`);
  }
  const type = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  if (schema.type && schema.type !== type && !(schema.type === "integer" && Number.isInteger(value))) {
    throw new Error(`${name} expects ${schema.type}`);
  }
  return value;
}

export function RunForm({
  doc,
  start,
  busy,
}: {
  doc: WorkflowDocument;
  start: (inputs: JsonObject) => void;
  busy: boolean;
}) {
  const [error, setError] = useState("");
  const entries = Object.entries(doc.inputs);
  return (
    <form
      aria-label="Run inputs"
      className="space-y-3 text-[12px] text-ink-2"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        try {
          const inputs = Object.fromEntries(
            entries.map(([name, schema]) => [name, inputValue(name, schema, String(data.get(name)))]),
          );
          setError("");
          start(inputs);
        } catch (e) {
          setError(String(e instanceof Error ? e.message : e));
        }
      }}
    >
      <h3 className="label">Run inputs</h3>
      {!entries.length && <p>No inputs required.</p>}
      {entries.map(([name, schema]) => (
        <label className="block" key={name}>
          {name}
          {schema.type === "boolean" ? (
            <select className={field} name={name}>
              <option>false</option>
              <option>true</option>
            </select>
          ) : (
            <textarea
              className={field}
              name={name}
              rows={schema.type === "string" ? 3 : 2}
              placeholder={schema.type ?? "JSON"}
              defaultValue={schema.type === "null" ? "null" : undefined}
            />
          )}
        </label>
      ))}
      {error && (
        <p role="alert" className="text-decline">
          {error}
        </p>
      )}
      <button className={action} disabled={busy} type="submit">
        Start run
      </button>
    </form>
  );
}

function Value({ label, value }: { label: string; value?: JsonValue }) {
  return (
    <div>
      <h4 className="label mb-1">{label}</h4>
      <pre className="mono whitespace-pre-wrap break-words text-[12px] text-ink-2">
        {value === undefined ? "—" : typeof value === "string" ? value : JSON.stringify(value, null, 2)}
      </pre>
    </div>
  );
}

function RoomLink({ roomId, host }: { roomId: string; host?: string }) {
  const [feedback, setFeedback] = useState("");
  return (
    <section id={`room-${roomId}`} tabIndex={-1} className="space-y-1 break-words">
      <h4 className="label">AgentRoom{host && ` on ${host}`}</h4>
      <code className="block select-all">agentroom read {roomId}</code>
      <button
        className={action}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(roomId);
            setFeedback("Copied");
          } catch {
            setFeedback("Select the ID to copy it");
          }
        }}
      >
        Copy room ID
      </button>
      {feedback && (
        <span role="status" className="ml-2 text-ink-3">
          {feedback}
        </span>
      )}
    </section>
  );
}

export function RunInspector({
  selection,
  doc,
  results,
  openChild,
}: {
  selection: Selection;
  doc: WorkflowDocument;
  results: Map<string, Result>;
  openChild: (runId: Run["_id"]) => void;
}) {
  const node = doc.nodes.find((n) => n.id === selection.nodeId);
  const edge = doc.edges.find((e) => e.id === selection.edgeId);
  const result = node && results.get(node.id);
  return (
    <aside aria-label="Inspector" className="min-w-0 space-y-3 text-[12px]">
      {result && node ? (
        <>
          <h3 className="mono">
            {node.kind} / {node.id} <span className={statusClass[result.status]}>{result.status}</span>
          </h3>
          {result.error && <p className="text-decline">{result.error}</p>}
          {result.roomId && <RoomLink key={result.roomId} roomId={result.roomId} host={result.host} />}
          {result.childRunId && (
            <button className={action} onClick={() => openChild(result.childRunId!)}>
              Open child run
            </button>
          )}
          {result.port && <p>Port {result.port}</p>}
          <Value label="Input" value={result.input} />
          <Value label="Output" value={result.output} />
        </>
      ) : edge ? (
        <>
          <h3 className="mono">
            {edge.from} to {edge.to}
          </h3>
          <Value label="Port" value={edge.port} />
          <Value label="Map" value={edge.map} />
        </>
      ) : (
        <p className="text-ink-3">Select a node to see its input and output.</p>
      )}
    </aside>
  );
}
