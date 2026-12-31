import { expect, it } from "vitest";
import { api } from "../_generated/api";
import { auth, connectTestNotion, withConvex } from "./harness.setup";

it("cleans the agent's writing across the summary, the card and a new score, preserving paper titles", async () => {
  const t = withConvex();
  const jobId = await t.mutation(api.jobs.create, { ...auth, type: "paper", url: "https://paper.test" });
  const title = "Results — a survey";
  const ref = { ...auth, jobId };
  await t.mutation(api.jobs.updateTitle, { ...ref, title });
  await t.mutation(api.jobs.setTldr, { ...ref, tldr: ["연구 — 3–7개"] });
  await t.mutation(api.summaries.addBatch, {
    ...ref,
    summaries: [
      {
        title,
        category: "paper",
        index: 0,
        keywords: ["read–write"],
        summary: "A test—on $a–b$.",
        url: "https://paper.test/a–b",
        priorWork: [{ citation: "Team, Conf 2025 — A test", relation: "Follow–up" }],
      },
    ],
  });
  const [row] = await t.query(api.summaries.listByJob, ref);
  expect(row).toMatchObject({
    title,
    keywords: ["read-write"],
    summary: "A test, on $a–b$.",
    url: "https://paper.test/a–b",
    priorWork: [{ citation: "Team, Conf 2025: A test", relation: "Follow-up" }],
  });
  await t.mutation(api.summaries.patchScores, {
    ...auth,
    summaryId: row._id,
    reasoning: "Basis — evidence",
    tldr: ["3–4"],
  });
  expect((await t.query(api.summaries.listByJob, ref))[0]).toMatchObject({
    reasoning: "Basis: evidence",
    tldr: ["3-4"],
  });
  expect(await t.run((ctx) => ctx.db.get(jobId))).toMatchObject({ title, tldr: ["연구: 3~7개"] });
  const article = await t.mutation(api.jobs.create, { ...auth, type: "article", url: "https://sample.test", title });
  expect((await t.run((ctx) => ctx.db.get(article)))?.title).toBe(title);
  await t.mutation(api.jobs.updateTitle, { ...auth, jobId: article, title });
  expect((await t.run((ctx) => ctx.db.get(article)))?.title).toBe("Results: a survey");
});

it("keeps the original quote, page names and placement context intact", async () => {
  const t = withConvex();
  await connectTestNotion(t);
  const jobId = await t.mutation(api.jobs.create, { ...auth, type: "newsletter", url: "https://issue.test" });
  const original = "Place — here";
  const id = await t.run((ctx) =>
    ctx.db.insert("insights", { text: original, origin: "manual", createdAt: 0, status: "new" }),
  );
  await t.mutation(api.insights.completeEnrich, {
    ...auth,
    id,
    text: original,
    interpretation: "Test — idea",
    evaluation: "1–2",
    notionContextBefore: original,
    notionContextAfter: original,
    notionPageName: original,
    notionContent: "Note — text\n— Author",
  });
  expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({
    text: original,
    interpretation: "Test: idea",
    evaluation: "1-2",
    notionContextBefore: original,
    notionContextAfter: original,
    notionPageName: original,
    notionContent: "Note: text\n— Author",
  });
  await t.mutation(api.suggestions.addBatch, {
    ...auth,
    jobId,
    suggestions: [
      {
        summaryIndex: 0,
        topic: "topic",
        pageName: original,
        pageId: "page",
        pageUrl: "",
        action: "append",
        contextBefore: original,
        contextAfter: original,
        content: "Test — result",
      },
    ],
  });
  expect((await t.query(api.suggestions.listByJob, { ...auth, jobId }))[0]).toMatchObject({
    pageName: original,
    contextBefore: original,
    contextAfter: original,
    content: "Test: result",
  });
});

it("changes only the assistant's reply and the generated vocabulary fields", async () => {
  const t = withConvex();
  const jobId = await t.mutation(api.jobs.create, { ...auth, type: "article", url: "https://example.test" });
  const message = { ...auth, jobId, content: "Example — phrase" };
  await t.mutation(api.chats.send, message);
  await t.mutation(api.chats.reply, message);
  const chats = await t.run((ctx) => ctx.db.query("chats").collect());
  expect(chats.map((c) => c.content)).toEqual([message.content, "Example: phrase"]);
  const id = await t.mutation(api.expressions.add, { ...auth, en: message.content });
  await t.mutation(api.expressions.setEnrichment, { ...auth, id, example: message.content });
  expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({ en: message.content, example: "Example: phrase" });
});
