import { feedCard } from "@openworks/domain";
import { apply, start, type JsonValue } from "@openworks/workflow";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import type { ConnectorView } from "../../convex/connectors";
import type { FeedItem } from "../../convex/feed";
import { MODES } from "../src/shared/modes";
import { paperReview, readingListPage } from "./workflow";

// Invented data for the demo build. Nothing here comes from a real
// deployment: the papers are famous enough to be recognisable, the scores are
// made up, and the projects are named for what they would be rather than for
// anything anyone is working on. Screenshots of the product are taken against
// this, so publishing one never publishes a reading list.

const DAY = 86_400_000;
const NOW = 1_755_000_000_000;
const ago = (days: number) => NOW - days * DAY;
const iso = (days: number) => new Date(ago(days)).toISOString().slice(0, 10);

type Job = Doc<"jobs"> & {
  keywords?: string[];
  scores?: { overall: number };
};

const job = (id: string, over: Partial<Job>): Job => ({
  _id: id as Id<"jobs">,
  _creationTime: ago(1),
  createdAt: ago(1),
  status: "done",
  url: "",
  ...over,
});

const papers: [string, string, number, string[], string[]][] = [
  [
    "Attention Is All You Need",
    "https://arxiv.org/abs/1706.03762",
    9.4,
    ["Transformer", "Self-Attention"],
    [
      "Replaces recurrence with attention, so the whole sequence is seen at once.",
      "Trains in a fraction of the wall clock the recurrent baselines need.",
      "Sets up everything that followed it.",
    ],
  ],
  [
    "Deep Residual Learning for Image Recognition",
    "https://arxiv.org/abs/1512.03385",
    8.8,
    ["ResNet", "Vision"],
    [
      "Each block learns a residual on top of an identity shortcut.",
      "Networks past 100 layers train without the accuracy degrading.",
      "Won ImageNet 2015 and became the default vision backbone.",
    ],
  ],
  [
    "Denoising Diffusion Probabilistic Models",
    "https://arxiv.org/abs/2006.11239",
    8.1,
    ["Diffusion", "Generative"],
    [
      "Learns to reverse a fixed process that adds noise step by step.",
      "A simplified noise-prediction loss is all the training needs.",
      "Matches GAN image quality without adversarial training.",
    ],
  ],
  [
    "Neural Ordinary Differential Equations",
    "https://arxiv.org/abs/1806.07366",
    7.6,
    ["Neural ODE", "Dynamics"],
    [
      "Treats depth as continuous time, with an ODE solver as the forward pass.",
      "The adjoint method trains it in constant memory.",
      "Handles irregularly sampled time series naturally.",
    ],
  ],
  [
    "Chain-of-Thought Prompting",
    "https://arxiv.org/abs/2201.11903",
    7.2,
    ["Reasoning", "Prompting"],
    [
      "Few-shot examples that show the working, not only the answer.",
      "Large gains on arithmetic and commonsense reasoning.",
      "The effect only appears once models are large enough.",
    ],
  ],
  [
    "Mixture-of-Experts with Expert Choice Routing",
    "https://arxiv.org/abs/2202.09368",
    6.4,
    ["MoE", "Routing"],
    [
      "Experts pick their top tokens instead of tokens picking experts.",
      "Load stays balanced without an auxiliary loss.",
      "Converges about twice as fast as top-k token routing.",
    ],
  ],
  [
    "A Survey of Quantisation for Language Models",
    "https://arxiv.org/abs/2402.00000",
    5.1,
    ["Quantisation"],
    [
      "Covers post-training and quantisation-aware methods side by side.",
      "Weights hold up at 4 bits; activations are the harder part.",
      "Lists which methods real inference kernels actually support.",
    ],
  ],
];

const jobs: Job[] = [
  ...papers.map(([title, url, overall, keywords, tldr], i) =>
    job(`p${i}`, {
      type: "paper",
      title,
      url,
      createdAt: ago(i * 0.4),
      _creationTime: ago(i * 0.4),
      keywords,
      scores: { overall },
      tldr,
    }),
  ),
  job("a0", {
    type: "article",
    title: "What actually makes a build reproducible",
    url: "https://example.com/reproducible-builds",
    createdAt: ago(0.2),
    _creationTime: ago(0.2),
    scores: { overall: 7.8 },
  }),
  job("n0", {
    type: "newsletter",
    title: "Weekly roundup, issue 214",
    url: "https://example.com/newsletter/214",
    createdAt: ago(0.6),
    _creationTime: ago(0.6),
  }),
  job("n1", {
    type: "newsletter",
    title: "Weekly roundup, issue 213",
    url: "https://example.com/newsletter/213",
    createdAt: ago(1.6),
    _creationTime: ago(1.6),
  }),
  job("p9", {
    type: "paper",
    title: "Scaling Laws Under a Fixed Compute Budget",
    url: "https://arxiv.org/abs/2403.00000",
    createdAt: ago(0.05),
    _creationTime: ago(0.05),
    status: "summarizing",
  }),
];

