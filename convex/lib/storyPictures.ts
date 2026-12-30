import { shorten } from "@openworks/core";
import type { Infer } from "convex/values";
import type { figure } from "../validators";

export type Picture = Infer<typeof figure>;

// URL normalizes numeric hosts before the local address check. Apply this
// at every hop, including redirects from otherwise public pages.
export function webAddress(input: string, base?: string): URL | undefined {
  try {
    const url = new URL(input, base);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return;
    const host = url.hostname.replace(/\.$/, "");
    if (!host.includes(".") || /(?:^|\.)(?:localhost|local|internal|lan|home|arpa)$/.test(host)) return;
    if (
      /^(?:0|10|127|169\.254|172\.(?:1[6-9]|2\d|3[01])|192\.168|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])|22[4-9]|2[3-5]\d)\./.test(
        host,
      )
    )
      return;
    return url;
  } catch {
    return;
  }
}

const decorative =
  /logo|avatar|favicon|headshot|emoji|sprite|sponsor|youtube-thumbnail|threadreaderapp\.com\/assets\/|\/\/pixel\.|\/(?:authors?|ads?)\/|\bicons?\b/i;
const badge =
  /^(?:profile|author|tracking|pixel|badge|advert|share|social|facebook|twitter|instagram|linkedin|pinterest|tiktok|youtube|reddit|whatsapp|telegram|discord|mastodon|bluesky|snapchat)$/i;
const titleCard =
  /(?:^|[^a-z])(?:og|open-?graph|social)(?:[^a-z]|$)|(?:twitter|share|social|subscribe)[-_]?(?:image|card|banner|preview|share|img)/i;

