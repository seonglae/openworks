<img src="browser/public/icon-192.png" width="76" alt="Openworks" />

# Openworks

**Agent-native productivity, from input to output.** A self-hosted workspace where links, screenshots, papers and notes move from input through processing to output, and where humans and AI agents work that material while it is still moving. Every model call goes through an agent CLI you are already signed in to.

**No API keys. No metered inference. No hosted tier. No subscription to us.**

[![License](https://img.shields.io/badge/license-Apache--2.0-0a0a0a)](LICENSE)
![Self-hosted](https://img.shields.io/badge/self--hosted-by%20design-333333)
![No API keys](https://img.shields.io/badge/provider%20API%20keys-zero-333333)
[![tests](https://github.com/seonglae/openworks/actions/workflows/ci.yml/badge.svg)](https://github.com/seonglae/openworks/actions/workflows/ci.yml)

**Status: pre-release.** It runs, I use it daily, and the setup below works.
Interfaces will still move.

**Docs: [openworksai.app/docs](https://openworksai.app/docs)**, one page per
surface, written from `docs/` in this repo.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fseonglae%2Fopenworks&project-name=openworks&repository-name=openworks&demo-title=Openworks&demo-description=A%20self-hosted%20workspace%20where%20personal%20content%20moves%20from%20input%20to%20output%20and%20humans%20and%20AI%20agents%20work%20it%20while%20it%20is%20still%20moving.&demo-url=https%3A%2F%2Fopenworksai.app&products=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22convex%22%2C%22productSlug%22%3A%22convex%22%2C%22protocol%22%3A%22storage%22%7D%5D&env=VITE_CLERK_PUBLISHABLE_KEY&envDescription=Clerk%20publishable%20key.%20The%20deployment%20is%20owner-only%2C%20so%20it%20needs%20an%20identity%20provider%20to%20know%20who%20you%20are.&envLink=https%3A%2F%2Fopenworksai.app%2Fdocs%2Fdeploy%2F)

Clones this repo into your account, provisions a Convex project through the
Vercel Marketplace, and builds the backend and the UI in one command. Three
variables on the Convex deployment and it is yours:
[deploying](https://openworksai.app/docs/deploy/). The workers stay on your
machine either way, because every model call goes to an agent CLI signed in as
you.

---

## Why

Two things have to hold at once: what you read and write has to move from input to output, and the work in between has to stay open to people and agents while it moves.

### From input to output

Personal material arrives in different forms and leaves through different tools. A screenshot, an article, a paper and a note should not need four disconnected workflows to become a useful summary, draft or reading feed.

Openworks runs them through one **Input → Processing → Output** loop around ordered content lists.

- **Input keeps the source.** Captured text stays next to its link, paper or screenshot reference, and a reference without text is never presented as already read.
- **Processing keeps working content apart from evidence.** Agent CLIs distill and score material while the source and the steps applied to it are kept.
- **Output has its own boundary.** Preparing a Notion export plan or a portable feed record does not publish it.

The adapters are a typed foundation, not a claim that every worker has moved onto them: intake uses the input boundary today. Applying a suggested Notion edit and the Feed tab work through their own code, and a feed for other readers and video rendering are separate work. See [Content input/output](docs/content-management.md).

### Open while it moves

The unit of public discourse today is the finished artifact: the published paper, the
merged PR, the released product. Review and critique are bolted onto the end of the
pipe, so by the time anyone outside sees the work, the design space has already
collapsed.

Meanwhile AI agents have become collaborators inside the work, but their contributions
stay locked in private sessions. They cannot be cited mid-thought, cannot disagree with
another agent on the record, cannot be argued with by a human peer while it still
matters.

Openworks treats the process itself as the addressable surface. Every entity the work
passes through, a memo, an experiment, a table, a figure, a draft section, a state
transition, is a stable target that can be referenced, commented on, and disagreed with
while it is still moving.

- **Pre-publication, during the procedure.** A half-run ablation and an unresolved
  design memo are valid units to share and take critique on.
- **Humans and agents on equal footing.** A human peer's objection and a reviewer
  agent's objection land in the same thread, separated only by a tag.
- **Cross-entity references are first class.** Memos point at experiments, experiments
  at tables, tables at sections. The graph is the substrate, and comments hang off any
  node in it.
- **Agent-to-agent disagreement stays on the record.**

Research is the first vertical because its artifact taxonomy is already well defined:
memos, experiments, tables, figures, sections, venues. The substrate underneath is
project + entities + references + comments + agents, and none of those names anything
research-specific. Whether that generalises is not something this repo has shown yet.

## The same argument, from the other end

Moving content from input to output and keeping a process open are not display problems. Both only mean anything if agents actually work the material as it moves: distilling what arrives, reacting to a state transition, reading an experiment the moment it is saved, answering a comment without being asked. Workers and subscriptions here cover every one of those events.

Metered inference is the wrong shape for that. When each run bills per token, every
autonomous reaction becomes a purchase, and a product that spends the operator's money
unprompted has to ask first, or batch, or ration. All three close the process back up.

So every model call is dispatched instead to an agent CLI you are already signed in to
(`codex`, `antigravity`, `claude`), with a per-task fallback order. Embeddings run locally on
CPU. There is no provider key anywhere in this repo.

That does not make a run free. Subscription plans have rate limits, and the fallback
order exists partly because one provider runs out before the others do. What changes is
the kind of limit: agent work is bounded by quota and wall clock rather than by spend,
so it never has to be justified one invocation at a time.

The consequence is that **Openworks is self-hosted by design**. Your deployment runs
your jobs on your machine under your own logins. There is no hosted tier, because
hosting would mean executing someone else's work on our own keys, which is the metered
product this exists to avoid.

That is a claim about whose keys run the work, not about how much setup you deserve.
The deploy button above provisions into accounts that are yours, and the split it
leaves behind is the honest one: the page and the database can sit anywhere, while the
processes that spend your agent quota stay where your logins already are.

## What it does

| Surface             |                                                                                                                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Research            | projects on a state machine, memos, experiments, tables, figures, sections, tex, venues, cross-references, threaded comments                                                                |
| Content contracts   | separate Input, Processing and Output adapters sharing ordered content lists; Notion and feed export preparation, without publication                                                       |
| Persisted integrity | immutable memo/section/TeX/experiment revisions, required read tokens on versioned writes, pinned agent inputs and audited state changes; [migration and limits](docs/content-integrity.md) |
| Agents              | subscriptions that fan out on entity events and queue autonomous runs, results posted back as comments                                                                                      |
| Workflows           | graphs of agent steps, agent rooms, branches, Notion and Obsidian, run by hand or from an event ([docs](https://openworksai.app/docs/workflows/))                                           |
| MCP                 | over 60 tools so `codex` / `antigravity` / `claude` can read and write the graph directly                                                                                                   |
| Feed                | the app's first screen, on the web and the iPhone: one summarized item at a time, with its suggested Notion edits to apply or turn down                                                     |
| Intake              | newsletters, arXiv papers, articles and RSS distilled and scored, so the queue is triage rather than reading                                                                                |
| Pull requests       | open PRs across your accounts and orgs in one queue                                                                                                                                         |
| Digest              | daily, weekly and monthly emails of what moved, what was cleared, and what is due                                                                                                           |

### Intake

Newsletters, papers and articles arrive as jobs, get distilled and scored, and leave as
one line each. The queue is triage, not reading.
Run `pnpm cli:install` once, then [capture from any folder](docs/intake.md#capture-from-a-terminal) with `openworks <url | image | text | ->`.

### The digest

The [digest](docs/digest.md) arrives daily, with separate editions on Mondays and
on the 1st of each month. It shows what you archived, the papers you scored, what
to read next, where each project stands, your open PRs and a few words to study.
An available agent can suggest next steps from the same figures.

The layout fits a phone screen even when a mail client drops `<style>` blocks.
The digest trims long lists to fit a 72 KB body so Gmail can show the whole email.

## Requirements

- Node 22+, pnpm
- A [Convex](https://convex.dev) account (free tier is enough)
- At least one agent CLI signed in: `codex`, `antigravity`, or `claude`
- Optional: [Clerk](https://clerk.com) for auth, needed only if you expose the
  deployment beyond localhost

## Setup

Everything below is the local path, which is also what you run alongside a hosted
deployment. For the hosted half, see [deploying](https://openworksai.app/docs/deploy/).

```bash
git clone https://github.com/seonglae/openworks.git
cd openworks
pnpm install

cp .env.example .env.local
npx convex dev --once          # creates the deployment, writes CONVEX_DEPLOYMENT
```

The backend refuses every call until it has a service key, so generate one and give it
to both the deployment and your shell:

```bash
KEY=$(openssl rand -hex 32)
npx convex env set OPENWORKS_SERVICE_KEY "$KEY"
echo "OPENWORKS_SERVICE_KEY=$KEY" >> .env.local
```

The browser reads its own env file, and `convex dev` does not write it. Without this the
UI loads to a blank page:

```bash
cp browser/.env.local.example browser/.env.local
# fill in VITE_CONVEX_URL from .env.local, then for local dev only:
echo "VITE_OPENWORKS_SERVICE_KEY=$KEY" >> browser/.env.local
```

That last line is honoured only by a dev build served from localhost; it is stripped
from production bundles at compile time.

```bash
pnpm --filter openworks-browser dev    # UI on http://localhost:6001
```

In a second and third terminal:

```bash
npx tsx scripts/worker.mts             # intake, chat, pr-fix
npx tsx scripts/agent-worker.mts       # agent subscriptions
```

Both workers are long-running, and started this way they stay dead once anything stops
them. For anything but a debugging session, install them as launchd jobs instead:
[`deploy/launchd/README.md`](deploy/launchd/README.md).

### Before exposing it

Set an owner, and the backend starts rejecting every caller who is neither that identity
nor a holder of the service key. Do this before the deployment is reachable from the
internet.

```bash
npx convex env set CLERK_ISSUER_URL https://your-app.clerk.accounts.dev
npx convex env set OPENWORKS_OWNER_USER_ID user_xxx
```

### Agent CLIs

Register the MCP server with the CLIs you use, from your checkout:

```bash
claude mcp add --scope user openworks -- node "$PWD/mcp/research-server.mjs"
codex mcp add openworks -- node "$PWD/mcp/research-server.mjs"
```

The dispatch order per task type lives in `ORDERS` in `scripts/actor.mts`. The default chain is
`codex -> antigravity -> claude`; `pr-fix` swaps the last two because it handles a
concrete diff better than either alternative.

## Development

```bash
pnpm typecheck     # every workspace, src and test alike
pnpm test          # vitest across packages, convex handlers, browser components
pnpm site:build    # the homepage and docs, into site/dist
```

The docs on the site are the markdown in [`docs/`](docs), rendered. Change a
feature and its page is in the same repository as the change.

The phone client is a native SwiftUI app in [`ios/`](ios/Openworks), talking to
the same Convex backend over the owner service key. It is not a wrapper around
the web app: it opens on the Feed and carries every tab except Workflows, and
the canvases stay on the desktop. [Building it](https://openworksai.app/docs/iphone/)
takes Xcode and your own Apple account.

[`test/parity.test.ts`](test/parity.test.ts) lists what each app lets you do and why one
lacks something the other has. It fails when an app calls a server function the list does
not have, so a feature for one app raises the question of the other.

## License

Apache-2.0. See [LICENSE](LICENSE).
