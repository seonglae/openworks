import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  afterNewsletterCursor,
  newsletterEditionPrompt,
  newsletterFrom,
  newsletterIntakeQuery,
  parseNewsletterEdition,
  pickNewsletterIntake,
  type NewsletterCursor,
  type ProviderName,
} from "@openworks/domain";
import { ActorStopped, claudeClosing, runActor, textProviders } from "./actor.mts";

const exec = promisify(execFile);
async function runGws(args: string[], timeout: number) {
  const { stdout } = await exec("gws", args, {
    timeout,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
  return stdout;
}

type Options = {
  convex: (fn: string, args?: Record<string, unknown>) => Promise<any>;
  freeSlots: () => number;
  stopping: () => boolean;
  signal: AbortSignal;
  wake: () => void;
  providers?: () => ProviderName[];
  run?: typeof runActor;
  gws?: typeof runGws;
};

type Message = {
  id: string;
  from: string;
  subject: string;
  date: string;
  preview: string;
  internalDate: number;
  unread: boolean;
};

export function createMailbox({
  convex,
  freeSlots,
  stopping,
  signal,
  wake,
  providers = () => textProviders("newsletter"),
  run = runActor,
  gws = runGws,
}: Options) {
  const gmail = (args: string[], timeout: number) => gws(["gmail", "users", "messages", ...args], timeout);
  const cursors = async (): Promise<NewsletterCursor[]> => (await convex("settings:get"))?.newsletterIntake ?? [];
  const params = (values: Record<string, unknown>) => JSON.stringify({ userId: "me", ...values });

  async function metadata(id: string): Promise<Message> {
    const raw = await gmail(["get", "--params", params({ id, format: "metadata" }), "--format", "json"], 10_000);
    const mail = JSON.parse(raw);
    const headers: { name: string; value: string }[] = mail.payload?.headers ?? [];
    const header = (name: string) => headers.find((h) => h.name.toLowerCase() === name)?.value ?? "";
    return {
      id,
      from: header("from"),
      subject: header("subject"),
      date: header("date"),
      preview: mail.snippet ?? "",
      internalDate: Number(mail.internalDate),
      unread: mail.labelIds?.includes("UNREAD") === true,
    };
  }

  async function search(q: string, mode: "mailbox" | "intake") {
    const messages = new Map<string, Message>();
    let pageToken: string | undefined;
    let failed: PromiseRejectedResult | undefined;
    // Gmail returns the newest page first. Changing a label before the last
    // page can change the next page and leave an older edition behind.
    do {
      const raw = await gmail(
        ["list", "--params", params({ q, maxResults: 50, pageToken }), "--format", "json"],
        30_000,
      );
      const page = JSON.parse(raw) as { messages?: { id: string }[]; nextPageToken?: string };
      const ids = [...new Set((page.messages ?? []).map((m) => m.id))].filter((id) => !messages.has(id));
      for (let i = 0; i < ids.length; i += 5) {
        if (stopping()) throw new ActorStopped();
        const batch = await Promise.allSettled(ids.slice(i, i + 5).map(metadata));
        for (const result of batch) {
          // Mailbox can show a partial list. Intake must know the order of
          // every message before committing progress for any of them.
          if (result.status === "rejected") {
            if (mode === "intake") throw result.reason;
            failed = result;
            continue;
          }
          const m = result.value;
          if (mode === "intake" && (!Number.isSafeInteger(m.internalDate) || m.internalDate <= 0))
            throw new Error("Gmail returned an invalid delivery time");
          messages.set(m.id, m);
        }
      }
      pageToken = page.nextPageToken;
    } while (mode === "intake" && pageToken);
    if (failed && !messages.size) throw failed.reason;
    return [...messages.values()];
  }

  async function list(query?: string) {
    const senders = query ? [] : (await cursors()).map((c) => c.sender);
    const q = query || (senders.length ? newsletterIntakeQuery(senders) : "is:unread (newsletter OR unsubscribe)");
    if (!q) throw new Error("Check the newsletter addresses under Gmail in Settings.");
    const messages = await search(q, "mailbox");
    return messages
      .filter((m) => query || (m.unread && (!senders.length || senders.includes(newsletterFrom(m.from) ?? ""))))
      .map(({ id, from, subject, date }) => ({ id, from, subject, date }));
  }

  async function markRead(id: string) {
    await gmail(
      ["batchModify", "--json", JSON.stringify({ ids: [id], removeLabelIds: ["UNREAD"] }), "--params", params({})],
      15_000,
    );
  }

  async function check(message: Message, order: ProviderName[], stillWanted: () => Promise<boolean>) {
    const prompt = newsletterEditionPrompt(message);
    // A CLI can exit successfully with prose instead of a verdict. Give the
    // next available provider the same chance as after a failed invocation.
    for (const provider of order) {
      if (stopping()) throw new ActorStopped();
      try {
        const result = await run({
          order: [provider],
          mode: "chat",
          skipMcp: true,
          prompt,
          signal,
          stillWanted,
          cwd: process.cwd(),
          env: { ...process.env, CLAUDECODE: undefined, OPENWORKS_WORKER: "1" },
        });
        if (result.code !== 0) continue;
        const text = provider === "claude" ? claudeClosing(result.stdout.trim().split("\n").at(-1)) : result.stdout;
        const edition = parseNewsletterEdition(text ?? "");
        if (edition !== null) return edition;
      } catch (error) {
        if (error instanceof ActorStopped) throw error;
      }
    }
    return null;
  }

  const waiting = (cursor: NewsletterCursor, id: string) => cursor.retry?.id === id && cursor.retry.until > Date.now();

  let running = false;
  let nextCheck = 0;
  async function pollNewsletterIntake() {
    if (running || stopping() || Date.now() < nextCheck || freeSlots() <= 0) return;
    nextCheck = Date.now() + 10 * 60_000;
    const entries = await cursors();
    if (!entries.length) return;
    const q = newsletterIntakeQuery(
      entries.map((c) => c.sender),
      Math.min(...entries.map((c) => c.since)),
    );
    if (!q || stopping() || freeSlots() <= 0 || !providers().length) return;
    running = true;
    let queued = 0;
    let skipped = 0;
    try {
      const messages = await search(q, "intake");
      const paused = new Set<string>();
      for (const message of pickNewsletterIntake(messages, entries)) {
        const { cursor, id, internalDate: since } = message;
        const { sender } = cursor;
        if (waiting(cursor, id)) paused.add(sender);
        if (paused.has(sender)) continue;
        const order = providers();
        if (stopping() || !order.length) return;
        const stillWanted = async () => {
          const live = (await cursors()).find((c) => c.sender === sender);
          return !!live && afterNewsletterCursor(live, since, id) && !waiting(live, id);
        };
        const edition = await check(message, order, stillWanted);
        if (stopping()) return;
        if (edition === null) {
          await convex("settings:advanceNewsletterIntake", { sender, id, since, defer: true });
          console.warn("[intake] No edition verdict. Will try again in an hour.");
          paused.add(sender);
          continue;
        }
        if (edition) {
          if (!(await stillWanted())) {
            // Advancing past this message could clear a retry saved by another worker.
            paused.add(sender);
            continue;
          }
          const jobId = await convex("jobs:create", {
            type: "newsletter",
            emailId: id,
            title: message.subject || "(no subject)",
            url: "https://mail.google.com/mail/u/0/#inbox/" + id,
          });
          if (!jobId) throw new Error("No job ID returned for newsletter");
          await markRead(id);
        }
        await convex("settings:advanceNewsletterIntake", { sender, id, since });
        if (edition) queued++;
        else skipped++;
      }
    } catch (error) {
      if (!(error instanceof ActorStopped)) throw error;
    } finally {
      running = false;
      if (queued || skipped) console.log(`[intake] ${queued} queued, ${skipped} skipped`);
      wake();
    }
  }

  return {
    list,
    markRead,
    pollNewsletterIntake,
    get running() {
      return running;
    },
  };
}
