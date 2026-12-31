import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FeedView } from "../src/views/FeedView.tsx";
import { InsightsView } from "../src/views/InsightsView.tsx";

const convex = vi.hoisted(() => ({
  data: new Map<string, unknown>(),
  mutate: vi.fn(),
  act: vi.fn(),
}));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: never, args: unknown) => (args === "skip" ? undefined : convex.data.get(getFunctionName(ref))),
    usePaginatedQuery: (ref: never) => ({
      results: convex.data.get(getFunctionName(ref)),
      status: "Exhausted",
      loadMore: vi.fn(),
    }),
    useMutation: (ref: never) => (args: unknown) => convex.mutate(getFunctionName(ref), args),
    useAction: (ref: never) => (args: unknown) => convex.act(getFunctionName(ref), args),
  };
});

beforeEach(() => {
  convex.data.clear();
  convex.mutate.mockReset().mockResolvedValue(undefined);
  convex.act.mockReset().mockResolvedValue({ url: "https://www.notion.so/page#block" });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const placement = { pageName: "Notes", content: "Suggested quote" };
const edit = { _id: "s1", status: "pending", pageName: "Notes", content: "Proposed edit" };

function feed(item: Record<string, unknown>) {
  convex.data.set("feed:list", { items: [{ key: "one", title: "One", at: Date.now(), ...item }] });
  convex.data.set("suggestions:listByJob", [edit]);
  render(<FeedView onOpen={vi.fn()} />);
}

function insight(hasPage = true) {
  convex.data.set("insights:listPaged", [
    {
      _id: "i1",
      status: "suggested",
      text: "A quote",
      source: "Field notes",
      ...(hasPage ? { notionPageId: "p1", notionPageName: "Notes", notionContent: "Suggested quote" } : {}),
    },
  ]);
  render(<InsightsView />);
  click("A quote");
}

describe("Feed decisions", () => {
  it("identifies a deliberate Archive while the newsletter can still have more edits", () => {
    feed({ jobId: "j1", notion: 1 });
    click("Archive");
    expect(convex.mutate).toHaveBeenCalledExactlyOnceWith("jobs:archive", { jobId: "j1", afterReview: false });
  });

  it("keeps a duplicate edit open for rejection and links to the existing page", async () => {
    const close = vi.fn();
    vi.spyOn(window, "open").mockReturnValue({ close } as unknown as Window);
    const data = {
      code: "duplicatePage",
      message: 'A page titled "Costs" already exists.',
      url: "https://www.notion.so/costs",
    };
    const error = new ConvexError(data);
    error.message = "Server Error";
    convex.act.mockRejectedValueOnce(error);
    feed({ jobId: "j1", notion: 1 });
    click("Apply");
    expect(await screen.findByRole("alert")).toHaveTextContent(data.message);
    expect(screen.getByRole("link", { name: "Open in Notion" })).toHaveAttribute("href", data.url);
    expect(screen.getByRole("button", { name: "Reject" })).toBeEnabled();
    expect(close).toHaveBeenCalledOnce();
  });

  it("distinguishes creating a page from editing its contents", () => {
    convex.data.set("feed:list", {
      items: [{ kind: "job", key: "one", title: "One", at: Date.now(), jobId: "j1", notion: 1 }],
    });
    convex.data.set("suggestions:listByJob", [{ ...edit, action: "create", topic: "A term" }]);
    render(<FeedView onOpen={vi.fn()} />);
    expect(screen.getByText("New page")).toBeVisible();
    expect(screen.getByText("A term")).toBeVisible();
  });
  it("leaves a pending edit visible until the reason is chosen", async () => {
    feed({ jobId: "j1", notion: 1 });
    click("Reject");
    expect(screen.getByText(edit.content)).toBeVisible();
    expect(convex.mutate).not.toHaveBeenCalled();
    click("Wrong place");
    expect(convex.mutate).toHaveBeenCalledExactlyOnceWith("suggestions:updateStatus", {
      suggestionId: "s1",
      status: "rejected",
      reason: "wrong-place",
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "Reject" })).toBeEnabled());
  });

  it.each(["Dismiss", "Reject"])("asks about the placement from %s, including after cancelling", async (action) => {
    feed({ insightId: "i1", place: placement });
    click(action);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(convex.mutate).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: action })).toHaveFocus();
    click(action);
    fireEvent.keyDown(document, { key: "2" });
    expect(convex.mutate).toHaveBeenCalledExactlyOnceWith("insights:setStatus", {
      id: "i1",
      status: "dismissed",
      reason: "not-worth-it",
    });
    expect(await screen.findByText("Nothing new yet")).toBeInTheDocument();
  });

  it("dismisses a quote with no placement directly", async () => {
    feed({ insightId: "i1" });
    click("Dismiss");
    expect(await screen.findByText("Nothing new yet")).toBeInTheDocument();
    expect(convex.mutate).toHaveBeenCalledExactlyOnceWith("insights:setStatus", { id: "i1", status: "dismissed" });
  });

  it("executes an edit even if the new tab is blocked and offers a link to the inserted block", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    feed({ jobId: "j1", notion: 1 });
    click("Apply");
    expect(convex.act).toHaveBeenCalledExactlyOnceWith("notion:approveAndExecute", { suggestionId: "s1" });
    expect(await screen.findByRole("link", { name: "Open in Notion" })).toHaveAttribute(
      "href",
      "https://www.notion.so/page#block",
    );
    expect(convex.mutate).not.toHaveBeenCalled();
  });

  it("keeps the link available when a placed insight leaves the Feed", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    feed({ insightId: "i1", place: placement });
    click("Apply");
    expect(await screen.findByText("Nothing new yet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open in Notion" })).toHaveAttribute(
      "href",
      "https://www.notion.so/page#block",
    );
  });

  it("closes the empty tab and keeps the placement on screen if Notion fails", async () => {
    const close = vi.fn();
    vi.spyOn(window, "open").mockReturnValue({ close } as unknown as Window);
    convex.act.mockRejectedValueOnce(new Error("Failed"));
    feed({ insightId: "i1", place: placement });
    click("Apply");
    expect(await screen.findByRole("alert")).toHaveTextContent("Notion update failed");
    expect(convex.act).toHaveBeenCalledExactlyOnceWith("notion:placeInsight", { insightId: "i1" });
    expect(close).toHaveBeenCalledOnce();
    expect(screen.getByText(placement.content)).toBeVisible();
  });
});

