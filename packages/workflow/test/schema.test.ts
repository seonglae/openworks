import { describe, expect, it } from "vitest";
import { apply, layout, next, start, validate, type WorkflowDocument } from "@openworks/workflow";
import readme from "../README.md?raw";
import { matchesDocumentSchema } from "./document-schema.ts";
import { agent, host, workflow } from "./fixtures.ts";

describe("workflow/v1 JSON Schema", () => {
  it("accepts the README document and runs the example with the documented handoff", () => {
    const examples = [...readme.matchAll(/```json\r?\n([\s\S]*?)\r?\n```/g)];
    expect(examples).toHaveLength(1);
    const doc: WorkflowDocument = JSON.parse(examples[0][1]);
    expect(matchesDocumentSchema(doc)).toBe(true);
    expect(validate(doc, { providers: ["writer"], connectors: [] })).toEqual([]);

    const initial = start(doc, { topic: "tides" });
    expect(next(doc, initial)).toEqual([{ type: "start", nodeId: "draft", input: "Write a title about tides." }]);
    const running = apply(doc, initial, { type: "started", nodeId: "draft" });
    const output = { title: "Why tides rise and fall" };
    const done = apply(doc, running, { type: "succeeded", nodeId: "draft", output });
    expect(next(doc, done)).toEqual([{ type: "finished", output: { headline: output.title } }]);
  });

  it("accepts positions, named connections, versioned calls and explicit edge IDs", () => {
    const doc = workflow([
      { id: "fetch", kind: "source", connector: "notes", connectorId: "work", operation: "read" },
      { id: "draft", kind: "workflow", workflowId: "write", version: 2 },
      { id: "check", kind: "workflow", workflowId: "verify", version: "stable" },
    ]);
    doc.edges[0].id = "begin";
    expect(matchesDocumentSchema(layout(doc))).toBe(true);
    expect(validate(doc, host)).toEqual([]);
  });

  const doc = workflow([agent("a")]);

  it.each([
    ["unknown format", { ...doc, format: "workflow/v2" }],
    ["invalid nested input type", { ...doc, inputs: { list: { type: "array", items: { type: "date" } } } }],
    ["missing edge target", { ...doc, edges: [{ from: "in" }] }],
    ["non-string edge port", { ...doc, edges: [{ ...doc.edges[0], port: 1 }] }],
    ["non-string map path", { ...doc, edges: [{ ...doc.edges[0], map: { value: ["topic"] } }] }],
  ])("rejects a document with %s", (_, invalid) => {
    expect(matchesDocumentSchema(invalid)).toBe(false);
  });

  it.each([
    ["unknown kind", { id: "a", kind: "loop" }],
    ["missing prompt", { id: "a", kind: "agent" }],
    ["conflicting providers", { ...agent("a"), providers: { pin: "one", order: ["two"] } }],
    ["field from a different kind", { ...agent("a"), operation: "read" }],
    ["bad join", { ...agent("a"), join: "some" }],
    ["invalid count", { id: "a", kind: "room", brief: "Review", participants: [{ provider: "one", count: 0 }] }],
  ])("rejects a node with %s", (_, node) => {
    expect(matchesDocumentSchema({ ...doc, nodes: [doc.nodes[0], node, doc.nodes[2]] })).toBe(false);
  });
});
