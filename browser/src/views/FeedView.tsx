import { useCallback, useEffect, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { feedCard, isOpenEdit, type RejectReason } from "@openworks/domain";
import { Archive, ArrowUpRight, Check, Link2, X } from "lucide-react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Md } from "../components/markdown";
import { useNotionTab, type OpenNotion } from "../shared/useNotionTab.tsx";
import { RejectReasonPicker } from "../shared/RejectReasonPicker.tsx";
import { StoryPicture } from "../shared/StoryPicture";
import { useUiText } from "../shared/useUiText.ts";

// The Feed: one item per screen, read from the top, moved through by
// scrolling. A page shows the whole summary, never clipped, with its pending
// Notion edits to apply or reject, and Open, Original and Archive below.

type Page = FunctionReturnType<typeof api.feed.list>;
type Row = Page["items"][number];
// A pending batch can still show rows displaced by a live update.
type Batch = { cursor?: string; items: Row[]; next?: string | null };

const PAGE = 12;

function ago(at: number): string {
  const minutes = Math.round((Date.now() - at) / 60000);
  if (minutes < 60) return `${Math.max(1, minutes)}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

function updateBatches(batches: Batch[], cursor: string | undefined, page: Page): Batch[] {
  const index = batches.findIndex((batch) => batch.cursor === cursor);
  const previous = batches[index];
  if (!previous || (previous.items === page.items && previous.next === page.cursor)) return batches;
  const updated: Batch[] = [...batches.slice(0, index), { cursor, items: page.items, next: page.cursor ?? null }];
  if (!page.cursor) return updated;

  // A live page can grow into the next one after an archive. Rejoin the
  // loaded pages at the last overlap so redundant subscriptions can close.
  const keys = new Set(page.items.map((row) => row.key));
  for (let i = batches.length - 1; i > index; i--) {
    const next = batches[i];
    if (next.cursor === page.cursor || (next.next !== undefined && next.items.some((row) => keys.has(row.key)))) {
      return updated.concat(batches.slice(i));
    }
  }

  // A new summary can push rows past the boundary. Keep those rows and
  // the loaded tail in place until the query for the gap catches up.
  const rest = batches.slice(index + 1);
  const pending = rest[0]?.next === undefined ? rest.shift() : undefined;
  const oldest = page.items.at(-1)?.at ?? Infinity;
  const displaced = [...previous.items, ...(pending?.items ?? [])].filter(
    (row) => row.at <= oldest && !keys.has(row.key),
  );
  if (index === batches.length - 1 && !displaced.length) return updated;
  return [...updated, { cursor: page.cursor, items: displaced }, ...rest];
}

export function FeedView({ onOpen }: { onOpen: (tab: string, item?: string) => void }) {
  const { openNotion, notionLink } = useNotionTab();
  const { t } = useUiText();
  const [batches, setBatches] = useState<Batch[]>([{ items: [] }]);
  const [gone, setGone] = useState<Set<string>>(new Set());
  const receive = useCallback((cursor: string | undefined, page: Page) => {
    setBatches((prev) => updateBatches(prev, cursor, page));
  }, []);

  const rows = new Map<string, Row>();
  for (const { items } of batches) {
    for (const row of items) {
      if (!gone.has(row.key) && !rows.has(row.key)) rows.set(row.key, row);
    }
  }
  const { next, items } = batches[batches.length - 1];
  const empty = !items.some((row) => !gone.has(row.key));
  const loading = next || batches.some((batch) => batch.next === undefined);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!next) return;
    const advance = () =>
      setBatches((prev) => (prev.at(-1)?.next === next ? [...prev, { cursor: next, items: [] }] : prev));
    if (empty) return advance();
    const el = end.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && advance(), { rootMargin: "200% 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [next, empty]);
  return (
    <div className="flex h-[calc(100dvh-8rem)] flex-col">
      {notionLink}
      <div className="min-h-0 flex-1 snap-y snap-mandatory overflow-y-auto">
        {batches.map(({ cursor }) => (
          <FeedSubscription key={cursor ?? "first"} cursor={cursor} receive={receive} />
        ))}
        {[...rows.values()]
          .sort((a, b) => b.at - a.at)
          .map((row) => (
            <FeedItem
              key={row.key}
              row={row}
              onOpen={onOpen}
              openNotion={openNotion}
              onGone={() => setGone((prev) => new Set(prev).add(row.key))}
            />
          ))}
        {!rows.size && <p className="p-8 text-center text-ink-3">{t(loading ? "loading" : "nothingNew")}</p>}
        <div ref={end} />
      </div>
    </div>
  );
}

function FeedSubscription({
  cursor,
  receive,
}: {
  cursor?: string;
  receive: (cursor: string | undefined, page: Page) => void;
}) {
  const page = useQuery(api.feed.list, { limit: PAGE, ...(cursor ? { cursor } : {}) });
  useEffect(() => {
    if (page) receive(cursor, page);
  }, [cursor, page, receive]);
  return null;
}

function FeedItem({
  row,
  onOpen,
  openNotion,
  onGone,
}: {
  row: Row;
  onOpen: (tab: string, item?: string) => void;
  openNotion: OpenNotion;
  onGone: () => void;
}) {
  const { t, lang } = useUiText();
  const archiveJob = useMutation(api.jobs.archive);
  const setInsightStatus = useMutation(api.insights.setStatus);
  const place = useAction(api.notion.placeInsight);
  const approve = useAction(api.notion.approveAndExecute);
  const updateStatus = useMutation(api.suggestions.updateStatus);
  const { jobId, insightId } = row;
  const edits = useQuery(api.suggestions.listByJob, jobId && row.notion ? { jobId } : "skip");
  const pending = (edits ?? []).filter((s) => isOpenEdit(s));
  const story = row.kind === "job" && (row.subtitle === "Newsletter" || row.subtitle === "Article");
  const card = story ? (row.card ?? feedCard(row, lang)) : undefined;
  const picture = row.figure ?? card?.find((b) => b.type === "figure");
  const roles = card?.find((b) => b.type === "roles");
  const prose = card?.flatMap((b) => (b.type === "text" ? [b.text] : [])) ?? row.lines ?? [];
  const slots = card?.find((b) => b.type === "diffs")?.show ?? (picture && roles ? 1 : 2);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const decide = async (decision: Decision | "dismiss", suggestionId?: Id<"suggestions">) => {
    setError(null);
    setBusy(true);
    try {
      if (decision === "apply") {
        await openNotion(() => (suggestionId ? approve({ suggestionId }) : place({ insightId: insightId! })));
      } else if (suggestionId && decision !== "dismiss") {
        await updateStatus({ suggestionId, status: "rejected", reason: decision });
      } else if (insightId) {
        await setInsightStatus({
          id: insightId,
          status: "dismissed",
          ...(decision === "dismiss" ? {} : { reason: decision }),
        });
      }
      if (insightId) onGone();
    } catch {
      setError(t(decision === "apply" ? "notionFailed" : "decisionFailed"));
    } finally {
      setBusy(false);
    }
  };
  const url = row.inputSource?.url;
  return (
    <section className="flex min-h-full snap-start flex-col break-words px-4 py-3 sm:px-8" aria-label={row.title}>
      <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-5">
        <header className="text-center">
          <p className="mono text-[13px] text-ink-3">{[row.subtitle, ago(row.at)].filter(Boolean).join(" · ")}</p>
          <h2 className="serif mt-2 text-[30px] leading-tight text-ink">{row.title}</h2>
        </header>
        {picture && <StoryPicture key={picture.url} picture={picture} compact />}
        {prose.length > 0 && (
          <div className="space-y-3 text-[18px] leading-relaxed text-ink">
            {prose.map((line, i) => (
              <div key={i}>
                <Md>{line}</Md>
              </div>
            ))}
          </div>
        )}
        {roles && (
          <ul className="space-y-2">
            {roles.items.map(({ label, color, text }) => (
              <li key={label} className="flex items-baseline gap-3 text-base leading-relaxed text-ink">
                <span
                  className="mono shrink-0 rounded-md px-1.5 py-0.5 text-xs"
                  style={{ backgroundColor: color + "24", color }}
                >
                  {label}
                </span>
                <div className="min-w-0">
                  <Md>{text}</Md>
                </div>
              </li>
            ))}
          </ul>
        )}
        {pending.length > 0 && (
          <div className="flex flex-col gap-3">
            <p className="mono text-[13px] text-ink-3">
              {t("edits")} · {pending.length}
            </p>
            {pending.slice(0, slots).map((s) => (
              <Edit key={s._id} edit={s} busy={busy} onDecide={(decision) => decide(decision, s._id)} />
            ))}
            {pending.length > slots && row.open && (
              <button
                onClick={() => onOpen(row.open!.tab, row.open!.item)}
                className="self-start text-[14px] text-ink-3 underline underline-offset-2 hover:text-ink"
              >
                {t("moreEdits", pending.length - slots)}
              </button>
            )}
          </div>
        )}
        {row.place && insightId && <Edit edit={row.place} busy={busy} onDecide={decide} />}
        {error && (
          <p role="alert" className="text-sm text-decline">
            {error}
          </p>
        )}
        <div className="mt-auto flex flex-wrap items-center justify-center gap-x-8 gap-y-2 pt-2">
          {row.open && (
            <Action label={t("open")} onClick={() => onOpen(row.open!.tab, row.open!.item)}>
              <ArrowUpRight size={20} />
            </Action>
          )}
          {url && (
            <Action label={t("original")} onClick={() => window.open(url, "_blank", "noopener")}>
              <Link2 size={20} />
            </Action>
          )}
          {jobId && (
            <Action
              label={t("archive")}
              onClick={() => {
                onGone();
                void archiveJob({ jobId });
              }}
            >
              <Archive size={20} />
            </Action>
          )}
          {insightId && (
            <Action
              label={t("dismiss")}
              disabled={busy}
              {...(row.place ? { onReject: decide } : { onClick: () => decide("dismiss") })}
            >
              <X size={20} />
            </Action>
          )}
        </div>
      </div>
    </section>
  );
}

type Decision = "apply" | RejectReason;

function Edit({
  edit,
  busy,
  onDecide,
}: {
  edit: { pageName: string; content: string };
  busy: boolean;
  onDecide: (decision: Decision) => void;
}) {
  const { t } = useUiText();
  return (
    <div className="rounded-xl border border-rule-light bg-paper/60 p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 flex-1 truncate text-[16px] font-medium text-ink">{edit.pageName}</p>
        <RejectReasonPicker
          disabled={busy}
          aria-label={t("reject")}
          onReject={onDecide}
          className="flex h-9 w-9 items-center justify-center rounded-full bg-decline text-paper disabled:opacity-40"
        >
          <X size={16} />
        </RejectReasonPicker>
        <button
          disabled={busy}
          aria-label={t("apply")}
          onClick={() => onDecide("apply")}
          className="flex h-9 w-9 items-center justify-center rounded-full bg-accept text-paper disabled:opacity-40"
        >
          <Check size={16} />
        </button>
        <div className="w-full min-w-0 text-[15px] text-ink-2">
          <Md>{edit.content}</Md>
        </div>
      </div>
    </div>
  );
}

function Action({
  label,
  children,
  ...action
}: {
  label: string;
  children: React.ReactNode;
  disabled?: boolean;
} & ({ onClick: () => void } | { onReject: (reason: RejectReason) => void })) {
  const className = "flex flex-col items-center gap-1 text-ink-2 hover:text-ink disabled:opacity-40";
  const content = (
    <>
      <span className="flex h-12 w-12 items-center justify-center rounded-full bg-ink/5">{children}</span>
      <span className="text-[13px]">{label}</span>
    </>
  );
  return "onReject" in action ? (
    <RejectReasonPicker className={className} title={label} {...action}>
      {content}
    </RejectReasonPicker>
  ) : (
    <button className={className} title={label} {...action}>
      {content}
    </button>
  );
}
