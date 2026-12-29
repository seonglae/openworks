import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { ActorStopped, runActor } from "../scripts/actor.mts";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("child_process", () => ({ spawn }));

function child() {
  const proc = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: new PassThrough(),
    kill: vi.fn(),
  });
  spawn.mockReturnValueOnce(proc);
  return proc;
}
const options = { prompt: "work", order: ["codex", "claude"] as ("codex" | "claude")[] };
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("AI_PROVIDER", "");
  vi.stubEnv("OPENWORKS_MACHINE_ID", "test-lifetime");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  spawn.mockReset();
});

it("sets no default deadline", async () => {
  const proc = child();
  const pending = runActor(options);
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(proc.kill).not.toHaveBeenCalled();
  proc.emit("close", 0);
  await expect(pending).resolves.toMatchObject({ provider: "codex" });
});
it("keeps the order it is given, which a workflow step chose, whatever AI_PROVIDER prefers", async () => {
  vi.stubEnv("AI_PROVIDER", "claude");
  const proc = child();
  const pending = runActor(options);
  proc.emit("close", 0);
  await expect(pending).resolves.toMatchObject({ provider: "codex" });
});
it("keeps an explicitly supplied timeout", async () => {
  const proc = child();
  const pending = runActor({ ...options, order: ["codex"], timeoutMs: 10 });
  await vi.advanceTimersByTimeAsync(10);
  expect(proc.kill).toHaveBeenCalledWith("SIGTERM");
  proc.emit("close", null);
  await expect(pending).rejects.toThrow("timeout");
  expect(vi.getTimerCount()).toBe(0);
});
it("keeps working across a failed check and stops on ownership loss without fallback", async () => {
  const proc = child();
  const stillWanted = vi
    .fn()
    .mockResolvedValueOnce(true)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue(false);
  const pending = runActor({ ...options, stillWanted });
  await vi.advanceTimersByTimeAsync(15000);
  expect(proc.kill).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(15000);
  expect(proc.kill).toHaveBeenCalledWith("SIGTERM");
  proc.emit("close", 1);
  await expect(pending).rejects.toBeInstanceOf(ActorStopped);
  expect(spawn).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});
it("never overlaps polls or applies a late response to the next child", async () => {
  const first = child(),
    second = child();
  let finish!: (ok: boolean) => void;
  const stillWanted = vi
    .fn()
    .mockResolvedValueOnce(true)
    .mockImplementationOnce(
      () =>
        new Promise<boolean>((r) => {
          finish = r;
        }),
    )
    .mockResolvedValue(true);
  const pending = runActor({ ...options, stillWanted });
  await vi.advanceTimersByTimeAsync(60000);
  expect(stillWanted).toHaveBeenCalledTimes(2);
  first.emit("close", 1);
  await vi.advanceTimersByTimeAsync(0);
  finish(false);
  await vi.advanceTimersByTimeAsync(100);
  expect(first.kill).not.toHaveBeenCalled();
  expect(second.kill).not.toHaveBeenCalled();
  second.emit("close", 0);
  await expect(pending).resolves.toMatchObject({ provider: "claude" });
});
it("settles once on spawn error followed by close, and clears all timers", async () => {
  const proc = child();
  const pending = runActor({ ...options, order: ["claude"], timeoutMs: 2000, stillWanted: async () => true });
  await vi.advanceTimersByTimeAsync(0);
  proc.emit("error", new Error("spawn failed"));
  proc.emit("close", 0);
  await expect(pending).rejects.toThrow("spawn failed");
  expect(vi.getTimerCount()).toBe(0);
});
it("continues to honor cancellation", async () => {
  const proc = child();
  const ctrl = new AbortController();
  const pending = runActor({ ...options, signal: ctrl.signal });
  ctrl.abort();
  expect(proc.kill).toHaveBeenCalledWith("SIGTERM");
  proc.emit("close", null);
  await expect(pending).rejects.toBeInstanceOf(ActorStopped);
  expect(spawn).toHaveBeenCalledTimes(1);
});
