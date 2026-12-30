import { describe, expect, it } from "vitest";
import { feedCard } from "../src/feedCard.ts";

const types = (blocks: { type: string }[] | undefined) => blocks?.map((b) => b.type);

describe("a feed card's composition", () => {
  it("ends a paper without edits at the takeaway instead of repeating the short summary", () => {
    const card = feedCard(
      {
        kind: "job",
        title: "Notes",
        subtitle: "Paper",
        jobId: "j",
        lines: ["First", "Second", "Third"],
        roles: { problem: "What", motivation: "Why", solution: "How", result: "Measured", insight: "Keep" },
        formula: "p = q",
        formulaNote: "The values agree.",
        visualCaption: "Equal probabilities.",
      },
      "en",
    )!;
    expect(types(card)).toEqual(["header", "formula", "roles", "actions"]);
    expect(card[1]).toMatchObject({ tex: "p = q", note: "The values agree.", caption: "Equal probabilities." });
    expect(card[2]).toMatchObject({
      items: ["Problem", "Motivation", "Method", "Result", "Takeaway"].map((label) => ({ label })),
    });
  });

  it("keeps a one-line summary beside edits until the paper has roles", () => {
    const item = { kind: "job", title: "Notes", subtitle: "Paper", jobId: "j", notion: 1, lines: ["First"] };
    expect(feedCard(item, "en")![1]).toMatchObject({ type: "text", text: "First" });
    expect(feedCard({ ...item, roles: { solution: "  " } }, "en")![1]).toMatchObject({ type: "text", text: "First" });
  });

  it("gives an insight its interpretation just once even without a placement", () => {
    const item = { kind: "insight", title: "Quote", insightId: "i", lines: ["Quote", "Meaning"] };
    expect(types(feedCard(item, "en"))).toEqual(["header", "quote", "actions"]);
    expect(feedCard({ ...item, lines: ["Quote and the rest"] }, "en")![1]).toMatchObject({
      text: "Quote and the rest",
    });
  });

  it("lays a paper out as its figure, its argument in role order ending on the takeaway, one edit and the rest behind Open", () => {
    const card = feedCard(
      {
        kind: "job",
        title: "A paper",
        subtitle: "Paper",
        jobId: "j1",
        notion: 3,
        figure: { url: "https://x/fig.png", width: 1600, height: 900, caption: "arXiv caption" },
        image: "https://x/source.png",
        visualCaption: "what the figure shows",
        roles: {
          insight: "so this",
          problem: "it breaks",
          result: "it works",
          observation: "mostly",
          solution: "do that",
        },
      },
      "ko",
    );
    expect(types(card)).toEqual(["header", "figure", "roles", "diffs", "actions"]);
    expect(card![1]).toMatchObject({ caption: "what the figure shows", minRatio: 0.6 });
    const roles = card!.find((b) => b.type === "roles");
    expect(roles).toMatchObject({
      items: [
        { label: "문제", text: "it breaks", lines: 12 },
        { label: "방법", text: "do that" },
        { label: "결과", text: "it works mostly", lines: 12 },
        { label: "통찰", text: "so this", color: "#E0457B" },
      ],
    });
    expect(card!.find((b) => b.type === "diffs")).toEqual({
      type: "diffs",
      label: "수정 제안 3건",
      show: 1,
      total: 3,
      maxLines: 4,
      more: "나머지 2건은 열어서 보기",
    });
    expect(card!.at(-1)).toMatchObject({ items: [{ kind: "open" }, { kind: "archive" }] });
  });

  it("links an item to its original when it has one", () => {
    const card = feedCard(
      {
        kind: "job",
        title: "An article",
        subtitle: "Article",
        jobId: "j3",
        inputSource: { url: "https://a.example/post" },
      },
      "ko",
    );
    expect(card!.at(-1)).toMatchObject({
      items: [{ kind: "open" }, { kind: "source", label: "원문", url: "https://a.example/post" }, { kind: "archive" }],
    });
  });

  it("gives an insight its interpretation as a quote, its one placement and a dismiss, in English when asked", () => {
    const card = feedCard(
      {
        kind: "insight",
        title: "주는 것에 만족할 줄 아는 사람",
        lines: ["주는 것에 만족할 줄 아는 사람", "Someone content to give"],
        insightId: "i1",
        place: { pageName: "Aphorism", content: "> 주는 것" },
      },
      "en",
    );
    expect(types(card)).toEqual(["header", "quote", "diffs", "actions"]);
    expect(card![2]).toMatchObject({ label: "1 edit", show: 1, total: 1 });
    expect(card![2]).not.toHaveProperty("more");
    expect(card!.at(-1)).toEqual({ type: "actions", items: [{ kind: "dismiss", label: "Dismiss", icon: "xmark" }] });
  });

  it("keeps a screenshot at full size and an article's summary beside its edits", () => {
    const base = {
      kind: "job",
      title: "An article",
      subtitle: "Article",
      jobId: "j2",
      image: "https://x/s.png",
      lines: ["a", "b"],
    };
    const full = feedCard({ ...base, notion: 0 }, "en");
    const compact = feedCard({ ...base, notion: 2 }, "en");
    expect(types(full)).toEqual(["header", "image", "text", "text", "actions"]);
    expect(full?.find((b) => b.type === "image")).toMatchObject({ height: 280 });
    expect(types(compact)).toEqual(["header", "image", "text", "text", "diffs", "actions"]);
    expect(compact?.find((b) => b.type === "image")).toMatchObject({ height: 280 });

    expect(types(feedCard(base, "en", 0))).not.toContain("image");
    expect(types(feedCard({ ...base, notion: 2 }, "en", 0))).not.toContain("image");
  });

  it("makes no card for what is not a job or an insight", () => {
    expect(feedCard({ kind: "video", title: "A short" }, "ko")).toBeUndefined();
  });
});

