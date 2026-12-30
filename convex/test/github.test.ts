import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../_generated/api";
import { auth, withConvex } from "./harness.setup";

// The actions check for a token before reaching the stubbed requests.
const PRIOR_TOKEN = process.env.GITHUB_TOKEN;

beforeEach(() => {
  process.env.GITHUB_TOKEN = "test-token-never-sent";
});

afterEach(() => {
  if (PRIOR_TOKEN === undefined) delete process.env.GITHUB_TOKEN;
  else process.env.GITHUB_TOKEN = PRIOR_TOKEN;
  vi.unstubAllGlobals();
});

describe("listing open pull requests", () => {
  it("asks GitHub nothing when no user or org is configured", async () => {
    const t = withConvex();
    // Nothing in settings, so the scope is empty. Unscoped, `is:pr is:open`
    // matches every open pull request on GitHub: 1000 results from 346
    // unrelated repos, 41s, past the caller's timeout. A fetch here at all is
    // the bug, whatever it would have returned.
    const fetchSpy = vi.fn(() => {
      throw new Error("listOpenPRs searched GitHub with no scope");
    });
    vi.stubGlobal("fetch", fetchSpy);

    const result = await t.action(api.github.listOpenPRs, { ...auth });

    expect(result).toEqual({});
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects a refused search instead of reporting an empty queue", async () => {
    const t = withConvex();
    await t.mutation(api.settings.setGithub, { ...auth, orgs: "team" });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ message: "Bad credentials" }, { status: 401 })));

    await expect(t.action(api.github.listOpenPRs, auth)).rejects.toThrow(/GitHub.*401/);
  });
});

describe("reading pull request status", () => {
  const pr = { repo: "team/app", number: 7 };
  const unavailable = { checksState: "unavailable", checksPass: 0, checksTotal: 0 };

  it.each([403, 404, 429])("keeps details for other PRs when one lookup returns HTTP %i", async (status) => {
    const t = withConvex();
    const other = { repo: "team/site", number: 7 };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.endsWith("/repos/team/app/pulls/7")
          ? Response.json({ message: "Unavailable" }, { status })
          : Response.json({
              head: { ref: "topic" },
              mergeable: true,
              mergeable_state: "behind",
              changed_files: 3,
              commits: 2,
              additions: 14,
              deletions: 5,
            }),
      ),
    );

    const rows = await t.action(api.github.listPRDetails, { ...auth, prs: [pr, other] });
    expect(rows).toEqual([
      {
        ...pr,
        detailsUnavailable: true,
        mergeable: null,
        behindBy: 0,
        branch: "",
        changedFiles: 0,
        commits: 0,
        additions: 0,
        deletions: 0,
      },
      {
        ...other,
        mergeable: true,
        behindBy: 1,
        branch: "topic",
        changedFiles: 3,
        commits: 2,
        additions: 14,
        deletions: 5,
      },
    ]);
  });

  it("lets a client keep reading checks after a refused PR lookup", async () => {
    const t = withConvex();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({ message: "Forbidden" }, { status: 403 }))
        .mockResolvedValueOnce(Response.json({ head: { sha: "abc" } }))
        .mockResolvedValueOnce(Response.json({ check_runs: [{ conclusion: "failure", status: "completed" }] })),
    );

    const first = await t.action(api.github.getChecks, { ...auth, ...pr });
    const next = await t.action(api.github.getChecks, { ...auth, ...pr, number: 8 });
    expect(first).toEqual(unavailable);
    expect(next).toMatchObject({ checksState: "failure", checksPass: 0, checksTotal: 1 });
  });

  it("leaves an existing conflict intact if mergeability is unknown and check runs fail", async () => {
    const t = withConvex();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({ head: { sha: "abc" }, mergeable: null }))
        .mockRejectedValueOnce(new Error("offline")),
    );

    const checks = await t.action(api.github.getChecks, { ...auth, ...pr });
    expect({ mergeable: false, ...checks }).toEqual({ mergeable: false, ...unavailable });
  });

  it.each([403, 429])("keeps conflicts and distinguishes HTTP %i on check runs from no checks", async (status) => {
    const t = withConvex();
    const pull = { head: { sha: "abc" }, mergeable: false, mergeable_state: "dirty" };
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(Response.json(pull))
        .mockResolvedValueOnce(Response.json({ message: "Unavailable" }, { status }))
        .mockResolvedValueOnce(Response.json(pull))
        .mockResolvedValueOnce(Response.json({ check_runs: [] })),
    );

    await expect(t.action(api.github.getChecks, { ...auth, ...pr })).resolves.toEqual({
      ...unavailable,
      mergeable: false,
      mergeableState: "dirty",
    });
    await expect(t.action(api.github.getChecks, { ...auth, ...pr })).resolves.toMatchObject({ checksState: "none" });
  });
});
