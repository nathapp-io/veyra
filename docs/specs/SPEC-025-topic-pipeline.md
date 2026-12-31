# SPEC: Topic pipeline and ready-made scenes

## Summary

The topic overview shows its stages in order, each with what it holds and where it stands. An empty storyboard opens with its five scenes instead of a blank text box. Web app only. This is the second of three parts after [SPEC-024](SPEC-024-one-shell.md). SPEC-026 covers the Social composer.

## Motivation

The overview shows seven equal tiles with fixed descriptions, so it never says what exists or what is missing. An empty Storyboard section offers one box labelled "Write the revision text", although a video is always five scenes.

## Decisions of 31 December 2026

- The page reads the open topic's own research, storyboard, media, narration and preview. The shared progress data, which also feeds the topic list, stays as it is.
- There is no Generate button on each scene. Each would be a separate paid request with its own confirmation, and Generate draft already writes all five.

## Requirements

### R1 Stages in order

The overview lists Research, Brief, Post, Storyboard, Media, Narration and Preview, numbered, showing only the stages of the topic's format. A row opens its section. The list replaces the tiles and the progress strip above them. Other sections keep their tabs, and the header keeps its main button.

### R2 What each row says

| Stage | Contents | State |
|---|---|---|
| Research | `3 sources, 2 verified claims` or `No sources yet` | Ready with a verified claim, In progress with a source, otherwise Not started |
| Brief | `Brief 2 confirmed` or `Not confirmed yet` | Ready, Not started, or Needs recheck when no brief is current and an output's evidence changed |
| Post | `Revision 3` or `No post yet` | Draft, Needs review, Changes requested, Approved or Not started |
| Storyboard | `Revision 1, 5 scenes, 30 seconds`, `Revision 1, plain text` or `No storyboard yet` | As Post |
| Media | `4 of 5 scenes have media`, counting only MP4 clips for Documentary | Ready at five, In progress, Not started, or Optional for Simple with none |
| Narration | `Audio file chosen`, `3 of 5 scenes have a voice`, `1 take to listen to` or `No voice yet` | Ready, In progress or Not started |
| Preview | The render or cut review in a few words | In progress, Needs review, Changes requested, Approved, Needs attention or Not started |

- Changed evidence shows Needs recheck on Post, on Storyboard, and on Preview once a cut exists.
- Media, Narration and Preview say `Needs a saved storyboard` until one is saved.

### R3 Honest reads

- Facts from the shared progress data appear at once and are refined when the topic's own reads arrive.
- A stage that cannot be read says `Could not check` with no state, and a Retry button reads again. The other rows are unaffected.
- The list reads again when the window regains focus. Reading is never a write, and no state here authorizes an export.
- An archived topic keeps the list without states and reads nothing.

### R4 Five scenes from the start

- A Video with no saved revision opens with Hook, Setup, Change, Result and Takeaway, empty, in the topic's style. Nothing counts as unsaved until the creator changes something.
- Before the first change a short hint replaces the list of corrections, with a button to Generate draft.
- `Write as plain text instead` opens the plain editor and asks first when scenes hold unsaved work. That choice survives a reload of drafts. Start storyboard leads back.
- Saved plain text scripts open as plain text, as today. Archived topics are unchanged.

### R5 Drafts waiting in a run

Added on 31 December 2026, after the list met real topics: a finished draft run that nobody had saved left every stage at Not started.

- A stage that would say Not started, while the topic's draft run has finished that work, says `Draft ready` with `In the draft run, not saved yet`. Work in progress says `In progress` with `The draft run is on this now`. The first stage where a run stopped, by itself or by the creator, says `Needs attention` with `The draft run stopped here`. A finished run that can no longer be saved, because its inputs changed, says `Needs attention` with `Drafted, but the run needs a check first`.
- Such a row opens the draft run instead of an empty section.
- Until the run is read these rows say `Checking…`, and `Could not check` when it cannot be read. The run panel's own Recheck puts them right.
- Saved work always wins. Media, Narration and Preview follow the run only while no storyboard is saved. Research and Brief are never taken from a run. Saving a run needs verified claims and a brief the creator confirmed, so those rows keep saying what is still to do. A run that is busy or stopped before the first draft shows that on the first output row.
- The page already reads the run, so there is no extra request.

### R6 Drafts on the topic library cards

Added on 31 December 2026 for the same reason: the cards said Not started and offered Generate draft again.

- Topic progress gains an optional `run` with the status of the topic's newest draft run and whether it holds a drafted Post and Video script. It carries no text. A topic without a run has no such field.
- An output with nothing saved says `Draft ready` when the run drafted it. The first one still missing says `In progress` while the run works and `Needs attention` when it does not. A drafted output beside saved work says `Needs attention` when the run is held, because it cannot be saved as it is. These rows open the draft run.
- With nothing saved the card and the topic header offer `Open draft run` instead of Generate draft. With one output saved they offer it only for a finished run that holds the missing one. Saved work and rechecks otherwise come first, as before.
- A run reads as held when it waits for the creator to check the example, when its consent ran out, or when other work was saved since. Changed evidence and worker trouble show only after the run is opened, because the library does not run those checks.
- The line about sources and the brief is never taken from a run, like Research and Brief in R5.

## Out of Scope

- Database and dependency changes. API and contract changes beyond the optional field in R6. New AI requests.
- The section editors other than the empty storyboard, and the next action rules beyond R6.
