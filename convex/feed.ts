import { v } from "convex/values";
import { asUiLanguage, feedCard, isOpenEdit, type CardBlock } from "@openworks/domain";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type QueryCtx } from "./_generated/server";
import { visibleEdits } from "./suggestions";
import { matchesNotion, notionScope, type NotionScope } from "./connectors";
import { requireOwner } from "./auth";

// One page of the Feed: a summarized item that still waits on the owner, or an
// insight whose Notion placement does. `open` is where the full item lives; the
// feed carries only enough to read it on one screen.
export type FeedItem = {
  key: string;
  kind: "job" | "insight";
  island: string;
  at: number;
  title: string;
  subtitle?: string;
  lines?: string[];
  open?: { tab: string; item?: string };
  jobId?: Id<"jobs">;
  insightId?: Id<"insights">;
  inputSource?: { emailId?: string; url: string };
  // Notion edits still pending on the item.
  notion?: number;
  figure?: Doc<"jobs">["figure"];
  image?: string;
  roles?: Doc<"jobs">["cardRoles"];
  formula?: string;
  formulaNote?: string;
  visualCaption?: string;
  insight?: string;
  place?: { pageName: string; content: string; contextBefore?: string; contextAfter?: string };
  card?: CardBlock[];
};

const KINDS: Record<string, { label: string; island: string }> = {
  paper: { label: "Paper", island: "research" },
  article: { label: "Article", island: "productivity" },
  newsletter: { label: "Newsletter", island: "productivity" },
};

const firstLine = (text: string) =>
  text
    .split("\n")
    .find((l) => l.trim())
    ?.trim()
    .slice(0, 160) ?? "";

type JobKind = "paper" | "article" | "newsletter";
type Source =
  { type: "insight"; key: "insight" } | { type: JobKind; key: JobKind | `${JobKind}:unset`; archived?: false };
type Mark = { at: number; ids: string[] };
type Cursor = Partial<Record<Source["key"], Mark | null>>;

function jobSources(type: JobKind): Source[] {
  // Jobs saved without an archive flag have their own unarchived index range.
  return [
    { type, key: type, archived: false },
    { type, key: `${type}:unset` },
  ];
}

function readCursor(raw: string | undefined, sources: Source[]): { cursor: Cursor; before?: number } {
  const cursor: Cursor = {};
  if (!raw) return { cursor };
  try {
    const value = JSON.parse(raw);
    // A phone can still have a timestamp from a page loaded before the update.
    if (Number.isFinite(value)) return { cursor, before: value };
    for (const { key } of sources) {
      const mark = value?.[key];
      if (mark === null || (Number.isFinite(mark?.at) && Array.isArray(mark.ids))) cursor[key] = mark;
    }
  } catch {
    return { cursor: {} };
  }
  return { cursor };
}

async function* unread(ctx: QueryCtx, source: Source, mark?: Mark, before = Number.MAX_SAFE_INTEGER) {
  const rows =
    source.type === "insight"
      ? ctx.db.query("insights").withIndex("by_status_createdAt", (q) => {
          const suggested = q.eq("status", "suggested");
          return mark ? suggested.lte("createdAt", mark.at) : suggested.lt("createdAt", before);
        })
      : ctx.db.query("jobs").withIndex("by_type_archived_createdAt", (q) => {
          const active = q.eq("type", source.type).eq("archived", source.archived);
          return mark ? active.lte("createdAt", mark.at) : active.lt("createdAt", before);
        });
  const seen = new Set(mark?.ids);
  for await (const row of rows.order("desc")) {
    if (row.createdAt === mark?.at && seen.has(row._id)) continue;
    yield row;
  }
}

