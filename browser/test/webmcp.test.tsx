import { render } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebMcp, type ReadingTool } from "../src/shared/webmcp";

const client = { query: vi.fn<(ref: FunctionReference<"query">, args: unknown) => Promise<unknown>>() };
vi.mock("convex/react", () => ({ useConvex: () => client }));

// Generated references are proxies. Compare the function names the client would send.
const calls = () => client.query.mock.calls.map(([ref, args]) => [getFunctionName(ref), args]);

function install(host: Document | Navigator, context: unknown) {
  Object.defineProperty(host, "modelContext", { configurable: true, value: context });
}

function registry(host: Document | Navigator = document) {
  const tools = new Map<string, ReadingTool>();
  const registerTool = vi.fn((tool: ReadingTool) => tools.set(tool.name, tool));
  const unregisterTool = vi.fn((name: string) => tools.delete(name));
  install(host, { registerTool, unregisterTool });
  return { tools, registerTool, unregisterTool };
}

afterEach(() => {
  client.query.mockReset();
  Reflect.deleteProperty(document, "modelContext");
  Reflect.deleteProperty(navigator, "modelContext");
});

describe("WebMCP registration", () => {
  it("publishes the three read-only tools once on the document, without fetching any reading", () => {
    const page = registry();
    const fallback = registry(navigator);
    const view = render(<WebMcp />);
    view.rerender(<WebMcp />);
    expect(fallback.registerTool).not.toHaveBeenCalled();
    expect(page.registerTool).toHaveBeenCalledTimes(3);
    expect(client.query).not.toHaveBeenCalled();
    const required = {
      openworks_list_reading: ["type"],
      openworks_get_reading: ["jobId"],
      openworks_search_reading: ["query"],
    };
    expect([...page.tools.keys()].sort()).toEqual(Object.keys(required).sort());
    for (const [name, fields] of Object.entries(required)) {
      const tool = page.tools.get(name)!;
      expect(tool.description).toBeTruthy();
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, untrustedContentHint: true });
      expect(tool.inputSchema).toMatchObject({ type: "object", required: fields });
      for (const field of fields) expect(tool.inputSchema.properties).toHaveProperty(field);
    }
    view.unmount();
    expect(page.tools.size).toBe(0);
  });

  it("falls back to the navigator and only removes tools the browser accepted", () => {
    install(document, {});
    const fallback = registry(navigator);
    fallback.registerTool.mockImplementationOnce(() => {
      throw new Error("Name already registered");
    });
    const view = render(<WebMcp />);
    const accepted = [...fallback.tools.keys()];
    expect(accepted).toHaveLength(2);
    view.unmount();
    expect(fallback.unregisterTool.mock.calls.map(([name]) => name)).toEqual(accepted);
  });

  it("ends registrations by signal when the browser has no unregisterTool", () => {
    const signals: AbortSignal[] = [];
    install(document, {
      registerTool: (_tool: ReadingTool, options: { signal: AbortSignal }) => signals.push(options.signal),
    });
    const view = render(<WebMcp />);
    expect(signals.map((signal) => signal.aborted)).toEqual([false, false, false]);
    view.unmount();
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });

  it("leaves browsers without WebMCP alone", () => {
    install(navigator, { registerTool: false });
    render(<WebMcp />).unmount();
    expect(client.query).not.toHaveBeenCalled();
  });

  it("keeps the workspace usable when the browser blocks access to the API", () => {
    const fallback = registry(navigator);
    Object.defineProperty(document, "modelContext", {
      configurable: true,
      get() {
        throw new DOMException("Access denied", "SecurityError");
      },
    });
    render(<WebMcp />).unmount();
    expect(fallback.registerTool).not.toHaveBeenCalled();
    expect(client.query).not.toHaveBeenCalled();
  });
});

function reading() {
  const { tools } = registry();
  render(<WebMcp />);
  return {
    list: tools.get("openworks_list_reading")!.execute,
    get: tools.get("openworks_get_reading")!.execute,
    search: tools.get("openworks_search_reading")!.execute,
  };
}

