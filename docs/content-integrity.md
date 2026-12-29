# Content integrity

Openworks keeps revision history for memos, experiments, sections and TeX
files. Tables, figures, venues and reports use separate save tools without
these revision checks.

## Save or delete an item

1. Use the [MCP tools](/docs/mcp/) to read the item. For example, call
   `get_memo` with `researchSlug` and `memoSlug`. Keep the numeric
   `revision` with the text you read.
2. Pass that number as `expectedRevision` to `save_memo` or `delete_memo`.
   Use the same pattern for the other three kinds.
3. Keep the returned `revision` for your next change. The `revisionId`
   identifies the stored snapshot.

If you see **Stale content revision**, read the item again, compare the
changes and merge your edit before saving. Retrying the old text with a
fresh number can overwrite someone else's changes.

New items start at revision 1. An existing item without history reads as
revision 0. Its first save, delete or fork preserves the original at 0.
A comment that triggers an agent can also create this first snapshot.
Until a history record exists you may omit the number or pass 0. After
that, even a revision of 0 must be supplied. Saving unchanged content
keeps the revision and timestamp and sends no update event.

## Read history and restore content

For `get_content_head` and `list_content_revisions`, pass `researchSlug`,
`kind` and `key`. For `memo`, `experiment` or `section`, the key is the
item's slug. For `tex`, use its path. Include `venueSlug` for a
venue-specific copy.

- `get_content_head` returns the latest record, including its **version**
  and `deleted` flag. A null result can mean the item has no history yet.
  Check the live item too.
- `list_content_revisions` returns metadata, newest first. The default is
  50 entries. Set `limit` from 1 to 100. Pass the last row's `version` as
  `beforeVersion` for the next page.
- Pass a row's `_id` or a saved `revisionId` as `id` to
  `get_content_revision` to read its `snapshot`.

Deleting an item advances its version and keeps the history. To restore
it, review the snapshot, copy the desired fields into a new save and use
the **current** head's `version` as `expectedRevision`. This also applies
when reusing a deleted item's name.

## Copy between venues

Read both the source and destination before using `fork_section` or
`fork_tex`. Use different venues. Omit `fromVenueSlug` or `toVenueSlug`
for the shared version at that end. A fork can replace an existing draft.

Pass the source's `revision` as `expectedSourceRevision` and the destination's
as `expectedRevision`. Use the deletion version for a deleted destination.
A changed copy records the source revision. If either side has changed
since your read, review both again.

## Record the sources of an edit

Supply up to 32 distinct `sourceRevisionIds` from the same project. Each
revision must exist and must not be a deletion record. With a `runId`, the
set must match the inputs saved for that run. The run must be in
`running` or `workflow` status. An attributed fork must include its source
among those inputs. See [Agents](/docs/agents/) for comment attribution.

## Storage and deletion

The backend stores encoded snapshots in 128 KiB chunks, up to 3 MiB per
encoded snapshot. A snapshot over that limit fails to save. If a read
reports an incomplete or invalid snapshot, check the stored revision and
its chunks before trying to restore it.

**Deleting the whole project permanently removes its revision history.**
Back up anything you need first. Deletion runs in batches and blocks
versioned writes. If it stops early, hover over the remaining row in
Research and use **Delete project** again to finish. If you reuse the
project slug, discard cached versions and read the new items first.
Revision numbers can repeat.
