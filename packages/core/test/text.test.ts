import { describe, expect, it } from "vitest";
import {
  paperFormula,
  plainDashes,
  shorten,
  stripTrackingFromText,
  stripTrackingParams,
  truncateSafe,
} from "../src/text.ts";

const EMOJI = "\u{1F916}"; // U+1F916, one code point, two UTF-16 code units

describe("the equation on a paper card", () => {
  it.each([
    ["\\[", "\\]"],
    ["$$", "$$"],
  ])("prefers the first display in %s over inline math", (left, right) => {
    const display = left + "\n  y = mx + b\n" + right;
    expect(paperFormula("Ignore `$$sample$$` and $x = a + b$.\n" + display + "\n$$z = a$$")).toEqual({
      tex: "y = mx + b",
    });
  });

  it.each([
    ["\\(", "\\)"],
    ["$", "$"],
  ])("keeps the longest inline expression and its sentence for %s", (left, right) => {
    const tex = "f(x) = \\frac{x}{2.5}";
    const sentence = "We scale by " + left + tex + right + ".";
    expect(paperFormula("Earlier $y = 4x$. **" + sentence.slice(0, -1) + "**. Later.")).toEqual({
      tex,
      note: sentence,
    });
  });

  it("skips bare variables, prices, code and incomplete expressions", () => {
    expect(paperFormula("The $\\lambda$ parameter costs $5 or $10.\n```\n$$a = b$$\n```\n\\[x=y")).toBeUndefined();
  });
});

describe("stripTrackingParams", () => {
  it("matches whole names, including encoded, mixed-case and repeated trackers", () => {
    const trackers = [
      "UTM_campaign",
      "%75tm_source",
      "gclid",
      "fbclid",
      "mc_cid",
      "mc_eid",
      "ck_subscriber_id",
      "igshid",
      "igsh",
      "ref",
      "REF",
      "source",
      "r",
      "s",
    ];
    const query = trackers.map((key) => `${key}=value`).join("&");
    expect(stripTrackingParams(`https://example.org/post?${query}#part`)).toBe("https://example.org/post#part");
    expect(stripTrackingParams(`https://example.org/post?${query}&referrer=a&sort=desc`)).toBe(
      "https://example.org/post?referrer=a&sort=desc",
    );
  });

  it("keeps query bytes, duplicate selectors and the entire fragment", () => {
    const url = "https://example.org/watch?v=1&q=a%20b+c&id=a%2Fb&gclid=x&id=2&token=a=b&%zz#p?utm_id=1";
    expect(stripTrackingParams(url)).toBe(url.replace("&gclid=x", ""));
    expect(stripTrackingParams("https://example.org/#view?utm_source=x")).toBe(
      "https://example.org/#view?utm_source=x",
    );
    expect(stripTrackingParams("https://arxiv.org/abs/1706.03762v4?utm_medium=chat")).toBe(
      "https://arxiv.org/abs/1706.03762v4",
    );
  });

  it("leaves site searches and tab filters usable", () => {
    expect(stripTrackingParams("https://example.org/?s=plants&fbclid=x")).toBe("https://example.org/?s=plants");
    const tab = "https://example.org/?tab=newsletter&source=weekly";
    expect(stripTrackingParams(`${tab}&igshid=x`)).toBe(tab);
  });

  it("cleans links inside prose without consuming punctuation or paragraph breaks", () => {
    expect(
      stripTrackingFromText("Read (https://example.org/p?utm_medium=x).\n\nSee https://example.org/q?q=a&r=b!"),
    ).toBe("Read (https://example.org/p).\n\nSee https://example.org/q?q=a!");
  });
});

// A lone surrogate survives a round trip through a JS string but cannot be
// encoded as UTF-8, which is exactly how this reached production: the value
// looked fine in the handler and only blew up in the response serializer.
const hasLoneSurrogate = (s: string) => {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true;
    }
  }
  return false;
};

describe("truncateSafe", () => {
  it("returns the input untouched when it already fits", () => {
    expect(truncateSafe("abc", 10)).toBe("abc");
    expect(truncateSafe("abc", 3)).toBe("abc");
  });

  it("cuts plain text at exactly the limit", () => {
    expect(truncateSafe("abcdef", 3)).toBe("abc");
  });

  it("drops the dangling half when the cut splits a surrogate pair", () => {
    // "ab" + emoji: cutting at 3 lands between the emoji's two code units.
    const out = truncateSafe(`ab${EMOJI}`, 3);
    expect(out).toBe("ab");
    expect(hasLoneSurrogate(out)).toBe(false);
  });

  it("keeps a surrogate pair that fits whole", () => {
    const out = truncateSafe(`ab${EMOJI}cd`, 4);
    expect(out).toBe(`ab${EMOJI}`);
    expect(hasLoneSurrogate(out)).toBe(false);
  });

  it("never emits a lone surrogate at any cut position", () => {
    const s = `TLDR ${EMOJI} OpenAI ${EMOJI}${EMOJI} price cuts ${EMOJI}`;
    for (let n = 0; n <= s.length + 2; n++) {
      const out = truncateSafe(s, n);
      expect(hasLoneSurrogate(out), `cut at ${n} produced a lone surrogate`).toBe(false);
      expect(JSON.parse(JSON.stringify(out))).toBe(out);
      expect(new TextDecoder().decode(new TextEncoder().encode(out))).toBe(out);
    }
  });

  it("treats a non-positive limit as empty", () => {
    expect(truncateSafe("abc", 0)).toBe("");
    expect(truncateSafe("abc", -1)).toBe("");
  });
});

describe("agent prose", () => {
  it.each([
    ["It rose 1.5–3%, from $4–$7.", "It rose 1.5-3%, from $4-$7."],
    ["성능이 10 – 15%p 올랐다 — 비용은 같다.", "성능이 10~15%p 올랐다, 비용은 같다."],
    ["A read–write cycle—twice per sample.", "A read-write cycle, twice per sample."],
    ["- **Peak** — at noon", "- **Peak**: at noon"],
    ["Lee, ACL 2024 — Results", "Lee, ACL 2024: Results"],
    ["The first peak was late. Then it fell — very slowly.", "The first peak was late. Then it fell, very slowly."],
  ])("cleans %s", (value, expected) => expect(plainDashes(value)).toBe(expected));

  it("leaves code, formulas, links and attribution alone in mixed prose", () => {
    const literals = [
      "$a — b$",
      "$$a\n– b$$",
      "\\(x–y\\)",
      "\\[x—y\\]",
      "`a — b`",
      "```js\nx — y\n```",
      "[link](https://example.test/a–b)",
      "> — Someone",
      "  — A writer",
    ].join("\n");
    expect(plainDashes(literals + "\nCost — lower")).toBe(literals + "\nCost: lower");
  });
});

it("shortens captions at sentences and words, keeping whole formulas and characters", () => {
  expect(shorten("Two peaks. The third is barely visible.", 20)).toBe("Two peaks.");
  expect(shorten("With $x + y = z$ and more", 13)).toBe("With…");
  expect(shorten("A $x + y$, a diagram", 10)).toBe("A $x + y$…");
  expect(shorten("A result for $x. y$ and more", 22)).toBe("A result for $x. y$…");
  expect(shorten("abcdefgh🤖xyz", 10)).toBe("abcdefgh…");
});
