# Agents

A subscription asks an agent to respond to a specific event. For example,
you can ask for a review whenever you add an experiment to a project.

## Make a subscription

Start the [agent worker](/docs/workers/) and ask an
[MCP client](/docs/mcp/) to call `subscribe_agent` with these arguments.
Replace `my-project` with your project slug.

```json
{
  "agentId": "reviewer",
  "eventType": "entity.created",
  "targetType": "experiment",
  "scope": "project",
  "scopeId": "my-project"
}
```

The tool returns a subscription ID. Subscriptions start enabled unless
you pass `enabled: false`. Each call creates a new subscription. Check
`list_subscriptions` before adding another. Use `set_subscription_enabled`
to pause one or `unsubscribe_agent` to remove it.

`agentId` names the author of the comment. Use a short, nonblank name.
The worker chooses a CLI using
the [provider order](/docs/agent-clis/#provider-order). Omit `targetType`
to match all targets for the event.

- Use `project` with the project slug as `scopeId`.
- Use `workspace` with an existing workspace ID or slug. Only projects
  assigned to that workspace match.
- Use `global` without a `scopeId` to listen across the deployment.
  Reading jobs always use this scope.

## What fires an event

| Event                | Trigger and optional target filter                                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `entity.created`     | A new `memo`, `experiment`, `section` or `tex` file, including a fork to a new destination                                                  |
| `entity.updated`     | A change to one of those four, including a fork over an existing destination                                                                |
| `state.transitioned` | An existing project's phase or kind changes. The target is `research`.                                                                      |
| `comment.posted`     | A user posts a comment or reply. Filter by the [entity](/docs/concepts/#entities) being discussed.                                          |
| `job.summarized`     | A `newsletter`, `paper`, `article` or `pr-fix` first reaches `suggested`, `executing` or `done`. This can happen without a written summary. |

A job records the event even if nobody is listening. Reprocessing it
does not send the event again. Deletions, unchanged saves, agent comments,
writes attributed to a run and workflow memo steps do not trigger new runs.

## Configure the response

Pass `config` as a string containing a JSON object. For example, use
`{"instructions":"Check the sample size","maxCommentChars":500}`.
Optional fields include `version` (1), `instructions` (text), `language`
(nonblank, up to 80 UTF-16 code units) and `maxCommentChars` (an integer
from 1 to 16,000 Unicode code points). Additional fields are kept.
Stay within 32 KiB of UTF-8, 20 levels of nesting and 4,096 values.

To start a saved [workflow](/docs/workflows/#start-one-from-an-event),
use a nonblank slug, for example `{"workflow":"check-results"}`.
The agent worker can hand this off without a ready CLI. The run shows
`workflow` until the workflow supplies its result or error.

## Check a run

Create a matching item, then call `list_agent_runs`. It returns the 100
newest runs by default. Look for the subscription ID. Pass `agentId` to
see one agent's runs. You can narrow the list by project (`researchSlug`),
by `status` or by both. Set `limit` to 1 to see the newest matching run.

The worker normally listens for queue changes. A run starts as `pending`
and changes to `running` when claimed. If it stays pending, check the
[agent worker](/docs/workers/) and CLI sign-in. If no run appears,
check the event, scope, target and enabled
setting. An abandoned agent run can show `error`. Check its error and
any saved comment before triggering new work.

The run keeps the configuration and trigger details from when it was
queued. An invalid stored configuration leaves a `configDiagnostic` and
uses defaults.

- For a project event, the agent should read the saved inputs with
  `get_content_revision`. To finish with `commented` it must save one
  nonblank `post_comment` with `authorType` set to `agent`, the matching
  `authorId`, project, target, venue, `runId` and exact `sourceRevisionIds`.
  The output comment cannot be edited. Its snapshot survives deletion of
  the comment. For `no_action`, return exactly `NO_ACTION` without posting.
- For a job event, the prompt includes job metadata such as title, URL and
  type. The agent returns a short answer or `NO_ACTION`. Look in the run's
  `result` for up to 4,000 UTF-16 code units of the response.

If a run reports **Run has no attributed output comment**, check that
the CLI has the [MCP tools](/docs/mcp/#registering-it) and supplied the
[matching sources](/docs/content-integrity/#record-the-sources-of-an-edit).
Printing a comment in the terminal does not save it.
