import {
  choosePaperUrl,
  hasFullPaperTitle,
  isOpenAlexWork,
  matchingPaper,
  openAlexWorkId,
  paperArxivUrl,
  PaperQueryError,
  paperRequestError,
  paperTitleQueries,
  parseArxivFeed,
  type OpenAlexPaper,
} from "@openworks/core";

type LookupOptions = {
  mailto?: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
  delayMs?: number;
};

function sourceRank(work: OpenAlexPaper) {
  const url = choosePaperUrl(work);
  if (!url) return 3;
  if (paperArxivUrl(url)) return 0;
  return url.startsWith("https://doi.org/") ? 2 : 1;
}

export async function resolvePaperUrl(title: string, existingId: string | null, options: LookupOptions = {}) {
  const [full, main] = paperTitleQueries(title);
  if (!full) return { url: null, openAlexId: existingId };

  async function request(url: URL, accept: string) {
    // Waiting before the first request also spaces consecutive papers.
    await new Promise((done) => setTimeout(done, options.delayMs ?? 3100));
    return (options.fetchImpl ?? fetch)(url.href, { headers: { Accept: accept }, signal: AbortSignal.timeout(15_000) });
  }

  async function openAlex(lookup: { id: string } | { query: string }): Promise<unknown> {
    const url = new URL("https://api.openalex.org/works");
    if ("id" in lookup) url.pathname += "/" + lookup.id;
    else {
      url.searchParams.set("filter", "title.search:" + lookup.query);
      url.searchParams.set("per-page", "20");
    }
    if (options.mailto) url.searchParams.set("mailto", options.mailto);
    if (options.apiKey) url.searchParams.set("api_key", options.apiKey);
    const response = await request(url, "application/json");
    if ("id" in lookup && response.status === 404) return undefined;
    if (!response.ok) throw paperRequestError("OpenAlex", response.status, response.headers.get("Retry-After"));
    return response.json();
  }

  async function searchOpenAlex(query: string) {
    const data = await openAlex({ query });
    if (!data || typeof data !== "object" || !("results" in data) || !Array.isArray(data.results)) {
      throw new Error("Invalid OpenAlex search response");
    }
    return matchingPaper(title, data.results.filter(isOpenAlexWork), sourceRank);
  }

  async function searchArxiv(query: string) {
    const feed = new URL("https://export.arxiv.org/api/query");
    feed.searchParams.set("max_results", "20");
    feed.searchParams.set("search_query", 'ti:"' + query + '"');
    const response = await request(feed, "application/atom+xml");
    if (!response.ok) throw paperRequestError("arXiv", response.status, response.headers.get("Retry-After"));
    return matchingPaper(title, parseArxivFeed(await response.text()));
  }

  let work = await searchOpenAlex(full);
  // An abbreviated title must not displace a saved full-title match that
  // fell outside the first page of results.
  const saved = openAlexWorkId(existingId);
  if (saved && !hasFullPaperTitle(title, work)) {
    const previous = await openAlex({ id: saved });
    if (previous !== undefined) {
      if (!isOpenAlexWork(previous)) throw new PaperQueryError("Invalid OpenAlex work response");
      work = matchingPaper(title, work ? [previous, work] : [previous], sourceRank);
    }
  }

  // A short OpenAlex hit can belong to another paper, even if it came
  // from the full query. Check arXiv before using its link or its authors.
  const fullUrl = hasFullPaperTitle(title, work) ? choosePaperUrl(work) : null;
  let preprint = paperArxivUrl(fullUrl) ? null : await searchArxiv(full);
  if (main && !fullUrl && !hasFullPaperTitle(title, preprint)) {
    work ??= await searchOpenAlex(main);
    if (!preprint && !paperArxivUrl(choosePaperUrl(work))) preprint = await searchArxiv(main);
  }

  const openAlexId = openAlexWorkId(work?.id);
  const exact = hasFullPaperTitle(title, work);
  const page = choosePaperUrl(work);
  if (!preprint || (exact && page && !hasFullPaperTitle(title, preprint))) return { url: page, openAlexId };
  // Two records can both match a short input but disagree on the subtitle.
  const sameWork = exact || hasFullPaperTitle(preprint.title, work);
  return { url: preprint.url, openAlexId: sameWork ? openAlexId : null };
}
