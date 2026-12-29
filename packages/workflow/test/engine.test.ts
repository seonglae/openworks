import { describe, expect, it } from "vitest";
import {
  apply,
  next,
  start,
  validate,
  type JsonObject,
  type JsonSchema,
  type JsonValue,
  type RunEvent,
  type RunState,
  type WorkflowDocument,
} from "../src/index.ts";
import { matchesDocumentSchema, matchesRunSchema } from "./document-schema.ts";
import { agent, host, workflow } from "./fixtures.ts";

function resume(state: RunState): RunState {
  const saved = JSON.parse(JSON.stringify(state));
  // A node named "constructor" is data. A prototype check compares its identity.
  expect(saved).toEqual(state);
  // Every state any test here passes through is one another host can read.
  expect(matchesRunSchema(saved)).toBe(true);
  return saved;
}

// Give every event a fresh copy, as if a different machine picked up the run.
function run(doc: WorkflowDocument, inputs: JsonObject = {}) {
  expect(matchesDocumentSchema(doc)).toBe(true);
  expect(validate(doc, host)).toEqual([]);
  let state = resume(start(doc, inputs));
  function send(event: RunEvent) {
    const before = JSON.stringify(state);
    const updated = apply(doc, state, event);
    expect(JSON.stringify(state)).toBe(before);
    state = resume(updated);
    return next(doc, state);
  }
  return {
    get state() {
      return state;
    },
    actions: () => next(doc, state),
    send,
    begin: (nodeId: string) => send({ type: "started", nodeId }),
    succeed: (nodeId: string, output: JsonValue) => send({ type: "succeeded", nodeId, output }),
    fail: (nodeId: string, error: string) => send({ type: "failed", nodeId, error }),
  };
}

const begin = (nodeId: string, input: JsonValue) => ({ type: "start", nodeId, input });
const finished = (output: JsonValue) => [{ type: "finished", output }];

describe("run events", () => {
  it("passes a direct entry through an exit without a host call", () => {
    expect(run(workflow([]), { topic: "review" }).actions()).toEqual(finished({ topic: "review" }));
  });

  it("resolves only the requested data, including transitive outputs, across all adapter kinds", () => {
    const doc = workflow([
      { id: "fetch", kind: "source", connector: "notes", operation: "get", params: { topic: "{{inputs.topic}}" } },
      {
        ...agent("draft", "Draft {{nodes.fetch.output.title}}"),
        mode: "chat",
        tools: false,
        providers: { pin: "one" },
      },
      {
        id: "discuss",
        kind: "room",
        brief: "Review {{nodes.draft.output}}",
        participants: [{ provider: "two", count: 2 }],
      },
      {
        id: "child",
        kind: "workflow",
        workflowId: "revise",
        inputs: { reply: "{{nodes.discuss.output.note}}", count: 2 },
      },
      {
        id: "save",
        kind: "sink",
        connector: "notes",
        operation: "append",
        params: {
          blocks: [{ text: "{{nodes.fetch.output.title}}: {{nodes.child.output}}" }],
          publish: true,
        },
      },
    ]);
    const r = run(doc, { topic: "books" });
    expect(r.actions()).toEqual([begin("fetch", { topic: "books" })]);
    expect(r.begin("fetch")).toEqual([]);
    expect(r.actions()).toEqual([]);
    expect(r.succeed("fetch", { title: "Ink", private: "hidden" })).toEqual([begin("draft", "Draft Ink")]);
    r.begin("draft");
    expect(r.succeed("draft", "A story")).toEqual([begin("discuss", "Review A story")]);
    r.begin("discuss");
    expect(r.succeed("discuss", { note: "shorten" })).toEqual([begin("child", { reply: "shorten", count: 2 })]);
    r.begin("child");
    expect(r.succeed("child", "Short")).toEqual([begin("save", { blocks: [{ text: "Ink: Short" }], publish: true })]);
    r.begin("save");
    expect(r.succeed("save", { id: "written" })).toEqual(finished({ id: "written" }));
  });

  it("projects fields independently for each consumer, preserving JSON types on edges", () => {
    const doc = workflow(
      [agent("read"), agent("use", "{{nodes.read.output}}"), { id: "other", kind: "output" }],
      [
        { from: "in", to: "read" },
        { from: "read", to: "use", map: { label: "meta.name" } },
        { from: "read", to: "other", map: { pages: "meta.count" } },
        { from: "use", to: "out" },
      ],
    );
    const r = run(doc);
    expect(r.succeed("read", { meta: { name: "Ink", count: 3 } })).toEqual([begin("use", '{"label":"Ink"}')]);
    expect(r.succeed("use", "done")).toEqual(finished({ other: { pages: 3 }, out: "done" }));
  });

  it("retains data with ids that are also JavaScript prototype keys", () => {
    const r = run(workflow([agent("__proto__"), agent("constructor", "{{nodes.__proto__.output}}")]));
    expect(r.succeed("__proto__", "own")).toEqual([begin("constructor", "own")]);
    expect(r.succeed("constructor", false)).toEqual(finished(false));
  });

  it("rejects premature events and treats a stop as terminal even if a result arrives later", () => {
    const r = run(workflow([agent("first"), agent("later")]));
    expect(() => r.begin("later")).toThrow("later");
    r.begin("first");
    expect(r.send({ type: "stopped", nodeId: "first", reason: "cancelled" })).toEqual([
      { type: "failed", reason: "cancelled" },
    ]);
    expect(r.state.nodes.first.status).toBe("stopped");
    expect(r.state.nodes.later.status).toBe("skipped");
    expect(r.succeed("first", "late")).toEqual([{ type: "failed", reason: "cancelled" }]);
  });
});

