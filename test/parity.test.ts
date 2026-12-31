import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

// What you can do in the web app and in the iPhone app, by the server functions
// each one calls. Whatever a screen reads or changes goes through one of those,
// so a call this list does not have is something one app has just gained. Build
// it in the other app too and list it under `both`, or list it under the app
// that has it and say why the other does not.
//
// A feature that never reaches the server, such as the share sheet, has an
// empty list. No test can notice a new one, so add it here by hand.
type Feature = { what: string; both?: string[]; web?: string[]; iphone?: string[]; why?: string };

const features: Feature[] = [
  { what: "The feed, one item at a time", both: ["feed:list"] },
  {
    what: "Reading lists with search, scores, topics and counts",
    both: [
      "flow:counts",
      "jobs:getById",
      "jobs:listByScore",
      "jobs:listOffset",
      "jobs:searchWithContent",
      "topics:list",
      "topics:members",
    ],
    web: ["jobs:list"],
    why: "The web keeps its lists live. The iPhone app loads a page at a time.",
  },
  { what: "Find insights, plans and research projects by name", both: ["search:elsewhere"] },
  {
    what: "Items from one day or one sender",
    web: ["jobs:listByDate"],
    why: "On the web you select a bar in the statistics. In the iPhone app only the score bars open a list.",
  },
  {
    what: "Statistics by score, sender and day",
    both: ["jobs:jobDateStats", "jobs:newsletterStats", "summaries:scoreStats"],
  },
  { what: "An item's summary and pictures", both: ["jobs:imageUrls", "summaries:listByJob"] },
  { what: "Archive and restore", both: ["jobs:archive", "jobs:unarchive"] },
  {
    what: "Move an item to another list",
    iphone: ["jobs:updateType"],
    why: "The web has no menu for it yet.",
  },
  {
    what: "Process an item again",
    web: ["jobs:retry"],
    why: "Not in the iPhone app yet.",
  },
  {
    what: "Delete an item or part of its summary",
    web: ["jobs:remove", "summaries:remove"],
    why: "The iPhone app archives instead, which you can undo.",
  },
  {
    what: "The text you pasted",
    web: ["jobs:getContent"],
    why: "Not in the iPhone app yet.",
  },
  {
    what: "Ask the agent about an item",
    web: ["chats:listByJob"],
    why: "In the iPhone app you can ask about a pull request only.",
  },
  {
    what: "Related projects and papers",
    web: ["paperLinks:listByJob", "paperLinks:relatedPapers", "paperLinks:setStatus"],
    why: "Not in the iPhone app yet.",
  },
  {
    what: "Suggested Notion edits, approved, rejected or tried again",
    both: [
      "notion:approveAllAndExecute",
      "notion:approveAndExecute",
      "notionPush:retry",
      "suggestions:listByJob",
      "suggestions:rejectAll",
      "suggestions:updateStatus",
    ],
  },
  { what: "Add a link or text", both: ["jobs:create"] },
  {
    what: "Add an image to a reading list",
    web: ["jobs:generateUploadUrl"],
    why: "The iPhone app takes images from the share sheet.",
  },
  {
    what: "Send a page, text or image from any app",
    iphone: [],
    why: "Only a phone has a share sheet. On the web you paste.",
  },
  {
    what: "Screenshots waiting for your approval",
    both: ["jobs:decideIntake", "jobs:discardIntake"],
    iphone: ["jobs:awaiting"],
    why: "The iPhone app has a screen of its own for them. The web shows them in the article list.",
  },
  {
    what: "Follow an RSS or Atom feed",
    web: ["feeds:add", "feeds:list", "feeds:pollNow", "feeds:remove", "feeds:setEnabled"],
    why: "Not in the iPhone app yet. Articles from a feed appear in both.",
  },
  {
    what: "Choose newsletters from the mailbox",
    both: ["mailbox:getRequest", "mailbox:requestList", "mailbox:requestMarkRead"],
  },
  {
    what: "Insights and where to file them",
    both: [
      "insights:add",
      "insights:addImage",
      "insights:generateUploadUrl",
      "insights:imageUrl",
      "insights:listPaged",
      "insights:remove",
      "insights:setStatus",
      "notion:placeInsight",
    ],
  },
  {
    what: "Import insights from a Notion page",
    web: ["notion:importInsightsFromNotion"],
    why: "You move old notes in once, from a page address that is easier to copy on a computer.",
  },
  {
    what: "Vocabulary with review, export and import",
    both: [
      "expressions:add",
      "expressions:due",
      "expressions:list",
      "expressions:remove",
      "expressions:review",
      "notion:exportVocab",
      "notion:importVocabFromNotion",
    ],
  },
  {
    what: "Plans on a calendar, a list and a map",
    both: [
      "calendar:latestForDay",
      "calendar:requestSyncDay",
      "plans:allItems",
      "plans:createItem",
      "plans:deleteItem",
      "plans:listAll",
      "plans:setArchived",
      "plans:toggleDone",
      "plans:updateItem",
    ],
    web: ["plans:getBySlug"],
    why: "The iPhone app picks one plan out of the items it has already loaded.",
  },
  {
    what: "Diet log",
    both: [
      "diet:createEntry",
      "diet:dailyTotals",
      "diet:generateUploadUrl",
      "diet:imageUrl",
      "diet:listByDate",
      "diet:remove",
    ],
  },
  {
    what: "Pull requests, and work asked of the agent",
    both: [
      "chats:listByUrl",
      "chats:send",
      "github:closePR",
      "github:getChecks",
      "github:listOpenPRs",
      "github:listPRDetails",
      "github:mergePR",
      "github:updatePRBranch",
    ],
  },
  {
    what: "Which GitHub organizations the pull request queue covers",
    web: ["settings:setGithub"],
    why: "Not in the iPhone app yet. Both queues follow what you choose on the web.",
  },
  {
    what: "Research projects through their phases",
    both: [
      "research:getStateInfo",
      "research:getTimeline",
      "research:listByKind",
      "research:remove",
      "research:setVisibility",
      "research:updatePhase",
      "research:upsert",
      "researchFiles:summary",
      "researchPapers:listByResearch",
      "researchPhaseInfer:requestAll",
    ],
  },
  {
    what: "What you have read that relates to a research project",
    web: [
      "embeddings:findRelatedForResearch",
      "jobs:listPaperRefs",
      "research:getRelatedJobs",
      "research:getRelatedPlanItems",
    ],
    why: "Not in the iPhone app yet.",
  },
  {
    what: "Comments on a research project",
    web: ["comments:listForTarget", "comments:post"],
    why: "Not in the iPhone app yet.",
  },
  {
    what: "A project's citations and the computer that holds its files",
    web: [
      "researchCitations:latestForResearch",
      "researchCitations:list",
      "researchCitations:requestPromote",
      "researchCitations:requestSync",
      "researchHosts:listHosts",
      "researchHosts:removeHost",
      "researchHosts:setHostForResearch",
    ],
    why: "They are about folders on a computer, so you set them up there.",
  },
  {
    what: "Draw, run and attach workflows",
    web: [
      "agentSubscriptions:listAll",
      "agentSubscriptions:subscribe",
      "agentSubscriptions:unsubscribe",
      "workflows:archive",
      "workflows:cancelRun",
      "workflows:get",
      "workflows:getRun",
      "workflows:list",
      "workflows:listRuns",
      "workflows:save",
      "workflows:startRun",
    ],
    why: "A workflow is drawn on a canvas that needs a larger screen.",
  },
  {
    what: "Authors ranked by the papers you read",
    both: ["authors:leaderboard", "authors:papersByAuthor", "authors:resolveProgress", "authors:startResolveSweep"],
  },
  { what: "Drawings to look at, rename or delete", both: ["drawings:list", "drawings:remove", "drawings:rename"] },
  {
    what: "Draw",
    web: ["drawings:create", "drawings:getById", "drawings:update"],
    why: "The drawing editor runs only in a browser.",
  },
  {
    what: "Dashboard",
    web: ["dashboard:summary"],
    iphone: ["insights:list", "research:listAllProjects"],
    why: "The iPhone app adds up the lists its other screens load.",
  },
  { what: "Agent usage", both: ["usage:flow", "usage:overview"] },
  {
    what: "Time you spend on each tab",
    web: ["usage:ingest"],
    why: "Only the web app keeps count.",
  },
  {
    what: "Connections and what comes in and goes out",
    both: [
      "connectors:addObsidian",
      "connectors:connectNotionToken",
      "connectors:list",
      "connectors:remove",
      "connectors:setNotionConfig",
      "connectors:setNotionExclusion",
      "notion:searchPages",
      "settings:setNewsletterSender",
      "setup:latestByKind",
      "setup:request",
    ],
  },
  { what: "Sign in to Notion", both: ["connectors:beginNotionOAuth"] },
  {
    what: "Use the Notion token on the deployment",
    web: ["connectors:adoptEnvNotion", "connectors:hasEnvNotion"],
    why: "You set that token on a computer while deploying.",
  },
  {
    what: "Whether an iPhone is connected",
    web: ["connectors:devices"],
    why: "The iPhone app is what it asks about.",
  },
  {
    what: "First steps and languages",
    both: ["settings:get", "settings:saveOnboarding", "settings:setLanguage", "settings:setUiLanguage"],
  },
  {
    what: "Go through the first steps again",
    web: ["settings:reopenOnboarding"],
    why: "The iPhone app opens them again without telling the server.",
  },
  {
    what: "Which tabs to show",
    web: ["settings:setTabs"],
    iphone: ["settings:setIphoneTab"],
    why: "Each app keeps its own tabs. You change their order on the web.",
  },
  {
    what: "Notifications",
    web: ["push:sendTest", "push:subscribe", "push:unsubscribe", "push:vapidPublicKey"],
    iphone: ["push:registerDevice"],
    why: "A browser subscribes with your deployment's keys. An iPhone registers with Apple.",
  },
  {
    what: "Check the server address and key",
    iphone: ["jobs:count"],
    why: "You type them into the iPhone app. The web app is built with its address.",
  },
  {
    what: "Sign in with an account",
    web: ["settings:whoami"],
    why: "The iPhone app uses the service key.",
  },
  {
    what: "Keyboard shortcuts and the command palette",
    web: [],
    why: "They need a keyboard. The iPhone app has a search screen.",
  },
  {
    what: "Reading tools for an agent in your browser",
    web: [],
    why: "They are part of the page the agent has open.",
  },
  {
    what: "A page that lets an agent save a newsletter through your browser",
    web: [
      "jobs:setTldr",
      "jobs:updateStatus",
      "jobs:updateTitle",
      "notion:fetchPageAsMarkdown",
      "suggestions:addBatch",
      "summaries:addBatch",
    ],
    why: "An agent opens it in a browser. It is not a screen for you.",
  },
];

