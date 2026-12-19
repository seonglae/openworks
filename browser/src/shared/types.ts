// Every tab a `?tab=` deep link may name. MODES (the nav bar) is a subset:
// `authors` has no slot of its own and opens under the Paper tab's subnav.
export const MODE_KEYS = [
  "feed",
  "newsletter",
  "paper",
  "article",
  "pr",
  "plan",
  "research",
  "diet",
  "vocab",
  "insights",
  "workflows",
  "usage",
  "authors",
] as const;

export type Mode = (typeof MODE_KEYS)[number];