describe("parallel paths", () => {
  function fanOut(join: "all" | "any") {
    return workflow(
      [
        agent("left"),
        agent("right"),
        { ...agent("merge", join === "all" ? "{{nodes.left.output}}+{{nodes.right.output}}" : "merge"), join },
      ],
      [
        { from: "in", to: "left" },
        { from: "in", to: "right" },
        { from: "left", to: "merge" },
        { from: "right", to: "merge" },
        { from: "merge", to: "out" },
      ],
    );
  }

  it("fans out in parallel and waits for both inputs of an all join", () => {
    const r = run(fanOut("all"));
    expect(r.actions()).toEqual([begin("left", "left"), begin("right", "right")]);
    expect(r.begin("left")).toEqual([begin("right", "right")]);
    expect(r.begin("right")).toEqual([]);
    expect(r.succeed("right", 2)).toEqual([]);
    expect(r.succeed("left", 1)).toEqual([begin("merge", "1+2")]);
    r.begin("merge");
    expect(r.succeed("merge", 3)).toEqual(finished(3));
  });

  it("starts an any join once, while its other predecessor is still running", () => {
    const r = run(fanOut("any"));
    r.begin("left");
    r.begin("right");
    expect(r.succeed("right", 2)).toEqual([begin("merge", "merge")]);
    r.begin("merge");
    expect(r.succeed("left", 1)).toEqual([]);
    expect(r.succeed("merge", "ok")).toEqual(finished("ok"));
  });

  it("keeps the first arrival at an any exit even when its edge is listed last", () => {
    const doc = workflow(
      [agent("left"), agent("right")],
      [
        { from: "in", to: "left" },
        { from: "in", to: "right" },
        { from: "left", to: "out" },
        { from: "right", to: "out" },
      ],
    );
    doc.nodes[3].join = "any";
    const r = run(doc);
    r.begin("left");
    r.begin("right");
    expect(r.succeed("right", 2)).toEqual([]);
    expect(r.state.nodes.out).toEqual({ status: "succeeded", output: 2 });
    expect(r.succeed("left", 1)).toEqual(finished(2));
  });

  it("stops the run on an unhandled failure and never schedules a pending join", () => {
    const r = run(fanOut("all"));
    r.begin("left");
    r.begin("right");
    expect(r.fail("right", "offline")).toEqual([{ type: "failed", reason: "offline" }]);
    expect(r.state.nodes.left.status).toBe("stopped");
    expect(r.state.nodes.merge.status).toBe("skipped");
  });
});

