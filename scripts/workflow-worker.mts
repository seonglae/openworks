import { DEFAULT_PROVIDER_ORDER } from "@openworks/domain";
import { ActorStopped, providerStatus, runActor } from "./actor.mts";
import { runWorkflowConnector } from "./workflow-connector.mts";
import { roomHostReady, runWorkflowRoom } from "./workflow-room.mts";

type WorkerOptions = {
  owner: { machineId: string; bootId: string };
  cwd: string;
  convex: (name: string, args: Record<string, unknown>) => Promise<any>;
  actor?: typeof runActor;
  room?: typeof runWorkflowRoom;
  connector?: typeof runWorkflowConnector;
  roomReady?: typeof roomHostReady;
  provider?: typeof providerStatus;
  draining?: () => boolean;
};

// One guarded drain per process. Exposing the adapters lets tests exercise
// the queue without loading the worker entry point or launching any CLIs.
export function createWorkflowWorker({
  owner,
  cwd,
  convex,
  actor = runActor,
  room = runWorkflowRoom,
  connector = runWorkflowConnector,
  roomReady = roomHostReady,
  provider = providerStatus,
  draining = () => false,
}: WorkerOptions) {
  const shutdown = new AbortController();
  let workflowStepsRunning = false;
  async function heartbeat() {
    const providers = [...DEFAULT_PROVIDER_ORDER.map(provider), { name: "agentroom", ready: await roomReady() }];
    if (!shutdown.signal.aborted) await convex("workerDevices:heartbeat", { ...owner, providers });
  }

  async function pollWorkflowSteps() {
    if (shutdown.signal.aborted || workflowStepsRunning) return;
    workflowStepsRunning = true;
    try {
      // A completion can wake the subscription before this poll releases its
      // guard. Claim the next step here too, so a chain never waits for a sweep.
      while (!shutdown.signal.aborted && !draining()) {
        const step = await convex("workflows:claimStep", owner);
        if (!step) return;
        const stepId = step._id;
        try {
          const stillWanted = async () => {
            if (shutdown.signal.aborted) return false;
            const live = await convex("workflows:getStep", { stepId });
            if (live?.status !== "running" || live.claimedBy !== owner.machineId || live.claimBoot !== owner.bootId)
              return false;
            if (step.vaultPath && live.vaultPath !== step.vaultPath) throw new Error("Vault connection changed");
            return true;
          };
          if (step.kind === "source" || step.kind === "sink") {
            const output = await connector({ ...step, stillWanted });
            await convex("workflows:completeStep", { stepId, ...owner, output });
            continue;
          }
          if (step.kind === "room") {
            const output = await room({
              roomId: step.roomId,
              roomName: step.roomName,
              participants: step.participants,
              brief: step.input,
              outputKind: step.outputKind,
              cwd,
              stillWanted,
            });
            await convex("workflows:completeStep", { stepId, ...owner, output });
            continue;
          }
          const result = await actor({
            order: step.order.filter((name) => provider(name).ready),
            prompt: step.input,
            cwd,
            env: { ...process.env, CLAUDECODE: undefined, OPENWORKS_WORKER: "1" },
            mode: step.mode,
            skipMcp: !step.tools,
            signal: shutdown.signal,
            stillWanted,
          });
          let output = result.stdout;
          // Claude chat wraps the model's answer in its own JSON result.
          if (result.provider === "claude" && step.mode === "chat") {
            const reply = JSON.parse(output.trim().split("\n").at(-1)!);
            if (reply.is_error) throw new Error(reply.result || "Claude chat failed");
            if (typeof reply.result === "string") output = reply.result;
          }
          // Every CLI ends its answer with a newline, and a branch compares text exactly.
          output = output.trim();
          if (step.outputKind === "json") {
            try {
              JSON.parse(output);
            } catch {
              // An object straight after "[" belongs to an array. Taking it alone would change the answer.
              const json =
                output.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ?? output.match(/\[\s*\{[\s\S]*\]|\{[\s\S]*\}/)?.[0];
              if (!json) throw new Error("No JSON in workflow step output");
              JSON.parse(json);
              output = json.trim();
            }
          }
          await convex("workflows:completeStep", { stepId, ...owner, output });
        } catch (e: any) {
          if (e instanceof ActorStopped) {
            console.log(`[worker] workflow step ${stepId} stopped: ${e.message}`);
            continue;
          }
          await convex("workflows:failStep", { stepId, ...owner, error: String(e?.message ?? e) });
        }
      }
    } catch (e: any) {
      console.warn(`[worker] pollWorkflowSteps: ${String(e?.message ?? e).slice(0, 160)}`);
    } finally {
      workflowStepsRunning = false;
    }
  }

  return {
    heartbeat,
    pollWorkflowSteps,
    get running() {
      return workflowStepsRunning;
    },
    stop() {
      shutdown.abort();
    },
  };
}
