import {
  connectedVault,
  CONNECTOR_OPERATIONS,
  connectorType,
  DEFAULT_PROVIDER_ORDER,
  workflowConnectorKeys,
  WORKFLOW_MODES,
  WORKFLOW_OUTPUT_KINDS,
} from "@openworks/domain";
import {
  updateEdge,
  updateNode,
  type AgentNode,
  type JsonObject,
  type Participant,
  type RoomNode,
  type SinkNode,
  type SourceNode,
  type WorkflowCallNode,
  type WorkflowDocument,
  type WorkflowNode,
} from "@openworks/workflow";
import type { ConnectorView } from "../../../../convex/connectors";
import { action, field, type Edit, type Fields, type Selection, type WorkflowChoice } from "./editor";

type Props = {
  doc: WorkflowDocument;
  selection: Selection;
  fields: Fields;
  workflows: WorkflowChoice[];
  connectors: ConnectorView[];
  edit: Edit;
  remove: () => void;
};

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Keep incomplete JSON visible across selections, but never pass it to the
// engine. In particular, validation expects every edge map value to be a path.
function JsonField({
  doc,
  fields,
  edit,
  node,
  edgeId,
}: Pick<Props, "doc" | "fields" | "edit"> & {
  node?: AgentNode | WorkflowCallNode;
  edgeId?: string;
}) {
  const edge = edgeId === undefined ? undefined : doc.edges.find((e) => e.id === edgeId);
  const label = node?.kind === "workflow" ? "Workflow inputs" : node ? "JSON schema" : edge ? "Map" : "Inputs";
  const key = label + (node?.id ?? edgeId ?? "");
  const value = node?.kind === "workflow" ? node.inputs : node ? node.schema : edge ? edge.map : doc.inputs;
  function change(text: string) {
    const draft = { key, text, nodeId: node?.id, edgeId };
    let parsed;
    try {
      parsed = JSON.parse(text.trim() || "{}");
    } catch {
      edit(doc, { ...draft, error: label + " must be valid JSON" });
      return;
    }
    if (!object(parsed)) {
      edit(doc, { ...draft, error: label + " must be a JSON object" });
    } else if (node?.kind === "workflow") {
      edit(updateNode(doc, { ...node, inputs: parsed as JsonObject }), draft);
    } else if (node) {
      edit(updateNode(doc, { ...node, schema: text.trim() ? parsed : undefined }), draft);
    } else if (edge && edgeId !== undefined) {
      if (Object.values(parsed).some((path) => typeof path !== "string")) {
        edit(doc, { ...draft, error: "Map values must be paths" });
        return;
      }
      const map = text.trim() ? (parsed as Record<string, string>) : undefined;
      edit(updateEdge(doc, edgeId, { ...edge, map }), draft);
    } else if (!Object.values(parsed).every(object)) {
      edit(doc, { ...draft, error: "Each input needs a JSON schema object" });
    } else {
      edit({ ...doc, inputs: parsed as WorkflowDocument["inputs"] }, draft);
    }
  }
  return (
    <label className="block">
      {label}
      <textarea
        className={`mono ${field}`}
        rows={node || edge ? 3 : 5}
        spellCheck={false}
        placeholder={
          node?.kind === "workflow"
            ? '{"topic":"{{inputs.text}}"}'
            : edge
              ? '{"title":"article.title"}'
              : node
                ? '{"type":"object"}'
                : '{"text":{"type":"string"}}'
        }
        value={fields[key]?.text ?? JSON.stringify(value, null, 2) ?? ""}
        aria-invalid={!!fields[key]?.error}
        onChange={(e) => change(e.target.value)}
      />
    </label>
  );
}

