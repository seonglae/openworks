import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { MODES } from "../src/shared/modes";
import { UiLanguageContext } from "../src/shared/useUiText";
import { DashboardView } from "../src/views/DashboardView";
import { PRView } from "../src/views/PRView";
import { usePRData } from "../src/views/usePRData";

const convex = vi.hoisted(() => ({
  summary: undefined as unknown,
  list: vi.fn(),
  details: vi.fn(),
  checks: vi.fn(),
}));

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  const actions = new Map([
    ["github:listOpenPRs", convex.list],
    ["github:listPRDetails", convex.details],
    ["github:getChecks", convex.checks],
  ]);
  return {
    useQuery: (ref: never) => (getFunctionName(ref) === "dashboard:summary" ? convex.summary : undefined),
    useAction: (ref: never) => actions.get(getFunctionName(ref)),
    useMutation: () => vi.fn(),
  };
});

const day = 86_400_000;
const now = Date.now();
const go = vi.fn();
const item = (repo: string, id: number) => ({
  repo,
  id,
  number: id,
  title: `Change ${id}`,
  updatedAt: new Date(now).toISOString(),
  checksState: "loading",
  mergeable: null,
  labels: [],
});
const stat = (label: string) => screen.getByText(label, { selector: "dt" }).nextElementSibling;

function muteRequestErrors() {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => {
    log.mockRestore();
  });
}

function View({ tab = "dashboard", lang = "en" }: { tab?: "pr" | "dashboard"; lang?: "en" | "ko" }) {
  const data = usePRData();
  if (tab === "pr") return <PRView prData={data} />;
  return (
    <UiLanguageContext.Provider value={lang}>
      <DashboardView
        prData={data}
        modes={MODES.filter((m) => m.key !== "article")}
        hrefFor={(mode) => `?tab=${mode}`}
        onGo={go}
      />
    </UiLanguageContext.Provider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  convex.list.mockResolvedValue({});
  convex.details.mockResolvedValue([]);
  convex.checks.mockResolvedValue({ checksState: "success", checksTotal: 2, checksPass: 2 });
  convex.summary = {
    productivity: {
      newsletter: { thisWeek: 2, lastWeek: 6, lastAt: now, capped: true },
      article: { thisWeek: 0, lastWeek: 0, lastAt: now - 22 * day },
      insightsAwaiting: 1000,
      insightsCapped: true,
    },
    research: {
      total: 4,
      phases: [
        { key: "own:writing", label: "paper writing", count: 3 },
        { key: "review:final", label: "final score", count: 1 },
      ],
      recent: [{ slug: "lighting", title: "Light sources", label: "paper writing", at: now - day }],
      papers: { thisWeek: 0, lastWeek: 0, lastAt: null },
    },
  };
});

