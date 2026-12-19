# @openworks/workflow

A `workflow/v1` document describes a directed acyclic graph of steps in JSON.
This package provides the JSON Schema for that format and a dependency-free TypeScript reference engine that tells a host which steps to run.

## Install

```sh
npm install @openworks/workflow
```

The package exports ES modules and TypeScript declarations. The contract is the JSON document.
Before passing imported data to the engine, check its shape against the [draft 2020-12 schema](./schema/workflow-v1.schema.json).
The package exports it at `@openworks/workflow/schema/workflow-v1.schema.json`.

## Example

Save this document as `headline.json`. The agent writes a title. The last edge selects that field and renames it to `headline`.

```json
{
  "format": "workflow/v1",
  "id": "headline",
  "name": "Write a headline",
  "inputs": { "topic": { "type": "string" } },
  "nodes": [
    { "id": "in", "kind": "input" },
    {
      "id": "draft",
      "kind": "agent",
      "prompt": "Write a title about {{inputs.topic}}.",
      "providers": { "pin": "writer" },
      "output": "json",
      "schema": {
        "type": "object",
        "required": ["title"],
        "properties": { "title": { "type": "string" } }
      }
    },
    { "id": "out", "kind": "output" }
  ],
  "edges": [
    { "from": "in", "to": "draft" },
    { "from": "draft", "to": "out", "map": { "headline": "title" } }
  ]
}
```

This host supplies a fixed reply so you can run the example without a provider.

```js
import { apply, next, start, validate } from "@openworks/workflow";
import doc from "./headline.json" with { type: "json" };

const host = { providers: ["writer"], connectors: [] };
const problems = validate(doc, host);
if (problems.length) throw new Error(problems.map((p) => p.message).join("\n"));

let state = start(doc, { topic: "tides" });
const [step] = next(doc, state);
// { type: "start", nodeId: "draft", input: "Write a title about tides." }

state = apply(doc, state, { type: "started", nodeId: step.nodeId });
const output = { title: "Why tides rise and fall" };
state = apply(doc, state, { type: "succeeded", nodeId: step.nodeId, output });
console.log(next(doc, state));
// [{ type: "finished", output: { headline: "Why tides rise and fall" } }]
```

## Run API and host contract

1. `validate(doc, host)` returns an array of problems with codes, messages and, where applicable, node or edge IDs.
   An empty array means the graph, paths and declared capabilities pass validation. Supply arrays of provider and
   connector names in `host.providers` and `host.connectors`. An optional synchronous `resolveWorkflow(id, version?)`
   returns a child document or `null`/`undefined` for a missing child. It enables checks for missing targets and
   recursive calls across documents.
2. `start(doc, inputs)` returns the initial `RunState`. The host checks the supplied values against the input
   declarations. The engine uses those declarations to check paths during validation. It handles `input`, `branch`
   and `output` nodes automatically, so a run may already be finished.
3. `next(doc, state)` returns an array of actions. For each `{ type: "start", nodeId, input }`, look up the node in
   the document and run its `agent`, `room`, `source`, `sink` or `workflow` adapter with the rendered input.
   Several steps can be ready at once. An empty array means work is in progress. A single `finished` action
   carries `output`. A single `failed` action carries a `reason`, including when a run was stopped.
4. `apply(doc, state, event)` returns the new state. Report `started` with the `nodeId` when claiming work so
   `next` stops offering it. Report `succeeded` with `nodeId` and a JSON `output`, or `failed` with `nodeId` and
   an `error` string. A `stopped` event ends the entire run, even if it includes a `nodeId`. Its `reason` is optional.
   Store the returned state and call `next` again.

Run state is plain JSON. Store it anywhere and resume with the same document version and the latest state.
The engine has no clocks. The host handles scheduling, provider fallback, retries and cancellation of external work.

## Nodes

Each node has a unique string `id` and a `kind`. Optional fields shared by all nodes are `ui` (numeric `x` and `y`
coordinates), `join` and `onError`. Every node must be reachable from the input.

