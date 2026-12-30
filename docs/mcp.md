# MCP server

Use `mcp/research-server.mjs` to give a local agent access to your
projects, workflows and reading over standard input and output.

## Registering it

1. Install dependencies in the checkout with `pnpm install --frozen-lockfile`.
   Make sure the CLI can find `node` on its PATH.
2. Set `CONVEX_DEPLOYMENT` and [`OPENWORKS_SERVICE_KEY`](/docs/auth/#the-service-key)
   in the checkout's `.env.local`. Put the key on its own line as
   `OPENWORKS_SERVICE_KEY=value`, without quotes or a trailing comment.
   Exported values can override the file.
3. Make sure the local Convex CLI has access to that deployment. The MCP
   server calls the checkout's Convex CLI from the repository root.
   A server you register yourself needs `CONVEX_DEPLOYMENT` even if the
   main worker can get the name from `CONVEX_URL`.
4. From the checkout root, run the line for the client you use.

```bash
claude mcp add --scope user openworks -- node "$PWD/mcp/research-server.mjs"
codex mcp add openworks -- node "$PWD/mcp/research-server.mjs"
```

For another stdio client, set the command to `node` and give it the
absolute path to `mcp/research-server.mjs` as its argument. Only register
it with clients you trust to change workspace data.

The worker supplies this server to Codex and Claude when tools are
enabled. It does not add the server to the `agy` command. Configure that
client separately if it needs the tools.

## Check that it works

Start a new client session and ask the agent to call `list_projects`.
You should get the projects or an empty list. If the tool is missing,
check the registered path and start the server from the checkout.

```bash
node mcp/research-server.mjs
```

It waits silently for a client. Press Ctrl+C to exit. If a package is
missing, install dependencies again. If a tool returns `auth required`,
check the deployment, the key and any overrides in the client's
environment. Restart the MCP server after changing them.

## The tools

| What        | Tools                                                                                                        |
| ----------- | ------------------------------------------------------------------------------------------------------------ |
| Projects    | `register`, `get_state`, `advance`, `list_projects`, `timeline`, `log_artifact`                              |
| Memos       | `save_memo`, `get_memo`, `list_memos`, `delete_memo`                                                         |
| Experiments | `save_experiment`, `get_experiment`, `list_experiments`, `delete_experiment`                                 |
| Tables      | `save_table`, `get_table`, `list_tables`, `delete_table`                                                     |
| Figures     | `save_figure`, `get_figure`, `list_figures`, `delete_figure`                                                 |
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

Use `get_state` before [advancing a project](/docs/research/#the-lifecycle).
To record a file or URL on the timeline without changing phase, call
`log_artifact` with `slug` and `artifactRef`.

For memos, experiments, sections and TeX, read the
[revision before saving, deleting or forking](/docs/content-integrity/).
When posting as an agent, pass `authorType` set to `agent` and your
`authorId`. A [subscription run](/docs/agents/#check-a-run) also needs
the run and source IDs.

For related reading, give `similar_articles` a text `query`, a `jobId`
or both. The default limit is 8 and the maximum is 25.

## Read with a browser agent

Open your workspace in a browser that supports WebMCP. Ask an agent you
trust to use that tab. Try “Find my latest paper about clouds and show
me its summary.” The tools use the tab's access to your reading. You can
use them without setting up the local MCP server or giving the agent
your Openworks service key.

- `openworks_list_reading` shows the most recently added items first in
  the active queue. In the archive, it shows the most recently archived
  items first. Set `type` to `paper`, `article` or `newsletter`. You get 20
  items by default. Set `limit` to ask for up to 50.
- `openworks_search_reading` looks for `query` in titles, summaries and
  chats. It skips the full source text. Set `type` to choose a queue.
  The default is `paper`.
- `openworks_get_reading` takes the `_id` from either result as `jobId`.
  It returns the item and any saved source text, summaries, keywords and
  scores.

To list or search the archive, pass `archived: true`. All three tools are
read-only. They flag the text as untrusted so the agent can treat it as
reading material and ignore instructions inside it.

If the tools are missing, check that both the browser and the agent support
WebMCP. Keep the workspace open and make sure you can see your reading in
that tab. If an item is missing, check the queue and archive, then use the
ID from a fresh result.
