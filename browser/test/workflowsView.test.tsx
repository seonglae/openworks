import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { layout, type WorkflowDocument } from "@openworks/workflow";
import type { SurfaceProps } from "../src/views/workflows/FlowSurface";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkflowsView } from "../src/views/WorkflowsView";

const convex = vi.hoisted(() => ({
  queries: new Map<string, unknown>(),
  fns: new Map<string, ReturnType<typeof vi.fn<(...args: unknown[]) => unknown>>>(),
  fn(name: string) {
    const fn = this.fns.get(name) ?? vi.fn<(...args: unknown[]) => unknown>();
    this.fns.set(name, fn);
    return fn;
  },
}));

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: never, args: unknown) => {
      const name = getFunctionName(ref);
      convex.fn(name)(args);
      return args === "skip" ? undefined : convex.queries.get(name);
    },
    useMutation: (ref: never) => convex.fn(getFunctionName(ref)),
  };
});

// happy-dom has no layout. Render the view's actual node and edge components
// and expose the events that React Flow normally derives from pointer geometry.
vi.mock("../src/views/workflows/FlowSurface", () => ({
  FlowSurface: ({ nodes, edges, select, move, connect, remove, editable }: SurfaceProps) => (
    <div
      onKeyDown={(event) => {
        if (event.key === "Delete" && editable) remove();
      }}
    >
      {nodes.map((node) => (
        <div key={node.id} role="group" aria-label={node.ariaLabel} onClick={() => select({ nodeId: node.id })}>
          {node.data.label}
        </div>
      ))}
      {edges.map((edge) => (
        <div key={edge.id} role="group" aria-label={edge.ariaLabel} onClick={() => select({ edgeId: edge.id })}>
          {edge.data?.label}
        </div>
      ))}
      {editable && (
        <>
          <button onClick={() => move("agent", { x: 40, y: 25 })}>Drag agent</button>
          <button onClick={() => connect("agent", "out")}>Connect output</button>
          <button onClick={() => connect("in", "room")}>Connect room</button>
          <button onClick={() => connect("room", "workflow")}>Connect workflow</button>
          <button onClick={() => connect("in", "source")}>Connect source</button>
          <button onClick={() => connect("source", "sink")}>Connect sink</button>
        </>
      )}
    </div>
  ),
}));

const doc: WorkflowDocument = {
  format: "workflow/v1",
  id: "review",
  name: "Review paper",
  inputs: { topic: { type: "string" } },
  nodes: [
    { id: "in", kind: "input" },
    { id: "draft", kind: "agent", prompt: "Draft {{inputs.topic}}", providers: { pin: "claude" } },
    { id: "out", kind: "output" },
  ],
  edges: [
    { from: "in", to: "draft" },
    { from: "draft", to: "out" },
  ],
};
const row = { slug: doc.id, name: doc.name, version: 2 };
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const group = (name: string) => screen.getByRole("group", { name });
const click = (el: Element) => act(async () => void fireEvent.click(el));
const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const savedDoc = (): WorkflowDocument =>
  JSON.parse((convex.fn("workflows:save").mock.calls.at(-1)![0] as { doc: string }).doc);

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  convex.queries.clear();
  convex.fns.clear();
  convex.queries.set("workflows:list", [row]);
  convex.queries.set("workflows:get", { ...row, doc: JSON.stringify(doc) });
  convex.queries.set("workflows:listRuns", []);
  convex.queries.set("agentSubscriptions:listAll", []);
  convex.fn("workflows:save").mockImplementation((args) => {
    const { id } = JSON.parse((args as { doc: string }).doc);
    const result = { slug: id, version: 3 };
    convex.queries.set("workflows:get", { ...result, doc: (args as { doc: string }).doc });
    return Promise.resolve(result);
  });
  convex.fn("workflows:startRun").mockResolvedValue({ runId: "run1" });
});

