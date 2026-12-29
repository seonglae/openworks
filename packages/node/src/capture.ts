import { extname } from "node:path";
import { stripTrackingFromText, stripTrackingParams } from "@openworks/core";
import { CAPTURE_TYPES, captureUrls, guessKind, type CaptureKind } from "@openworks/domain";

const IMAGE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".heic": "image/heic",
};

export function imageContentType(path: string): string | undefined {
  if (/^https?:\/\//i.test(path)) return undefined;
  return IMAGE_TYPES[extname(path).toLowerCase()];
}

type CaptureInput = {
  inputs: readonly string[];
  files?: ReadonlySet<string>;
  stdin?: string;
  clipboardText?: string;
  type?: string;
  title?: string;
};

type Job = {
  url: string;
  type: Exclude<CaptureKind, "insight">;
  title?: string;
  content?: string;
  imageIds?: string[];
};

// A dry run can show the complete plan with file paths in place of storage ids.
export type CaptureCall =
  | { fn: "jobs:create"; args: Job }
  | { fn: "insights:add"; args: { raw: string; returnIds: true } }
  | { fn: "insights:addImage"; args: { imageId: string } }
  | { fn: "jobs:generateUploadUrl" | "insights:generateUploadUrl"; args: Record<string, never>; file: string };

function captureUrl(input: string): string {
  if (!URL.canParse(input)) throw new Error("Enter a valid HTTP or HTTPS link");
  const url = new URL(input);
  if (url.username || url.password) throw new Error("Remove the credentials from the URL and try again");
  return stripTrackingParams(url.href);
}

export function planCapture(input: CaptureInput): CaptureCall[] {
  const type = CAPTURE_TYPES.find((kind) => kind === input.type);
  if (input.type !== undefined && !type) throw new Error(`--type must be one of ${CAPTURE_TYPES.join(", ")}`);

  const images: string[] = [];
  const urls: string[] = [];
  const words: string[] = [];
  function addText(value = "") {
    const text = value.trim();
    if (!text) return;
    // Blank lines separate insights even when every paragraph is a URL.
    const links = type === "insight" && /\n\s*\n/.test(text) ? null : captureUrls(text);
    if (links) {
      for (const link of links) urls.push(captureUrl(link));
    } else {
      words.push(stripTrackingFromText(text));
    }
  }

  // Only explicit file arguments can read from disk. Pasted paths stay text.
  for (const arg of input.inputs) {
    if (arg === "-") addText(input.stdin);
    else if (input.files?.has(arg) && imageContentType(arg)) images.push(arg);
    else addText(arg);
  }
  addText(input.clipboardText);
  const content = words.join(" ");
  const raw = [content, ...urls].filter(Boolean).join("\n");
  if (!raw && !images.length) throw new Error("Provide a URL, image, text, - for stdin or --clipboard");

  const calls: CaptureCall[] = [];
  if (type === "insight") {
    for (const file of images) {
      calls.push({ fn: "insights:generateUploadUrl", file, args: {} });
      calls.push({ fn: "insights:addImage", args: { imageId: file } });
    }
    if (raw) calls.push({ fn: "insights:add", args: { raw, returnIds: true } });
    return calls;
  }

  const title = input.title === undefined ? {} : { title: stripTrackingFromText(input.title) };
  if (!images.length && !content) {
    for (const url of urls) {
      calls.push({ fn: "jobs:create", args: { url, type: type ?? guessKind(url, "article"), ...title } });
    }
    return calls;
  }

  for (const file of images) calls.push({ fn: "jobs:generateUploadUrl", file, args: {} });
  // A job has a single URL field. Keep all links with the attachment or note.
  const body = urls.length > 1 ? raw : content;
  calls.push({
    fn: "jobs:create",
    args: {
      url: urls.length === 1 ? urls[0] : "",
      type: type ?? guessKind(urls[0] ?? content, "article"),
      ...(body && { content: body }),
      ...(images.length && { imageIds: images }),
      ...title,
    },
  });
  return calls;
}

export type CapturedItem = { kind: CaptureKind; id: string };
type Transport = (fn: string, args: Record<string, unknown>) => Promise<unknown>;
type Upload = (url: string, file: string, contentType: string) => Promise<string>;

function readString(value: unknown, fn: string): string {
  if (typeof value !== "string" || !value)
    throw new Error(`Unexpected response from ${fn}. Check the deployed backend`);
  return value;
}

export async function executeCapture(
  calls: readonly CaptureCall[],
  transport: Transport,
  upload: Upload,
): Promise<CapturedItem[]> {
  const items: CapturedItem[] = [];
  const uploads: string[] = [];
  for (const call of calls) {
    const { fn, args } = call;
    if ("file" in call) {
      const url = readString(await transport(fn, args), fn);
      const id = await upload(url, call.file, imageContentType(call.file)!);
      uploads.push(readString(id, "image upload"));
    } else if (fn === "jobs:create") {
      const job = args.imageIds ? { ...args, imageIds: uploads.splice(0) } : args;
      items.push({ kind: args.type, id: readString(await transport(fn, job), fn) });
    } else if (fn === "insights:addImage") {
      const id = await transport(fn, { imageId: uploads.shift() });
      items.push({ kind: "insight", id: readString(id, fn) });
    } else if (fn === "insights:add") {
      const result = (await transport(fn, args)) as { ids?: unknown } | null;
      if (!Array.isArray(result?.ids)) throw new Error("Missing insight IDs. Check the deployed insights:add mutation");
      for (const id of result.ids) items.push({ kind: "insight", id: readString(id, fn) });
    }
  }
  return items;
}
