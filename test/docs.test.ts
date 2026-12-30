import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { AGENT_EVENT_TYPES, CONNECTOR_OPERATIONS, DEFAULT_PROVIDER_ORDER, ENTITY_TYPES } from "@openworks/domain";
import { describe, expect, it } from "vitest";
import { DOC_PAGES } from "../site/src/data/docs";

// The published docs and the code are two lists of the same things. Each case
// reads the code's own list and asks whether a page names every entry, so a
// tab, a setting or an event that ships without its line in the docs fails
// here instead of leaving a reader to find out.
const root = process.cwd();
const page = (slug: string) => readFileSync(resolve(root, `docs/${slug}.md`), "utf8");
const unnamed = (names: readonly string[], slug: string) =>
  names.filter((name) => !page(slug).includes(`\`${name}\``)).sort();

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (["node_modules", "_generated", "test", "dist"].includes(entry)) return [];
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx|mts|mjs)$/.test(entry) ? [path] : [];
  });
}

describe("the published docs", () => {
  it("show how to count existing items after a local update", () => {
    const update = page("getting-started").split("\n## Update\n")[1]?.split("\n## ")[0];
    expect(update?.split("npx convex dev --once")[1]).toContain("npx convex run flow:initializeCounts '{}'");
  });

  it("explain every tab of the app on one page", () => {
    const modes = readFileSync(resolve(root, "browser/src/shared/modes.ts"), "utf8");
    const tabs = [...modes.matchAll(/\{ key: "(\w+)", label:/g)].map((m) => m[1]);
    expect(tabs.length).toBeGreaterThan(8);
    expect(DOC_PAGES.flatMap((p) => p.tabs ?? []).sort()).toEqual(tabs.sort());
  });

  // Set by the system, by Convex, by the CLIs' own setup, or by the worker for its children.
  const NOT_SETTINGS = [
    "HOME",
    "PATH",
    "CLAUDECODE",
    "CLAUDE_CONFIG_DIR",
    "CODEX_HOME",
    "CONVEX_SITE_URL",
    "GH_TOKEN",
    "OPENWORKS_WORKER",
  ];
  it("name every setting the app reads", () => {
    const names = new Set<string>();
    for (const dir of ["convex", "scripts", "packages", "mcp", "browser/src"]) {
      for (const file of sources(resolve(root, dir))) {
        // DEV and PROD are Vite's own, and have no underscore as every setting here does.
        for (const [, name] of readFileSync(file, "utf8").matchAll(/\benv(?:\.|\[")([A-Z][A-Z0-9]*_[A-Z0-9_]+)/g))
          names.add(name);
      }
    }
    for (const name of NOT_SETTINGS) names.delete(name);
    expect(names.size).toBeGreaterThan(20);
    expect(unnamed([...names], "configuration")).toEqual([]);
  });

  it("name every event an agent or a workflow can wait for", () => {
    expect(unnamed(AGENT_EVENT_TYPES, "agents")).toEqual([]);
    expect(unnamed(AGENT_EVENT_TYPES, "workflows")).toEqual([]);
  });

  it("name every workflow step and everything a connector can do", () => {
    const editor = readFileSync(resolve(root, "browser/src/views/workflows/editor.ts"), "utf8");
    const kinds = [...editor.match(/export const kinds = \[([^\]]+)\]/)![1].matchAll(/"(\w+)"/g)].map((m) => m[1]);
    expect(kinds.length).toBeGreaterThan(6);
    expect(unnamed([...kinds, ...CONNECTOR_OPERATIONS.map((op) => op.operation)], "workflows")).toEqual([]);
  });

  it("name every kind of thing a project holds, and every agent CLI", () => {
    expect(unnamed(ENTITY_TYPES, "concepts")).toEqual([]);
    expect(unnamed(DEFAULT_PROVIDER_ORDER, "agent-clis")).toEqual([]);
  });
});
