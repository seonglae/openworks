import { describe, expect, it, vi, afterEach } from "vitest";
import { PassThrough } from "node:stream";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ORDERS,
  nextProvider,
  orderFor,
  providerInvocation,
  outageFrom,
  usable,
  claudeReason,
  claudeClosing,
  failureText,
  readOutages,
  markOut,
  clearOutage,
  outagesPathFor,
  collectText,
} from "../scripts/actor.mts";

// These flags are the difference between an agent that can do the work and one
// that silently cannot. A wrong flag does not crash: the CLI exits 0 having
// achieved nothing, the job never leaves `summarizing`, and processJob falls
// through to the next provider — which reads as the model being bad rather
// than the invocation being wrong. So the argv is pinned here.
const inv = (provider: Parameters<typeof providerInvocation>[0], opts = {}) =>
  providerInvocation(provider, { prompt: "p", ...opts });

describe("codex invocation", () => {
  // The bug this pins: codex exec sandboxes to workspace-write, which denies
  // network. Every prompt the worker builds writes its result back with
  // `npx convex run`, so without this codex could not finish a single job.
  it("enables network access, because every job writes its result over the network", () => {
    const { args } = inv("codex");
    expect(args).toContain("sandbox_workspace_write.network_access=true");
  });

  it("keeps network access in chat and agent mode too", () => {
    for (const mode of ["chat", "agent"] as const) {
      expect(inv("codex", { mode }).args).toContain("sandbox_workspace_write.network_access=true");
    }
  });

  it("runs exec and takes its prompt on stdin", () => {
    const { cmd, args, useStdin } = inv("codex");
    expect(cmd).toBe("codex");
    expect(args[0]).toBe("exec");
    expect(useStdin).toBe(true);
  });

  // --full-auto is deprecated in favour of --sandbox and exec already defaults
  // to workspace-write with approval never, so passing it only wrote a
  // deprecation warning to stderr — the string processJob surfaces in the UI
  // as the reason a job failed.
  it("does not pass the deprecated --full-auto", () => {
    expect(inv("codex").args).not.toContain("--full-auto");
  });

  it("attaches the Openworks MCP unless the caller skips it", () => {
    expect(inv("codex").args.join(" ")).toContain("mcp_servers.openworks.command");
    expect(inv("codex", { skipMcp: true }).args.join(" ")).not.toContain("mcp_servers.openworks.command");
  });
});

describe("the other providers in the chain", () => {
  // Neither is sandboxed, which is why they completed the jobs codex could
  // not. That asymmetry is the whole reason the codex flag was needed.
  it("antigravity takes the prompt as an argument and skips permissions", () => {
    const { cmd, args, useStdin } = inv("antigravity");
    expect(cmd).toBe("agy");
    expect(args).toEqual(["--print", "p", "--print-timeout", "0", "--dangerously-skip-permissions"]);
    expect(useStdin).toBe(false);
  });

  it("claude asks for JSON so CLI banners stay out of the reply text", () => {
    expect(inv("claude", { mode: "job" }).args).toContain("--output-format");
    expect(inv("claude", { mode: "chat" }).args).toContain("--output-format");
  });

  it("claude in agent mode inlines the prompt rather than reading stdin", () => {
    const { args, useStdin } = inv("claude", { mode: "agent" });
    expect(args.slice(0, 2)).toEqual(["-p", "p"]);
    expect(useStdin).toBe(false);
  });

  it("rejects a provider it does not know", () => {
    expect(() => inv("gemini" as never)).toThrow("unknown provider");
  });
});

