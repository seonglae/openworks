import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import App from "../src/App";
import { MODES } from "../src/shared/modes";

const convex = vi.hoisted(() => ({
  queries: new Map<string, unknown>(),
  args: new Map<string, unknown>(),
  mutate: vi.fn().mockResolvedValue(undefined),
  listPRs: vi.fn().mockResolvedValue({}),
}));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: never, args: "skip" | { type?: string; cursor?: string }) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(ref);
      convex.args.set(name, args);
      if (name === "feed:list" && args?.cursor) return convex.queries.get(`feed:list:${args.cursor}`);
      if (name === "jobs:searchWithContent" && args.type !== "newsletter")
        return convex.queries.get("search:" + args.type) ?? [];
      return convex.queries.get(name);
    },
    useMutation: () => convex.mutate,
    useAction: (ref: never) => (getFunctionName(ref) === "github:listOpenPRs" ? convex.listPRs : convex.mutate),
    usePaginatedQuery: (ref: never, args: unknown) => {
      const name = getFunctionName(ref);
      convex.args.set(name, args);
      return {
        results: args === "skip" ? [] : (convex.queries.get(name) ?? []),
        status: args === "skip" ? "LoadingFirstPage" : "Exhausted",
        loadMore: () => {},
      };
    },
  };
});
vi.mock("../src/shared/usage", () => ({ useUsageTracker: () => {} }));
vi.mock("@excalidraw/excalidraw", () => ({ Excalidraw: () => <div>Drawing canvas</div>, exportToBlob: vi.fn() }));

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  convex.queries.clear();
  convex.args.clear();
  convex.listPRs.mockClear();
  convex.mutate.mockReset().mockResolvedValue(undefined);
  convex.queries.set("drawings:list", []);
  convex.queries.set("flow:counts", { total: 0, counts: {}, providers: {} });
  convex.queries.set("jobs:newsletterStats", { count: 0, done: 0, elements: 0, byDate: [], bySource: {} });
});

function clickScoreCurve(clientX: number) {
  const svg = screen.getByLabelText("score distribution");
  svg.setPointerCapture = vi.fn();
  vi.spyOn(svg, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 500, 90));
  fireEvent.pointerDown(svg, { clientX, pointerId: 1 });
  fireEvent.pointerUp(svg, { clientX, pointerId: 1 });
}

function watchFeedEnd() {
  let reachEnd: () => void;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        reachEnd = () => callback([{ isIntersecting: true }]);
      }
      observe() {}
      disconnect() {}
    },
  );
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  return () => act(() => reachEnd());
}

async function editWorkflow() {
  const confirm = vi.fn().mockReturnValue(false);
  vi.stubGlobal("confirm", confirm);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  fireEvent.click(await screen.findByRole("button", { name: "New workflow" }));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Draft summary" } });
  return confirm;
}

