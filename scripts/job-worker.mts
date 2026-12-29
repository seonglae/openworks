import {
  ActorStopped,
  claudeClosing,
  claudeReason,
  failureText,
  markOut,
  orderFor,
  providerStatus,
  recordProviderFailure,
  runProvider,
  type ProviderName,
  type SpawnOpts,
} from "./actor.mts";

type Owner = { machineId: string; bootId: string };
type Job = { _id: string; type?: string; imageId?: string; failedOn?: { machineId: string; provider: string }[] };
type JobDependencies = {
  owner: Owner;
  convex: (fn: string, args: Record<string, unknown>) => Promise<any>;
  prepare: () => Promise<SpawnOpts | null>;
  heartbeat: () => Promise<unknown>;
  validate: (jobId: string) => Promise<void>;
  signal?: AbortSignal;
  defer?: () => void;
};

export function jobOrder(job: Job) {
  return orderFor(job.imageId ? "image" : job.type);
}

export function jobCandidates(job: Job, machineId: string) {
  return jobOrder(job).filter(
    (p) => !job.failedOn?.some((f) => f.machineId === machineId && f.provider === p) && providerStatus(p).ready,
  );
}

const stalls = new Map<ProviderName, Set<string>>();
export function noteStall(provider: ProviderName, jobId: string) {
  const streak = stalls.get(provider) ?? new Set<string>();
  stalls.set(provider, streak);
  streak.add(jobId);
  if (streak.size >= 3) {
    markOut(provider, { reason: "Three jobs ended without saving", until: Date.now() + 30 * 60000, stalled: true });
    streak.delete(streak.values().next().value!);
  }
}

export async function processJob(job: Job, first: ProviderName, deps: JobDependencies) {
  const { owner, convex, heartbeat, signal } = deps;
  const jobId = job._id;
  const claim = { jobId, ...owner };
  const order = jobOrder(job);
  const read = () => convex("jobs:getById", { jobId });
  const owned = (row: any) =>
    row && !row.archived && row.claimedBy === owner.machineId && row.claimBoot === owner.bootId;
  const running = (row: any) => owned(row) && (row.status === "summarizing" || row.status === "suggesting");
  const release = async (reason: string) => {
    await heartbeat();
    await convex("jobs:release", { ...claim, order, reason });
  };
  let options: SpawnOpts | null;
  try {
    options = await deps.prepare();
  } catch (e) {
    deps.defer?.();
    await release(String((e as Error).message).slice(0, 200));
    return;
  }
  if (!options) return;

  const tried = new Set<ProviderName>();
  let provider: ProviderName | undefined = first;
  let reason = "No provider available";
  while (provider && !signal?.aborted) {
    const name: ProviderName = provider;
    tried.add(name);
    if (!(await convex("jobs:beginAttempt", { ...claim, provider: name }))) return;
    console.log(`[worker] start ${jobId} [${name}]`);
    let stdout = "",
      stderr = "",
      missing = false;
    let stopped = false;
    let code = -1;
    try {
      ({ stdout, stderr, code } = await runProvider(name, {
        ...options,
        mode: "job",
        signal,
        stillWanted: async () => running(await read()),
      }));
    } catch (e) {
      if (signal?.aborted) return;
      stopped = e instanceof ActorStopped;
      const error = e as NodeJS.ErrnoException;
      missing = error.code === "ENOENT" || error.code === "EACCES";
      stderr = error.message;
    }
    const live = await read();
    if (!live || live.archived) return;
    // The saved row is authoritative even when the CLI reports success.
    const completed = live.status === "suggested" || live.status === "done";
    if (!owned(live) && !(completed && !live.claimedBy && live.provider === name)) return;
    if (!completed && (stopped || !running(live))) return;
    const usage = extractTokenUsage(name, stdout, stderr);
    if (usage || completed)
      await convex("jobs:recordAttemptResult", {
        jobId,
        completed,
        inputTokens: usage?.input,
        outputTokens: usage?.output,
      }).catch(() => {});
    if (completed) {
      stalls.delete(name);
      await convex("summaries:setProviderForJob", { jobId, provider: name }).catch(() => {});
      if (job.type !== "pr-fix") await deps.validate(jobId);
      return;
    }
    if (!running(live) || signal?.aborted) return;
    const last = stdout.trimEnd().split("\n").at(-1);
    reason = (
      claudeReason(last) ||
      claudeClosing(last) ||
      stderr.trim().split("\n").at(-1) ||
      last ||
      `exit ${code} without saving`
    )
      .replace(/\s+/g, " ")
      .slice(0, 200);
    if (!missing && !recordProviderFailure(name, failureText(stdout, stderr))) {
      if (!(await convex("jobs:recordFailure", { ...claim, provider: name, reason }))) return;
      noteStall(name, jobId);
    }
    provider = jobCandidates(live, owner.machineId).find((p) => !tried.has(p));
    if (provider) await heartbeat();
  }
  if (!signal?.aborted) await release(reason);
}

// Best-effort token-usage extraction across the three providers we spawn.
function extractTokenUsage(
  provider: string,
  stdout: string,
  stderr: string,
): { input?: number; output?: number } | null {
  if (provider === "claude") {
    // claude --output-format json emits a single JSON object on stdout
    // with usage.input_tokens / usage.output_tokens at the top level or
    // under .result.usage. Tolerant of either shape.
    try {
      const parsed = JSON.parse(stdout.trim().split("\n").pop() ?? "");
      const u = parsed?.usage ?? parsed?.result?.usage;
      if (u && (u.input_tokens !== undefined || u.output_tokens !== undefined)) {
        return { input: u.input_tokens, output: u.output_tokens };
      }
    } catch {}
    return null;
  }
  if (provider === "codex") {
    // codex prints "tokens used: N" to stderr at the end of each session.
    // Newer builds emit "input tokens: N" / "output tokens: N".
    const text = stderr + "\n" + stdout;
    const inM = text.match(/input[_\s-]?tokens\s*[:=]\s*(\d+)/i);
    const outM = text.match(/output[_\s-]?tokens\s*[:=]\s*(\d+)/i);
    const totM = text.match(/tokens\s*used\s*[:=]\s*(\d+)/i);
    if (inM || outM) return { input: inM ? Number(inM[1]) : undefined, output: outM ? Number(outM[1]) : undefined };
    if (totM) return { output: Number(totM[1]) };
    return null;
  }
  if (provider === "antigravity") {
    // antigravity (Gemini-powered) may surface a usage_metadata block; fall
    // through if not present (no token signal available).
    const text = stderr + "\n" + stdout;
    const inM = text.match(/prompt[_\s-]?token[_\s-]?count\s*[:=]\s*(\d+)/i);
    const outM = text.match(/candidates[_\s-]?token[_\s-]?count\s*[:=]\s*(\d+)/i);
    if (inM || outM) return { input: inM ? Number(inM[1]) : undefined, output: outM ? Number(outM[1]) : undefined };
    return null;
  }
  return null;
}