describe("fallback order", () => {
  it("keeps Claude in every chain and prefers it for images", () => {
    for (const [name, order] of Object.entries(ORDERS)) {
      expect(order).toContain("claude");
      expect(order[0]).toBe(name === "image" ? "claude" : "codex");
    }
  });

  it("sends pr-fix to claude before antigravity, unlike every other task", () => {
    expect(ORDERS["pr-fix"]).toEqual(["codex", "claude", "antigravity"]);
  });

  it("falls back to the default order for an unknown task type", () => {
    expect(orderFor("no-such-task")).toEqual(ORDERS.default);
    expect(orderFor(undefined)).toEqual(ORDERS.default);
  });

  it("reports no next provider once the chain is exhausted", () => {
    const order = ORDERS.default;
    expect(nextProvider(order[0], order)).toBe(order[1]);
    expect(nextProvider(order[order.length - 1], order)).toBeNull();
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

it("moves a configured provider to the front once without changing fallback order", () => {
  vi.stubEnv("AI_PROVIDER", "claude");
  for (const task of Object.keys(ORDERS))
    expect(orderFor(task)).toEqual(["claude", ...ORDERS[task].filter((p) => p !== "claude")]);
  vi.stubEnv("AI_PROVIDER", "unknown");
  expect(orderFor("pr-fix")).toEqual(["codex", "claude", "antigravity"]);
});

it("adds only the requested writable root to the network-enabled workspace", () => {
  const args = inv("codex", { writableRoot: "/tmp/PR work" }).args;
  expect(args.slice(args.indexOf("--add-dir"), args.indexOf("--add-dir") + 2)).toEqual(["--add-dir", "/tmp/PR work"]);
  expect(args).toContain("workspace-write");
  expect(args).toContain("sandbox_workspace_write.network_access=true");
  expect(inv("codex").args).not.toContain("--add-dir");
});

it("collects complete characters even across one-byte chunks", () => {
  const stream = new PassThrough();
  let out = "";
  collectText(stream, (chunk) => (out += chunk));
  for (const byte of Buffer.from("한글とかな 🌐")) stream.write(Buffer.from([byte]));
  stream.end();
  expect(out).toBe("한글とかな 🌐");
});

describe("CLI failures", () => {
  const now = Date.UTC(2030, 5, 12, 13);
  const hold = (text: string, at = now) => outageFrom(text, at)?.until;
  it("reads local Codex dates, Claude time zones and epoch seconds", () => {
    expect(hold("try again at Jun 14th, 2030 12:08 AM")).toBe(new Date(2030, 5, 14, 0, 8).getTime());
    expect(hold("You've hit your session limit · resets 4pm (Europe/London)")).toBe(Date.UTC(2030, 5, 12, 15));
    expect(hold("Weekly limit resets Jun 14, 9:30am (Asia/Seoul)")).toBe(Date.UTC(2030, 5, 14, 0, 30));
    expect(hold("resets 8am (UTC)")).toBe(Date.UTC(2030, 5, 13, 8));
    expect(hold("Claude AI usage limit reached|" + (now / 1000 + 90))).toBe(now + 90000);
  });
  it.each([
    "Rate limit exceeded",
    "429 Too Many Requests",
    "Individual quota reached",
    "usage limit resets Foo 5, 4pm",
    "usage limit resets Jun 2, 4pm (UTC)",
    "session limit resets 1pm (UTC)",
    "usage limit resets 4pm (Unknown/Zone)",
  ])("uses a short safe wait for %s", (text) => {
    expect(hold(text, now + 1000)).toBe(now + 1000 + 900000);
  });
  it("takes the full countdown over a generic quota warning", () => {
    expect(hold("RESOURCE_EXHAUSTED: Resets in 87h58m41s.")).toBe(now + ((87 * 60 + 58) * 60 + 41) * 1000);
    expect(hold("Resets in 45s")).toBe(now + 45000);
  });
  it.each([
    "Not signed in",
    "Not logged in",
    "Authentication failed or timed out",
    "Your access token could not be refreshed",
    "Refresh token revoked",
    "Refresh token has expired",
    "Invalid API key",
    "OAuth session expired",
    "Please run /login",
    "Failed to authenticate",
  ])("holds %s for a fresh sign-in", (message) => {
    expect(outageFrom(message, now)).toMatchObject({ auth: true, since: now });
  });
  it("ignores article prose and reads the final Claude result instead of its metadata", () => {
    const message = "usage limit reached";
    const error = JSON.stringify({ is_error: true, result: message });
    const ok = JSON.stringify({ result: "a".repeat(300) + "end" });
    expect(claudeReason(error)).toBe(message);
    expect(claudeReason(ok)).toBeUndefined();
    expect(claudeClosing(ok)).toBe("a".repeat(197) + "end");
    expect(claudeClosing("plain")).toBeUndefined();
    expect(failureText("Rate limit exceeded\n" + error + "\n", "warning")).toBe(message + "\nwarning");
    expect(outageFrom(failureText("Rate limit exceeded", "Bad input"), now)).toBeNull();
  });
  it("isolates machines, prunes expired entries and keeps the strongest remaining hold", () => {
    const dir = mkdtempSync(join(tmpdir(), "outages-"));
    try {
      const file = outagesPathFor("one /two", dir);
      expect(file).toBe(join(dir, "tmp", "provider-outages.one__two.json"));
      expect(readOutages(file)).toEqual({});
      const limit = { reason: "limit", until: now + 100 };
      markOut("codex", { reason: "stall", until: now + 200, stalled: true }, file, now);
      expect(usable(ORDERS.default, readOutages(file), now, { textOnly: true })).toEqual(ORDERS.default);
      markOut("codex", limit, file, now);
      markOut("codex", { ...limit, until: now + 1 }, file, now);
      markOut("claude", { ...limit, until: now + 10 }, file, now);
      expect(readOutages(file).codex).toEqual(limit);
      expect(readOutages(outagesPathFor("two", dir))).toEqual({});
      expect(usable(ORDERS.default, readOutages(file), now)).toEqual(["antigravity"]);
      expect(usable(ORDERS.default, readOutages(file), now + 100)).toEqual(ORDERS.default);
      markOut("antigravity", limit, file, now + 11);
      clearOutage("codex", file);
      expect(readOutages(file)).toEqual({ antigravity: limit });
      writeFileSync(file, "invalid");
      expect(readOutages(file)).toEqual({});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
