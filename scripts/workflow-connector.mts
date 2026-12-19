import { constants } from "node:fs";
import { mkdir, open, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { connectorOperation, renderedConnectorParams } from "@openworks/domain";
import { ActorStopped } from "./actor.mts";

type ConnectorOptions = {
  kind: "source" | "sink";
  connector: string;
  operation: string;
  input: string;
  vaultPath: string;
  stillWanted: () => Promise<boolean>;
};

function inside(root: string, file: string) {
  const path = relative(root, file);
  if (!path || path === ".." || path.startsWith(".." + sep) || isAbsolute(path))
    throw new Error("Note path escapes the connected vault");
  return path;
}

async function notePath(vault: string, path: string, write: boolean) {
  const root = await realpath(vault);
  const parts = path.split(sep);
  let parent = root;
  // Check each ancestor before creating anything below it. A missing note
  // under a symlink is just as capable of escaping as an existing note.
  for (const part of parts.slice(0, -1)) {
    const dir = join(parent, part);
    if (write) await mkdir(dir, { recursive: true });
    parent = await realpath(dir);
    if (parent !== root) inside(root, parent);
  }
  const file = join(parent, parts.at(-1)!);
  try {
    const target = await realpath(file);
    inside(root, target);
    return { target, create: false };
  } catch (error) {
    if (!write || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    // realpath also reports ENOENT for a dangling link. Exclusive creation
    // refuses to follow one even on platforms without O_NOFOLLOW.
    return { target: file, create: true };
  }
}

export async function runWorkflowConnector(options: ConnectorOptions): Promise<string> {
  const { kind, connector, operation, input, vaultPath, stillWanted } = options;
  const op = connectorOperation(connector, kind, operation);
  if (op?.runsOn !== "worker" || connector !== "obsidian") throw new Error(`Unknown worker operation: ${operation}`);
  if (!vaultPath || !isAbsolute(vaultPath)) throw new Error("Missing verified vault path");
  const params = renderedConnectorParams(op, input);
  const path = inside(vaultPath, resolve(vaultPath, params.path));
  if (!(await stillWanted())) throw new ActorStopped();
  const write = operation === "writeNote";
  const { target, create } = await notePath(vaultPath, path, write);
  const flags = write
    ? constants.O_WRONLY | (params.mode === "append" ? constants.O_APPEND : constants.O_TRUNC)
    : constants.O_RDONLY;
  const file = await open(target, flags | constants.O_NOFOLLOW | (create ? constants.O_CREAT | constants.O_EXCL : 0));
  try {
    if (!write) return await file.readFile("utf8");
    await file.writeFile(params.markdown, "utf8");
    // Another step may consume the receipt on a different copy of this vault.
    return path;
  } finally {
    await file.close();
  }
}
