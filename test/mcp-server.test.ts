import { spawn } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_EVENT_TYPES, AGENT_RUN_STATUSES, JOB_TYPES } from "@openworks/domain";
import { afterAll, describe, expect, it } from "vitest";

// The research MCP server is the one thing here that no other test can reach.
// It runs under bare node rather than tsx, imports no workspace package, and is
// launched by the agent CLIs rather than by this repo, so a typecheck says
// nothing about whether it starts and `pnpm test` never loaded it.
//
// That gap is expensive because the failure is silent. `zod` was imported but
// never declared, which npm's flat node_modules resolved anyway as a transitive
// dependency of the MCP SDK; under pnpm only declared dependencies are linked,
// so every launch died on ERR_MODULE_NOT_FOUND before serving a single tool. A
// CLI whose MCP server fails to start simply has no research tools and carries
// on without them, and nothing anywhere says so.
//
// So this asserts the one property that failure violates: it starts, and it
// answers. A handshake against the real binary is the only check that covers an
// undeclared import, since every cheaper check passes while it is broken.

// From the runner's root rather than this file's own directory: `import.meta`
// is not available under the CommonJS target the test tsconfig builds to.
const SERVER = resolve(process.cwd(), "mcp/research-server.mjs");

type Rpc = {
  id?: number;
  result?: {
    tools?: { name: string; inputSchema?: { properties?: Record<string, any> } }[];
    content?: { text: string }[];
  };
};

// A live stdio session, torn down once for the whole file: startup dominates
// the cost and every case here asks the same process a different question.
function session(server = SERVER, env = process.env) {
  const proc = spawn("node", [server], { stdio: ["pipe", "pipe", "pipe"], env });
  let stdout = "";
  let stderr = "";
  proc.stdout.setEncoding("utf8");
  proc.stderr.setEncoding("utf8");
  proc.stdout.on("data", (d: string) => (stdout += d));
  proc.stderr.on("data", (d: string) => (stderr += d));

  // Exiting at all is a failure here, so it is captured rather than awaited:
  // the assertion belongs to whichever request was in flight.
  let exited: string | null = null;
  proc.on("exit", (code) => (exited = `exited ${code}: ${stderr.slice(0, 400)}`));

  const call = (id: number, method: string, params: unknown) =>
    new Promise<Rpc>((ok, fail) => {
      const started = Date.now();
      proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      const poll = setInterval(() => {
        if (exited) {
          clearInterval(poll);
          fail(new Error(exited));
          return;
        }
        for (const line of stdout.split("\n")) {
          if (!line.trim()) continue;
          let msg: Rpc;
          try {
            msg = JSON.parse(line) as Rpc;
          } catch {
            continue;
          }
          if (msg.id === id) {
            clearInterval(poll);
            ok(msg);
            return;
          }
        }
        if (Date.now() - started > 20_000) {
          clearInterval(poll);
          fail(new Error(`no reply to ${method}; stderr: ${stderr.slice(0, 400)}`));
        }
      }, 50);
    });

  return { call, stop: () => proc.kill() };
}

const s = session();
afterAll(() => s.stop());

