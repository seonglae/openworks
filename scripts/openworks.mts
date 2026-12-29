import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { CAPTURE_TYPES } from "@openworks/domain";
import {
  createConvexClient,
  executeCapture,
  imageContentType,
  loadEnvLocal,
  planCapture,
  resolveConvexUrl,
  type CaptureCall,
} from "@openworks/node";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const HELP = `openworks [add] <input>... [--type ${CAPTURE_TYPES.join("|")}] [--title <text>] [--clipboard] [--dry-run] [--json]
openworks --help

Give a link, an image file (PNG, JPG, JPEG, GIF, WebP or HEIC), text or - for stdin.
Paper links go to the Paper tab. Other inputs default to Article.

  --type        Choose a queue for all inputs
  --title       Set the job title
  --clipboard   Include the image or text on the macOS clipboard
  --dry-run     Preview the calls without uploading or saving anything
  --json        Print the results or preview as a JSON array`;

function options(args: string[]) {
  try {
    return parseArgs({
      args,
      allowPositionals: true,
      options: {
        type: { type: "string" },
        title: { type: "string" },
        clipboard: { type: "boolean" },
        "dry-run": { type: "boolean" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch {
    throw new Error("Check the options with openworks --help. Use -- before text starting with a dash");
  }
}

// Only fall back to text when the clipboard has no PNG. A write error must
// leave the capture unsent.
const READ_PNG = `on run argv
  try
    set screenshot to the clipboard as «class PNGf»
  on error
    return "text"
  end try
  set destination to open for access (POSIX file (item 1 of argv)) with write permission
  write screenshot to destination
  close access destination
  return "image"
end run`;

function clipboard(png: string) {
  const config = { encoding: "utf8", stdio: "pipe" } as const;
  try {
    const format = execFileSync("osascript", ["-e", READ_PNG, png], config).trim();
    if (format === "image") return { image: png };
    return { text: execFileSync("pbpaste", config) };
  } catch {
    throw new Error("Could not read the clipboard. Save the image or pipe text to openworks -");
  }
}

async function upload(url: string, file: string, contentType: string) {
  const body = await readFile(file).catch(() => {
    throw new Error("Could not read the image. Check its path and permissions");
  });
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": contentType },
    signal: AbortSignal.timeout(60_000),
    body,
  }).catch(() => {
    throw new Error("Image upload failed. Check your connection and try again");
  });
  if (!response.ok) throw new Error(`Image upload failed (HTTP ${response.status}). Check the file and try again`);
  const result = (await response.json().catch(() => null)) as { storageId?: unknown } | null;
  if (typeof result?.storageId !== "string" || !result.storageId) {
    throw new Error("Image upload returned no storage ID. Check your Convex deployment");
  }
  return result.storageId;
}

function webAddress(value: string | null) {
  if (!value || !URL.canParse(value)) return null;
  const url = new URL(value);
  return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url : null;
}

async function save(calls: CaptureCall[]) {
  const local = loadEnvLocal(ROOT);
  const serviceKey = process.env.OPENWORKS_SERVICE_KEY || local.OPENWORKS_SERVICE_KEY;
  if (!serviceKey?.trim()) throw new Error("Set OPENWORKS_SERVICE_KEY in the environment or the checkout's .env.local");
  const url = webAddress(resolveConvexUrl(ROOT, process.env, local));
  const missingDeployment = "Set CONVEX_URL or CONVEX_DEPLOYMENT in the environment or the checkout's .env.local";
  if (!url || url.search || url.hash) throw new Error(missingDeployment);
  const base = process.env.OPENWORKS_APP_URL || local.OPENWORKS_APP_URL || "http://localhost:6001/";
  if (calls.some(({ fn }) => fn === "jobs:create") && !webAddress(base)) {
    throw new Error("Set OPENWORKS_APP_URL to the web app's HTTP or HTTPS address in .env.local");
  }
  const client = createConvexClient({
    url: url.href.replace(/\/+$/, ""),
    serviceKey,
    timeoutMs: 20_000,
    kindCache: new Map(calls.map(({ fn }) => [fn, "mutation"])),
    cliFallback: async () => {
      throw new Error(missingDeployment);
    },
  });
  // A failed mutation can echo its arguments, including the service key.
  const transport = async (fn: string, args: Record<string, unknown>) => {
    try {
      return await client(fn, args);
    } catch {
      throw new Error(
        `${fn} failed. Check OPENWORKS_SERVICE_KEY and the deployment in .env.local. Review the queue before retrying`,
      );
    }
  };
  const items = await executeCapture(calls, transport, upload);
  return items.map(({ kind, id }) => {
    if (kind === "insight") return { kind, id };
    const link = new URL(base);
    link.searchParams.set("item", id);
    return { kind, id, link: link.href };
  });
}

export async function runOpenworks(args: string[]) {
  const { values, positionals } = options(args);
  if (values.help) return console.log(HELP);
  if (positionals[0] === "add") positionals.shift();
  if (values.clipboard && process.platform !== "darwin") {
    throw new Error("--clipboard requires macOS. Pass an image path or pipe text to openworks -");
  }

  const dir = values.clipboard ? mkdtempSync(join(tmpdir(), "openworks-")) : undefined;
  try {
    const pasted = dir ? clipboard(join(dir, "clipboard.png")) : undefined;
    const files = new Set(
      positionals.filter((path) => imageContentType(path) && statSync(path, { throwIfNoEntry: false })?.isFile()),
    );
    if (pasted?.image) {
      positionals.push(pasted.image);
      files.add(pasted.image);
    }
    const calls = planCapture({
      inputs: positionals,
      files,
      stdin: positionals.includes("-") ? readFileSync(0, "utf8") : undefined,
      clipboardText: pasted?.text,
      type: values.type,
      title: values.title,
    });
    if (values["dry-run"]) {
      if (values.json) console.log(JSON.stringify(calls.map(({ fn, args }) => ({ fn, args }))));
      else for (const { fn, args } of calls) console.log(fn, JSON.stringify(args));
      return;
    }

    const results = await save(calls);
    if (values.json) console.log(JSON.stringify(results));
    else for (const { kind, id, link } of results) console.log(link ? `${kind} ${id} ${link}` : id);
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runOpenworks(process.argv.slice(2)).catch((error) => {
    const message =
      error instanceof Error && !("code" in error) ? error.message : "Check file access and run openworks --help";
    const key = process.env.OPENWORKS_SERVICE_KEY || loadEnvLocal(ROOT).OPENWORKS_SERVICE_KEY;
    const safe = key ? message.replaceAll(key, "[redacted]") : message;
    console.error("openworks:", safe.replace(/[\r\n]+/g, " "));
    process.exitCode = 1;
  });
}
