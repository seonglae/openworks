# Intake

Save a link, text or a screenshot to your queue. Open the item to see the
summary when it is ready. Short notes and quotes can go straight to Insights.

In the web app choose **Add** or press **C**. Pick Newsletter, Paper, Article or
Insight, then paste a link, text or a screenshot and choose **Process**. A link to
a paper is recognised by itself, and several links at once make one item each.
You can also [use a terminal](#capture-from-a-terminal), the
[iPhone app](/docs/iphone/) or [a shortcut](/docs/iphone/#screenshots-from-a-shortcut).

## Capture from a terminal

After [setup](/docs/getting-started/), run `pnpm cli:install` in the Openworks
folder. It writes `~/.local/bin/openworks` and points it at this checkout.
If the installer warns about PATH, add `export PATH="$HOME/.local/bin:$PATH"`
to your shell profile and reopen your terminal. Run the installer again if
you move the checkout.

You can now run `openworks` in any folder. These examples show the output
with shortened IDs. Open the printed link to see the job in the app.

```console
$ openworks 'https://www.rfc-editor.org/rfc/rfc9110.html?utm_source=mail'
article j1 http://localhost:6001/?item=j1

$ openworks 'https://arxiv.org/abs/1706.03762'
paper j2 http://localhost:6001/?item=j2

$ openworks ./screenshot.png --title "Design notes"
article j3 http://localhost:6001/?item=j3
```

On macOS, copy a paragraph or a screenshot and save it as an insight.
The command prints the ID. Find the entry in the **Insights** tab.

```console
$ openworks --clipboard --type insight
i1
```

- `openworks add` and `openworks` do the same thing. Use `openworks -` to
  read text from a pipe. On other systems, pass an image path or pipe text
  instead of using `--clipboard`.
- Links to arXiv, DOI, OpenReview, ACL Anthology, PMLR and NeurIPS proceedings
  go to **Paper**. Other inputs go to **Article**. Use `--type article`,
  `--type paper`, `--type newsletter` or `--type insight` to choose a queue.
- A list of links creates one job per link. If you include a note or an
  image, the command keeps the links together on one job. Quote URLs so
  your shell keeps characters such as `&`. The command and the web sheet remove
  tracking parameters while keeping page IDs, search queries and paper versions.
- Pass several PNG, JPEG, GIF, WebP or HEIC files together to attach them
  to one job. With `--type insight`, each image and each paragraph separated
  by a blank line gets its own entry.
- `--dry-run` shows what would be sent without contacting Convex. Add
  `--json` for a JSON array of planned calls or saved items. Run
  `openworks --help` for the full syntax.

If a capture fails, check `OPENWORKS_SERVICE_KEY` and `CONVEX_DEPLOYMENT`
or `CONVEX_URL` in the checkout's `.env.local`. Check the queue before
retrying a batch. Earlier items may already be there. If links open the
wrong app, set [`OPENWORKS_APP_URL`](/docs/configuration/) to your web app's
address.

## Follow a job

1. The job appears as `pending`. A **Waiting** message explains when no
   worker can run it. Point to the message for the full reason.
2. A worker claims the job with its machine and boot IDs. It gives another
   live computer first choice if that computer has a higher-ranked CLI
   ready for this job. The status changes to `summarizing`.
3. The worker prepares the source. For a paper link it tries to download
   the PDF and extract its text. It can also save pasted images for the
   CLI to read. Local input files under `tmp/` can remain after the run.
4. The agent saves its results. A job can stop at `suggested` for you to
   review suggestions or finish as `done`.
5. If the CLI exits before finishing, the worker tries the next available
   provider. A full retry clears partial summaries and suggestions. A
   score or TLDR update keeps the existing summaries. Another computer
   can pick up the same job. A usage limit or a sign-in problem puts
   that CLI on hold. The job stays pending if it needs to wait.
6. When all available choices have failed, the row shows an error. Read
   the reasons, fix the problem and choose **Re-process** to start again.
   This clears the failed attempts, summaries and suggestions for that job.

See [Workers](/docs/workers/) for what happens if a computer goes to sleep.

**Re-process** leaves changes already made in Notion in place.

## Types

| Type         | Source                                              | What you get                                               |
| ------------ | --------------------------------------------------- | ---------------------------------------------------------- |
| `newsletter` | Link, text, screenshot or a message from Mailbox    | Summaries of individual entries and possible edits         |
| `paper`      | Paper link, DOI, title, pasted text or a screenshot | A summary, scores and links to related work when available |
| `article`    | Link, text, screenshot or a feed                    | A summary, category and scores                             |
| `insight`    | A quote, a note or a screenshot                     | Its own entry in [Insights](/docs/everyday/#insights)      |
| `pr-fix`     | The [pull request queue](/docs/pull-requests/)      | A report on what the agent changed or why it stopped       |

## Open an item

Select the arrow beside an item to expand it in place. **Summary** shows the
agent's work and a box for follow-up questions. For a paper, **Suggestion**
shows related projects and papers when available.

Copy the address while an item is open to link to it. The link opens the
item on **Summary** at the top of its tab. Collapse it to return to the list.
In Settings, **Display language** changes the controls between English and
Korean. **Output language** controls what agents write on future runs.

## Suggested Notion edits

[Connect Notion first](/docs/configuration/#connectors) and give the
connection permission to edit the pages you want to use.

When an agent summarizes a newsletter, it can suggest text to add to a
matching Notion page. An agent can also suggest where to file a quote or
note from Insights. If no page fits, there may be no edit to review.

The Feed shows up to two pending edits per item. Open the item and choose
**Suggestion** to see all its edits, the destination pages and any surrounding
text. You can also review a proposed placement by expanding the note in
**Insights**.

Choose **Apply** in the Feed, **Approve** on the item or **Place** in Insights.
Openworks inserts the proposed text after the matching passage. If it cannot
find that passage, it adds the text at the end of the page. A new tab opens
the page at the first new block when Notion supplies its address. If your
browser blocks the tab, select **Open in Notion**.
**Approve All** applies the pending edits on that item. Check each page
using the links on the item.

If an edit fails, the item says why and the edit stays there to try again.
Check the Notion connection and the page permissions first. If the connection
broke in the middle, look at the page too, since the text may already be there.

Choose **Reject** on an edit or **Dismiss** on a placement to see **Why reject?**
Select a reason or press its number.

1. **Wrong fact** means the proposed text is inaccurate.
2. **Not worth it** means the information adds too little to keep.
3. **Wrong place** means the text belongs on a different page.
4. **Duplicate** means the information is already there.

Openworks saves the reason with the decision. This feedback distinguishes
problems with the text from problems with its destination. Rejecting leaves
Notion unchanged. **Reject All** asks once and records the same reason on every
pending edit for that item. Press **Escape** to cancel without deciding.
If an insight has no proposed page, **Dismiss** closes it without asking why.

## Scoring

Agents score papers and articles out of ten. Open **Stats** to see how the
scores compare within that tab once there are at least three scores.
Choose **Archived** to see the distribution for archived items separately.

## Embeddings

The worker downloads a model on first use and runs it locally on the CPU
with ONNX. It represents summaries as lists of numbers called embeddings so
Openworks can find related material. This step needs no API key.

## Feeds

In **Article**, choose **Feeds** to add an RSS or Atom feed. Openworks checks
enabled feeds daily and adds new entries as articles. To include existing
entries, select **register all current items now** when adding the feed.
Choose **Poll now** to check for updates or see errors before the next daily run.
