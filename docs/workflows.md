# Workflows

A workflow is a graph of steps where one step's answer becomes the next
step's input. Use one when a single prompt is not enough: draft and then
check, put several agents on one question, or read a page and write a note
about it. Run it with your own input or start it from an event.

## Make one

1. Start the [main worker](/docs/workers/) with a signed-in CLI.
   Choose **Workflows**, then **New workflow**. The starter sends
   `text` to an agent and returns its summary.
2. Give it a **Name**. Select the agent to edit its **Prompt**. Keep
   `{{inputs.text}}` where the text should go.
3. Choose **Save**, then **Run**. Paste a paragraph into `text` and
   choose **Start run**. When the run says `finished`, select the
   output step to read the summary.

To add a step, choose its type under **Add**. Drag from the dot at the
bottom of one step to the top of the next. Select an unwanted connection
and choose **Delete**. **Arrange** lays out the graph from top to bottom.

Keep one input step and at least one output. Connect every step to a path
from the input. Avoid loops. Select a problem below the graph to find
the affected step or connection. Save again after editing. Each save
creates a version. The server also checks the workflows you call.

## Steps

| Step       | How to use it                                                                                                                                                                             |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `input`    | Define named values in **Inputs**, for example `{"text":{"type":"string"}}`.                                                                                                              |
| `agent`    | Choose a provider order or pin one CLI. Choose text or JSON output. For JSON you can add a schema.                                                                                        |
| `room`     | Give participants a brief. Mark one lead or let the first participant lead. Only the current lead can finish with a message starting with `FINAL:`.                                       |
| `source`   | Read a page or note.                                                                                                                                                                      |
| `sink`     | Write a page, note or project memo.                                                                                                                                                       |
| `workflow` | Choose a saved workflow and give it **Workflow inputs**. Set **Version** to pin it. A blank version uses the latest when the child starts.                                                |
| `branch`   | In **On**, enter a path like `nodes.agent.output` without braces. Enter one exact case per line. Set each outgoing connection's **Port** to its case. Connect `default` for other values. |
| `output`   | Return the incoming value. Multiple incoming results are grouped by source step ID.                                                                                                       |

A `room` needs AgentRoom, a separate program that lets agents talk in one
place. It is not released to the public yet, so leave `room` steps out
unless you already have it.

Agent steps have **Tools** off by default. Turn it on to supply the
[MCP server](/docs/mcp/#registering-it) to Codex or Claude.

In a later prompt or connector field, use `{{nodes.agent.output}}` for
the answer from the step named `agent`. To pass just part of a JSON
answer, select the connection and set **Map** to, for example,
`{"title":"article.title"}`. The next step can use `{{nodes.agent.output.title}}`.

**Join** defaults to `all`, which waits for all incoming paths to settle.
Use `any` for the first available result. An unused branch is skipped.
**On error** defaults to `stop`. Use `continue` to pass `null`, or
`error` to send an object containing the error message down a connection
whose **Port** is `error`.

## Read from and write to your tools

[Connect Notion or Obsidian](/docs/configuration/#connectors) first.
Project memos need no connector. Fill in every field for the operation.

| Where     | Step     | Operation    | Supply                                   | Result        |
| --------- | -------- | ------------ | ---------------------------------------- | ------------- |
| Notion    | `source` | `readPage`   | Page URL or ID                           | Markdown      |
| Notion    | `sink`   | `append`     | Page URL or ID and Markdown              | Page URL      |
| Notion    | `sink`   | `createPage` | Title and Markdown                       | New page URL  |
| Obsidian  | `source` | `readNote`   | Path inside the vault                    | Note text     |
| Obsidian  | `sink`   | `writeNote`  | Path, Markdown and `replace` or `append` | Relative path |
| Openworks | `sink`   | `memo`       | Project slug, title and body             | New memo ID   |

Notion and memo steps run on Convex. Notion writes respect
[page exclusions](/docs/configuration/#connectors). The `append` step
adds the text above any closing divider or breadcrumb.
For `createPage`, set the database ID in **Vocab**. On iPhone, use **Save**
under **Notion**. The [web export](/docs/everyday/#vocab) also saves the ID
and exports your expressions. To set only the ID from Convex, use
`connectors:setNotionConfig` with `databaseId` and `serviceKey`. If Notion
finds a page with the same title, follow the link in the error to check it
before choosing another title.

For Obsidian, choose the vault. If you see **No verified worker for this
vault**, start the main worker on the computer with the folder and
reconnect the vault in Settings.

## Start one from an event

The [agent worker](/docs/workers/) starts attached runs. In a saved
workflow, use **Attached to**. Choose `entity.created`, `entity.updated`,
`state.transitioned`, `comment.posted` or `job.summarized`. Choose a
target and scope, then **Attach**. Jobs always use global scope.
See [Agents](/docs/agents/#what-fires-an-event) for the exact triggers.

Events supply `prompt`, `triggerType`, `triggerEntityType`,
`triggerEntityKey`, `projectSlug` and `agentId`. Jobs add `title`,
`url` and `type` and leave `projectSlug` empty. Declare the fields you use
in **Inputs**. For example, to summarize job titles, change the starter's
inputs to `{"title":{"type":"string"}}` and its prompt to
`Summarize {{inputs.title}}`. Save before attaching it.

## Watch a run

Choose a run under **Runs** to see the version it started with. Select
a step to inspect its status, input, output or error. Use **Open child run**
for a nested workflow. For a room, use **Copy room ID** and run
`agentroom read <id>` with that ID on the computer shown.

- If an agent stays `ready`, check that a main worker has a provider from
  its list available. A room needs AgentRoom engine v1 and all its providers
  ready on the same computer.
- For **No JSON in workflow step output**, ask for JSON only or choose
  text output.
- Another eligible worker can retry a failed step. After a lost claim,
  a worker can repeat the step with the same input. Check for duplicate
  writes before retrying yourself.
- Use **Cancel run** to stop a stalled run and its active children.
  If Notion asks Openworks to wait, cancelling the run stops the next
  attempt to append text or create a page. Cancellation cannot undo a
  write already sent. Check the page before running the workflow again.

## From an agent, or in a file

Use the [MCP tools](/docs/mcp/#the-tools) to save a `workflow/v1` JSON
document as a string in `save_workflow`'s `doc` argument. Its `id` is
the slug. Pass the slug and inputs to `run_workflow`. Keep the returned
`runId` to inspect or cancel the run.

The [`@openworks/workflow`](https://www.npmjs.com/package/@openworks/workflow)
package has the JSON Schema, a validator and an engine with no dependencies,
so the same document can run in another program.
