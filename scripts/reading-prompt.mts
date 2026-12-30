import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const brief = "at most 90 characters in Korean or 180 in a Latin script";
export const citationFormat = "Authors, Venue Year. Title";

// End with the writing rule even when an example in the task uses other punctuation.
export function writingPrompt(task: string) {
  return (
    task +
    "\n\nIn prose for the reader, never use an em dash or an en dash. Use commas, parentheses or separate sentences. Preserve literal quotes, code, formulas and page context. Write Korean ranges like 30~40%."
  );
}

// An article can be longer than the prompt limit. Keep the whole source
// available to the CLI, including the ending and any links collected there.
export function readingFile(
  type: "newsletter" | "article",
  job: { _id: string; content?: string; emailId?: string },
  dir = "./tmp",
) {
  if (!job.content?.trim()) return;
  const path = join(dir, `${type}-${job._id}.${type === "newsletter" ? "md" : "txt"}`);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path, job.content, "utf8");
    return path;
  } catch (error) {
    // Only a mailbox job has another copy of the same input.
    if (type !== "newsletter" || !job.emailId) throw error;
    console.warn(`[worker] cannot save ${path}, falling back to the mailbox`, error);
  }
}

export function newsletterSource(job: { url?: string; emailId?: string }, file?: string, screenshot?: string) {
  if (file) return `Read the entire newsletter in ${file}. Do not fetch it again from Gmail.`;
  if (screenshot) return `${screenshot} Identify all visible story titles and links. Do not consult Gmail.`;
  if (job.url && !job.emailId) return `Read the newsletter at ${job.url} and identify all its stories.`;
  return `Fetch the newsletter content with gws gmail users messages get using format=full${job.emailId ? " and message ID " + job.emailId : ""}.`;
}

export function readStory(type: "newsletter" | "article", paste?: string, url?: string) {
  if (paste) {
    const page = url
      ? `Use ${url}`
      : "Use WebSearch with the title and a distinctive sentence to locate the source page";
    return `Base all claims only on the pasted article in ${paste}. Read the entire file. Do not open a browser app or consult other jobs. ${page} only for pictures and the original URL. If no page matches, omit figures and leave url empty.`;
  }
  const target = type === "newsletter" ? "the original article behind every story" : "the original article";
  return [
    `Read ${target} in full with WebFetch. Use blurbs and screenshots to identify it.`,
    "For a missing, broken or mismatched link, use WebSearch on the title. Verify the canonical page after redirects and remove tracking parameters.",
    "If WebFetch fails, try Playwright. If you still cannot read the original, explain that in the summary and use only the supplied evidence. Omit unsupported claims, pictures and insights.",
  ].join(" ");
}

export function storyFields(language: string) {
  return [
    "Save these fields separately from the summary text. Set url to the verified original page or an empty string if none matches.",
    `Optional figures array of up to two {url, caption} objects. Inspect the original HTML and resolve real image paths to absolute URLs. Never guess an address. Prefer informative charts, diagrams, screenshots and photos of the subject. Omit logos, portraits, stock photos and title banners. Write one sentence in ${language} per caption about what to notice.`,
    `Optional insight string of one or two sentences in ${language}, up to 120 Korean characters or 240 in a Latin script. Explain what is surprising and why it matters. Give a supporting number or name. Omit insight if there is no such finding.`,
  ];
}
