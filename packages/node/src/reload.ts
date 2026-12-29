import { readdirSync, statSync, type Dirent } from "node:fs";
import { join } from "node:path";

function entries(path: string): Dirent[] {
  try {
    return readdirSync(path, { withFileTypes: true });
  } catch {
    return [];
  }
}

// Poll only local worker sources. A rename or deletion matters as much as an edit.
function snapshot(root: string) {
  const files: string[] = [];
  function visit(dir: string, recursive = true) {
    for (const item of entries(dir)) {
      const path = join(dir, item.name);
      if (item.isDirectory() && recursive && item.name !== "node_modules") visit(path);
      if (!item.isFile() || !(recursive ? /\.(?:mts|ts|mjs)$/ : /\.mts$/).test(item.name)) continue;
      try {
        const stat = statSync(path);
        files.push(`${path}:${stat.mtimeMs}:${stat.size}`);
      } catch {
        /* The file disappeared during the walk. */
      }
    }
  }
  visit(root, false);
  visit(join(root, "scripts"));
  visit(join(root, "mcp"));
  const packages = join(root, "packages");
  for (const pkg of entries(packages)) if (pkg.isDirectory()) visit(join(packages, pkg.name, "src"));
  return files.sort().join("\n");
}

export function watchSources(root: string) {
  const startup = snapshot(root);
  return () => snapshot(root) !== startup;
}

export function sourceReload(root: string, busy: () => boolean, exit: () => void = () => process.exit(0)) {
  const changed = watchSources(root);
  let draining = false;
  function check() {
    if (draining || !changed()) return;
    draining = true;
    console.log("Worker sources changed. Finishing active work before restart.");
    const deadline = setTimeout(finish, 25 * 60_000);
    const poll = setInterval(checkIdle, 1000);
    function finish() {
      clearTimeout(deadline);
      clearInterval(poll);
      exit();
    }
    function checkIdle() {
      if (!busy()) finish();
    }
    checkIdle();
  }
  return {
    check,
    get draining() {
      return draining;
    },
  };
}
