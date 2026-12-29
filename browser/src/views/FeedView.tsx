import { useEffect, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { isOpenEdit, type RejectReason } from "@openworks/domain";
import { Archive, ArrowUpRight, Check, Link2, X } from "lucide-react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Md } from "../components/markdown";
import { useNotionTab, type OpenNotion } from "../shared/useNotionTab.tsx";
import { RejectReasonPicker } from "../shared/RejectReasonPicker.tsx";
import { useUiText } from "../shared/useUiText.ts";

// The Feed: one item per screen, read from the top, moved through by
// scrolling. A page shows the whole summary, never clipped, with its pending
// Notion edits to apply or reject, and Open, Original and Archive below.

type Page = FunctionReturnType<typeof api.feed.list>;
type Row = Page["items"][number];

const PAGE = 12;

function ago(at: number): string {
  const minutes = Math.round((Date.now() - at) / 60000);
  if (minutes < 60) return `${Math.max(1, minutes)}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

export function FeedView({ onOpen }: { onOpen: (tab: string, item?: string) => void }) {
  const { openNotion, notionLink } = useNotionTab();
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined]);
  const [gone, setGone] = useState<Set<string>>(new Set());
  return (
    <div className="flex h-[calc(100dvh-8rem)] flex-col">
      {notionLink}
      <div className="min-h-0 flex-1 snap-y snap-mandatory overflow-y-auto">
        {cursors.map((cursor, i) => (
          <FeedPage
            key={cursor ?? "first"}
            cursor={cursor}
            gone={gone}
            onGone={(key) => setGone((prev) => new Set(prev).add(key))}
            onOpen={onOpen}
            openNotion={openNotion}
            onNext={i === cursors.length - 1 ? (next) => setCursors((prev) => [...prev, next]) : undefined}
          />
        ))}
      </div>
    </div>
  );
}

function FeedPage({
  cursor,
  gone,
  onGone,
  onOpen,
  openNotion,
  onNext,
}: {
  cursor: string | undefined;
  gone: Set<string>;
  onGone: (key: string) => void;
  onOpen: (tab: string, item?: string) => void;
  openNotion: OpenNotion;
  onNext?: (cursor: string) => void;
}) {
  const { t } = useUiText();
  const page = useQuery(api.feed.list, { limit: PAGE, ...(cursor ? { cursor } : {}) });
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = end.current;
    const next = page?.cursor;
    if (!el || !next || !onNext) return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && onNext(next), { rootMargin: "200% 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [page?.cursor, onNext]);
  if (page === undefined) return cursor ? null : <p className="p-8 text-center text-ink-3">{t("loading")}</p>;
  const rows = page.items.filter((r) => !gone.has(r.key));
  if (!cursor && rows.length === 0) return <p className="p-8 text-center text-ink-3">{t("nothingNew")}</p>;
  return (
    <>
      {rows.map((row) => (
        <FeedItem key={row.key} row={row} onOpen={onOpen} openNotion={openNotion} onGone={() => onGone(row.key)} />
      ))}
      <div ref={end} />
    </>
  );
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
  const { t } = useUiText();
  const archiveJob = useMutation(api.jobs.archive);
  const setInsightStatus = useMutation(api.insights.setStatus);
  const place = useAction(api.notion.placeInsight);
  const approve = useAction(api.notion.approveAndExecute);
  const updateStatus = useMutation(api.suggestions.updateStatus);
  const { jobId, insightId } = row;
  const edits = useQuery(api.suggestions.listByJob, jobId && row.notion ? { jobId } : "skip");
  const pending = (edits ?? []).filter((s) => isOpenEdit(s));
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
        <div className="space-y-3 text-[18px] leading-relaxed text-ink">
          {(row.lines ?? []).map((line, i) => (
            <div key={i}>
              <Md>{line}</Md>
            </div>
          ))}
        </div>
        {pending.length > 0 && (
          <div className="flex flex-col gap-3">
            <p className="mono text-[13px] text-ink-3">
              {t("edits")} · {pending.length}
            </p>
            {pending.slice(0, 2).map((s) => (
              <Edit key={s._id} edit={s} busy={busy} onDecide={(decision) => decide(decision, s._id)} />
            ))}
            {pending.length > 2 && row.open && (
              <button
                onClick={() => onOpen(row.open!.tab, row.open!.item)}
                className="self-start text-[14px] text-ink-3 underline underline-offset-2 hover:text-ink"
              >
                {t("moreEdits", pending.length - 2)}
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