describe("Dashboard", () => {
  it("groups summaries, insights, research and pull requests into three cards and only links visible tabs", async () => {
    render(<View />);
    expect(await screen.findByText("Open PRs")).toBeVisible();
    expect(screen.getAllByRole("region").map((r) => r.getAttribute("aria-label"))).toEqual([
      "Productivity",
      "Research",
      "Pull requests",
    ]);
    expect(stat("Newsletter")).toHaveTextContent("2");
    expect(stat("Article")).toHaveTextContent("0");
    expect(stat("Insights awaiting placement")).toHaveTextContent("1000+");
    expect(screen.getByText("Last 7 days · week before 6")).toBeVisible();
    expect(screen.getByText("Partial counts")).toBeVisible();
    expect(screen.getByText(/^Last intake/)).toHaveTextContent(
      new Date(now - 22 * day).toLocaleDateString("en", { dateStyle: "medium" }),
    );
    expect(stat("Open PRs")).toHaveTextContent("0");
    expect(stat("Conflicts")).toHaveTextContent("0");

    const research = within(screen.getByRole("region", { name: "Research" }));
    expect(stat("Projects")).toHaveTextContent("4");
    expect(stat("Paper")).toHaveTextContent("0");
    expect(research.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["paper writing 3", "final score 1"]);
    expect(research.getByRole("link")).toHaveTextContent("paper writing · 1 day ago");
    expect(screen.queryByRole("link", { name: "Article" })).toBeNull();
    expect(screen.getByRole("link", { name: "Newsletter" })).toHaveAttribute("href", "?tab=newsletter");
    fireEvent.click(screen.getByRole("link", { name: "Insights" }));
    expect(go).toHaveBeenCalledWith("insights", undefined);
  });

  it("uses the display language and leaves summary counts blank while loading", async () => {
    convex.summary = undefined;
    render(<View lang="ko" />);
    expect(screen.getByRole("heading", { name: "대시보드" })).toBeVisible();
    expect(screen.getByRole("region", { name: "연구" }).querySelector('[aria-busy="true"]')).toBeTruthy();
    expect(screen.getByRole("region", { name: "생산성" })).not.toHaveTextContent("0");
    expect(await screen.findByText("열린 PR")).toBeVisible();
  });

  it("loads checks across repositories and shares them with the PR tab", async () => {
    convex.list.mockResolvedValue({
      "team/a": [item("team/a", 1), item("team/a", 2)],
      "team/b": [item("team/b", 3)],
    });
    convex.details.mockResolvedValue([
      { repo: "team/a", number: 1, mergeable: true },
      { repo: "team/a", number: 2, mergeable: false },
      { repo: "team/b", number: 3, mergeable: true },
    ]);
    convex.checks.mockImplementation(async ({ number }: { number: number }) => ({
      checksState: number === 2 ? "success" : "failure",
      checksPass: 1,
      checksTotal: 2,
    }));
    const { rerender } = render(<View />);
    await waitFor(() => expect(stat("Failing checks")).toHaveTextContent("2"));
    expect(stat("Open PRs")).toHaveTextContent("3");
    expect(stat("Conflicts")).toHaveTextContent("1");
    expect(convex.checks).toHaveBeenCalledWith({ repo: "team/b", number: 3 });
    rerender(<View tab="pr" />);
    expect(screen.getByText("2 failed")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /team\/a/ }));
    expect(screen.getByText(/Change 1/)).toBeVisible();
    rerender(<View />);
    expect(convex.checks).toHaveBeenCalledTimes(3);
    expect(convex.list).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])("waits for checks when details are missing and then uses mergeable=%s", async (mergeable) => {
    const queue = [item("team/a", 1)];
    convex.list.mockResolvedValue({ "team/a": queue });
    let finish!: (value: unknown) => void;
    convex.checks.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    render(<View />);
    await waitFor(() => expect(convex.checks).toHaveBeenCalledOnce());
    expect(stat("Failing checks")).toHaveTextContent("…");
    expect(stat("Conflicts")).toHaveTextContent("…");
    await act(async () => {
      finish({ checksState: "failure", mergeable });
    });
    expect(stat("Failing checks")).toHaveTextContent("1");
    expect(stat("Conflicts")).toHaveTextContent(mergeable ? "0" : "1");
  });

  it("does not report zero conflicts while some pull requests still lack a merge result", async () => {
    convex.list.mockResolvedValue({ "team/a": [item("team/a", 1), item("team/a", 2)] });
    convex.details.mockResolvedValue([{ repo: "team/a", number: 1, mergeable: true }]);
    convex.checks.mockResolvedValue({ checksState: "none", mergeable: true, mergeableState: "unknown" });
    render(<View />);
    await waitFor(() => expect(stat("Failing checks")).toHaveTextContent("0"));
    expect(stat("Conflicts")).toHaveTextContent("…");
  });

  it("stops starting checks after leaving Dashboard and resumes only the missing ones", async () => {
    const queue = Array.from({ length: 12 }, (_, i) => item("team/a", i + 1));
    convex.list.mockResolvedValue({ "team/a": queue });
    let finish!: () => void;
    const wait = new Promise<void>((resolve) => {
      finish = resolve;
    });
    convex.details.mockImplementation(() => wait.then(() => []));
    convex.checks.mockImplementation(() => wait.then(() => ({ checksState: "failure" })));
    const { rerender } = render(<View />);
    await waitFor(() => expect(convex.checks).toHaveBeenCalled());
    const inFlight = convex.checks.mock.calls.length;
    expect(inFlight).toBeLessThan(queue.length);
    rerender(<View tab="pr" />);
    await act(async () => {
      finish();
    });
    expect(convex.checks).toHaveBeenCalledTimes(inFlight);
    rerender(<View />);
    await waitFor(() => expect(stat("Failing checks")).toHaveTextContent("12"));
    expect(convex.checks).toHaveBeenCalledTimes(queue.length);
  });

  it("keeps the other cards usable on a GitHub error and retries a failed list or check", async () => {
    muteRequestErrors();
    convex.list.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ "team/a": [item("team/a", 1)] });
    convex.checks.mockRejectedValueOnce(new Error("no checks"));
    render(<View />);
    expect(await screen.findByRole("alert")).toHaveTextContent("GitHub settings");
    expect(screen.queryByText("Open PRs")).toBeNull();
    expect(stat("Projects")).toHaveTextContent("4");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(stat("Failing checks")).toHaveTextContent("…");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(stat("Failing checks")).toHaveTextContent("0"));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(convex.list).toHaveBeenCalledTimes(3);
  });

  it("ignores late details from an old queue after a failed refresh", async () => {
    muteRequestErrors();
    let failDetails!: (reason: Error) => void;
    convex.details.mockReturnValueOnce(
      new Promise((_, reject) => {
        failDetails = reject;
      }),
    );
    convex.list.mockResolvedValueOnce({ "team/a": [item("team/a", 1)] }).mockRejectedValueOnce(new Error("offline"));
    convex.checks.mockRejectedValueOnce(new Error("no checks"));
    render(<View />);
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByText("Open PRs")).toBeNull());
    await act(async () => {
      failDetails(new Error("late response"));
    });
    expect(screen.queryByText("Open PRs")).toBeNull();
    expect(screen.getByRole("alert")).toBeVisible();
  });

  it("hides a stale queue on a refused search and lets the PR tab retry", async () => {
    muteRequestErrors();
    localStorage.setItem("cache:github:openPRs", JSON.stringify({ "team/a": [item("team/a", 1)] }));
    convex.list.mockRejectedValueOnce(new Error("GitHub request failed (HTTP 401)"));
    render(<View tab="pr" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("GitHub settings");
    expect(screen.queryByText(/open across/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("0 open across 0 repos")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the list visible when details fail and shares the retry with the PR tab", async () => {
    muteRequestErrors();
    convex.list.mockResolvedValue({ "team/a": [item("team/a", 1)] });
    convex.details.mockRejectedValueOnce(new Error("GitHub request failed (HTTP 403)"));
    convex.details.mockResolvedValue([{ repo: "team/a", number: 1, mergeable: false }]);
    const { rerender } = render(<View />);
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(stat("Open PRs")).toHaveTextContent("1");
    expect(stat("Conflicts")).toHaveTextContent("…");
    rerender(<View tab="pr" />);
    expect(screen.getByText("1 open across 1 repos")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("1 conflict")).toBeVisible();
    rerender(<View />);
    expect(stat("Conflicts")).toHaveTextContent("1");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("flags only the missing details and keeps updates available for a different repository", async () => {
    convex.list.mockResolvedValue({
      "team/a": [item("team/a", 1)],
      "team/b": [item("team/b", 2)],
    });
    const behind = { repo: "team/b", number: 2, mergeable: true, behindBy: 1, branch: "topic", additions: 14 };
    convex.details
      .mockResolvedValueOnce([
        { repo: "team/a", number: 1, mergeable: null, behindBy: 0, detailsUnavailable: true },
        behind,
      ])
      .mockResolvedValue([{ repo: "team/a", number: 1, mergeable: false }, behind]);
    const { rerender } = render(<View />);
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(stat("Open PRs")).toHaveTextContent("2");
    await waitFor(() => expect(stat("Failing checks")).toHaveTextContent("0"));
    expect(stat("Conflicts")).toHaveTextContent("…");
    rerender(<View tab="pr" />);
    fireEvent.click(screen.getByRole("button", { name: /team\/b/ }));
    expect(screen.getByText("topic")).toBeVisible();
    expect(screen.getByText("+14")).toBeVisible();
    expect(screen.getByRole("button", { name: "update" })).toBeEnabled();
    expect(screen.queryByText("Details unavailable")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /team\/a/ }));
    expect(screen.getByText("Details unavailable")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("1 conflict")).toBeVisible();
    expect(screen.queryByText("Details unavailable")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the open and conflict counts when GitHub refuses checks", async () => {
    convex.list.mockResolvedValue({ "team/a": [item("team/a", 1), item("team/a", 2)] });
    convex.details.mockResolvedValue([
      { repo: "team/a", number: 1, mergeable: false },
      { repo: "team/a", number: 2, mergeable: true },
    ]);
    convex.checks.mockResolvedValueOnce({ checksState: "unavailable", checksPass: 0, checksTotal: 0 });
    const { rerender } = render(<View />);
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(stat("Open PRs")).toHaveTextContent("2");
    expect(stat("Conflicts")).toHaveTextContent("1");
    expect(stat("Failing checks")).toHaveTextContent("…");
    rerender(<View tab="pr" />);
    fireEvent.click(screen.getByRole("button", { name: /team\/a/ }));
    expect(screen.getByText("Checks unavailable")).toBeVisible();
    expect(screen.getByText("2/2")).toBeVisible();
    expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
  });
});
