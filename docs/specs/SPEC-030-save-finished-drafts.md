# SPEC: Save a finished draft

## Summary

A finished draft run can be saved without writing it again. The run lists every quote its drafts cite, with its source. The creator checks each one, and a single button records them as verified claims, confirms the brief and saves the chosen drafts. No AI request is made. This comes before autonomy levels, because prepared drafts are only useful when they can be kept.

## Motivation

A run may start from the installed source catalog, with nothing in the topic's Research. Saving then needs verified claims for every cited quote and a confirmed brief. Adding them changes the topic's evidence, and any change of evidence since the run started refuses the save and invalidates the draft. Preparing the run again writes a new draft, with new requests and new wording. A run that started from open claims meets the same wall as soon as one is verified.

## Approaches

- **Check the cited quotes inside the run.** The run already holds each quote, its source and where it is used. The creator checks and saves in one place, and everything is recorded together or not at all. Proposed.
- **Only stop refusing changed evidence.** Smallest. But the creator would copy up to a dozen exact quotes and links into Research by hand, and one different character would refuse the save.
- **Require verified claims before a run starts.** Prevents new cases but does nothing for finished drafts, and it moves the slowest work before the creator has seen anything worth keeping.

## Requirements

### R1 The list of quotes

- A run with a drafted Post or script shows `Check the evidence` in place of today's `Confirm evidence, then save drafts`.
- It lists each different quote once, grouped by source, with the source's title and link and which drafts use it: Brief, Post or Script. A quote that lies inside a longer cited quote of the same source is covered by the longer one, unless that would hold back a draft that does not use the longer one.
- Each quote has its own checkbox, `I checked this at the source`, never ticked in advance. There is no button that ticks all.
- A quote the topic already holds as a verified claim shows `Already verified` and needs no tick. One it holds as disputed says so, cannot be ticked, and links to Research. A claim with exactly the quoted words decides before a claim that only contains them, and a dispute before a verified twin.
- Links open in a new tab. Veyra never visits them and never says that a source was checked by itself.
- Ticks last until the page closes. Leaving with unsaved ticks asks first, like other unsaved work.

### R2 What can be saved

- Every draft rests on the Brief, so a draft can be saved once the quotes of the Brief and its own quotes are all checked or already verified. Until then the page names how many are left for each chosen draft.
- Nothing is saved while the run is still writing, because its consent named the evidence it started from.
- A script still needs its finished video, as today. A Post can be saved without it, also from a run that stopped later.
- A quote the creator cannot confirm stays unticked. The page then offers what exists today: request a change, which uses AI requests, or stop the run.

### R3 One button

- `Save checked drafts` first shows what will be recorded: the number of sources and verified claims to add, the brief to confirm with the draft's own main answer as its direction, and the drafts to save.
- Confirming does all of it as one change. If any part is refused, nothing is recorded.
- A source or claim the topic already has is used again and not added twice. A new claim's text is the exact quote. An open claim with that text becomes verified.
- A current brief that already holds every needed claim is used as it is. Otherwise a new brief version is confirmed from the topic's verified claims.
- Repeating the same confirmation returns the first result and records nothing twice.
- Saved drafts are still drafts. Reviewing and approving them stays a separate decision.

### R4 When evidence changed since the run

- Sources, claims or briefs that changed since the run started no longer refuse a save by themselves. Every cited quote is checked against the topic's verified claims at that moment instead.
- A save is still refused when the topic's title, format or style changed since the run was prepared, when another Post or script was saved since, when the topic was archived, when the run was stopped, or when a cited claim is disputed.
- After the save the run continues from the evidence as it is now, so approving and later corrections work without preparing it again.
- Changed evidence still stops a run that is being written, and still needs a new consent before any AI request.

### R5 Safety

- Only the creator's ticks verify a claim. The server records exactly the quotes named in the confirmation, and refuses one the run does not cite.
- The confirmation names the run's version and the drafts shown, so a page left open cannot save newer or older wording.
- Both stores behave alike. Backups need no change, because sources, claims, briefs and revisions keep their form.
- Errors and logs never repeat quotes, links or draft text.

## Out of Scope

- New AI requests, database changes and dependencies.
- Visiting a source, comparing a quote with the live page, or judging whether a draft reads its quote fairly.
- Saving a run that was stopped, or one whose drafts were invalidated by a correction.
- Batch saving over several topics.

## Known Limits

- A tick records that the creator checked the quote. Veyra cannot tell whether they did.
- Quotes from the catalog were copied when it was made. A page may have changed since.
- A draft may use a correct quote for a claim it does not support. The review of the draft has to catch that.

## Acceptance

- A run started with no topic evidence is saved after its quotes are ticked, with no AI request, and its text is unchanged.
- One unticked quote of the Brief keeps every draft from being saved. One unticked quote of the script still lets the Post be saved.
- Existing sources and claims are not duplicated, and a nested quote needs one tick.
- A run whose open claims were verified after it started can be saved.
- A changed title, a newer saved Post, a disputed claim and an uncited quote are each refused, and nothing is recorded.
- A failure in the middle leaves no source, claim, brief or revision behind, in both stores.
- A repeated confirmation records nothing twice.
- After a save the Post and script appear as drafts to review on the Review page, and the run can be approved.
- The list works by keyboard and at 320, 390, 1000 and 1440 px.
