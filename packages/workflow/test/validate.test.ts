import { describe, expect, it } from "vitest";
import { validate, type WorkflowCallNode, type WorkflowDocument } from "../src/index.ts";
import { matchesDocumentSchema } from "./document-schema.ts";
import { agent, host, workflow } from "./fixtures.ts";

function issues(doc: WorkflowDocument) {
  return validate(doc, host).map(({ code, nodeId, edgeId }) => [code, nodeId ?? edgeId]);
}

describe("validate", () => {
  it("accepts the v1 review flow without coordinates, edge ids or an edge for every case", () => {
    const doc = workflow([
      { ...agent("draft", "Summarize {{inputs.topic}}"), providers: { order: ["one", "two"] }, output: "text" },
      {
        id: "debate",
        kind: "room",
        brief: "Critique: {{nodes.draft.output}}",
        participants: [
          { provider: "one", count: 2 },
          { provider: "two", count: 1, role: "lead" },
        ],
      },
      { id: "ok", kind: "branch", on: "nodes.debate.output.verdict", cases: ["accept", "revise"] },
      { id: "save", kind: "sink", connector: "notes", operation: "append", params: { page: "{{inputs.topic}}" } },
    ]);
    doc.edges[3].port = "accept";
    expect(matchesDocumentSchema(doc)).toBe(true);
    expect(validate(doc, host)).toEqual([]);
  });

  it("reports format, missing endpoints and disconnected nodes together", () => {
    const doc = {
      ...workflow([]),
      nodes: [agent("a")],
      edges: [],
      format: "workflow/v2",
    } as unknown as WorkflowDocument;
    expect(issues(doc)).toEqual([
      ["format", undefined],
      ["missing_input", undefined],
      ["missing_output", undefined],
      ["unreachable", "a"],
    ]);
  });

  it("locates duplicate ids, extra entries, dangling endpoints and edges across the entry/exit boundary", () => {
    const doc = workflow(
      [agent("a"), agent("a"), { id: "again", kind: "input" }],
      [
        { id: "x", from: "in", to: "a" },
        { id: "x", from: "a", to: "out" },
        { from: "missing", to: "a" },
        { id: "broken", from: "a", to: "gone" },
        { id: "back", from: "out", to: "again" },
      ],
    );
    expect(issues(doc)).toEqual(
      expect.arrayContaining([
        ["duplicate_node", "a"],
        ["duplicate_edge", "x"],
        ["multiple_inputs", "again"],
        ["dangling_edge", "edges[2]"],
        ["dangling_edge", "broken"],
        ["invalid_edge", "back"],
      ]),
    );
  });

  it("identifies cycle members, including unreachable self-loops, without blaming their descendants", () => {
    const doc = workflow(
      [agent("a"), agent("b"), agent("isolated")],
      [
        { from: "in", to: "a" },
        { from: "a", to: "b" },
        { from: "b", to: "a" },
        { from: "b", to: "out" },
        { from: "isolated", to: "isolated" },
      ],
    );
    expect(issues(doc)).toEqual([
      ["cycle", "a"],
      ["cycle", "b"],
      ["unreachable", "isolated"],
      ["cycle", "isolated"],
    ]);
  });

  it("requires a declared case or default for branch edges and a matching error route", () => {
    const doc = workflow(
      [
        { id: "pick", kind: "branch", on: "inputs.topic", cases: ["yes"] },
        { ...agent("a"), onError: "error" },
      ],
      [
        { from: "in", to: "pick" },
        { from: "pick", port: "yes", to: "a" },
        { from: "pick", port: "default", to: "a" },
        { id: "typo", from: "pick", port: "yep", to: "a" },
        { id: "none", from: "pick", to: "a" },
        { id: "stray", from: "pick", port: "error", to: "out" },
        { from: "a", to: "out" },
      ],
    );
    expect(issues(doc)).toEqual([
      ["branch_port", "typo"],
      ["branch_port", "none"],
      ["error_port", "stray"],
      ["error_port", "a"],
    ]);
  });

  it("checks every provider selection, room size and lead, and both connector kinds", () => {
    const doc = workflow([
      { ...agent("pin"), providers: { pin: "three" } },
      { ...agent("order"), providers: { order: ["one", "four", "five"] } },
      {
        id: "room",
        kind: "room",
        brief: "Review",
        participants: [
          { provider: "six", count: 0 },
          { provider: "one", count: 1, role: "lead" },
          { provider: "two", count: 1, role: "lead" },
        ],
      },
      { id: "empty", kind: "room", participants: [], brief: "" },
      { id: "read", kind: "source", connector: "missing", operation: "get" },
      { id: "write", kind: "sink", connector: "absent", operation: "put" },
    ]);
    expect(issues(doc)).toEqual([
      ["unknown_provider", "pin"],
      ["unknown_provider", "order"],
      ["unknown_provider", "order"],
      ["unknown_provider", "room"],
      ["participant_count", "room"],
      ["multiple_leads", "room"],
      ["participant_count", "empty"],
      ["unknown_connector", "read"],
      ["unknown_connector", "write"],
    ]);
  });

  it("checks every template, including nested parameters, branch selectors and child inputs", () => {
    const doc = workflow(
      [
        agent("a", "{{inputs.unknown}} {{nodes.b.output}} {{nodes.a.output}} {{bad.path}}"),
        {
          id: "b",
          kind: "source",
          connector: "notes",
          operation: "get",
          params: { list: [{ a: "{{nodes.a.output}}" }] },
        },
        { id: "c", kind: "room", participants: [{ provider: "one", count: 1 }], brief: "{{nodes.missing.output}}" },
        { id: "d", kind: "workflow", workflowId: "child", inputs: { body: "{{nodes.c.wrong}}" } },
        { id: "e", kind: "branch", on: "inputs.topic.bad", cases: [] },
      ],
      [
        { from: "in", to: "a" },
        { from: "in", to: "b" },
        { from: "a", to: "c" },
        { from: "b", to: "c" },
        { from: "c", to: "d" },
        { from: "d", to: "e" },
        { from: "e", to: "out", port: "default" },
      ],
    );
    expect(issues(doc)).toEqual([
      ["invalid_path", "a"],
      ["not_upstream", "a"],
      ["not_upstream", "a"],
      ["invalid_path", "a"],
      ["not_upstream", "b"],
      ["invalid_path", "c"],
      ["invalid_path", "d"],
      ["invalid_path", "e"],
    ]);
  });

  it("checks statically known schema paths and the receiving side of a projection", () => {
    const doc = workflow([
      {
        ...agent("a"),
        output: "json",
        schema: { type: "object", properties: { list: { type: "array", items: { type: "string" } } } },
      },
      agent("b", "{{nodes.a.output.title}} {{nodes.a.output.list}} {{nodes.a.output.title.extra}}"),
      agent("c", "{{nodes.a.output.list.0}} {{nodes.a.output.nonexistent}}"),
    ]);
    doc.edges[1].map = { title: "list.0", bad: "list.no" };
    expect(issues(doc)).toEqual([
      ["invalid_path", "edges[1]"],
      ["invalid_path", "b"],
      ["invalid_path", "b"],
      ["invalid_path", "c"],
    ]);
  });
});

