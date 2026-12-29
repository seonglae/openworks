import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const bin = join(homedir(), ".local", "bin");
const target = join(bin, "openworks");
const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";

// Resolve both paths here so the launcher leaves relative image paths alone.
const entry = fileURLToPath(new URL("./openworks.mts", import.meta.url));
const launcher = `#!/bin/sh
exec node --import ${quote(import.meta.resolve("tsx"))} ${quote(entry)} "$@"
`;

try {
  mkdirSync(bin, { recursive: true });
  const temp = `${target}.${process.pid}`;
  writeFileSync(temp, launcher, { mode: 0o755, flag: "wx" });
  renameSync(temp, target);
  console.log(`Installed ${target}`);
  if (!process.env.PATH?.split(delimiter).some((path) => resolve(path) === bin)) {
    console.log("~/.local/bin is missing from PATH. Add this line to your shell profile and reopen the terminal.");
    console.log('export PATH="$HOME/.local/bin:$PATH"');
  }
} catch {
  console.error("Check write access to ~/.local/bin and run pnpm cli:install again.");
  process.exitCode = 1;
}
