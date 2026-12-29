# MCP server

`mcp/research-server.mjs` lets agent CLIs read and change your research projects,
workflows and reading, over stdio.

## Registering it

Run the line for each CLI you use, from the checkout:

```bash
claude mcp add --scope user openworks -- node "$PWD/mcp/research-server.mjs"
codex mcp add openworks -- node "$PWD/mcp/research-server.mjs"
```

Any other CLI needs the same two things in its MCP settings: the command `node`,
and the full path of `mcp/research-server.mjs` as its argument.

After that an agent can use the tools from any folder, which is the point: the
one working in a project elsewhere on your disk is the one that reports on it.
The agents that Openworks starts itself have the tools already.

The server takes `OPENWORKS_SERVICE_KEY` and the deployment from the checkout's
`.env.local`, so there is no key to copy into a CLI's settings.

## The tools

| What        | Tools                                                                                                        |
| ----------- | ------------------------------------------------------------------------------------------------------------ |
| Projects    | `register`, `get_state`, `advance`, `list_projects`, `timeline`                                              |
| Memos       | `save_memo`, `get_memo`, `list_memos`, `delete_memo`                                                         |
| Experiments | `save_experiment`, `get_experiment`, `list_experiments`, `delete_experiment`                                 |
| Tables      | `save_table`, `get_table`, `list_tables`, `delete_table`                                                     |
| Figures     | `save_figure`, `get_figure`, `list_figures`, `delete_figure`, `log_artifact`                                 |
| Sections    | `save_section`, `get_section`, `list_sections`, `delete_section`, `fork_section`                             |
| TeX         | `save_tex`, `get_tex`, `list_tex`, `delete_tex`, `fork_tex`                                                  |
| Venues      | `save_venue`, `get_venue`, `list_venues`, `delete_venue`                                                     |
| References  | `add_reference`, `list_references`, `list_backlinks`, `delete_reference`                                     |
| Comments    | `post_comment`, `list_comments`, `list_my_comments`, `count_comments`, `edit_comment`, `delete_comment`      |
| History     | `get_content_head`, `list_content_revisions`, `get_content_revision`                                         |
| Reports     | `save_report`, `list_reports`                                                                                |
| Agents      | `subscribe_agent`, `unsubscribe_agent`, `list_subscriptions`, `set_subscription_enabled`, `list_agent_runs`  |
| Workflows   | `list_workflows`, `get_workflow`, `save_workflow`, `run_workflow`, `get_workflow_run`, `cancel_workflow_run` |
| Reading     | `similar_articles`                                                                                           |

For memo, experiment, section and TeX writes, first call `get_*`, then pass its
`revision` as `expectedRevision` on save/delete. Forks also need the source read’s
`expectedSourceRevision`. `get_content_head` exposes the deletion tombstone token
when recreating a deleted identity. Initial creation and unversioned legacy adoption
accept version 0; once a head exists, a missing token is rejected. A stale response
requires rereading and reconciling the caller’s edits, never an automatic blind retry.
Every one of these ten write/delete/fork tool schemas exposes the token and optional
`runId`/`sourceRevisionIds` provenance fields. See [Content integrity](/docs/content-integrity/).

`post_comment` accepts run/source IDs for validated agent attribution. A worker’s
plain stdout is not evidence that an output comment was saved.

## Check that it works

Ask the agent to list your projects. If it says it has no such tool, the server did not start, and most CLIs do not mention that. Start it by hand in the checkout to see why:

```bash
node mcp/research-server.mjs
```

It should print nothing and wait. An error about a missing package means that `pnpm install` has not run there.

If the tools are there but answer `auth required`, the `OPENWORKS_SERVICE_KEY` in `.env.local` is not the one set on the deployment.
