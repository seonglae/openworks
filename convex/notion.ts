import { ConvexError, v } from "convex/values";
import { action, type ActionCtx } from "./_generated/server";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireOwner } from "./auth";
import {
  excludedPage,
  notionId,
  notionTitle,
  notionToken,
  notionPageId,
  parseNotionPageId,
  type Draft,
  requireDraftConnection,
} from "./connectors";

// Notion accepts a page/database id either hyphenated or bare, but its REST
// paths want it bare. Stripping it inline was written out at every call site.
const bareId = (id: string): string => id.replace(/-/g, "");

const NOTION_API = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";

type NotionBlock = Record<string, unknown> & { type: string };
type PageBlock = NotionBlock & { id: string };
type RichText = Record<string, unknown>;

const TEXT_LIMIT = 2000; // Notion refuses a longer text object
const LINK_OPEN = /(?<!\\)\[([^\]]*)\]\(/;
const INLINE = [
  LINK_OPEN,
  /<link-preview\b[^>]*\bsource="([^"]+)"[^>]*\/>/,
  /\*\*([^*]+)\*\*/,
  /`([^`]+)`/,
  /~~([^~]+)~~/,
  /(https?:\/\/[^\s<>()]+[^\s<>().,;:!?])/,
  // Keep two prices in a sentence from turning into an equation.
  /(?<![\\$])\$(?![\s\d$])([^$\n]+?)(?<!\s)\$(?!\$)/,
]
  .map((pattern) => pattern.source)
  .join("|");
const unescape = (s: string) => s.replace(/\\([\\`*_{}[\]()#+\-.!|<>$~])/g, "$1");

// A closing parenthesis can belong to the destination itself.
function markdownLink(text: string, open = LINK_OPEN.exec(text)) {
  if (!open) return;
  const start = open.index + open[0].length;
  let depth = 1;
  for (let i = start; i < text.length && !/\s/.test(text[i]); i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0)
      return { url: unescape(text.slice(start, i)), start: open.index, end: i + 1 };
  }
}

function textRuns(content: string, url?: string, annotations?: Record<string, boolean>): RichText[] {
  const runs: RichText[] = [];
  for (let i = 0; i < content.length; i += TEXT_LIMIT) {
    runs.push({
      type: "text",
      text: { content: content.slice(i, i + TEXT_LIMIT), ...(url ? { link: { url } } : {}) },
      ...(annotations ? { annotations } : {}),
    });
  }
  return runs;
}

