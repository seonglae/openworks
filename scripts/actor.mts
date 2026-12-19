// actor.mjs: single entry point for spawning agent CLIs (antigravity / codex /
// claude). Both worker.mjs and agent-worker.mjs route through this so the
// fallback chain, argv layout, stdin/-p semantics, and MCP wiring are
// defined exactly once.
//
// Two surfaces:
//   spawnProvider(name, opts)   — low-level: returns the child process.
//                                  Callers wire stdout/stderr/timeouts
//                                  themselves (worker.mjs needs this because
//                                  it tracks live processes in an active map
//                                  and SIGTERMs them when the job is
//                                  already-done elsewhere).
//   runActor({ order, ... })    — high-level: iterates the fallback chain
//                                  sequentially, returns Promise resolved
//                                  with the first success. agent-worker.mjs
//                                  uses this because each run is fire-and-
//                                  forget.

import { spawn, type ChildProcess } from "child_process";
import { delimiter, resolve } from "path";
import { accessSync, constants, statSync } from "node:fs";
import { DEFAULT_PROVIDER_ORDER, type ProviderName } from "@openworks/domain";

// Absolute path to the Openworks research-mcp server. Exposed INLINE to every
// spawned agent (chat replies + triggered agent runs included) so they can call
// similar_articles / research state / comments without depending on each CLI's
// global MCP registration. The server reads OPENWORKS_SERVICE_KEY + CONVEX_DEPLOYMENT
// from the inherited environment, so no secret is ever placed on the argv.
const OPENWORKS_MCP_PATH = resolve(new URL("..", import.meta.url).pathname, "mcp/research-server.mjs");
const openworksMcpInlineJSON = JSON.stringify({
  mcpServers: { openworks: { command: "node", args: [OPENWORKS_MCP_PATH] } },
});
const codexOpenworksMcpArgs = [
  "-c",
  'mcp_servers.openworks.command="node"',
  "-c",
  `mcp_servers.openworks.args=["${OPENWORKS_MCP_PATH}"]`,
];

export type { ProviderName };
// "job"  = newsletter / paper / article — claude gets full flags incl. JSON output + MCP
// "chat" = follow-up chat reply       — claude gets flags + JSON + inline Openworks MCP
// "agent"= triggered subscription run — claude is invoked as `-p PROMPT` (inline)
//          with the Openworks MCP attached so it can use research / similar_articles tools
export type Mode = "job" | "chat" | "agent";

export type SpawnOpts = {
  prompt: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  mode?: Mode;
  skipMcp?: boolean;
  mcpConfig?: string;
};

export type RunResult = { stdout: string; stderr: string; code: number };
export type ActorResult = RunResult & { provider: ProviderName };

export type AttemptEvent =
  | { event: "attempt"; provider: ProviderName }
  | { event: "success"; provider: ProviderName; code: number }
  | { event: "fail"; provider: ProviderName; error: string };

export type RunActorOpts = SpawnOpts & {
  order: ProviderName[];
  timeoutMs?: number;
  stillWanted?: () => Promise<boolean>;
  signal?: AbortSignal;
  onAttempt?: (e: AttemptEvent) => void;
};

export class ActorStopped extends Error {
  constructor() {
    super("work removed or no longer owned by this process");
    this.name = "ActorStopped";
  }
}

// Per-task-type fallback chains. codex-first across the board after the Google
// CLI's summaries were observed to be sloppy (mixing papers, weak prose). codex
// then antigravity then claude is the global default; pr-fix keeps codex then
// claude then antigravity since claude handles repo context better for diffs.
// (antigravity = `agy`, the Gemini-powered CLI that replaced the deprecated
// gemini CLI.)
export const ORDERS: Record<string, ProviderName[]> = {
  newsletter: ["codex", "antigravity", "claude"],
  paper: ["codex", "antigravity", "claude"],
  insight: ["codex", "antigravity", "claude"],
  article: ["codex", "antigravity", "claude"],
  chat: ["codex", "antigravity", "claude"],
  agentRun: ["codex", "antigravity", "claude"],
  "pr-fix": ["codex", "claude", "antigravity"],
  default: [...DEFAULT_PROVIDER_ORDER],
};

export function orderFor(taskType?: string): ProviderName[] {
  if (taskType && ORDERS[taskType]) return ORDERS[taskType];
  return ORDERS.default;
}

export function nextProvider(name: ProviderName, order: ProviderName[]): ProviderName | null {
  const i = order.indexOf(name);
  if (i < 0 || i + 1 >= order.length) return null;
  return order[i + 1];
}

