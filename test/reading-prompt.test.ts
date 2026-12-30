import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  newsletterSource,
  readingFile,
  readingPrompt,
  readStory,
  storyFields,
  writingPrompt,
  brief,
  citationFormat,
} from "../scripts/reading-prompt.mts";

it.each(["article", "paper", "newsletter"])("keeps shared text separate from the linked %s in the prompt", (type) => {
  const dir = mkdtempSync(join(tmpdir(), "reading-"));
  try {
    const job = { _id: "entry", type, url: "https://example.org/read" };
    const task = `Read ${job.url} in full.`;
    const shareCaption = "An excerpt. ".repeat(4000) + "\nLast line.";
    const prompt = readingPrompt({ ...job, shareCaption }, task, dir);
    expect(prompt).toContain("1 reference-only");
    expect(prompt).toContain(task);
    const path = join(dir, "caption-entry.txt");
    expect(prompt).toContain(path);
    expect(readFileSync(path, "utf8")).toBe(shareCaption);
    expect(prompt).not.toContain(shareCaption);
    expect(prompt).toMatch(/cannot read.*caption/i);
    expect(readingPrompt(job, task, dir)).not.toContain(path);
    const extracted = readingPrompt({ ...job, shareCaption, content: "Full source" }, task, dir);
    expect(extracted).toContain("0 reference-only");
    expect(extracted).toContain(path);
    expect(readFileSync(path, "utf8")).toBe(shareCaption);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("locates each story in a link, a screenshot or a saved newsletter before reading its original", () => {
  expect(newsletterSource({ url: "https://issue.test" })).toContain("https://issue.test");
  expect(newsletterSource({ url: "https://mail.test", emailId: "id" })).toMatch(/gmail/i);
  expect(newsletterSource({}, "sample.md")).toContain("sample.md");
  expect(newsletterSource({}, undefined, "read sample.png")).toContain("read sample.png");
  for (const kind of ["newsletter", "article"] as const) {
    const prompt = readStory(kind);
    expect(prompt).toMatch(/original.*in full/);
    expect(prompt).toContain("WebSearch");
    expect(prompt).toMatch(/cannot.*summary/);
    if (kind === "newsletter") expect(prompt).toContain("every story");
  }
});

it("uses the entire paste as the sole source of claims, even when a page is known", () => {
  for (const url of ["https://source.test", ""]) {
    const prompt = readStory("article", "article.txt", url);
    expect(prompt).toMatch(/only.*article.txt/);
    expect(prompt).toContain(url || "WebSearch");
    expect(prompt).toMatch(/only for pictures/);
    expect(prompt).not.toMatch(/WebFetch|cannot.*summary/);
  }
});

it("requests verified pictures, a supported takeaway and short lines in the selected language", () => {
  const fields = storyFields("Japanese").join("\n");
  expect(fields).toMatch(/figures.*two.*url.*caption/);
  expect(fields).toMatch(/HTML.*absolute/);
  expect(fields).toContain("Japanese");
  expect(fields).toMatch(/insight.*120.*240/);
  expect(fields).toContain("number or name");
  expect(brief).toMatch(/90.*180/);
  expect(citationFormat).toBe("Authors, Venue Year. Title");
  expect(writingPrompt("Instructions")).toMatch(/^Instructions\n+.*em dash.*en dash.*30~40%\.$/);
});

it("saves an entire long article and retains a short pasted newsletter", () => {
  const dir = mkdtempSync(join(tmpdir(), "reading-"));
  try {
    const content = "a".repeat(40_000) + " final paragraph";
    const job = { _id: "entry", content };
    const path = readingFile("article", job, dir)!;
    expect(readFileSync(path, "utf8")).toBe(content);
    expect(readFileSync(readingFile("newsletter", { ...job, content: "Short issue" }, dir)!, "utf8")).toBe(
      "Short issue",
    );
    expect(readingFile("article", { ...job, content: "  " }, dir)).toBeUndefined();
    expect(() => readingFile("article", job, path)).toThrow();
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const message = { ...job, emailId: "msg1" };
      const fallback = readingFile("newsletter", message, path);
      expect(fallback).toBeUndefined();
      expect(newsletterSource(message, fallback)).toContain("msg1");
    } finally {
      warning.mockRestore();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
