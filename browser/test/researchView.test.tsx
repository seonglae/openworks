import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ResearchView } from "../src/views/ResearchView";

const convex = vi.hoisted(() => ({
  queries: new Map<string, unknown>(),
  findRelated: vi.fn(),
}));

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useQuery: (ref: never, args: unknown) => (args === "skip" ? undefined : convex.queries.get(getFunctionName(ref))),
    useMutation: () => vi.fn(),
    useAction: () => convex.findRelated,
  };
});

const project = { _id: "r1", slug: "clouds", title: "Cloud cover", kind: "own", phase: "ideation", keywords: ["rain"] };
const paper = { jobId: "p1", type: "paper", title: "Rainfall estimates", score: 0.8 };
const newsletter = { jobId: "n1", type: "newsletter", title: "Weekly forecast", score: 0.9 };
const plan = { itemId: "i1", title: "Check rain gauges", date: "2026-06-01", score: 0.12 };

beforeEach(() => {
  convex.queries.clear();
  convex.queries.set("research:listByKind", [project]);
});

describe("related work on a research project", () => {
  it("counts only the papers and articles shown above the score cutoff", async () => {
    convex.findRelated.mockResolvedValue({
      summaries: [
        paper,
        { jobId: "a1", type: "article", title: "Weather stations", score: 0.5 },
        { jobId: "p2", type: "paper", title: "Wind speed", score: 0.25 },
        newsletter,
      ],
      planItems: [],
    });
    render(<ResearchView focusSlug={project.slug} />);

    expect(await screen.findByText(paper.title)).toBeVisible();
    expect(screen.getByText("Weather stations")).toBeVisible();
    expect(screen.queryByText("Wind speed")).not.toBeInTheDocument();
    expect(screen.queryByText(newsletter.title)).not.toBeInTheDocument();
    expect(screen.getByText("related (2)")).toBeVisible();
  });

  it.each([{ ...paper, score: 0.25 }, newsletter])(
    "uses word matches when the only vector hit is a $type scoring $score",
    async (hit) => {
      convex.findRelated.mockResolvedValue({ summaries: [hit], planItems: [] });
      const article = { jobId: "a1", type: "article", title: "Weather stations", score: 0.12 };
      convex.queries.set("research:getRelatedJobs", [newsletter, article]);
      render(<ResearchView focusSlug={project.slug} />);

      expect(await screen.findByText(article.title)).toBeVisible();
      expect(screen.getByText("related (1)")).toBeVisible();
      expect(screen.queryByText(hit.title)).not.toBeInTheDocument();
      expect(screen.queryByText("No matches. Add keywords to find papers.")).not.toBeInTheDocument();
    },
  );

  it("waits for word matches before suggesting keywords", async () => {
    convex.findRelated.mockResolvedValue({
      summaries: [{ ...paper, score: 0.1 }],
      planItems: [{ ...plan, score: 0.6 }],
    });
    const { rerender } = render(<ResearchView focusSlug={project.slug} />);

    expect(await screen.findByText(plan.title)).toBeVisible();
    expect(screen.getByText("related (...)")).toBeVisible();
    expect(screen.queryByText("No matches. Add keywords to find papers.")).not.toBeInTheDocument();

    convex.queries.set("research:getRelatedJobs", []);
    rerender(<ResearchView focusSlug={project.slug} />);
    expect(screen.getByText("No matches. Add keywords to find papers.")).toBeVisible();
    expect(screen.getByText("related (0)")).toBeVisible();
  });

  it("keeps a plan item matched by words when papers use embeddings", async () => {
    convex.findRelated.mockResolvedValue({ summaries: [paper], planItems: [] });
    convex.queries.set("research:getRelatedPlanItems", [plan]);
    render(<ResearchView focusSlug={project.slug} />);

    expect(await screen.findByText(paper.title)).toBeVisible();
    expect(screen.getByText("related plan items (1)")).toBeVisible();
    expect(screen.getByText(plan.title)).toBeVisible();
  });

  it("filters weak plan embeddings when papers match by words", async () => {
    convex.findRelated.mockResolvedValue({ summaries: [], planItems: [plan] });
    convex.queries.set("research:getRelatedJobs", [{ ...paper, score: plan.score }]);
    render(<ResearchView focusSlug={project.slug} />);

    expect(await screen.findByText(paper.title)).toBeVisible();
    expect(screen.getByText("related plan items (0)")).toBeVisible();
    expect(screen.getByText("none")).toBeVisible();
    expect(screen.queryByText(plan.title)).not.toBeInTheDocument();
  });
});
