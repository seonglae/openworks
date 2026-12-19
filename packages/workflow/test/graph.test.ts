import { describe, expect, it } from "vitest";
import { addNode, connect, disconnect, layout, moveNode, removeNode } from "../src/index.ts";
import { agent, workflow } from "./fixtures.ts";

describe("graph edits", () => {
  it("returns new documents and drops all incident edges on removal", () => {
    const initial = workflow([]);
    const added = addNode(initial, agent("edit"));
    const linked = connect(connect(added, { id: "a", from: "in", to: "edit" }), { id: "b", from: "edit", to: "out" });
    const moved = moveNode(linked, "edit", { x: -12, y: 30 });
    expect(moved.nodes[2].ui).toEqual({ x: -12, y: 30 });
    expect(linked.nodes[2].ui).toBeUndefined();
    expect(added.edges).toEqual(initial.edges);
    expect(initial.nodes).toHaveLength(2);
    expect(disconnect(moved, "a").edges).toEqual([initial.edges[0], linked.edges[2]]);
    expect(disconnect(moved, "edges[0]").edges).toEqual(linked.edges.slice(1));
    expect(removeNode(moved, "edit")).toEqual(initial);
    expect(moved.edges).toHaveLength(3);
    expect(moved.nodes).toHaveLength(3);
  });

  it("uses longest paths even with a shortcut, reversed edges and non-topological node order", () => {
    const doc = workflow(
      [agent("end"), agent("a"), agent("b"), agent("middle")],
      [
        { from: "in", to: "end" },
        { from: "end", to: "out" },
        { from: "middle", to: "end" },
        { from: "a", to: "middle" },
        { from: "b", to: "end" },
        { from: "in", to: "a" },
        { from: "in", to: "b" },
      ],
    );
    const placed = layout(doc);
    const p = Object.fromEntries(placed.nodes.map(({ id, ui }) => [id, ui!]));
    expect(p.in.x).toBeLessThan(p.a.x);
    expect(p.a.x).toBe(p.b.x);
    expect(p.a.y).toBeLessThan(p.b.y);
    expect(p.a.x).toBeLessThan(p.middle.x);
    expect(p.middle.x).toBeLessThan(p.end.x);
    expect(p.end.x).toBeLessThan(p.out.x);
    expect(layout(placed)).toEqual(placed);
    expect(layout({ ...doc, edges: [...doc.edges].reverse() }).nodes).toEqual(placed.nodes);
    expect(doc.nodes.every((node) => !node.ui)).toBe(true);
  });
});