const feedKinds: Record<string, { label: string; island: string }> = {
  paper: { label: "Paper", island: "research" },
  article: { label: "Article", island: "productivity" },
  newsletter: { label: "Newsletter", island: "productivity" },
};

// Match the server's eligibility and ordering, using the same job summaries.
const feedItems: FeedItem[] = jobs
  .flatMap((j): FeedItem[] => {
    const kind = j.type ? feedKinds[j.type] : undefined;
    if (!j.type || !kind || j.archived || !j.tldr?.length) return [];
    const item: FeedItem = {
      key: `job:${j._id}`,
      kind: "job",
      island: kind.island,
      at: j.createdAt,
      title: j.title || j.url,
      subtitle: kind.label,
      lines: j.tldr.slice(0, 3),
      open: { tab: j.type, item: j._id },
      jobId: j._id,
      inputSource: { emailId: j.emailId, url: j.url },
      notion: 0,
    };
    return [{ ...item, card: feedCard(item, "en") }];
  })
  .sort((a, b) => b.at - a.at);

const workflow = {
  _id: "w1" as Id<"workflows">,
  _creationTime: ago(5),
  slug: paperReview.id,
  name: paperReview.name,
  version: 2,
  updatedAt: ago(2),
};
const doc = JSON.stringify(paperReview);
const stepText = (value: JsonValue) => (typeof value === "string" ? value : JSON.stringify(value));

// The engine settles input, branch and output. Only the three adapter steps
// have queue rows, which keep their rendered inputs even after completion.
function workflowRun(paper: Job, question: string, status: "running" | "finished") {
  const runId = `run-${paper._id}` as Id<"workflowRuns">;
  const createdAt = paper.createdAt;
  const replies: Partial<Record<string, JsonValue>> = { draft: question };
  if (status === "finished") {
    replies.review = { verdict: "accept", feedback: "The question points to a specific comparison in the paper." };
    replies.notion = `https://www.notion.so/${readingListPage}`;
  }
  let state = start(paperReview, { title: paper.title!, url: paper.url });
  const steps: Doc<"workflowSteps">[] = [];
  for (const node of paperReview.nodes) {
    const { id: nodeId, kind } = node;
    if (kind !== "agent" && kind !== "room" && kind !== "sink") continue;
    const step = state.nodes[nodeId];
    if (step.status !== "ready") continue;
    const output = replies[nodeId];
    const at = createdAt + steps.length * 30_000;
    steps.push({
      _id: `${runId}-${nodeId}` as Id<"workflowSteps">,
      _creationTime: at,
      runId,
      nodeId,
      kind,
      input: stepText(step.input),
      order: kind === "agent" ? node.providers.order : [],
      mode: "agent",
      tools: false,
      outputKind: kind === "room" ? node.output : "text",
      ...(kind === "room" && {
        roomId: `review-${paper._id}`,
        claimedBy: "demo-worker",
        participants: node.participants,
      }),
      ...(kind === "sink" && { connector: node.connector, operation: node.operation }),
      status: output === undefined ? "running" : "done",
      output: output === undefined ? undefined : stepText(output),
      failedOn: [],
      createdAt: at,
      updatedAt: at + 30_000,
    });
    state = apply(
      paperReview,
      state,
      output === undefined ? { type: "started", nodeId } : { type: "succeeded", nodeId, output },
    );
  }
  return {
    _id: runId,
    _creationTime: createdAt,
    workflowId: workflow._id,
    version: workflow.version,
    doc,
    inputs: JSON.stringify(state.inputs),
    state: JSON.stringify(state),
    steps,
    status: state.status,
    output: state.status === "finished" ? stepText(state.output) : undefined,
    createdAt,
    updatedAt: steps.at(-1)!.updatedAt,
  };
}

const workflowRuns = [
  workflowRun(jobs[0], "How does self-attention change what can run in parallel during training?", "running"),
  workflowRun(jobs[1], "How do residual connections affect training error as the network gets deeper?", "finished"),
];

const project = (
  slug: string,
  title: string,
  phase: string,
  kind: "own" | "review",
  days: number,
  over: Record<string, unknown> = {},
) => ({
  _id: slug,
  _creationTime: ago(days),
  slug,
  title,
  kind,
  phase,
  updatedAt: ago(days),
  createdAt: ago(days + 40),
  ...over,
});

const own = [
  project("routing-under-budget", "Routing under a fixed budget", "analysis", "own", 0.2, {
    venue: "NeurIPS",
    deadline: iso(-38),
    keywords: ["routing", "budget"],
  }),
  project("long-context-recall", "What long context actually recalls", "writing", "own", 1.1, {
    venue: "ICLR",
    deadline: iso(-96),
    keywords: ["evaluation", "long context"],
  }),
  project("sparse-probe", "Probing sparsity without a second model", "run", "own", 2.4, {
    keywords: ["interpretability"],
  }),
  project("citation-drift", "Citation drift across preprint revisions", "literature", "own", 5.0, {
    keywords: ["meta-science"],
  }),
  project("held-out-eval", "A held-out set that survives contamination", "ideation", "own", 9.0),
];

