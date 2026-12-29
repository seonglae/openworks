import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";

const exec = promisify(execFile);
type Gh = (args: string[], token?: string) => Promise<string | undefined>;
const gh: Gh = async (args, token) => {
  const env = { ...process.env };
  // Enumerate saved accounts, even if the worker inherited a different token.
  delete env.GITHUB_TOKEN;
  delete env.GH_TOKEN;
  if (token) env.GH_TOKEN = token;
  try {
    const { stdout, stderr } = await exec("gh", args, { env, timeout: 15000 });
    return (args[1] === "status" ? stdout + "\n" + stderr : stdout).trim();
  } catch (e: any) {
    // gh reports the other accounts even if one login has expired.
    if (args[1] === "status") return [e.stdout, e.stderr].join("\n");
    return undefined;
  }
};

export async function ghTokenFor(repo: string, run: Gh = gh) {
  const status = await run(["auth", "status", "--hostname", "github.com"]);
  const logins = new Set(Array.from((status ?? "").matchAll(/github\.com account ([\w-]+)/gi), (m) => m[1]));
  const getToken = (login: string) => run(["auth", "token", "--hostname", "github.com", "--user", login]);
  const owner = [...logins].find((login) => login.toLowerCase() === repo.split("/")[0].toLowerCase());
  if (owner) return getToken(owner);
  let candidate: string | undefined;
  for (const login of logins) {
    const token = await getToken(login);
    if (!token) return;
    const push = await run(["api", `repos/${repo}`, "-q", ".permissions.push"], token);
    if (push === "false") continue;
    if (push !== "true" || candidate) return;
    candidate = token;
  }
  return candidate;
}

export function prRoot() {
  return resolve(process.cwd(), process.env.OPENWORKS_PR_ROOT || "../PR");
}

export async function preparePullRequest(content: string, closed: (message: string) => Promise<void>, run: Gh = gh) {
  const pr = JSON.parse(content);
  if (!/^[\w-]+\/[\w.-]+$/.test(pr.repo) || ["..", "."].includes(pr.repo.split("/")[1]))
    throw new Error("Invalid repository");
  const token = await ghTokenFor(pr.repo, run);
  if (!token) throw new Error(`Sign in to GitHub as the owner of ${pr.repo} or a single account with push access`);
  if ((pr.action ?? "fix") === "fix") {
    if (!/^\d+$/.test(String(pr.number))) throw new Error("Missing pull request number");
    const state = await run(
      ["pr", "view", String(pr.number), "--repo", pr.repo, "--json", "state", "-q", ".state"],
      token,
    );
    if (state === "CLOSED" || state === "MERGED") {
      await closed(`PR #${pr.number} is ${state.toLowerCase()}. There is no CI left to fix.`);
      return null;
    }
    if (state !== "OPEN") throw new Error("Could not verify the pull request is open");
  }
  const root = prRoot();
  await mkdir(root, { recursive: true });
  return { token, root };
}
