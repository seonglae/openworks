# Intake

Save a link, text or a screenshot to your queue. Open the item to see the
summary when it is ready. Short notes and quotes can go straight to Insights.

In the web app choose **Add** or press **C**. Pick Newsletter, Paper, Article or
Insight, then paste a link, text or a screenshot and choose **Process**. A link to
a paper is recognised by itself, and several links at once make one item each.
You can also [use a terminal](#capture-from-a-terminal), the
[iPhone share sheet](/docs/iphone/#share-from-another-app) or
[a shortcut](/docs/iphone/#screenshots-from-a-shortcut).

## Review phone screenshots

An image you send as **Screenshot** from the iPhone share sheet or a
shortcut waits for your approval. No agent runs while it says
**awaiting review**. Choose a reading list when you share the image
to queue it right away. Images you submit with **Process** or the
terminal command also go straight to the queue.

Open **Article** on the web. On iPhone, open **More**, then **Uploads**. If you
have notifications on, you can also open the picture from the alert.
Select the picture to see it in full.

- Choose **Article** or **Paper**, then **Approve** to queue the image.
- **Decline** moves it to the article archive. Choose **Undo** to put it
  back. Later, open **Archived** in **Article** and choose **Unarchive**.
  The picture waits for your decision again.
- **Delete** asks for confirmation. It permanently removes the job and
  its images from Openworks. The picture on your phone stays where it is.

The **Article** total includes screenshots waiting for review. The
**Archived** total includes the ones you decline. Older versions of the
web and iPhone apps leave both out of their lists and totals.

If the picture fails to load or a decision fails to save, check your
connection and refresh the list before trying again.
If a new screenshot is missing from **Article**, clear any filters and
reload the tab. A waiting screenshot has no agent or score yet. If you
[host the web app separately](/docs/deploy/#use-another-host), rebuild
it after updating Convex.

If **Uploads** is missing under **More** or tapping **Screenshot waiting**
shows **Item not found**, update [Convex](/docs/deploy/) first. Then
[rebuild and reinstall the iPhone app](/docs/iphone/#build-it) with Xcode.
Until you reinstall it, you can review waiting screenshots only in
**Article** on the web.

## Newsletters from Gmail

Automatic intake is off until you add a sender.

1. Run `gws auth login` on the computer running the [main worker](/docs/workers/).
   Give it permission to read mail and mark it as read. If you run workers
   on two computers, use the same Gmail account on both.
2. In **Settings**, open **Gmail** under **Connections**, **Input**.
   Choose **Check** to confirm the connection.
3. For automatic intake, enter the email address from the newsletter's
   **From** line, without the name. Choose **Add sender**. Repeat for each
   address.

To choose messages yourself, open **Mailbox** in **Newsletter** on the web
or under **More** on iPhone. It shows up to 50 unread messages. With no
senders saved, it searches Gmail for `newsletter` or `unsubscribe`. If you
add senders, it shows only mail from those addresses, including older issues.
Opening the list leaves messages unread. Choose **read & process** to add
one to your queue and mark it as read.

With automatic intake on, the worker checks Gmail when it starts and every
ten minutes. It looks for unread mail that arrived after you added each
sender. An agent uses the sender, subject and Gmail preview to decide
whether a message is an edition.
The worker adds each edition to **Newsletter**, then marks it as read.
It leaves other messages, such as surveys and offers, unread.

If the agent cannot decide, the worker waits an hour before trying that
message again. Later mail from that sender waits too, even if you run
workers on two computers. Mail from other senders can still go through.
If an issue is missing, check the address, the Gmail connection and the
worker log. You can also paste the newsletter text into **Add** on the web.

Choose **Remove** beside an address to stop checking it. Removing the last
address turns automatic intake off. Jobs already in your queue stay there.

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

1. Once queued, the job appears as `pending`. A **Waiting** message explains
   when no worker can run it. Point to the message for the full reason.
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

| Type         | Source                                              | What you get                                                               |
| ------------ | --------------------------------------------------- | -------------------------------------------------------------------------- |
| `newsletter` | Link, text, screenshot or a message from Gmail      | Summaries of individual entries and possible edits                         |
| `paper`      | Paper link, DOI, title, pasted text or a screenshot | A summary, scores, links to related work when available and possible edits |
| `article`    | Link, text, screenshot or a feed                    | A summary, category, scores and possible edits                             |
| `insight`    | A quote, a note or a screenshot                     | Its own entry in [Insights](/docs/everyday/#insights)                      |
| `pr-fix`     | The [pull request queue](/docs/pull-requests/)      | A report on what the agent changed or why it stopped                       |

## Open an item

Select the arrow beside an item to expand it in place. **Summary** shows the
agent's work and a box for follow-up questions. **Suggestion** shows any
proposed edits. For a paper it also shows related projects and papers
when available.

Copy the address while an item is open to link to it. The link opens the
item at the top of its tab, usually on **Summary**. If you opened the item
from an edit notification, the address includes `step=suggestion`. That
link opens on **Suggestion** even if you switched to **Summary** before
copying it. Collapse the item to return to the list. Open it again from
there to copy a link to **Summary**.
A screenshot awaiting review opens on the picture and its controls.

You can also ask a [browser agent](/docs/mcp/#read-with-a-browser-agent)
to find an item and read its summaries.

In Settings, **Display language** changes the controls between English and
Korean. **Output language** controls what agents write on future runs.

The main worker asks agents to avoid em and en dashes. Before saving
their prose, Openworks replaces these dashes with commas, colons, hyphens
or tildes. This includes summaries, captions, chat replies and the
details agents add in Vocab and Insights. Paper titles, code, formulas
and URLs keep their punctuation.

If you paste a paper or add a screenshot without a link, Openworks
looks up the exact title in OpenAlex and on arXiv. The search starts
when the paper reaches `suggested` or `done`. Openworks keeps any link
you supply.

The search ignores case, accents, spacing, punctuation and formatting.
It prefers the full title. If one title lacks a subtitle, the main titles
must match exactly. Two different subtitles rule out a match. For the
same title, Openworks prefers an arXiv abstract, then an open access
page, then a DOI link.

On the web, select the paper title to open the link. Until a link is
found, the title opens your pasted text if it is still available. Once
the paper has a link, choose the document icon **View pasted text** on
the same row to see your paste.

Daily cleanup removes a long paste if the text, its summary or a link
you supplied names the paper's arXiv page. **View pasted text** then
disappears. A link found by title is not enough to remove it.

If the worker finds no link, it tries again after a week. If a service
is busy, the worker [waits before trying again](/docs/workers/).
To fix a missing or incorrect link, ask the agent in **Summary** to
check and save the source URL.

When the agent corrects a title, Openworks checks the saved OpenAlex
match again. If it belongs to another paper, Openworks replaces or
removes the match. When the agent replaces a link found by title,
Openworks clears the match and its author credits.

The paper appears as pending in **Authors**. Select the button with the
pending count to refresh the rankings. If OpenAlex is unavailable or a
record is incomplete, the paper stays pending. Try again later.

For an article or a story in a newsletter, the agent tries to read the
original page. If it cannot open the page, look in the summary for what
it could read. If you paste an article, the agent uses the whole paste
for the summary. It can look up the page for its address and pictures.

If you [share a link from an iPhone](/docs/iphone/#share-from-another-app),
open the article, paper or newsletter to see its caption under **Shared text**.
The agent uses the caption for context and tries to read the linked page
or PDF. If it cannot, the summary tells you what came from the caption.
To summarize a selection of text on its own, share it without a link and
choose a reading list. If the app adds a link, copy the text, open
**Articles** in Openworks and tap **+** to paste it.

A story can include up to two pictures and a **Takeaway** about why it
matters. The takeaway stays with the story. It does not create a note
in Insights. Openworks checks pictures after saving the text. Most load
from the publisher. Openworks saves a copy when it detects a link that
will expire. If a picture fails to load, you can still read the text.

For an arXiv paper, Openworks looks for the first usable image in the
figures on the HTML page. For other papers it checks the publisher's page
for a preview. If there is no picture, [Feed](/docs/feed/) can show
a formula from the summary. It prefers an equation on its own line.

To look for pictures on older items, run this from the checkout root.
It queues up to ten unchecked articles or newsletters, newest first.
It skips archived items.

```bash
npx convex run figures:backfillStories '{"limit":10}'
```

For older papers, use this command instead. It checks up to ten
unarchived papers, newest first. The main worker writes the labelled
points for each paper in Feed. Repeat the command for the next batch.

```bash
npx convex run figures:backfill '{"limit":10}'
```

To try again for an item with no picture, replace `<job ID>` with the
item ID from the link and run this command.

```bash
npx convex run figures:recheck '{"jobId":"<job ID>"}'
```

To check every story in the item, add `"all":true` to the same object.
This clears existing pictures first. A picture may disappear if its
source is no longer available.

## Suggested Notion edits

[Connect Notion first](/docs/configuration/#connectors) and give the
connection permission to edit the pages you want to use.

You can read summaries without Notion. Once you connect it, the worker
uses a separate agent run to suggest edits for new papers, articles and
newsletters. You can read the summary while you wait. Nothing goes into
Notion until you approve it.

The agent looks for a page about the subject. It checks each newsletter
story separately, so edits for a long issue can arrive in batches. An
edit can include one idea you can use beyond that story. An agent can
also suggest where to file a quote or note from Insights.

If you set a [vocabulary database](/docs/everyday/#vocab), an article about
an English word or phrase can suggest a **New page** there. If two
articles suggest the same title, only one proposal waits for review.
Check the title before approving. Openworks searches the workspace
again before creating the page. If the title already exists, choose
**Open in Notion** in the error message to check the page. Reject the
duplicate.

The Feed highlights the proposed text between the surrounding lines
when the agent supplies them. It shows up to two pending edits per item.
A paper with labelled points or an illustrated story with a labelled
summary shows one. Open the item and choose
**Suggestion** to see all its edits, the destination pages and any surrounding
text. You can also review a proposed placement by expanding the note in
**Insights**.

Openworks also replaces long dashes before saving a suggested Notion
edit. Check the preview, especially for quotes. Notion receives the
punctuation you see there.

Choose **Apply** in the Feed, **Approve** on the item or **Place** in Insights.
Openworks turns Markdown into Notion headings, lists, links and equations.
It inserts the edit after the matching passage, even inside a list or
toggle. If the passage ends with a database or a divider between
sections, the edit goes below it. If the passage is gone, Openworks
looks for the text that follows the edit and inserts above it. If
neither matches, the edit goes after the last block of content. Any
closing divider or breadcrumb stays below it.
A new tab opens the page at the first new block when Notion supplies its
address. If your browser blocks the tab, select **Open in Notion**.
**Approve All** applies the pending edits on that item. Check each page
using the links on the item.

The worker checks the Notion token before starting the agent. If the
check or the agent fails, the worker tries once more after five minutes,
then stops. [Reconnect Notion](/docs/configuration/#connectors) if the
token expired. If no page fits, check which pages the connection can read.
Choose **Retry** under **Suggestion** on the web to try again without
replacing the summary. For a failed newsletter, the worker picks up
where it stopped.

If Notion asks Openworks to slow down, Openworks waits and retries the
request up to four times. If an edit fails, the item says why and the
edit stays there to try again. **Approve All** skips edits that succeeded.
If an edit has an invalid page ID, you can reject it and apply the
other edits on the item.
If the page is [excluded in Settings](/docs/configuration/#connectors),
reject the edit or allow writes to that page before trying again.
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

### Check older items

Items you added without a connection stay as they are. To check them,
run this from the checkout root with your [service key](/docs/auth/#the-service-key).

```bash
npx convex run notionPush:requestAll '{"type":"paper","serviceKey":"<your service key>"}'
```

Use `article` or `newsletter` for those lists. Each call checks up to ten
jobs and skips archived items. If `next` has a value, pass it as `cursor`
on the next call. Stop when `next` is `null`. Add `"redo":true` to include
failed attempts and items with no matching page.

## Filter a reading list

On the web, open **Newsletter**, **Paper** or **Article**. The total counts
all matching items, including those you have not scrolled to yet. Choose
**Archived** to see items you have put away.

Choose an agent name to see the items it worked on. Choose more names to
include their items too. The number beside each name counts that agent's
items in the current list or archive. Choose a name again to remove it.
Use **✕** beside the names to show everything, including items with no
agent yet.

Open **Stats** to see charts for the agents you chose. Select a date bar
or a newsletter source to narrow the list. Choosing another date, source
or score replaces that selection and keeps the agents. Use **✕** beside
**Stats** to clear it. Copy the address to reopen the same filters.

Type in **Filter** to search titles, summaries and chats for the agents
you chose. Turn on **Detail** to search the full text too. **Results**
counts the items shown. A search across the whole list shows up to 50
matches. Clear the text to return to your chart selection or topic.

## Scoring

Agents score papers and articles out of ten. Open **Stats** to see how the
scores compare once the selected agents have at least three scores.
Choose **Archived** to see the distribution for archived items separately.

Click the curve at a score to see items with that score or higher.
Drag in either direction to select a range. Both ends count. An item
with several scores appears once if any score matches. If the curve
disappears, clear the agent filter or check the other list.

## Embeddings

The worker downloads a model on first use and runs it locally on the CPU
with ONNX. It represents summaries as lists of numbers called embeddings so
Openworks can find related material and group it by topic. This step needs
no API key.

## Read by topic

Open **Paper** or **Article**. Once the list has at least two topics,
you will see **Topics** above the search box. Each card shows a heading,
an item count and a recent title. Point to it for up to three titles.
Choose **more** to see the rest of the topics.

If you select agents, each card counts and previews only their items.
If the cards disappear, clear the agent filter to see all topics again.

Select a card to read all its items, newest first. You can copy the
address to return to that topic. Choose **Clear topic** to see the list
for the same agents. If a link opens an empty topic, clear it and check
the other cards. Similar topics can merge.

- **Archive** moves one item out of the current list. Choose **Archived**
  to see the topics for archived items and **Unarchive** to put an item
  back. Switching lists clears the topic.
- Type in the search box to search the whole current list. Choose
  **This topic only** to search within the selected topic. Turn on
  **Detail** to include the full text. **Clear search** returns to
  your topic.
- If you switch tabs, use **Back** to return to the same topic, search
  and agent filters.
- Choosing a date or score range replaces the topic. Choosing a topic
  clears the chart selection and the search. Both keep your agent filter.
- On [iPhone](/docs/iphone/#find-your-work), open **Topics** from the
  list menu.

Papers and articles have separate topics. A new item joins a topic once
the [worker](/docs/workers/) has saved an embedding for its summary.
The heading starts with a keyword. With three or more items, the worker
can ask a signed-in agent to name the topic from the titles.

If older items are missing, check that the worker is running. To group
summaries that already have embeddings, run this from the checkout root
with your [service key](/docs/auth/#the-service-key).

```bash
npx convex run topics:backfill '{"kind":"paper","serviceKey":"<your service key>"}'
```

If `isDone` is false, add `"cursor":"<returned cursor>"` to the same
object and repeat until `isDone` is true. The work runs in the background.
Use `"kind":"article"` for articles. Items already grouped with the
current model keep their topics.

## Feeds

In **Article**, choose **Feeds** to add an RSS or Atom feed. Openworks checks
enabled feeds daily and adds new entries as articles. To include existing
entries, select **register all current items now** when adding the feed.
Choose **Poll now** to check for updates or see errors before the next daily run.
