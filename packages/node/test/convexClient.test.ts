import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { createConvexClient } from "../src/convexClient.ts";

type Call = { url: string; body: { path: string; args: Record<string, unknown> } };

// Stands in for the deployment: `kinds` says which endpoint each function is
// actually defined on, and anything else gets the server's real wrong-kind
// message so the probe loop is exercised rather than mocked around.
function fakeDeployment(kinds: Record<string, string>, values: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const impl = (async (url: string, init: { body: string }) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    const endpoint = url.split("/api/")[1];
    const want = kinds[body.path];
    if (want === undefined) return { json: async () => ({ status: "error", errorMessage: "Could not find function" }) };
    if (endpoint !== want) {
      const proper = want[0].toUpperCase() + want.slice(1);
      return {
        json: async () => ({
          status: "error",
          errorMessage: `Trying to execute ${body.path} as Query, but it is defined as ${proper}.`,
        }),
      };
    }
    return { json: async () => ({ status: "success", value: values[body.path] ?? null }) };
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const base = {
  url: "https://x.convex.cloud",
  timeoutMs: 1_000,
  cliFallback: async () => "cli",
};

describe("createConvexClient", () => {
  it("finds a mutation after the query probe is rejected", async () => {
    const { impl, calls } = fakeDeployment({ "jobs:create": "mutation" }, { "jobs:create": { id: 1 } });
    const convex = createConvexClient({ ...base, fetchImpl: impl });
    expect(await convex("jobs:create", {})).toEqual({ id: 1 });
    expect(calls.map((c) => c.url.split("/api/")[1])).toEqual(["query", "mutation"]);
  });

  it("remembers the kind so the second call costs one request", async () => {
    const { impl, calls } = fakeDeployment({ "jobs:create": "mutation" });
    const convex = createConvexClient({ ...base, fetchImpl: impl });
    await convex("jobs:create", {});
    await convex("jobs:create", {});
    expect(calls.length).toBe(3);
    expect(calls[2].url).toContain("/api/mutation");
  });

  it("shares a caller-supplied cache, so another transport's discovery counts", async () => {
    const kindCache = new Map([["jobs:create", "mutation"]]);
    const { impl, calls } = fakeDeployment({ "jobs:create": "mutation" });
    const convex = createConvexClient({ ...base, fetchImpl: impl, kindCache });
    await convex("jobs:create", {});
    expect(calls.length).toBe(1);
  });

  it("throws a real function error instead of walking the other kinds", async () => {
    const { impl, calls } = fakeDeployment({});
    const convex = createConvexClient({ ...base, fetchImpl: impl });
    await expect(convex("jobs:nope", {})).rejects.toThrow("jobs:nope: Could not find function");
    expect(calls.length).toBe(1);
  });

  it("injects the service key, and never overwrites one the caller passed", async () => {
    const { impl, calls } = fakeDeployment({ a: "query", b: "query" });
    const convex = createConvexClient({ ...base, fetchImpl: impl, serviceKey: "sk" });
    await convex("a", {});
    await convex("b", { serviceKey: "explicit" });
    expect(calls[0].body.args.serviceKey).toBe("sk");
    expect(calls[1].body.args.serviceKey).toBe("explicit");
  });

  it("sends no key when none is configured", async () => {
    const { impl, calls } = fakeDeployment({ a: "query" });
    const convex = createConvexClient({ ...base, fetchImpl: impl });
    await convex("a", {});
    expect("serviceKey" in calls[0].body.args).toBe(false);
  });

  it("returns null rather than undefined when a handler returns nothing", async () => {
    const { impl } = fakeDeployment({ a: "query" });
    const convex = createConvexClient({ ...base, fetchImpl: impl });
    expect(await convex("a", {})).toBeNull();
  });

  it("falls back to the CLI when no deployment url resolved, still injecting the key", async () => {
    let seen: unknown;
    const convex = createConvexClient({
      ...base,
      url: null,
      serviceKey: "sk",
      cliFallback: async (_fn, args) => {
        seen = args;
        return "from-cli";
      },
    });
    expect(await convex("a", {})).toBe("from-cli");
    expect(seen).toEqual({ serviceKey: "sk" });
  });
});

describe("connection recovery", () => {
  let index = 0,
    url: string;
  const ok = () => Response.json({ status: "success", value: "ok" });
  const reset = () => new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
  const client = (fetchImpl: typeof fetch, kindCache = new Map<string, string>()) =>
    createConvexClient({ ...base, url, fetchImpl, kindCache });
  beforeEach(() => {
    vi.useFakeTimers();
    url = "https://example.invalid/" + index++;
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  it.each([
    async () => {
      throw reset();
    },
    async () => {
      throw new DOMException("slow", "TimeoutError");
    },
    async () => new Response("unavailable", { status: 502 }),
    async () => Response.json({ status: "error", errorMessage: "Unavailable" }, { status: 503 }),
    async () =>
      ({
        status: 200,
        json: async () => {
          throw reset();
        },
      }) as unknown as Response,
  ])("retries a transient read once with a fresh signal", async (fail) => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementationOnce(fail).mockResolvedValueOnce(ok());
    const response = client(fetchImpl)("jobs:getAllPending", { limit: 2 });
    await vi.advanceTimersByTimeAsync(999);
    expect(fetchImpl).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(await response).toBe("ok");
    const [first, next] = fetchImpl.mock.calls.map((call) => call[1]!);
    expect(first.body).toBe(next.body);
    expect(first.signal).not.toBe(next.signal);
  });
  it("limits concurrent callers across clients to one probe, even after a second reset", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(reset())
      .mockRejectedValueOnce(reset())
      .mockImplementation(async () => ok());
    const first = client(fetchImpl);
    const second = createConvexClient({ ...base, url: url + "/", fetchImpl });
    const failed = expect(first("one")).rejects.toThrow("fetch failed");
    await vi.advanceTimersByTimeAsync(0);
    const waiters = [first("two"), second("three")];
    await vi.advanceTimersByTimeAsync(1000);
    await failed;
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(999);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(await Promise.all(waiters)).toEqual(["ok", "ok"]);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });
  it("holds simultaneous retries behind the in-flight probe without blocking another deployment", async () => {
    let release!: (r: Response) => void;
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(reset())
      .mockRejectedValueOnce(reset())
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            release = r;
          }),
      )
      .mockImplementation(async () => ok());
    const convex = client(fetchImpl);
    const pending = Promise.all([convex("one"), convex("two")]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(await createConvexClient({ ...base, url: url + "/other", fetchImpl })("other")).toBe("ok");
    release(ok());
    expect(await pending).toEqual(["ok", "ok"]);
  });
  it.each(["jobs:setContent", "jobs:setProvider", "summaries:setProviderForJob"])(
    "retries the idempotent mutation %s",
    async (fn) => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ status: "error", errorMessage: "Defined as Mutation" }))
        .mockRejectedValueOnce(reset())
        .mockResolvedValueOnce(ok());
      const result = client(fetchImpl)(fn);
      await vi.advanceTimersByTimeAsync(1000);
      expect(await result).toBe("ok");
      expect(fetchImpl.mock.calls.map(([path]) => String(path).split("/").at(-1))).toEqual([
        "query",
        "mutation",
        "mutation",
      ]);
    },
  );
  it.each([
    "setup:claim",
    "jobs:claimJob",
    "mailbox:claimRequest",
    "digest:claimSend",
    "diet:claimEntry",
    "calendar:claimRequest",
    "researchCitations:claimRequest",
    "agentSubscriptions:claimRun",
    "researchPhaseInfer:claimRun",
    "workflows:claimStep",
    "jobs:recordAttemptResult",
    "digest:markAttempt",
    "chats:reply",
    "other:write",
  ])("never replays %s after losing a response", async (fn) => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(reset());
    await expect(client(fetchImpl, new Map([[fn, "mutation"]]))(fn)).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
  it.each([
    ["jobs:claimJob", "query"],
    ["github:listOpenPRs", "action"],
  ])("does not retry %s on %s", async (fn, kind) => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(reset());
    await expect(client(fetchImpl, new Map([[fn, kind]]))(fn)).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
  it.each([
    [560, "Handler failed"],
    [500, "Unauthorized"],
    [500, "ArgumentValidationError"],
    [500, "Could not find public function"],
    [400, "Validation"],
    [403, "Forbidden"],
  ] as const)("fails immediately for %s %s", async (status, message) => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ status: "error", errorMessage: message }, { status }))
      .mockResolvedValueOnce(ok());
    const convex = client(fetchImpl);
    await expect(convex("one")).rejects.toThrow(message);
    expect(await convex("two")).toBe("ok");
  });
});
