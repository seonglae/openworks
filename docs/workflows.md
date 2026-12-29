# Workflows

A workflow is a graph of steps where one step's answer becomes the next step's input. Use one when a single prompt is not enough: draft and then check, put several agents on one question, or read a page and write a note about it.

You draw it once in the **Workflows** tab. After that you run it by hand, attach it to an event, or let an agent start it.

## Make one

1. Open **Workflows** and press **New workflow**. It opens with three steps, input, agent and output, and one input called `text`.
2. Click a step to edit it in the panel beside the graph. In a prompt, `{{inputs.text}}` is what the run was given, and `{{nodes.agent.output}}` is what the step called `agent` answered.
3. Add steps from the **Add** row. Drag from the edge of one step to another to connect them. **Arrange** lays everything out from top to bottom.
4. Anything that would stop it from running is listed under the graph. Click a line to go to the step it is about. **Save** works once the list is empty.
5. Press **Run**, fill in the inputs, then **Start run**.

Every save makes a new version. A run keeps the version it started with, so editing a workflow never changes a run in progress.

## Steps

| Step       | What it does                                                                                                                                                                          |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `input`    | Where the run starts, with the values you typed in.                                                                                                                                   |
| `agent`    | Sends a prompt to one agent CLI. Choose the order to try them in, or pin one. The answer is text, or JSON that you can check against a JSON Schema. **Tools** gives it the MCP tools. |
| `room`     | Puts several agents in one AgentRoom room with a brief. One of them leads, and the step ends when the lead posts a message that starts with `FINAL:`.                                 |
| `source`   | Reads from a connected place.                                                                                                                                                         |
| `sink`     | Writes to a connected place.                                                                                                                                                          |
| `workflow` | Runs another saved workflow and waits for its answer.                                                                                                                                 |
| `branch`   | Compares a value with a list of cases and follows the matching connection, or `default` when nothing matches.                                                                         |
| `output`   | The answer of the whole run.                                                                                                                                                          |

Two settings are on every step. **Join** says whether a step waits for all of its incoming connections or goes on with the first. **On error** says whether a failure stops the run, passes on an empty value, or follows a connection whose port is `error`.

A connection hands over the whole answer unless you give it a **Map**. `{"title": "article.title"}` passes one field of the answer under a new name.

A room needs AgentRoom, a separate program that lets agents talk in one place, running on the computer where the worker runs. Every CLI you give a seat to has to be signed in there. AgentRoom is not released to the public yet, so leave `room` steps out unless you already have it.

## Read from and write to your tools

Connect Notion or an Obsidian vault in Settings first. Notes on a research project need no connection.

| Where     | Step     | Operation    | You give                                    | You get back              |
| --------- | -------- | ------------ | ------------------------------------------- | ------------------------- |
| Notion    | `source` | `readPage`   | the page's link or id                       | the page as Markdown      |
| Notion    | `sink`   | `append`     | the page, and Markdown to add at the end    | the page's link           |
| Notion    | `sink`   | `createPage` | a title and Markdown                        | the new page's link       |
| Obsidian  | `source` | `readNote`   | the note's path in the vault                | the note's text           |
| Obsidian  | `sink`   | `writeNote`  | a path, Markdown, and `replace` or `append` | the path that was written |
| Openworks | `sink`   | `memo`       | a project's slug, a title and a body        | the memo's id             |

`createPage` writes into the Notion database set in the Vocab tab's Notion section. Obsidian steps run on the computer that holds the vault, and cannot leave the vault's folder.

## Start one from an event

Under a saved workflow, **Attached to** starts it by itself when something happens. Choose the event, optionally one kind of target, and whether it listens everywhere or to one project or workspace.

| Event                | When it fires                                  |
| -------------------- | ---------------------------------------------- |
| `job.summarized`     | a newsletter, paper or article has its summary |
| `entity.created`     | something is added to a research project       |
| `entity.updated`     | something in a research project changes        |
| `state.transitioned` | a research project moves to another phase      |
| `comment.posted`     | somebody comments                              |

The run receives `prompt`, `triggerType`, `triggerEntityType`, `triggerEntityKey`, `projectSlug` and `agentId`. A summarized item adds `title`, `url` and `type`. List the ones you use under **Inputs**.

An attachment is an agent subscription, so [Agents](/docs/agents/) applies to it too.

## Watch a run

Runs are listed under the workflow's name. Open one and the same graph shows each step as `ready`, `running`, `done`, `failed`, `skipped` or `cancelled`. Click a step to read exactly what went in and what came out. A room step shows the room's id, so you can read the conversation with `agentroom read <id>`.

**Cancel run** stops it. Steps have no time limit, so this is also how you end one that hangs.

## Where steps run

Agent and room steps run on a computer with a running [worker](/docs/workers/) and a CLI that is ready. With two computers, a step goes to the one that has the better CLI in its order. If it fails there, another computer that can run it gets a turn before the step counts as failed.

If a worker stops in the middle of a step, the step is started again from the same input, by that worker when it is back or by another one a few minutes later. A step that writes can therefore write twice.

## From an agent, or in a file

Six [MCP tools](/docs/mcp/) cover the same ground: `list_workflows`, `get_workflow`, `save_workflow`, `run_workflow`, `get_workflow_run` and `cancel_workflow_run`. You can ask an agent to write a workflow for you, then open it in the tab and correct it.

A workflow is a JSON document in a public format, `workflow/v1`. The [`@openworks/workflow`](https://www.npmjs.com/package/@openworks/workflow) package has its JSON Schema, a validator and an engine with no dependencies, so the same document can run in another program.

## When something is off

| What you see                                                   | What to do                                                                                                     |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| A step stays `ready`                                           | No running worker has a CLI ready for it. Start the worker, or sign in to one of the CLIs in the step's order. |
| A room step stays `ready`                                      | One computer has to have AgentRoom running and every CLI in the room signed in.                                |
| "Connect Notion or Obsidian in Settings to read content."      | The step has no connected place to choose from yet.                                                            |
| "Configure a Notion database in Settings"                      | `createPage` has no database. Set one in the Vocab tab's Notion section.                                       |
| "No verified worker for this vault. Reconnect it in Settings." | No running worker has confirmed the vault's folder. Start the worker on that computer, then reconnect.         |
| "No JSON in workflow step output"                              | The agent answered in prose. Ask for JSON only in the prompt, or change the step's output to text.             |
