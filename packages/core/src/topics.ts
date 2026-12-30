// A merge changes every item under a heading, so it needs much stronger
// agreement than placing a single new item. Both cutoffs use centred vectors.
export const JOIN_SIMILARITY = 0.14;
export const MERGE_SIMILARITY = 0.62;
export const WARMUP = 20;

export type Centroid = { id: string; count: number; vec: number[] };

export function dot(a: number[], b: number[]) {
  return a.reduce((sum, value, i) => sum + value * b[i], 0);
}

export function normalize(vector: number[]) {
  const length = Math.sqrt(dot(vector, vector));
  return vector.map((value) => (length ? value / length : 0));
}

export function cosine(a: number[], b: number[]) {
  if (a.length !== b.length) return 0;
  const scale = Math.sqrt(dot(a, a) * dot(b, b));
  return scale ? dot(a, b) / scale : 0;
}

export function meanVector(vectors: number[][]) {
  if (!vectors.length) return [];
  const sum = vectors[0].map((_, i) => vectors.reduce((total, vector) => total + vector[i], 0));
  return normalize(sum);
}

// The corpus mean keeps its magnitude. A unit vector here would subtract
// too much even after the space has seen many different subjects.
export function foldMean(mean: number[], count: number, next: number[]) {
  if (!count) return next.slice();
  return next.map((value, i) => mean[i] + (value - mean[i]) / (count + 1));
}

// Embeddings share a strong direction even across unrelated subjects.
// Subtract it gradually so the first few items still have a direction.
export function centre(vector: number[], mean: number[], seen = Infinity) {
  if (!mean.length || seen <= 0) return normalize(vector);
  const weight = 1 / (1 + WARMUP / seen);
  const residual = vector.map((value, i) => value - weight * mean[i]);
  return normalize(residual.some(Boolean) ? residual : vector);
}

export function nearest<T extends Centroid>(topics: T[], vector: number[]) {
  let best: { centroid: T; similarity: number } | undefined;
  for (const centroid of topics) {
    const similarity = cosine(vector, centroid.vec);
    if (!best || best.similarity < similarity) best = { centroid, similarity };
  }
  return best;
}

function combined(a: number[], n: number, b: number[], m: number) {
  return normalize(a.map((value, i) => n * value + m * b[i]));
}

export function fold(vec: number[], count: number, next: number[]) {
  return combined(vec, count, next, 1);
}

export function merge(a: Centroid, b: Centroid) {
  return combined(a.vec, a.count, b.vec, b.count);
}

export function keywordLabel(groups: string[][]) {
  const votes = new Map<string, { text: string; count: number }>();
  for (const group of groups) {
    const used = new Set<string>();
    for (const raw of group) {
      const text = raw.trim();
      const key = text.toLowerCase();
      if (!key || used.has(key)) continue;
      used.add(key);
      const vote = votes.get(key);
      if (vote) vote.count++;
      else votes.set(key, { text, count: 1 });
    }
  }
  // Map order preserves the first spelling and the primary keyword on a tie.
  let best = { text: "Untitled", count: 0 };
  for (const vote of votes.values()) if (vote.count > best.count) best = vote;
  return best.text;
}
