import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ActorStopped } from "../scripts/actor.mts";
import { runWorkflowConnector } from "../scripts/workflow-connector.mts";

let root: string;
let vaultPath: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openworks-vault-"));
  vaultPath = join(root, "notes");
  await mkdir(vaultPath);
});
afterEach(async () => rm(root, { recursive: true, force: true }));

function note(path: string, markdown?: string, mode = "replace", wanted = true) {
  const read = markdown === undefined;
  return runWorkflowConnector({
    kind: read ? "source" : "sink",
    connector: "obsidian",
    operation: read ? "readNote" : "writeNote",
    vaultPath,
    input: JSON.stringify(read ? { path } : { path, markdown, mode }),
    stillWanted: async () => wanted,
  });
}

describe("Obsidian workflow steps", () => {
  it("returns the vault-relative receipt and reads exactly what replace and append wrote", async () => {
    const path = "research/오늘.md";
    expect(await note(path, "first")).toBe(path);
    expect(await note(path)).toBe("first");
    expect(await note(path, "# Ink")).toBe(path);
    expect(await note(path, "\n- Paper", "append")).toBe(path);
    expect(await note(path)).toBe("# Ink\n- Paper");
    expect(await readFile(join(vaultPath, path), "utf8")).toBe("# Ink\n- Paper");
    await expect(note(path, "discard", "unexpected")).rejects.toThrow(/mode/);
    await expect(note(path, "discard", "replace", false)).rejects.toBeInstanceOf(ActorStopped);
    expect(await note(path)).toBe("# Ink\n- Paper");
  });

  it("rejects traversal, absolute escapes, symlinked ancestors, files and dangling links", async () => {
    const sibling = join(root, "notes-other");
    await mkdir(sibling);
    const outside = join(sibling, "secret.md");
    await writeFile(outside, "private");
    await symlink(sibling, join(vaultPath, "outside"));
    await symlink(outside, join(vaultPath, "linked.md"));
    await symlink(join(sibling, "new.md"), join(vaultPath, "dangling.md"));
    for (const path of ["../notes-other/secret.md", outside, "outside/secret.md", "linked.md"]) {
      await expect(note(path)).rejects.toThrow(/escapes/);
      await expect(note(path, "edit")).rejects.toThrow(/escapes/);
    }
    await expect(note("outside/nested/file.md", "edit")).rejects.toThrow(/escapes/);
    await expect(note("dangling.md", "edit", "append")).rejects.toThrow();
    await expect(readFile(join(sibling, "new.md"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(join(sibling, "nested"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(outside, "utf8")).toBe("private");
  });
});
