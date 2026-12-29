import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

let root: string;
const owner = { machineId: "local", bootId: "boot" };
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "job-worker-"));
  vi.spyOn(process, "cwd").mockReturnValue(root);
  vi.stubEnv("PATH", root);
  vi.stubEnv("OPENWORKS_MACHINE_ID", owner.machineId);
  vi.stubEnv("AI_PROVIDER", "");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("finishes the same job with Claude after a missing Codex and stays alive for the next job", async () => {
  const { processJob } = await import("../scripts/job-worker.mts");
  const { providerStatus } = await import("../scripts/actor.mts");
  // The first executable disappeared after the claim. Exercise a real spawn error.
  writeFileSync(join(root, "claude"), '#!/bin/sh\nread -r job\necho saved > "$job"\n', { mode: 0o755 });
  const saved: string[] = [];
  for (const jobId of ["one", "two"]) {
    const job = { _id: jobId, type: "pr-fix", claimedBy: owner.machineId, claimBoot: owner.bootId };
    await processJob(job, jobId === "one" ? "codex" : "claude", {
      owner,
      convex: async (fn, args) => {
        if (fn === "jobs:getById")
          return existsSync(join(root, jobId))
            ? { status: "done", provider: "claude" }
            : { ...job, status: "summarizing" };
        if (fn === "summaries:setProviderForJob") saved.push(String(args.provider));
        if (fn === "jobs:recordFailure" || fn === "jobs:release") throw new Error(fn);
        return true;
      },
      heartbeat: async () => {},
      prepare: async () => ({ prompt: jobId + "\n", cwd: root, env: process.env }),
      validate: async () => {},
    });
  }
  expect(saved).toEqual(["claude", "claude"]);
  expect(providerStatus("codex").ready).toBe(false);
});

it.each([
  ["failed to save", true],
  ["rate limit exceeded", false],
  ["not signed in", false],
] as const)("falls back locally after %s and records only job failures", async (message, failed) => {
  const { processJob } = await import("../scripts/job-worker.mts");
  const { providerStatus } = await import("../scripts/actor.mts");
  writeFileSync(join(root, "codex"), `#!/bin/sh\necho "${message}" >&2\nexit 1\n`, { mode: 0o755 });
  writeFileSync(join(root, "claude"), "#!/bin/sh\necho saved > finished\n", { mode: 0o755 });
  const job = { _id: "job", type: "article" };
  const running = { ...job, status: "summarizing", claimedBy: owner.machineId, claimBoot: owner.bootId };
  const convex = vi.fn(async (fn: string, args: Record<string, unknown>) => {
    if (fn === "jobs:getById")
      return existsSync(join(root, "finished")) ? { status: "suggested", provider: "claude" } : running;
    return true;
  });
  const validate = vi.fn();
  await processJob(job, "codex", {
    owner,
    convex,
    validate,
    heartbeat: async () => {},
    prepare: async () => ({ prompt: "save", cwd: root, env: process.env }),
  });
  expect(convex.mock.calls.filter(([fn]) => fn === "jobs:beginAttempt").map(([, args]) => args.provider)).toEqual([
    "codex",
    "claude",
  ]);
  expect(convex.mock.calls.filter(([fn]) => fn === "jobs:recordFailure")).toHaveLength(failed ? 1 : 0);
  expect(providerStatus("codex").ready).toBe(failed);
  expect(validate).toHaveBeenCalledWith(job._id);
});

it.each([null, { archived: true }, { status: "error" }, { claimedBy: "other" }, { claimBoot: "later" }])(
  "leaves an obsolete job alone after the child exits (%j)",
  async (change) => {
    const { processJob } = await import("../scripts/job-worker.mts");
    writeFileSync(join(root, "claude"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const live = change && { status: "summarizing", claimedBy: owner.machineId, claimBoot: owner.bootId, ...change };
    const convex = vi.fn(async (fn: string) => (fn === "jobs:getById" ? live : true));
    await processJob({ _id: "job" }, "claude", {
      owner,
      convex,
      validate: vi.fn(),
      heartbeat: async () => {},
      prepare: async () => ({ prompt: "save", cwd: root, env: process.env }),
    });
    expect(convex.mock.calls.map(([fn]) => fn)).toEqual(["jobs:beginAttempt", "jobs:getById"]);
  },
);

it.each(["unsaved", "rate limit exceeded"])("refreshes readiness before releasing a job after %s", async (message) => {
  const { processJob } = await import("../scripts/job-worker.mts");
  writeFileSync(join(root, "claude"), `#!/bin/sh\necho "${message}" >&2\nexit 1\n`, { mode: 0o755 });
  const calls: string[] = [];
  await processJob({ _id: "unavailable" }, "claude", {
    owner,
    convex: async (fn, args) => {
      calls.push(fn);
      if (fn === "jobs:getById") return { status: "summarizing", claimedBy: owner.machineId, claimBoot: owner.bootId };
      if (fn === "jobs:release") expect(args).toMatchObject({ ...owner, jobId: "unavailable", reason: message });
      return true;
    },
    heartbeat: async () => {
      calls.push("heartbeat");
    },
    prepare: async () => ({ prompt: "save", cwd: root, env: process.env }),
    validate: vi.fn(),
  });
  expect(calls.includes("jobs:recordFailure")).toBe(message === "unsaved");
  expect(calls.slice(-2)).toEqual(["heartbeat", "jobs:release"]);
});
