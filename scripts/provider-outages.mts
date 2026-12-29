import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import type { ProviderName } from "@openworks/domain";

export type Outage = {
  reason: string;
  until: number;
  auth?: boolean;
  since?: number;
  stalled?: boolean;
  missing?: boolean;
};
export type Outages = Partial<Record<ProviderName, Outage>>;

function claudeResult(line?: string) {
  if (!line?.trimStart().startsWith("{")) return;
  try {
    const value = JSON.parse(line);
    if (typeof value.result === "string" && value.result.trim())
      return { failed: value.is_error === true, text: value.result.trim() };
  } catch {}
}

export function claudeReason(line?: string) {
  const result = claudeResult(line);
  return result?.failed ? result.text : undefined;
}

export function claudeClosing(line?: string) {
  return claudeResult(line)?.text.slice(-200);
}

// A model may be writing about quotas. Only trust CLI diagnostics.
export function failureText(stdout: string, stderr: string) {
  return [claudeReason(stdout.trimEnd().split("\n").at(-1)), stderr.slice(-4000)].filter(Boolean).join("\n");
}

const months = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
function wallTime(match: RegExpMatchArray, now: number) {
  const [, month, day, year, hour, min = "0", period, zone] = match;
  const h = (+hour % 12) + (period.toLowerCase() === "pm" ? 12 : 0);
  const m = month ? months.indexOf(month.toLowerCase().slice(0, 3)) : undefined;
  if (m === -1 || +hour < 1 || +hour > 12 || +min > 59) return;
  const format = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
  });
  const parts = (time: number) => Object.fromEntries(format.formatToParts(time).map((p) => [p.type, Number(p.value)]));
  const today = parts(now);
  const date = Date.UTC(year ? +year : today.year, m ?? today.month - 1, day ? +day : today.day, h, +min);
  if (day && new Date(date).getUTCDate() !== +day) return;
  // Convert a local clock reading to an instant. Recheck the offset across a DST change.
  function instant(target: number) {
    let at = target;
    for (let i = 0; i < 2; i++) {
      const p = parts(at);
      at += target - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    }
    return at;
  }
  const reset = instant(date);
  // A reset just missed is more likely a stale message than a day-long wait.
  return !month && reset <= now - 3600000 ? instant(date + 86400000) : reset;
}

export function outageFrom(text: string, now = Date.now()): Outage | null {
  const clock = text.match(
    /(?:try again at|resets)\s+(?:([a-z]{3,}) (\d{1,2})(?:st|nd|rd|th)?,? (?:(\d{4}),? )?)?(\d{1,2})(?::(\d\d))?\s*([ap]m)(?:\s*\(([^)]+)\))?/i,
  );
  const epoch = text.match(/limit reached\|(\d{10})\b/i);
  const duration = text.match(/resets in ((?:\d+[dhms])+)/i);
  const reasonFor = (s: string) =>
    text
      .split("\n")
      .find((l) => l.includes(s))
      ?.trim()
      .slice(0, 200) || "Rate limited";
  if (clock) {
    try {
      const until = wallTime(clock, now);
      if (until && until > now) return { until, reason: reasonFor(clock[0]) };
    } catch {
      /* Unknown time zone. Use the short wait below. */
    }
  }
  if (epoch && +epoch[1] * 1000 > now) return { until: +epoch[1] * 1000, reason: reasonFor(epoch[0]) };
  if (duration) {
    const units: Record<string, number> = { d: 86400, h: 3600, m: 60, s: 1 };
    let seconds = 0;
    for (const [, n, unit] of duration[1].toLowerCase().matchAll(/(\d+)([dhms])/g)) seconds += +n * units[unit];
    if (seconds && Number.isFinite(seconds)) return { until: now + seconds * 1000, reason: reasonFor(duration[0]) };
  }
  const auth = text.match(
    /could not be refreshed|refresh token (?:was |has )?(?:revoked|expired)|authentication token is expired|failed to authenticate|oauth session expired|authentication (?:required|failed)|please run \/login|not (?:logged|signed) in|invalid api key/i,
  );
  if (auth) return { auth: true, since: now, until: Number.MAX_SAFE_INTEGER, reason: reasonFor(auth[0]) };
  const limit = text.match(
    /rate.?limit|usage limit|hit your \w+ limit|quota (?:reached|exceeded)|too many requests|RESOURCE_EXHAUSTED|\b429\b/i,
  );
  const reset = limit ?? clock ?? epoch ?? duration;
  return reset ? { until: now + 15 * 60000, reason: reasonFor(reset[0]) } : null;
}

export function usable(order: ProviderName[], outages: Outages, now: number, { textOnly = false } = {}) {
  return order.filter((name) => {
    const out = outages[name];
    return !out || !(out.until > now) || (textOnly && out.stalled);
  });
}

export function outagesPathFor(machineId: string, root: string) {
  return join(root, "tmp", `provider-outages.${machineId.replace(/[^\w.-]/g, "_")}.json`);
}

// Resolve after .env.local is loaded. Both processes on a host share this file.
const filePath = () => outagesPathFor(process.env.OPENWORKS_MACHINE_ID || hostname(), process.cwd());
export function readOutages(path = filePath()): Outages {
  try {
    const data = JSON.parse(readFileSync(path, "utf8"));
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch {}
  return {};
}

function persist(path: string, data: Outages) {
  try {
    mkdirSync(dirname(path), { recursive: true });
    const staging = path + "." + process.pid;
    writeFileSync(staging, JSON.stringify(data), { mode: 0o600 });
    renameSync(staging, path);
  } catch (e) {
    console.warn("[worker] Cannot save provider status", (e as Error).message);
  }
}

export function markOut(name: ProviderName, outage: Outage, path = filePath(), now = Date.now()) {
  const data = readOutages(path);
  const old = data[name];
  if (old && old.until >= outage.until && (!old.stalled || outage.stalled)) return;
  data[name] = outage;
  for (const key of Object.keys(data) as ProviderName[]) if (!((data[key]?.until ?? 0) > now)) delete data[key];
  persist(path, data);
}
export function clearOutage(name: ProviderName, path = filePath()) {
  const data = readOutages(path);
  if (data[name]) {
    delete data[name];
    persist(path, data);
  }
}

export function recordProviderFailure(name: ProviderName, diagnostic: string) {
  const out = outageFrom(diagnostic);
  if (out) markOut(name, out);
  return out;
}

export function credentialsChanged(name: ProviderName, since: number) {
  const home = homedir();
  const files = {
    codex: [join(process.env.CODEX_HOME || join(home, ".codex"), "auth.json")],
    claude: [join(process.env.CLAUDE_CONFIG_DIR || join(home, ".claude"), ".credentials.json")],
    antigravity: [
      join(home, ".gemini/jetski-standalone-oauth-token"),
      join(home, "Library/Application Support/Antigravity/credential-user-scope"),
    ],
  };
  return files[name].some((path) => {
    try {
      const info = statSync(path);
      return info.isFile() && info.mtimeMs > since;
    } catch {
      return false;
    }
  });
}
