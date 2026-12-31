import { expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { runActor } from "../scripts/actor.mts";
import { insightPlacement, writeNotionEdits } from "../scripts/notion-push.mts";

const output = {
  language: "ja",
  rootPageId: "root",
  databaseId: "db",
  excludePages: [{ id: "Page-1", name: "Private" }],
};
const source = { index: 7, title: "A paper", url: "https://example.org/a", summary: "Results at 5%." };
const controls = { signal: new AbortController().signal, stillWanted: async () => true };
const commands = { run: "convex run", key: ',"serviceKey":"$OPENWORKS_SERVICE_KEY"' };
const response = (value: unknown) =>
  vi.fn<typeof runActor>().mockResolvedValue({
    stdout: JSON.stringify(value),
    stderr: "",
    code: 0,
    provider: "claude",
  });
const task = { type: "paper" as const, output, items: [source], tldr: ["Short version"] };
const candidate = {
  pageId: "paper-2",
  pageName: "Results",
  content: "Read https://alphaxiv.org/pdf/2401.01234",
  contextBefore: "## Here",
  contextAfter: "Next",
};

it("keeps filing and standalone insights in separate queues outside the reading run", () => {
  const worker = readFileSync("scripts/worker.mts", "utf8");
  expect(worker).not.toMatch(/skip Notion suggestions|suggestions:addBatch|notion-fetch/);
  expect(worker).toMatch(/query: "notionPush:queue".*run: pollPaperNotion/);
  expect(worker).toMatch(/query: "insights:listHarvestable".*run: pollInsightHarvest/);
});

it("uses the connected workspace and language, including the title and a single supported claim", async () => {
  const run = response({ suggestions: [candidate, { ...candidate, pageId: "page1" }] });
  const result = await writeNotionEdits(task, commands, controls, run);
  expect(result.suggestions).toMatchObject([
    { ...candidate, summaryIndex: 7, content: "Read https://arxiv.org/abs/2401.01234", action: "insert" },
  ]);
  const [call] = run.mock.calls[0];
  expect(call).toMatchObject({ ...controls, mode: "agent", skipMcp: true });
  expect(call.order).toContain("claude");
  for (const text of [
    "root",
    "Private",
    "Page-1",
    "Japanese",
    "A paper",
    "Short version",
    "Results at 5%",
    "convex run notion:searchPages",
    "convex run notion:fetchPageAsMarkdown",
    "$OPENWORKS_SERVICE_KEY",
    "contextBefore",
    "contextAfter",
    "formula",
    "divider",
    "at most one",
    "em dash",
  ])
    expect(call.prompt).toContain(text);
  expect(call.prompt).not.toContain("suggestions:addBatch");
  expect(call.prompt).toMatch(/notion:searchPages.*"forSuggestion":true/);
});

it("counts distinct eligible pages and keeps the configured language independent of the summary", async () => {
  const run = response({
    suggestions: [
      { ...candidate, pageId: "page1" },
      candidate,
      { ...candidate, pageId: "PAPER2" },
      { ...candidate, pageId: "paper3" },
    ],
  });
  const { suggestions } = await writeNotionEdits(
    { ...task, output: { excludePages: output.excludePages } },
    commands,
    controls,
    run,
  );
  expect(suggestions.map((s) => s.pageId)).toEqual(["paper-2", "paper3"]);
  expect(run.mock.calls[0][0].prompt).toContain("in English");
});

it("restricts new pages to the configured vocabulary database and asks for a workspace title check", async () => {
  const run = response({ suggestions: [{ ...candidate, topic: "Look up", action: "create", pageId: "DB" }] });
  const article = { ...task, type: "article" as const };
  const { suggestions } = await writeNotionEdits(article, commands, controls, run);
  expect(suggestions[0]).toMatchObject({ action: "create", pageId: "DB", topic: "Look up" });
  expect(run.mock.calls[0][0].prompt).toMatch(/whole workspace.*title/);
  expect(run.mock.calls[0][0].prompt).toContain("vocabulary database");
  for (const type of ["paper", "article"] as const) {
    const noDb = await writeNotionEdits(
      { ...task, type, output: { ...output, databaseId: undefined } },
      commands,
      controls,
      run,
    );
    expect(noDb.suggestions).toHaveLength(0);
    expect(run.mock.calls.at(-1)![0].prompt).not.toContain("vocabulary database");
  }
});

it("preserves the actual story indices and treats an incomplete response as a failure", async () => {
  const issue = { ...task, type: "newsletter" as const, items: [source, { ...source, index: 10 }] };
  const none = [{ summaryIndex: 10, reason: "No relevant page" }];
  const suggestion = { ...candidate, content: "Story", summaryIndex: 7 };
  const result = await writeNotionEdits(issue, commands, controls, response({ suggestions: [suggestion], none }));
  expect(result).toMatchObject({ suggestions: [suggestion], none });
  for (const bad of [
    null,
    {},
    { suggestions: [] },
    { suggestions: [suggestion] },
    { suggestions: [{ ...suggestion, summaryIndex: 3 }], none },
  ]) {
    await expect(writeNotionEdits(issue, commands, controls, response(bad))).rejects.toThrow();
  }
});

it("adds placement instructions to insight enrichment only with a connection", () => {
  expect(insightPlacement(null, commands, "local")).toBe("");
  const prompt = insightPlacement(output, commands, "local");
  expect(prompt).toContain("Private");
  expect(prompt).toContain("root");
  expect(prompt).not.toContain("local");
  expect(insightPlacement({}, commands, "local")).toContain("local");
});

it("skips out-of-root and excluded hits without abandoning other newsletter stories or a quote", async () => {
  const issue = { ...task, type: "newsletter" as const, items: [source, { ...source, index: 8 }] };
  const none = [{ summaryIndex: 7, reason: "No allowed page" }];
  const run = response({ suggestions: [{ ...candidate, summaryIndex: 8 }], none });
  const result = await writeNotionEdits(issue, commands, controls, run);
  for (const prompt of [run.mock.calls[0][0].prompt, insightPlacement(output, commands)]) {
    expect(prompt).toMatch(/outside the Notion root.*excluded.*skip.*next/i);
  }
  expect(run.mock.calls[0][0].prompt).toMatch(/no allowed page.*none/i);
  expect(result).toMatchObject({ suggestions: [{ summaryIndex: 8 }], none });
});
