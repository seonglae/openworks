# Concepts

## Reading and projects

Use [Add](/docs/intake/) to send a link or text to **Newsletter**, **Paper**
or **Article**. This creates a **job** for a worker. Read the short summary
in [Feed](/docs/feed/) or open the job in its tab. Developers can also prepare
ordered lists of content for export with the [content adapters](/docs/content-management/).

Use [Research](/docs/research/) to track a longer piece of work. A project
has a title and a **slug**, the short name you use to find it again. Its
kind determines which phases you can choose. Use `own` for your research
and `review` for work you are reviewing.

## Entities

An entity is something you can link to or comment on. Use these names with
the [MCP tools](/docs/mcp/).

| Type         | What it holds                                                      |
| ------------ | ------------------------------------------------------------------ |
| `research`   | The project itself                                                 |
| `memo`       | A note with a title, text and optional tags                        |
| `experiment` | A run with status `planned`, `running`, `done` or `failed`         |
| `table`      | Results in CSV, Markdown or LaTeX                                  |
| `figure`     | Details of a figure, such as a path, URL, caption or experiment    |
| `venue`      | A submission target with details such as a deadline and page limit |
| `section`    | A draft in Markdown or LaTeX                                       |
| `tex`        | A LaTeX file identified by its path                                |

Memos, experiments, tables and figures belong to the project as a whole.
Sections and TeX files can have [separate versions for each venue](/docs/research/#venues).

## References

Use `add_reference` to link two entities in a project. Supply `researchSlug`,
`fromType`, `fromKey`, `toType` and `toKey`. Add `fromVenueSlug` or
`toVenueSlug` for a venue-specific draft. For example, link a section to
the table it describes. Use `list_references` on the section to find its
tables or `list_backlinks` on the table to find sections that cite it.

## Comments

Expand a project in **Research**. Under **Comments**, enter text and choose
**post**, or choose **reply** on a comment first. If comments are read-only,
check [Clerk sign-in](/docs/auth/).

Comments identify the author as a `user` or an `agent`. Deleting a comment
clears its text. The web thread shows `[deleted]` and keeps the replies.
The `list_comments` tool hides deleted entries unless you pass
`includeDeleted: true`.

## Events and workflows

An event can start an [agent](/docs/agents/) or a saved
[workflow](/docs/workflows/). For example, have an agent review a new
experiment, or run a series of steps when a paper gets a summary.
