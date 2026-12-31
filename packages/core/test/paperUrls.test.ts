import { describe, expect, it } from "vitest";
import {
  choosePaperUrl,
  cleanPaperUrl,
  matchingPaper,
  normalizePaperTitle,
  openAlexWorkId,
  paperArxivUrl,
  paperTitleQueries,
  paperTitleQuery,
  paperTitlesMatch,
  parseArxivFeed,
} from "../src/index.ts";

describe("paper titles", () => {
  it("keeps letters and numbers across scripts while folding accents, spacing and punctuation", () => {
    expect(normalizePaperTitle(" Étude\n#２ (模型) ")).toBe("etude2模型");
    expect(paperTitlesMatch("Café noir", "CAFE\u0301-NOIR")).toBe(true);
    expect(paperTitlesMatch("模型", "模型")).toBe(true);
    expect(paperTitlesMatch("模型", "研究")).toBe(false);
    expect(paperTitlesMatch("?", "...")).toBe(false);
  });

  it("compares and searches the text inside publisher markup", () => {
    const marked = '<i lang="en">SHELX</i>&nbsp;&amp; CO<sub>2</sub> &ndash; An &#xE9;tude';
    expect(normalizePaperTitle(marked)).toBe("shelxco2anetude");
    expect(paperTitleQueries(marked)).toEqual(["SHELX CO2 An étude", "SHELX CO2"]);
    expect(paperTitlesMatch("SHELX & CO₂", marked)).toBe(true);
    expect(paperTitlesMatch("SHELX & CO₂: Other work", marked)).toBe(false);
    expect(paperTitlesMatch("CO2", "CO&lt;sub&gt;2&lt;/sub&gt;")).toBe(true);
    expect(paperTitleQueries("<i>&nbsp;</i>")).toEqual([]);
    expect(normalizePaperTitle("a &lt; b &gt; c")).toBe("abc");
  });

  it("keeps the subtitle in the search and allows an omitted subtitle on either side", () => {
    const title = 'Waves, "Tides" & Coasts: A survey';
    expect(paperTitleQuery(title)).toBe("Waves Tides Coasts A survey");
    const main = "waves tides coasts";
    for (const suffix of [": Results", " - Results", " \u2013 Tests", " \u2014 Overview", "：Results"]) {
      expect(paperTitlesMatch(main, main + suffix)).toBe(true);
      expect(paperTitlesMatch(main + suffix, main)).toBe(true);
      expect(paperTitlesMatch(title, main + suffix)).toBe(false);
    }
    expect(paperTitlesMatch(main, "Waves tides coasts in spring")).toBe(false);
    expect(paperTitlesMatch("Sea-Level Trends", "Sea: Other trends")).toBe(false);
    expect(paperTitlesMatch("Weather Models for Coastal Cities", "Weather Model for Coastal Cities")).toBe(false);
  });

  it("prefers the complete title to a missing subtitle and rejects conflicting subtitles", () => {
    const series = { title: "Growth: seedlings" };
    const short = { title: "Growth" };
    const exact = { title: null, display_name: "GROWTH: Trees" };
    expect(matchingPaper("Growth: Trees", [series, short, exact])).toBe(exact);
    expect(matchingPaper("Growth: Trees", [series, short])).toBe(short);
    expect(matchingPaper("Growth: Trees", [series])).toBeNull();
    expect(matchingPaper("Growth: Trees", [{ title: "Growth rates" }])).toBeNull();
  });

  it("uses source rank only between equally strong title matches", () => {
    const exact = { title: "Growth: Trees", rank: 2 };
    const better = { ...exact, rank: 1 };
    const short = { title: "Growth", rank: 0 };
    const rank = (paper: typeof exact) => paper.rank;
    expect(matchingPaper(exact.title, [short, exact, better], rank)).toBe(better);
    expect(matchingPaper(exact.title, [{ ...short, rank: 1 }, short], rank)).toBe(short);
  });
});

