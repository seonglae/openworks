# Feed

The web app opens on **Feed** by default. Scroll down to read one item at
a time, newest first by creation date. The browser requests batches of
12 as you scroll. If a batch has nothing to show, the browser checks for
older items automatically. You can keep reading the items already loaded
as new summaries arrive.

To hide **Feed** or show it again, use the **Feed** switch in **Settings**.
With Feed off, the web app opens the first visible tab. If you hide them
all, select **Choose tabs in Settings**. The [iPhone app](/docs/iphone/#find-your-work)
has its own switches.

## Read an item

- Unarchived newsletters, papers and articles appear when they have a
  short summary (`tldr`). Choose **Open** to read the full item in its
  tab. **Original** opens the source when there is a URL.
- A paper starts with up to two lines from the short summary. The
  [worker](/docs/workers/) reads the detailed summary and writes
  **Problem**, **Motivation**, **Method**, **Result** and **Takeaway**.
  It leaves out points the summary does not cover. You can read the
  card without connecting Notion.
- Look above the text for a figure from the paper or a preview from
  its publisher. If neither is available, you may see a screenshot you
  pasted or a key equation from the summary. The caption can arrive
  later. To check an older paper, see [pictures in a summary](/docs/intake/#open-an-item).
- Newsletters group the news under **Research**, **Industry** and
  **Science**. Empty sections stay hidden. An illustrated article can
  show **Claim**, **Evidence** and **So what**.
- Look for a picture and a **Takeaway** from a story. The caption may
  be shorter here. Select the picture to open it in a new browser tab.
  Choose **Open** for the full caption and any other pictures.
- An [insight](/docs/everyday/#insights) appears when its status is
  `suggested`, even if the agent found no Notion page for it. Look below
  the quote or screenshot for the agent's interpretation. **Open** takes
  you to Insights.
- You can review up to two suggested edits at a time. A paper with
  labelled points or an illustrated story with labels shows one.
  Open the item for the rest. The highlighted text is the proposed
  addition. When available, the lines above and below show where it fits.
  Use the check to **Apply** or the cross to **Reject** and choose a
  reason. See [Suggested Notion edits](/docs/intake/#suggested-notion-edits)
  for setup and retries.

## Clear the Feed

On the web, use **Archive** to remove a reading item, even after deciding
all its edits. To get it back, open the item's reading tab, choose
**Archived** and use **Unarchive**. For an insight, use **Dismiss** or
apply its proposed placement.

## Dashboard

In the web app, choose **Dashboard** in the sidebar or the bottom bar.
You will see three cards.

- **Productivity** compares the last seven days of newsletters and
  articles with the seven days before that. It also counts insights
  marked `suggested`, ready for you to review.
- **Research** shows paper counts and how many projects are in each
  phase. Open one of the three most recently active projects by its
  title. A comment or timeline entry counts as activity.
- **Pull requests** shows how many are open, how many have failing
  checks and how many have conflicts. A count shows `…` until GitHub
  provides the result. If it stays there, open **PRs** and refresh the
  queue. If you see an error, check your
  [GitHub settings](/docs/pull-requests/#set-up-the-queue) and choose
  **Retry**.

The weekly counts include summarized items, even after you archive
them. Each item counts from the time you added it. If nothing arrived
for over a week, **Last intake** shows the last date an item of that
kind arrived. If you expected more, check the list and your
[workers](/docs/workers/). **Partial counts** or a `+` means the
Dashboard reached its reading limit. Open the tab to see the full list.
If a link is missing, turn on that tab in **Settings**.

If you came from a [reading list](/docs/intake/#filter-a-reading-list),
use **Back** to return with the same filters.

## Keyboard shortcuts

On the web, press `?` to see the keys and the current tab order.
Press `?` again or `Esc` to close the list. Use `Shift` if your keyboard
needs it to type `?`, `/` or a number.

- Press `g` then `d` within a second to open **Dashboard**.
  Press `g` then `h` to go to the first visible tab.
- Press `1` through `9` to open the first nine visible tabs in sidebar
  order. Drag a tab to change its number. Hidden tabs take no number.
- Press `/` to filter a reading list. If there is no list filter,
  it opens **Search**.

If you switch tabs with unsaved changes in [Workflows](/docs/workflows/),
the app asks whether to discard them. This includes using **Back** or
**Forward** to switch tabs. Choose **Cancel** to stay in the editor.
To keep your changes, choose **Save** before switching tabs.

If a key does nothing, click outside the text field, close any open
dialog or leave the drawing canvas. You can also open **Search** with
`Cmd K` on Mac or `Ctrl K` elsewhere. It finds papers, articles and
newsletters by their text, and research projects, plans and your own
insights by name. A project opens directly. A plan or an insight opens
its tab.

## On the phone

The [iPhone app](/docs/iphone/) requests eight items first, then batches
of 12. It shuffles each batch. Pull down to reshuffle.
Returning after more than ten minutes in the background also reshuffles
the Feed. While a paper waits for its labelled points, you may see only
the second summary line beside an edit. Long cards show less text to keep
the controls in reach. Tap the job to read more.

Tap a picture to see it full screen. Pinch to zoom. Tap again to close.
Pictures can arrive after the text. Pull down to check again.

After you apply or reject the last edit in Feed, the phone archives the
job automatically if the worker has finished checking it. If the phone
cannot load the remaining edits, the job stays in the Feed. Only the edit
you applied or rejected disappears. Pull down to check again.

A long newsletter can have more edits on the way. If it disappears
between batches, pull down to refresh. You can choose **Archive** on
the web to stop checking the remaining stories.

## Nothing new yet

Check the item's own tab.
An item with a detailed summary can still lack the short version the Feed
uses. Look in **Archived** for items you removed.
To add something, use [Add](/docs/intake/). If it stays `pending`, check
[Workers](/docs/workers/#read-a-waiting-job).

If a new paper still shows only its short summary, check that the main
worker is running and has a signed-in CLI. If it cannot write the
labelled points, it waits 15 minutes before trying again.
