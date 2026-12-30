import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ScoreDistribution, parseScoreBand, JobTotal } from "../src/views/JobsView";
import { UiLanguageContext } from "../src/shared/useUiText";

vi.mock("convex/react", () => ({
  useQuery: () => ({
    article: { count: 5, min: 5, max: 9, sum: 36, buckets: { "5.0": 1, "7.0": 2, "8.0": 1, "9.0": 1 } },
    paper: { count: 2, min: 6, max: 8, sum: 14, buckets: { "6.0": 1, "8.0": 1 } },
  }),
  useAction: vi.fn(),
  useMutation: vi.fn(),
}));

function plot(selected: string | null = null) {
  const onSelect = vi.fn();
  render(<ScoreDistribution kind="article" archived selected={selected} onSelect={onSelect} />);
  const svg = screen.getByLabelText("score distribution");
  // The score axis spans 4.5 to 9.5. Its left edge is 50 pixels into the page.
  vi.spyOn(svg, "getBoundingClientRect").mockReturnValue(new DOMRect(50, 0, 500, 90));
  svg.setPointerCapture = vi.fn();
  return { svg, onSelect };
}

describe("picking scores", () => {
  it("keeps a threshold on a tap, even with a little movement", () => {
    const { svg, onSelect } = plot();
    fireEvent.pointerDown(svg, { clientX: 334, pointerId: 2 });
    fireEvent.pointerUp(svg, { clientX: 336, pointerId: 2 });
    expect(onSelect).toHaveBeenCalledWith("7.3");
  });

  it.each([
    [250, 400],
    [400, 250],
  ])("shades the range from %i to %i and commits it on release", (start, end) => {
    const { svg, onSelect } = plot();
    fireEvent.pointerDown(svg, { clientX: start, pointerId: 1 });
    fireEvent.pointerMove(svg, { clientX: end, pointerId: 1 });
    expect(svg.querySelector("[clip-path]")).toBeTruthy();
    expect(screen.getByText(/6.5 to 8.0/)).toBeVisible();
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.pointerUp(svg, { clientX: end, pointerId: 1 });
    expect(onSelect).toHaveBeenCalledWith("6.5-8");
  });

  it("uses the release position outside the chart and ignores a cancelled gesture", () => {
    const { svg, onSelect } = plot("7.1");
    fireEvent.pointerDown(svg, { clientX: 180, pointerId: 1 });
    fireEvent.pointerCancel(svg, { pointerId: 1 });
    fireEvent.pointerUp(svg, { clientX: 300, pointerId: 1 });
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /7.1 and up/ }));
    expect(onSelect).toHaveBeenCalledWith(null);
    fireEvent.pointerDown(svg, { clientX: 200, pointerId: 2 });
    fireEvent.pointerUp(svg, { clientX: 800, pointerId: 2 });
    expect(onSelect).toHaveBeenLastCalledWith("6-9.5");
  });

  it("reads only valid thresholds and ordered ranges from links", () => {
    expect(parseScoreBand("6.9")).toEqual({ min: 6.9 });
    expect(parseScoreBand("6.2-10")).toEqual({ min: 6.2, max: 10 });
    for (const value of [null, "", "high", "5-", "6-1", "11", "7-12", "5-6-7"])
      expect(parseScoreBand(value)).toBeNull();
  });
});

it("distinguishes a pending count from zero and labels the archive in the display language", () => {
  const view = render(<JobTotal archived={false} />);
  expect(screen.queryByTestId("jobs.total")).toBeNull();
  view.rerender(<JobTotal archived={false} total={0} />);
  expect(screen.getByTestId("jobs.total")).toHaveTextContent("Total · 0");
  view.rerender(
    <UiLanguageContext.Provider value="ko">
      <JobTotal archived total={2300} />
    </UiLanguageContext.Provider>,
  );
  expect(screen.getByTestId("jobs.total")).toHaveTextContent("보관함 · 2,300");
});
