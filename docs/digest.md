# Digest

Get a daily email about your reading, projects and plans. The Monday email
also has a separate weekly edition with project reports.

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

## What you receive

The digest shows archived items, paper scores, reading recommendations,
research updates, plans and vocabulary due for study. It includes open
pull requests when the [GitHub connection](/docs/pull-requests/) is
available. Gmail hides the end of a message above about 102 KB, so the digest
keeps itself below that. Long lists and excerpts are shortened to fit.

## If a message is missing

Check the main worker log and the latest rows from `digest:recentSends`
in Convex. Each daily date and weekly period has its own claim.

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