// How one provider is invoked. Split out of spawnProvider so the argv can be
// asserted without launching a CLI: the flags here decide whether an agent can
// reach the network or the database at all, and getting one wrong fails the
// run in a way that looks like the model misbehaving rather than a config bug.
export type Invocation = { cmd: string; args: string[]; useStdin: boolean };

// opts:
//   prompt       : instructions, passed via --print (antigravity) or stdin (codex/claude)
//   mode         — "job" | "chat" | "agent" (affects claude flags)
//   skipMcp      — when true, omit the inline Openworks MCP
//   mcpConfig    — absolute path to claude MCP config (only used when
//                  mode === "job" && !skipMcp)
export function providerInvocation(provider: ProviderName, opts: Omit<SpawnOpts, "cwd" | "env">): Invocation {
  const { prompt, mode = "job", skipMcp, mcpConfig } = opts;
  let cmd: string;
  let args: string[];
  let useStdin: boolean;
  if (provider === "antigravity") {
    // antigravity (`agy`, Gemini-powered) replaces the deprecated gemini CLI.
    // `--print` runs one prompt non-interactively; `--dangerously-skip-permissions`
    // auto-approves tool calls (yolo-equivalent).
    cmd = "agy";
    args = ["--print", prompt, "--dangerously-skip-permissions"];
    useStdin = false;
  } else if (provider === "codex") {
    cmd = "codex";
    // codex exec sandboxes to workspace-write, and workspace-write denies
    // network by default. Every prompt this worker builds ends by writing its
    // result back with `npx convex run`, and papers have to be fetched first,
    // so without this codex could not finish a single job: DNS failed, nothing
    // reached the database, the job never left `summarizing`, and processJob
    // (which judges by DB status, not exit code) fell through to antigravity
    // every time. codex is first in every chain, so that was one wasted attempt
    // per job. The other two providers run unsandboxed already, so this closes
    // an asymmetry rather than widening the blast radius.
    const network = ["-c", "sandbox_workspace_write.network_access=true"];
    // Inline the Openworks MCP for every mode (chat + agent included) unless skipped.
    const mcp = skipMcp ? [] : codexOpenworksMcpArgs;
    // `exec` already defaults to workspace-write with approval never, and
    // --full-auto is deprecated in favour of --sandbox, so it only added a
    // deprecation warning to stderr — which is the string processJob surfaces
    // as the failure reason in the UI.
    args = ["exec", ...network, ...mcp];
    useStdin = true;
  } else if (provider === "claude") {
    cmd = "claude";
    if (mode === "agent") {
      // Triggered subscription run: inline prompt. Attach the Openworks MCP inline
      // (and skip permissions so the agent can call its tools autonomously) so
      // agent runs can use similar_articles / post_comment / research state.
      args = ["-p", prompt, "--dangerously-skip-permissions"];
      if (!skipMcp) args.push("--mcp-config", openworksMcpInlineJSON);
      useStdin = false;
    } else {
      const claudeArgs = ["-p", "--no-session-persistence", "--dangerously-skip-permissions"];
      // Use JSON output for both job and chat. Plain text mode leaks CLI
      // diagnostic banners (e.g. "MCP issues detected. Run /mcp list for
      // status.") directly into stdout, which then ended up concatenated
      // onto chat replies. JSON mode keeps the response inside `.result`
      // and pushes the noise elsewhere.
      if (mode === "job" || mode === "chat") claudeArgs.push("--output-format", "json");
      // The Openworks MCP goes to job AND chat inline; the optional caller-supplied
      // mcpConfig (e.g. the headless-playwright server for fetching) is layered
      // on for jobs. --mcp-config accepts multiple values and merges them.
      if (!skipMcp) {
        claudeArgs.push("--mcp-config", openworksMcpInlineJSON);
        if (mode === "job" && mcpConfig) claudeArgs.push("--mcp-config", mcpConfig);
      }
      args = claudeArgs;
      useStdin = true;
    }
  } else {
    throw new Error(`unknown provider: ${provider}`);
  }
  return { cmd, args, useStdin };
}

// Advertise CLI availability without starting an agent. Only publish a
// short category for an outage, never the command's diagnostic text.
const outages = new Map<ProviderName, { until: number; reason: string }>();

export function recordProviderFailure(name: ProviderName, diagnostic: string) {
  const auth =
    /not (?:logged|signed) in|please run \/login|authentication (?:failed|required)|invalid api key|oauth session expired/i;
  const quota =
    /rate.?limit|usage limit|hit your \w+ limit|quota.?exceeded|too many requests|RESOURCE_EXHAUSTED|429\b/i;
  const reason = auth.test(diagnostic) ? "Sign-in required" : quota.test(diagnostic) ? "Rate limited" : undefined;
  if (reason) outages.set(name, { reason, until: Date.now() + 15 * 60_000 });
}

