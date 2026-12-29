export const CAPTURE_TYPES = ["article", "paper", "newsletter", "insight"] as const;
export type CaptureKind = (typeof CAPTURE_TYPES)[number];

const PAPER_HOST =
  /^https?:\/\/(?:www\.)?(?:arxiv\.org|doi\.org|openreview\.net|aclanthology\.org|proceedings\.mlr\.press|proceedings\.neurips\.cc)\//i;

export function guessKind<K extends CaptureKind>(text: string, fallback: K): K | "paper" {
  return PAPER_HOST.test(text.trim()) ? "paper" : fallback;
}

// Commas inside a path or query belong to the URL unless another link follows.
export function captureUrls(input: string): string[] | null {
  const text = input.trim();
  if (!/^https?:\/\//i.test(text)) return null;
  const parts = text.split(/,\s*(?=https?:\/\/)|\s+/i).filter(Boolean);
  return parts.every((part) => /^https?:\/\//i.test(part)) ? parts : null;
}
