import { expect, it, vi } from "vitest";
import type { runActor } from "../scripts/actor.mts";
import { writeTopicName } from "../scripts/topic-name.mts";

const topic = {
  kind: "paper" as const,
  label: "Plants",
  titles: ["Rainfall", "Water use", "Tree cover"],
  taken: ["Tree growth"],
};
const controls = { signal: new AbortController().signal, stillWanted: async () => true };

it("names a topic from its titles in the output language and reads both CLI answer formats", async () => {
  const run = vi.fn<typeof runActor>();
  for (const provider of ["claude", "codex"] as const) {
    const heading = '"Plant water use."';
    const stdout = "notice\n" + (provider === "claude" ? JSON.stringify({ result: heading }) : heading);
    run.mockResolvedValueOnce({ stdout, provider, code: 0, stderr: "" });
    expect(await writeTopicName(topic, "Korean", controls, run)).toEqual({ label: "Plant water use" });
    const [call] = run.mock.calls.at(-1)!;
    expect(call).toMatchObject({ ...controls, mode: "chat", skipMcp: true, timeoutMs: 90_000 });
    expect(call.order).toContain("claude");
    for (const part of ["Korean", "paper", "em dash", topic.label, ...topic.titles, ...topic.taken])
      expect(call.prompt).toContain(part);
  }
});

it("keeps empty, duplicate or overlong answers off topic cards", async () => {
  for (const stdout of ["", "Tree growth", "a".repeat(61), "too many words ".repeat(3)]) {
    const run = vi.fn<typeof runActor>().mockResolvedValue({ provider: "codex", stdout, code: 0, stderr: "" });
    await expect(writeTopicName(topic, "English", controls, run)).rejects.toThrow("Invalid topic heading");
  }
});