- `input` is the single entry. It emits the run inputs.
- `output` collects incoming values. A document needs at least one exit.
- `agent` runs a rendered `prompt`. Set `providers` to `{ "order": ["first", "second"] }` for fallback or
  `{ "pin": "first" }` to use only one provider.
  Omit `providers` for the host's default order. Optional settings are `mode` (`chat` or `agent`), `tools` (boolean),
  `output` (`text` or `json`) and `schema`.
- `room` gives a rendered `brief` to `participants` and returns the lead's final answer. Each group names a
  `provider` and a positive integer `count`. At most one person may have `role: "lead"`. Otherwise the first
  participant leads. Optional `output` is `text` or `json`.
- `source` and `sink` read and write through a named `connector` using an `operation` and optional `params` object.
  Set `connectorId` to select a specific connection.
- `workflow` calls `workflowId` with optional `inputs` and an optional string or numeric `version`.
  The host runs the child workflow and reports its result.
- `branch` reads `on` as a bare path, such as `nodes.draft.output.title`. It converts the value to a string and
  forwards the incoming data on the matching `cases` port. If no declared case has a matching edge, it uses
  `default` if present.

Input declarations and agent output schemas support `type`, `properties`, `required`, `items` and `enum`.
When an agent has a `schema`, the engine checks its reported output and treats a mismatch as a step failure.

## Edges and handoff

An edge names the sender in `from` and the receiver in `to`. Its unique `id`, `port` and `map` are optional.
Success normally delivers to every outgoing edge except `error`. A branch delivers only to its selected port.

- The default `join: "all"` waits until every incoming path has delivered or closed. Closed paths contribute
  nothing. With `join: "any"`, the first delivery wins, with edge order breaking ties. A node with no delivery is skipped.
- Without a `map`, the edge passes the whole output. A map such as `{ "title": "meta.name" }` builds an object
  from dotted paths relative to the sender's output. It preserves JSON types and changes only this receiver's
  view of the sender.
- An output or branch passes a single delivery through directly and combines multiple deliveries into an object
  keyed by sender ID. The run returns one reached exit's value, an object keyed by exit ID for several exits,
  or `null` if no exit receives data.
- A failure stops the run by default (`onError: "stop"`). `"continue"` forwards `null` (through `default` for a branch).
  `"error"` requires an outgoing `error` port and sends only that port an object with an `error` string.

### Templates

`render(template, scope)` returns a string. The scope contains `inputs` and a `nodes` object keyed by node ID,
each entry holding an `output`. Use `{{inputs.topic}}` or `{{nodes.read.output.items.0.title}}` to read a declared
input or an upstream output. Dots select fields or zero-based array indices. Strings are inserted as written.
Other values become JSON text. Substitution happens once. A missing path throws and fails the step during a run.

Only the rendered prompt, brief, connector parameters or child inputs go to the adapter. String values inside
nested objects and arrays in `params` and child `inputs` are templates too. Keys, provider names and operations
are literal. Upstream data reaches the adapter only where a template references it.

## Editing API

Each edit returns a new document. Call `validate` on the edited graph before running it.

- `addNode(doc, node)` appends a node. `updateNode(doc, node)` replaces the entire node with the same ID.
- `removeNode(doc, id)` removes a node and every edge touching it.
- `connect(doc, edge)` appends an edge. `updateEdge(doc, id, edge)` replaces it in place, preserving edge order.
  `disconnect(doc, id)` removes it. `edgeId(edge, index)` returns the explicit ID or a positional ID such as `edges[0]`.
- `moveNode(doc, id, { x, y })` sets one position.
- `layout(doc, options?)` sets each node's `ui` position by the length of its longest incoming path.
  Layers run left to right by default (`direction: "right"`). Use `layout(doc, { direction: "down" })` for
  top-to-bottom layers with siblings side by side. Both directions keep siblings in document order and
  space columns 240 units apart and rows 120 units apart.

## Hosts

Openworks and Quire are hosts for this format. A host written in Rust can validate the same JSON documents
with the schema and use the TypeScript engine as a reference for execution.

## License

[Apache-2.0](./LICENSE)
