# Intake

Save a link, text or a screenshot to your queue. Open the job to see the
summary when it is ready. Short notes and quotes can go straight to Insights.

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

## The pipeline

In the web app, paste outside a text field or press `c` to open the capture
sheet. Check the selected type and choose **Process**. The sheet starts
with the current tab where possible and recognises a pasted paper link.

1. A new job appears as `pending`.
2. A worker claims it by changing its status to `summarizing`. A second
   worker cannot claim the same pending job.
3. For a paper link, the worker tries to fetch the PDF and extract the text.
   It can leave downloaded files and text in the checkout's `tmp/` folder.
4. An agent CLI reads the source and saves the result. If processing fails,
   check the error on the job and the worker log before retrying.

## Types

| Type         | Source                                                  | What comes back                           |
| ------------ | ------------------------------------------------------- | ----------------------------------------- |
| `newsletter` | a link, pasted content or an unread email               | a summary of each link                    |
| `paper`      | arXiv, OpenReview, DOI, a pasted title, or a screenshot | summary, scores, keywords, related papers |
| `article`    | a link, text, a screenshot or a feed entry              | summary, category, score                  |
| `insight`    | a quote, note or screenshot                             | a separate entry in Insights              |
| `pr-fix`     | the PR queue                                            | a diff, dispatched to `codex` first       |

## Scoring

The agent scores papers and articles out of ten. Use the scores to decide
what to read first. Once a tab has at least three scores, **Score distribution**
shows how they compare. Archived jobs have a separate distribution.

## Embeddings

The worker downloads an embedding model on first use and runs it locally
on the CPU. It uses the model to find related papers and jobs.

## Feeds

Openworks checks enabled RSS and Atom feeds daily. New entries become
article jobs. When you subscribe, you can include up to 25 existing entries
or start with new entries only.
