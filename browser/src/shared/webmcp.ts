import { useEffect } from "react";
import { useConvex, type ConvexReactClient } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Doc } from "../../../convex/_generated/dataModel";

type Input = Record<string, unknown>;

// Even a saved summary can quote instructions from its source.
const annotations = { readOnlyHint: true, untrustedContentHint: true } as const;

export type ReadingTool = {
  name: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required: string[] };
  annotations: typeof annotations;
  execute: (input: Input) => Promise<unknown>;
};

const queues = ["paper", "article", "newsletter"];
const queueFields = {
  type: { type: "string", enum: queues, default: "paper" },
  archived: { type: "boolean", default: false, description: "Use the archive instead of the active queue." },
};

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

function queue(input: Input) {
  const type = text(input?.type);
  return { type: queues.includes(type) ? type : "paper", archived: input?.archived === true };
}

// Jobs also carry worker diagnostics and mail IDs. Keep those out of the reading.
function item(job: Doc<"jobs">) {
  const { _id, title, url, source, type = "newsletter", status, archived, createdAt, tldr, summaryScores } = job;
  return { _id, title, url, source, type, status, archived, createdAt, tldr, summaryScores };
}

function readingTools(client: Pick<ConvexReactClient, "query">): ReadingTool[] {
  return [
    {
      name: "openworks_list_reading",
      description:
        "List papers, articles or newsletters. The active queue shows the most recently added items first. With archived: true, the list shows the most recently archived items first. Use an item's _id to read it.",
      annotations,
      inputSchema: {
        type: "object",
        properties: {
          ...queueFields,
          limit: { type: "integer", default: 20, description: "Number of items to return, up to 50." },
        },
        required: ["type"],
      },
      async execute(input) {
        const limit = input?.limit;
        const numItems =
          typeof limit === "number" && Number.isFinite(limit) && limit >= 1 ? Math.min(50, Math.floor(limit)) : 20;
        const { page } = await client.query(api.jobs.list, {
          ...queue(input),
          paginationOpts: { cursor: null, numItems },
        });
        return page.map(item);
      },
    },
    {
      name: "openworks_get_reading",
      description: "Read one saved item with its source text, summaries, keywords and scores when available.",
      annotations,
      inputSchema: {
        type: "object",
        properties: { jobId: { type: "string", description: "The _id from a reading list or search result." } },
        required: ["jobId"],
      },
      async execute(input) {
        const jobId = text(input?.jobId);
        if (!jobId) return { error: "jobId is required" };
        // getById accepts a raw string. The summaries query needs a valid job ID.
        const job = await client.query(api.jobs.getById, { jobId });
        if (!job || !queues.includes(job.type ?? "newsletter")) return { error: "no such item" };
        const summaries = await client.query(api.summaries.listByJob, { jobId: job._id });
        return {
          job: { ...item(job), content: job.content },
          summaries: summaries.map(({ embedding: _embedding, ...summary }) => summary),
        };
      },
    },
    {
      name: "openworks_search_reading",
      description: "Find items in one queue by a phrase in a title, summary or chat. Defaults to active papers.",
      annotations,
      inputSchema: {
        type: "object",
        properties: { ...queueFields, query: { type: "string", description: "Text to find." } },
        required: ["query"],
      },
      async execute(input) {
        const query = text(input?.query);
        if (!query) return { error: "query is required" };
        const results = await client.query(api.jobs.searchWithContent, {
          ...queue(input),
          query,
          includeContent: false,
        });
        return results.map(item);
      },
    },
  ];
}

type ModelContext = {
  registerTool: (tool: ReadingTool, options?: { signal: AbortSignal }) => void;
  unregisterTool?: (name: string) => void;
};

function modelContext() {
  try {
    for (const host of [document, navigator]) {
      const context = (host as { modelContext?: ModelContext }).modelContext;
      if (typeof context?.registerTool === "function") return context;
    }
  } catch {
    // If browser policy denies access, skip WebMCP for this page.
  }
}

export function WebMcp() {
  const client = useConvex();
  useEffect(() => {
    const context = modelContext();
    if (!context) return;

    const controller = new AbortController();
    const registered: string[] = [];
    for (const tool of readingTools(client)) {
      try {
        context.registerTool(tool, { signal: controller.signal });
        registered.push(tool.name);
      } catch {
        // A browser can refuse a name that's already in use. Leave that registration alone.
      }
    }
    return () => {
      if (typeof context.unregisterTool === "function") {
        for (const name of registered) context.unregisterTool(name);
      } else {
        controller.abort();
      }
    };
  }, [client]);
  return null;
}
