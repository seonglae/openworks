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
summary and score. If the job stays pending, check that the intake worker
is running against the same deployment. If it fails, check the worker log
and confirm that an agent CLI is signed in and on the worker's PATH.

## Next

- [Concepts](/docs/concepts/), for what the entities are and how they refer to
  each other
- [Agent CLIs](/docs/agent-clis/), for how a model call is dispatched
- [Auth and sharing](/docs/auth/), before you expose the deployment