describe("conditional paths", () => {
  const branch = workflow(
    [
      agent("judge"),
      { id: "pick", kind: "branch", on: "nodes.judge.output.verdict", cases: ["yes", "end"] },
      agent("accept", "Save {{nodes.pick.output.title}}"),
      agent("revise"),
      agent("review"),
      agent("join"),
    ],
    [
      { from: "in", to: "judge" },
      { from: "judge", to: "pick" },
      { from: "pick", port: "yes", to: "accept" },
      { from: "pick", port: "default", to: "revise" },
      { from: "revise", to: "review" },
      { from: "review", to: "join" },
      { from: "accept", to: "join" },
      { from: "join", to: "out" },
    ],
  );

  it("passes data through a selected port and skips the whole inactive path before joining", () => {
    const r = run(branch);
    expect(r.succeed("judge", { verdict: "yes", title: "Paper" })).toEqual([begin("accept", "Save Paper")]);
    expect(r.state.nodes.revise.status).toBe("skipped");
    expect(r.state.nodes.review.status).toBe("skipped");
    expect(r.succeed("accept", true)).toEqual([begin("join", "join")]);
    expect(r.succeed("join", "saved")).toEqual(finished("saved"));
  });

  it.each(["no", "end"])("uses the default port when no outgoing edge matches %s", (verdict) => {
    const r = run(branch);
    expect(r.succeed("judge", { verdict })).toEqual([begin("revise", "revise")]);
    expect(r.state.nodes.accept.status).toBe("skipped");
    expect(r.succeed("revise", "updated")).toEqual([begin("review", "review")]);
    expect(r.succeed("review", true)).toEqual([begin("join", "join")]);
    expect(r.succeed("join", null)).toEqual(finished(null));
  });

  it("finishes with null if no case or default edge delivers to an exit", () => {
    const doc = workflow([
      agent("judge"),
      { id: "pick", kind: "branch", on: "nodes.judge.output.verdict", cases: ["yes", "end"] },
      agent("join"),
    ]);
    doc.edges[2].port = "yes";
    const r = run(doc);
    expect(r.succeed("judge", { verdict: "end" })).toEqual(finished(null));
    expect(r.state.nodes.join.status).toBe("skipped");
    expect(r.state.nodes.out.status).toBe("skipped");
  });

  it("continues with null and keeps the reason on the failed step", () => {
    const r = run(workflow([{ ...agent("a"), onError: "continue" }, agent("b", "Previous: {{nodes.a.output}}")]));
    expect(r.fail("a", "offline")).toEqual([begin("b", "Previous: null")]);
    expect(r.state.nodes.a).toEqual({ status: "failed", error: "offline", output: null });
    expect(r.succeed("b", "recovered")).toEqual(finished("recovered"));
  });

  const recover = workflow(
    [{ ...agent("try"), onError: "error" }, agent("ok"), agent("recover", "Problem: {{nodes.try.output.error}}")],
    [
      { from: "in", to: "try" },
      { from: "try", to: "ok" },
      { from: "try", port: "error", to: "recover" },
      { from: "ok", to: "out" },
      { from: "recover", to: "out" },
    ],
  );

  it("routes a failure exclusively to the error port", () => {
    const r = run(recover);
    expect(r.fail("try", "lost")).toEqual([begin("recover", "Problem: lost")]);
    expect(r.state.nodes.ok.status).toBe("skipped");
    expect(r.succeed("recover", "fixed")).toEqual(finished("fixed"));
  });

  it("closes the error port on success", () => {
    const r = run(recover);
    expect(r.succeed("try", "valid")).toEqual([begin("ok", "ok")]);
    expect(r.state.nodes.recover.status).toBe("skipped");
    expect(r.succeed("ok", "done")).toEqual(finished("done"));
  });

  it("treats an unresolved dynamic template as a node failure", () => {
    const r = run(workflow([agent("a"), { ...agent("b", "{{nodes.a.output.missing}}"), onError: "stop" }]));
    expect(r.succeed("a", {})).toEqual([{ type: "failed", reason: expect.stringContaining("nodes.a.output.missing") }]);
    expect(r.state.nodes.b.status).toBe("failed");
  });
});

describe("agent JSON outputs", () => {
  const schema: JsonSchema = {
    type: "object",
    required: ["items"],
    properties: {
      items: {
        type: "array",
        items: {
          type: "object",
          required: ["tag", "score"],
          properties: { tag: { type: "string", enum: ["ok", "no"] }, score: { type: "integer" } },
        },
      },
      flags: { enum: [{ public: false, tags: [null, 3] }] },
    },
  };
  const node = { ...agent("a"), output: "json", schema } as const;

  it("accepts nested JSON, optional properties, and equivalent objects with different key order", () => {
    const r = run(workflow([node]));
    const output = { items: [{ tag: "ok", score: 1 }], flags: { tags: [null, 3], public: false } };
    expect(r.succeed("a", output)).toEqual(finished(output));
  });

  it.each<[JsonValue, string]>([
    [null, "expected object"],
    [{}, "output.items"],
    [{ items: {} }, "expected array"],
    [{ items: [{}] }, "output.items[0].tag"],
    [{ items: [{ tag: "maybe", score: 0 }] }, "outside enum"],
    [{ items: [{ tag: "no", score: 1.5 }] }, "output.items[0].score"],
    [{ items: [], flags: { public: false, tags: [3, null] } }, "output.flags"],
  ])("rejects invalid output %j", (output, message) => {
    const r = run(workflow([node]));
    r.begin("a");
    expect(r.succeed("a", output)).toEqual([{ type: "failed", reason: expect.stringContaining(message) }]);
    expect(r.state.nodes.a.status).toBe("failed");
  });

  it("sends an invalid success through the same error policy as an adapter failure", () => {
    const r = run(workflow([{ ...node, onError: "continue" }]));
    expect(r.succeed("a", "not an object")).toEqual(finished(null));
    expect(r.state.nodes.a).toMatchObject({ status: "failed", error: expect.stringContaining("expected object") });
  });
});
