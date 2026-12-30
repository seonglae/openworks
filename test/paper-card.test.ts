import { expect, it, vi } from "vitest";
import { writePaperCard } from "../scripts/paper-card.mts";
import type { runActor } from "../scripts/actor.mts";

const input = { title: "A title", summary: "A stored summary." };
const options = { signal: new AbortController().signal, stillWanted: async () => true };

it("asks for the argument in order and explains the selected formula with the saved context", async () => {
  const value = { problem: "  A gap  ", result: "12% fewer", solution: false, insight: "  ", visualCaption: "Loss." };
  const run = vi.fn<typeof runActor>().mockResolvedValue({
    provider: "claude",
    code: 0,
    stderr: "",
    stdout: "log\n" + JSON.stringify({ type: "result", result: JSON.stringify(value) }),
  });
  const answer = await writePaperCard(
    { ...input, formula: "x = a+b", formulaNote: "Define the cost." },
    "English",
    options,
    run,
  );
  expect(answer).toEqual({ roles: { problem: "A gap", result: "12% fewer" }, visualCaption: "Loss." });
  const [call] = run.mock.calls[0];
  expect(call).toMatchObject({ ...options, mode: "chat", skipMcp: true });
  expect(call.order).toContain("claude");
  expect(call.prompt).toMatch(/problem.*motivation.*solution.*result.*insight/s);
  for (const text of ["A stored summary.", "English", "x = a+b", "Define the cost.", "symbol", "limit", "em dash"])
    expect(call.prompt).toContain(text);
});

it("asks about the selected figure and rejects empty or invalid answers", async () => {
  const run = vi.fn<typeof runActor>();
  const result = { provider: "codex" as const, code: 0, stderr: "" };
  run.mockResolvedValueOnce({ ...result, stdout: '{"result":"Effect","extra":"Skip"}' });
  const answer = await writePaperCard({ ...input, figureCaption: "Top panel." }, "Korean", options, run);
  expect(run.mock.calls[0][0].prompt).toMatch(/Korean.*Top panel\./s);
  expect(answer.roles).toEqual({ result: "Effect" });
  for (const stdout of ["No data", "{}", '{"visualCaption":"Caption","problem":123}']) {
    run.mockResolvedValueOnce({ ...result, stdout });
    await expect(writePaperCard(input, "English", options, run)).rejects.toThrow();
  }
});