describe("reading by topic", () => {
  const cards = Array.from({ length: 7 }, (_, i) => ({
    _id: "t" + i,
    label: "Subject " + i,
    count: 3,
    archivedCount: i,
    recent: [{ title: "Preview " + i }],
  }));
  const job = { _id: "old", type: "paper", title: "Distant study", status: "done", url: "", createdAt: 1 };
  beforeEach(() => {
    convex.queries.set("topics:list", cards);
    convex.queries.set("topics:members", [job]);
    convex.queries.set("jobs:list", [{ ...job, title: "Recent study", _id: "new" }]);
  });

  it("keeps an edit link when selecting its topic and keeps the topic when closing the item", () => {
    window.history.replaceState(null, "", "/?item=old&step=suggestion");
    const item = { ...job, type: "article", status: "suggested" };
    convex.queries.set("jobs:getById", item);
    convex.queries.set("topics:members", [item]);
    convex.queries.set("suggestions:listByJob", [{ _id: "s1", status: "pending", content: "Check the source" }]);
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: /Subject 1/ }));
    expect(screen.getByText("Check the source")).toBeVisible();
    const params = new URLSearchParams(window.location.search);
    expect(params.get("topic")).toBe("t1");
    expect(params.get("item")).toBe("old");
    expect(params.get("step")).toBe("suggestion");
    fireEvent.click(screen.getByRole("button", { name: /Distant study/ }));
    expect(window.location.search).toBe("?tab=article&topic=t1");
  });

  it("opens a topic beyond the first six, replaces the page and returns to it after search", async () => {
    window.history.replaceState(null, "", "/?tab=paper&date=2026-01-01&item=new");
    convex.queries.set("jobs:getById", { ...job, title: "Recent study", _id: "new" });
    convex.queries.set("jobs:listByDate", convex.queries.get("jobs:list"));
    convex.queries.set("search:paper", [{ ...job, title: "Search result", _id: "match" }]);
    render(<App />);
    expect(screen.queryByText("Subject 6")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "1 more" }));
    const card = screen.getByRole("button", { name: /Subject 6/ });
    expect(card).toHaveAttribute("title", "Preview 6");
    fireEvent.click(card);
    expect(convex.args.get("topics:members")).toEqual({ topicId: "t6", archived: false });
    expect(screen.queryByText("Recent study")).toBeNull();
    expect(screen.getByText("Distant study")).toBeVisible();
    expect(window.location.search).toBe("?tab=paper&topic=t6");
    expect(screen.queryByText(/1 of/)).toBeNull();
    fireEvent.change(screen.getByPlaceholderText("Filter... (/)"), { target: { value: "Result" } });
    expect(await screen.findByText("Search result")).toBeVisible();
    expect(screen.queryByText("Distant study")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    fireEvent.click(screen.getByRole("button", { name: /Distant study/ }));
    expect(window.location.search).toContain("item=old");
    fireEvent.click(screen.getByTitle("Archive"));
    expect(convex.mutate).toHaveBeenLastCalledWith({ jobId: "old", afterReview: false });
    expect(window.location.search).not.toContain("item=");
    fireEvent.click(screen.getByRole("button", { name: "Clear topic" }));
    expect(screen.getByText("Recent study")).toBeVisible();
    expect(window.location.search).toBe("?tab=paper");
  });

  it("restores an archived article topic, shows its own counts and clears it on archive or tab change", () => {
    window.history.replaceState(null, "", "/?tab=article&arch=1&topic=t2");
    convex.queries.set("topics:members", [{ ...job, type: "article", archived: true }]);
    render(<App />);
    expect(convex.args.get("topics:list")).toEqual({ kind: "article", archived: true });
    expect(convex.args.get("topics:members")).toEqual({ topicId: "t2", archived: true });
    expect(screen.queryByText("Subject 0")).toBeNull();
    const selected = screen.getByRole("button", { name: /Subject 2/ });
    expect(selected).toHaveAttribute("aria-pressed", "true");
    expect(within(selected).getByText("2")).toBeVisible();
    fireEvent.click(screen.getByTitle("Unarchive"));
    expect(convex.mutate).toHaveBeenLastCalledWith({ jobId: "old" });
    fireEvent.click(screen.getByRole("button", { name: "Viewing archived" }));
    expect(window.location.search).toBe("?tab=article");
    fireEvent.click(screen.getByText("Subject 0"));
    const sections = within(screen.getByRole("navigation", { name: "Sections" }));
    const link = sections.getByRole("link", { name: "Newsletter" });
    expect(link.getAttribute("href")).not.toContain("topic=");
    fireEvent.click(link);
    expect(window.location.search).not.toContain("topic=");
    expect(screen.queryByText("Topics")).toBeNull();
  });

  it("scopes a search to the selected topic on request and restores that scope from a link", () => {
    window.history.replaceState(null, "", "/?tab=paper&topic=t1&q=study&sc=1");
    const view = render(<App />);
    const scope = screen.getByRole("button", { name: "This topic only" });
    expect(scope).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(scope);
    expect(screen.getByText("Distant study")).toBeVisible();
    const args = { topicId: "t1", archived: false, query: "study", includeContent: true };
    expect(convex.args.get("topics:members")).toEqual(args);
    expect(window.location.search).toContain("scope=topic");
    view.unmount();
    convex.args.clear();
    render(<App />);
    expect(convex.args.get("topics:members")).toEqual(args);
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(window.location.search).not.toContain("scope=");
    expect(convex.args.get("topics:members")).toEqual({ topicId: "t1", archived: false });
  });

  it("restores a topic search on Back only after discarding an unsaved workflow", async () => {
    const link = "?tab=paper&topic=t6&q=study&scope=topic&agent=claude";
    window.history.replaceState(null, "", link);
    render(<App />);
    fireEvent.click(screen.getByRole("link", { name: "Workflows" }));
    const confirm = await editWorkflow();
    convex.args.clear();

    act(() => window.history.back());
    expect(window.location.search).toBe("?tab=workflows");
    expect(screen.getByLabelText("Name")).toHaveValue("Draft summary");
    expect(convex.args.has("topics:members")).toBe(false);

    confirm.mockReturnValueOnce(true);
    act(() => window.history.back());
    expect(window.location.search).toBe(link);
    expect(screen.getByRole("button", { name: "This topic only" })).toHaveAttribute("aria-pressed", "true");
    expect(await screen.findByText("Distant study")).toBeVisible();
    expect(convex.args.get("topics:members")).toMatchObject({ topicId: "t6", query: "study", providers: ["claude"] });
    expect(convex.args.has("jobs:searchWithContent")).toBe(false);
  });

  it("keeps agents when switching between a score, a topic and either search scope", () => {
    window.history.replaceState(null, "", "/?tab=paper&agent=claude&score=7");
    convex.queries.set("flow:counts", { total: 12, counts: {}, providers: { claude: 12, codex: 4 } });
    convex.queries.set("jobs:listByScore", []);
    convex.queries.set("summaries:scoreStats", {
      paper: { count: 4, min: 4, max: 8, sum: 26, buckets: { "4.0": 1, "7.0": 2, "8.0": 1 } },
    });
    const view = render(<App />);
    fireEvent.click(screen.getByText("Subject 1"));
    expect(window.location.search).not.toContain("score=");
    expect(convex.args.get("jobs:list")).toBe("skip");
    expect(screen.getByTestId("jobs.total")).toHaveTextContent("Total · 1");
    expect(convex.args.get("topics:list")).toEqual({ kind: "paper", archived: false, providers: ["claude"] });
    const agents = within(screen.getByRole("group", { name: /filter by agent/i }));
    fireEvent.click(agents.getByRole("button", { name: /codex/ }));
    const scope = { archived: false, providers: ["claude", "codex"] };
    expect(convex.args.get("topics:members")).toEqual({ topicId: "t1", ...scope });
    const params = new URLSearchParams(window.location.search);
    params.set("q", "study");
    params.set("scope", "topic");
    window.history.replaceState(null, "", "?" + params);
    view.unmount();
    render(<App />);
    expect(convex.args.get("topics:members")).toEqual({
      topicId: "t1",
      ...scope,
      query: "study",
      includeContent: false,
    });
    expect(convex.args.has("jobs:searchWithContent")).toBe(false);
    expect(screen.getByTestId("jobs.total")).toHaveTextContent("Results · 1");
    fireEvent.click(screen.getByRole("button", { name: "This topic only" }));
    expect(convex.args.get("jobs:searchWithContent")).toMatchObject({ ...scope, query: "study" });
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    fireEvent.click(screen.getByRole("button", { name: "Stats" }));
    clickScoreCurve(400);
    expect(window.location.search).not.toContain("topic=");
    expect(convex.args.get("jobs:listByScore")).toEqual({ type: "paper", ...scope, minScore: 7.5 });
  });

  it("can clear a stale link without querying an invalid id and replaces a restored topic with a date", () => {
    window.history.replaceState(null, "", "/?tab=paper&topic=gone");
    convex.queries.set("topics:list", []);
    const view = render(<App />);
    expect(convex.args.has("topics:members")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Clear topic" }));
    expect(screen.getByText("Recent study")).toBeVisible();
    convex.queries.set("topics:list", cards);
    convex.queries.set("jobs:jobDateStats", {
      created: [
        { date: "May", count: 1 },
        { date: "June", count: 1 },
      ],
    });
    view.rerender(<App />);
    window.history.replaceState(null, "", "/?tab=paper&topic=t1");
    fireEvent.popState(window);
    expect(screen.getByText("Distant study")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Stats" }));
    fireEvent.click(screen.getByText("May: 1"));
    expect(window.location.search).toBe("?tab=paper&date=May");
  });
});

