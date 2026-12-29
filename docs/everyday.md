# Plans, insights and the rest

These tabs sit beside the reading queue and the research projects. Each one works by itself, and you can hide the ones you do not use in Settings.

## Plans

Trips, conferences and todos on one calendar. Each day shows its city, the weather there and the events that matter, and a map marks the places you have been.

Add an event by clicking a day. A longer plan can come from a file: write a `plan.md` in any folder under your PR root and run

```bash
node scripts/sync-plans.mjs
```

A day in that file is a heading such as `## 2026-05-04 Arrival`, with `### events` and `### todos` under it.

The sync button on a day adds that day's Outlook events. The worker reads them through Microsoft's Graph CLI, which it expects at `~/.local/msgraph-cli/mgc` and signed in, and leaves out anything that repeats. `OUTLOOK_CALENDAR_ID` and `OUTLOOK_EXTRA_CALENDAR_IDS` choose [other calendars](/docs/configuration/).

## Insights

Quotes and short thoughts. Paste one, several with a blank line between them, or a screenshot. An agent finds the author, writes what it means and what is weak about it, adds tags, and looks for the Notion page it belongs on. You decide whether it goes there.

An agent may correct the spelling of a quote. It may not reword it.

You can also bring in a whole Notion page: every block on it becomes an insight. Set `NOTION_INSIGHTS_ROOT` to keep the search for a page under one part of your workspace.

## Vocab

Words and phrases with spaced review. Type an expression and an agent adds the meaning, an example and how to say it, in the language your agents write in. **Again**, **good** and **easy** decide when a card comes back.

Paste a list to add many at once, one per line, as `expression` or `expression | Japanese | meaning`. The Notion section imports every database on a page, and exports your cards to a database you choose.

## Diet

Photograph a meal or type its name. An agent names the dish and estimates the calories, protein, carbs and fat for the portion shown. The numbers are estimates.

## Usage

Where your time in the app went: active time per tab, by day, and the moves between tabs. It is recorded in your own deployment and nowhere else. Rows are deleted after 180 days unless `OPENWORKS_USAGE_RETENTION_DAYS` says otherwise.
