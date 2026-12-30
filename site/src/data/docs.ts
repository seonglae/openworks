// `tabs` names the app's tabs a page explains. A test compares them with the
// app's own list, so a new tab cannot ship without a page.
export type DocPage = { slug: string; title: string; blurb: string; tabs?: string[] };
export type DocGroup = { label: string; items: DocPage[] };

// The sidebar is also the allow-list: `docs/` holds design notes and runbooks
// that are notes to ourselves, and a page nobody can navigate to is worse on
// the site than absent from it. Adding a doc means adding it here.
export const DOC_GROUPS: DocGroup[] = [
  {
    label: "Start",
    items: [
      {
        slug: "getting-started",
        title: "Getting started",
        blurb: "Clone, provision a Convex deployment, close the backend, and get the UI and the two workers up.",
      },
      {
        slug: "deploy",
        title: "Deploying",
        blurb: "One click puts the backend and the UI in your own Vercel and Convex accounts. The workers stay local.",
      },
      {
        slug: "concepts",
        title: "Concepts",
        blurb: "Projects, entities, references and comments: the substrate every feature is built on.",
      },
    ],
  },
  {
    label: "Working",
    items: [
      {
        slug: "feed",
        title: "Feed",
        blurb: "Where the app opens: one summarized item per screen, with its suggested Notion edits to decide on.",
        tabs: ["feed"],
      },
      {
        slug: "intake",
        title: "Intake",
        blurb: "Newsletters, papers, articles and feeds arrive as jobs, get distilled and scored, and leave as a line.",
        tabs: ["newsletter", "paper", "article"],
      },
      {
        slug: "workflows",
        title: "Workflows",
        blurb: "Draw a graph of agent steps, rooms and your own tools, then run it by hand or from an event.",
        tabs: ["workflows"],
      },
      {
        slug: "content-management",
        title: "Content input/output",
        blurb: "Input, Processing and Output adapters around ordered content lists, and what each one does today.",
      },
      {
        slug: "content-integrity",
        title: "Content integrity",
        blurb: "Persisted revisions, stale-write checks, exact run inputs and migration for existing content.",
      },
      {
        slug: "research",
        title: "Research",
        blurb:
          "Projects on a state machine, with memos, experiments, tables, figures, sections and venues hanging off them.",
        tabs: ["research"],
      },
      {
        slug: "agents",
        title: "Agents",
        blurb: "Subscriptions that fan out on entity events, queue autonomous runs, and post results back as comments.",
      },
      {
        slug: "pull-requests",
        title: "Pull requests",
        blurb: "Open PRs across your accounts and orgs in one queue, with a fix dispatched to a CLI.",
        tabs: ["pr"],
      },
      {
        slug: "digest",
        title: "Digest",
        blurb: "Daily, weekly and monthly emails about your reading, projects and next steps.",
      },
      {
        slug: "everyday",
        title: "Plans, insights and the rest",
        blurb:
          "Trips and todos, quotes filed into Notion, vocabulary with spaced review, meals, and your time in the app.",
        tabs: ["plan", "insights", "vocab", "diet", "usage"],
      },
    ],
  },
  {
    label: "Running it",
    items: [
      {
        slug: "agent-clis",
        title: "Agent CLIs",
        blurb: "How a model call is dispatched, the per-task fallback order, and why there is no provider key.",
      },
      {
        slug: "mcp",
        title: "MCP server",
        blurb: "Over 60 tools so codex, antigravity and claude can read and write the graph directly.",
      },
      {
        slug: "iphone",
        title: "iPhone app",
        blurb: "Build the native app from source, connect it to your deployment, and turn on its notifications.",
      },
      {
        slug: "workers",
        title: "Workers",
        blurb: "The two long-running processes, what each one polls, and how to keep them alive.",
      },
      {
        slug: "auth",
        title: "Auth and sharing",
        blurb: "The owner gate, the service key, and why visibility labels do not grant public access.",
      },
      {
        slug: "configuration",
        title: "Configuration",
        blurb: "Every environment variable, where it is read, and what happens when it is unset.",
      },
    ],
  },
];

export const DOC_SLUGS = DOC_GROUPS.flatMap((g) => g.items.map((i) => i.slug));
export const DOC_PAGES = DOC_GROUPS.flatMap((g) => g.items);