describe("workflow resolution", () => {
  const call: WorkflowCallNode = { id: "run", kind: "workflow", workflowId: "child", version: 7 };
  const root = workflow([call]);

  it("passes versions, permits shared children and does not require a resolver", () => {
    expect(validate(root, host)).toEqual([]);
    const child = { ...workflow([]), id: "child" };
    const doc = workflow([call, { ...call, id: "again" }]);
    expect(
      validate(doc, {
        ...host,
        resolveWorkflow: (id, version) => (id === "child" && version === 7 ? child : undefined),
      }),
    ).toEqual([]);
  });

  it("distinguishes a pinned old version from a cycle", () => {
    const old = workflow([]);
    const current = workflow([{ ...call, workflowId: "review" }]);
    expect(validate(current, { ...host, resolveWorkflow: () => old })).toEqual([]);
    expect(validate(current, { ...host, resolveWorkflow: () => current })).toMatchObject([
      { code: "workflow_cycle", nodeId: "run" },
    ]);
  });

  it("attributes unresolved calls and indirect recursion to the calling node", () => {
    const back: WorkflowCallNode = { kind: "workflow", id: "back", workflowId: "review" };
    const child = { ...workflow([back]), id: "child" };
    expect(validate(root, { ...host, resolveWorkflow: () => undefined })).toMatchObject([
      { code: "unknown_workflow", nodeId: "run" },
    ]);
    expect(validate(root, { ...host, resolveWorkflow: () => child })).toMatchObject([
      { code: "workflow_cycle", nodeId: "run" },
    ]);
    expect(issues(workflow([back]))).toEqual([["workflow_cycle", "back"]]);
  });
});
