import {
  Activity,
  Apple,
  BookOpen,
  Calendar,
  GitBranch,
  GitPullRequest,
  Languages,
  Layers,
  Newspaper,
  Quote,
  ScrollText,
  Workflow,
} from "lucide-react";
import type { Mode } from "./types";

// Kept out of App.tsx so that file exports only its component: a module that
// exports a non-component is not Fast Refreshable, and App.tsx holding these
// made every edit to the shell full-reload the page instead of hot-updating.
export const MODES: { key: Mode; label: string; icon: typeof Newspaper; placeholder: string }[] = [
  { key: "feed", label: "Feed", icon: Layers, placeholder: "" },
  { key: "newsletter", label: "Newsletter", icon: Newspaper, placeholder: "Paste newsletter URL or content..." },
  { key: "paper", label: "Paper", icon: BookOpen, placeholder: "Paste arXiv URL, DOI, or paper title..." },
  { key: "article", label: "Article", icon: ScrollText, placeholder: "Paste article URL or text..." },
  { key: "pr", label: "PRs", icon: GitPullRequest, placeholder: "" },
  { key: "plan", label: "Plans", icon: Calendar, placeholder: "" },
  { key: "research", label: "Research", icon: GitBranch, placeholder: "" },
  { key: "diet", label: "Diet", icon: Apple, placeholder: "" },
  { key: "vocab", label: "Vocab", icon: Languages, placeholder: "" },
  { key: "insights", label: "Insights", icon: Quote, placeholder: "" },
  { key: "workflows", label: "Workflows", icon: Workflow, placeholder: "" },
  { key: "usage", label: "Usage", icon: Activity, placeholder: "" },
];

// Which tab the shell must fall back to when the enabled set no longer holds
// the current one, or null to stay put. Fixed destinations like Dashboard
// and subviews like Authors have no switch in Settings.
export function fallbackMode(mode: Mode, visible: readonly { key: Mode }[]): Mode | null {
  if (!MODES.some((m) => m.key === mode)) return null;
  if (visible.some((m) => m.key === mode)) return null;
  return visible.length > 0 ? visible[0].key : null;
}