function inlineRichText(line: string): RichText[] {
  const out: RichText[] = [];
  let last = 0;
  const pattern = new RegExp(INLINE, "g");
  for (let m; (m = pattern.exec(line));) {
    const [, linkText, preview, bold, code, strike, bare, math] = m;
    const link = linkText !== undefined ? markdownLink(line, m) : undefined;
    if (linkText !== undefined && (!link || !/^https?:\/\//.test(link.url))) continue;
    if (m.index > last) out.push(...textRuns(unescape(line.slice(last, m.index))));
    if (link) {
      out.push(...textRuns(unescape(linkText) || link.url, link.url));
      pattern.lastIndex = link.end;
    } else if (preview) out.push(...textRuns(preview, preview));
    else if (bold) out.push(...textRuns(unescape(bold), undefined, { bold: true }));
    else if (code) out.push(...textRuns(code, undefined, { code: true }));
    else if (strike) out.push(...textRuns(unescape(strike), undefined, { strikethrough: true }));
    else if (bare) out.push(...textRuns(bare, bare));
    else if (math) out.push({ type: "equation", equation: { expression: math.trim() } });
    last = pattern.lastIndex;
  }
  if (last < line.length) out.push(...textRuns(unescape(line.slice(last))));
  return out;
}

const block = (type: string, body: Record<string, unknown>): NotionBlock => ({ object: "block", type, [type]: body });

function standaloneUrl(text: string): string | undefined {
  const link = markdownLink(text);
  if (link?.start === 0 && link.end === text.length && /^https?:\/\//.test(link.url)) return link.url;
  const m =
    text.match(/^<(?:bookmark|link-preview|embed)\b[^>]*\bsource="([^"]+)"[^>]*\/?>$/) ??
    text.match(/^(https?:\/\/\S+)$/);
  return m?.[1];
}

// Notion-flavored markdown ends a coloured block with `{color="gray_bg"}`;
// the API names that colour `gray_background`.
const COLOR_SUFFIX = /\s*\{color="([a-z_]+)"\}\s*$/;
const apiColor = (c: string) => c.replace(/_bg$/, "_background");

function lineBlock(raw: string, quoteColor?: string): NotionBlock {
  const color = raw.match(COLOR_SUFFIX)?.[1];
  const b = plainBlock(raw.replace(COLOR_SUFFIX, ""));
  const body = b[b.type] as Record<string, unknown> | undefined;
  const chosen = color ? apiColor(color) : b.type === "quote" ? quoteColor : undefined;
  if (body && "rich_text" in body && chosen) body.color = chosen;
  return b;
}

function plainBlock(text: string): NotionBlock {
  let m: RegExpMatchArray | null;
  if ((m = text.match(/^\$\$([\s\S]+)\$\$$/))) return block("equation", { expression: m[1].trim() });
  if ((m = text.match(/^(#{1,6})\s+(.*)$/))) {
    const type = `heading_${Math.min(m[1].length, 3)}`;
    return block(type, { rich_text: inlineRichText(m[2].replace(/<\/?b>/g, "")) });
  }
  if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(text)) return block("divider", {});
  if ((m = text.match(/^[-*+]\s+\[([ xX])\]\s+(.*)$/)))
    return block("to_do", { rich_text: inlineRichText(m[2]), checked: m[1] !== " " });
  if ((m = text.match(/^[-*+]\s+(.*)$/))) return block("bulleted_list_item", { rich_text: inlineRichText(m[1]) });
  if ((m = text.match(/^\d+[.)]\s+(.*)$/))) return block("numbered_list_item", { rich_text: inlineRichText(m[1]) });
  if ((m = text.match(/^>\s?(.*)$/))) return block("quote", { rich_text: inlineRichText(m[1]) });
  const url = standaloneUrl(text);
  if (url) return block("bookmark", { url });
  if (/^<(?:p|empty-block)\s*\/>$/.test(text)) return block("paragraph", { rich_text: [] });
  return block("paragraph", { rich_text: inlineRichText(text) });
}

const NESTS = new Set(["bulleted_list_item", "numbered_list_item", "to_do", "quote", "paragraph", "toggle"]);
const indentOf = (line: string) => line.match(/^[ \t]*/)![0].replace(/\t/g, "    ").length;

// An indented line belongs to the block above it, as a child. One append takes
// two levels of nesting, so anything deeper joins the second level.
function markdownToBlocks(content: string, opts: { quoteColor?: string } = {}): NotionBlock[] {
  const roots: NotionBlock[] = [];
  const open: { indent: number; block: NotionBlock; level: number; siblings: NotionBlock[] }[] = [];
  // A display formula written across lines, $$ alone above and below it, is one line here.
  const joined = content.replace(
    /^\s*\$\$\s*\n([\s\S]*?)\n\s*\$\$\s*$/gm,
    (_m, body: string) => `$$${body.replace(/\n/g, " ")}$$`,
  );
  for (const raw of joined.split("\n")) {
    // A blank line, or an attribution dash with no name after it.
    if (!raw.trim() || /^[—–]\s*$/.test(raw.trim())) continue;
    const indent = indentOf(raw);
    const b = lineBlock(raw.trim(), opts.quoteColor);
    while (open.length && open[open.length - 1].indent >= indent) open.pop();
    const parent = open[open.length - 1];
    let siblings = roots;
    let level = 0;
    if (parent && parent.level < 2 && NESTS.has(parent.block.type)) {
      const body = parent.block[parent.block.type] as { children?: NotionBlock[] };
      siblings = body.children ??= [];
      level = parent.level + 1;
    } else if (parent) {
      siblings = parent.siblings;
      level = parent.level;
    }
    siblings.push(b);
    open.push({ indent, block: b, level, siblings });
  }
  return roots;
}

async function fetchAllBlocks(token: string, pageId: string) {
  const all: PageBlock[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 20; i++) {
    const params = cursor ? `?page_size=100&start_cursor=${cursor}` : "?page_size=100";
    const data = await notionFetch(token, `/blocks/${pageId}/children${params}`);
    all.push(...(data.results as typeof all));
    if (!data.has_more) break;
    cursor = data.next_cursor;
  }
  return all;
}

class NotionApiError extends Error {
  readonly status: number;
  constructor(status: number, text: string) {
    super(`Notion API ${status}: ${text}`);
    this.status = status;
  }
}

async function notionFetch(
  access: string | (() => Promise<string>),
  path: string,
  method = "GET",
  body?: unknown,
  version = NOTION_VERSION,
) {
  const payload = body ? JSON.stringify(body) : undefined;
  for (let attempt = 0; ; attempt++) {
    // A page may have been excluded while we read its blocks or waited to retry.
    const token = typeof access === "string" ? access : await access();
    const res = await fetch(`${NOTION_API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Notion-Version": version,
        "Content-Type": "application/json",
      },
      body: payload,
    });
    if (res.ok) return res.json();
    const text = await res.text();
    // Replaying a write after a lost response could add the same blocks twice.
    if (res.status !== 429 || attempt >= 4) throw new NotionApiError(res.status, text);
    const seconds = Number(res.headers.get("Retry-After") ?? NaN);
    const delay = Number.isFinite(seconds) && seconds >= 0 ? seconds : attempt + 1;
    await new Promise((resolve) => setTimeout(resolve, delay * 1000));
  }
}

// Page context can come from the Markdown reader or from a Notion tool.
// Match links by destination, even when the visible label is just "Link".
const compact = (text: string) => text.replace(/\s+/g, " ").trim();

function markerType(value: string) {
  if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(value)) return "divider";
  if (value === "[Database]" || /^<database\b/.test(value)) return "child_database";
  if (value === "[Breadcrumb]") return "breadcrumb";
  return value.match(/\balt="(breadcrumb|divider|table_of_contents)"/)?.[1];
}

export function anchorNeedle(line: string): string {
  const value = line.trim().replace(COLOR_SUFFIX, "");
  const database = value.match(/^<database\b[^>]*\burl="([^"]+)"/)?.[1];
  if (database) {
    const id = parseNotionPageId(database);
    if (id && /^[a-f\d]{32}$/i.test(id)) return id.toLowerCase();
  }
  if (!value || /^\[[^\]()]*\]$/.test(value) || markerType(value) || /^<(?:p|empty-block)\s*\/>$/.test(value))
    return "";
  const source = value.match(/<[^>]*\bsource="([^"]+)"/)?.[1];
  if (source) return unescape(source);
  const link = markdownLink(value);
  if (link) return link.url;

  const fragment = value.match(/<unknown\b[^>]*\burl="[^"]*#([a-f\d-]+)"/i)?.[1];
  if (fragment) return bareId(fragment).toLowerCase();

  return compact(value.replace(/^(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+|>\s*)/, ""));
}

function plainAnchorText(text: string) {
  const body = text
    .replace(/<[^>]+>/g, "")
    .replace(/(?<!\w)(\*{1,2}|_{1,2}|~~|`)(.+?)\1(?!\w)/g, "$2")
    .replace(/^\$\$(.+)\$\$$/, "$1")
    .replace(/(?<!\\)\$(?![\s\d])([^$]+?)\$/g, "$1");
  return compact(unescape(body));
}

// Keep URLs out of extractBlockText, which also supplies the text of imported insights.
export function blockSearchText(block: Record<string, unknown>): string {
  const content = block[block.type as string] as Record<string, unknown> | undefined;
  if (!content) return "";
  type Run = { plain_text?: string; href?: string | null };
  const parts: string[] = [];
  for (const runs of [content.rich_text, content.caption] as (Run[] | undefined)[]) {
    if (!runs) continue;
    parts.push(runs.map((r) => r.plain_text).join(""));
    for (const r of runs) if (r.href) parts.push(r.href);
  }
  if (typeof content.url === "string") parts.push(content.url);
  if (typeof content.expression === "string") parts.push(content.expression);
  return compact(parts.join(" "));
}

type ContextLine = { needle: string; markers: string[] };

const emptyParagraph = (block: Record<string, unknown>) =>
  block.type === "paragraph" && !block.has_children && !blockSearchText(block);

// A divider or an unnamed database only identifies a block relative to
// the passage immediately above it.
function contextLines(text?: string) {
  const lines: ContextLine[] = [];
  for (const line of text?.split("\n") ?? []) {
    const needle = anchorNeedle(line);
    if (needle) lines.push({ needle, markers: [] });
    else {
      const type = markerType(line.trim().replace(COLOR_SUFFIX, ""));
      if (type) lines.at(-1)?.markers.push(type);
    }
  }
  return lines;
}

function matchContext(blocks: readonly Record<string, unknown>[], before: ContextLine[], after: ContextLine[]) {
  if (!before.length && !after.length) return;
  const texts = blocks.map(blockSearchText);
  const contains = (text: string, value: string) => text === value || (value.length >= 3 && text.includes(value));
  // Our reader emits literal text. Only fall back to removing formatting
  // on both sides if the page doesn't contain the line as written.
  const fallback = new Map<string, string>();
  for (const { needle } of [...before, ...after]) {
    if (!texts.some((text) => contains(text, needle))) fallback.set(needle, plainAnchorText(needle));
  }
  const plainTexts = fallback.size ? texts.map(plainAnchorText) : [];
  const matches = (i: number, needle: string) => {
    const id = blocks[i].id;
    if (typeof id === "string" && /^[a-f\d]{32}$/i.test(needle))
      return bareId(id).toLowerCase() === needle.toLowerCase();
    if (/^https?:\/\/\S+$/.test(needle)) return texts[i].split(" ").includes(needle);
    const plain = fallback.get(needle);
    return plain ? contains(plainTexts[i], plain) : contains(texts[i], needle);
  };

  // Repeated passages can belong to different sections. Give nearby lines
  // more weight and keep the first occurrence when the evidence is tied.
  const radius = 6;
  const nearby = (index: number, lines: ContextLine[], direction: number) => {
    let score = 0;
    for (let d = 1; d <= radius; d++) {
      const i = index + direction * d;
      if (!blocks[i]) break;
      if (lines.some((line) => matches(i, line.needle))) score += radius + 1 - d;
    }
    return score;
  };

  for (const [k, { needle, markers }] of [...before, ...after].entries()) {
    const preceding = k < before.length;
    const above = preceding ? before.slice(k + 1) : before;
    const below = preceding ? after : after.slice(k - before.length + 1);
    let best = -1;
    let bestScore = -1;
    for (let i = 0; i < blocks.length; i++) {
      if (!matches(i, needle)) continue;
      let score = nearby(i, above, -1);
      let anchor = i;
      if (preceding) {
        for (const type of markers) {
          // The Markdown reader omits blank paragraphs between blocks.
          let next = anchor + 1;
          while (blocks[next] && emptyParagraph(blocks[next])) next++;
          if (blocks[next]?.type !== type) break;
          anchor = next;
          score += radius;
        }
      }
      score += nearby(anchor, below, 1);
      if (score > bestScore) {
        best = anchor;
        bestScore = score;
      }
    }
    if (best >= 0) return { index: best, preceding, closest: k === 0 };
  }
}

// -1 means the edit goes before the first block. No match leaves the caller
// free to look inside a toggle or fall back to the end of the page's content.
export function resolveAnchorIndex(
  blocks: readonly Record<string, unknown>[],
  contextBefore?: string,
  contextAfter?: string,
): number | undefined {
  const match = matchContext(blocks, contextLines(contextBefore).reverse(), contextLines(contextAfter));
  if (match) return match.preceding ? match.index : match.index - 1;
}

function closesPage(block: PageBlock) {
  return (
    emptyParagraph(block) ||
    (!block.has_children && ["divider", "breadcrumb", "table_of_contents"].includes(block.type))
  );
}

function extractBlockText(block: Record<string, unknown>): string {
  const type = block.type as string;
  const content = block[type] as Record<string, unknown> | undefined;
  if (!content) return "";
  const richText = content.rich_text as { plain_text?: string }[] | undefined;
  if (!richText) return "";
  return richText.map((t) => t.plain_text ?? "").join("");
}

function assertWritable(config: Doc<"connectors">["config"], id: string) {
  const blocked = excludedPage(config, id);
  if (blocked) throw new ConvexError(`${blocked.name} is excluded from Notion writes`);
}

// Search is workspace-wide. Check the ancestry before exposing page text
// to an agent, and again on approval in case the page has moved.
async function checkPage(token: string, config: Doc<"connectors">["config"], id: string) {
  assertWritable(config, id);
  if (!config?.rootPageId) return;
  const root = notionId(notionPageId(config.rootPageId));
  let path = "pages";
  const seen = new Set<string>();
  while (!seen.has(id)) {
    seen.add(id);
    let parent;
    try {
      parent = (await notionFetch(token, `/${path}/${id}`)).parent;
    } catch (error) {
      // A shared search hit can have a private parent. Only a verified
      // path to the root is eligible for a draft.
      if (error instanceof NotionApiError && (error.status === 403 || error.status === 404)) break;
      throw error;
    }
    if (!parent || !["page_id", "database_id", "block_id"].includes(parent.type)) break;
    id = notionPageId(parent[parent.type]);
    if (notionId(id) === root) return;
    path = parent.type === "page_id" ? "pages" : parent.type === "database_id" ? "databases" : "blocks";
  }
  // The worker needs to distinguish a skipped hit from an unavailable workspace.
  throw new ConvexError("Page is outside the Notion root in Settings");
}

export const executeNotionInsert = action({
  args: {
    suggestionId: v.id("suggestions"),
    pageId: v.string(),
    content: v.string(),
    contextBefore: v.optional(v.string()),
    contextAfter: v.optional(v.string()),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    await applySuggestion(ctx, args.suggestionId, args);
  },
});

// Push every vocab expression into a Notion database as a page (title = the
// English phrase; jp/reading/meaning/example go in the page body). Works
// against any database — it discovers the title property at runtime.
export const exportVocab = action({
  args: { databaseId: v.string(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const dbId = notionPageId(args.databaseId);
    const authorize = () => notionToken(ctx, dbId);
    const token = await authorize();

    const db = await notionFetch(token, `/databases/${dbId}`);
    const props = db.properties as Record<string, { type: string }>;
    const titleProp = Object.keys(props).find((k) => props[k].type === "title") ?? "Name";

    const rows = (await ctx.runQuery(api.expressions.list, {
      serviceKey: process.env.OPENWORKS_SERVICE_KEY,
    })) as Array<{ en: string; jp?: string; reading?: string; meaning?: string; example?: string }>;

    const para = (s: string) => ({
      object: "block",
      type: "paragraph",
      paragraph: { rich_text: [{ type: "text", text: { content: s } }] },
    });

    let count = 0;
    for (const r of rows) {
      const children = [r.jp, r.reading, r.meaning, r.example]
        .filter((x): x is string => Boolean(x))
        .map((s) => para(s));
      await notionFetch(authorize, `/pages`, "POST", {
        parent: { database_id: dbId },
        properties: { [titleProp]: { title: [{ text: { content: r.en } }] } },
        children,
      });
      count++;
    }
    return { count };
  },
});

// Import a whole Notion page's vocab into Openworks. The page id can point at a
// container page (e.g. "English Expression" / "Japanese Expression") that holds
// one or more inline databases: every database found inside it is queried and
// each row's title becomes an expression (deduped, marked pendingEnrich so the
// worker fills jp / reading / meaning / example). Also works when the id is a
// database itself. "Include everything in the page, databases and all."
export const importVocabFromNotion = action({
  args: { pageId: v.string(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{ databases: number; found: number; imported: number; truncated: boolean }> => {
    await requireOwner(ctx, args.serviceKey);
    const token = await notionToken(ctx);
    const rootId = bareId(args.pageId);

    // Discover databases: child_database blocks under the page, else treat the
    // id as a database directly.
    let dbIds: string[] = [];
    try {
      const blocks = await fetchAllBlocks(token, rootId);
      dbIds = blocks.filter((b) => b.type === "child_database").map((b) => bareId(b.id));
    } catch {
      /* not a page (or no read) — fall through to database fallback */
    }
    if (dbIds.length === 0) dbIds = [rootId];

    const ens: string[] = [];
    let databases = 0;
    let truncated = false;
    const CAP = 3000;
    for (const dbId of dbIds) {
      let db: { properties?: Record<string, { type: string }> };
      try {
        db = await notionFetch(token, `/databases/${dbId}`);
      } catch {
        continue; // block was not actually a queryable database
      }
      databases++;
      const props = db.properties ?? {};
      const titleProp = Object.keys(props).find((k) => props[k].type === "title") ?? "Name";
      let cursor: string | undefined;
      for (let page = 0; page < 40; page++) {
        const res: { results?: any[]; has_more?: boolean; next_cursor?: string } = await notionFetch(
          token,
          `/databases/${dbId}/query`,
          "POST",
          { page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) },
        );
        for (const row of res.results ?? []) {
          const rich = row.properties?.[titleProp]?.title ?? [];
          const en = rich
            .map((x: { plain_text?: string }) => x.plain_text ?? "")
            .join("")
            .trim();
          if (en) ens.push(en);
          if (ens.length >= CAP) {
            truncated = true;
            break;
          }
        }
        if (truncated || !res.has_more) break;
        cursor = res.next_cursor;
      }
      if (truncated) break;
    }

    const r = await ctx.runMutation(api.expressions.addBatchEn, {
      ens,
      serviceKey: process.env.OPENWORKS_SERVICE_KEY,
    });
    return { databases, found: ens.length, imported: r.added, truncated };
  },
});

export const approveAndExecute = action({
  args: { suggestionId: v.id("suggestions"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{ url: string } | null> => {
    await requireOwner(ctx, args.serviceKey);
    return applySuggestion(ctx, args.suggestionId);
  },
});

type Edit = Pick<Doc<"suggestions">, "pageId" | "content" | "contextBefore" | "contextAfter">;

async function applySuggestion(ctx: ActionCtx, suggestionId: Id<"suggestions">, edit?: Edit) {
  const suggestion = await ctx.runQuery(internal.suggestions.internalGetById, { suggestionId });
  if (!suggestion) throw new Error("Suggestion not found");
  const written = await writeSuggestion(ctx, suggestion, edit);
  await ctx.runMutation(internal.suggestions.markJobDoneIfAllResolved, { jobId: suggestion.jobId });
  return written;
}

// Null when somebody else has decided the edit or is writing it right now.
async function writeSuggestion(
  ctx: ActionCtx,
  suggestion: Doc<"suggestions">,
  edit: Edit = suggestion,
): Promise<{ url: string } | null> {
  const suggestionId = suggestion._id;
  const claim = await ctx.runMutation(internal.suggestions.claimWrite, { suggestionId });
  if (claim === null) return null;
  let approvedAt = claim;
  const setStatus = (status: "pending" | "executed", pageUrl?: string) =>
    ctx.runMutation(internal.suggestions.internalSetStatus, { suggestionId, approvedAt, status, pageUrl });
  const renew = async () => {
    const renewed = await ctx.runMutation(internal.suggestions.claimWrite, { suggestionId, renew: approvedAt });
    if (renewed === null) throw new Error("Edit was taken over");
    approvedAt = renewed;
  };
  let url: string;
  try {
    if (suggestion.action === "create") {
      const databaseId = notionPageId(edit.pageId);
      url = notionUrl(await createPage(ctx, databaseId, suggestion.topic.trim(), edit.content, renew, suggestion));
    } else {
      url = await insertMarkdown(ctx, edit, renew, suggestion);
    }
  } catch (error) {
    // Back to where it can be decided again. No client offers any other state.
    if (!(await setStatus("pending"))) return null;
    throw error;
  }
  return (await setStatus("executed", url)) ? { url } : null;
}

export const approveAllAndExecute = action({
  args: { jobId: v.id("jobs"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const pending = await ctx.runQuery(internal.suggestions.internalGetPendingByJob, { jobId: args.jobId });
    const failures: string[] = [];
    let duplicate: DuplicatePageError | undefined;
    for (const suggestion of pending) {
      try {
        await writeSuggestion(ctx, suggestion);
      } catch (e) {
        if (e instanceof DuplicatePageError) duplicate ??= e;
        failures.push(`${suggestion.pageName}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    // Stays at 'suggested' while an edit that failed waits to be tried again.
    await ctx.runMutation(internal.suggestions.markJobDoneIfAllResolved, {
      jobId: args.jobId,
    });
    const count = `${failures.length} of ${pending.length} not written.`;
    if (duplicate) throw new ConvexError({ ...duplicate.data, message: `${count} ${duplicate.data.message}` });
    if (failures.length) throw new Error(`${count} ${failures[0]}`);
  },
});

// Import a whole Notion page's text blocks as insights (e.g. a personal memo /
// temp-insights page). Every to-do, quote, list item, toggle, callout and
// paragraph becomes one insight row (status "new", so the worker enriches it
// and proposes its proper home). Attribution lines ("— author") are
// skipped; dedup happens in insights.addBatchTexts.
export const importInsightsFromNotion = action({
  args: { pageId: v.string(), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{ found: number; imported: number; skipped: number }> => {
    await requireOwner(ctx, args.serviceKey);
    const token = await notionToken(ctx);
    const rootId = bareId(args.pageId);
    const blocks = await fetchAllBlocks(token, rootId);
    const TYPES = new Set([
      "to_do",
      "quote",
      "bulleted_list_item",
      "numbered_list_item",
      "paragraph",
      "toggle",
      "callout",
    ]);
    const texts: string[] = [];
    for (const b of blocks) {
      if (!TYPES.has(b.type)) continue;
      const t = extractBlockText(b).trim();
      if (!t || t.startsWith("—")) continue;
      texts.push(t);
    }
    const r: { added: number; skipped: number } = await ctx.runMutation(api.insights.addBatchTexts, {
      texts,
      origin: "notion",
      serviceKey: process.env.OPENWORKS_SERVICE_KEY,
    });
    return { found: texts.length, imported: r.added, skipped: r.skipped };
  },
});

// Both clients treat a successful response as confirmation that the quote landed.
export const placeInsight = action({
  args: { insightId: v.id("insights"), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{ url: string }> => {
    await requireOwner(ctx, args.serviceKey);
    const claim = { id: args.insightId, token: crypto.randomUUID() };
    const edit = await ctx.runMutation(internal.insights.claimPlacement, claim);
    const finish = (placed: boolean) => ctx.runMutation(internal.insights.finishPlacement, { ...claim, placed });
    let url: string;
    try {
      url = await insertMarkdown(
        ctx,
        edit,
        async () => {
          await ctx.runMutation(internal.insights.renewPlacement, claim);
        },
        edit,
      );
    } catch (error) {
      await finish(false);
      throw error;
    }
    if (!(await finish(true))) throw new Error("The insight changed during the write. Check the page in Notion.");
    return { url };
  },
});

export const searchPages = action({
  args: {
    query: v.string(),
    pageSize: v.optional(v.number()),
    forSuggestion: v.optional(v.boolean()),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const token = args.forSuggestion
      ? (await ctx.runQuery(internal.connectors.suggestionOutput, {})).token
      : await notionToken(ctx);

    const data = await notionFetch(token, "/search", "POST", {
      query: args.query,
      filter: { value: "page", property: "object" },
      page_size: args.pageSize ?? 5,
    });

    const results = data.results as Record<string, unknown>[];
    return results.map((page: Record<string, unknown>) => {
      let title = "Untitled";
      // Try properties.title
      const props = page.properties as Record<string, Record<string, unknown>> | undefined;
      if (props) {
        for (const key of Object.keys(props)) {
          const prop = props[key];
          if (prop.type === "title") {
            const titleArr = prop.title as { plain_text?: string }[] | undefined;
            if (titleArr) {
              title = titleArr.map((t) => t.plain_text ?? "").join("") || title;
            }
            break;
          }
        }
      }
      // Fallback: child_page.title
      if (title === "Untitled") {
        const cp = page.child_page as { title?: string } | undefined;
        if (cp?.title) title = cp.title;
      }
      // Fallback: extract from URL
      if (title === "Untitled" && page.url) {
        const urlStr = page.url as string;
        const match = urlStr.match(/notion\.so\/(.+)-[a-f0-9]{32}$/);
        if (match) title = decodeURIComponent(match[1].replace(/-/g, " "));
      }
      const id = page.id as string;
      const url = page.url as string;
      return { title, id, url };
    });
  },
});

export const fetchPageBlocks = action({
  args: {
    pageId: v.string(),
    pageSize: v.optional(v.number()),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const token = await notionToken(ctx);

    const cleanPageId = bareId(args.pageId);
    const blocks = await fetchAllBlocks(token, cleanPageId);
    return blocks.map((block) => {
      const type = block.type as string;
      const text = extractBlockText(block);
      const url = type === "bookmark" ? (((block[type] as Record<string, unknown>)?.url as string) ?? "") : "";
      return { id: block.id as string, type, text, url };
    });
  },
});

const OPAQUE = new Set(["child_page", "child_database", "table", "synced_block"]);

// Blocks under a toggle, a list item or a column, in page order.
async function nestedBlocks(token: string, pageId: string, top?: PageBlock[]) {
  const out: { block: PageBlock; parent: string }[] = [];
  let budget = 40;
  const walk = async (parent: string, depth: number, blocks: PageBlock[]) => {
    for (const b of blocks) {
      out.push({ block: b, parent });
      if (b.has_children && depth < 3 && budget > 0 && !OPAQUE.has(b.type)) {
        budget--;
        await walk(b.id, depth + 1, await fetchAllBlocks(token, b.id));
      }
    }
  };
  await walk(pageId, 0, top ?? (await fetchAllBlocks(token, pageId)));
  return out;
}

const notionUrl = (pageId: string, blockId?: string) =>
  `https://www.notion.so/${bareId(pageId)}${blockId ? `#${bareId(blockId)}` : ""}`;

type NotionPage = {
  id: string;
  url: string;
  archived?: boolean;
  in_trash?: boolean;
  properties?: Record<string, { type: string; title?: { plain_text: string }[] }>;
};

const pageTitle = (page: NotionPage) =>
  Object.values(page.properties ?? {})
    .find((p) => p.type === "title")
    ?.title?.map((t) => t.plain_text)
    .join("") ?? "";

async function sameTitlePage(token: string, title: string): Promise<{ id: string; url: string } | null> {
  const want = notionTitle(title);
  let cursor: string | undefined;
  do {
    const found = await notionFetch(token, "/search", "POST", {
      query: title.trim().replace(/\s+/g, " "),
      filter: { property: "object", value: "page" },
      page_size: 100,
      start_cursor: cursor,
    });
    const hit = (found.results as NotionPage[]).find(
      (p) => !p.archived && !p.in_trash && notionTitle(pageTitle(p)) === want,
    );
    if (hit) return { id: hit.id, url: hit.url };
    cursor = found.has_more ? found.next_cursor : undefined;
  } while (cursor);
  return null;
}

class DuplicatePageError extends ConvexError<{ code: "duplicatePage"; message: string; url: string }> {
  constructor(title: string, url: string) {
    const message = `A page titled "${title}" already exists.`;
    super({ code: "duplicatePage", message, url });
    // Workflow steps store the message as plain text. Clients receive data.
    this.message = `${message} ${url}`;
  }
}

// A rate limit can outlast a claim or a change of workspace. Check both
// before each write, even when the page was already read for context.
function pageAccess(ctx: ActionCtx, pageId: string, checkClaim: () => Promise<void>, draft?: Draft, create = false) {
  let checkedRoot: string | undefined;
  const read = async () => {
    if (!draft) return notionToken(ctx, pageId);
    const output = await ctx.runQuery(internal.connectors.suggestionOutput, {});
    requireDraftConnection(output, draft);
    const { token, config } = output;
    if (create || config.rootPageId === checkedRoot) assertWritable(config, pageId);
    else {
      await checkPage(token, config, pageId);
      checkedRoot = config.rootPageId;
    }
    if (create && (!config.databaseId || notionId(config.databaseId) !== notionId(pageId)))
      throw new Error("Check the Notion database in Settings");
    return token;
  };
  const write = async () => {
    const token = await read();
    await checkClaim();
    return token;
  };
  return { read, write };
}

async function createPage(
  ctx: ActionCtx,
  databaseId: string,
  title: string,
  markdown: string,
  checkClaim: () => Promise<void>,
  draft?: Draft,
): Promise<string> {
  const access = pageAccess(ctx, databaseId, checkClaim, draft, true);
  const token = await access.read();
  const existing = await sameTitlePage(token, title);
  if (existing) throw new DuplicatePageError(title, existing.url || notionUrl(existing.id));
  const db = await notionFetch(token, `/databases/${databaseId}`);
  const titleProp = Object.entries(db.properties as Record<string, { type: string }>).find(
    ([, p]) => p.type === "title",
  )?.[0];
  if (!titleProp) throw new Error("database has no title property");
  const page = await notionFetch(access.write, "/pages", "POST", {
    parent: { database_id: databaseId },
    properties: { [titleProp]: { title: [{ type: "text", text: { content: title } }] } },
    children: markdownToBlocks(markdown),
  });
  return page.id as string;
}

async function insertionPoint(token: string, pageId: string, edit: Edit) {
  let parent = pageId;
  let siblings = await fetchAllBlocks(token, pageId);
  const before = contextLines(edit.contextBefore).reverse();
  const after = contextLines(edit.contextAfter);
  let match = matchContext(siblings, before, after);
  if (!match?.closest && (before.length || after.length) && siblings.some((b) => b.has_children)) {
    const all = await nestedBlocks(token, pageId, siblings);
    match = matchContext(
      all.map((entry) => entry.block),
      before,
      after,
    );
    if (match) {
      // Notion's "after" must name a child of the parent we write to.
      // A flattened list's previous block might be in another column.
      const anchor = all[match.index];
      parent = anchor.parent;
      siblings = all.filter((entry) => entry.parent === parent).map((entry) => entry.block);
      match.index = siblings.indexOf(anchor.block);
    }
  }
  let end = siblings.length - 1;
  while (end >= 0 && closesPage(siblings[end])) end--;
  const index = match ? Math.min(match.index - (match.preceding ? 0 : 1), end) : end;
  return { parent, anchor: siblings[index]?.id, first: index < 0 && siblings.length > 0 };
}

async function insertMarkdown(
  ctx: ActionCtx,
  edit: Edit,
  checkClaim: () => Promise<void>,
  draft?: Draft,
): Promise<string> {
  const pageId = notionPageId(edit.pageId);
  const access = pageAccess(ctx, pageId, checkClaim, draft);
  const token = await access.read();
  const { parent, anchor, first } = await insertionPoint(token, pageId, edit);

  // The older API only supports "after". Use the start position to keep
  // a page's original footer intact when there is no preceding block.
  const position = first ? { position: { type: "start" } } : { after: anchor };
  const result: { results?: { id: string }[] } = await notionFetch(
    access.write,
    `/blocks/${parent}/children`,
    "PATCH",
    { children: markdownToBlocks(edit.content), ...position },
    first ? "2026-03-11" : NOTION_VERSION,
  );
  // An append response can also contain the block we inserted after.
  const blockId = result.results?.find((block) => block.id !== anchor)?.id;
  return notionUrl(pageId, blockId);
}

function blocksAsMarkdown(blocks: Record<string, unknown>[]) {
  let markdown = "";
  for (const block of blocks) {
    const type = block.type as string;
    const content = block[type] as Record<string, unknown> | undefined;
    const text = extractBlockText(block);
    if (type === "divider") markdown += "---\n\n";
    else if (type === "child_database") markdown += "[Database]\n\n";
    else if (type === "breadcrumb") markdown += "[Breadcrumb]\n\n";
    else if (type === "bookmark" && content?.url) markdown += `[Link](${content.url})\n\n`;
    else if (type === "bulleted_list_item") markdown += "- " + text + "\n";
    else if (type === "numbered_list_item") markdown += "1. " + text + "\n";
    else if (type === "to_do") markdown += `- [${content?.checked ? "x" : " "}] ${text}\n`;
    else if (type === "quote") markdown += "> " + text + "\n\n";
    else if (/^heading_[123]$/.test(type)) markdown += "#".repeat(Number(type.at(-1))) + " " + text + "\n\n";
    else if (type === "paragraph" && text.trim()) {
      const runs = content?.rich_text as { plain_text?: string; href?: string | null }[];
      markdown +=
        runs.map((t) => (t.href ? `[${t.plain_text ?? ""}](${t.href})` : (t.plain_text ?? ""))).join("") + "\n\n";
    } else if (text.trim()) markdown += text + "\n\n";
  }
  return markdown;
}

export const fetchPageAsMarkdown = action({
  args: {
    pageId: v.string(),
    forSuggestion: v.optional(v.boolean()),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<string> => {
    await requireOwner(ctx, args.serviceKey);
    const id = notionPageId(args.pageId);
    const output = args.forSuggestion ? await ctx.runQuery(internal.connectors.suggestionOutput, {}) : null;
    const token = output?.token ?? (await notionToken(ctx));
    if (output) await checkPage(token, output.config, id);
    return blocksAsMarkdown(await fetchAllBlocks(token, id));
  },
});

export async function runWorkflowNotion(
  ctx: ActionCtx,
  operation: string,
  params: Record<string, string>,
  checkClaim: () => Promise<void>,
): Promise<string> {
  const { databaseId } = await ctx.runQuery(internal.connectors.notionConfig, {});
  if (operation === "createPage") {
    if (!databaseId) throw new Error("Configure a Notion database in Settings");
    return notionUrl(await createPage(ctx, notionPageId(databaseId), params.title, params.markdown, checkClaim));
  }
  const id = notionPageId(params.page);
  if (operation === "readPage") {
    const blocks = await nestedBlocks(await notionToken(ctx), id);
    return blocksAsMarkdown(blocks.map(({ block }) => block)).trimEnd();
  }
  if (operation !== "append") throw new Error(`Unknown Notion operation: ${operation}`);
  await insertMarkdown(ctx, { pageId: id, content: params.markdown }, checkClaim);
  return notionUrl(id);
}

export const getDatabaseDetails = action({
  args: { dbIds: v.array(v.string()), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const token = await notionToken(ctx);
    const results = [];
    for (const dbId of args.dbIds) {
      const cleanId = bareId(dbId);
      try {
        const db = await notionFetch(token, `/databases/${cleanId}`);
        results.push({ id: dbId, title: db.title?.[0]?.plain_text || "Untitled" });
      } catch (e: any) {
        results.push({ id: dbId, error: e.message });
      }
    }
    return results;
  },
});

export const queryDatabasePages = action({
  args: { dbIds: v.array(v.string()), serviceKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const token = await notionToken(ctx);
    const results = [];
    for (const dbId of args.dbIds) {
      const cleanId = bareId(dbId);
      try {
        const db = await notionFetch(token, `/databases/${cleanId}`);
        const props = db.properties ?? {};
        const titleProp = Object.keys(props).find((k) => props[k].type === "title") ?? "Name";
        const queryRes = await notionFetch(token, `/databases/${cleanId}/query`, "POST", { page_size: 100 });
        const pages = (queryRes.results || []).map((page: any) => {
          const rich = page.properties?.[titleProp]?.title ?? [];
          const title = rich
            .map((x: any) => x.plain_text ?? "")
            .join("")
            .trim();
          return { id: page.id, title, url: page.url };
        });
        results.push({ databaseId: dbId, title: db.title?.[0]?.plain_text || "Untitled", pages });
      } catch (e: any) {
        results.push({ databaseId: dbId, error: e.message });
      }
    }
    return results;
  },
});

export const getPageParent = action({
  args: {
    pageId: v.string(),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const token = await notionToken(ctx);
    const cleanId = bareId(args.pageId);
    try {
      const res = await notionFetch(token, `/pages/${cleanId}`);
      return { id: res.id, type: "page", parent: res.parent, properties: res.properties };
    } catch (e: any) {
      const res = await notionFetch(token, `/databases/${cleanId}`);
      return { id: res.id, type: "database", parent: res.parent, title: res.title };
    }
  },
});