describe("Insights decisions", () => {
  it("shows the source on its own line without adding punctuation", () => {
    insight();
    expect(screen.getByText("Field notes")).toBeInTheDocument();
  });

  it("dismisses a suggested placement with a reason", () => {
    insight();
    click("Dismiss");
    expect(convex.mutate).not.toHaveBeenCalled();
    click("Duplicate");
    expect(convex.mutate).toHaveBeenCalledExactlyOnceWith("insights:setStatus", {
      id: "i1",
      status: "dismissed",
      reason: "duplicate",
    });
  });

  it("dismisses without a reason if there was no proposed page", () => {
    insight(false);
    expect(screen.queryByText(/No fitting Notion page/)).toBeNull();
    click("Dismiss");
    expect(convex.mutate).toHaveBeenCalledExactlyOnceWith("insights:setStatus", { id: "i1", status: "dismissed" });
  });

  it("opens the returned Notion destination after placement", async () => {
    const tab = { location: { href: "" }, opener: window };
    const open = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    insight();
    click("Place");
    expect(open).toHaveBeenCalledBefore(convex.act);
    expect(convex.act).toHaveBeenCalledExactlyOnceWith("notion:placeInsight", { insightId: "i1" });
    expect(await screen.findByText("Placed in Notion")).toBeInTheDocument();
    expect(tab.opener).toBeNull();
    expect(tab.location.href).toBe("https://www.notion.so/page#block");
  });

  it("keeps Place disabled for a quote while another placement finishes", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    let finish!: (value: { url: string }) => void;
    convex.act.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    convex.data.set("insights:listPaged", [
      { _id: "i1", text: "First", status: "suggested", notionPageId: "p1", notionContent: "> First" },
      { _id: "i2", text: "Second", status: "suggested", notionPageId: "p2", notionContent: "> Second" },
    ]);
    render(<InsightsView />);
    click("First");
    click("Second");
    const [first, second] = screen.getAllByRole("button", { name: "Place" });
    fireEvent.click(first);
    fireEvent.click(second);
    await screen.findByText("Placed in Notion");
    expect(second).toBeEnabled();
    expect(first).toBeDisabled();
    expect(first).toHaveTextContent("Placing");
    finish({ url: "https://www.notion.so/p1#block" });
    await waitFor(() => expect(first).toBeEnabled());
  });
});

