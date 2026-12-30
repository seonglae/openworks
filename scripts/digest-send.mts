import { orderFor, type RunActorOpts } from "./actor.mts";
import {
  isBotPR,
  renderDigest,
  snapshotArgs,
  type DigestInput,
  type DigestSnapshot,
  type DueDigest,
} from "./digest.mts";

type Period = { kind: string; periodKey: string; machineId: string; bootId: string };
type Mail = { subject: string; send: () => Promise<void> };
type Convex = (fn: string, args: Record<string, unknown>) => Promise<unknown>;
type CountPage = DigestSnapshot["jobs"] & { prevTotal: number; next: string | null };

export async function loadDigestSnapshot(due: DueDigest, convex: Convex): Promise<DigestSnapshot> {
  const snapshot = (await convex("digest:snapshot", snapshotArgs(due))) as DigestSnapshot;
  if (!snapshot.countsTruncated) return snapshot;

  const { since, until, prevSince } = due;
  async function count(archived: boolean) {
    const result = { total: 0, prevTotal: 0, errored: 0, byType: {} as Record<string, number> };
    let cursor: string | null = null;
    // A bulk import must not keep the next edition waiting indefinitely.
    for (let i = 0; i < 8; i++) {
      const page = (await convex("digest:countPage", { since, until, prevSince, archived, cursor })) as CountPage;
      result.total += page.total;
      result.prevTotal += page.prevTotal;
      result.errored += page.errored;
      for (const [type, n] of Object.entries(page.byType)) result.byType[type] = (result.byType[type] ?? 0) + n;
      if (!page.next) return result;
      cursor = page.next;
    }
    throw new Error("Digest count exceeded the page limit");
  }

  try {
    const [jobs, archived] = await Promise.all([count(false), count(true)]);
    return {
      ...snapshot,
      countsTruncated: false,
      jobs,
      archived: { total: archived.total, prevTotal: archived.prevTotal, byType: archived.byType },
      papers: { ...snapshot.papers, count: jobs.byType.paper ?? 0 },
      articles: { ...snapshot.articles, count: jobs.byType.article ?? 0 },
      newsletters: { ...snapshot.newsletters, count: jobs.byType.newsletter ?? 0 },
    };
  } catch {
    // The snapshot already warns about incomplete figures. Never substitute a partial recount.
    console.warn("[digest] Could not finish counting jobs. Sending the capped digest.");
    return snapshot;
  }
}

// Keep source text, links and project names out of the agent's instructions.
// An absent score or previous window is not a measurement of zero.
function analysisFacts({ kind, snapshot: s, prs }: DigestInput): string[] {
  const { jobs, archived, papers, suggestions, research } = s;
  // Older snapshots only say whether the entries fit.
  const countsTruncated = s.countsTruncated ?? s.truncated;
  const facts: string[] = [];
  if (jobs.total || archived.total) {
    facts.push(`${jobs.total} read, ${jobs.errored} errors, ${archived.total} archived.`);
    if (s.window.hasPrev && !countsTruncated) {
      const previous = [];
      if (jobs.prevTotal !== null) previous.push(`${jobs.prevTotal} read`);
      if (archived.prevTotal !== null) previous.push(`${archived.prevTotal} archived`);
      if (previous.length) facts.push(`Previous period: ${previous.join(", ")}.`);
    }
    const mean = papers.mean === null ? "" : `, mean ${papers.mean.toFixed(2)}`;
    facts.push(
      `${papers.count} papers (${papers.scored} scored${mean}), ${s.articles.count} articles, ${s.newsletters.count} newsletters.`,
    );
  }
  if (suggestions.pending || suggestions.approved || suggestions.rejected) {
    facts.push(
      `Suggested edits: ${suggestions.pending} pending, ${suggestions.approved} approved, ${suggestions.rejected} rejected.`,
    );
  }
  if (research.moves.length) facts.push(`Research phase changes: ${research.moves.length}.`);
  if (kind !== "daily" && research.reports?.length) facts.push(`Project reports: ${research.reports.length}.`);
  if (prs?.length) {
    const human = prs.filter((pr) => !isBotPR(pr));
    const failing = human.filter((pr) => pr.checksState === "failure").length;
    const conflicts = human.filter((pr) => pr.mergeable === false).length;
    facts.push(`Open pull requests now: ${human.length} by people, ${prs.length - human.length} by bots.`);
    // The worker can fetch status for only part of the list.
    if (failing) facts.push(`Confirmed among PRs by people: ${failing} with failing checks.`);
    if (conflicts) facts.push(`Confirmed among PRs by people: ${conflicts} with conflicts.`);
  }
  if (facts.length && countsTruncated) facts.push("The read limit was reached. Counts may be incomplete.");
  else if (facts.length && s.truncated)
    facts.push("Scores, suggested edits and project activity may cover only some entries.");
  return facts;
}

export async function prepareDigest(
  input: DigestInput,
  getLanguageName: () => Promise<string>,
  write: (options: RunActorOpts) => Promise<string | undefined>,
) {
  const horizon = {
    daily: "Use yesterday's activity to suggest what to do today.",
    weekly: "Use last week's activity to suggest what to do this week.",
    monthly: "Use last month's activity to suggest what to do this month.",
  };
  let analysis: string | undefined;
  try {
    const facts = analysisFacts(input);
    if (facts.length) {
      analysis = await write({
        order: orderFor("insight"),
        mode: "agent",
        skipMcp: true,
        // A stalled provider must not hold up this email or the next sweep.
        timeoutMs: 30_000,
        prompt: [
          `Write 3 to 5 short lines in ${await getLanguageName()} for the ${input.kind} email digest.`,
          horizon[input.kind],
          "Use only the figures below. Do not browse, call tools, invent causes or assume missing counts are zero.",
          "Explain what deserves attention and why. Give concrete next steps specific to this period, without reciting the totals.",
          'Use plain text without a heading. Start each action with "- ".',
          ...facts,
        ].join("\n"),
      });
    }
  } catch {
    // Agent errors can contain the prompt. They must not fail delivery or enter the send record.
    console.warn("[digest] Could not write What to do. Sending the rest of the digest.");
  }
  return renderDigest({ ...input, analysis });
}

export async function sendPeriod(period: Period, convex: Convex, prepare: () => Promise<Mail>) {
  const warn = (error: unknown) =>
    console.warn(`[digest] ${period.kind} ${period.periodKey}: ${String(error).slice(0, 200)}`);
  try {
    if ((await convex("digest:claimSend", period)) !== true) return;
  } catch (e) {
    warn(e);
    // The response might have been lost after this boot acquired the claim.
    await convex("digest:releaseClaim", period).catch(warn);
    return;
  }
  let mail: Mail;
  try {
    mail = await prepare();
  } catch (e) {
    warn(e);
    await convex("digest:recordSend", { ...period, error: String(e).slice(0, 500) }).catch(async (error) => {
      warn(error);
      await convex("digest:releaseClaim", period).catch(warn);
    });
    return;
  }
  const marked = await convex("digest:markAttempt", period).catch(warn);
  if (marked !== true) {
    await convex("digest:releaseClaim", period).catch(warn);
    return;
  }
  let error: string | undefined;
  try {
    await mail.send();
  } catch (e) {
    // Avoid writing the MIME payload from an execFile error to logs or Convex.
    error = "Mail command failed. Check mailbox delivery and CLI sign-in.";
    warn(error);
  }
  await convex("digest:recordSend", { ...period, subject: mail.subject, error }).catch(warn);
}
