import { expect, it } from "vitest";
import { api } from "../../convex/_generated/api";
import { usePaginatedQuery as page, useQuery as query } from "../demo/convex-stub";

it("uses the displayed demo papers for agent counts, score ranges and date selections", () => {
  const args = { type: "paper", providers: ["claude"] };
  const { results } = page(api.jobs.list, args);
  expect(results.length).toBeGreaterThanOrEqual(3);
  const tally = query(api.flow.counts, { kind: "paper", providers: args.providers });
  expect(tally.total).toBe(results.length);
  expect(tally.providers.claude).toBe(results.length);
  expect(tally.providers.codex).toBeGreaterThan(0);
  const scores = query(api.summaries.scoreStats, args).paper;
  expect(scores.count).toBe(results.length);
  const band = query(api.jobs.listByScore, { ...args, minScore: scores.max });
  expect(band).toEqual([results[0]]);
  const dates = query(api.jobs.jobDateStats, args).published;
  const last = dates.at(-1);
  const rows = query(api.jobs.listByDate, { ...args, basis: "published", dateKey: last.date });
  expect(rows).toHaveLength(last.count);
  const letters = query(api.jobs.newsletterStats, args);
  expect(letters.count).toBe(page(api.jobs.list, { ...args, type: "newsletter" }).results.length);
});
