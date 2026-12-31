# Digest

Get a daily email about your reading, projects and plans. You also get
a weekly edition on Mondays and a monthly edition on the 1st. Both
include project reports.

## Turn it on

Sign in to `gws` on a computer running the main worker. Set
`OPENWORKS_DIGEST_TO` in `.env.local` to the destination address and
restart the worker. Leave it empty to disable delivery on that computer.

`OPENWORKS_DIGEST_HOUR` sets the first local hour for delivery, from 0 to 23.
The default is 8. Set `OPENWORKS_APP_URL` to the address where you open the
app so links in the email work on other devices.

The worker checks every minute after the delivery hour. The daily edition
covers the preceding 24 hours ending at local midnight. On Monday the
weekly edition covers the preceding seven days. A computer that wakes
later on the same day can still send that day's mail.

The monthly edition covers the previous calendar month in the worker's
local time. If the computer is asleep on the 1st, it can catch up through
the 7th. Each edition arrives separately. When the 1st falls on a Monday,
you can get all three that morning.

## What you receive

On a phone, the email fits the screen. On narrow screens, each project's
phase appears below its title.

**What to do** suggests next steps in the language you chose for agent
output. The worker gives a signed-in [agent CLI](/docs/agent-clis/) the
figures from the digest, including how much you read and archived. It
leaves out titles, links and report text. Each provider gets 30 seconds
to write the note. If none finishes in time, the worker sends the rest
of the email. You also get the email without a note when there is no
activity to summarize or the worker is busy. If you never see the note,
check that an agent CLI is signed in on the computer that sends the email.

The first reading lists suggest unarchived items from the 30 days before
the period and anything new since it ended. The **Read** sections show
items from the period itself. Archive an item in the app to take it off
the recommendation list.

Until you [approve a phone screenshot](/docs/intake/#review-phone-screenshots),
it stays out of the read count and leaves room for older recommendations.
If you decline it, the digest counts it as archived.

The digest shows archived items, paper scores, reading recommendations,
research updates, plans and vocabulary due for study. It includes open
pull requests when the [GitHub connection](/docs/pull-requests/) is
available. Gmail hides the end of a message above about 102 KB, so the digest
keeps itself below that. Long lists and excerpts are shortened to fit.

If there are too many reports, the email keeps the most recent ones.
To read older reports, ask your agent to use the [MCP](/docs/mcp/)
tool `list_reports` with the project's slug as `researchSlug`. It returns
the latest 30 reports by default. Ask for a larger `limit` to see more.

**Study today** shows up to four cards. Open [Vocab](/docs/everyday/#vocab)
to review the rest. Long study and recommendation lists do not trigger
a read limit warning.

If the email says **Some entries are missing**, check the app for
reading and plans. Use `list_reports` for missing project reports.
The worker checks reading and archive totals separately for a busy period.
If the check succeeds, the agent can still compare those totals with
the previous period.
If it fails, the email warns you that those totals may be incomplete.

## If a message is missing

Check the main worker log and the latest rows from `digest:recentSends`
in Convex. Each day, week and month has its own claim. For the monthly
edition, look for `kind` set to `monthly` and the month covered in
`periodKey`. For example, the email due on January 1, 2027 uses `2026-12`.

- If Convex cannot be reached, the worker checks again on its next sweep.
- A claim without `attemptedAt` or `sentAt` means preparation is still
  open. Another worker can take over after a restart or three minutes
  without a heartbeat.
- The worker must save `attemptedAt` before calling `gws`. If it cannot
  confirm that write, it sends nothing. A saved attempt blocks another
  delivery even if the worker lost the response. Check your sent mail
  before taking any further action.
- `sentAt` records when processing ended. Check `error` as well. If
  preparation failed before the attempt, fix the problem and run
  `digest:retrySend` in Convex with the row's `kind` and `periodKey` and
  your usual owner authentication. A result of `true` clears the failed
  claim. The next sweep can send it while that period is still due.

A successful or already attempted period cannot be reset this way.
The mail service may have accepted the message even if the worker never
received confirmation.