async function scanPage(ctx: QueryCtx, sources: Source[], limit: number, raw?: string) {
  const { cursor, before } = readCursor(raw, sources);
  const streams = await Promise.all(
    sources
      .filter(({ key }) => cursor[key] !== null)
      .map(async (source) => {
        const rows = unread(ctx, source, cursor[source.key] ?? undefined, before);
        return { key: source.key, rows, head: (await rows.next()).value };
      }),
  );

  // Only advance the newest source. Even an unsummarized job can have a
  // newer summary behind it than the first row of another source.
  const page: (Doc<"jobs"> | Doc<"insights">)[] = [];
  for (let scanned = 0; scanned < limit * 4 && page.length < limit; scanned++) {
    let newest: (typeof streams)[number] | undefined;
    for (const stream of streams) {
      if (stream.head && (!newest?.head || stream.head.createdAt > newest.head.createdAt)) newest = stream;
    }
    if (!newest?.head) break;
    const head = newest.head;
    const mark = cursor[newest.key];
    if (mark?.at === head.createdAt) mark.ids.push(head._id);
    else cursor[newest.key] = { at: head.createdAt, ids: [head._id] };
    if ("text" in head || head.tldr?.length) page.push(head);
    newest.head = (await newest.rows.next()).value;
  }

  for (const { key, rows, head } of streams) {
    if (!head) {
      cursor[key] = null;
      continue;
    }
    // Bound even untouched sources so new arrivals stay above this page.
    // Only an import split at the same timestamp needs its earlier ids.
    if (cursor[key]?.at !== head.createdAt) cursor[key] = { at: head.createdAt, ids: [] };
    await rows.return();
  }
  return { page, cursor: streams.some((s) => s.head) ? JSON.stringify(cursor) : null };
}

export const list = query({
  args: {
    today: v.optional(v.string()),
    limit: v.optional(v.number()),
    cursor: v.optional(v.string()),
    mix: v.optional(v.boolean()),
    island: v.optional(v.string()),
    serviceKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.serviceKey);
    const limit = Math.max(1, Math.min(Math.floor(args.limit ?? 12), 40));
    const settings = await ctx.db.query("appSettings").first();
    const lang = asUiLanguage(settings?.uiLanguage);
    const want = (island: string) => !args.island || args.island === island;

    const sources: Source[] = [];
    if (want("research")) sources.push(...jobSources("paper"));
    if (want("productivity"))
      sources.push(...jobSources("article"), ...jobSources("newsletter"), { type: "insight", key: "insight" });
    const { page, cursor } = await scanPage(ctx, sources, limit, args.cursor);
    const scope = await notionScope(ctx);

    const items: FeedItem[] = [];
    for (const r of page) {
      if ("url" in r) {
        items.push(await jobRow(ctx, r, KINDS[r.type!], scope));
        continue;
      }
      items.push({
        key: `insight:${r._id}`,
        kind: "insight",
        island: "productivity",
        at: r.createdAt,
        title: firstLine(r.text) || "[image]",
        subtitle: r.source ?? "Insight",
        image: r.imageId ? ((await ctx.storage.getUrl(r.imageId)) ?? undefined) : undefined,
        lines: r.interpretation ? [r.text, r.interpretation] : [r.text],
        open: { tab: "insights" },
        insightId: r._id,
        ...(r.notionPageId && r.notionContent && scope && matchesNotion(scope, r)
          ? {
              place: {
                pageName: r.notionPageName ?? "Notion",
                content: r.notionContent,
                contextBefore: r.notionContextBefore,
                contextAfter: r.notionContextAfter,
              },
            }
          : {}),
      });
    }

    return {
      upcoming: [] as FeedItem[],
      items: items.map((item) => {
        const card = feedCard(item, lang);
        return card ? { ...item, card } : item;
      }),
      shorts: [] as FeedItem[],
      more: cursor !== null,
      cursor,
    };
  },
});

async function jobRow(
  ctx: QueryCtx,
  j: Doc<"jobs">,
  kind: (typeof KINDS)[string],
  scope: NotionScope | null,
): Promise<FeedItem> {
  const edits = await visibleEdits(ctx, j._id, scope);
  const screenshot = j.imageIds?.[0] ?? j.imageId;
  const image = !j.figure && screenshot ? await ctx.storage.getUrl(screenshot) : null;
  return {
    key: `job:${j._id}`,
    kind: "job",
    island: kind.island,
    at: j.createdAt,
    title: j.title || j.url,
    subtitle: kind.label,
    lines: j.tldr?.slice(0, 3),
    figure: j.figure,
    image: image ?? undefined,
    ...(j.type === "paper"
      ? {
          roles: j.cardRoles,
          visualCaption: j.visualCaption,
          formula: j.figure ? undefined : j.cardFormula,
          formulaNote: j.figure ? undefined : j.cardFormulaNote,
        }
      : {}),
    insight: j.insight,
    open: { tab: j.type!, item: j._id },
    jobId: j._id,
    inputSource: { emailId: j.emailId, url: j.url },
    notion: edits.filter((s) => isOpenEdit(s)).length,
  };
}