describe("app shell", () => {
  const issue = { _id: "j1", type: "newsletter", title: "Chosen issue", status: "suggested", createdAt: 1 };

  it("opens the notified screenshot once, hides it immediately and waits for decline before undo", async () => {
    const shot = { _id: "j1", type: "article", status: "awaiting", imageId: "image", createdAt: 1 };
    window.history.replaceState(null, "", "/?item=j1");
    convex.queries.set("jobs:getById", shot);
    convex.queries.set("jobs:list", [shot]);
    convex.queries.set("jobs:imageUrls", ["https://example.test/capture.png"]);
    let finish!: () => void;
    convex.mutate.mockClear().mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve("declined");
      }),
    );
    const view = render(<App />);
    expect(convex.args.get("jobs:getById")).toEqual({ jobId: "j1", includeAwaiting: true });
    expect(screen.getAllByRole("img", { name: "Screenshot" })).toHaveLength(1);
    fireEvent.keyDown(document, { key: "e" });
    expect(convex.mutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(convex.mutate).toHaveBeenCalledExactlyOnceWith({ jobId: "j1", approve: false });
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(convex.mutate).toHaveBeenCalledTimes(1);
    convex.queries.set("jobs:list", []);
    convex.queries.set("jobs:getById", { ...shot, archived: true });
    view.rerender(<App />);
    await act(async () => finish());
    expect(convex.mutate).toHaveBeenLastCalledWith({ jobId: "j1" });
    expect(window.location.search).not.toContain("item=j1");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("requests declined screenshots in the article archive and its date filter", () => {
    window.history.replaceState(null, "", "/?tab=article&arch=1&date=2026-06-01");
    const shot = { _id: "j1", type: "article", status: "awaiting", archived: true, createdAt: Date.UTC(2026, 5, 1) };
    convex.queries.set("jobs:listByDate", [shot]);
    convex.queries.set("jobs:list", [shot]);
    convex.queries.set("flow:counts", { total: 1, providers: {} });
    render(<App />);
    const list = { type: "article", archived: true, includeAwaiting: true };
    expect(convex.args.get("jobs:list")).toBe("skip");
    expect(convex.args.get("jobs:jobDateStats")).toMatchObject(list);
    expect(convex.args.get("jobs:listByDate")).toMatchObject({ ...list, dateKey: "2026-06-01" });
    expect(screen.getByRole("button", { name: "Unarchive" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Clear chart filter" }));
    expect(convex.args.get("jobs:list")).toEqual(list);
    expect(convex.args.get("flow:counts")).toEqual({ kind: "article", archived: true, includeAwaiting: true });
    expect(screen.getByTestId("jobs.total")).toHaveTextContent("Archived · 1");
    expect(screen.getByRole("button", { name: "Unarchive" })).toBeVisible();
  });

  it("keeps the archive shortcut for the open article beside a waiting screenshot", () => {
    window.history.replaceState(null, "", "/?tab=article&item=j1");
    const article = { ...issue, type: "article" };
    convex.queries.set("jobs:getById", article);
    convex.queries.set("jobs:list", [
      { _id: "j2", type: "article", status: "awaiting", imageId: "image", createdAt: 2 },
      article,
    ]);
    render(<App />);
    fireEvent.keyDown(document, { key: "e" });
    expect(convex.mutate).toHaveBeenCalledExactlyOnceWith({ jobId: "j1", afterReview: false });
    expect(window.location.search).not.toContain("item=");
    expect(screen.getByRole("button", { name: "Decline" })).toBeVisible();
  });

  it("brings the card back when a decline fails without offering a false undo", async () => {
    window.history.replaceState(null, "", "/?tab=article");
    convex.queries.set("jobs:list", [
      { _id: "j1", type: "article", status: "awaiting", imageId: "image", createdAt: 1 },
    ]);
    convex.mutate.mockRejectedValueOnce(new Error("offline"));
    render(<App />);
    expect(convex.args.get("jobs:list")).toEqual({ type: "article", archived: false, includeAwaiting: true });
    expect(convex.args.get("flow:counts")).toEqual({ kind: "article", archived: false, includeAwaiting: true });
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save your decision.");
    expect(screen.getByRole("button", { name: "Decline" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("adds and removes newsletter senders under Gmail in Settings", async () => {
    const settings = { tabs: [], onboarding: { doneAt: 1 } };
    convex.queries.set("settings:get", settings);
    const view = render(<App />);
    fireEvent.click(screen.getByTitle("Settings"));
    fireEvent.click(screen.getAllByText("Gmail")[0]);
    expect(screen.getByText(/Automatic intake is off/)).toBeVisible();
    const field = screen.getByRole("textbox", { name: "Newsletter sender" });
    const add = screen.getByRole("button", { name: "Add sender" });
    fireEvent.change(field, { target: { value: "from:example.org" } });
    fireEvent.click(add);
    expect(await screen.findByText(/Enter one email address/)).toBeVisible();
    fireEvent.change(field, { target: { value: " News@Example.org " } });
    await act(async () => {
      fireEvent.click(add);
    });
    const sender = "news@example.org";
    expect(convex.mutate).toHaveBeenLastCalledWith({ sender, enabled: true });
    expect(field).toHaveValue("");

    convex.queries.set("settings:get", { ...settings, newsletterIntake: [{ sender, since: 100 }] });
    view.rerender(<App />);
    expect(screen.getByText(sender)).toBeVisible();
    expect(screen.queryByText(/Automatic intake is off/)).toBeNull();
    const remove = screen.getByRole("button", { name: "Remove " + sender });
    convex.mutate.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(remove);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Could not remove/);
    expect(screen.getByText(sender)).toBeVisible();
    await act(async () => {
      fireEvent.click(remove);
    });
    expect(convex.mutate).toHaveBeenLastCalledWith({ sender, enabled: false });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("filters all charts, the selected range and the paged list by multiple agents and restores links", () => {
    const link = "/?tab=paper&score=6.5-8&agent=claude,claude";
    window.history.replaceState(null, "", link);
    convex.queries.set("flow:counts", { total: 2345, counts: {}, providers: { codex: 45, gemini: 400, claude: 1900 } });
    convex.queries.set("jobs:listByScore", [{ ...issue, type: "paper" }]);
    convex.queries.set("jobs:listByDate", []);
    convex.queries.set("summaries:scoreStats", {
      paper: { count: 4, min: 4, max: 8, sum: 26, buckets: { "4.0": 1, "7.0": 2, "8.0": 1 } },
    });
    convex.queries.set("jobs:jobDateStats", {
      created: [
        { date: "2026-04-11", count: 2 },
        { date: "2026-04-12", count: 3 },
      ],
      published: [],
    });
    render(<App />);
    const params = () => new URLSearchParams(window.location.search);
    expect(screen.getByTestId("jobs.total")).toHaveTextContent("Total · 1");
    expect(screen.getByText("Chosen issue")).toBeVisible();
    expect(convex.args.get("jobs:listByScore")).toMatchObject({ providers: ["claude"], minScore: 6.5, maxScore: 8 });
    const group = within(screen.getByRole("group", { name: /filter by agent/i }));
    expect(group.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "claude1,900",
      "gemini400",
      "codex45",
      "✕",
    ]);
    fireEvent.click(group.getByRole("button", { name: /codex/ }));
    expect(params().get("agent")).toBe("claude,codex");
    expect(params().get("score")).toBe("6.5-8");
    for (const key of ["flow:counts", "jobs:jobDateStats", "summaries:scoreStats", "jobs:listByScore"])
      expect(convex.args.get(key)).toMatchObject({ providers: ["claude", "codex"] });
    fireEvent.click(screen.getByText("2026-04-11: 2").parentElement!);
    expect(params().has("score")).toBe(false);
    expect(convex.args.get("jobs:listByDate")).toMatchObject({ providers: ["claude", "codex"], dateKey: "2026-04-11" });
    expect(screen.getByTestId("jobs.total")).toHaveTextContent("Total · 0");
    clickScoreCurve(400);
    expect(params().has("date")).toBe(false);
    expect(params().get("score")).toBe("7.5");
    expect(convex.args.get("jobs:listByScore")).toEqual({
      type: "paper",
      archived: false,
      providers: ["claude", "codex"],
      minScore: 7.5,
    });
    fireEvent.click(screen.getByRole("button", { name: "Archived" }));
    expect(params().has("score")).toBe(false);
    expect(convex.args.get("jobs:list")).toEqual({ type: "paper", archived: true, providers: ["claude", "codex"] });
    expect(screen.getByTestId("jobs.total")).toHaveTextContent("Archived · 2,345");
    fireEvent.click(group.getByRole("button", { name: /claude/ }));
    expect(params().get("agent")).toBe("codex");
    const nav = within(screen.getByRole("navigation", { name: "Sections" }));
    const article = nav.getByRole("link", { name: "Article" });
    expect(article.getAttribute("href")).not.toContain("agent=");
    fireEvent.click(article);
    expect(params().has("agent")).toBe(false);
    window.history.replaceState(null, "", link);
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(convex.args.get("jobs:listByScore")).toMatchObject({ providers: ["claude"], minScore: 6.5, maxScore: 8 });
  });

  it("can clear both filters when a selection has too few scores to draw the curve", () => {
    window.history.replaceState(null, "", "/?tab=article&agent=claude&score=9");
    convex.queries.set("jobs:listByScore", []);
    render(<App />);
    expect(screen.queryByLabelText("score distribution")).toBeNull();
    expect(screen.getByRole("button", { name: /claude 0/ })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Clear chart filter" }));
    expect(convex.args.get("jobs:list")).toMatchObject({ providers: ["claude"] });
    fireEvent.click(screen.getByRole("button", { name: "Show every agent" }));
    expect(convex.args.get("jobs:list")).toEqual({ type: "article", archived: false, includeAwaiting: true });
    expect(window.location.search).toBe("?tab=article");
  });

  it("drops stale filters if a linked paper has moved to a different list", () => {
    window.history.replaceState(null, "", "/?tab=paper&agent=codex&score=7&item=j1");
    convex.queries.set("jobs:getById", issue);
    convex.queries.set("jobs:list", [issue, { ...issue, _id: "j2", title: "Another issue" }]);
    render(<App />);
    expect(screen.getByText("Another issue")).toBeVisible();
    expect(screen.getByRole("button", { name: /Chosen issue/ })).toHaveAttribute("aria-expanded", "true");
    expect(convex.args.get("jobs:list")).toEqual({ type: "newsletter", archived: false });
    expect(window.location.search).toBe("?tab=newsletter&item=j1");
  });

  it("keeps agent selection on a newsletter source or date and while searching", () => {
    window.history.replaceState(null, "", "/?tab=newsletter&agent=codex&source=tldr&q=trees");
    convex.queries.set("jobs:searchWithContent", [issue]);
    convex.queries.set("jobs:listByDate", []);
    convex.queries.set("jobs:newsletterStats", {
      count: 2,
      elements: 2,
      bySource: { tldr: 2 },
      byDate: ["2026-05-01", "2026-05-02"].map((date) => ({ date, total: 1, elements: 1, srcElements: { tldr: 1 } })),
    });
    render(<App />);
    expect(convex.args.get("jobs:searchWithContent")).toMatchObject({ providers: ["codex"], query: "trees" });
    expect(screen.getByTestId("jobs.total")).toHaveTextContent("Results · 1");
    fireEvent.change(screen.getByPlaceholderText("Filter... (/)"), { target: { value: "" } });
    expect(convex.args.get("jobs:newsletterStats")).toMatchObject({ providers: ["codex"] });
    expect(convex.args.get("jobs:listByDate")).toMatchObject({ providers: ["codex"], source: "tldr" });
    fireEvent.click(screen.getByText(/2026-05-01: 1 letters/).parentElement!);
    expect(window.location.search).not.toContain("source=");
    expect(convex.args.get("jobs:listByDate")).toMatchObject({
      providers: ["codex"],
      dateKey: "2026-05-01",
      basis: "issue",
    });
    fireEvent.click(screen.getByRole("button", { name: /TLDR 2/ }));
    expect(window.location.search).not.toContain("date=");
    expect(window.location.search).toContain("source=tldr");
  });

  it("combines Insights status and agent filters without losing a selected empty status", () => {
    window.history.replaceState(null, "", "/?tab=insights");
    const providers = { claude: 2, gemini: 1 };
    convex.queries.set("flow:counts", { total: 2004, counts: { new: 2003, placed: 1 }, providers });
    render(<App />);
    expect(screen.getByRole("button", { name: "all 2,004" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "placed 1" }));
    convex.queries.set("flow:counts", { total: 2, counts: { new: 2 }, providers });
    fireEvent.click(screen.getByRole("button", { name: /claude 2/ }));
    expect(screen.getByRole("button", { name: "placed 0" })).toHaveAttribute("aria-pressed", "true");
    expect(convex.args.get("flow:counts")).toEqual({ kind: "insight", providers: ["claude"] });
    expect(convex.args.get("insights:listPaged")).toEqual({ status: "placed", providers: ["claude"] });
    fireEvent.click(screen.getByRole("button", { name: /gemini 1/ }));
    expect(convex.args.get("insights:listPaged")).toEqual({ status: "placed", providers: ["claude", "gemini"] });
    fireEvent.click(screen.getByRole("button", { name: "Show every agent" }));
    expect(convex.args.get("insights:listPaged")).toEqual({ status: "placed" });
  });

  it("keeps a filtered paper link and Dashboard in history when switching with g d", async () => {
    const filtered = "?tab=paper&score=6.5-8&agent=claude,codex";
    window.history.replaceState(null, "", filtered);
    convex.queries.set("jobs:listByScore", [{ ...issue, type: "paper" }]);
    render(<App />, { reactStrictMode: true });
    expect(window.location.search).toBe(filtered);
    convex.args.clear();

    fireEvent.keyDown(document.body, { key: "g" });
    fireEvent.keyDown(document.body, { key: "d" });
    expect(await screen.findByText("Open PRs")).toBeVisible();
    expect(window.location.search).toBe("?tab=dashboard");
    expect(convex.args.get("jobs:list")).toBe("skip");
    expect(convex.args.has("flow:counts")).toBe(false);

    act(() => window.history.back());
    expect(window.location.search).toBe(filtered);
    expect(convex.args.get("jobs:listByScore")).toMatchObject({
      providers: ["claude", "codex"],
      minScore: 6.5,
      maxScore: 8,
    });
    expect(screen.getByText("Chosen issue")).toBeVisible();
    act(() => window.history.forward());
    expect(screen.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  });

  it("opens Dashboard from the sidebar, phone bar, search and a saved link without changing the home tab", async () => {
    const view = render(<App />);
    expect(convex.listPRs).not.toHaveBeenCalled();
    const link = screen.getByRole("link", { name: "Dashboard" });
    expect(link.getAttribute("href")).toContain("tab=dashboard");
    const phone = within(screen.getByRole("navigation", { name: "Tabs" }));
    const dashboard = phone.getByRole("button", { name: "Dashboard" });
    const home = phone.getByRole("button", { name: "Home" });
    await act(async () => {
      fireEvent.click(link);
    });
    expect(screen.getByRole("heading", { name: "Dashboard" })).toBeVisible();
    expect(link).toHaveAttribute("aria-current", "page");
    expect(dashboard).toHaveAttribute("aria-current", "page");
    expect(home).not.toHaveAttribute("aria-current");
    fireEvent.click(home);
    expect(window.location.search).toBe("");
    fireEvent.click(dashboard);
    expect(window.location.search).toBe("?tab=dashboard");
    fireEvent.click(home);
    fireEvent.click(phone.getByRole("button", { name: "Search" }));
    const option = screen.getByRole("option", { name: "Dashboard" });
    expect(option.getAttribute("href")).toContain("tab=dashboard");
    fireEvent.click(option);
    expect(window.location.search).toBe("?tab=dashboard");
    expect(convex.listPRs).toHaveBeenCalledTimes(1);
    view.unmount();

    const tabs = MODES.map(({ key }) => ({ key, enabled: false }));
    convex.queries.set("settings:get", { tabs, onboarding: { doneAt: 1 } });
    await act(async () => {
      render(<App />);
    });
    expect(screen.getByRole("heading", { name: "Dashboard" })).toBeVisible();
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });

  it("follows project links with the slug and restores Dashboard on Back", async () => {
    window.history.replaceState(null, "", "/?tab=dashboard");
    const week = { thisWeek: 1, lastWeek: 0, lastAt: Date.now() };
    const recent = [{ slug: "wind", title: "Wind patterns", label: "drafting", at: Date.now() }];
    convex.queries.set("dashboard:summary", {
      productivity: { newsletter: week, article: week, insightsAwaiting: 0 },
      research: { total: 1, phases: [], recent, papers: week },
    });
    convex.queries.set("research:getStateInfo", { kind: "review" });
    await act(async () => {
      render(<App />);
    });
    const project = screen.getByRole("link", { name: /Wind patterns/ });
    const url = new URL(project.getAttribute("href")!);
    expect(url.searchParams.get("research")).toBe("wind");
    expect(url.searchParams.get("tab")).toBe("research");
    // Leave the browser's new-tab action intact without navigating the app.
    expect(fireEvent.click(project, { metaKey: true })).toBe(true);
    expect(screen.getByRole("heading", { name: "Dashboard" })).toBeVisible();
    window.history.replaceState(null, "", "/?tab=dashboard");
    fireEvent.click(project);
    expect(window.location.href).toBe(url.href);
    expect(screen.getByRole("button", { name: "Reviews" })).toHaveClass("text-rust");
    act(() => {
      window.history.replaceState(null, "", "/?tab=dashboard");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(screen.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  });

  it("maps numbers and g h to visible tabs in display order and g d to Dashboard", async () => {
    const enabled = ["article", "newsletter", "usage"];
    const tabs = [...MODES]
      .sort((a, b) => enabled.indexOf(a.key) - enabled.indexOf(b.key))
      .map(({ key }) => ({ key, enabled: enabled.includes(key) }));
    convex.queries.set("settings:get", { tabs, onboarding: { doneAt: 1 } });
    window.history.replaceState(null, "", "/?tab=article&q=old");
    render(<App />);
    const key = (key: string) => fireEvent.keyDown(document.body, { key });
    key("2");
    expect(window.location.search).toBe("?tab=newsletter");
    key("4");
    expect(window.location.search).toBe("?tab=newsletter");
    key("g");
    await act(async () => {
      key("d");
    });
    expect(window.location.search).toBe("?tab=dashboard");
    expect(screen.queryByRole("link", { name: "Insights" })).toBeNull();
    key("g");
    key("h");
    expect(window.location.search).toBe("?tab=article");
    key("3");
    expect(window.location.search).toBe("?tab=usage");
    key("?");
    const help = within(screen.getByRole("dialog", { name: "Keyboard shortcuts" }));
    expect(help.getByText("2").closest("dt")?.nextElementSibling).toHaveTextContent("Newsletter");
    expect(help.queryByText("Feed")).toBeNull();
    fireEvent.click(help.getByRole("button", { name: "Close" }));
    key("1");
    expect(window.location.search).toBe("?tab=article");
  });

  it("switches tabs when typing a digit requires Shift", () => {
    render(<App />);
    fireEvent.keyDown(document.body, { key: "2", code: "Digit2", shiftKey: true });
    expect(window.location.search).toBe("?tab=newsletter");
  });

  it("focuses the list filter when typing a slash requires Shift", () => {
    window.history.replaceState(null, "", "/?tab=article");
    render(<App />);
    fireEvent.keyDown(document.body, { key: "/", code: "Digit7", shiftKey: true });
    expect(screen.getByPlaceholderText("Filter... (/)")).toHaveFocus();
  });

  it("asks before a tab shortcut discards an unsaved workflow, even with focus on a button", async () => {
    window.history.replaceState(null, "", "/?tab=workflows");
    render(<App />);
    const confirm = await editWorkflow();
    const arrange = screen.getByRole("button", { name: "Arrange" });
    arrange.focus();
    for (const keys of ["2", "gd", "gh"]) {
      for (const key of keys) fireEvent.keyDown(arrange, { key });
      expect(window.location.search).toBe("?tab=workflows");
      expect(screen.getByLabelText("Name")).toHaveValue("Draft summary");
    }
    expect(confirm).toHaveBeenCalledTimes(3);
    expect(confirm).toHaveBeenCalledWith("Discard unsaved workflow changes?");
    confirm.mockReturnValueOnce(true);
    fireEvent.keyDown(arrange, { key: "2", shiftKey: true });
    expect(window.location.search).toBe("?tab=newsletter");
    expect(confirm).toHaveBeenCalledTimes(4);
  });

  it.each(["back", "forward"] as const)(
    "keeps the draft and history position when cancelling %s",
    async (direction) => {
      window.history.replaceState(null, "", "/?tab=article&q=wind");
      render(<App />);
      fireEvent.click(screen.getByRole("link", { name: "Workflows" }));
      fireEvent.click(screen.getByRole("link", { name: "Newsletter" }));
      act(() => window.history.back());
      const confirm = await editWorkflow();

      act(() => window.history[direction]());
      expect(confirm).toHaveBeenCalledOnce();
      expect(window.location.search).toBe("?tab=workflows");
      expect(screen.getByLabelText("Name")).toHaveValue("Draft summary");

      confirm.mockReturnValueOnce(true);
      act(() => window.history[direction]());
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(window.location.search).toBe(direction === "back" ? "?tab=article&q=wind" : "?tab=newsletter");
      expect(screen.queryByLabelText("Name")).toBeNull();
    },
  );

  it("can cancel a jump across the Paper and Authors entries without losing either one", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("link", { name: "Paper" }));
    fireEvent.change(screen.getByPlaceholderText("Filter... (/)"), { target: { value: "wind" } });
    fireEvent.click(screen.getByRole("link", { name: "authors" }));
    fireEvent.click(screen.getByRole("link", { name: "Workflows" }));
    const confirm = await editWorkflow();

    act(() => window.history.go(-2));
    expect(confirm).toHaveBeenCalledOnce();
    expect(window.location.search).toBe("?tab=workflows");
    expect(screen.getByLabelText("Name")).toHaveValue("Draft summary");

    confirm.mockReturnValueOnce(true);
    act(() => window.history.back());
    expect(window.location.search).toBe("?tab=authors");
    act(() => window.history.back());
    expect(screen.getByPlaceholderText("Filter... (/)")).toHaveValue("wind");
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("protects the draft when opening Draw and lets tab shortcuts leave after saving", async () => {
    window.history.replaceState(null, "", "/?tab=workflows");
    render(<App />);
    const confirm = await editWorkflow();
    fireEvent.click(screen.getByTitle("Draw"));
    expect(confirm).toHaveBeenCalledOnce();
    expect(screen.getByLabelText("Name")).toHaveValue("Draft summary");

    convex.mutate.mockResolvedValueOnce({ slug: "summary", version: 1 });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    fireEvent.keyDown(document.body, { key: "2" });
    expect(window.location.search).toBe("?tab=newsletter");
    expect(confirm).toHaveBeenCalledOnce();
  });

  it("leaves a tab's own dialog in place when pressing navigation keys", () => {
    window.history.replaceState(null, "", "/?tab=article");
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Feeds" }));
    const feeds = screen.getByRole("dialog", { name: "RSS Feeds" });
    for (const key of ["1", "g", "d", "?", "/"]) fireEvent.keyDown(feeds, { key });
    expect(screen.getByRole("dialog")).toBe(feeds);
    expect(window.location.search).toBe("?tab=article");
  });

  it("drops incomplete or expired sequences and leaves modified keys, composition and editing alone", () => {
    window.history.replaceState(null, "", "/?tab=article");
    render(<App />);
    const key = (key: string, options = {}) => fireEvent.keyDown(document.body, { key, ...options });
    key("d");
    key("g");
    key("x");
    key("h");
    key("g");
    const time = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1100);
    key("d");
    time.mockRestore();
    key("1", { altKey: true });
    key("2", { metaKey: true });
    key("3", { ctrlKey: true });
    key("?", { isComposing: true });
    key("/");
    const filter = screen.getByPlaceholderText("Filter... (/)");
    expect(filter).toHaveFocus();
    for (const key of ["1", "g", "d", "?", "/"]) fireEvent.keyDown(filter, { key });
    expect(window.location.search).toBe("?tab=article");
    expect(screen.queryByRole("dialog")).toBeNull();
    filter.blur();
    fireEvent.click(screen.getByTitle("Settings"));
    for (const k of ["2", "g", "d", "?", "/"]) key(k);
    expect(window.location.search).toBe("?tab=article");
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    key("2");
    expect(window.location.search).toBe("?tab=newsletter");
  });

  it("uses / for search off a reading list and keeps help modal until ? or Escape closes it", () => {
    render(<App />);
    const key = (key: string) => fireEvent.keyDown(document.body, { key });
    key("/");
    const search = screen.getByRole("combobox");
    expect(search).toHaveFocus();
    fireEvent.keyDown(search, { key: "?" });
    expect(screen.queryByRole("dialog", { name: "Keyboard shortcuts" })).toBeNull();
    fireEvent.keyDown(search, { key: "Escape" });
    const trigger = screen.getByRole("link", { name: "Feed" });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "?", shiftKey: true });
    const help = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    for (const text of ["g d", "g h", "?", "/", "c", "e", "Esc"]) expect(within(help).getByText(text)).toBeVisible();
    expect(help).toHaveTextContent("Newsletter");
    for (const k of ["3", "c", "g", "d", "/"]) key(k);
    fireEvent.keyDown(document.body, { key: "k", metaKey: true });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(window.location.search).toBe("");
    key("?");
    expect(help).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    key("?");
    key("Escape");
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByTitle("Keyboard shortcuts (?)"));
    const reopened = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    fireEvent.click(reopened.parentElement!);
    expect(reopened).not.toBeInTheDocument();
  });

  it("offers every section in Settings and saves Feed and Usage in the chosen order", () => {
    const modes = [...MODES].reverse();
    let tabs = modes.map(({ key }) => ({ key, enabled: key !== "usage" }));
    convex.queries.set("settings:get", { tabs, iphoneHiddenTabs: ["feed"], onboarding: { doneAt: 1 } });
    render(<App />);
    fireEvent.click(screen.getByTitle("Settings"));
    expect(screen.getAllByRole("button", { name: /^Reorder / }).map((b) => b.getAttribute("aria-label"))).toEqual(
      modes.map(({ label }) => `Reorder ${label}`),
    );
    expect(screen.getAllByRole("button", { name: /^Show .+ tab$/ })).toHaveLength(modes.length);
    // The second click can precede the server's answer to the first.
    for (const key of ["feed", "usage"]) {
      const label = modes.find((m) => m.key === key)!.label;
      const toggle = screen.getByRole("button", { name: `Show ${label} tab` });
      expect(toggle).toHaveAttribute("aria-pressed", String(key === "feed"));
      fireEvent.click(toggle);
      tabs = tabs.map((tab) => (tab.key === key ? { ...tab, enabled: !tab.enabled } : tab));
      expect(convex.mutate).toHaveBeenLastCalledWith({ tabs });
    }
  });

  it("keeps all tabs hidden until one is enabled again in Settings", () => {
    const tabs = MODES.map(({ key }) => ({ key, enabled: false }));
    const settings = { tabs, onboarding: { doneAt: 1 } };
    convex.queries.set("settings:get", settings);
    const view = render(<App />);
    const sections = within(screen.getByRole("navigation", { name: "Sections" }));
    expect(sections.queryAllByRole("link")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Choose tabs in Settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    fireEvent.click(screen.getByRole("button", { name: "Show Usage tab" }));
    const next = tabs.map(({ key }) => ({ key, enabled: key === "usage" }));
    expect(convex.mutate).toHaveBeenLastCalledWith({ tabs: next });
    convex.queries.set("settings:get", { ...settings, tabs: next });
    view.rerender(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    expect(sections.getAllByRole("link")).toHaveLength(1);
    expect(sections.getByRole("link", { name: "Usage" })).toHaveAttribute("aria-current", "page");
  });

  it("returns to the saved switches if a tab change fails", async () => {
    const tabs = MODES.map(({ key }) => ({ key, enabled: true }));
    convex.queries.set("settings:get", { tabs, onboarding: { doneAt: 1 } });
    render(<App />);
    fireEvent.click(screen.getByTitle("Settings"));
    const toggle = screen.getByRole("button", { name: "Show Feed tab" });
    convex.mutate.mockRejectedValueOnce(new Error("Save failed"));
    fireEvent.click(toggle);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save tabs");
    expect(toggle).toHaveAttribute("aria-pressed", "true");
  });

  it("uses the display language independently of the agent output language", () => {
    window.history.replaceState(null, "", "/?tab=newsletter&item=j1");
    convex.queries.set("settings:get", { tabs: [], uiLanguage: "ko", language: "en", onboarding: { doneAt: 1 } });
    convex.queries.set("jobs:getById", issue);
    convex.queries.set("suggestions:listByJob", [{ _id: "s1", status: "pending", content: "Untranslated edit" }]);
    render(<App />);
    expect(screen.getByRole("button", { name: "요약" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "제안" }));
    expect(screen.getByText("Untranslated edit")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "거절" }));
    expect(screen.getByRole("group", { name: "거절 이유" })).toHaveAttribute("lang", "ko");
    fireEvent.keyDown(document.activeElement!, { key: "e" });
    expect(window.location.search).toContain("item=j1");
  });

  it("shows a linked item once above Stats even if it already appears on this page", () => {
    window.history.replaceState(null, "", "/?item=j1");
    convex.queries.set("jobs:getById", issue);
    convex.queries.set("jobs:list", [{ ...issue, _id: "j2", title: "Latest issue" }, issue]);
    convex.queries.set("suggestions:listByJob", [{ _id: "s1", status: "pending" }]);
    render(<App />);
    const stats = screen.getByRole("button", { name: "Stats" });
    const chosen = screen.getByRole("button", { name: /Chosen issue/ });
    expect(chosen).toHaveAttribute("aria-expanded", "true");
    expect(chosen.compareDocumentPosition(stats) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("button", { name: "Summary" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(chosen);
    expect(window.location.search).not.toContain("item=");
    const folded = screen.getByRole("button", { name: /Chosen issue/ });
    expect(folded).toHaveAttribute("aria-expanded", "false");
    expect(stats.compareDocumentPosition(folded) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(folded);
    expect(folded).toHaveAttribute("aria-expanded", "true");
    expect(stats.compareDocumentPosition(folded) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(window.location.search).toContain("item=j1");
  });

  it("reopens an edit notification link on Suggestion even when copied from Summary", () => {
    window.history.replaceState(null, "", "/?item=j1&step=suggestion");
    convex.queries.set("jobs:getById", issue);
    convex.queries.set("jobs:list", [issue]);
    convex.queries.set("suggestions:listByJob", [{ _id: "s1", status: "pending", content: "An edit to review" }]);
    const view = render(<App />);
    expect(screen.getByRole("button", { name: "Suggestion" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("An edit to review")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Summary" }));
    expect(screen.getByRole("button", { name: "Summary" })).toHaveAttribute("aria-pressed", "true");
    expect(window.location.search).toContain("step=suggestion");

    view.unmount();
    render(<App />);
    expect(screen.getByText("An edit to review")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /Chosen issue/ }));
    expect(window.location.search).not.toContain("step=");
    fireEvent.click(screen.getByRole("button", { name: /Chosen issue/ }));
    expect(screen.getByRole("button", { name: "Summary" })).toHaveAttribute("aria-pressed", "true");
  });

  it("restores the edit and the list filters on Back without carrying them into another tab", () => {
    const link = "?tab=newsletter&item=j1&step=suggestion&agent=claude&source=other";
    window.history.replaceState(null, "", "/" + link);
    const item = { ...issue, provider: "claude" };
    convex.queries.set("jobs:getById", item);
    convex.queries.set("jobs:listByDate", [item]);
    render(<App />);
    fireEvent.click(screen.getByRole("link", { name: "Article" }));
    expect(window.location.search).toBe("?tab=article");

    convex.args.clear();
    act(() => window.history.back());
    expect(screen.getByRole("button", { name: "Suggestion" })).toHaveAttribute("aria-pressed", "true");
    expect(window.location.search).toBe(link);
    expect(convex.args.get("jobs:listByDate")).toMatchObject({ providers: ["claude"], source: "other" });
  });

  it("returns to Summary when search opens the same item again", async () => {
    window.history.replaceState(null, "", "/?tab=newsletter&item=j1");
    convex.queries.set("jobs:getById", issue);
    convex.queries.set("jobs:searchWithContent", [issue]);
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Suggestion" }));
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "Chosen" } });
    fireEvent.click(await screen.findByRole("option", { name: /Chosen issue/ }));
    expect(screen.getByRole("button", { name: "Summary" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /Chosen issue/ })).toHaveAttribute("aria-expanded", "true");
  });

  it("keeps a Feed link across the tab change and opens an item beyond the loaded rows", () => {
    convex.queries.set("jobs:getById", issue);
    convex.queries.set("feed:list", {
      items: [
        { key: "job:j1", kind: "job", jobId: "j1", at: 1, title: "Issue", open: { tab: "newsletter", item: "j1" } },
      ],
    });
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(window.location.search).toContain("tab=newsletter");
    expect(window.location.search).toContain("item=j1");
    expect(screen.getByRole("button", { name: /Chosen issue/ })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Summary" })).toHaveAttribute("aria-pressed", "true");
  });

  it("opens on the Feed, with an item's original a click away", () => {
    convex.queries.set("feed:list", {
      cursor: null,
      items: [
        {
          key: "job:j1",
          kind: "job",
          at: Date.now(),
          title: "A paper worth reading",
          subtitle: "Paper",
          lines: ["What it found, in plain words."],
          jobId: "j1",
          inputSource: { url: "https://arxiv.org/abs/1" },
          open: { tab: "paper", item: "j1" },
          notion: 0,
        },
      ],
    });
    render(<App />);
    expect(screen.getByRole("heading", { name: "A paper worth reading" })).toBeInTheDocument();
    expect(screen.getByText("What it found, in plain words.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Original" })).toBeInTheDocument();
  });

  it("follows empty Feed pages without scrolling and waits for the last reply before saying there is nothing new", () => {
    convex.queries.set("feed:list", { items: [], cursor: "next" });
    convex.queries.set("feed:list:next", { items: [], cursor: "last" });
    const view = render(<App />);
    expect(screen.queryByText("Nothing new yet")).not.toBeInTheDocument();
    expect(screen.getByText("Loading…")).toBeVisible();

    convex.queries.set("feed:list:last", { items: [], cursor: null });
    view.rerender(<App />);
    expect(screen.getByText("Nothing new yet")).toBeVisible();
  });

  it("shows an older item past empty Feed pages as soon as the last visible job is archived", () => {
    convex.queries.set("feed:list", {
      items: [{ key: "job:j1", kind: "job", jobId: "j1", at: 2, title: "Read this" }],
      cursor: "middle",
    });
    convex.queries.set("feed:list:middle", { items: [], cursor: "last" });
    convex.queries.set("feed:list:last", {
      items: [{ key: "insight:i1", kind: "insight", insightId: "i1", at: 1, title: "Older thought" }],
      cursor: null,
    });
    render(<App />);
    expect(screen.queryByText("Older thought")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    expect(screen.getByRole("heading", { name: "Older thought" })).toBeVisible();
    expect(screen.queryByText("Nothing new yet")).not.toBeInTheDocument();
  });

  it("needs only one scroll to cross an empty batch between two visible Feed items", () => {
    const reachEnd = watchFeedEnd();
    convex.queries.set("feed:list", {
      items: [{ key: "insight:i1", kind: "insight", insightId: "i1", at: 2, title: "Newer note" }],
      cursor: "middle",
    });
    convex.queries.set("feed:list:middle", { items: [], cursor: "last" });
    convex.queries.set("feed:list:last", {
      items: [{ key: "job:j1", kind: "job", jobId: "j1", at: 1, title: "Older paper" }],
      cursor: null,
    });
    render(<App />);
    expect(screen.queryByText("Older paper")).not.toBeInTheDocument();
    reachEnd();
    expect(screen.getByText("Newer note")).toBeVisible();
    expect(screen.getByText("Older paper")).toBeVisible();
    expect(screen.queryByText("Nothing new yet")).not.toBeInTheDocument();
  });

  it("keeps later Feed items mounted while a new summary moves the first page boundary", () => {
    const reachEnd = watchFeedEnd();
    const paper = { key: "job:j1", kind: "job", jobId: "j1", at: 3, title: "Paper" };
    const note = { key: "insight:i1", kind: "insight", insightId: "i1", at: 2, title: "Note" };
    const article = { key: "job:j2", kind: "job", jobId: "j2", at: 1, title: "Older article" };
    convex.queries.set("feed:list", { items: [paper], cursor: "middle" });
    convex.queries.set("feed:list:middle", { items: [note], cursor: "last" });
    convex.queries.set("feed:list:last", { items: [article], cursor: null });
    const view = render(<App />);
    reachEnd();
    reachEnd();
    const displaced = screen.getByRole("heading", { name: paper.title });
    const reading = screen.getByText(article.title);

    convex.queries.set("feed:list", {
      items: [{ key: "job:j3", kind: "job", jobId: "j3", at: 4, title: "New summary" }],
      cursor: "shifted",
    });
    view.rerender(<App />);
    expect(displaced).toBeVisible();
    expect(screen.getByText(note.title)).toBeVisible();
    expect(reading).toBeVisible();

    convex.queries.set("feed:list:shifted", { items: [paper], cursor: "middle" });
    view.rerender(<App />);
    expect(displaced).toBeVisible();
    expect(reading).toBeVisible();
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "New summary",
      paper.title,
      note.title,
      article.title,
    ]);
  });

  it("replaces overlapping Feed batches as more summaries arrive without losing the next scroll", () => {
    const reachEnd = watchFeedEnd();
    const job = (at: number) => ({ key: `job:${at}`, kind: "job", jobId: `j${at}`, at, title: `Paper ${at}` });
    convex.queries.set("feed:list", { items: [job(6), job(5), job(4)], cursor: "three" });
    convex.queries.set("feed:list:three", { items: [job(3), job(2), job(1)], cursor: "last" });
    const view = render(<App />);
    reachEnd();
    const reading = screen.getByText("Paper 2");

    convex.queries.set("feed:list", { items: [job(7), job(6), job(5)], cursor: "four" });
    convex.queries.set("feed:list:four", { items: [job(4), job(3), job(2)], cursor: "one" });
    view.rerender(<App />);
    convex.queries.set("feed:list", { items: [job(8), job(7), job(6)], cursor: "five" });
    convex.queries.set("feed:list:five", { items: [job(5), job(4), job(3)], cursor: "two" });
    view.rerender(<App />);
    expect(reading).toBeVisible();

    convex.queries.set("feed:list:last", { items: [job(0)], cursor: null });
    reachEnd();
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(
      [8, 7, 6, 5, 4, 3, 2, 1, 0].map((at) => job(at).title),
    );
  });

  it("keeps an automatically loaded batch visible once when an archive moves its first row up", () => {
    const note = { key: "insight:i1", kind: "insight", insightId: "i1", at: 2, title: "First note" };
    const older = { key: "insight:i2", kind: "insight", insightId: "i2", at: 1, title: "Second note" };
    convex.queries.set("feed:list", {
      items: [{ key: "job:j1", kind: "job", jobId: "j1", at: 3, title: "Paper" }],
      cursor: "next",
    });
    convex.queries.set("feed:list:next", { items: [note, older], cursor: null });
    const view = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    const reading = screen.getByText(older.title);

    convex.queries.set("feed:list", { items: [note], cursor: "after-note" });
    view.rerender(<App />);
    expect(screen.getByText(note.title)).toBeVisible();
    expect(reading).toBeVisible();
    expect(screen.queryByText("Nothing new yet")).not.toBeInTheDocument();
  });

  it("keeps the last item in view when a suggested insight pushes it onto a new page", () => {
    const paper = { key: "job:j1", kind: "job", jobId: "j1", at: 1, title: "Last paper" };
    convex.queries.set("feed:list", { items: [paper], cursor: null });
    const view = render(<App />);
    const reading = screen.getByText(paper.title);

    convex.queries.set("feed:list", {
      items: [{ key: "insight:i1", kind: "insight", insightId: "i1", at: 2, title: "New thought" }],
      cursor: "older",
    });
    view.rerender(<App />);
    expect(screen.getByText("New thought")).toBeVisible();
    expect(reading).toBeVisible();

    convex.queries.set("feed:list:older", { items: [{ ...paper, lines: ["Updated summary"] }], cursor: null });
    view.rerender(<App />);
    expect(screen.getByText("Updated summary")).toBeVisible();
    expect(reading).toBeVisible();
  });

  it("opens capture with c, closes with Escape and does not steal input keystrokes", () => {
    window.history.replaceState(null, "", "/?tab=newsletter");
    render(<App />);
    fireEvent.keyDown(document.body, { key: "c" });
    expect(screen.getByRole("dialog", { name: "Add" })).toBeInTheDocument();
    const input = within(screen.getByRole("dialog", { name: "Add" })).getByRole("textbox");
    fireEvent.keyDown(input, { key: "c" });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const filter = screen.getByPlaceholderText("Filter... (/)");
    fireEvent.keyDown(filter, { key: "c" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens with Cmd-K or Ctrl-K and returns to the list after Escape", () => {
    render(<App />);
    fireEvent.keyDown(document.body, { key: "k", metaKey: true });
    expect(screen.getByRole("dialog", { name: "Search" })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    expect(screen.getByRole("dialog", { name: "Search" })).toBeInTheDocument();
  });

  it("captures a paste outside a field and leaves field pastes alone", () => {
    window.history.replaceState(null, "", "/?tab=newsletter");
    render(<App />);
    const clipboardData = { items: [], getData: () => "https://arxiv.org/abs/123" };
    fireEvent.paste(screen.getByPlaceholderText("Filter... (/)"), { clipboardData });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.paste(document.body, { clipboardData });
    expect(within(screen.getByRole("dialog", { name: "Add" })).getByRole("textbox")).toHaveValue(
      "https://arxiv.org/abs/123",
    );
    expect(screen.getByRole("button", { name: "Paper" })).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps phone navigation mounted for a deep-linked drawing and leaves Escape to its dialog", () => {
    window.history.replaceState(null, "", "/?d=d1");
    convex.queries.set("drawings:getById", { _id: "d1", title: "Sketch", elements: "[]" });
    render(<App />);
    expect(screen.getByText("Drawing canvas")).toBeInTheDocument();
    for (const key of ["1", "g", "d", "?", "/"]) fireEvent.keyDown(document.body, { key });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.location.search).toBe("?d=d1");
    const tabs = screen.getByRole("navigation", { name: "Tabs" });
    fireEvent.click(within(tabs).getByRole("button", { name: "Search" }));
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
    expect(screen.getByText("Drawing canvas")).toBeInTheDocument();
    fireEvent.click(within(tabs).getByRole("button", { name: "Home" }));
    expect(screen.queryByText("Drawing canvas")).not.toBeInTheDocument();
    expect(window.location.search).not.toContain("d=");
  });

  it("folds stats by default and restores a date filter with stats expanded", () => {
    window.history.replaceState(null, "", "/?tab=newsletter");
    const first = render(<App />);
    expect(screen.getByRole("button", { name: "Stats" })).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(screen.getByRole("button", { name: "Stats" }));
    expect(screen.getByRole("button", { name: "Stats" })).toHaveAttribute("aria-expanded", "true");
    first.unmount();
    localStorage.clear();
    window.history.replaceState(null, "", "/?tab=paper&date=2026-10-14");
    render(<App />);
    expect(screen.getByRole("button", { name: /Stats/ })).toHaveAttribute("aria-expanded", "true");
  });

  it("opens the workflow editor from the rail and keeps the link addressable", async () => {
    convex.queries.set("workflows:list", []);
    render(<App />);
    const nav = screen.getByRole("navigation", { name: "Sections" });
    const tab = within(nav).getByRole("link", { name: "Workflows" });
    expect(tab.getAttribute("href")).toContain("tab=workflows");
    fireEvent.click(tab);
    expect(await screen.findByRole("button", { name: "New workflow" })).toBeInTheDocument();
    expect(tab).toHaveAttribute("aria-current", "page");
    expect(new URLSearchParams(window.location.search).get("tab")).toBe("workflows");
  });

  it("keeps enabled section navigation and deep links intact", () => {
    render(<App />);
    const nav = screen.getByRole("navigation", { name: "Sections" });
    fireEvent.click(within(nav).getByText("Research"));
    expect(new URLSearchParams(window.location.search).get("tab")).toBe("research");
    expect(within(nav).getByText("Research").closest("a")).toHaveAttribute("aria-current", "page");
  });
});
