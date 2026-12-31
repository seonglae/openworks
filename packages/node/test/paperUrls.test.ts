import { afterEach, describe, expect, it, vi } from "vitest";
import { resolvePaperUrl } from "../src/index.ts";

const title = "River Deltas: A Global Survey";
const work = {
  title,
  id: "https://openalex.org/W73",
  primary_location: { is_oa: true, landing_page_url: "https://journal.example/paper" },
};
const doi = "https://doi.org/10.5678/deltas";
const empty = "<feed></feed>";
const feed = `<feed>
  <entry><id>http://arxiv.org/abs/2310.00001</id><title>River Delta</title></entry>
  <entry><id>http://arxiv.org/abs/2310.00002v5</id><title>River Deltas</title></entry>
</feed>`;
const fullFeed = feed.replace("River Deltas", title);
function responses(...values: (Response | object | string)[]) {
  const fetchImpl = vi.fn<typeof fetch>();
  for (const value of values) {
    fetchImpl.mockResolvedValueOnce(
      value instanceof Response ? value : new Response(typeof value === "string" ? value : JSON.stringify(value)),
    );
  }
  return { fetchImpl, delayMs: 0 };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("finding a paper link by title", () => {
  it("replaces a stale work and checks arXiv before settling on an open page", async () => {
    const options = responses(
      { results: [{ ...work, id: "W5", title: "River Delta" }, { ...work, id: "A1" }, work] },
      empty,
    );
    expect(await resolvePaperUrl(title, "W5", options)).toEqual({
      url: work.primary_location.landing_page_url,
      openAlexId: "W73",
    });
    expect(options.fetchImpl).toHaveBeenCalledTimes(2);
    const request = new URL(String(options.fetchImpl.mock.calls[0][0]));
    expect(request.origin + request.pathname).toBe("https://api.openalex.org/works");
    expect(request.searchParams.get("filter")).toBe("title.search:River Deltas A Global Survey");
    expect(request.searchParams.get("per-page")).toBe("20");
    expect(String(options.fetchImpl.mock.calls[1][0])).toContain("export.arxiv.org");
  });

  it("prefers a full-title arXiv result to an open journal page but keeps the matching work", async () => {
    const search = { results: [work] };
    expect(await resolvePaperUrl(title, null, responses(search, fullFeed))).toEqual({
      url: "https://arxiv.org/abs/2310.00002v5",
      openAlexId: "W73",
    });
    expect(await resolvePaperUrl(title, null, responses(search, feed))).toEqual({
      url: work.primary_location.landing_page_url,
      openAlexId: "W73",
    });
  });

  it("prefers a later OpenAlex preprint with the same title without another request", async () => {
    const preprint = { title, id: "W74", doi: "10.48550/arXiv.2410.12345" };
    const options = responses({ results: [work, preprint] });
    expect(await resolvePaperUrl(title, null, options)).toEqual({
      url: "https://arxiv.org/abs/2410.12345",
      openAlexId: "W74",
    });
    expect(options.fetchImpl).toHaveBeenCalledOnce();
  });

  it("prefers an open page over earlier DOI-only hits but never trades away the full title", async () => {
    const search = {
      results: [{ id: "W1", title: "River Deltas", doi: "10.48550/arXiv.2410.12345" }, { id: "W2", title, doi }, work],
    };
    expect(await resolvePaperUrl(title, null, responses(search, empty))).toEqual({
      url: work.primary_location.landing_page_url,
      openAlexId: "W73",
    });
  });

  it("continues to arXiv when the previously saved record has a null title", async () => {
    const options = responses({ results: [] }, { id: "W73", title: null, display_name: null }, fullFeed);
    expect(await resolvePaperUrl(title, "W73", options)).toEqual({
      url: "https://arxiv.org/abs/2310.00002v5",
      openAlexId: null,
    });
  });

  it("ignores unusable location data on unrelated search results", async () => {
    const other = { id: "W3", title: "River Systems", locations: {} };
    expect(await resolvePaperUrl(title, null, responses({ results: [other, work] }, empty))).toEqual({
      url: work.primary_location.landing_page_url,
      openAlexId: "W73",
    });
  });

  it("checks a saved work omitted from the results before discarding it", async () => {
    const options = responses({ results: [] }, work, empty);
    expect(await resolvePaperUrl(title, "W73", options)).toEqual({
      url: work.primary_location.landing_page_url,
      openAlexId: "W73",
    });
    expect(String(options.fetchImpl.mock.calls[1][0])).toBe("https://api.openalex.org/works/W73");
  });

  it("keeps a saved match when its title has publisher markup", async () => {
    const saved = { ...work, title: "<i>Ice</i> &amp; CO<sub>2</sub>" };
    const options = responses({ results: [] }, saved, empty);
    expect(await resolvePaperUrl("Ice & CO₂", "W73", options)).toEqual({
      url: work.primary_location.landing_page_url,
      openAlexId: "W73",
    });
    expect(options.fetchImpl).toHaveBeenCalledTimes(3);
  });

  it.each([work.primary_location, { is_oa: true, landing_page_url: "https://arxiv.org/abs/2301.00005" }, null])(
    "tries the full title on arXiv before a shorter OpenAlex search can supply %j",
    async (primary_location) => {
      const short = { title: "River Deltas", id: "W5", primary_location, doi };
      const fetchImpl = vi.fn<typeof fetch>(async (input) => {
        const url = new URL(String(input));
        if (url.hostname === "export.arxiv.org") return new Response(fullFeed);
        const results = url.searchParams.get("filter") === "title.search:River Deltas" ? [short] : [];
        return Response.json({ results });
      });
      expect(await resolvePaperUrl(title, null, { fetchImpl, delayMs: 0 })).toEqual({
        url: "https://arxiv.org/abs/2310.00002v5",
        openAlexId: null,
      });
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    },
  );

  it("discards short matches from the full search and the saved record when arXiv has the full title", async () => {
    const short = { ...work, title: "River Deltas" };
    const options = responses({ results: [short] }, { ...short, id: "W5" }, fullFeed);
    expect(await resolvePaperUrl(title, "W5", options)).toEqual({
      url: "https://arxiv.org/abs/2310.00002v5",
      openAlexId: null,
    });
  });

  it("does not pair an arXiv link with a work that has a conflicting subtitle", async () => {
    const search = { results: [{ ...work, title: "Echo: Ocean Floor" }] };
    const preprint = feed.replace("River Deltas", "Echo: Mountain Ranges");
    expect(await resolvePaperUrl("Echo", null, responses(search, preprint))).toEqual({
      url: "https://arxiv.org/abs/2310.00002v5",
      openAlexId: null,
    });
  });

  it.each(["Echo", "Echo: Something Else"])("keeps a saved full-title match over a result named %s", async (other) => {
    const title = "Echo: Learning X";
    const options = responses(
      { results: [{ id: "W9", title: other, doi }] },
      { ...work, title: null, display_name: "ECHO - Learning X" },
      empty,
    );
    expect(await resolvePaperUrl(title, "W73", options)).toEqual({
      url: work.primary_location.landing_page_url,
      openAlexId: "W73",
    });
    expect(String(options.fetchImpl.mock.calls[1][0])).toBe("https://api.openalex.org/works/W73");
  });

  it("uses a missing-subtitle match if the saved work has a conflicting subtitle", async () => {
    const options = responses(
      { results: [{ ...work, title: "River Deltas" }] },
      { title: "River Deltas: Fish", id: "W4" },
      empty,
      empty,
    );
    expect(await resolvePaperUrl(title, "W4", options)).toEqual({
      url: work.primary_location.landing_page_url,
      openAlexId: "W73",
    });
    expect(options.fetchImpl).toHaveBeenCalledTimes(4);
  });

  it("tries the shorter query only after the full title and rejects a different subtitle from either source", async () => {
    const other = "River Deltas: A Local Study";
    const options = responses(
      { results: [] },
      { title: other, id: "W51" },
      empty,
      { results: [{ ...work, title: other }] },
      feed.replace("River Deltas", other),
    );
    expect(await resolvePaperUrl(title, "W51", options)).toEqual({ url: null, openAlexId: null });
    const urls = options.fetchImpl.mock.calls.map(([input]) => new URL(String(input)));
    expect(urls[2].origin + urls[2].pathname).toBe("https://export.arxiv.org/api/query");
    expect(urls[2].searchParams.get("search_query")).toBe('ti:"River Deltas A Global Survey"');
    expect(urls[2].searchParams.get("max_results")).toBe("20");
    expect(urls[3].searchParams.get("filter")).toBe("title.search:River Deltas");
    expect(urls[4].searchParams.get("search_query")).toBe('ti:"River Deltas"');
  });

  it("can link an arXiv paper when the saved OpenAlex work is gone", async () => {
    const options = responses({ results: [] }, new Response(null, { status: 404 }), empty, { results: [] }, feed);
    expect(await resolvePaperUrl(title, "W5", options)).toEqual({
      url: "https://arxiv.org/abs/2310.00002v5",
      openAlexId: null,
    });
  });

  it("prefers the DOI of a full match to a preprint that only shares its main title", async () => {
    const search = { results: [{ ...work, primary_location: null, doi }] };
    expect(await resolvePaperUrl(title, null, responses(search, feed))).toEqual({ url: doi, openAlexId: "W73" });
  });

  it("keeps the matching work, using its DOI only when arXiv has no full match", async () => {
    const search = { results: [{ display_name: title, id: "W73", doi }] };
    expect(await resolvePaperUrl(title, null, responses(search, fullFeed))).toEqual({
      url: "https://arxiv.org/abs/2310.00002v5",
      openAlexId: "W73",
    });
    expect(await resolvePaperUrl(title, null, responses(search, empty, empty))).toEqual({
      url: doi,
      openAlexId: "W73",
    });
    expect(await resolvePaperUrl(title, null, responses({ results: [{ title, id: "W73" }] }, empty, empty))).toEqual({
      url: null,
      openAlexId: "W73",
    });
  });

  it.each(["", "???", "\u0301"])("preserves the ID without a request for an unusable title %j", async (input) => {
    const options = responses();
    expect(await resolvePaperUrl(input, "W73", options)).toEqual({ url: null, openAlexId: "W73" });
    expect(options.fetchImpl).not.toHaveBeenCalled();
  });

  it("does not return a result that could clear a saved work after a failed or malformed response", async () => {
    const miss = { results: [] };
    for (const options of [
      responses(new Response(null, { status: 429 })),
      responses("not JSON"),
      responses({ error: "unavailable" }),
      responses(miss, { id: "W73" }),
      responses(miss, { id: "W73", title: "..." }, empty),
      responses(miss, { id: "W73", title: "Snow" }, new Response(null, { status: 503 })),
      responses(miss, { id: "W73", title: "Snow" }, "<html>Retry later</html>"),
    ]) {
      await expect(resolvePaperUrl(title, "W73", options)).rejects.toThrow();
    }
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(Error("timeout"));
    await expect(resolvePaperUrl(title, "W73", { fetchImpl, delayMs: 0 })).rejects.toThrow("timeout");
  });

  it.each([
    ["900", 900_000],
    ["Mon, 01 Jan 2024 00:12:00 GMT", 720_000],
    ["Sun, 31 Dec 2023 23:59:00 GMT", 0],
    ["invalid", 0],
    [null, 0],
  ] as const)("passes Retry-After %s from either service to the worker", async (value, retryAfterMs) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2024-01-01T00:00:00Z"));
    const headers = new Headers();
    if (value !== null) headers.set("Retry-After", value);
    const limited = new Response(null, { status: 429, headers });
    const unavailable = new Response(null, { status: 503, headers });
    await expect(resolvePaperUrl(title, null, responses(limited))).rejects.toMatchObject({
      message: "OpenAlex HTTP 429",
      retryAfterMs,
    });
    await expect(resolvePaperUrl("River Deltas", null, responses({ results: [] }, unavailable))).rejects.toMatchObject({
      message: "arXiv HTTP 503",
      retryAfterMs,
    });
  });

  it("paces every request, sets timeouts and sends optional contact details only to OpenAlex", async () => {
    vi.useFakeTimers();
    const { fetchImpl } = responses({ results: [] }, empty);
    const pending = resolvePaperUrl("River Deltas", null, {
      fetchImpl,
      mailto: "reader@example.org",
      apiKey: "test-key",
    });
    await vi.advanceTimersByTimeAsync(3099);
    expect(fetchImpl).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3100);
    expect(fetchImpl).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    const [[first], [second]] = fetchImpl.mock.calls;
    const params = new URL(String(first)).searchParams;
    expect(params.get("mailto")).toBe("reader@example.org");
    expect(params.get("api_key")).toBe("test-key");
    expect(String(second)).not.toMatch(/mailto|api_key/);
    for (const [, init] of fetchImpl.mock.calls) expect(init?.signal).toBeInstanceOf(AbortSignal);
  });
});
