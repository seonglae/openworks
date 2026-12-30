import { useEffect, type ReactNode } from "react";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ArrowUpRight, GitBranch, GitPullRequest, Newspaper, type LucideIcon } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { MODES } from "../shared/modes";
import type { Mode } from "../shared/types";
import { BlockSkeleton, isModifiedClick } from "../shared/ui";
import { useUiText } from "../shared/useUiText";
import { PRLoadError } from "./PRView";
import type { PR, usePRData } from "./usePRData";

type Summary = FunctionReturnType<typeof api.dashboard.summary>;
type PRData = ReturnType<typeof usePRData>;

export function DashboardView({
  modes,
  hrefFor,
  onGo,
  prData,
}: {
  modes: typeof MODES;
  hrefFor: (mode: Mode, research?: string) => string;
  onGo: (mode: Mode, research?: string) => void;
  prData: PRData;
}) {
  const summary = useQuery(api.dashboard.summary, {});
  const { lang, t } = useUiText();
  const ko = lang === "ko";
  const { research, productivity } = summary ?? {};
  const link = (mode: Mode, label: ReactNode, slug?: string) => {
    if (!modes.some(({ key }) => key === mode)) return null;
    return (
      <a
        key={slug ?? mode}
        href={hrefFor(mode, slug)}
        onClick={(e) => {
          if (isModifiedClick(e)) return;
          e.preventDefault();
          onGo(mode, slug);
        }}
        className={`flex min-w-0 items-center gap-1 text-[13px] text-ink-2 hover:text-rust hover:underline ${slug ? "w-full" : ""}`}
      >
        {label}
        <ArrowUpRight aria-hidden size={14} className="shrink-0 text-ink-4" />
      </a>
    );
  };

  return (
    <div>
      <h1 className="serif mb-5 text-3xl tracking-tight">{t("dashboard")}</h1>
      <div className="grid gap-4 md:grid-cols-2">
        <Card
          title={ko ? "생산성" : "Productivity"}
          icon={Newspaper}
          links={(["newsletter", "article", "insights"] as const).map((mode) => link(mode, t(mode)))}
        >
          {productivity ? (
            <>
              <div className="grid grid-cols-2 gap-3">
                <Week label={t("newsletter")} week={productivity.newsletter} />
                <Week label={t("article")} week={productivity.article} />
              </div>
              <Stat
                label={ko ? "배치를 기다리는 인사이트" : "Insights awaiting placement"}
                value={`${productivity.insightsAwaiting}${productivity.insightsCapped ? "+" : ""}`}
              />
            </>
          ) : (
            <BlockSkeleton />
          )}
        </Card>
        <Card
          title={t("research")}
          icon={GitBranch}
          className="md:col-start-2 md:row-start-1 md:row-span-2"
          links={research?.recent.map(({ slug, title, label, at }) =>
            link(
              "research",
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-ink">{title}</span>
                <span className="mono text-[11px] text-ink-3">
                  {label} · {activityTime(at, lang)}
                </span>
              </span>,
              slug,
            ),
          )}
        >
          {research ? (
            <>
              <div>
                <Stat label={ko ? "프로젝트" : "Projects"} value={research.total} />
                <PhaseBar phases={research.phases} total={research.total} />
              </div>
              <Week label={t("paper")} week={research.papers} />
            </>
          ) : (
            <BlockSkeleton rows={5} />
          )}
        </Card>
        <Card title={ko ? "풀 리퀘스트" : "Pull requests"} icon={GitPullRequest} links={[link("pr", t("pr"))]}>
          <PullRequests data={prData} />
        </Card>
      </div>
    </div>
  );
}

function Card({
  title,
  icon: Icon,
  children,
  links,
  className = "",
}: {
  title: string;
  icon: LucideIcon;
  children: ReactNode;
  links?: ReactNode[];
  className?: string;
}) {
  return (
    <section aria-label={title} className={`panel flex min-w-0 flex-col gap-4 ${className}`}>
      <h2 className="flex items-center gap-2 text-sm font-semibold">
        <Icon size={16} aria-hidden className="text-ink-3" />
        {title}
      </h2>
      <div className="flex-1 space-y-4">{children}</div>
      {links?.some(Boolean) && (
        <nav aria-label={title} className="flex flex-wrap gap-x-4 gap-y-3 border-t border-rule-light pt-3">
          {links}
        </nav>
      )}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <dl className="flex flex-col gap-1">
      <dt className="text-xs text-ink-2">{label}</dt>
      <dd className="mono order-first text-2xl leading-tight tabular-nums">{value}</dd>
    </dl>
  );
}