export function providerStatus(name: ProviderName) {
  const outage = outages.get(name);
  if (outage && outage.until > Date.now()) return { name, ready: false, ...outage };
  const { cmd } = providerInvocation(name, { prompt: "" });
  const installed = (process.env.PATH ?? "").split(delimiter).some((dir) => {
    if (!dir) return false;
    try {
      const path = resolve(dir, cmd);
      accessSync(path, constants.X_OK);
      return statSync(path).isFile();
    } catch {
      return false;
    }
  });
  return installed ? { name, ready: true } : { name, ready: false, reason: "CLI unavailable" };
}

// Spawn one provider. Returns the child process directly so the caller can
// attach handlers, track it, and SIGTERM/SIGKILL on demand.
export function spawnProvider(provider: ProviderName, opts: SpawnOpts): ChildProcess {
  const { prompt, cwd, env } = opts;
  const { cmd, args, useStdin } = providerInvocation(provider, opts);
  const child = spawn(cmd, args, { cwd, stdio: ["pipe", "pipe", "pipe"], env });
  if (useStdin) {
    child.stdin!.on("error", () => {}).end(prompt);
  } else {
    child.stdin!.end();
  }
  return child;
}

// A workflow has no deadline. The owner check stops an obsolete attempt
// without sending its prompt to another provider.
export async function runActor(opts: RunActorOpts): Promise<ActorResult> {
  const { order, onAttempt, ...attempt } = opts;
  if (!attempt.stillWanted) attempt.timeoutMs ??= 30 * 60_000;
  let lastErr: Error | undefined;
  for (const provider of order) {
    if (attempt.signal?.aborted || (attempt.stillWanted && !(await attempt.stillWanted().catch(() => true))))
      throw new ActorStopped();
    onAttempt?.({ event: "attempt", provider });
    try {
      const result = await runOne(provider, attempt);
      onAttempt?.({ event: "success", provider, code: result.code });
      return { provider, ...result };
    } catch (e) {
      if (e instanceof ActorStopped) throw e;
      lastErr = e instanceof Error ? e : new Error(String(e));
      onAttempt?.({ event: "fail", provider, error: lastErr.message });
    }
  }
  throw lastErr ?? new Error("No available provider for this step");
}

function runOne(
  provider: ProviderName,
  opts: SpawnOpts & Pick<RunActorOpts, "timeoutMs" | "stillWanted" | "signal">,
): Promise<RunResult> {
  return new Promise<RunResult>((resolve, reject) => {
    const { timeoutMs, stillWanted, signal, ...spawn } = opts;
    if (signal?.aborted) return reject(new ActorStopped());
    const child = spawnProvider(provider, spawn);
    let stdout = "";
    let stderr = "";
    let settled = false;
    let exited = false;
    let stopped: Error | undefined;
    let checking = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let statusCheck: ReturnType<typeof setInterval> | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const clearChecks = () => {
      clearTimeout(timeout);
      clearInterval(statusCheck);
      signal?.removeEventListener("abort", abort);
    };
    const stop = (error: Error) => {
      if (settled || exited || stopped) return;
      stopped = error;
      clearChecks();
      killTimer = setTimeout(() => {
        if (!exited) child.kill("SIGKILL");
      }, 5000);
      child.kill("SIGTERM");
    };
    const abort = () => stop(new ActorStopped());
    signal?.addEventListener("abort", abort, { once: true });
    child.stdout!.setEncoding("utf8").on("data", (s) => (stdout += s));
    child.stderr!.setEncoding("utf8").on("data", (s) => (stderr += s));
    child.on("exit", () => {
      exited = true;
      clearChecks();
      clearTimeout(killTimer);
    });
    child.on("error", (e) => {
      if (settled) return;
      settled = true;
      clearChecks();
      reject(stopped ?? e);
    });
    child.on("close", (code) => {
      exited = true;
      clearChecks();
      clearTimeout(killTimer);
      if (settled) return;
      settled = true;
      if (stopped) return reject(stopped);
      if (code === 0) return resolve({ stdout, stderr, code });
      recordProviderFailure(provider, stderr);
      reject(new Error(`${provider}: exit ${code}\n${stderr.slice(0, 500)}`));
    });
    if (timeoutMs !== undefined)
      timeout = setTimeout(() => stop(new Error(`${provider}: timeout after ${timeoutMs}ms`)), timeoutMs);
    if (stillWanted)
      statusCheck = setInterval(async () => {
        if (checking || settled || exited) return;
        checking = true;
        try {
          if ((await stillWanted()) === false) stop(new ActorStopped());
        } catch {
          // A failed read says nothing about ownership; keep the run alive.
        } finally {
          checking = false;
        }
      }, 15_000);
  });
}
