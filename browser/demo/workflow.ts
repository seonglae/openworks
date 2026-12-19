import { layout, type WorkflowDocument } from "@openworks/workflow";

export const readingListPage = "00000000000000000000000000000001";

// The homepage draws this same document at build time.
const doc = {
  format: "workflow/v1",
  id: "paper-review",
  name: "Review a reading question",
  inputs: { title: { type: "string" }, url: { type: "string" } },
  nodes: [
    { kind: "input", id: "in" },
    {
      kind: "agent",
      id: "draft",
      prompt: "Write one question to guide a first reading of “{{inputs.title}}”.",
      providers: { order: ["codex", "claude"] as const },
    },
    {
      kind: "room",
      id: "review",
      brief:
        "Review this question for “{{inputs.title}}” and return JSON with a verdict (accept or revise) and feedback.\n{{nodes.draft.output}}",
      participants: [
        { provider: "codex", count: 2 },
        { provider: "claude", count: 1, role: "lead" },
      ] as const,
      output: "json",
    },
    { kind: "branch", id: "verdict", on: "nodes.review.output.verdict", cases: ["accept", "revise"] },
    {
      kind: "sink",
      id: "notion",
      connector: "notion",
      operation: "append",
      params: { page: readingListPage, markdown: "[{{inputs.title}}]({{inputs.url}})\n\n{{nodes.draft.output}}" },
    },
    { kind: "output", id: "out" },
  ],
  edges: [
    { from: "in", to: "draft" },
    { from: "draft", to: "review" },
    { from: "review", to: "verdict" },
    { from: "verdict", to: "notion", port: "accept" },
    { from: "verdict", to: "out", port: "revise" },
    { from: "notion", to: "out" },
  ],
} satisfies WorkflowDocument;

// Keep the literal provider names used by the demo's run fixtures.
export const paperReview = layout(doc, { direction: "down" }) as typeof doc;
