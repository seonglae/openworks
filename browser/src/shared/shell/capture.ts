import { CAPTURE_TYPES, type CaptureKind } from "@openworks/domain";
import type { Mode } from "../types";

export { guessKind, type CaptureKind } from "@openworks/domain";

const fields = {
  article: { label: "Article", placeholder: "Paste article URL or text..." },
  paper: { label: "Paper", placeholder: "Paste arXiv URL, DOI, or paper title..." },
  newsletter: { label: "Newsletter", placeholder: "Paste newsletter URL or content..." },
  insight: {
    label: "Insight",
    placeholder: "Paste a quote or insight. Leave a blank line between entries. You can also paste a screenshot.",
  },
};

export const CAPTURE_KINDS = CAPTURE_TYPES.map((key) => ({
  key,
  tab: key === "insight" ? ("insights" as const) : key,
  ...fields[key],
}));

export function captureKindFor(mode: Mode): CaptureKind {
  return CAPTURE_KINDS.find((kind) => kind.tab === mode)?.key ?? "article";
}
