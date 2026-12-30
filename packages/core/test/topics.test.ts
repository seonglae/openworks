import { expect, it } from "vitest";
import {
  centre,
  cosine,
  fold,
  foldMean,
  keywordLabel,
  meanVector,
  merge,
  nearest,
  normalize,
  WARMUP,
} from "../src/index.ts";

const x = [1, 0];
const y = [0, 1];
const zero = [0, 0];

it("uses one direction per job and leaves missing or cancelling summaries directionless", () => {
  expect(meanVector([])).toEqual([]);
  expect(meanVector([x, [-1, 0]])).toEqual(zero);
  expect(cosine(meanVector([x, y]), [3, 3])).toBeCloseTo(1);
  expect(normalize(zero)).toEqual(zero);
  expect(cosine(x, zero)).toBe(0);
  expect(cosine(x, [-7, 0])).toBe(-1);
});

it("retains the length of the corpus mean and gradually removes the common direction", () => {
  const start = foldMean([], 0, x);
  const mean = foldMean(start, 1, y);
  expect(mean).toEqual([0.5, 0.5]);
  expect(centre(x, start, 0)).toEqual(x);
  expect(centre(x, x)).toEqual(x);
  expect(centre(x, mean, WARMUP)).toEqual(normalize([0.75, -0.25]));
  expect(cosine(centre(x, mean), centre(y, mean))).toBeCloseTo(-1);
  expect(cosine(centre(x, mean, 1), x)).toBeGreaterThan(0.99);
});

it("finds the closest topic, retaining the first on ties, and weights each member equally on merge", () => {
  const a = { id: "first", vec: x, count: 3 };
  const b = { id: "second", vec: y, count: 1 };
  expect(nearest([], y)).toBeUndefined();
  expect(nearest([a, b], [1, 1])?.centroid).toBe(a);
  expect(nearest([a, b], [0, 3])).toEqual({ centroid: b, similarity: 1 });
  expect(merge(a, b)).toEqual(normalize([3, 1]));
  expect(merge(b, a)).toEqual(fold(x, 3, y));
  expect(a.vec).toEqual(x);
});

it("gives each member one vote per keyword and breaks ties by first mention", () => {
  expect(keywordLabel([["  Trees ", "TREES", "oak"], [" Oak ", "trees"], ["OAK"]])).toBe("oak");
  expect(
    keywordLabel([
      ["  Trees ", "oak"],
      ["oak", "TREES"],
    ]),
  ).toBe("Trees");
  expect(keywordLabel([[], ["  "]])).toBe("Untitled");
});