describe("story cards", () => {
  const issue = {
    kind: "job",
    jobId: "issue",
    subtitle: "Newsletter",
    title: "Morning",
    notion: 3,
    lines: ["Research: Study", "Industry: Deal", "과학: Flight"],
    insight: "Fewer failures.",
  };
  const figure = { url: "https://journal.test/chart" };

  it.each([
    ["ko", ["연구", "산업", "과학", "통찰"]],
    ["en", ["Research", "Industry", "Science", "Takeaway"]],
  ] as const)("uses the %s labels once and keeps an edit next to the picture", (lang, labels) => {
    const blocks = feedCard({ ...issue, figure }, lang)!;
    expect(types(blocks)).toEqual(["header", "figure", "roles", "diffs", "actions"]);
    const roles = blocks.find((b) => b.type === "roles")!.items;
    expect(roles.map((r) => r.label)).toEqual(labels);
    expect(roles.map((r) => r.text)).toEqual(["Study", "Deal", "Flight", "Fewer failures."]);
    expect(new Set(roles.map((r) => r.color)).size).toBe(4);
    expect(blocks[3]).toMatchObject({ show: 1, total: 3 });
    expect(feedCard(issue, lang)!.find((b) => b.type === "diffs")).toMatchObject({ show: 2 });
  });

  it.each([
    "없음",
    "이번 호에는 해당 항목이 없습니다.",
    "이번 호에는 새 연구 소식이 포함되지 않았습니다.",
    "Nothing of note this issue.",
    "There were no notable research items in this issue.",
  ])("omits an empty section (%s) without shifting the rest", (empty) => {
    const card = feedCard(
      { ...issue, lines: [empty, "Nothing beats a 5 GB model.", "새 실험에서 부작용은 없었다."], insight: " " },
      "en",
    )!;
    expect(card[1]).toMatchObject({
      items: [
        { label: "Industry", text: "Nothing beats a 5 GB model." },
        { label: "Science", text: "새 실험에서 부작용은 없었다." },
      ],
    });
    expect(types(feedCard({ ...issue, lines: [empty, "", ""], insight: "", notion: 0 }, "en"))).toEqual([
      "header",
      "actions",
    ]);
  });

  it("skips placeholder punctuation and bilingual empty sections", () => {
    const lines = ["...", "이번 호에는 industry 소식이 없습니다.", "Science는 없음"];
    expect(types(feedCard({ ...issue, notion: 0, insight: "", lines }, "en"))).toEqual(["header", "actions"]);
  });

  it("keeps a finding alongside an absence", () => {
    const line = "새 성과가 2건 있으며, 그 외 연구 소식이 없습니다.";
    expect(feedCard({ ...issue, lines: [line] }, "ko")![1]).toMatchObject({
      items: [{ text: line }, { label: "통찰" }],
    });
  });

  it.each([0, 2])(
    "labels three illustrated claims and keeps text first for a plain article with %i edits",
    (notion) => {
      const article = { ...issue, subtitle: "Article", notion, lines: ["Main", "Proof", "Impact"] };
      const plain = feedCard(article, "en")!;
      expect(types(plain)?.slice(0, 5)).toEqual(["header", "text", "text", "text", "roles"]);
      expect(plain[4]).toMatchObject({ items: [{ label: "Takeaway", text: article.insight }] });
      const shown = feedCard({ ...article, figure }, "en")!;
      expect(shown[2]).toMatchObject({
        items: [{ label: "Claim" }, { label: "Evidence" }, { label: "So what" }, { label: "Takeaway" }],
      });
      expect(types(shown)).not.toContain("text");
      expect(feedCard({ ...article, figure, lines: ["Legacy"] }, "ko")![2]).toMatchObject({
        type: "text",
        text: "Legacy",
      });
    },
  );

  it("shares the remaining rows fairly and leaves short cards unrestricted", () => {
    const long = "실험 결과를 기록했다. ".repeat(28);
    const limits = (lines: string[], caption = "") =>
      feedCard({ ...issue, insight: "", figure: { ...figure, caption }, lines }, "ko")!
        .find((b) => b.type === "roles")!
        .items.map((r) => r.lines);
    expect(limits(issue.lines)).toEqual([12, 12, 12]);
    const crowded = [long, long, long];
    const [n, ...others] = limits(crowded);
    expect(n).toBeGreaterThan(2);
    expect(n).toBeLessThan(6);
    expect(others).toEqual([n, n]);
    expect(limits(crowded, "설명 ".repeat(40))[0]).toBeLessThan(n);
    expect(limits([long, "Small", "Short"])[0]).toBeGreaterThan(n);
  });
});
