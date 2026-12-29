import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sourceReload, watchSources } from "../src/reload.ts";

let root: string;
function write(name: string, content = "one") {
  const file = join(root, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sources-"));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

it.each([
  "worker.mts",
  "scripts/worker.mts",
  "scripts/agent-worker.mts",
  "scripts/actor.mts",
  "mcp/tools/server.mjs",
  "packages/domain/src/inner/types.ts",
])("sees additions, edits and removals in %s", (name) => {
  const before = watchSources(root);
  const file = write(name);
  expect(before()).toBe(true);
  const after = watchSources(root);
  expect(after()).toBe(false);
  write(name, "longer content");
  expect(after()).toBe(true);
  const updated = watchSources(root);
  rmSync(file);
  expect(updated()).toBe(true);
});
it("ignores UI, deployment, test and output files", () => {
  const changed = watchSources(root);
  for (const name of [
    "browser/src/app.ts",
    "convex/jobs.ts",
    "packages/domain/test/spec.ts",
    "node_modules/x.ts",
    "tmp/output.mts",
    "scripts/log.txt",
  ])
    write(name);
  expect(changed()).toBe(false);
});
it.each([true, false])("drains until idle or the 25 minute deadline (hang=%s)", (hang) => {
  vi.useFakeTimers();
  let busy = true;
  const exit = vi.fn();
  const reload = sourceReload(root, () => busy, exit);
  reload.check();
  expect(reload.draining).toBe(false);
  write("scripts/worker.mts");
  reload.check();
  expect(reload.draining).toBe(true);
  vi.advanceTimersByTime(hang ? 1499000 : 1000);
  expect(exit).not.toHaveBeenCalled();
  busy = hang;
  reload.check();
  vi.advanceTimersByTime(1000);
  expect(exit).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});
