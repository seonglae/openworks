// Cutting a JavaScript string cuts UTF-16 code units, so a cut that lands
// between the halves of a surrogate pair leaves a lone surrogate. Convex's
// response serializer rejects those outright ("unexpected end of hex escape"),
// which took down newsletter search for any page holding an emoji at the
// boundary. A trailing low surrogate is already complete: its high half is
// inside the slice.
export function truncateSafe(text: string, max: number): string {
  if (max <= 0) return "";
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  apos: "'",
  quot: '"',
  nbsp: " ",
  ndash: "\u2013",
  mdash: "\u2014",
};
export function decodeEntities(text: string) {
  return text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (raw, key: string) => {
    const name = key.toLowerCase();
    if (!name.startsWith("#")) return Object.hasOwn(entities, name) ? entities[name] : raw;
    const n = Number(name.slice(1).replace(/^x/, "0x"));
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : raw;
  });
}

const TRACKING_PARAM = /^(?:utm_.*|gclid|fbclid|mc_cid|mc_eid|ck_subscriber_id|igsh|igshid|ref|source|s|r)$/i;

// Decode only the names. Re-encoding the rest can change signed URLs, repeated
// parameters and fragments that contain a second query.
export function stripTrackingParams(url: string, extra?: ReadonlySet<string>): string {
  const query = url.indexOf("?");
  const hash = url.indexOf("#");
  if (query < 0 || (hash >= 0 && hash < query)) return url;

  const fields = url.slice(query + 1, hash < 0 ? undefined : hash).split("&");
  const atRoot = /^https?:\/\/[^/]+\/?$/i.test(url.slice(0, query));
  const hasTab = fields.some((field) => field.startsWith("tab="));
  const kept = fields.filter((field) => {
    let key = field.split("=", 1)[0];
    try {
      key = decodeURIComponent(key);
    } catch {
      return true;
    }
    // A site search can use /?s=, and a tab's source filter selects content.
    if ((key === "s" && atRoot) || (key === "source" && hasTab)) return true;
    return !TRACKING_PARAM.test(key) && !extra?.has(key.toLowerCase());
  });
  if (kept.length === fields.length) return url;
  const search = kept.join("&");
  return url.slice(0, query) + (search ? `?${search}` : "") + (hash < 0 ? "" : url.slice(hash));
}

export function stripTrackingFromText(text: string): string {
  return text.replace(/https?:\/\/[^\s<>"']+?(?=[\s<>"']|,https?:\/\/|$)/gi, (match) => {
    // Keep punctuation after the link even if its last parameter disappears.
    const url = match.replace(/[.,!;:)?\]]+$/, "");
    return stripTrackingParams(url) + match.slice(url.length);
  });
}

// Treat literal spans as indivisible, both when editing prose and when fitting
// a caption. A second currency amount is not the end of an inline equation.
const literal =
  /```[\s\S]*?```|`[^`\n]*`|\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([^\n]*?\\\)|\$(?!\s)[^$\n]*?(?<!\s)\$(?!\d)|https?:\/\/[^\s<>"']+/g;

// Keep the original delimiters in the explanation. The card's math block
// needs just the TeX, while the sentence goes through the Markdown renderer.
export function paperFormula(summary: string) {
  let best: { tex: string; start: number; end: number } | undefined;
  for (const match of summary.matchAll(literal)) {
    const raw = match[0];
    if (!raw.startsWith("$") && !raw.startsWith("\\")) continue;
    const display = raw.startsWith("$$") || raw.startsWith("\\[");
    const delimiter = display || raw.startsWith("\\") ? 2 : 1;
    const tex = raw.slice(delimiter, -delimiter).trim();
    if (!tex || tex.length > 2000) continue;
    if (!display) {
      // A long variable name alone rarely tells the reader anything.
      if (tex.length < 6 || tex.length > 160 || tex.length <= (best?.tex.length ?? 0)) continue;
      if (!/[=<>]|\\(?:frac|sum|int|prod|mathbb|mathcal|log|exp|nabla|partial|approx|leq|geq)\b/.test(tex)) continue;
    }
    best = { tex, start: match.index!, end: match.index! + raw.length };
    if (display) break;
  }
  if (!best) return;
  const { tex, start, end } = best;
  const before = summary
    .slice(0, start)
    .split(/\n|(?<=[.!?。！？])\s+/)
    .at(-1)!
    .replace(/^[\s#*>-]+/, "");
  const after = summary.slice(end).split(/\n|(?<=[.!?。！？])\s+/)[0];
  const note = (before + summary.slice(start, end) + after).replace(/\*\*/g, "").trim();
  if (note.length > 320 || !/[\p{L}\d]/u.test(before + after)) return { tex };
  return { tex, note };
}

export function shorten(text: string, max: number): string {
  if (max <= 0) return "";
  if (text.length <= max) return text;
  let cut = truncateSafe(text, max - 1);
  for (const span of text.matchAll(literal)) {
    if (span.index! >= cut.length) break;
    if (span.index! + span[0].length > cut.length) cut = cut.slice(0, span.index);
  }
  // A period or a space inside a formula is not a sentence or word boundary.
  const prose = cut.replace(literal, (part) => "x".repeat(part.length));
  const sentence = prose.match(/^.*[.!?。！？](?=\s|$)/s)?.[0];
  if (sentence && sentence.length > max / 3) return cut.slice(0, sentence.length);
  const end = /[\s,.:;!?。！？]/.test(text[cut.length]) ? cut.length : prose.search(/\s+\S*$/);
  return (end < 0 ? cut : cut.slice(0, end)).trimEnd() + "…";
}

export function plainDashes(text: string): string {
  if (!/[\u2012-\u2015]/.test(text)) return text;
  const separator = /[가-힣]/.test(text) ? "~" : "-";
  // Match protected spans first so their punctuation never reaches a rewrite.
  const tokens = new RegExp(literal.source + /|[ \t]*([\u2012-\u2015]+)[ \t]*/.source, "g");
  return text.replace(tokens, (match, dash: string | undefined, offset: number) => {
    if (!dash) return match;
    const prefix = text.slice(text.lastIndexOf("\n", offset - 1) + 1, offset);
    if (/^[>\s]*$/.test(prefix)) return match;
    if (/\d%?p?$/.test(prefix) && /^[$€£₩]?\d/.test(text.slice(offset + match.length))) return separator;
    if (match === dash && !/[\u2014\u2015]/.test(dash)) return "-";
    const label = prefix.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "");
    if (/^\s/.test(match) && label.length <= 60 && !/[.!?:]|[다요고며만서]$/.test(label)) return ": ";
    return ", ";
  });
}
