import { describe, expect, it } from "vitest";
import { CAPTURE_TYPES, captureUrls, guessKind } from "../src/capture.ts";

describe("capture defaults", () => {
  it.each([
    "arxiv.org/abs/1706.03762v3",
    "doi.org/10.1000/123",
    "openreview.net/forum?id=abc",
    "aclanthology.org/paper",
    "proceedings.mlr.press/paper",
    "proceedings.neurips.cc/paper",
  ])("recognizes %s from any tab", (path) => {
    for (const fallback of CAPTURE_TYPES) {
      expect(guessKind(`https://${path}`, fallback)).toBe("paper");
      expect(guessKind(` http://WWW.${path} `, fallback)).toBe("paper");
    }
  });

  it("keeps the selected kind for text, ordinary links and lookalikes", () => {
    expect(guessKind("a note", "insight")).toBe("insight");
    expect(guessKind("https://example.org/p", "newsletter")).toBe("newsletter");
    expect(guessKind("https://arxiv.org.example.org/abs/123", "article")).toBe("article");
  });

  it("splits only lists of links and keeps commas that select content", () => {
    const links = ["https://example.org/?id=3,4", "http://example.org/b", "https://example.org/c"];
    expect(captureUrls(` ${links[0]},${links[1]}\n${links[2]} `)).toEqual(links);
    expect(captureUrls(`${links[0]} and a caption`)).toBeNull();
    expect(captureUrls("")).toBeNull();
  });
});
