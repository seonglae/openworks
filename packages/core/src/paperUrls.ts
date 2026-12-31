import { lowestBy } from "./order.ts";
import { decodeEntities, stripTrackingParams } from "./text.ts";

type PaperTitle = { title?: string | null; display_name?: string | null };
type Location = {
  landing_page_url?: string | null;
  pdf_url?: string | null;
  is_oa?: boolean;
};

export type OpenAlexPaper = PaperTitle & {
  id?: string;
  doi?: string | null;
  best_oa_location?: Location | null;
  primary_location?: Location | null;
  locations?: Location[] | null;
  open_access?: { oa_url?: string | null } | null;
};

// A rejected title or unusable record affects only this paper.
export class PaperQueryError extends Error {}

export function paperRequestError(service: string, status: number, retryAfter: string | null) {
  const hint = retryAfter ?? "";
  const delay = /^\d+$/.test(hint) ? Number(hint) * 1000 : Date.parse(hint) - Date.now();
  const retryAfterMs = Number.isFinite(delay) && delay > 0 ? delay : 0;
  const message = service + " HTTP " + status;
  if (!retryAfterMs && [400, 414, 422].includes(status)) return new PaperQueryError(message);
  return Object.assign(new Error(message), { retryAfterMs });
}

function paperTitleText(title: string): string {
  // Keep subscripts attached to the word and leave inequalities like a < b > c intact.
  return decodeEntities(title).replace(/<\/?[a-z][\w:.-]*(?:\s[^<>]*)?\/?>/gi, "");
}

