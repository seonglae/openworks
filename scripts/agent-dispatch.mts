import { agentWorkflow } from "@openworks/domain";
import { ActorStopped } from "./actor.mts";
import { buildAgentPrompt, type AgentPromptRun } from "./agent-prompt.mts";

export interface AgentCompletion {
  id: string;
  status: "done" | "error";
  result?: string;
  error?: string;
  outcome?: "commented" | "no_action";
  sourceRevisionIds?: readonly string[];
}

export interface AgentDispatchDependencies {
  startWorkflow?: (args: {
    slug: string;
    attachedTo: { kind: "agentRun"; id: string };
    inputs: Record<string, string>;
  }) => Promise<unknown>;
  invoke: (prompt: string) => Promise<{ provider: string; stdout: string }>;
  complete: (args: AgentCompletion) => Promise<unknown>;
}

export interface AgentDispatchResult {
  status: "done" | "error" | "workflow" | "stopped";
  recorded: boolean;
  provider?: string;
  error?: string;
  completionError?: string;
}

function message(error: unknown): string {
  return String(error instanceof Error ? error.message : error).slice(0, 1000);
}

/** Completion may race the reaper; its failure must not terminate the queue. */
export async function recordRunError(
  id: string,
  error: unknown,
  complete: (args: AgentCompletion) => Promise<unknown>,
): Promise<AgentDispatchResult> {
  const detail = message(error);
  try {
    await complete({ id, status: "error", error: detail });
    return { status: "error", recorded: true, error: detail };
  } catch (completionError) {
    return { status: "error", recorded: false, error: detail, completionError: message(completionError) };
  }
}

export async function claimNextAgentRun(
  convex: (name: string, args: Record<string, unknown>) => Promise<any>,
  owner: { machineId: string; bootId: string },
  providerReady: boolean,
  draining = () => false,
): Promise<AgentPromptRun | null> {
  // Filter before the limit so a newer single-agent call cannot block a
  // handover to a workflow while this host has no provider.
  const runs = await convex("agentSubscriptions:listRuns", {
    status: "pending",
    limit: 1,
    ...(providerReady ? {} : { workflowsOnly: true }),
  });
  if (!runs?.length || draining()) return null;
  return convex("agentSubscriptions:claimRun", { id: runs[0]._id, ...owner });
}

/** Execute one already-claimed run without performing any queue or config reads. */
export async function dispatchAgentRun(
  run: AgentPromptRun,
  dependencies: AgentDispatchDependencies,
): Promise<AgentDispatchResult> {
  try {
    const prompt = buildAgentPrompt(run);
    const slug = agentWorkflow(run.configSnapshot);
    if (slug) {
      if (!dependencies.startWorkflow) throw new Error("Workflow dispatch unavailable");
      await dependencies.startWorkflow({
        slug,
        attachedTo: { kind: "agentRun", id: run._id },
        inputs: {
          prompt,
          triggerType: run.triggerType,
          triggerEntityType: run.triggerEntityType,
          triggerEntityKey: run.triggerEntityKey,
          projectSlug: run.researchSlug ?? "",
          agentId: run.agentId,
          ...run.triggerPayload,
        },
      });
      // The handover mutation handles missing workflows and lost claims.
      // A second completion here could race an immediate workflow exit.
      return { status: "workflow", recorded: true };
    }
    const { provider, stdout } = await dependencies.invoke(prompt);
    if (typeof stdout !== "string") throw new Error("Agent output must be text");
    // Plain-text claude can open with a diagnostic banner that is not part of the
    // answer; the chat path strips the same line.
    const result = stdout
      .trim()
      .replace(/^MCP issues detected\. Run \/mcp list for status\.\s*/i, "")
      .trim();
    await dependencies.complete({
      id: run._id,
      status: "done",
      outcome: result === "NO_ACTION" ? "no_action" : run.triggerType === "job.summarized" ? undefined : "commented",
      sourceRevisionIds: [...(run.sourceRevisionIds ?? [])],
      // This is a bounded worker transcript excerpt, not a substitute for the
      // actual comment. The backend verifies a persisted, matching run comment.
      result: result.slice(0, 4000),
    });
    return { status: "done", recorded: true, provider };
  } catch (error) {
    if (error instanceof ActorStopped) return { status: "stopped", recorded: false };
    return recordRunError(run._id, error, dependencies.complete);
  }
}

export interface InferredHistoryEntry {
  state: string;
  at?: number;
  note?: string;
}

/** Reject malformed output before a backend mutation can partially apply it. */
export function parsePhaseOutput(stdout: string): { phase: string; history: InferredHistoryEntry[] } {
  if (typeof stdout !== "string" || stdout.length > 1_000_000) throw new Error("Invalid phase inference output");
  const match = stdout.match(/\{[\s\S]*\}/);
  if (!match) throw new Error("Phase inference output contains no JSON object");
  let parsed: unknown;
  try {
    parsed = JSON.parse(match[0]);
  } catch {
    throw new Error("Phase inference output contains invalid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid phase inference output");
  const row = parsed as Record<string, unknown>;
  if (
    typeof row.phase !== "string" ||
    row.phase.trim() === "" ||
    row.phase.length > 100 ||
    !Array.isArray(row.history) ||
    row.history.length > 200
  )
    throw new Error("Invalid phase inference output");
  const history = row.history.map((item: unknown): InferredHistoryEntry => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Invalid inferred history entry");
    const entry = item as Record<string, unknown>;
    if (typeof entry.state !== "string" || entry.state.trim() === "" || entry.state.length > 100) {
      throw new Error("Invalid inferred history state");
    }
    const result: InferredHistoryEntry = { state: entry.state };
    if (entry.at !== undefined && entry.at !== null) {
      if (typeof entry.at !== "number" || !Number.isSafeInteger(entry.at) || entry.at < 0) {
        throw new Error("Invalid inferred history timestamp");
      }
      result.at = entry.at;
    }
    if (entry.note !== undefined) {
      if (typeof entry.note !== "string" || entry.note.length > 4096) throw new Error("Invalid inferred history note");
      result.note = entry.note;
    }
    return result;
  });
  return { phase: row.phase, history };
}
