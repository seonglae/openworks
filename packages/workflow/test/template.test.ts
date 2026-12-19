import { describe, expect, it } from "vitest";
import { render, type TemplateScope } from "../src/index.ts";

const scope: TemplateScope = {
  inputs: { topic: "a $& b", options: { flag: false } },
  nodes: {
    "read-1": { output: { items: [{ score: 0 }], note: null } },
    draft: { output: "{{inputs.topic}}" },
  },
};

describe("render", () => {
  it("renders scalars, nested arrays, and JSON objects in one pass", () => {
    expect(render("{{ inputs.topic }} / {{inputs.options.flag}} / {{nodes.read-1.output.items.0.score}}", scope)).toBe(
      "a $& b / false / 0",
    );
    expect(render("{{nodes.read-1.output}}", scope)).toBe('{"items":[{"score":0}],"note":null}');
    expect(render("{{nodes.read-1.output.items}} {{nodes.read-1.output.note}}", scope)).toBe('[{"score":0}] null');
    expect(render("{{nodes.draft.output}}", scope)).toBe("{{inputs.topic}}");
  });

  it.each([
    "inputs.missing",
    "inputs.topic.0",
    "inputs.constructor",
    "nodes.no.output",
    "nodes.read-1.status",
    "nodes.read-1.output.note.id",
    "nodes.read-1.output.items.1",
    "nodes.read-1.output.items.length",
    "nodes.read-1.output.__proto__",
    "nodes.draft.output.",
    "unknown.topic",
  ])("rejects an unresolved or non-JSON path %s", (path) => {
    expect(() => render(`Value: {{${path}}}`, scope)).toThrow(path);
  });
});
