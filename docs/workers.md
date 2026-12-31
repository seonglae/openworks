# Workers

Start both workers from the repository root, each in its own terminal.

```bash
pnpm worker
pnpm agent-worker
```

The first handles intake, chat replies, pull request fixes, workflows, local
connectors and the [digest](/docs/digest/). It shares five slots across jobs,
chats, [newsletter checks](/docs/intake/#newsletters-from-gmail), diet
analysis, enrichment work and digest suggestions. The second handles
[agent subscriptions](/docs/agents/) and research phase inference. A
subscription can also start a workflow.

`pnpm worker` prints the Convex deployment it gives agents. If it cannot
find a name in your [configuration](/docs/configuration/#required), it
stops before taking a job. Set `CONVEX_DEPLOYMENT` in the checkout's
`.env.local` and restart the worker. Make sure the local Convex CLI has
access to that deployment.

Both workers listen for queue changes and check again every minute. Without
a Convex URL they use the Convex CLI and poll every three seconds for the
main worker or five seconds for the agent worker.

At startup and once a minute, the main worker checks up to five finished
papers for [missing links](/docs/intake/#open-an-item). It starts with
open papers, then checks archived papers. Retries come last, in order
of when they were due. These searches use no agent slots.

If a service rejects a title search, the worker moves on to the next
paper and tries that title again in a week. If the service is busy or
times out, the worker pauses paper link searches for five minutes. The
wait doubles after each failure up to one hour. If the service asks for
a longer wait, the worker honours it. Other work continues.

## Read a waiting job

A screenshot marked **awaiting review** waits for you. [Approve it](/docs/intake/#review-phone-screenshots)
to let a worker start.

A `pending` job can be waiting for a free slot. If you see **Waiting** next
to it on the web, point to the reason to read the full text.

- **No signed-in CLI** means no live worker has reported a usable provider.
  Install one of the [agent CLIs](/docs/agent-clis/), sign in and restart the
  workers. Check that the supervisor can find the executable on its PATH.
- **Sign-in required** means that login failed on the named computer. Sign
  in there. The worker checks for a changed credential file. Restart it if
  the CLI stores credentials elsewhere.
- **Rate limited** includes a reset time in UTC. Leave the job pending.
  The worker will try again when a provider is available.
- **Three jobs ended without saving** means that provider will sit out job
  processing for 30 minutes. Check its tool permissions and the worker log.

A job that exhausts the available providers shows an error with the reasons.
Fix the cause and choose **Re-process**. This clears the failed attempts and
rebuilds the job's summaries and suggestions.

## Use two computers

Point both computers at the same Convex deployment. Give each a distinct
`OPENWORKS_MACHINE_ID` if their hostnames match. Run one copy of each worker
per computer. Each process reports its own heartbeat every minute and gets
a new boot ID each time it starts.

The worker with the higher-ranked available provider gets first choice.
If a CLI fails to save a job, that computer tries its next provider.
Another computer can then try its own copy of a CLI that failed elsewhere.
Sign-in problems and usage limits apply only to the computer that reported them.

If a computer sleeps, its claims stay valid for three minutes after its last
heartbeat. After that, another worker can recover unfinished jobs and requests.
A new boot on the same computer makes the old claims recoverable immediately.
A healthy worker can run for hours. Only claims without an owner expire after
30 minutes. An abandoned subscription run is reported as an error so you can
decide whether to trigger it again. A digest already marked for delivery
cannot be taken over.

While a CLI runs, the worker checks its row every 15 seconds. It stops the
CLI if the row disappears, is archived, finishes or changes hands. A failed
status check leaves the CLI running.

## Keep the workers running

On macOS, follow `deploy/launchd/README.md` to install both workers as
login agents. On other systems, use a supervisor that restarts a process
even after a clean exit. Check the log paths in its configuration.

Both workers check their sources once a minute. After an edit they stop
taking new work, keep sending heartbeats and wait up to 25 minutes for
active work to finish. Then they exit so the supervisor can restart them.
Restart a manually launched worker yourself. Changes to `.env.local`
also need a restart.