export function normalizePaperTitle(title: string): string {
  return paperTitleText(title)
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

// A hyphen inside a word is part of the title. Only a spaced dash or a colon
// gives us a boundary where a catalogue might have dropped the subtitle.
export function paperMainTitle(title: string): string {
  return paperTitleText(title)
    .normalize("NFKC")
    .split(/:|\s[-\u2013\u2014]\s/, 1)[0]
    .trim();
}

export function paperTitleQuery(title: string): string {
  const query = paperTitleText(title)
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim();
  return /[\p{L}\p{N}]/u.test(query) ? query : "";
}

// A short series name can fill the whole first page with unrelated papers.
// Only broaden the search if the full title turned up nothing.
export function paperTitleQueries(title: string): string[] {
  const full = paperTitleQuery(title);
  if (!full) return [];
  const main = paperTitleQuery(paperMainTitle(title));
  return main && main !== full ? [full, main] : [full];
}

export function hasFullPaperTitle(title: string, paper: PaperTitle | null): boolean {
  const full = normalizePaperTitle(title);
  return !!full && full === normalizePaperTitle(paper?.title ?? paper?.display_name ?? "");
}

export function matchingPaper<T extends PaperTitle>(
  title: string,
  papers: readonly T[],
  rank?: (paper: T) => number,
): T | null {
  const full = normalizePaperTitle(title);
  if (!full) return null;
  const main = normalizePaperTitle(paperMainTitle(title));
  const exact: T[] = [];
  const shortened: T[] = [];
  for (const paper of papers) {
    const candidate = paper.title ?? paper.display_name;
    if (!candidate) continue;
    const otherFull = normalizePaperTitle(candidate);
    if (otherFull === full) {
      if (!rank) return paper;
      exact.push(paper);
      continue;
    }
    if (exact.length || !main) continue;
    const otherMain = normalizePaperTitle(paperMainTitle(candidate));
    if (main === otherMain && (full === main || otherFull === otherMain)) shortened.push(paper);
  }
  // Link quality breaks ties only after the title has identified the candidates.
  const matches = exact.length ? exact : shortened;
  return (rank ? lowestBy(matches, rank) : matches[0]) ?? null;
}

export function paperTitlesMatch(a: string, b: string): boolean {
  return matchingPaper(a, [{ title: b }]) !== null;
}

export function openAlexWorkId(value?: string | null): string | null {
  const match = typeof value === "string" && /^(?:https?:\/\/openalex\.org\/)?(w[0-9]+)$/i.exec(value);
  return match ? match[1].toUpperCase() : null;
}

export function isOpenAlexWork(value: unknown): value is OpenAlexPaper {
  if (!value || typeof value !== "object") return false;
  const work = value as OpenAlexPaper;
  if (!openAlexWorkId(work.id)) return false;
  const title = work.title ?? work.display_name;
  // A catalogue record can explicitly lack a title. It cannot match, but
  // the rest of the search is still usable.
  if (title == null) return work.title === null || work.display_name === null;
  return typeof title === "string" && !!normalizePaperTitle(title);
}

const paperTrackers = new Set(["", "dclid", "msclkid", "tracking", "trk"]);

export function cleanPaperUrl(value?: string | null): string | null {
  if (!value) return null;
  const url = decodeEntities(value).trim();
  if (!/^https?:\/\/[^\s@\\/?#:]+(?::\d+)?(?:[/?#][^\s\\]*)?$/i.test(url) || /[\x00-\x1f<>"\x7f]/.test(url))
    return null;
  return stripTrackingParams(url, paperTrackers);
}

function doiUrl(value?: string | null): string | null {
  const url = cleanPaperUrl(value?.startsWith("10.") ? "https://doi.org/" + value : value);
  const doi = url?.match(/^https?:\/\/(?:dx\.)?doi\.org\/(10\.\d{4,9}\/[^?#].*)$/i);
  return doi ? "https://doi.org/" + doi[1] : null;
}

export function paperArxivId(value?: string | null): string | null {
  const url = cleanPaperUrl(value);
  if (!url) return null;
  const path = url.split(/[?#]/, 1)[0];
  const id =
    path.match(/^https?:\/\/(?:(?:www|export)\.)?(?:arxiv|alphaxiv)\.org\/(?:abs|pdf|html)\/(.+)$/i)?.[1] ??
    path.match(/^https?:\/\/(?:dx\.)?doi\.org\/10\.48550\/arxiv\.(.+)$/i)?.[1];
  const paper = id?.replace(/\.pdf$/i, "");
  if (!paper || !/^(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]+)?\/\d{7})(?:v\d+)?$/i.test(paper)) return null;
  return paper;
}

export function paperArxivUrl(value?: string | null): string | null {
  const id = paperArxivId(value);
  return id ? "https://arxiv.org/abs/" + id : null;
}

export function choosePaperUrl(work: OpenAlexPaper | null, arxivUrl?: string | null): string | null {
  const arxiv = paperArxivUrl(arxivUrl);
  if (arxiv || !work) return arxiv;
  let landing: string | null = null;
  let doi = doiUrl(work.doi);
  for (const location of [work.best_oa_location, work.primary_location, ...(work.locations ?? [])]) {
    if (!location) continue;
    for (const source of [location.landing_page_url, location.pdf_url]) {
      const abstract = paperArxivUrl(source);
      if (abstract) return abstract;
      doi ??= doiUrl(source);
    }
    // Some best_oa_location records omit the flag. Other locations need
    // explicit permission to read the paper before we prefer them to its DOI.
    if (!landing && (location.is_oa ?? location === work.best_oa_location)) {
      const page = cleanPaperUrl(location.landing_page_url);
      if (page && !/^https?:\/\/(?:dx\.)?doi\.org\//i.test(page)) landing = page;
    }
  }
  return paperArxivUrl(work.open_access?.oa_url) ?? paperArxivUrl(doi) ?? landing ?? doi;
}

function atomText(value: string | undefined): string {
  return decodeEntities((value ?? "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1"))
    .replace(/\s+/g, " ")
    .trim();
}

export function parseArxivFeed(xml: string): { title: string; url: string }[] {
  // An API error can be an ordinary Atom entry with HTTP 200. Treating it as
  // an empty search could erase a saved work before we can check it.
  const feed = xml.match(/<feed\b[^>]*>([\s\S]*?)<\/feed\s*>/i);
  if (!feed || /<id\b[^>]*>\s*https?:\/\/arxiv\.org\/api\/errors/i.test(xml)) throw new Error("Invalid arXiv feed");
  const papers = [];
  for (const entry of feed[1].split(/<entry\b[^>]*>/i).slice(1)) {
    const id = atomText(entry.match(/<id\b[^>]*>([\s\S]*?)<\/id>/i)?.[1]);
    const title = atomText(entry.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]);
    if (!id || !title || !/<\/entry>/i.test(entry)) throw new Error("Invalid arXiv entry");
    const url = paperArxivUrl(id);
    if (url) papers.push({ title, url });
  }
  return papers;
}