describe("the server's Feed card", () => {
  it("draws a paper in block order with its math, notes and actions and skips unknown blocks", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    feed({
      kind: "job",
      jobId: "j",
      subtitle: "Paper",
      lines: ["A short summary"],
      figure: { url: "https://journal.test/extra", caption: "Other picture" },
      card: [
        { type: "header", title: "Paper title" },
        { type: "roles", items: [{ label: "Method", color: "#1A9684", text: "Count the samples." }] },
        { type: "new-block", text: "Unknown block" },
        { type: "formula", tex: "x = a + b", caption: "A total.", note: "Add the two groups." },
        { type: "actions", items: [{ kind: "source", label: "Read paper", url: "https://journal.test/paper" }] },
      ],
    });
    expect(screen.getByRole("heading", { name: "Paper title" })).toBeVisible();
    expect(screen.getByText("Method")).toBeVisible();
    expect(
      screen.getByText("Count the samples.").compareDocumentPosition(screen.getByText("A total.")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(document.querySelector(".katex-display annotation")?.textContent).toBe("x = a + b");
    expect(screen.getByText("Add the two groups.")).toBeVisible();
    expect(screen.queryByText("A short summary")).toBeNull();
    expect(screen.queryByText("Other picture")).toBeNull();
    expect(screen.queryByText("Unknown block")).toBeNull();
    expect(screen.queryByText("Archive")).toBeNull();
    click("Read paper");
    expect(open).toHaveBeenCalledWith("https://journal.test/paper", "_blank", "noopener");
  });

  it("uses the card caption and leaves the edit in context with the next one behind Open", () => {
    const open = vi.fn();
    const figure = { url: "https://journal.test/panel", caption: "Long caption" };
    convex.data.set("feed:list", {
      items: [
        {
          key: "job",
          kind: "job",
          jobId: "j",
          title: "Paper",
          subtitle: "Paper",
          notion: 2,
          figure,
          open: { tab: "paper", item: "j" },
          card: [
            { type: "header", title: "Paper" },
            { type: "figure", ...figure, caption: "Look here." },
            { type: "diffs", label: "Two proposals", show: 1, total: 2, maxLines: 4, more: "View remaining edit" },
          ],
        },
      ],
    });
    const view = render(<FeedView onOpen={open} />);
    expect(screen.getByText("Look here.")).toBeVisible();
    expect(screen.queryByText("Long caption")).toBeNull();
    expect(document.querySelectorAll('[aria-busy="true"]')).toHaveLength(1);
    convex.data.set("suggestions:listByJob", [
      { ...edit, _id: "gone", status: "executed", content: "Already sent" },
      { ...edit, topic: "Include the cost", contextBefore: "Earlier\nBefore\n", contextAfter: "\nAfter\nLater" },
      { ...edit, _id: "two", content: "Next" },
    ]);
    view.rerender(<FeedView onOpen={open} />);
    expect(screen.getByText("Two proposals")).toBeVisible();
    expect(screen.getByText("Include the cost")).toBeVisible();
    expect(screen.getByText("+")).toBeVisible();
    const added = screen.getByText(edit.content);
    expect(screen.getByText("Before").compareDocumentPosition(added) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText("After").compareDocumentPosition(added) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    for (const hidden of ["Earlier", "Later", "Next", "Already sent"]) expect(screen.queryByText(hidden)).toBeNull();
    click("View remaining edit");
    expect(open).toHaveBeenCalledWith("paper", "j");
  });

  it("keeps an insight's interpretation and proposed insertion separate", () => {
    feed({
      kind: "insight",
      insightId: "i",
      open: { tab: "insights" },
      lines: ["One", "Interpretation"],
      place: { ...placement, contextBefore: "Opening", contextAfter: "Ending" },
    });
    expect(screen.getAllByText("One")).toHaveLength(1);
    expect(screen.getByText("Interpretation").closest("blockquote")).toBeVisible();
    for (const text of ["Opening", "+", placement.content, "Ending", "Open", "Dismiss"])
      expect(screen.getByText(text)).toBeVisible();
  });
});

describe("reading a story in Feed", () => {
  const figure = { url: "https://example.test/plot.png", caption: "Weekly totals", width: 900, height: 360 };
  it("shows only the server's labelled lines, opens the picture and removes its caption on failure", () => {
    feed({
      kind: "job",
      jobId: "j1",
      subtitle: "Newsletter",
      lines: ["Topic", "Nothing", "Old"],
      figure,
      card: [
        {
          type: "roles",
          items: [
            { label: "연구", color: "#4F7CC4", text: "Topic" },
            { label: "통찰", color: "#E0457B", text: "Key finding" },
          ],
        },
      ],
    });
    expect(screen.getByText("Topic")).toBeVisible();
    expect(screen.getByText("통찰")).toBeVisible();
    expect(screen.getByText("Key finding")).toBeVisible();
    expect(screen.queryByText("Nothing")).toBeNull();
    expect(screen.getByRole("link", { name: "View full picture" })).toHaveAttribute("href", figure.url);
    fireEvent.error(screen.getByAltText(figure.caption));
    expect(screen.queryByText(figure.caption)).toBeNull();
    expect(screen.queryByRole("figure")).toBeNull();
    expect(screen.getByText("Topic")).toBeVisible();
  });

  it("leaves the rest of the edits behind Open on an illustrated article", () => {
    convex.data.set("feed:list", {
      items: [
        {
          key: "story",
          kind: "job",
          title: "Reading",
          subtitle: "Article",
          at: 1,
          jobId: "j",
          notion: 2,
          figure,
          lines: ["Study", "Evidence here", "Result"],
          insight: "Why it matters",
          open: { tab: "article", item: "j" },
        },
      ],
    });
    convex.data.set("suggestions:listByJob", [edit, { ...edit, _id: "s2", content: "Next edit" }]);
    const open = vi.fn();
    render(<FeedView onOpen={open} />);
    expect(screen.getByText("Claim")).toBeVisible();
    expect(screen.getByText("Takeaway")).toBeVisible();
    expect(screen.getByText("Study")).toBeVisible();
    expect(screen.queryByText("Next edit")).toBeNull();
    click("Open to see the other 1");
    expect(open).toHaveBeenCalledWith("article", "j");
  });

  it("puts the takeaway below plain text without an edit", () => {
    feed({ kind: "job", jobId: "j1", subtitle: "Article", lines: ["An argument"], insight: "A conclusion" });
    expect(
      screen.getByText("An argument").compareDocumentPosition(screen.getByText("A conclusion")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