export function pictureAddress(input?: string, base?: string): string | undefined {
  if (!input || /^[#?]/.test(input)) return;
  const url = webAddress(input, base);
  if (!url || decorative.test(url.href) || /\.svgz?$/i.test(url.pathname)) return;
  // A chart of market share may contain "share" in its name.
  const name = url.pathname
    .split("/")
    .pop()!
    .replace(/\.\w{2,5}$/, "");
  if (badge.test(name)) return;
  url.protocol = "https:";
  return url.href;
}

export function pictureKey(address: string) {
  const url = new URL(address);
  url.hash = "";
  url.pathname = url.pathname.replace(/(?:[-_]\d+(?:x\d+|w)|@\d+x)(?=\.\w+$)/i, "");
  // Never reserialize the query used for the request. It may be signed.
  const sizing: string[] = [];
  url.searchParams.forEach((_, key) => {
    if (/^(?:width|w|height|h|resize|size|fit|quality|q|dpr)$/i.test(key)) sizing.push(key);
  });
  for (const key of sizing) url.searchParams.delete(key);
  return url.href;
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
function decode(text: string) {
  return text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (raw, key: string) => {
    if (!key.startsWith("#")) return entities[key.toLowerCase()] ?? raw;
    const n = Number(key.slice(1).replace(/^x/i, "0x"));
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : raw;
  });
}

function attributes(tag: string) {
  const attrs: Record<string, string> = Object.create(null);
  for (const [, key, double, single, bare] of tag.matchAll(/\s+([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g))
    attrs[key.toLowerCase()] = decode(double ?? single ?? bare).trim();
  return attrs;
}

function caption(html: string) {
  // MathML can include both glyphs and source. Keep only the typesettable source.
  const text = html.replace(/(<math\b[^>]*>)([\s\S]*?)<\/math>/gi, (_, tag, body) => {
    const source =
      attributes(tag).alttext || body.match(/<annotation\b[^>]*application\/x-tex[^>]*>(.*?)<\/annotation>/is)?.[1];
    return source ? "$" + source.replace(/</g, "&lt;") + "$" : body;
  });
  const clean = decode(text.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s*\(?(?:(?:image|photo|picture|video)s? )?(?:credits?|courtesy)\s*:.*/i, "")
    .replace(/(?:^|(?<=[.!?)])\s+)(?:(?:image|photo|data) )?source\s*:.*/i, "")
    .replace(/^(?:photo(?:graph)?|image|picture|screenshot|illustration)s? (?:by|via|from|courtesy)\b.*/i, "")
    .replace(/ +([.!?,])/g, "$1")
    .trim();
  return shorten(clean, 300) || undefined;
}

function articleBody(page: string) {
  const articles = [...page.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article\s*>/gi)]
    .map((match) => match[1])
    .sort((a, b) => b.length - a.length);
  if (articles[0] && articles[0].length > 2 * (articles[1]?.length ?? 0)) return articles[0];
  return page.match(/<main\b[^>]*>(.*?)<\/main>/is)?.[1] ?? page.match(/<body\b[^>]*>(.*?)<\/body>/is)?.[1] ?? page;
}

function source(sets: string[], width: number) {
  let best = "";
  let weight = 0;
  // CDN URLs may include commas, including between resize operations.
  for (const list of sets) {
    for (const [, url, n, unit] of list.matchAll(/(?:^|,)\s*(\S+?)(?:\s+([\d.]+)(x|w)\s*(?=,|$)|(?=,\s|$))/g)) {
      if (/^data:|\.svgz?(?:$|[?#])/i.test(url)) continue;
      const score = (Number(n) || 1) * (unit === "w" ? 1 : width || 1);
      if (score > weight) {
        best = url;
        weight = score;
      }
    }
  }
  return best;
}

type Frame = { start?: number; caption?: string; paper: boolean };
type Candidate = { url: string; frames: Frame[]; alt?: string; teaser: boolean };

function linksAway(href: string, image: string, page: URL) {
  const link = webAddress(href, page.href);
  if (!link || /\.(?:gif|png|avif|jpe?g|webp|svg)$/i.test(link.pathname)) return false;
  if (link.host === page.host) return link.pathname !== page.pathname;
  return link.host !== new URL(image).host;
}

function candidates(html: string, base: URL, readme: boolean, arxiv: boolean) {
  const found: Candidate[] = [];
  const frames: Frame[] = [];
  let sources: string[] | undefined;
  let href = "";
  const tags = /<(\/?)(figure|figcaption|img|picture|source|a)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
  for (const match of html.matchAll(tags)) {
    const [tag, end, element] = match;
    const attrs = attributes(tag);
    const frame = frames.at(-1);
    switch (element.toLowerCase()) {
      case "a":
        href = end ? "" : attrs.href;
        break;
      case "figure":
        if (end) frames.pop();
        else frames.push({ paper: /\bltx_figure\b/.test(attrs.class) });
        break;
      case "figcaption":
        if (frame && !end) frame.start = match.index! + tag.length;
        else if (frame?.start !== undefined) frame.caption = caption(html.slice(frame.start, match.index));
        break;
      case "picture":
        sources = end ? undefined : [];
        break;
      case "source":
        if (attrs.srcset && attrs.type !== "image/svg+xml" && !/dark/i.test(attrs.media)) sources?.push(attrs.srcset);
        break;
      case "img": {
        if (arxiv && !frames[0]?.paper) break;
        const alt = attrs.alt ?? "";
        const label = /[.!?。！？]$/.test(alt) || alt.split(/\s+/).length >= 5;
        const hints = (attrs.class ?? "") + " " + (label ? "" : alt);
        if (
          decorative.test(hints) ||
          hints.split(/[^a-z]+/i).some((part) => badge.test(part)) ||
          /(?:> card image|: cover)$/i.test(alt)
        )
          break;
        const width = Number(attrs.width?.replace(/px$/, "") || attrs.style?.match(/width:\s*(\d+)px/i)?.[1]);
        if (!arxiv && width < 300) break;
        const path =
          source([...(sources ?? []), attrs.srcset ?? "", attrs["data-srcset"] ?? ""], width) ||
          attrs["data-src"] ||
          attrs.src;
        const url = pictureAddress(path, base.href);
        if (!url) break;
        // Keep references until all the enclosing captions have closed.
        found.push({
          url,
          frames: frames.slice(),
          alt: label && !/\.(?:png|gif|jpe?g|webp|avif)\.?$/i.test(alt) ? caption(alt) : undefined,
          teaser: !!href && !readme && linksAway(href, url, base),
        });
        break;
      }
    }
  }
  return found;
}

export function storyPictures(html: string, base: URL, paper = false) {
  const page = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(nav|aside|footer|script|template|svg|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  const readme = /^(www\.)?github\.com$/.test(base.hostname);
  const arxiv = /^(www\.)?arxiv\.org$/.test(base.hostname);
  let preview: string | undefined;
  if ((paper || !readme) && !arxiv) {
    for (const [meta] of page.matchAll(/<meta\b[^>]*>/gi)) {
      const { name, property, content } = attributes(meta);
      const key = (property ?? name)?.toLowerCase();
      if (!content || (key !== "og:image" && key !== "twitter:image")) continue;
      const url = pictureAddress(content, base.href);
      if (!url || (!paper && titleCard.test(url))) continue;
      preview = url;
      if (key === "og:image") break;
    }
  }
  // A publisher's page can list unrelated papers. Only its own preview
  // identifies this one. arXiv marks the figures inside the paper itself.
  if (paper && !arxiv) return { pictures: [], preview };
  const body = readme
    ? (page.match(/<article\b[^>]*markdown-body[^>]*>(.*?)<\/article>/is)?.[1] ??
      page.match(/<article\b[^>]*>(.*?)<\/article>/is)?.[1] ??
      page.match(/<div\b[^>]*(?:markdown-body|id=["']readme["'])[^>]*>(.*?)<\/div>/is)?.[1] ??
      "")
    : articleBody(page);
  const pictures: Picture[] = [];
  const seen = new Set<string>();
  const ranked = candidates(body, base, readme, arxiv).flatMap(({ url, frames, alt, teaser }) => {
    const description = frames.find((f) => f.caption)?.caption;
    if (teaser && !description) return [];
    const caption = description || alt;
    return [{ url, caption, score: caption ? 2 : frames.length ? 1 : 0 }];
  });
  if (!paper) ranked.sort((a, b) => b.score - a.score);
  for (const { url, caption } of ranked) {
    const key = pictureKey(url);
    if (seen.has(key) || (caption && seen.has(caption))) continue;
    seen.add(key);
    if (caption) seen.add(caption);
    pictures.push({ url, caption });
  }
  return { pictures, preview };
}
