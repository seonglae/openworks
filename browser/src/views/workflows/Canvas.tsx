import { DEFAULT_PROVIDER_ORDER } from "@openworks/domain";
import { edgeId, moveNode, type WorkflowDocument, type WorkflowNode } from "@openworks/workflow";
import { FlowSurface, type SurfaceProps } from "./FlowSurface";
import { link, type Edit, type Problem, type Selection } from "./editor";
import { statusClass, type Result } from "./Runs";

function summary(node: WorkflowNode) {
  if (node.kind === "source" || node.kind === "sink")
    return [node.connector, node.operation].filter(Boolean).join(" · ");
  if (node.kind === "branch") return node.cases.join(", ") || "No cases";
  if (node.kind === "room")
    return node.participants
      .map(({ provider, count, role }) => `${provider} ×${count}${role ? " (lead)" : ""}`)
      .join(", ");
  if (node.kind === "workflow") return node.workflowId + (node.version ? ` v${node.version}` : "");
  if (node.kind === "agent") {
    if (node.providers?.pin) return "Pinned to " + node.providers.pin;
    return (node.providers?.order ?? DEFAULT_PROVIDER_ORDER).join(", ");
  }
  return node.kind === "input" ? "Workflow inputs" : "Workflow result";
}

function StepLabel({ node, errors, result }: { node: WorkflowNode; errors: Problem[]; result?: Result }) {
  const detail = summary(node);
  return (
    <>
      <div className="flex items-baseline justify-between gap-2">
        <span className="label">{node.kind}</span>
        <span className="mono truncate" title={node.id}>
          {node.id}
        </span>
      </div>
      <p className="truncate text-ink-3" title={detail}>
        {detail}
      </p>
      {result && <p className={`mono ${statusClass[result.status]}`}>{result.status}</p>}
      {result?.roomId && (
        <a className="nodrag block truncate text-rust underline" href={`#room-${result.roomId}`}>
          Room {result.roomId}
        </a>
      )}
      {errors.map((p, i) => (
        <p key={i} className="text-decline">
          {p.message}
        </p>
      ))}
    </>
  );
}

export function Canvas({
  doc,
  problems,
  selection,
  select,
  edit,
  remove,
  results,
}: {
  doc: WorkflowDocument;
  problems: Problem[];
  selection: Selection;
  select: (selection: Selection) => void;
  edit?: Edit;
  remove: () => void;
  results?: Map<string, Result>;
}) {
  const nodes: SurfaceProps["nodes"] = doc.nodes.map((node) => ({
    id: node.id,
    type: "step",
    position: node.ui ?? { x: 0, y: 0 },
    selected: selection.nodeId === node.id,
    ariaLabel: `${node.kind} ${node.id}`,
    data: {
      incoming: node.kind !== "input",
      outgoing: node.kind !== "output",
      label: (
        <StepLabel node={node} errors={problems.filter((p) => p.nodeId === node.id)} result={results?.get(node.id)} />
      ),
    },
  }));
  const edges: SurfaceProps["edges"] = doc.edges.map((edge, index) => {
    const id = edgeId(edge, index);
    const errors = problems.filter((p) => p.edgeId === id);
    const { from, to, port } = edge;
    return {
      id,
      type: "link",
      source: from,
      target: to,
      selected: selection.edgeId === id,
      ariaLabel: `${from} to ${to}${port ? " via " + port : ""}`,
      data: {
        invalid: errors.length > 0,
        label: (port || errors.length > 0) && (
          <button onClick={() => select({ edgeId: id })}>
            {port}
            {errors.map((p, i) => (
              <span key={i} className="block text-decline">
                {p.message}
              </span>
            ))}
          </button>
        ),
      },
    };
  });
  return (
    <FlowSurface
      nodes={nodes}
      edges={edges}
      editable={!!edit}
      select={select}
      remove={remove}
      move={(id, position) => edit?.(moveNode(doc, id, position))}
      connect={(source, target) => {
        if (!edit) return;
        const next = link(doc, source, target);
        edit(next);
        select({ edgeId: next.edges.at(-1)?.id });
      }}
    />
  );
}
