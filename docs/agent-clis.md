# Agent CLIs

Install and sign in to at least one CLI on the computer running the
[workers](/docs/workers/). Claude alone is enough. The workers use the
CLI's own login. Check your provider's plan for usage limits and charges.

| Provider name | Executable |
| ------------- | ---------- |
| `codex`       | `codex`    |
| `antigravity` | `agy`      |
| `claude`      | `claude`   |

## Why there is no API key

Openworks has no setting for a provider's key and makes no metered calls. Agents
here act by themselves, when a paper arrives or a project moves on, and a
product that billed you for each of those would have to ask first. With a
subscription you already have there is a limit instead of a price. It is also
why nobody can host Openworks for you: they would have to run your work under
their own logins.

## Provider order

| Task                             | First to last              |
| -------------------------------- | -------------------------- |
| Pasted images                    | claude, antigravity, codex |
| Pull request fixes               | codex, claude, antigravity |
| Other jobs, chats and agent runs | codex, antigravity, claude |

Set `AI_PROVIDER` to a provider name to move it to the front of each order
that includes it. The others keep their relative order. For example,
`AI_PROVIDER=claude` puts Claude first and leaves Codex second for an
article. Unknown values have no effect. A step of a [workflow](/docs/workflows/)
keeps the order it was given there.

## When a provider is unavailable

The workers check for executable files on PATH at startup. A missing CLI or
one without execute permission is skipped. If it disappears during a job,
the worker tries the next CLI. Restart after changing PATH or installing a CLI.

A usage limit lasts until the reset time printed by the CLI. If the CLI
gives no usable time, the worker waits 15 minutes. A failed login keeps that
provider out until its credential file changes or you restart the worker.
After three different jobs in a row finish without saving, the worker
pauses that provider for jobs for 30 minutes.

Both processes share `tmp/provider-outages.<machine>.json` on each computer.
Timed pauses survive restarts. You can see why a job is waiting in the web
jobs list.

## What the CLIs can do

Codex runs in a writable workspace with network access so it can fetch
sources and save results. A [pull request fix](/docs/pull-requests/)
also gives it write access to the checkout root. Claude and Antigravity
run with automatic tool approval. Use a worker account with only the access
you want to give them.

Each provider gets 30 seconds to write the optional **What to do** note
in the [digest](/docs/digest/). If none finishes in time, the worker
sends the email without the note.

When [naming a topic](/docs/intake/#read-by-topic), the worker gives each
provider 90 seconds. If a CLI takes longer, the worker stops it and tries
the next available provider. If all providers fail, the keyword stays as
the heading. The worker waits 15 minutes before trying again. Each attempt
can count toward your provider's usage limit.

The workers set no deadline for other CLI runs. Antigravity gets
`--print-timeout 0`. Embeddings run locally on the CPU through ONNX.
