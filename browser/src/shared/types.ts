// Authors belongs to Paper and Dashboard stays above the sortable tabs.
// Both still have addresses of their own.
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
  "dashboard",
] as const;

export type Mode = (typeof MODE_KEYS)[number];
