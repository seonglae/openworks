import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  Handle,
  Position,
  ReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
} from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import { useRef, useState, type ReactNode } from "react";
import { action, type Selection } from "./editor";

type Step = Node<{ label: ReactNode; incoming: boolean; outgoing: boolean }, "step">;
type Link = Edge<{ label: ReactNode; invalid: boolean }, "link">;

const handle = { width: 7, height: 22, border: 0, borderRadius: 2, background: "var(--color-ink-4)" };

function StepNode({ data, selected, isConnectable }: NodeProps<Step>) {
  return (
    <div
      className={`w-[184px] rounded-lg border px-3 py-2 text-[12px] text-ink ${selected ? "border-rust bg-paper-warm" : "border-rule bg-paper"}`}
    >
      {data.incoming && <Handle type="target" position={Position.Left} style={handle} isConnectable={isConnectable} />}
      {data.label}
      {data.outgoing && <Handle type="source" position={Position.Right} style={handle} isConnectable={isConnectable} />}
    </div>
  );
}

function LinkEdge(props: EdgeProps<Link>) {
  const [path, x, y] = getBezierPath(props);
  const { data, selected } = props;
  const stroke = data?.invalid ? "var(--color-decline)" : selected ? "var(--color-ink)" : "var(--color-ink-4)";
  return (
    <>
      <BaseEdge path={path} style={{ stroke, strokeWidth: selected ? 2 : 1 }} />
      {data?.label && (
        <EdgeLabelRenderer>
          <div
            className="nodrag nopan pointer-events-auto absolute max-w-[180px] bg-paper px-1 text-center mono text-[12px]"
            style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }}
          >
            {data.label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const nodeTypes = { step: StepNode };
const edgeTypes = { link: LinkEdge };
const fit = { padding: 0.12, maxZoom: 1 };

export type SurfaceProps = {
  nodes: Step[];
  edges: Link[];
  editable: boolean;
  select: (selection: Selection) => void;
  remove: () => void;
  move: (id: string, position: { x: number; y: number }) => void;
  connect: (source: string, target: string) => void;
};

export function FlowSurface({ nodes, edges, editable, select, remove, move, connect }: SurfaceProps) {
  const flow = useRef<ReactFlowInstance<Step, Link> | null>(null);
  // Keep DOM measurements between controlled renders without persisting
  // viewport or font-dependent sizes in the workflow.
  const [sizes, setSizes] = useState(new Map<string, Step["measured"]>());
  return (
    <div
      className="relative my-3 h-[44vh] min-h-72 rounded-lg border border-rule-light bg-paper-warm/40 lg:h-[64vh]"
      aria-label="Workflow canvas"
    >
      <ReactFlow<Step, Link>
        nodes={nodes.map((node) => ({ ...node, measured: sizes.get(node.id) }))}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onInit={(instance) => {
          flow.current = instance;
        }}
        fitView
        fitViewOptions={fit}
        minZoom={0.15}
        nodesDraggable={editable}
        nodesConnectable={editable}
        edgesReconnectable={false}
        multiSelectionKeyCode={null}
        selectionKeyCode={null}
        deleteKeyCode={editable ? ["Delete", "Backspace"] : null}
        onDelete={remove}
        onPaneClick={() => select({})}
        onNodeClick={(_, node) => select({ nodeId: node.id })}
        onEdgeClick={(_, edge) => select({ edgeId: edge.id })}
        onNodesChange={(changes) => {
          for (const change of changes) {
            if (change.type === "select" && change.selected) select({ nodeId: change.id });
            if (change.type === "position" && change.position) move(change.id, change.position);
            if (change.type === "dimensions" && change.dimensions) {
              const { id, dimensions } = change;
              setSizes((prev) => {
                const size = prev.get(id);
                if (size?.width === dimensions.width && size?.height === dimensions.height) return prev;
                return new Map(prev).set(id, dimensions);
              });
            }
          }
        }}
        onEdgesChange={(changes) => {
          for (const change of changes) {
            if (change.type === "select" && change.selected) select({ edgeId: change.id });
          }
        }}
        onConnect={({ source, target }) => connect(source, target)}
        connectionLineStyle={{ stroke: "var(--color-ink-3)" }}
        proOptions={{ hideAttribution: true }}
      />
      <button className={`absolute bottom-1 left-1 z-10 ${action}`} onClick={() => void flow.current?.fitView(fit)}>
        Fit
      </button>
    </div>
  );
}
