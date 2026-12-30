import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const workflow = readFileSync(".github/workflows/ios.yml", "utf8");
const tours = readFileSync("ios/Openworks/UITests/ScreenTourTests.swift", "utf8");

it("offers the demo tours by their XCTest names only on request", () => {
  const choices = Array.from(workflow.matchAll(/^ + - (test\w+)$/gm), (m) => m[1]);
  const methods = Array.from(tours.matchAll(/func (test\w+)\(\)/g), (m) => m[1]);
  expect(choices.sort()).toEqual(methods.sort());
  expect(workflow).toContain("default: none");
  expect(workflow).toContain("if: github.event_name == 'workflow_dispatch' && inputs.tour != 'none'");
  expect(workflow).toContain('-only-testing:"OpenworksUITests/ScreenTourTests/$TOUR"');
});

it("exports screenshots even when a later step in the tour fails", () => {
  expect(workflow).toMatch(/if: always\(\)[^\n]*\n +run: \|\n +xcrun xcresulttool export attachments/);
  expect(workflow).toMatch(/actions\/upload-artifact@\w+\s+if: always\(\)[\s\S]+name: screens/);
});