describe("paper sources", () => {
  it("accepts only work identifiers from OpenAlex", () => {
    expect(openAlexWorkId("w42")).toBe("W42");
    expect(openAlexWorkId("https://openalex.org/W42")).toBe("W42");
    for (const id of ["https://catalog.example/W42", "A42", "W42?x", "W42/more", ""]) {
      expect(openAlexWorkId(id)).toBeNull();
    }
  });

  it("keeps meaningful query fields and fragments, including in encoded links", () => {
    expect(cleanPaperUrl(" https://press.example/p?%75tm_medium=x&amp;id=a%2Fb&amp;msclkid=x&ref=y#p3 ")).toBe(
      "https://press.example/p?id=a%2Fb#p3",
    );
    for (const bad of ["/paper", "javascript:void(0)", "https://a:b@press.example/p", "http://", "https://x y/p"]) {
      expect(cleanPaperUrl(bad)).toBeNull();
    }
  });

  it("recognizes versioned and legacy arXiv records only on known hosts", () => {
    for (const source of [
      "http://export.arxiv.org/pdf/2411.01234v2.pdf?ref=a",
      "https://alphaxiv.org/html/2411.01234v2#figure",
      "https://doi.org/10.48550/arXiv.2411.01234v2",
    ]) {
      expect(paperArxivUrl(source)).toBe("https://arxiv.org/abs/2411.01234v2");
    }
    expect(paperArxivUrl("https://arxiv.org/pdf/math.AG/0211001v3.pdf")).toBe(
      "https://arxiv.org/abs/math.AG/0211001v3",
    );
    expect(paperArxivUrl("https://arxiv.org.example/abs/2411.01234")).toBeNull();
    expect(paperArxivUrl("https://mirror.example/arxiv.org/abs/2411.01234")).toBeNull();
  });

  it("prefers an arXiv abstract anywhere in the record, then an open page, then a DOI", () => {
    const work = {
      doi: "http://dx.doi.org/10.5678/a?ref=api",
      primary_location: { is_oa: false, landing_page_url: "https://press.example/closed" },
    };
    const open = { ...work, best_oa_location: { landing_page_url: "https://repo.example/text.pdf?v=2&utm_id=3" } };
    const pdf = "http://arxiv.org/pdf/2404.1234.pdf";
    const abs = "https://arxiv.org/abs/2404.1234";
    expect(choosePaperUrl({ ...open, locations: [{ pdf_url: pdf }] })).toBe(abs);
    expect(choosePaperUrl({ ...open, open_access: { oa_url: pdf } })).toBe(abs);
    expect(choosePaperUrl(open, pdf)).toBe(abs);
    expect(choosePaperUrl(open)).toBe("https://repo.example/text.pdf?v=2");
    expect(choosePaperUrl(work)).toBe("https://doi.org/10.5678/a");
    expect(choosePaperUrl({ locations: [{ landing_page_url: work.doi }] })).toBe("https://doi.org/10.5678/a");
    expect(choosePaperUrl({ doi: "10.5678/a" })).toBe("https://doi.org/10.5678/a");
    expect(choosePaperUrl({ primary_location: work.primary_location, doi: "https://press.example/b" })).toBeNull();
    expect(choosePaperUrl(null)).toBeNull();
  });
});

describe("arXiv search results", () => {
  it("reads each entry's ID and title, including entities, wrapped text and CDATA", () => {
    const xml = `<feed xmlns="http://www.w3.org/2005/Atom"><title>Search</title>
      <entry><id>http://arxiv.org/abs/2312.10001v2</id><title type="text">Snow
        &amp; Ice &#x2161;</title></entry>
      <entry><title><![CDATA[Air & Sea]]></title><id>http://arxiv.org/abs/astro-ph/0201234</id></entry>
      </feed>`;
    expect(parseArxivFeed(xml)).toEqual([
      { title: "Snow & Ice Ⅱ", url: "https://arxiv.org/abs/2312.10001v2" },
      { title: "Air & Sea", url: "https://arxiv.org/abs/astro-ph/0201234" },
    ]);
    expect(parseArxivFeed("<feed></feed>")).toEqual([]);
  });

  it("distinguishes an error page or an Atom error from no results", () => {
    expect(() => parseArxivFeed("<html>Busy</html>")).toThrow(/arXiv/);
    expect(() => parseArxivFeed("<feed><entry><id>http://arxiv.org/api/errors#query</id></entry></feed>")).toThrow(
      /arXiv/,
    );
  });
});
