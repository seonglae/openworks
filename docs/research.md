# Research

## Register a project

1. Open **Research**. Choose **My Research** for your own work or
   **Reviews** for work you are reviewing.
2. Enter an unused slug and a title below the diagram. The venue is optional.
   Choose **register**. Reusing a slug can update an existing project, even
   on the other board, and reset its phase.
3. Select the row to highlight its path in the diagram. Use the arrow
   beside the slug to expand the row and see the timeline, related work,
   [visibility](/docs/auth/#sharing-a-project) and comments.

## The lifecycle

Use the phase menu on the row to choose any phase on that board. A change
adds a timeline entry. Selecting the current phase again leaves the timeline
alone.

**My Research** (`own`) has 19 phases. A typical path to submission is
`ideation`, `literature`, `poc`, `exp_plan`, `design`, `setup`, `run`,
`analysis`, `writing` and `pre_submit_check`.

- Return to `writing` or choose `submit_workshop` or `submit_main`.
  Both submissions lead to `reviews`.
- From `reviews` you can go to `rebuttal` or straight to `accepted` or
  `rejected`. A rebuttal can also lead back to `writing`.
- After rejection, revisit `ideation`, `literature`, `exp_plan`, `design`,
  `analysis` or `writing`, or move on to `takeaway`. Acceptance leads to
  `takeaway`, then `slide` and `poster`.

For **Reviews** (`review`), the phases are `setup`, `lit_review`, `drafting`,
`ranking`, `submitted`, `rebuttal_audit` and `final`. From `ranking` you can
also return to `drafting`.

With [MCP](/docs/mcp/), call `get_state` with the slug. Choose a state from
`next` and call `advance` with `slug` and `state`. Pass `stateVersion` as
`expectedStateVersion` to catch intervening changes. If it is stale, read
the project again before deciding where to move. To skip steps, pass
`force: true` and choose a phase from `allStates`.

## Venues

Use `save_venue` with `researchSlug` and `venueSlug` to record a submission
target. Leave out `venueSlug` when saving a shared section or TeX file.
To adapt it, use `fork_section` or `fork_tex` with the destination's
`toVenueSlug`. The copy changes independently.
[Check both revisions before forking](/docs/content-integrity/#copy-between-venues).
Use `includeAllVenues: true` with `list_sections` or `list_tex` to see all
versions side by side.

## Phase inference

**infer phases all** queues every project on the selected board except
those being deleted.
The [agent worker](/docs/workers/) looks for folders under `~/Projects`
on its computer. It tries variations of each slug and can fall back to
the first folder matching the slug's first four characters. Check folder
names first. The worker uses the folder listing and recent Git history
and can change the phase automatically.

Look for `phase-infer` entries in the timeline. They leave existing entries
intact. The worker accepts up to 200 history entries per result. The
server allows up to 256 entries and 128 KiB of serialized history.
A change to the project's kind or phase after queuing invalidates
the result, even if you move back. An interrupted run can be reclaimed
when its worker's claim expires. If nothing changes, check the agent worker
log for a missing folder or stale result. Correct the phase manually or
request a fresh inference.

## Related work

Expand the row to see related papers, articles and plan items. Select a
paper or article to open it. The app looks for similar summaries and plan
items separately. Each list uses the score cutoff for its own search.
The number in each heading counts only the matches shown below it.

If no paper or article scores high enough to appear, the app tries
matching words from the project's title, notes and keywords. It also
tries word matching for plan items if the first search finds none.

If you see **Add keywords to find papers**, choose **edit** beside
**keywords**. Enter terms separated by commas and choose **save**.
