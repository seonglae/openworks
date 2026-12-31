import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JobRow } from "../src/views/JobsView";
import { UiLanguageContext } from "../src/shared/useUiText.ts";

// Same shape as dietView.test.tsx: the Convex hooks need a provider, so the
// client module is swapped for fixtures keyed by the resolved function name.
const convex = vi.hoisted(() => ({
  queries: new Map<string, unknown>(),
  fns: new Map<string, ReturnType<typeof vi.fn>>(),
  fn(name: string) {
    const known = this.fns.get(name);
    if (known) return known;
    const created = vi.fn();
    this.fns.set(name, created);
    return created;
  },
}));

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: never, args: unknown) => (args === "skip" ? undefined : convex.queries.get(getFunctionName(ref))),
    useMutation: (ref: never) => convex.fn(getFunctionName(ref)),
    useAction: (ref: never) => convex.fn(getFunctionName(ref)),
  };
});

const job = (over: Record<string, unknown> = {}) =>
  ({
    _id: "j1",
    _creationTime: 1,
    url: "",
    type: "newsletter",
    status: "pending",
    createdAt: 1,
    ...over,
  }) as never;

const row = (over: Record<string, unknown> = {}) => render(<JobRow job={job(over)} onContentClick={() => {}} />);

beforeEach(() => {
  convex.queries.clear();
  convex.fns.clear();
});