describe("reading through WebMCP", () => {
  const paper = { _id: "j1", title: "Cloud cover", type: "paper", status: "done", url: "https://example.org/clouds" };

  it("lists the first page in queue order without sending diagnostics or source text", async () => {
    const { list } = reading();
    const next = { ...paper, _id: "j2", status: "pending" };
    client.query.mockResolvedValue({ page: [{ ...paper, contentPreview: "Excerpt", failedOn: [] }, next] });
    expect(await list({ type: "paper" })).toEqual([paper, next]);
    expect(calls()).toEqual([
      ["jobs:list", { type: "paper", archived: false, paginationOpts: { cursor: null, numItems: 20 } }],
    ]);
  });

  it("describes and preserves archive order when the older paper was archived last", async () => {
    const { tools } = registry();
    render(<WebMcp />);
    const list = tools.get("openworks_list_reading")!;
    const older = { ...paper, createdAt: 1, archived: true, archivedAt: 4 };
    const newer = { ...paper, _id: "j2", createdAt: 2, archived: true, archivedAt: 3 };
    client.query.mockResolvedValue({ page: [older, newer] });
    expect(await list.execute({ type: "paper", archived: true })).toMatchObject([
      { _id: older._id },
      { _id: newer._id },
    ]);
    expect(list.description).toContain("most recently archived items first");
  });

  it.each([
    [{ type: " article ", archived: true, limit: 6 }, "article", true, 6],
    [{ type: "newsletter", archived: "true", limit: 1.5 }, "newsletter", false, 1],
    [{ type: "pr-fix", limit: 9999, serviceKey: "ignored" }, "paper", false, 50],
    [{ type: [], limit: -1 }, "paper", false, 20],
    [{ limit: Infinity }, "paper", false, 20],
  ] as const)("bounds the requested queue and page for %j", async (input, type, archived, numItems) => {
    client.query.mockResolvedValue({ page: [] });
    await reading().list(input);
    expect(calls()).toEqual([["jobs:list", { type, archived, paginationOpts: { cursor: null, numItems } }]]);
  });

  it("uses the normal search without enabling full source text or forwarding extra arguments", async () => {
    const { search } = reading();
    client.query.mockResolvedValue([{ ...paper, emailId: "private" }]);
    expect(await search({ query: "  cloud cover ", includeContent: true })).toEqual([paper]);
    await search({ query: "Rain", type: "newsletter", archived: true });
    expect(calls()).toEqual([
      ["jobs:searchWithContent", { query: "cloud cover", type: "paper", archived: false, includeContent: false }],
      ["jobs:searchWithContent", { query: "Rain", type: "newsletter", archived: true, includeContent: false }],
    ]);
  });

  it("opens the item and its summaries with scores and keywords", async () => {
    const job = { ...paper, content: "Source text" };
    const summary = { index: 0, summary: "A cloudy day", keywords: ["rain"], scores: { overall: 8 } };
    client.query
      .mockResolvedValueOnce({ ...job, claimedBy: "worker" })
      .mockResolvedValueOnce([{ ...summary, embedding: [1] }]);
    expect(await reading().get({ jobId: " j1 " })).toEqual({ job, summaries: [summary] });
    expect(calls()).toEqual([
      ["jobs:getById", { jobId: "j1" }],
      ["summaries:listByJob", { jobId: "j1" }],
    ]);
  });

  it("answers malformed requests before querying the workspace", async () => {
    const { get, search } = reading();
    expect(await get({})).toEqual({ error: "jobId is required" });
    expect(await get({ jobId: 3 })).toEqual({ error: "jobId is required" });
    expect(await search({ query: " \n " })).toEqual({ error: "query is required" });
    expect(client.query).not.toHaveBeenCalled();
  });

  it.each([null, { _id: "other", type: "pr-fix" }])(
    "does not query summaries for a missing or unrelated job (%j)",
    async (job) => {
      client.query.mockResolvedValueOnce(job);
      expect(await reading().get({ jobId: "other" })).toEqual({ error: "no such item" });
      expect(calls()).toEqual([["jobs:getById", { jobId: "other" }]]);
    },
  );
});
