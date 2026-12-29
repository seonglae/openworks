// Shared provider invocation and child lifetime for both workers.
import { spawn, type ChildProcess } from "child_process";
import type { Readable } from "node:stream";
import {
  clearOutage,
  credentialsChanged,
  failureText,
  markOut,
  readOutages,
  recordProviderFailure,
  usable,
  claudeReason,
} from "./provider-outages.mts";
export * from "./provider-outages.mts";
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
  writableRoot?: string;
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

// Image jobs need vision support. Pull requests prefer Claude to Antigravity.
export const ORDERS: Record<string, ProviderName[]> = {
  newsletter: ["codex", "antigravity", "claude"],
  paper: ["codex", "antigravity", "claude"],
  insight: ["codex", "antigravity", "claude"],
  article: ["codex", "antigravity", "claude"],
  chat: ["codex", "antigravity", "claude"],
  agentRun: ["codex", "antigravity", "claude"],
  image: ["claude", "antigravity", "codex"],
  "pr-fix": ["codex", "claude", "antigravity"],
  default: [...DEFAULT_PROVIDER_ORDER],
};

export function orderFor(taskType?: string): ProviderName[] {
  const order = taskType && Object.hasOwn(ORDERS, taskType) ? ORDERS[taskType] : ORDERS.default;
  const preferred = process.env.AI_PROVIDER as ProviderName;
  return order.includes(preferred) ? [preferred, ...order.filter((p) => p !== preferred)] : [...order];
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
    args = ["--print", prompt, "--print-timeout", "0", "--dangerously-skip-permissions"];
    useStdin = false;
  } else if (provider === "codex") {
    cmd = "codex";
    // Agents need the network both to fetch inputs and to save their work.
    const network = ["-c", "sandbox_workspace_write.network_access=true"];
    // Inline the Openworks MCP for every mode (chat + agent included) unless skipped.
    const mcp = skipMcp ? [] : codexOpenworksMcpArgs;
    // `exec` already defaults to workspace-write with approval never, and
    // --full-auto is deprecated in favour of --sandbox, so it only added a
    // deprecation warning to stderr — which is the string processJob surfaces
    // as the failure reason in the UI.
    args = ["exec", "--sandbox", "workspace-write", ...network, ...mcp];
    if (opts.writableRoot) args.push("--skip-git-repo-check", "--add-dir", opts.writableRoot);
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

export function collectText(stream: Readable, append: (text: string) => void) {
  stream.setEncoding("utf8").on("data", append);
}

function installed(name: ProviderName) {
  const { cmd } = providerInvocation(name, { prompt: "" });
  return (process.env.PATH ?? "").split(delimiter).some((dir) => {
    if (!dir) return false;
    try {
      const path = resolve(dir, cmd);
      accessSync(path, constants.X_OK);
      return statSync(path).isFile();
    } catch {
      return false;
    }
  });
}

function missing(name: ProviderName) {
  markOut(name, { reason: "CLI unavailable", missing: true, until: Number.MAX_SAFE_INTEGER });
}

export function checkProviders() {
  const outages = readOutages();
  for (const name of ORDERS.default) {
    const out = outages[name];
    if (out?.auth || out?.missing) clearOutage(name);
    if (!installed(name) && (!out || out.auth || out.missing || out.until <= Date.now())) missing(name);
  }
}

function currentOutages() {
  const outages = readOutages();
  for (const name of ORDERS.default) {
    const out = outages[name];
    if (out?.auth && credentialsChanged(name, out.since ?? 0)) {
      clearOutage(name);
      delete outages[name];
    }
  }
  return outages;
}

export function textProviders(task?: string) {
  return usable(orderFor(task), currentOutages(), Date.now(), { textOnly: true }).filter(installed);
}

export function providerStatus(name: ProviderName) {
  const out = currentOutages()[name];
  if (out && out.until > Date.now()) {
    if (out.auth) return { name, ready: false, reason: "Sign-in required" };
    else if (out.missing) return { name, ready: false, reason: "CLI unavailable" };
    else
      return {
        name,
        ready: false,
        reason: out.stalled ? "Three jobs ended without saving" : "Rate limited",
        until: out.until,
      };
  }
  return installed(name) ? { name, ready: true } : { name, ready: false, reason: "CLI unavailable" };
}

// Spawn one provider. Returns the child process directly so the caller can
// attach handlers, track it, and SIGTERM/SIGKILL on demand.
export function spawnProvider(provider: ProviderName, opts: SpawnOpts): ChildProcess {
  const { prompt, cwd, env } = opts;
  const { cmd, args, useStdin } = providerInvocation(provider, opts);
  const child = spawn(cmd, args, { cwd, stdio: ["pipe", "pipe", "pipe"], env });
  child.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "EACCES") missing(provider);
  });
  child.stdin!.on("error", () => {}).end(useStdin ? prompt : undefined);
  return child;
}

// A workflow has no deadline. The owner check stops an obsolete attempt
// without sending its prompt to another provider.
export async function runActor(opts: RunActorOpts): Promise<ActorResult> {
  const { order, onAttempt, ...attempt } = opts;
  let lastErr: Error | undefined;
  for (const provider of order) {
    if (!usable([provider], currentOutages(), Date.now(), { textOnly: opts.mode !== "job" }).length) continue;
    if (attempt.signal?.aborted || (attempt.stillWanted && !(await attempt.stillWanted().catch(() => true))))
      throw new ActorStopped();
    onAttempt?.({ event: "attempt", provider });
    try {
      const result = await runProvider(provider, attempt);
      const reason = claudeReason(result.stdout.trimEnd().split("\n").at(-1));
      if (
        result.code !== 0 ||
        reason ||
        (opts.mode === "chat" && (!result.stdout.trim() || result.stdout.trimStart().startsWith("Error")))
      ) {
        const diagnostic = failureText(result.stdout, result.stderr);
        recordProviderFailure(provider, diagnostic);
        throw new Error(`${provider}: exit ${result.code}\n${diagnostic.slice(-500)}`);
      }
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

export function runProvider(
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
    collectText(child.stdout!, (s) => (stdout += s));
    collectText(child.stderr!, (s) => (stderr += s));
    child.on("exit", () => {
      exited = true;
      clearChecks();
      clearTimeout(killTimer);
    });
    child.on("error", (e: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      clearChecks();
      clearTimeout(killTimer);
      reject(stopped ?? e);
    });
    child.on("close", (code) => {
      exited = true;
      clearChecks();
      clearTimeout(killTimer);
      if (settled) return;
      settled = true;
      if (stopped) return reject(stopped);
      resolve({ stdout, stderr, code: code ?? -1 });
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