function Providers({ node, change }: { node: AgentNode; change: (node: AgentNode) => void }) {
  const order = node.providers?.order ?? DEFAULT_PROVIDER_ORDER;
  const pin = node.providers?.pin;
  function choose(index: number, name: string) {
    const next = [...order];
    const other = next.findIndex((p) => p === name);
    if (!name) next.splice(index, 1);
    else {
      if (other !== -1) next[other] = next[index];
      next[index] = name;
    }
    change({ ...node, providers: { order: next } });
  }
  return (
    <div>
      <label>
        Providers
        <select
          className={field}
          value={pin ?? ""}
          onChange={(e) => change({ ...node, providers: e.target.value ? { pin: e.target.value } : undefined })}
        >
          <option value="">In order</option>
          {DEFAULT_PROVIDER_ORDER.map((p) => (
            <option key={p} value={p}>
              Pin {p}
            </option>
          ))}
        </select>
      </label>
      {!pin && (
        <ol>
          {DEFAULT_PROVIDER_ORDER.map(
            (_, i) =>
              i <= order.length && (
                <li key={i} className="flex items-baseline gap-2">
                  <span className="mono text-ink-4">{i + 1}</span>
                  <select
                    className={field}
                    aria-label={`Provider ${i + 1}`}
                    value={order[i] ?? ""}
                    onChange={(e) => choose(i, e.target.value)}
                  >
                    {i > 0 && <option value="">{order[i] ? "Remove" : "Add"}</option>}
                    {DEFAULT_PROVIDER_ORDER.filter((p) => order[i] || !order.some((name) => name === p)).map((p) => (
                      <option key={p}>{p}</option>
                    ))}
                  </select>
                </li>
              ),
          )}
        </ol>
      )}
    </div>
  );
}

function Participants({ node, change }: { node: RoomNode; change: (node: RoomNode) => void }) {
  const { participants } = node;
  const set = (next: Participant[]) => change({ ...node, participants: next });
  function update(index: number, patch: Partial<Participant>) {
    set(participants.map((p, i) => (i === index ? { ...p, ...patch } : p)));
  }
  return (
    <fieldset className="space-y-2">
      <legend>Participants</legend>
      <p className="text-ink-3">The first seat leads unless you choose a lead with a count of one.</p>
      {participants.map((p, i) => (
        <div key={i} className="grid grid-cols-[minmax(0,1fr)_4rem_auto_auto] items-end gap-2">
          <label>
            Provider
            <select
              aria-label={`Provider ${i + 1}`}
              className={field}
              value={p.provider}
              onChange={(e) => update(i, { provider: e.target.value })}
            >
              {DEFAULT_PROVIDER_ORDER.map((provider) => (
                <option key={provider}>{provider}</option>
              ))}
            </select>
          </label>
          <label>
            Count
            <input
              aria-label={`Count ${i + 1}`}
              className={field}
              type="number"
              min={1}
              value={p.count || ""}
              onChange={(e) => update(i, { count: Number(e.target.value) })}
            />
          </label>
          <label className="flex flex-col items-center gap-3 pb-2">
            Lead
            <input
              aria-label={`Lead ${i + 1}`}
              type="checkbox"
              className="accent-ink"
              checked={p.role === "lead"}
              disabled={p.count !== 1 && !p.role}
              onChange={(e) =>
                set(
                  participants.map((item, j) => ({
                    ...item,
                    role: i === j && e.target.checked ? "lead" : undefined,
                  })),
                )
              }
            />
          </label>
          <button
            aria-label={`Remove participant ${i + 1}`}
            className={`p-1.5 ${action}`}
            disabled={participants.length === 1}
            onClick={() => set(participants.filter((_, j) => j !== i))}
          >
            ×
          </button>
        </div>
      ))}
      <button
        className={action}
        onClick={() => set([...participants, { provider: DEFAULT_PROVIDER_ORDER[0], count: 1 }])}
      >
        Add participant
      </button>
    </fieldset>
  );
}

function OutputKind({ node, change }: { node: RoomNode | AgentNode; change: (node: WorkflowNode) => void }) {
  return (
    <label className="block">
      Output
      <select
        className={field}
        value={node.output ?? "text"}
        onChange={(e) => {
          const output = e.target.value as AgentNode["output"];
          change(node.kind === "agent" ? { ...node, output, schema: undefined } : { ...node, output });
        }}
      >
        {WORKFLOW_OUTPUT_KINDS.map((kind) => (
          <option key={kind}>{kind}</option>
        ))}
      </select>
    </label>
  );
}

