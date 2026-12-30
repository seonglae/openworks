# Getting started

Openworks uses your Convex deployment, a web app and two worker processes.

## What you need

- Node 22 or newer, and pnpm
- A [Convex](https://convex.dev) account
- At least one signed-in agent CLI on the worker's PATH. Choose `codex`,
  `agy` (Antigravity) or `claude`.
- A [Clerk](https://clerk.com) application if you plan to use the web app
  outside local development

## Provision the backend

```bash
git clone https://github.com/seonglae/openworks.git
cd openworks
pnpm install

cp .env.example .env.local
npx convex dev --once          # creates the deployment, writes CONVEX_DEPLOYMENT
```

Generate a service key for the workers and the capture command. Save the
same key on the deployment and in the checkout's `.env.local`. Keep this
terminal open for the next step.

```bash
KEY=$(openssl rand -hex 32)
npx convex env set OPENWORKS_SERVICE_KEY "$KEY"
echo "OPENWORKS_SERVICE_KEY=$KEY" >> .env.local
```

## Start the UI

The browser reads its own environment file. Set `VITE_CONVEX_URL` in
`browser/.env.local` to the `CONVEX_URL` from the checkout's `.env.local`.

```bash
cp browser/.env.local.example browser/.env.local
# Edit browser/.env.local to set VITE_CONVEX_URL, then run these commands.
echo "VITE_OPENWORKS_SERVICE_KEY=$KEY" >> browser/.env.local

pnpm --filter openworks-browser dev    # http://localhost:6001
```

The web app uses `VITE_OPENWORKS_SERVICE_KEY` only in a local development
build on a loopback address. For a hosted app, set up [sign-in](/docs/auth/).

## Start the workers

Run each command in a separate terminal from the Openworks folder.

```bash
npx tsx scripts/worker.mts             # intake, chat, PR fixes
npx tsx scripts/agent-worker.mts       # agent subscriptions
```

Keep both processes running. See [Workers](/docs/workers/) for ways to
restart them automatically.

## Check it works

Paste an arXiv link into the web app and choose **Process**. You can also
install the [capture command](/docs/intake/#capture-from-a-terminal) from
the Openworks folder and add your first paper from any terminal.

```bash
pnpm cli:install
openworks 'https://arxiv.org/abs/1706.03762'
```

Open the link the command prints. A new job starts as `pending` and changes
to `summarizing` when a worker claims it. Open the finished job to see the
summary and score.

If you see **Waiting**, point to the reason. A usage limit shows when the CLI
can try again. For a missing CLI or a sign-in error, check PATH and sign in on
the worker's computer, then restart the workers. If there is no reason and
nothing moves, check that the main worker is running against the same
deployment, with the same service key. An error lists what failed: fix the cause
and choose **Re-process**.

## Update

```bash
git pull && pnpm install && npx convex dev --once
```

The last command updates your backend, so run the three together.

If you already have reading lists or insights, run this once after the
backend update, before opening the app. It counts older items so the app
can show totals without reading every item each time.

```bash
npx convex run flow:initializeCounts '{}'
```

If the command stops or the page is blank, see
[Count existing items](/docs/deploy/#count-existing-items).

The workers notice the new files within a minute, finish what they are
doing and exit. A [supervisor](/docs/workers/) starts them again. Without
one, start them yourself.
A [hosted](/docs/deploy/) app is updated by syncing your copy of the repository.

## Next

- [Concepts](/docs/concepts/), for what the entities are and how they refer to
  each other
- [Agent CLIs](/docs/agent-clis/), for how a model call is dispatched
- [Auth and sharing](/docs/auth/), before you expose the deployment
