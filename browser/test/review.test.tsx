import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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
      ...(hasPage ? { notionPageId: "p1", notionPageName: "Notes", notionContent: "Suggested quote" } : {}),
    },
  ]);
  render(<InsightsView />);
  click("A quote");
}

describe("Feed decisions", () => {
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
});