function ConnectorFields({
  node,
  connectors,
  change,
}: Pick<Props, "connectors"> & { node: SourceNode | SinkNode; change: (node: WorkflowNode) => void }) {
  const connected = workflowConnectorKeys(connectors);
  const available = CONNECTOR_OPERATIONS.filter((op) => op.direction === node.kind && connected.includes(op.connector));
  const keys = [...new Set(available.map((op) => op.connector))];
  const operations = available.filter((op) => op.connector === node.connector);
  const selected = operations.find((op) => op.operation === node.operation);
  const vaults = connectors.filter((row) => row.type === "obsidian" && row.status === "connected");
  return (
    <>
      <label className="block">
        Connector
        <select
          className={field}
          value={node.connector}
          onChange={(e) => {
            const connector = e.target.value;
            const connectorId = connector === "obsidian" ? connectedVault(vaults)?._id : undefined;
            change({ ...node, connector, connectorId, operation: "", params: {} });
          }}
        >
          <option value="">Choose a connector</option>
          {node.connector && !operations.length && (
            <option disabled value={node.connector}>
              {node.connector} (unavailable)
            </option>
          )}
          {keys.map((key) => (
            <option key={key} value={key}>
              {connectorType(key)?.label ?? "Openworks"}
            </option>
          ))}
        </select>
      </label>
      {!keys.length && <p className="text-ink-3">Connect Notion or Obsidian in Settings to read content.</p>}
      {node.connector === "obsidian" && (
        <label className="block">
          Vault
          <select
            className={field}
            value={connectedVault(vaults, node.connectorId)?._id ?? ""}
            onChange={(e) => change({ ...node, connectorId: e.target.value })}
          >
            <option disabled value="">
              Choose a vault
            </option>
            {vaults.map((row) => (
              <option key={row._id} value={row._id}>
                {row.config?.vaultPath ?? row.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="block">
        Operation
        <select
          className={field}
          disabled={!operations.length}
          value={node.operation}
          onChange={(e) => change({ ...node, operation: e.target.value, params: {} })}
        >
          <option value="">Choose an operation</option>
          {operations.map(({ operation }) => (
            <option key={operation}>{operation}</option>
          ))}
        </select>
      </label>
      {selected && (
        <p className="text-ink-3">
          Use <code>{"{{inputs.x}}"}</code> or <code>{"{{nodes.id.output}}"}</code> in these fields.
        </p>
      )}
      {Object.entries(selected?.params ?? {}).map(([key, type]) => {
        const value = String(node.params?.[key] ?? "");
        const set = (text: string) => change({ ...node, params: { ...node.params, [key]: text } });
        const label = key[0].toUpperCase() + key.slice(1);
        return (
          <label className="block" key={key}>
            {label}
            {type === "multiline" ? (
              <textarea className={field} rows={4} value={value} onChange={(e) => set(e.target.value)} />
            ) : type === "text" ? (
              <input className={field} value={value} onChange={(e) => set(e.target.value)} />
            ) : (
              <>
                <input
                  className={field}
                  list={key}
                  placeholder={type.join(" or ")}
                  value={value}
                  onChange={(e) => set(e.target.value)}
                />
                <datalist id={key}>
                  {type.map((choice) => (
                    <option key={choice} value={choice} />
                  ))}
                </datalist>
              </>
            )}
          </label>
        );
      })}
    </>
  );
}

function NodeFields({
  node,
  doc,
  fields,
  edit,
  workflows,
  connectors,
}: Pick<Props, "doc" | "fields" | "edit" | "workflows" | "connectors"> & { node: WorkflowNode }) {
  const change = (next: WorkflowNode) => edit(updateNode(doc, next));
  return (
    <>
      {(node.kind === "source" || node.kind === "sink") && (
        <ConnectorFields node={node} connectors={connectors} change={change} />
      )}
      {node.kind === "agent" && (
        <>
          <label className="block">
            Prompt
            <textarea
              className={field}
              rows={4}
              value={node.prompt}
              onChange={(e) => change({ ...node, prompt: e.target.value })}
            />
          </label>
          <Providers node={node} change={change} />
          <div className="grid grid-cols-2 gap-2">
            <label>
              Mode
              <select
                className={field}
                value={node.mode ?? "agent"}
                onChange={(e) => change({ ...node, mode: e.target.value as AgentNode["mode"] })}
              >
                {WORKFLOW_MODES.map((mode) => (
                  <option key={mode}>{mode}</option>
                ))}
              </select>
            </label>
            <OutputKind node={node} change={change} />
          </div>
          {node.output === "json" && <JsonField doc={doc} fields={fields} edit={edit} node={node} />}
          <label className="flex items-center gap-2">
            <input
              className="accent-ink"
              type="checkbox"
              checked={node.tools ?? false}
              onChange={(e) => change({ ...node, tools: e.target.checked })}
            />
            Tools
          </label>
        </>
      )}
      {node.kind === "room" && (
        <>
          <label className="block">
            Brief
            <textarea
              className={field}
              rows={4}
              value={node.brief}
              onChange={(e) => change({ ...node, brief: e.target.value })}
            />
          </label>
          <Participants node={node} change={change} />
          <OutputKind node={node} change={change} />
        </>
      )}
      {node.kind === "workflow" && (
        <>
          <label className="block">
            Called workflow
            <select
              className={field}
              value={node.workflowId}
              onChange={(e) => change({ ...node, workflowId: e.target.value, version: undefined })}
            >
              <option value="">Choose a workflow</option>
              {node.workflowId && !workflows.some((item) => item.slug === node.workflowId) && (
                <option value={node.workflowId} disabled>
                  {node.workflowId} (unavailable)
                </option>
              )}
              {workflows
                .filter((item) => item.slug !== doc.id || item.slug === node.workflowId)
                .map((item) => (
                  <option key={item.slug} value={item.slug}>
                    {item.name}
                  </option>
                ))}
            </select>
          </label>
          <label className="block">
            Version
            <input
              type="number"
              min={1}
              className={field}
              placeholder="Latest"
              value={node.version ?? ""}
              onChange={(e) => change({ ...node, version: e.target.value ? Number(e.target.value) : undefined })}
            />
          </label>
          <JsonField doc={doc} fields={fields} edit={edit} node={node} />
        </>
      )}
      {node.kind === "branch" && (
        <>
          <label className="block">
            On
            <input
              className={`mono ${field}`}
              value={node.on}
              placeholder="nodes.agent.output"
              onChange={(e) => change({ ...node, on: e.target.value })}
            />
          </label>
          <label className="block">
            Cases
            <textarea
              className={field}
              rows={3}
              placeholder="One case per line"
              defaultValue={node.cases.join("\n")}
              onChange={(e) =>
                change({
                  ...node,
                  cases: e.target.value
                    .split("\n")
                    .map((v) => v.trim())
                    .filter(Boolean),
                })
              }
            />
          </label>
        </>
      )}
      <div className="grid grid-cols-2 gap-2">
        <label>
          Join
          <select
            className={field}
            value={node.join ?? "all"}
            onChange={(e) => change({ ...node, join: e.target.value as WorkflowNode["join"] })}
          >
            <option>all</option>
            <option>any</option>
          </select>
        </label>
        <label>
          On error
          <select
            className={field}
            value={node.onError ?? "stop"}
            onChange={(e) => change({ ...node, onError: e.target.value as WorkflowNode["onError"] })}
          >
            <option>stop</option>
            <option>continue</option>
            <option>error</option>
          </select>
        </label>
      </div>
    </>
  );
}

export function Inspector({ doc, fields, selection, edit, remove, workflows, connectors }: Props) {
  const node = doc.nodes.find((n) => n.id === selection.nodeId);
  const edge = doc.edges.find((e) => e.id === selection.edgeId);
  return (
    <aside aria-label="Inspector" className="min-w-0 space-y-3 text-[12px] text-ink-2">
      <label className="block">
        Name
        <input className={field} value={doc.name} onChange={(e) => edit({ ...doc, name: e.target.value })} />
      </label>
      <JsonField doc={doc} fields={fields} edit={edit} />
      {(node || edge) && (
        <div className="flex items-center justify-between gap-2 pt-2">
          <h3 className="mono text-[12px] text-ink">
            {node ? `${node.kind} / ${node.id}` : `${edge?.from} to ${edge?.to}`}
          </h3>
          <button className={action} onClick={remove}>
            Delete
          </button>
        </div>
      )}
      {node && (
        <NodeFields
          key={node.id}
          node={node}
          doc={doc}
          fields={fields}
          edit={edit}
          workflows={workflows}
          connectors={connectors}
        />
      )}
      {edge && (
        <>
          <label className="block">
            Port
            <input
              className={field}
              value={edge.port ?? ""}
              placeholder="Optional"
              onChange={(e) => edit(updateEdge(doc, selection.edgeId!, { ...edge, port: e.target.value || undefined }))}
            />
          </label>
          <JsonField doc={doc} fields={fields} edit={edit} edgeId={selection.edgeId} />
        </>
      )}
    </aside>
  );
}
