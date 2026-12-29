import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

import { discoverProjects } from "../scripts/config.mjs";

const SCRIPTS = resolve(process.cwd(), "scripts");

// Node resolves a relative import against the importing file, so moving a
// script into a directory breaks every `./` specifier in it. Nothing else here
// notices: the scripts are entry points, so no test imports them, tsc does not
// read .mjs, and the failure only appears when someone runs one by hand and
// gets ERR_MODULE_NOT_FOUND before a line of it executes.
describe("the operator scripts", () => {
  const scripts = readdirSync(SCRIPTS).filter((f) => f.endsWith(".mjs") || f.endsWith(".mts"));

  it("are all there", () => {
    expect(scripts.length).toBeGreaterThan(0);
  });

  it.each(scripts)("%s imports only files that exist", (name) => {
    const file = join(SCRIPTS, name);
    const source = readFileSync(file, "utf8");
    const specifiers = [...source.matchAll(/^\s*import\s[^"']*["'](\.[^"']+)["']/gm)].map((m) => m[1]);
    for (const spec of specifiers) {
      expect(existsSync(resolve(dirname(file), spec)), `${name} imports ${spec}`).toBe(true);
    }
  });
});

// The app points people without a plan at this script. It left out the service
// key, so all it could do was fail.
it("imports plan files with the service key", async () => {
  const root = mkdtempSync(join(tmpdir(), "openworks-plans-"));
  mkdirSync(join(root, "trip"));
  writeFileSync(
    join(root, "trip", "plan.md"),
    "---\ntitle: Spring trip\n---\n\n## 2027-05-04 Arrival\n\n### todos\n\n- [ ] Buy a ticket\n",
  );
  const calls: { path: string; args: Record<string, unknown> }[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    calls.push(JSON.parse(body));
    response.end(JSON.stringify({ status: "success", value: null }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await promisify(execFile)(resolve("node_modules/.bin/tsx"), [join(SCRIPTS, "sync-plans.mjs")], {
      env: {
        PATH: process.env.PATH,
        HOME: root,
        CONVEX_URL: url,
        OPENWORKS_SERVICE_KEY: "key",
        OPENWORKS_PR_ROOT: root,
      },
    });
  } finally {
    server.close();
  }
  expect(calls).toEqual([{ path: "plans:upsertPlan", args: expect.anything(), format: "json" }]);
  expect(calls[0].args).toMatchObject({
    serviceKey: "key",
    slug: "trip",
    title: "Spring trip",
    days: [{ date: "2027-05-04", dayLabel: "Arrival" }],
    items: [{ kind: "todo", title: "Buy a ticket", done: false }],
  });
});

// The list used to be written into the source, which named one person's
// checkouts and was wrong on every other machine.
describe("project discovery", () => {
  const root = mkdtempSync(join(tmpdir(), "openworks-projects-"));
  mkdirSync(join(root, "MyProject", ".git"), { recursive: true });
  mkdirSync(join(root, "other-thing", ".git"), { recursive: true });
  mkdirSync(join(root, "not-a-checkout"), { recursive: true });
  mkdirSync(join(root, ".hidden", ".git"), { recursive: true });

  it("finds the git checkouts beside the repo and slugs their names", () => {
    process.env.OPENWORKS_PROJECTS_ROOT = root;
    expect(discoverProjects()).toEqual({ "my-project": "MyProject", "other-thing": "other-thing" });
    delete process.env.OPENWORKS_PROJECTS_ROOT;
  });

  it("returns nothing rather than throwing when the root does not exist", () => {
    process.env.OPENWORKS_PROJECTS_ROOT = join(root, "absent");
    expect(discoverProjects()).toEqual({});
    delete process.env.OPENWORKS_PROJECTS_ROOT;
  });
});
