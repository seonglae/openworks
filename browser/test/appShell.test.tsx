import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import App from "../src/App";
import { MODES } from "../src/shared/modes";

const convex = vi.hoisted(() => ({
  queries: new Map<string, unknown>(),
  args: new Map<string, unknown>(),
  mutate: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: never, args: "skip" | { type?: string; cursor?: string }) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(ref);
      convex.args.set(name, args);
      if (name === "feed:list" && args?.cursor) return convex.queries.get(`feed:list:${args.cursor}`);
      if (name === "jobs:searchWithContent" && args.type !== "newsletter") return [];
      return convex.queries.get(name);
    },
    useMutation: () => convex.mutate,
    useAction: () => convex.mutate,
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
  convex.queries.set("drawings:list", []);
  convex.queries.set("flow:counts", { total: 0, counts: {}, providers: {} });
  convex.queries.set("jobs:newsletterStats", { count: 0, done: 0, elements: 0, byDate: [], bySource: {} });
});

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

describe("app shell", () => {
  const issue = { _id: "j1", type: "newsletter", title: "Chosen issue", status: "suggested", createdAt: 1 };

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
    const svg = screen.getByLabelText("score distribution");
    svg.setPointerCapture = vi.fn();
    vi.spyOn(svg, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 500, 90));
    fireEvent.pointerDown(svg, { clientX: 400, pointerId: 1 });
    fireEvent.pointerUp(svg, { clientX: 400, pointerId: 1 });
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
    expect(convex.args.get("jobs:list")).toEqual({ type: "article", archived: false });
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
