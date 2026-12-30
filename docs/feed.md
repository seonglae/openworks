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

## On the phone

The [iPhone app](/docs/iphone/) requests eight items first, then batches
of 12. It shuffles each batch. Pull down to reshuffle.
Returning after more than ten minutes in the background also reshuffles
the Feed. While a paper waits for its labelled points, you may see only
the second summary line beside an edit. Long cards show less text to keep
the controls in reach. Tap the job to read more.

Tap a picture to see it full screen. Pinch to zoom. Tap again to close.
Pictures can arrive after the text. Pull down to check again.

When the phone finds no more edits after you apply or reject one in Feed,
it archives that job automatically. If the phone cannot load the remaining
edits, the job stays in the Feed. Only the edit you applied or rejected
disappears. Pull down to check again.

## Nothing new yet

Check the item's own tab.
An item with a detailed summary can still lack the short version the Feed
uses. Look in **Archived** for items you removed.
To add something, use [Add](/docs/intake/). If it stays `pending`, check
[Workers](/docs/workers/#read-a-waiting-job).

If a new paper still shows only its short summary, check that the main
worker is running and has a signed-in CLI. If it cannot write the
labelled points, it waits 15 minutes before trying again.
