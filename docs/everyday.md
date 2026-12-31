# Plans, insights and the rest

## Plans

The **calendar** combines events across plans. Select a plan to jump
to its dates. Click a day, choose **+ add**, enter a title and choose
**add**. If the day already has items, the new event goes to the first
item's plan. Use **list** to check off tasks. The **map** shows recognized
cities from plan and event locations. Weather appears when the app can
match a city and get a forecast for that day.

If you see **No plans found**, start with a file. Write a `plan.md` in a
folder under your [PR root](/docs/configuration/#machine-local). The
folder's name identifies the plan. Give each day a heading that starts
with its date.

```text
---
title: Spring trip
---

## 2027-05-04 Arrival

### events

---
time: 09:30-11:00
location: Lisbon
---
Flight

### todos

- [ ] Buy a ticket
```

Then import it from the checkout root.

```bash
npx tsx scripts/sync-plans.mjs
```

It prints each plan with its number of days and items. **Importing a plan
again replaces its days and items**, including what you added in the app.

In **list**, choose **sync** beside a day to import Outlook events.
The [main worker](/docs/workers/) needs a signed-in Microsoft Graph CLI
at `~/.local/msgraph-cli/mgc` and an available agent CLI. It queries the
UTC day and includes one-off events and modified exceptions.

If the worker cannot read any calendar, **sync** turns red. Hover over it
to see **Outlook could not be read**. Check your Microsoft Graph CLI
sign-in and calendar IDs, then choose **sync** again.

An empty day still gets a check mark. If only some calendars fail, the
worker imports events from the others. For missing events, check the
worker log for calendar errors, even if you see a check mark.
See [Configuration](/docs/configuration/#optional) to change calendars.

## Insights

Paste text and choose **+ add insight**. Separate multiple entries with
blank lines. For a screenshot, paste it or choose **+ image**.

Without a Notion connection, a summary alone does not start another
agent run for Insights. The worker looks for quotes only in unarchived
newsletters and papers marked **settled** (`done`). It skips items
queued for Notion, even after you disconnect.

With Notion connected, an idea from a paper, article or newsletter can appear in its
[suggested edit](/docs/intake/#suggested-notion-edits) instead.

On the web, choose one or more agent names to see insights they worked
on. The status counts update for those agents across the whole list.
Choose a status to narrow the list further. If nothing matches, choose
**all** to clear the status and **✕** to clear the agents.

Expand an entry to read its interpretation, evaluation, tags and any
source the agent recognized. Check the wording before using a quote.
The agent can make small corrections. For an error, choose **Retry**.
If the agent suggests a Notion page, [review the placement](/docs/intake/#suggested-notion-edits).
Before you choose **Place**, compare the preview with the saved quote.
Openworks can replace a long dash with a comma or colon in the Notion
copy while keeping the dash in Insights.

On the web, you can place another quote while the first says
**Placing…**. If **Place** times out, Openworks may still be waiting
for Notion. Check the page and refresh Insights. Choosing **Place**
again during the wait won't add a second copy. Dismissing the insight
stops the next retry. It cannot undo a request already sent to Notion.

Set the root page in the Notion connection to limit where the agent
looks. If you leave it blank, you can set `NOTION_INSIGHTS_ROOT` on the
worker for Insights alone.

To import, [connect Notion](/docs/configuration/#connectors), open
**import from notion**, paste a page URL or ID and choose **import**.
The importer reads up to 2,000 top-level blocks. It takes text from
paragraphs, quotes, list items, to-dos, toggles and callouts. It skips
attribution lines starting with a long dash, duplicates and text shorter
than four characters.

## Vocab

Enter an English phrase and choose **+ add expression**. Leave both the
Japanese and meaning fields blank for the worker to fill in a meaning
and example. For **bulk import**, use one phrase per line, either
`expression` or `expression | Japanese | meaning`. Choose **import**.

Choose **start review**, then **show answer**. Grade each card **again**,
**good** or **easy**. **again** resets the schedule to tomorrow. The
first two consecutive successful grades schedule reviews one day and
then three days later. The list shows each card's due date.

Under **import from notion**, enter a database ID or the ID of a page
with child databases. Choose **import**. The importer reads up to 3,000 nonempty row titles
and skips duplicates. For export, enter a database ID beside **Notion DB**
and choose **export to Notion**. This saves the database setting and
creates a page per expression. Repeating the export can create duplicates.
If the database is [excluded in Settings](/docs/configuration/#connectors),
choose another database or allow writes before exporting.

## Diet

Choose a date. Use **+ photo** or type a food name and choose **+ log**.
The worker estimates calories, protein, carbs and fat. Check the daily
totals and the 14-day calorie chart ending on that date. If an entry
stays `pending`, check the main worker. Hover over an entry to delete it.

## Usage

See web visits, time by tab, daily totals in UTC and moves between tabs.
The app records them in your own deployment and sends them nowhere else.
To hide **Usage** or show it again, use the **Usage** switch in **Settings**.
The [iPhone app](/docs/iphone/#find-your-work) has its own switch.
Hiding the tab does not stop recording.

Choose **7d**, **30d** (default) or **90d**. Visible browser time can
count even when you are idle. If you only used the app locally, choose
**without dev** to include local sessions in the overview. This switch
does not filter the moves chart. The overview counts up to 2,000 recent
sessions. The moves chart uses up to 5,000 recent page views.

The main worker removes old usage records in batches at startup and
every six hours. The default cutoff is 180 days. Set
`OPENWORKS_USAGE_RETENTION_DAYS` on the worker to change it.
