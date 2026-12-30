import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const sources = ["App", "Shared"].flatMap((dir) => {
  const path = `ios/Openworks/${dir}`;
  return readdirSync(path)
    .filter((name) => name.endsWith(".swift"))
    .map((name) => ({ name, text: readFileSync(`${path}/${name}`, "utf8") }));
});

it("keeps system error descriptions out of iPhone screens and notification state", () => {
  expect(
    sources.filter(({ text }) => /\.localized(Description|FailureReason)\b/.test(text)).map(({ name }) => name),
  ).toEqual([]);
});

it("keeps worker and server diagnostics out of iPhone messages", () => {
  expect(
    sources.filter(({ text }) => /\["(?:error|errorMessage|notionPushNote)"\]/.test(text)).map(({ name }) => name),
  ).toEqual([]);
});
