import { expect, it, vi } from "vitest";
import { readOutlookEvents } from "../scripts/outlook.mts";

it("reports the first error when no Outlook calendar could be read", async () => {
  const fetchView = vi
    .fn()
    .mockRejectedValueOnce(new Error("Sign in again"))
    .mockRejectedValueOnce(new Error("Timeout"));
  const log = vi.fn();

  await expect(readOutlookEvents([null, "team"], fetchView, log)).rejects.toThrow(
    "Outlook could not be read: Sign in again",
  );
  expect(log.mock.calls).toEqual([
    [null, "Sign in again"],
    ["team", "Timeout"],
  ]);
});

it("rejects a calendar response without an event list", async () => {
  await expect(readOutlookEvents([null], async () => "{}", vi.fn())).rejects.toThrow("Outlook could not be read");
});

it("accepts an empty day when one calendar was read and another failed", async () => {
  const fetchView = vi.fn().mockResolvedValueOnce('{"value":[]}').mockRejectedValueOnce(new Error("Timeout"));
  await expect(readOutlookEvents([null, "team"], fetchView, vi.fn())).resolves.toEqual([]);
});

it("keeps events from the other calendars once each after a failed read", async () => {
  const fetchView = vi
    .fn()
    .mockRejectedValueOnce(new Error("Timeout"))
    .mockResolvedValueOnce('{"value":[{"id":"meeting"}]}')
    .mockResolvedValueOnce('{"value":[{"id":"meeting"},{"id":"lunch"}]}');
  const log = vi.fn();
  await expect(readOutlookEvents(["work", "team", "shared"], fetchView, log)).resolves.toEqual([
    { id: "meeting" },
    { id: "lunch" },
  ]);
  expect(log).toHaveBeenCalledExactlyOnceWith("work", "Timeout");
});