describe("the research MCP server", () => {
  // Otherwise a moved server file or an unexpected cwd reads as a spawn that
  // produced no reply, which is the same symptom as the bug this file guards.
  it("is where the CLIs are configured to find it", () => {
    expect(existsSync(SERVER)).toBe(true);
  });

  it("starts and completes a handshake", async () => {
    const res = await s.call(1, "initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "vitest", version: "1" },
    });
    expect(res.result).toBeTruthy();
  }, 30_000);

  // Registering a tool is what evaluates its zod schema, so a missing zod takes
  // the whole surface down rather than one tool.
  it("serves the research tool surface", async () => {
    const res = await s.call(2, "tools/list", {});
    const names = (res.result?.tools ?? []).map((t) => t.name);
    expect(names.length).toBeGreaterThan(40);
    // The entry points every agent uses to find, advance and discuss a project.
    expect(names).toContain("list_projects");
    expect(names).toContain("advance");
    expect(names).toContain("post_comment");
    expect(names).toEqual(
      expect.arrayContaining([
        "list_workflows",
        "get_workflow",
        "save_workflow",
        "run_workflow",
        "get_workflow_run",
        "cancel_workflow_run",
      ]),
    );
    expect(names).toContain("save_report");
    expect(names).toContain("list_reports");
  }, 30_000);
  it("exposes read tokens and provenance on every versioned write surface", async () => {
    const res = await s.call(3, "tools/list", {});
    const tools = new Map((res.result?.tools ?? []).map((tool) => [tool.name, tool]));
    for (const name of [
      "save_memo",
      "delete_memo",
      "save_experiment",
      "delete_experiment",
      "save_section",
      "delete_section",
      "fork_section",
      "save_tex",
      "delete_tex",
      "fork_tex",
    ]) {
      expect(tools.get(name)?.inputSchema?.properties, name).toHaveProperty("expectedRevision");
      expect(tools.get(name)?.inputSchema?.properties, name).toHaveProperty("runId");
      expect(tools.get(name)?.inputSchema?.properties, name).toHaveProperty("sourceRevisionIds");
    }
    for (const name of ["fork_section", "fork_tex"])
      expect(tools.get(name)?.inputSchema?.properties).toHaveProperty("expectedSourceRevision");
    for (const name of ["get_content_head", "list_content_revisions", "get_content_revision"])
      expect(tools.has(name)).toBe(true);
    expect(tools.get("post_comment")?.inputSchema?.properties).toHaveProperty("runId");
  }, 30_000);

  // node 22 loads .ts by itself only from 22.18 on, and the CLI that starts this
  // file brings its own node, so a workspace import keeps it from starting there.
  it("loads no TypeScript, and its copies of the domain's lists are equal", async () => {
    expect(readFileSync(SERVER, "utf8")).not.toMatch(/from "@openworks\//);
    const res = await s.call(4, "tools/list", {});
    const property = (tool: string, name: string) =>
      res.result?.tools?.find((t) => t.name === tool)?.inputSchema?.properties?.[name];
    expect(property("subscribe_agent", "eventType").enum).toEqual([...AGENT_EVENT_TYPES]);
    expect(property("list_agent_runs", "status").enum).toEqual([...AGENT_RUN_STATUSES]);
    expect(JSON.stringify(property("subscribe_agent", "targetType"))).toContain(JSON.stringify([...JOB_TYPES]));
  }, 30_000);

  it("has a line in the docs for every tool", async () => {
    const res = await s.call(5, "tools/list", {});
    const page = readFileSync(resolve(process.cwd(), "docs/mcp.md"), "utf8");
    expect((res.result?.tools ?? []).map((t) => t.name).filter((name) => !page.includes(`\`${name}\``))).toEqual([]);
  }, 30_000);
});

// An agent working in some other project exports nothing, so the server has to
// find the key by itself. Without it every tool answers "auth required".
describe("the service key", () => {
  it("comes from .env.local when the CLI that started the server exports none", async () => {
    const root = mkdtempSync(join(tmpdir(), "openworks-mcp-"));
    mkdirSync(join(root, "mcp"));
    mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
    copyFileSync(SERVER, join(root, "mcp/research-server.mjs"));
    for (const name of ["@modelcontextprotocol", "zod"])
      symlinkSync(resolve(process.cwd(), "node_modules", name), join(root, "node_modules", name));
    // Stands in for the convex CLI and answers with the arguments it was given.
    const cli = join(root, "node_modules/.bin/convex");
    writeFileSync(cli, '#!/bin/sh\nprintf "%s" "$3"\n');
    chmodSync(cli, 0o755);
    writeFileSync(join(root, ".env.local"), "OPENWORKS_SERVICE_KEY=from-the-file\n");

    const { OPENWORKS_SERVICE_KEY: _exported, ...env } = process.env;
    const other = session(join(root, "mcp/research-server.mjs"), env);
    try {
      await other.call(1, "initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "vitest", version: "1" },
      });
      const res = await other.call(2, "tools/call", { name: "list_workflows", arguments: {} });
      expect(JSON.parse(res.result!.content![0].text)).toEqual({ serviceKey: "from-the-file" });
    } finally {
      other.stop();
    }
  }, 30_000);
});