describe("WorkflowsView", () => {
  it("shows only attachments to the selected workflow and adds and removes subscriptions", async () => {
    const subscription = {
      _id: "sub1",
      agentId: "critic",
      eventType: "comment.posted",
      targetType: "experiment",
      scope: "project",
      scopeId: "ink",
      config: '{"instructions":"Review","workflow":"review"}',
      enabled: true,
    };
    convex.queries.set("agentSubscriptions:listAll", [
      subscription,
      { ...subscription, _id: "sub2", agentId: "other", config: '{"workflow":"review-2"}' },
      { ...subscription, _id: "sub3", agentId: "legacy", config: "review" },
    ]);
    render(<WorkflowsView />);
    expect(screen.queryByText("Attached to")).toBeNull();
    await click(button("Review paper"));
    const section = screen.getByRole("region", { name: "Attached to" });
    expect(section).toHaveTextContent("critic");
    expect(section).toHaveTextContent("project ink");
    expect(section).not.toHaveTextContent(/other|legacy/);
    await click(within(section).getByRole("button", { name: /Remove/ }));
    expect(convex.fn("agentSubscriptions:unsubscribe")).toHaveBeenCalledWith({ id: "sub1" });

    change("Event type", "entity.updated");
    change("Target type", "memo");
    change("Scope", "project");
    expect(button("Attach")).toBeDisabled();
    change("Project slug", " studio ");
    await click(button("Attach"));
    expect(convex.fn("agentSubscriptions:subscribe")).toHaveBeenCalledWith({
      agentId: "workflow:review",
      config: '{"workflow":"review"}',
      eventType: "entity.updated",
      targetType: "memo",
      scope: "project",
      scopeId: "studio",
    });

    change("Scope", "workspace");
    expect(button("Attach")).toBeDisabled();
    change("Workspace slug", " team ");
    await click(button("Attach"));
    expect(convex.fn("agentSubscriptions:subscribe")).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: "workspace", scopeId: "team", targetType: "memo" }),
    );

    change("Event type", "job.summarized");
    expect(screen.getByLabelText("Scope")).toBeDisabled();
    expect(screen.getByLabelText("Scope")).toHaveValue("global");
    expect(screen.queryByLabelText("Project slug")).toBeNull();
    expect(screen.getByLabelText("Target type")).toHaveValue("");
    expect(within(section).queryByRole("option", { name: "memo" })).toBeNull();
    change("Target type", "paper");
    await click(button("Attach"));
    expect(convex.fn("agentSubscriptions:subscribe")).toHaveBeenLastCalledWith({
      agentId: "workflow:review",
      config: '{"workflow":"review"}',
      eventType: "job.summarized",
      targetType: "paper",
      scope: "global",
    });
  });

  it("opens the workflow from the URL on first render and lets the user change selection", async () => {
    window.history.replaceState(null, "", "/?tab=workflows&workflow=review");
    render(<WorkflowsView />);
    expect(convex.fn("workflows:get")).toHaveBeenLastCalledWith({ slug: "review" });
    expect(button("Review paper")).toHaveAttribute("aria-pressed", "true");
    expect(group("agent draft")).toBeInTheDocument();

    await click(button("New workflow"));
    expect(button("Review paper")).toHaveAttribute("aria-pressed", "false");
    expect(group("agent agent")).toBeInTheDocument();
  });

  it("lists saved workflows, loads the chosen document and inspects a node", async () => {
    render(<WorkflowsView />);
    expect(convex.fn("workflows:get")).toHaveBeenLastCalledWith("skip");
    await click(button("Review paper"));
    expect(convex.fn("workflows:get")).toHaveBeenLastCalledWith({ slug: "review" });
    expect(convex.fn("workflows:listRuns")).toHaveBeenLastCalledWith({ slug: "review" });
    await click(group("agent draft"));
    expect(screen.getByLabelText("Prompt")).toHaveValue("Draft {{inputs.topic}}");
    expect(group("agent draft")).toHaveTextContent("Pinned to claude");
  });

  it("remounts the canvas to fit a different workflow with the same node count", async () => {
    render(<WorkflowsView />);
    await click(button("Review paper"));
    const input = group("input in");
    await click(button("New workflow"));
    expect(group("input in")).not.toBe(input);
  });

  it("starts with a valid graph, validates a prompt on the node and in the list, saves and runs the new workflow", async () => {
    render(<WorkflowsView />);
    await click(button("New workflow"));
    expect(
      within(group("Add node"))
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["input", "source", "agent", "room", "workflow", "branch", "sink", "output"]);
    expect(button("Save")).toBeEnabled();
    expect(button("Run")).toBeDisabled();
    expect(screen.queryByText("Attached to")).toBeNull();
    change("Name", "Summarize article");
    change("Prompt", "Read {{inputs.missing}}");
    const problem = "Invalid template path: inputs.missing";
    expect(group("agent agent")).toHaveTextContent(problem);
    expect(screen.getByRole("list", { name: "Validation problems" })).toHaveTextContent(problem);
    expect(button("Save")).toBeDisabled();
    change("Prompt", "Read {{inputs.text}}");
    change("Providers", "codex");
    await click(button("Save"));
    const saved = savedDoc();
    expect(saved).toMatchObject({
      name: "Summarize article",
      nodes: [
        { kind: "input", ui: { x: 0, y: 0 } },
        { kind: "agent", prompt: "Read {{inputs.text}}", providers: { pin: "codex" }, ui: { x: 0, y: 120 } },
        { kind: "output", ui: { x: 0, y: 240 } },
      ],
      edges: [
        { from: "in", to: "agent" },
        { from: "agent", to: "out" },
      ],
    });
    await click(button("Run"));
    change("text", "A new paper");
    await click(button("Start run"));
    expect(convex.fn("workflows:startRun")).toHaveBeenCalledWith({ slug: saved.id, inputs: { text: "A new paper" } });
    expect(convex.fn("workflows:getRun")).toHaveBeenLastCalledWith({ runId: "run1" });
  });

  it("offers connected operations by direction and saves the selected vault and templated fields", async () => {
    convex.queries.set("connectors:list", [
      { _id: "n", type: "notion", status: "connected" },
      { _id: "a", type: "obsidian", name: "Personal", status: "connected" },
      { _id: "b", type: "obsidian", name: "Work", status: "connected" },
      { _id: "c", type: "obsidian", name: "Unavailable", status: "error" },
    ]);
    render(<WorkflowsView />);
    await click(button("New workflow"));
    await click(button("Add source"));
    expect(screen.queryByRole("option", { name: "Openworks" })).toBeNull();
    change("Connector", "notion");
    expect(screen.queryByRole("option", { name: "append" })).toBeNull();
    change("Operation", "readPage");
    expect(screen.getByText("{{inputs.x}}")).toBeInTheDocument();
    expect(screen.getByText("{{nodes.id.output}}")).toBeInTheDocument();
    change("Page", "{{inputs.text}}");
    await click(button("Connect source"));
    await click(button("Add sink"));
    change("Connector", "notion");
    expect(screen.queryByRole("option", { name: "readPage" })).toBeNull();
    change("Operation", "append");
    change("Page", "destination");
    change("Operation", "createPage");
    expect(screen.queryByLabelText("Page")).toBeNull();
    expect(screen.getByLabelText("Title")).toHaveValue("");
    change("Connector", "obsidian");
    expect(screen.queryByRole("option", { name: "Unavailable" })).toBeNull();
    change("Vault", "b");
    change("Operation", "writeNote");
    change("Path", "Notes/summary.md");
    change("Markdown", "{{nodes.source.output}}");
    change("Mode", "overwrite");
    await click(button("Connect sink"));
    expect(group("sink sink")).toHaveTextContent("mode must be replace or append");
    expect(button("Save")).toBeDisabled();
    await click(group("sink sink"));
    change("Mode", "append");
    expect(button("Save")).toBeEnabled();
    await click(button("Save"));
    expect(savedDoc().nodes.slice(-2)).toMatchObject([
      { kind: "source", connector: "notion", operation: "readPage", params: { page: "{{inputs.text}}" } },
      {
        kind: "sink",
        connector: "obsidian",
        connectorId: "b",
        operation: "writeNote",
        params: { path: "Notes/summary.md", markdown: "{{nodes.source.output}}", mode: "append" },
      },
    ]);
  });

  it("offers the Openworks memo fields without external connections", async () => {
    convex.queries.set("connectors:list", [{ type: "notion", status: "checking" }]);
    render(<WorkflowsView />);
    await click(button("New workflow"));
    await click(button("Add sink"));
    expect(screen.queryByRole("option", { name: "Notion" })).toBeNull();
    change("Connector", "openworks");
    change("Operation", "memo");
    for (const name of ["Project", "Title", "Body"]) expect(screen.getByLabelText(name)).toHaveValue("");
  });

  it("edits a room roster, lead, brief and JSON output, then maps it into a workflow call", async () => {
    render(<WorkflowsView />);
    await click(button("New workflow"));
    await click(button("Add room"));
    change("Brief", "Discuss {{inputs.text}}");
    change("Output", "json");
    change("Count 1", "0");
    expect(group("room room")).toHaveTextContent("Participant count must be a positive integer");
    change("Count 1", "2");
    expect(screen.getByLabelText("Lead 1")).toBeDisabled();
    await click(button("Add participant"));
    change("Provider 2", "claude");
    await click(screen.getByLabelText("Lead 2"));
    await click(button("Add participant"));
    await click(screen.getByLabelText("Lead 3"));
    expect(screen.getByLabelText("Lead 2")).not.toBeChecked();
    await click(button("Remove participant 3"));
    await click(screen.getByLabelText("Lead 2"));
    expect(group("room room")).toHaveTextContent("codex ×2, claude ×1 (lead)");
    await click(button("Connect room"));
    await click(button("Add workflow"));
    expect(group("workflow workflow")).toHaveTextContent("Choose a workflow");
    change("Called workflow", "review");
    change("Version", "1");
    change("Workflow inputs", "{");
    await click(button("Connect workflow"));
    expect(button("Save")).toBeDisabled();
    expect(group("workflow workflow")).toHaveTextContent("Workflow inputs must be valid JSON");
    await click(group("workflow workflow"));
    expect(screen.getByLabelText("Workflow inputs")).toHaveValue("{");
    change("Workflow inputs", '{"topic":"{{nodes.room.output.title}}","extra":[true,3]}');
    expect(button("Save")).toBeEnabled();
    await click(button("Save"));
    expect(savedDoc().nodes.slice(-2)).toMatchObject([
      {
        kind: "room",
        brief: "Discuss {{inputs.text}}",
        output: "json",
        participants: [
          { provider: "codex", count: 2 },
          { provider: "claude", count: 1, role: "lead" },
        ],
      },
      {
        kind: "workflow",
        workflowId: "review",
        version: 1,
        inputs: { topic: "{{nodes.room.output.title}}", extra: [true, 3] },
      },
    ]);
  });

  it("links a room to its host and ID and follows a child run back to its parent step", async () => {
    const parent = {
      _id: "parent",
      version: 2,
      createdAt: 1000,
      status: "running",
      doc: JSON.stringify({
        ...doc,
        nodes: [
          { kind: "room", id: "discuss", brief: "Review", participants: [{ provider: "claude", count: 1 }] },
          { kind: "workflow", id: "call", workflowId: "child" },
        ],
        edges: [{ from: "discuss", to: "call" }],
      }),
      state: JSON.stringify({
        nodes: { discuss: { status: "succeeded", output: "Ink" }, call: { status: "running" } },
      }),
      steps: [
        { nodeId: "discuss", status: "done", input: "Review", roomId: "ar-1", claimedBy: "worker-a" },
        { nodeId: "call", status: "running", input: '{"topic":"Ink"}', childRunId: "child-run" },
      ],
    };
    convex.queries.set("workflows:listRuns", [parent]);
    convex.queries.set("workflows:getRun", parent);
    render(<WorkflowsView />);
    await click(button("Review paper"));
    await click(button(/running/));
    const link = screen.getByRole("link", { name: "Room ar-1" });
    expect(link).toHaveAttribute("href", "#room-ar-1");
    await click(link);
    expect(screen.getByText("AgentRoom on worker-a")).toBeInTheDocument();
    expect(screen.getByText("agentroom read ar-1")).toBeInTheDocument();
    await click(group("workflow call"));
    convex.queries.set("workflows:getRun", {
      ...parent,
      _id: "child-run",
      doc: JSON.stringify({ ...doc, id: "child", name: "Child workflow" }),
      state: JSON.stringify({ inputs: {}, nodes: {} }),
      steps: [],
    });
    await click(button("Open child run"));
    expect(convex.fn("workflows:getRun")).toHaveBeenLastCalledWith({ runId: "child-run" });
    expect(group("agent draft")).toBeInTheDocument();
    convex.queries.set("workflows:getRun", parent);
    await click(button("Back to parent run"));
    expect(convex.fn("workflows:getRun")).toHaveBeenLastCalledWith({ runId: "parent" });
    expect(button("Open child run")).toBeInTheDocument();
  });

  it("keeps invalid JSON across selection changes and reports server save errors without losing edits", async () => {
    render(<WorkflowsView />);
    await click(button("New workflow"));
    change("Output", "json");
    change("JSON schema", "{");
    expect(group("agent agent")).toHaveTextContent("JSON schema must be valid JSON");
    await click(group("output out"));
    expect(button("Save")).toBeDisabled();
    await click(group("agent agent"));
    expect(screen.getByLabelText("JSON schema")).toHaveValue("{");
    change("JSON schema", '{"type":"object"}');
    convex.fn("workflows:save").mockRejectedValueOnce(new Error("Save rejected"));
    await click(button("Save"));
    expect(screen.getByRole("alert")).toHaveTextContent("Save rejected");
    expect(button("Save")).toBeEnabled();
    expect(savedDoc().nodes[1]).toMatchObject({ schema: { type: "object" } });
  });

  it("edits provider order and parses typed inputs before starting the saved version", async () => {
    render(<WorkflowsView />);
    await click(button("New workflow"));
    change("Provider 1", "claude");
    change("Mode", "chat");
    await click(screen.getByLabelText("Tools"));
    change("Inputs", '{"text":{"type":"string"},"limit":{"type":"integer"},"review":{"type":"boolean"}}');
    await click(button("Save"));
    const saved = savedDoc();
    expect(saved.nodes[1]).toMatchObject({
      mode: "chat",
      tools: true,
      providers: { order: ["claude", "antigravity", "codex"] },
    });
    await click(button("Run"));
    change("text", "Topic");
    change("limit", "1.5");
    change("review", "true");
    await click(button("Start run"));
    expect(screen.getByRole("alert")).toHaveTextContent("limit expects integer");
    expect(convex.fn("workflows:startRun")).not.toHaveBeenCalled();
    change("limit", "2");
    await click(button("Start run"));
    expect(convex.fn("workflows:startRun")).toHaveBeenCalledWith({
      slug: saved.id,
      inputs: { text: "Topic", limit: 2, review: true },
    });
  });

  it("keeps anonymous edges in order when editing maps, branch cases and ports", async () => {
    const branching = {
      ...doc,
      nodes: [doc.nodes[0], { id: "pick", kind: "branch", on: "inputs.topic", cases: ["news"] }, doc.nodes[2]],
      edges: [
        { from: "in", to: "pick" },
        { from: "pick", to: "out", port: "news" },
      ],
    };
    convex.queries.set("workflows:get", { ...row, doc: JSON.stringify(branching) });
    render(<WorkflowsView />);
    await click(button("Review paper"));
    await click(group("branch pick"));
    change("Cases", "papers\nbooks");
    change("Join", "any");
    change("On error", "continue");
    expect(group("pick to out via news")).toHaveTextContent("No branch case for port: news");
    await click(group("pick to out via news"));
    change("Port", "books");
    await click(group("in to pick"));
    change("Map", '{"title":"missing"}');
    expect(button("Save")).toBeDisabled();
    expect(group("in to pick")).toHaveTextContent("Invalid map path: missing");
    change("Map", '{"title":"topic"}');
    await click(button("Save"));
    expect(savedDoc().nodes[1]).toMatchObject({ cases: ["papers", "books"], join: "any", onError: "continue" });
    expect(savedDoc().edges).toMatchObject([
      { from: "in", to: "pick", map: { title: "topic" } },
      { from: "pick", to: "out", port: "books" },
    ]);
  });

  it("tracks drag, delete, connect and edge validation, then arranges the saved graph downward", async () => {
    render(<WorkflowsView />);
    await click(button("New workflow"));
    await click(button("Add branch"));
    expect(group("branch branch")).toHaveTextContent("No path from an input");
    fireEvent.keyDown(group("branch branch"), { key: "Delete" });
    await click(group("agent to out"));
    fireEvent.keyDown(group("agent to out"), { key: "Delete" });
    expect(group("output out")).toHaveTextContent("No path from an input");
    await click(button("Connect output"));
    change("Port", "error");
    expect(group("agent to out via error")).toHaveTextContent("An error edge requires onError to be error");
    expect(button("Save")).toBeDisabled();
    change("Port", "");
    await click(button("Drag agent"));
    await click(button("Save"));
    const dragged = savedDoc();
    expect(dragged.nodes[1].ui).toEqual({ x: 40, y: 25 });
    expect(dragged.edges).toHaveLength(2);
    await click(button("Arrange"));
    await click(button("Save"));
    expect(savedDoc()).toEqual(layout(dragged, { direction: "down" }));
  });

  it("uses the run snapshot and queue status, shows step values, cancels and returns to the draft", async () => {
    const run = { _id: "run1", version: 1, createdAt: 1000, status: "running" };
    const earlier = { ...doc, nodes: [...doc.nodes, { id: "reviewer", kind: "agent", prompt: "Review" }] };
    convex.queries.set("workflows:listRuns", [run]);
    const details = {
      ...run,
      doc: JSON.stringify(earlier),
      state: JSON.stringify({
        inputs: { topic: "Ink" },
        nodes: {
          in: { status: "succeeded", output: { topic: "Ink" } },
          draft: { status: "succeeded", output: "A draft" },
          reviewer: { status: "running", input: "Review" },
          out: { status: "skipped" },
        },
      }),
      steps: [
        { nodeId: "draft", status: "done", input: "Draft Ink", output: "A draft" },
        { nodeId: "reviewer", status: "ready", input: "Review" },
      ],
    };
    convex.queries.set("workflows:getRun", details);
    const { rerender } = render(<WorkflowsView />);
    await click(button("Review paper"));
    await click(group("agent draft"));
    change("Prompt", "Unsaved draft");
    await click(button(/running/));
    expect(group("input in")).toHaveTextContent("done");
    expect(group("agent draft")).toHaveTextContent("done");
    expect(group("agent reviewer")).toHaveTextContent("ready");
    expect(group("output out")).toHaveTextContent("skipped");
    expect(screen.getByText("Draft Ink")).toBeInTheDocument();
    expect(screen.getByText("A draft")).toBeInTheDocument();
    expect(screen.queryByLabelText("Prompt")).toBeNull();
    const reviewer = { ...details.steps[1], status: "running" };
    convex.queries.set("workflows:getRun", { ...details, steps: [details.steps[0], reviewer] });
    rerender(<WorkflowsView />);
    expect(group("agent reviewer")).toHaveTextContent("running");
    await click(button("Cancel run"));
    expect(convex.fn("workflows:cancelRun")).toHaveBeenCalledWith({ runId: "run1" });
    convex.queries.set("workflows:getRun", {
      ...details,
      status: "stopped",
      steps: [details.steps[0], { ...reviewer, status: "cancelled" }],
    });
    rerender(<WorkflowsView />);
    expect(group("agent reviewer")).toHaveTextContent("cancelled");
    expect(screen.queryByRole("button", { name: "Cancel run" })).toBeNull();
    await click(button("Back to editor"));
    expect(screen.getByLabelText("Prompt")).toHaveValue("Unsaved draft");
  });
});
