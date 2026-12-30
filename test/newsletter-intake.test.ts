import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NewsletterCursor, ProviderName } from "@openworks/domain";
import { createMailbox } from "../scripts/mailbox.mts";
import type { RunActorOpts } from "../scripts/actor.mts";

const sender = "editor@example.org";
const other = "weekly@example.net";
const tenMinutes = 600_000;
const issue = (id: string, time = 2000, from = "Daily <Editor@example.org>", subject = "Daily notes") => ({
  id,
  internalDate: String(time),
  labelIds: ["UNREAD"],
  snippet: "A\u200b study of \tclouds",
  payload: {
    headers: [
      { name: "FROM", value: from },
      { name: "subject", value: subject },
    ],
  },
});

function setup(pages: ReturnType<typeof issue>[][] = [[issue("a")]]) {
  const settings: { newsletterIntake?: NewsletterCursor[] } = { newsletterIntake: [{ sender, since: 1234 }] };
  const events: string[] = [];
  const searches: Record<string, unknown>[] = [];
  const convex = vi.fn(async (fn: string, args?: Record<string, unknown>) => {
    if (fn === "settings:get") return structuredClone(settings);
    if (fn === "jobs:create") {
      events.push("queue " + args!.emailId);
      return "job";
    }
    if (fn !== "settings:advanceNewsletterIntake") throw new Error(fn);
    events.push((args!.defer ? "defer " : "advance ") + args!.id);
    const cursor = settings.newsletterIntake!.find((c) => c.sender === args!.sender)!;
    if (args!.defer) cursor.retry = { id: String(args!.id), until: Date.now() + 3600000 };
    else Object.assign(cursor, { since: args!.since, lastId: args!.id, retry: undefined });
  });
  const gws = vi.fn(async (args: string[]) => {
    expect(args.slice(0, 3)).toEqual(["gmail", "users", "messages"]);
    const params = JSON.parse(args[args.indexOf("--params") + 1]);
    if (args[3] === "list") {
      searches.push(params);
      const page = Number(params.pageToken ?? 0);
      events.push("list " + page);
      return JSON.stringify({
        messages: pages[page].map(({ id }) => ({ id })),
        nextPageToken: page + 1 < pages.length ? String(page + 1) : undefined,
      });
    }
    if (args[3] === "get") {
      expect(params.format).toBe("metadata");
      return JSON.stringify(pages.flat().find(({ id }) => id === params.id));
    }
    if (args[3] !== "batchModify") throw new Error(args[3]);
    const body = JSON.parse(args[args.indexOf("--json") + 1]);
    expect(body).toEqual({ ids: [expect.any(String)], removeLabelIds: ["UNREAD"] });
    events.push("read " + body.ids[0]);
    return "";
  });
  const answer = (stdout: string, code = 0) => ({ provider: "codex" as ProviderName, stdout, stderr: "", code });
  const run = vi.fn(async (_opts: RunActorOpts) => answer('{"edition":true}'));
  const stopping = vi.fn(() => false);
  const freeSlots = vi.fn(() => 1);
  const providers = vi.fn((): ProviderName[] => ["codex"]);
  const wake = vi.fn();
  const signal = new AbortController().signal;
  const mailbox = createMailbox({ convex, gws, run, stopping, freeSlots, providers, signal, wake });
  const poll = mailbox.pollNewsletterIntake;
  return {
    settings,
    events,
    searches,
    convex,
    gws,
    run,
    answer,
    stopping,
    freeSlots,
    providers,
    wake,
    signal,
    mailbox,
    poll,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("automatic newsletter intake", () => {
  it("does not touch Gmail or a CLI without senders, capacity or an available provider", async () => {
    const b = setup();
    delete b.settings.newsletterIntake;
    await b.poll();
    b.settings.newsletterIntake = [];
    vi.advanceTimersByTime(tenMinutes);
    await b.poll();
    b.settings.newsletterIntake = [{ sender, since: 1234 }];
    vi.advanceTimersByTime(tenMinutes);
    b.freeSlots.mockReturnValue(0);
    await b.poll();
    b.freeSlots.mockReturnValue(1);
    b.providers.mockReturnValue([]);
    vi.advanceTimersByTime(tenMinutes);
    await b.poll();
    expect(b.gws).not.toHaveBeenCalled();
    expect(b.run).not.toHaveBeenCalled();
  });

  it("reads all pages first, checks only new unread mail once, then queues before marking read", async () => {
    const b = setup([
      [issue("d", 3000, other, ""), issue("c", 2000), issue("x", 3000, "editor@example.org <other@example.org>")],
      [
        issue("a", 1234),
        issue("b", 2000),
        issue("c", 2000),
        { ...issue("opened"), labelIds: [] },
        issue("old", 2000, other),
      ],
    ]);
    b.settings.newsletterIntake!.push({ sender: other, since: 2500 });
    b.run.mockResolvedValueOnce(b.answer('{"edition":false}'));
    await b.poll();
    expect(b.events).toEqual([
      "list 0",
      "list 1",
      "advance b",
      "queue c",
      "read c",
      "advance c",
      "queue d",
      "read d",
      "advance d",
    ]);
    const q = "is:unread (from:editor@example.org OR from:weekly@example.net) after:1";
    expect(b.searches).toEqual([
      { userId: "me", q, maxResults: 50 },
      { userId: "me", q, maxResults: 50, pageToken: "1" },
    ]);
    expect(b.run).toHaveBeenCalledTimes(3);
    expect(b.run.mock.calls[0][0]).toMatchObject({ mode: "chat", skipMcp: true, signal: b.signal });
    const { prompt } = b.run.mock.calls[0][0];
    expect(prompt).toContain("Daily <Editor@example.org>");
    expect(prompt).toContain("Daily notes");
    expect(prompt).toContain("A study of clouds");
    expect(b.convex).toHaveBeenCalledWith("jobs:create", {
      url: "https://mail.google.com/mail/u/0/#inbox/d",
      title: "(no subject)",
      type: "newsletter",
      emailId: "d",
    });
    vi.advanceTimersByTime(tenMinutes);
    await b.poll();
    expect(b.run).toHaveBeenCalledTimes(3);
  });

  it("starts with the oldest mail across senders and pauses only the sender awaiting a verdict", async () => {
    const b = setup([[issue("c", 3000, other), issue("b", 2500), issue("a", 2000, other)]]);
    b.settings.newsletterIntake!.push({ sender: other, since: 1500 });
    b.run.mockResolvedValueOnce(b.answer("unknown"));
    await b.poll();
    expect(b.events).toEqual(["list 0", "defer a", "queue b", "read b", "advance b"]);
    vi.advanceTimersByTime(tenMinutes);
    await b.poll();
    expect(b.run).toHaveBeenCalledTimes(2);
  });

  it("holds later mail from the same sender when another worker defers an edition during the check", async () => {
    const b = setup([[issue("c", 3000, other), issue("b", 2500), issue("a", 2000)]]);
    b.settings.newsletterIntake!.push({ sender: other, since: 1500 });
    b.run.mockImplementationOnce(async () => {
      await b.convex("settings:advanceNewsletterIntake", { sender, id: "a", since: 2000, defer: true });
      return b.answer('{"edition":true}');
    });

    await b.poll();
    expect(b.events).toEqual(["list 0", "defer a", "queue c", "read c", "advance c"]);
    expect(b.run).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(6 * tenMinutes);
    await b.poll();
    expect(b.events.slice(-6)).toEqual(["queue a", "read a", "advance a", "queue b", "read b", "advance b"]);
  });

  it("reads Claude's JSON reply alone or after another provider gives no answer", async () => {
    const b = setup([[issue("a"), issue("b")]]);
    b.providers.mockReturnValue(["codex", "claude"]);
    const claude = {
      ...b.answer(JSON.stringify({ is_error: false, result: '{"edition":true}' })),
      provider: "claude" as const,
    };
    b.run.mockResolvedValueOnce(b.answer("unknown")).mockImplementation(async () => {
      b.providers.mockReturnValue(["claude"]);
      return claude;
    });
    await b.poll();
    expect(b.run.mock.calls.map(([opts]) => opts.order)).toEqual([["codex"], ["claude"], ["claude"]]);
    expect(b.events).toEqual(["list 0", "queue a", "read a", "advance a", "queue b", "read b", "advance b"]);
  });

  it.each(["junk", "exit", "throw"])(
    "leaves a failed check (%s) and later mail for a retry in an hour",
    async (failure) => {
      const b = setup([[issue("b", 2200), issue("a")]]);
      if (failure === "throw") b.run.mockRejectedValueOnce(new Error("offline"));
      else b.run.mockResolvedValueOnce(failure === "exit" ? b.answer('{"edition":true}', 1) : b.answer("unsure"));
      await b.poll();
      expect(b.events).toEqual(["list 0", "defer a"]);
      expect(b.settings.newsletterIntake![0].since).toBe(1234);
      vi.advanceTimersByTime(tenMinutes);
      await b.poll();
      expect(b.run).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(5 * tenMinutes);
      await b.poll();
      expect(b.events.slice(-6)).toEqual(["queue a", "read a", "advance a", "queue b", "read b", "advance b"]);
    },
  );

  it.each(["metadata", "queue", "mark"])("does not skip a message after a %s failure", async (step) => {
    const b = setup([[issue("a"), issue("b", 3000)]]);
    const gmail = b.gws.getMockImplementation()!;
    b.gws.mockImplementation(async (args) => {
      if (step === "metadata" && args[3] === "get") return JSON.stringify({ ...issue("a"), internalDate: "bad" });
      if (step === "mark" && args[3] === "batchModify") throw new Error("offline");
      return gmail(args);
    });
    const backend = b.convex.getMockImplementation()!;
    b.convex.mockImplementation(async (fn, args) => {
      if (step === "queue" && fn === "jobs:create") throw new Error("offline");
      return backend(fn, args);
    });
    await expect(b.poll()).rejects.toThrow();
    expect(b.events).toEqual(step === "mark" ? ["list 0", "queue a"] : ["list 0"]);
    expect(b.mailbox.running).toBe(false);
    b.gws.mockImplementation(gmail);
    b.convex.mockImplementation(backend);
    vi.advanceTimersByTime(tenMinutes);
    await b.poll();
    expect(b.events.slice(-6)).toEqual(["queue a", "read a", "advance a", "queue b", "read b", "advance b"]);
  });

  it("keeps earlier progress if the next job is not confirmed, even with identical delivery times", async () => {
    const b = setup([[issue("b"), issue("a"), issue("c")]]);
    const backend = b.convex.getMockImplementation()!;
    b.convex.mockImplementation(async (fn, args) => {
      if (fn === "jobs:create" && args?.emailId === "b") return;
      return backend(fn, args);
    });
    await expect(b.poll()).rejects.toThrow(/job ID/);
    expect(b.events).toEqual(["list 0", "queue a", "read a", "advance a"]);
    b.convex.mockImplementation(backend);
    vi.advanceTimersByTime(tenMinutes);
    await b.poll();
    expect(b.events.slice(4)).toEqual(["list 0", "queue b", "read b", "advance b", "queue c", "read c", "advance c"]);
  });

  it("holds a single slot, skips overlapping polls and respects removal during the check", async () => {
    const b = setup();
    b.run.mockImplementationOnce(async () => {
      expect(b.mailbox.running).toBe(true);
      vi.advanceTimersByTime(tenMinutes);
      await b.poll();
      b.settings.newsletterIntake = [];
      return b.answer('{"edition":true}');
    });
    await b.poll();
    expect(b.events).toEqual(["list 0"]);
    expect(b.mailbox.running).toBe(false);
    expect(b.wake).toHaveBeenCalledOnce();
    b.stopping.mockReturnValue(true);
    vi.advanceTimersByTime(tenMinutes);
    await b.poll();
    expect(b.run).toHaveBeenCalledOnce();
  });

  it("polls at startup and every ten minutes while leaving non-editions unread", async () => {
    const b = setup();
    b.run.mockResolvedValue(b.answer('{"edition":false}'));
    await b.poll();
    vi.advanceTimersByTime(tenMinutes - 1);
    await b.poll();
    expect(b.events).toEqual(["list 0", "advance a"]);
    expect(console.log).toHaveBeenCalledWith("[intake] 0 queued, 1 skipped");
    vi.advanceTimersByTime(1);
    await b.poll();
    expect(b.events).toEqual(["list 0", "advance a", "list 0"]);
    expect(b.run).toHaveBeenCalledOnce();
  });
});

it("lets Mailbox open and refresh without enabling automatic intake", async () => {
  const b = setup([[issue("a", 100, other), { ...issue("opened"), labelIds: [] }], [issue("next")]]);
  delete b.settings.newsletterIntake;
  const entries = [{ id: "a", from: other, subject: "Daily notes", date: "" }];
  expect(await b.mailbox.list()).toEqual(entries);
  b.settings.newsletterIntake = [];
  expect(await b.mailbox.list()).toEqual(entries);
  await b.poll();
  expect(b.events).toEqual(["list 0", "list 0"]);
  const search = { userId: "me", q: "is:unread (newsletter OR unsubscribe)", maxResults: 50 };
  expect(b.searches).toEqual([search, search]);
  expect(b.run).not.toHaveBeenCalled();
});

it("shows older unread mail from the saved senders in Mailbox without sending previews or running checks", async () => {
  const b = setup([[issue("a", 100), issue("x", 200, "another@example.org")]]);
  expect(await b.mailbox.list()).toEqual([
    { id: "a", from: "Daily <Editor@example.org>", subject: "Daily notes", date: "" },
  ]);
  expect(b.searches[0].q).toBe("is:unread (from:editor@example.org)");
  expect(b.run).not.toHaveBeenCalled();
  expect(await b.mailbox.list("is:starred")).toHaveLength(2);
  expect(b.searches[1].q).toBe("is:starred");
});

it("keeps available Mailbox entries on a partial read but never advances automatic intake past a failed fetch", async () => {
  const b = setup([[issue("a"), issue("b")]]);
  const gmail = b.gws.getMockImplementation()!;
  b.gws.mockImplementation(async (args) => {
    if (args[3] === "get" && JSON.parse(args[args.indexOf("--params") + 1]).id === "a") throw new Error("offline");
    return gmail(args);
  });
  expect((await b.mailbox.list()).map((m) => m.id)).toEqual(["b"]);
  await expect(b.poll()).rejects.toThrow("offline");
  expect(b.events).toEqual(["list 0", "list 0"]);
  expect(b.run).not.toHaveBeenCalled();
});