const read = (dir: string, files: RegExp) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((name) => files.test(name))
    .map((name) => readFileSync(`${dir}/${name}`, "utf8"))
    .join("\n");

const found = (code: string, call: RegExp) =>
  new Set([...code.matchAll(call)].map(([, file, name]) => `${file}:${name}`));

const server = readdirSync("convex").flatMap((name) => (name.endsWith(".ts") ? [name.slice(0, -3)] : []));
// The demo answers these calls without making them.
const swift = ["App", "Shared", "ShareExtension"].map((dir) => read(`ios/Openworks/${dir}`, /(?<!DemoMode)\.swift$/));
const calls = {
  web: found(read("browser/src", /\.tsx?$/), /\bapi\.(\w+)\.(\w+)/g),
  iphone: found(swift.join("\n"), new RegExp(`"(${server.join("|")}):(\\w+)"`, "g")),
};

it.each(["web", "iphone"] as const)("lists everything the %s app calls and nothing it does not", (app) => {
  const listed = new Set(features.flatMap((feature) => [...(feature.both ?? []), ...(feature[app] ?? [])]));
  const added = [...calls[app]].filter((name) => !listed.has(name)).sort();
  expect(added, `The ${app} app calls these. Does the other app have them?`).toEqual([]);
  const gone = [...listed].filter((name) => !calls[app].has(name)).sort();
  expect(gone, `The ${app} app no longer calls these.`).toEqual([]);
});

it("lists each feature and each call once", () => {
  const names = features.flatMap(({ what, both = [], web = [], iphone = [] }) => [what, ...both, ...web, ...iphone]);
  expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
});

it("gives a reason for everything only one app has", () => {
  const silent = features.filter(({ web, iphone, why }) => Boolean(web ?? iphone) !== Boolean(why));
  expect(silent.map(({ what }) => what)).toEqual([]);
});
