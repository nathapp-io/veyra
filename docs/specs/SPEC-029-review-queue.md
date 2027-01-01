# SPEC: Review queue

## Summary

One page lists everything in the topics that waits for the creator: an example to check, claims to verify, drafts to read, posts, scripts and cuts to review, and work that stopped. Each row opens the place where that decision is already made today. This is the third of four parts, after [SPEC-027](SPEC-027-brand-profile.md) and [SPEC-028](SPEC-028-post-versions.md). The last one, autonomy levels, needs a place where prepared work is caught.

## Motivation

A finished draft run looks much like an untouched topic until its card is read. With many topics the creator scans every card to find the few that need them, and cannot tell a one-minute decision from a stopped run.

## Approaches

- **A page built from the shared progress read.** One request already covers every topic with the same rules as the library cards. It needs a few more fields and no table. Proposed.
- **A stored list of tasks.** Each task could carry a due date or an owner. But every save, run and decision would have to keep it in step, and a missed update would hide work or show finished work.
- **A filter on the topic library.** Smallest, but a topic with a post and a cut to review has two decisions and one card, and Social items could never join it.

## Changes to the approved design

- **Post versions are not listed.** They live only in the open composer until the creator uses them, so there is nothing stored to list.
- **Social items come later, with autonomy levels.** The social owner key is kept only in the open page. A list here would ask for it, and opening an item would ask again. Social's own Overview already shows `Due now`. The later part decides whether a tab may remember the key.

## Requirements

### R1 What waits

| Group | A row appears when | Opens |
|---|---|---|
| Check the example | The draft run waits for its example to be accepted | Draft run |
| Recheck evidence | A saved Post or script uses evidence that changed | Brief |
| Verify claims | The topic has open claims. One row with their number | Research |
| Read a draft | The draft run finished and holds a Post or script the topic has not saved. Since [SPEC-032](SPEC-032-telegram-notices.md) also once all its text is written and the Post is not saved, while narration and video are still to come | Draft run |
| Review a post or script | The latest saved revision is Draft or In review, and its evidence did not change | Post or Storyboard |
| Review a cut | The latest script is approved, its evidence did not change, and its newest finished render has no decision. Before that approval a cut cannot be decided | Preview |
| Make requested changes | The latest saved revision, or that render, has Changes requested | Post, Storyboard or Preview |
| Look at a stopped run | The draft run is blocked or failed and is not waiting for its example. Not once every output is saved and only that saved work holds the run back | Draft run |

- Groups appear in this order and only when they have rows. Within a group the newest topic comes first, as in the library.
- A topic can have several rows, one for each decision. A run gives at most one row.
- Not listed: archived topics, work in progress, a run the creator stopped, topics that nothing was started for, narration takes to listen to, and approved work.

### R2 The page

- The rail gains `Review` as its first item, at `/review`. `/` stays the topic library.
- A row shows the topic title, what is asked in a few words such as `Post r3 is ready to review`, and one link named for the action. The heading shows the number of rows that wait.
- Rows are links to addresses that exist today, such as `/?topic=…&section=post`. Nothing is decided on this page, and there is no batch approval.
- The list is read when the page opens and when the window regains focus. Reading is never a write.
- With nothing waiting the page says so and links to Topics. When the list cannot be read it says that instead, with Retry, and never claims that nothing waits. Topics whose entry is unreadable are counted in a line above the list.
- The phone bar stays at five items: Review, Topics, Brands, Social studio and Nax-AI. Archive moves to a button on the Topics page at that width. The wide rail keeps all six.

### R3 Skip for now

- `Skip for now` moves a row into a closed `Skipped` section at the end, with its number. `Bring back` returns it. Skipping changes nothing in the topic.
- A skipped row returns by itself when what it asks about changes: a new revision, status, render, run state or number of open claims.
- Skips are kept in this browser and hold ids and versions, never titles or text. If the browser cannot keep them, they last until the page closes and the page says so.
- After a skip or a return, focus moves to the next row, or to the heading when none is left.

### R4 Decisions stay where they are

- Opening a row shows the topic as it is now. If the item was handled meanwhile, the section shows its current state.
- Saving, approving and requesting changes keep their own checks against the exact revision or render shown, so an old list can never approve newer work.

### R5 The shared read

- Topic progress gains optional fields: the number of open claims, the newest finished render of the latest script with its decision, whether the run waits for its example or is held back by other saved work, and an opaque mark that changes when the run does.
- It carries no script, claim, note or reason text. Every new field is optional, so a page or API from before this change keeps working.
- The memory and PostgreSQL stores return the same rows, still in one read.
- These are hints, as on the cards. A run whose evidence changed, or a render whose media changed, may show its problem only after it is opened.

## Out of Scope

- Deciding on the page itself, batch approval, assigning, due dates and notifications.
- A number on the rail, because every page would then need this read.
- Social items and post versions, for the reasons above.
- New AI requests, database changes and dependencies.

## Known Limits

- Skips do not follow the creator to another browser or device.
- A finished run that redrafted work already saved is not listed, because the shared read cannot tell the two drafts apart. The run itself offers the save.
- A stopped run says only that it stopped. The reason is on the run itself.
- A draft row does not say whether the draft can be saved. Saving needs a confirmed brief with verified claims, and evidence that has not changed since the run started. A run that started without them must be prepared again, which writes a new draft.
- A run that waits for library footage shows as in progress in the shared read until its consent ends, so it gets no row before that.
- Requested changes to a cut stay listed while the new render runs.

## Acceptance

- Each group appears for a topic in that state, opens the right section, and disappears once handled there.
- A topic with a post and a cut to review has two rows. A cut waits only once its script is approved. Archived topics, running work and stopped-by-the-creator runs have none.
- A failed read shows Retry and never the empty message.
- A skipped row stays skipped after a reload and returns after a new revision.
- Both stores agree on the new fields, and the response contains no copy, claim text or note.
- A progress row without the new fields still shows on the cards as before.
- The page works by keyboard and at 320, 390, 1000 and 1440 px.