const review = [
  project("workshop-batch", "Workshop batch, second round", "ranking", "review", 0.9),
  project("conference-cycle", "Conference cycle reviews", "rebuttal_audit", "review", 3.2),
];

const scoreBuckets = (rows: number[]) => {
  const buckets: Record<string, number> = {};
  for (const v of rows) {
    const bin = (Math.floor(v * 2) / 2).toFixed(1);
    buckets[bin] = (buckets[bin] ?? 0) + 1;
  }
  const sum = rows.reduce((a, b) => a + b, 0);
  return { count: rows.length, min: Math.min(...rows), max: Math.max(...rows), sum, buckets };
};

const paperScores = [9.4, 8.8, 8.1, 7.6, 7.2, 6.4, 5.1, 7.0, 6.8, 8.3, 7.9, 5.6, 6.1, 7.4, 8.6];
const articleScores = [7.8, 6.2, 5.4, 7.1, 6.9];

const dateSeries = (counts: number[]) => counts.map((count, i) => ({ date: iso(counts.length - 1 - i), count }));

// One row per issue-date: [tldr, alphasignal, alphaxiv, paste] item counts.
// `elements` is their sum, which is the bar's height, and `total` counts the
// issues that landed that day rather than the items in them.
const NL_SOURCES = ["tldr", "alphasignal", "alphaxiv", "paste"] as const;
const newsletterDays = (rows: number[][]) =>
  rows.map((row, i) => {
    const srcElements: Record<string, number> = {};
    row.forEach((n, s) => {
      if (n > 0) srcElements[NL_SOURCES[s]] = n;
    });
    const total = Object.keys(srcElements).length;
    return {
      date: iso(rows.length - 1 - i),
      total,
      done: total,
      elements: row.reduce((a, b) => a + b, 0),
      srcElements,
    };
  });

export const queries: Record<string, unknown> = {
  "feed:list": { items: feedItems },
  "workflows:list": [workflow],
  "workflows:get": {
    ...workflow,
    doc,
    versions: [
      {
        _id: "wv1" as Id<"workflowVersions">,
        _creationTime: workflow.updatedAt,
        workflowId: workflow._id,
        version: 1,
        doc: JSON.stringify({ ...paperReview, name: "Paper questions" }),
        createdAt: workflow._creationTime,
      },
    ],
  },
  "workflows:listRuns": workflowRuns.map(({ doc, state, steps, ...row }) => row),
  "workflows:getRun": ({ runId }: { runId: string }) => workflowRuns.find((run) => run._id === runId) ?? null,
  "agentSubscriptions:listAll": [
    {
      _id: "sub1" as Id<"agentSubscriptions">,
      _creationTime: ago(1),
      agentId: `workflow:${workflow.slug}`,
      config: JSON.stringify({ workflow: workflow.slug }),
      eventType: "job.summarized",
      targetType: "paper",
      scope: "global",
      enabled: true,
      createdAt: ago(1),
      updatedAt: ago(1),
    },
  ] satisfies Doc<"agentSubscriptions">[],
  "jobs:count": 11,
  "settings:get": {
    tabs: MODES.map(({ key }) => ({ key, enabled: true })),
    onboarding: { inputs: ["links", "gmail", "github"], outputs: ["notion"], doneAt: 1 },
  },
  "connectors:list": [
    {
      _id: "notion" as Id<"connectors">,
      _creationTime: ago(6),
      type: "notion",
      name: "Reading list",
      auth: "oauth",
      status: "connected",
      hasSecret: true,
      createdAt: ago(6),
      updatedAt: ago(6),
    },
  ] satisfies ConnectorView[],
  "summaries:scoreStats": { paper: scoreBuckets(paperScores), article: scoreBuckets(articleScores) },
  "jobs:jobDateStats": {
    created: dateSeries([2, 5, 3, 8, 6, 4, 7, 9, 5, 3, 6, 8, 4, 7]),
    published: dateSeries([1, 4, 2, 6, 5, 3, 6, 7, 4, 2, 5, 6, 3, 5]),
  },
  // Shaped as NlStats, not as it reads: the old value had `total` where the
  // component wants `count` and no `byDate` at all, so NewsletterDistribution
  // threw on `stats.byDate.length` and took the whole demo down with it. The
  // source keys are the ones NL_SRC_ORDER stacks and colours; anything else
  // falls through to the grey "other" band.
  "jobs:newsletterStats": {
    count: 41,
    done: 38,
    elements: 214,
    bySource: { tldr: 18, alphasignal: 12, alphaxiv: 7, paste: 4 },
    byDate: newsletterDays([
      [3, 6, 2, 1],
      [2, 4, 3, 0],
      [4, 5, 1, 2],
      [3, 3, 2, 1],
      [5, 7, 3, 1],
      [2, 4, 2, 0],
      [4, 6, 4, 2],
      [3, 5, 2, 1],
    ]),
  },
  "research:listByKind": own,
  "research:listByKindReview": review,
  "summaries:listByJob": [],
  "paperLinks:listByJob": [],
  "suggestions:listByJob": [],
};

export const paginated: Record<string, unknown[]> = {
  "jobs:list": jobs,
  "jobs:listPaperRefs": [],
};
