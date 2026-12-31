import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

it("keeps successive groups and the Settings test separate in the notification tray", () => {
  const showNotification = vi.fn();
  const addEventListener = vi.fn();
  runInNewContext(readFileSync(resolve(__dirname, "../public/sw.js"), "utf8"), {
    crypto,
    self: { addEventListener, registration: { showNotification } },
  });
  const push = addEventListener.mock.calls.find(([event]) => event === "push")![1];
  const deliver = (title: string, url = "/") => {
    push({ data: { json: () => ({ title, url }) }, waitUntil: vi.fn() });
    const options = showNotification.mock.lastCall![1];
    expect(options.data.url).toBe(url);
    return options.tag;
  };

  const first = deliver("2 suggestions ready");
  const test = deliver("Openworks");
  const second = deliver("2 suggestions ready");
  expect(new Set([first, test, second]).size).toBe(3);
  const item = "/?item=one&step=suggestion";
  expect(deliver("1 suggestion to review", item)).toBe(item);
});