describe("job row label", () => {
  it("shows short pasted content whole, with no elision mark", () => {
    row({ content: "hi" });

    expect(screen.getByText("hi")).toBeInTheDocument();
    expect(screen.queryByText("hi…")).not.toBeInTheDocument();
  });

  it("marks the label elided once the content is longer than the window", () => {
    row({ content: "a".repeat(61) });

    expect(screen.getByText("a".repeat(60) + "…")).toBeInTheDocument();
  });

  it("never cuts an emoji in half at the window boundary", () => {
    // The emoji straddles code units 59-60, so a raw slice(0, 60) would leave
    // its lone high surrogate in the label.
    row({ content: "a".repeat(59) + "😀" + "tail" });

    expect(screen.getByText("a".repeat(59) + "…")).toBeInTheDocument();
    expect(screen.getByText(/…$/).textContent).not.toMatch(/[\uD800-\uDBFF]/);
  });

  it("flattens newlines so the preview stays on one line", () => {
    row({ content: "first\nsecond" });

    expect(screen.getByText("first second")).toBeInTheDocument();
  });

  it("falls back to a fixed label for an image-only job", () => {
    row({ imageId: "s1" });

    expect(screen.getByText("pasted image")).toBeInTheDocument();
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

describe("screenshot review", () => {
  const upload = { type: "article", status: "awaiting", imageId: "image" };
  const image = "https://example.test/capture.png";

  it("shows the picture and queue choice immediately instead of retrying or starting a chat", async () => {
    convex.queries.set("jobs:imageUrls", [image]);
    const decide = convex.fn("jobs:decideIntake").mockResolvedValue("queued");
    render(<JobRow job={job(upload)} onRetry={vi.fn()} onContentClick={vi.fn()} />);
    expect(screen.getByRole("img", { name: "Screenshot" })).toHaveAttribute("src", image);
    expect(screen.getByRole("link", { name: "View full picture" })).toHaveAttribute("href", image);
    expect(screen.getByText("awaiting review")).toBeVisible();
    expect(screen.queryByTitle("Re-process")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Article" })).toHaveAttribute("aria-pressed", "true");
    click("Paper");
    expect(decide).not.toHaveBeenCalled();
    click("Approve");
    expect(decide).toHaveBeenCalledExactlyOnceWith({ jobId: "j1", approve: true, type: "paper" });
  });

  it("keeps the selection and offers another try if approval fails", async () => {
    convex.queries.set("jobs:imageUrls", [image]);
    const decide = convex
      .fn("jobs:decideIntake")
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue("queued");
    render(
      <UiLanguageContext.Provider value="ko">
        <JobRow job={job(upload)} onContentClick={vi.fn()} />
      </UiLanguageContext.Provider>,
    );
    click("논문");
    click("승인");
    expect(await screen.findByRole("alert")).toHaveTextContent("검토 결과를 저장하지 못했어요.");
    expect(screen.getByRole("button", { name: "논문" })).toHaveAttribute("aria-pressed", "true");
    click("승인");
    expect(decide).toHaveBeenCalledTimes(2);
  });

  it("confirms permanent deletion and uses the upload-only mutation even if the preview failed", () => {
    convex.queries.set("jobs:imageUrls", [image]);
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    vi.stubGlobal("confirm", confirm);
    const discard = convex.fn("jobs:discardIntake").mockResolvedValue("deleted");
    const remove = vi.fn();
    render(<JobRow job={job(upload)} onDelete={remove} onContentClick={vi.fn()} />);
    fireEvent.error(screen.getByRole("img"));
    expect(screen.getByText(/Screenshot unavailable/)).toBeVisible();
    click("Delete");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(discard).not.toHaveBeenCalled();
    click("Delete");
    expect(discard).toHaveBeenCalledExactlyOnceWith({ jobId: "j1" });
    expect(remove).not.toHaveBeenCalled();
  });

  it("shows a missing picture without waiting for an image request", () => {
    row({ ...upload, imageId: undefined });
    expect(screen.getByText("Screenshot unavailable.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Decline" })).toBeEnabled();
  });

  it("restores a declined screenshot to review before offering any decisions", () => {
    const unarchive = vi.fn();
    render(
      <JobRow
        job={job({ ...upload, archived: true })}
        onUnarchive={unarchive}
        onContentClick={vi.fn()}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.queryByTitle("Re-process")).toBeNull();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    click("Unarchive");
    expect(unarchive).toHaveBeenCalledExactlyOnceWith("j1");
  });
});

const edit = { _id: "s1", status: "pending", topic: "Budget", pageName: "Notes", content: "Check the total" };

function openEdits() {
  convex.queries.set("suggestions:listByJob", [edit, { ...edit, _id: "s2", topic: "Other" }]);
  row({ status: "suggested", title: "Issue" });
  click(/Issue/);
  click("Suggestion");
}

describe("suggestion decisions in an opened item", () => {
  it.each(["paper", "article"])("shows the proposed edit for a %s before approval", (type) => {
    convex.queries.set("jobs:getById", job({ type }));
    convex.queries.set("suggestions:listByJob", [{ ...edit, action: type === "article" ? "create" : "insert" }]);
    row({ title: "Reading", status: "suggested", type });
    click(/Reading/);
    click("Suggestion");
    if (type === "article") expect(screen.getByText("New page")).toBeVisible();
    else expect(screen.queryByText("New page")).toBeNull();
    expect(screen.getByText(edit.content)).toBeVisible();
    expect(screen.getByRole("button", { name: "Approve" })).toBeVisible();
    if (type === "paper") {
      expect(screen.getByText("Related research")).toBeVisible();
      expect(screen.getByText("Related papers")).toBeVisible();
    }
  });

  it.each(["none", "failed"])("can retry a %s result without reprocessing the summary", (notionPush) => {
    convex.queries.set("suggestions:listByJob", []);
    convex.queries.set("connectors:list", [{ type: "notion", status: "connected", _id: "n" }]);
    row({ title: "News", type: "article", status: "suggested", notionConnectorId: "n", notionPush });
    click(/News/);
    click("Suggestion");
    click("Retry");
    expect(convex.fn("notionPush:retry")).toHaveBeenCalledExactlyOnceWith({ jobId: "j1" });
    expect(convex.fn("jobs:retry")).not.toHaveBeenCalled();
  });
  it("only rejects the chosen edit, after a reason is selected", () => {
    openEdits();
    const reject = convex.fn("suggestions:updateStatus");
    const trigger = screen.getAllByRole("button", { name: "Reject" })[1];
    fireEvent.click(trigger);
    expect(reject).not.toHaveBeenCalled();
    click("Wrong fact");
    expect(reject).toHaveBeenCalledExactlyOnceWith({ suggestionId: "s2", status: "rejected", reason: "wrong-fact" });
    expect(trigger).toHaveFocus();
  });

  it("asks once for the whole item and leaves it alone on Escape", () => {
    openEdits();
    const rejectAll = convex.fn("suggestions:rejectAll");
    click("Reject All");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("button", { name: "Reject All" })).toHaveFocus();
    expect(rejectAll).not.toHaveBeenCalled();
    click("Reject All");
    expect(screen.getByRole("group", { name: "Why reject?" })).toBeVisible();
    fireEvent.keyDown(document, { key: "3" });
    expect(rejectAll).toHaveBeenCalledExactlyOnceWith({ jobId: "j1", reason: "wrong-place" });
    expect(convex.fn("suggestions:updateStatus")).not.toHaveBeenCalled();
  });

  it("offers an edit again when it was left at approved without being written", () => {
    convex.queries.set("suggestions:listByJob", [
      { ...edit, status: "approved" },
      { ...edit, _id: "s2", status: "approved", approvedAt: Date.now() },
      { ...edit, _id: "s3", status: "executed" },
    ]);
    row({ status: "suggested", title: "Issue" });
    click(/Issue/);
    click("Suggestion");
    expect(screen.getAllByRole("button", { name: "Approve" })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Approve All" })).toBeVisible();
  });

  it("takes the new tab to the applied edit", async () => {
    const tab = { location: { href: "" } };
    vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    const approve = convex.fn("notion:approveAndExecute").mockResolvedValue({ url: "https://www.notion.so/notes#new" });
    openEdits();
    fireEvent.click(screen.getAllByRole("button", { name: "Approve" })[0]);
    expect(approve).toHaveBeenCalledExactlyOnceWith({ suggestionId: "s1" });
    await waitFor(() => expect(tab.location.href).toBe("https://www.notion.so/notes#new"));
  });

  it.each(["Approve", "Approve All"])("links to the existing page when %s finds a duplicate", async (button) => {
    vi.spyOn(window, "open").mockReturnValue(null);
    const data = {
      code: "duplicatePage",
      message: 'A page titled "Budget" already exists.',
      url: "https://www.notion.so/budget",
    };
    const error = new ConvexError(data);
    error.message = "Server Error";
    convex
      .fn(button === "Approve" ? "notion:approveAndExecute" : "notion:approveAllAndExecute")
      .mockRejectedValueOnce(error);
    openEdits();
    fireEvent.click(screen.getAllByRole("button", { name: button })[0]);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(data.message);
    expect(alert).not.toHaveTextContent("Server Error");
    expect(screen.getByRole("link", { name: "Open in Notion" })).toHaveAttribute("href", data.url);
    expect(screen.getAllByRole("button", { name: "Reject" })[0]).toBeEnabled();
  });
});

describe("item list interaction", () => {
  it("shows the full shared text when a link is expanded, even before it has a summary", () => {
    const caption = "A detail from the last paragraph. ".repeat(8) + "\nRead this first.";
    const url = "https://example.org/post";
    convex.queries.set("jobs:getById", job({ url, shareCaption: caption }));
    row({ url, title: "Field report", hasShareCaption: true });
    expect(screen.queryByText(/Read this first/)).toBeNull();
    click(/Field report/);
    expect(screen.getByRole("link", { name: "Field report" })).toHaveAttribute("href", url);
    expect(screen.getByText("Shared text")).toBeVisible();
    expect(screen.getByText(/Read this first/).textContent).toBe(caption);
  });

  it.each([{ contentPreview: "First paragraph" }, { content: "Full paper" }])(
    "opens a paper's paste separately from the source found by title with %j",
    (text) => {
      const open = vi.fn();
      const url = "https://journal.example/echo";
      const paper = job({ type: "paper", title: "Echo", status: "done", url, paperUrlFromTitle: true, ...text });
      render(<JobRow job={paper} onContentClick={open} />);
      expect(screen.getByRole("link", { name: "Echo" })).toHaveAttribute("href", url);
      click("View pasted text");
      expect(open).toHaveBeenCalledExactlyOnceWith("j1");
      expect(screen.getByRole("button", { name: /Echo/ })).toHaveAttribute("aria-expanded", "false");
    },
  );

  it("keeps the paste available after the source is corrected and hides the action without a paste", () => {
    const open = vi.fn();
    const paper = { type: "paper", title: "Echo", url: "https://journal.example/corrected" };
    const { rerender } = render(
      <JobRow job={job({ ...paper, contentPreview: "First paragraph" })} onContentClick={open} />,
    );
    click("View pasted text");
    expect(open).toHaveBeenCalledExactlyOnceWith("j1");
    const stripped = { ...paper, paperUrlFromTitle: true, contentPreview: "[content stripped]", contentStrippedAt: 0 };
    rerender(<JobRow job={job(stripped)} onContentClick={open} />);
    expect(screen.queryByRole("button", { name: "View pasted text" })).toBeNull();
    expect(screen.getByRole("link", { name: "Echo" })).toHaveAttribute("href", paper.url);
    rerender(<JobRow job={job({ ...paper, paperUrlFromTitle: true, imageId: "s1" })} onContentClick={open} />);
    expect(screen.queryByRole("button", { name: "View pasted text" })).toBeNull();
  });

  it("closes an opaque preview on expansion, then always reopens on Summary", () => {
    vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
    row({ title: "Issue", status: "suggested", tldr: ["Short version"] });
    const title = screen.getByText("Issue");
    fireEvent.mouseEnter(title);
    expect(screen.getByRole("tooltip")).toHaveClass("bg-paper");
    click(/Issue/);
    fireEvent.mouseEnter(title);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    click("Suggestion");
    click(/Issue/);
    click(/Issue/);
    expect(screen.getByRole("button", { name: "Summary" })).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps touch taps from leaving a hover preview", () => {
    vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false } as MediaQueryList);
    row({ title: "Issue", tldr: ["Short version"] });
    fireEvent.mouseEnter(screen.getByText("Issue"));
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("keeps row actions outside the expansion button", () => {
    const archive = vi.fn();
    render(<JobRow job={job({ status: "done", title: "Report" })} onContentClick={vi.fn()} onArchive={archive} />);
    const toggle = screen.getByRole("button", { name: /Report/ });
    const action = screen.getByRole("button", { name: "Archive" });
    expect(toggle).not.toContainElement(action);
    fireEvent.click(action);
    expect(archive).toHaveBeenCalledExactlyOnceWith("j1");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });
});

describe("display language inside an item", () => {
  const koreanRow = (over: Record<string, unknown>) =>
    render(
      <UiLanguageContext.Provider value="ko">
        <JobRow job={job(over)} onContentClick={vi.fn()} />
      </UiLanguageContext.Provider>,
    );

  it("shows a caption already on a full job with a localized label", () => {
    koreanRow({ title: "Paper", type: "paper", url: "https://example.org/paper", shareCaption: "See table 2." });
    click(/Paper/);
    expect(screen.getByText("공유한 텍스트")).toBeVisible();
    expect(screen.getByText("See table 2.")).toBeVisible();
  });

  it("shows each story's pictures before its text and the takeaway after it", () => {
    const figures = [
      { url: "https://example.test/plot.png", caption: "At $x=2$.", width: 640, height: 480 },
      { url: "https://example.test/photo.png", caption: "The field", width: 360, height: 720 },
    ];
    convex.queries.set("summaries:listByJob", [
      {
        _id: "s1",
        index: 0,
        title: "First",
        category: "Science",
        keywords: [],
        summary: "Observations",
        figures,
        insight: "New evidence",
        priorWork: [{ citation: "A study", relation: "A larger sample." }],
      },
      { _id: "s2", index: 1, title: "Second", keywords: [], summary: "Another story", insight: " " },
    ]);
    const { container } = koreanRow({ title: "Reading list", status: "done" });
    click(/Reading list/);
    expect(container.querySelector("figcaption .katex")).not.toBeNull();
    const photo = screen.getByAltText("The field");
    expect(photo).toHaveClass("h-auto", "object-contain");
    expect(photo).toHaveAttribute("height", "720");
    const body = screen.getByText("Observations");
    expect(photo.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      body.compareDocumentPosition(screen.getByText("New evidence")) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByRole("complementary")).toHaveTextContent("통찰");
    expect(screen.getByText("A study").tagName).toBe("DIV");
    expect(screen.getByText("A larger sample.")).toBeVisible();
    fireEvent.error(photo);
    expect(screen.queryByText("The field")).toBeNull();
    expect(screen.getAllByRole("figure")).toHaveLength(1);
  });

  it("localizes the summary, review and update controls without translating the stored writing", () => {
    convex.queries.set("suggestions:listByJob", [
      edit,
      { ...edit, _id: "s2", status: "executed", pageUrl: "https://www.notion.so/notes" },
    ]);
    convex.queries.set("summaries:listByJob", [
      {
        _id: "summary",
        index: 0,
        title: "Title",
        keywords: [],
        summary: "An English summary",
        reasoning: "Notes",
        url: "https://example.com/post",
        articleScores: { evidence: 6, logic: 7, objectivity: 6, novelty: 7, clarity: 5, impact: 8, overall: 6.2 },
      },
    ]);
    koreanRow({ title: "Issue", status: "done" });
    click(/Issue/);
    expect(screen.getByText("완료")).toBeVisible();
    expect(screen.getByRole("button", { name: "요약" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("An English summary")).toBeVisible();
    expect(screen.getByText("평가 근거")).toBeVisible();
    expect(screen.getByLabelText("항목별 점수 차트")).toHaveTextContent("객관성");
    expect(screen.getByText("종합")).toBeVisible();
    expect(screen.getByText("→ 아티클")).toBeVisible();
    expect(screen.getByPlaceholderText(/추가 질문/)).toBeVisible();
    click("제안");
    expect(screen.getByText("모두 적용")).toBeVisible();
    expect(screen.getByText("대기")).toBeVisible();
    click("모두 거절");
    expect(screen.getByRole("group", { name: "거절 이유" })).toBeVisible();
    click("중복");
    expect(convex.fn("suggestions:rejectAll")).toHaveBeenCalledExactlyOnceWith({ jobId: "j1", reason: "duplicate" });
    click("업데이트");
    expect(screen.getByText("적용됨")).toBeVisible();
    expect(screen.getByRole("link", { name: "Notes" })).toHaveAttribute("href", "https://www.notion.so/notes");
  });

  it("localizes paper links and their controls", async () => {
    convex.queries.set("jobs:getById", job({ type: "paper" }));
    convex.queries.set("summaries:listByJob", [
      { _id: "summary", index: 0, title: "Paper", keywords: [], summary: "Text" },
    ]);
    convex.queries.set("paperLinks:listByJob", [
      { _id: "l1", researchTitle: "Project", score: 0.7, status: "suggested" },
    ]);
    convex.queries.set("suggestions:listByJob", []);
    convex.fn("paperLinks:relatedPapers").mockResolvedValue([]);
    koreanRow({ title: "Study", status: "suggested", type: "paper" });
    click(/Study/);
    click("제안");
    expect(screen.getByText("관련 연구")).toBeVisible();
    expect(screen.getByRole("button", { name: "이 논문을 프로젝트에 연결" })).toBeVisible();
    expect(screen.getByText("관련 논문")).toBeVisible();
    expect(await screen.findByText("관련 논문이 없어요.")).toBeVisible();
    click("닫기");
    expect(convex.fn("paperLinks:setStatus")).toHaveBeenCalledExactlyOnceWith({ linkId: "l1", status: "rejected" });
    expect(screen.queryByRole("group", { name: "거절 이유" })).not.toBeInTheDocument();
  });

  it("leaves Notion out of a disconnected article", () => {
    convex.queries.set("jobs:getById", job({ type: "article" }));
    convex.queries.set("suggestions:listByJob", []);
    koreanRow({ title: "Article", status: "suggested", type: "article" });
    click(/Article/);
    click("제안");
    expect(screen.queryByText(/Notion/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "다시 시도" })).not.toBeInTheDocument();
  });
});

it("labels pending reasons as waiting and exposes the whole explanation", () => {
  const error = "Rate limited until 14:00 UTC";
  row({ error });
  expect(screen.getByTitle(error)).toHaveTextContent("Waiting · " + error);
});

it("keeps failure reasons separate from waiting", () => {
  row({ status: "error", error: "Nothing saved" });
  expect(screen.getByTitle("Nothing saved")).toHaveTextContent(/^Nothing saved$/);
});
