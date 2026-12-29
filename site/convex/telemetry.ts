import { z } from "zod";
import { DOC_SLUGS } from "../src/data/docs";

// Shared by the HTTP boundary and the database writer. None of these limits
// depend on browser code behaving honestly.
export const TELEMETRY = {
  maxBodyBytes: 64 * 1024,
  maxBatch: 40,
  maxSessionEvents: 2000,
  maxActiveMs: 4 * 60 * 60 * 1000,
  initialActiveMs: 15000,
  maxEventAgeMs: 5 * 60 * 1000,
  retentionMs: 90 * 86400000,
  globalBatchesPerDay: 5000,
  globalEventsPerDay: 20000,
  ipBatchesPerHour: 120,
  ipEventsPerHour: 2000,
  cleanupBatch: 500,
};

// The dynamic docs route publishes exactly the sidebar slugs.
export const TRACKED_PAGES = new Set(["/", "/demo", "/docs", ...DOC_SLUGS.map((slug) => `/docs/${slug}`), "/404"]);

// The Pages Function ships with the site and knows its pages exactly. This
// backend is deployed apart from it, so it checks the shape of a page's path
// instead: a new page must not lose its visits until the backend follows.
export function isPageId(value: string): boolean {
  return value.length <= 80 && /^\/(?:demo|404|docs(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)?)?$/.test(value);
}

const KNOWN_TYPES = new Set(["pageview", "scroll", "section", "dwell", "click", "outbound", "copy", "exit"]);

const RecordSchema = z.record(z.string(), z.unknown());

export function record(value: unknown): Record<string, unknown> {
  const parsed = RecordSchema.safeParse(value);
  if (parsed.success) {
    return parsed.data;
  }
  return {};
}

export function clip(value: unknown, max = 200): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const text = value.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, " ");
  return text.trim().slice(0, max) || undefined;
}

export function validId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
}

export function boundedNumber(value: unknown, max: number): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, Math.min(max, Math.round(value)));
  }
  return 0;
}

export function stringMap(value: unknown): Record<string, string> | undefined {
  const source = record(value);
  const out: Record<string, string> = {};
  for (const key of ["source", "medium", "campaign", "content", "term"]) {
    const text = clip(source[key], 64);
    if (text) {
      out[key] = text;
    }
  }
  if (Object.keys(out).length) {
    return out;
  }
  return undefined;
}

const MetaSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean(), z.record(z.string(), z.string())]),
);
type Meta = z.infer<typeof MetaSchema>;
export const TelemetryEventSchema = z.object({
  type: z.string(),
  ts: z.number(),
  target: z.string().optional(),
  value: z.union([z.number(), z.string()]).optional(),
  meta: MetaSchema.optional(),
});
export type TelemetryEvent = z.infer<typeof TelemetryEventSchema>;

function metadata(value: unknown): Meta | undefined {
  const source = record(value);
  const out: Meta = {};
  for (const [key, max] of Object.entries({
    selector: 240,
    text: 120,
    role: 32,
    referrer: 200,
    title: 120,
    language: 16,
    viewport: 16,
    deepestSection: 120,
  })) {
    const text = clip(source[key], max);
    if (text) {
      out[key] = text;
    }
  }
  if (typeof source.device === "string" && ["mobile", "tablet", "desktop", "unknown"].includes(source.device)) {
    out.device = source.device;
  }
  for (const [key, max] of Object.entries({
    y: 1000000,
    h: 1000000,
    maxScroll: 100,
    sections: 1000,
  })) {
    if (typeof source[key] === "number" && Number.isFinite(source[key])) {
      out[key] = boundedNumber(source[key], max);
    }
  }
  const utm = stringMap(source.utm);
  if (utm) {
    out.utm = utm;
  }
  if (Object.keys(out).length) {
    return out;
  }
  return undefined;
}

export function parseEvents(input: unknown, now = Date.now()): TelemetryEvent[] {
  if (!Array.isArray(input)) {
    return [];
  }
  const events: TelemetryEvent[] = [];
  // Bound work as well as output, even when the caller supplies mostly junk.
  for (const raw of input.slice(0, TELEMETRY.maxBatch)) {
    const item = record(raw);
    if (typeof item.type !== "string" || !KNOWN_TYPES.has(item.type)) {
      continue;
    }
    if (typeof item.ts !== "number" || !Number.isFinite(item.ts)) {
      continue;
    }
    if (item.ts < now - TELEMETRY.maxEventAgeMs || item.ts > now + 60000) {
      continue;
    }
    const meta = metadata(item.meta);
    let value: TelemetryEvent["value"];
    if (item.type === "exit") {
      value = boundedNumber(item.value, TELEMETRY.maxActiveMs);
    } else if (item.type === "scroll") {
      value = boundedNumber(item.value, 100);
    } else if (typeof item.value === "number" && Number.isFinite(item.value)) {
      value = boundedNumber(item.value, 1000000);
    } else {
      value = clip(item.value);
    }
    events.push({
      type: item.type,
      ts: Math.min(now, Math.round(item.ts)),
      target: clip(item.target, 120),
      value,
      meta,
    });
  }
  return events;
}