const DAY = 86_400_000;

function activityTime(at: number, lang: string) {
  const age = Date.now() - at;
  if (age < 60_000) return lang === "ko" ? "방금" : "just now";
  if (age >= 7 * DAY) return new Date(at).toLocaleDateString(lang, { dateStyle: "medium" });
  const relative = new Intl.RelativeTimeFormat(lang);
  if (age < 3_600_000) return relative.format(-Math.floor(age / 60_000), "minute");
  if (age < DAY) return relative.format(-Math.floor(age / 3_600_000), "hour");
  return relative.format(-Math.floor(age / DAY), "day");
}

function Week({ label, week }: { label: string; week: Summary["research"]["papers"] }) {
  const { lang } = useUiText();
  const ko = lang === "ko";
  return (
    <div>
      <Stat label={label} value={week.thisWeek} />
      <p className="mt-1 text-xs text-ink-3">
        {ko ? "최근 7일 · 지난주" : "Last 7 days · week before"} {week.lastWeek}
      </p>
      {week.capped && <p className="text-xs text-decline">{ko ? "일부만 집계" : "Partial counts"}</p>}
      {week.lastAt !== null && Date.now() - week.lastAt > 7 * DAY && (
        <p className="mt-1 text-xs text-decline">
          {ko ? "마지막 수집" : "Last intake"} {activityTime(week.lastAt, lang)}
        </p>
      )}
    </div>
  );
}

function PhaseBar({ phases, total }: Pick<Summary["research"], "phases" | "total">) {
  if (!total) return null;
  const opacity = (i: number) => 0.35 + (0.65 * (i + 1)) / phases.length;
  return (
    <div className="mt-3">
      <div aria-hidden className="flex h-2 overflow-hidden rounded-full">
        {phases.map(({ key, count }, i) => (
          <span key={key} className="bg-slate" style={{ flex: count, opacity: opacity(i) }} />
        ))}
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-2">
        {phases.map(({ key, label, count }, i) => (
          <li key={key} className="flex items-center gap-1">
            <span aria-hidden className="size-2 rounded-full bg-slate" style={{ opacity: opacity(i) }} />
            {label} <span className="mono">{count}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function PullRequests({ data }: { data: PRData }) {
  const { lang } = useUiText();
  const ko = lang === "ko";
  const { grouped, loaded, error, load, checks, loadChecks } = data;
  useEffect(() => {
    if (!loaded && !error) void load();
  }, [loaded, error, load]);
  useEffect(() => {
    if (loaded && grouped) return loadChecks(Object.values(grouped).flat());
  }, [loaded, grouped, loadChecks]);

  if (error === "list") return <PRLoadError onRetry={load} />;
  if (!grouped) return <BlockSkeleton />;
  const prs = Object.values(grouped).flat();
  const status = (pr: PR) => checks[pr.id]?.checksState ?? pr.checksState;
  const checksUnavailable = prs.some((pr) => status(pr) === "unavailable");
  const detailsUnavailable = prs.some((pr) => pr.detailsUnavailable);
  const waiting = prs.some((pr) => status(pr) === "loading");
  const failures = prs.filter((pr) => status(pr) === "failure").length;
  const mergeResults = prs.map((pr) => {
    const check = checks[pr.id];
    if (check?.mergeable === false || pr.mergeable === false) return false;
    // getChecks defaults to true while GitHub is still calculating mergeability.
    if (check?.mergeable && check.mergeableState !== "unknown") return true;
    return pr.mergeable;
  });
  const conflicts = mergeResults.includes(null) ? "…" : mergeResults.filter((result) => !result).length;
  return (
    <>
      <div className="grid grid-cols-3 gap-2">
        <Stat label={ko ? "열린 PR" : "Open PRs"} value={prs.length} />
        <Stat label={ko ? "검사 실패" : "Failing checks"} value={checksUnavailable || waiting ? "…" : failures} />
        <Stat label={ko ? "충돌" : "Conflicts"} value={conflicts} />
      </div>
      {(error || checksUnavailable || detailsUnavailable) && <PRLoadError onRetry={load} />}
    </>
  );
}
