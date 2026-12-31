# SPEC: One clear path from topic to draft

## Summary

Make the guided AI draft the one main action on every topic. The action is called Generate draft and it is offered whether or not the topic has evidence. When there is no evidence, the free preview says so, blocks the paid request and leads the creator to add it. When no AI model is connected, the studio explains how to connect one. Manual tools stay available under Work by hand, and the topic pages use plainer words.

## Motivation

A new topic page shows four ways to start: Add a source, Create draft, Production tools and Preview draft request. The guided run is the least visible, although it is the path the product is built around.

Three problems follow from this:

- A guided run can be confirmed with no source excerpts. The model then receives an instruction to use only the displayed excerpts when there are none, and the creator pays for a request that cannot produce a cited draft.
- With no model configured, the Nax-AI dialog shows only "No providers configured". The suggestion and writing panels report a generic failure.
- Labels such as "Freeze a brief first." and "Reload outputs" describe the system instead of the result.

This covers items F1, F2 and X8 and the topic part of X10 from the AI-first proposal of 31 December 2026.

## Design

### Integration

Applies to: all stories.

Read-only symbols, used as they are:

- `StudioPrepare`, `StudioBlocker` and `StudioNextAction` in `packages/contracts/src/index.ts`. `StudioBlockerCode` already contains `evidence` and `StudioNextActionKind` already contains `clarify`. No contract change is needed.
- `TopicProgress` in `packages/contracts/src/index.ts`, served by `GET /topics/progress` and read by the browser through `/api/topic-progress`.
- `rankExcerpts` in `apps/api/src/modules/topics/studio-prepare.ts`. It draws excerpts from topic claims and from the optional local catalog. A source without a claim never becomes an excerpt.

Follow the existing patterns: blockers are appended in `prepareStudio`, refused consent raises the Nest `ConflictException`, and the browser never infers success from a click.

### Evidence blocker (US-001)

Baseline: `prepareStudio` in `apps/api/src/modules/topics/studio-prepare.ts` returns no blocker for an empty `excerpts` array, and `consumeConsent` accepts that preparation.

Target: a fresh preparation, meaning one with neither `runId` nor `change`, whose ranked `excerpts` array is empty carries exactly one extra blocker, appended after the existing ones:

```text
code: "evidence"
nextAction.kind: "clarify"
nextAction.label: "Add a source"      topic has no source, or no topic exists yet
nextAction.label: "Record a claim"    topic has a source but no claim
message: "No evidence to write from. Add a source and record at least one claim from it."
```

`consumeConsent` refuses such a preparation with a conflict. An identical retry of an already accepted start is unaffected. A claim counts whatever its status, because the run already labels claim status and never verifies a claim.

### Evidence step in the preview (US-002)

For a saved topic, the preview shows the blocker message and one button with the label from `nextAction.label`. The button opens the Research section. Confirm create draft is disabled.

For a new topic that is not saved yet, there is no Research section to open. The button reads Save topic and add a source. It saves the topic once with the title, format and style of the preview, closes the dialog and opens Research for the saved topic. It does not start a run. A save error appears inside the preview, because the New topic form is hidden while the preview is open.

Social Studio's video production window (`apps/web/app/social/video.tsx`) shows the same guided run panel. There, the evidence button opens the topic's Research section in a new tab, at `/?topic=<id>&section=research`. The rest of that panel stays as it is.

### AI setup (US-003)

The Nax-AI dialog replaces "No providers configured" with a setup view:

- Heading "Connect an AI model".
- The instruction to set VEYRA_AI_PAIRS and the provider credentials on the API host, and never to enter secrets in the browser.
- A short list of what a model enables: Generate draft, idea and citation suggestions, and writing assistance. It states that every step can still be done by hand.
- A Recheck button that reads the options again. When a pair is present, the existing provider and model form and connection test appear.

The suggestion and writing panels keep their current wording for failures. When the options load correctly but hold no pair, they add "No AI model is connected. Open Nax-AI in the sidebar for setup steps."

### Next action (US-004)

`nextStep` in `apps/web/app/topic-progress.tsx` chooses one action from the first matching row:

| Order | Topic state | Label | Opens |
|---|---|---|---|
| 1 | Post or Video needs review because evidence changed | Recheck evidence | Brief |
| 2 | An output is Changes requested, In review or Draft | Existing labels: Revise, Review or Continue, then the output name | That editor |
| 3 | No Post and no Video output exists | Generate draft | Guided studio |
| 4 | Anything else | Existing labels, unchanged | Existing destination |

Row 3 does not look at sources, claims or the brief. When progress cannot be read, or holds no valid row for the topic, treat the topic as having no output. The action is then Generate draft, because opening the preview is read only.

### Where the action appears (US-004)

- Library card: the action stays in the progress block with its trailing arrow. It appears also when progress is unavailable.
- Topic page header: one primary button with the same label and no arrow, on the Overview, Research, Brief and Work by hand sections. The Overview progress block keeps its status text and loses its own button.
- While progress is loading, the header button is disabled. Progress is read in each of those four sections, so a direct link to one of them also works. It is read again when the section changes or the window regains focus. Between those moments the label may be out of date, which is accepted because each action checks current state itself.
- Editor sections (Post, Storyboard, Media, Narration, Preview and Outputs) keep their own primary action and show no header action.
- Guided studio section: no header action.
- When the Overview has read an existing run, the header label is Open draft run wherever it would otherwise be Generate draft. This includes the case where progress is unavailable.
- Archived topics show no header action, read no progress and keep their current sections.
- The rename and archive confirmation views show no header action.
- The header button Create draft is removed.

Existing unsaved-change prompts apply to every one of these actions.

### Guided panel and New topic dialog (US-005)

- Guided studio section: with no run and no open preview, the section itself offers Generate draft.
- New topic dialog: Generate draft is the primary button and replaces Preview AI draft request. Create topic keeps its name and stays the form's submit action with secondary style.
- The Overview shows the guided run panel only when a run exists or reading it failed.

Existing unsaved-change prompts apply to every one of these actions.

### Work by hand (US-005)

The Production tools button in the topic header, the Production tools button on each library card and the page heading all become Work by hand. The section address `section=generate` and the page content stay the same. When topic progress reports a Post or Video output, the Work by hand page offers Open guided draft, which opens the guided studio section. When progress is loading or unavailable, that button is absent.

### Words (US-006)

| Today | New |
|---|---|
| Freeze a brief first. | Confirm the brief to start writing. |
| Freeze brief (button) | Confirm brief |
| Freezing… | Confirming… |
| No frozen snapshots yet. | No confirmed briefs yet. |
| Brief N frozen (progress block) | Brief N confirmed |
| Reload outputs (button and messages) | Reload drafts |
| Save revision (button) | Save draft |

Other sentences the creator sees in the Brief, Outputs and guided review panels use "confirm the brief" where they say "freeze". Internal names, data attributes, CSS classes, API fields and test identifiers keep the word freeze.

### Failure Handling

Applies to: US-001, US-002, US-003, US-004.

- Consent for a fresh preparation without evidence: refuse with HTTP 409 and create no run (US-001).
- Saving the new topic fails: keep the preview open, show the existing save error, and allow another try (US-002).
- Reading the AI options again fails: show the existing "Cannot load providers" message with Recheck still available (US-003).
- Reading topic progress fails: offer Generate draft (US-004).

## Out of Scope

- Fetching or searching web pages for evidence. This is item F3 and a later spec.
- Automatic claim creation or claim verification. A claim is still recorded and verified by the creator.
- Changing how a run is saved. Saving reviewed drafts still needs a verified claim in a current brief.
- US-001 only: blocking a resumed run or a change request that has no excerpts. Those paths keep their current behaviour.
- Reporting run status in the topic progress endpoint. The library card does not know about an unsaved run.
- Social Studio pages, their labels and their quick tags, except the evidence button that US-002 adds to the video production window. These belong to SPEC-023.
- A shared app shell, new navigation, the pipeline view of a topic and the storyboard empty state. These belong to SPEC-024 and later.
- The library footer about demo storage keeps its current text.
- Choosing a provider, entering credentials or editing host configuration in the browser.
- New dependencies, database migrations and contract changes.
- README changes. The Production tools paragraphs in the root README are updated by hand on the branch before merge.

## Stories

1. **US-001: Refuse a paid draft without evidence** — `Workdir: apps/api`. No dependencies. Add the evidence blocker to fresh preparations and refuse consent for them. Give existing fixtures that start runs a synthetic catalog entry or claim.
2. **US-002: Lead the creator to evidence** — `Workdir: apps/web`. Depends on US-001. Show the evidence step in the preview for saved and new topics.
3. **US-003: Explain AI setup** — `Workdir: apps/web`. Depends on US-002. Replace the empty Nax-AI dialog with setup steps and explain the missing model in the assistance panels.
4. **US-004: Choose one next action per topic** — `Workdir: apps/web`. Depends on US-003. Make Generate draft the next action until an output exists. Show the action on library cards and in the topic header, and remove Create draft from the header.
5. **US-005: Move manual tools aside** — `Workdir: apps/web`. Depends on US-004. Rename Production tools to Work by hand, hide the empty run panel and make Generate draft the primary button in the New topic dialog.
6. **US-006: Use plain words on topic pages** — `Workdir: apps/web`. Depends on US-005. Replace the listed labels without changing behaviour, and update the tests that select by those labels.

### Context Files

**US-001**

- `apps/api/src/modules/topics/studio-prepare.ts`
- `apps/api/src/modules/topics/studio.controller.ts`
- `apps/api/test/studio-prepare.test.mjs`
- `apps/api/test/studio-http.test.mjs`

**US-002**

- `apps/web/app/studio-run.tsx`
- `apps/web/app/page.tsx`
- `apps/web/app/social/video.tsx`
- `apps/web/test/studio-run.test.mjs`
- `apps/web/test/outputs-browser.mjs`

**US-003**

- `apps/web/app/page.tsx`
- `apps/web/app/suggestion-panel.tsx`
- `apps/web/app/writing-panel.tsx`
- `apps/web/test/ai-options.test.mjs`

**US-004**

- `apps/web/app/topic-progress.tsx`
- `apps/web/app/page.tsx`
- `apps/web/app/studio-run.tsx`
- `apps/web/test/topic-workspace.test.mjs`
- `apps/web/test/outputs-browser.mjs`

**US-005**

- `apps/web/app/page.tsx`
- `apps/web/app/topic-workspace.tsx`
- `apps/web/app/studio-run.tsx`
- `apps/web/test/topic-workspace.test.mjs`
- `apps/web/test/studio-run.test.mjs`

**US-006**

- `apps/web/app/brief.tsx`
- `apps/web/app/outputs.tsx`
- `apps/web/app/studio-review.tsx`
- `apps/web/app/topic-progress.tsx`

### Creates

**US-004**

- `apps/web/test/topic-next-action.test.mjs`

### Modifies

**US-001**

- `apps/api/test/studio-prepare.test.mjs` — its `fixture` store returns no claims and most cases pass no catalog, so the consent cases "consent fences changed heads, evidence, archive, ownership and configured pair", "consent requires explicit confirmation and permits only identical requestId replay" and "one concurrent confirmation owns a preview; worker freshness and format defaults are explicit" now meet the evidence refusal. Give those cases a matching synthetic catalog entry. Do the same for "AC-8 consumeConsent rejects an expired ten-minute preview" and for the final missing-provider rejection in the replay case, so that each still fails for its own reason and not for missing evidence. Their consent, replay, concurrency and blocker assertions stay the same.
- `apps/api/test/studio-http.test.mjs` — `httpFixture` and the cases that call `prepareStudio` or the prepare route directly start runs for topics without evidence. Supply a matching synthetic catalog entry or a topic claim. Status codes and receipts asserted today stay the same.
- `apps/api/test/studio-runner.test.mjs` — `runnerFixture` prepares "Synthetic compression" without a catalog and then consumes consent, so nearly every case fails in setup. Pass a matching synthetic catalog entry to `StudioPrepareService` in the fixture, and evidence for the case that prepares a saved topic. Runner assertions stay the same.
- `apps/api/test/studio-store-cases.mjs` — `recoveryHarness` prepares "Synthetic studio" without a catalog, which breaks the "US-008 recovery" and "US-008 AC-10" cases in memory and PostgreSQL. Pass a matching synthetic catalog entry. The recovery assertions stay the same.

**US-002**

_No existing assertion breaks. New cases are added beside the current ones._

**US-003**

- `apps/web/test/ai-options.test.mjs` — "AC-11: empty choices replace the form" waits for "No providers configured". The replacement is the "Connect an AI model" heading, still with no Provider field.

**US-004**

- `apps/web/test/studio-run.test.mjs` — cases on a topic page select "Create draft", which becomes "Generate draft". "AC-11 unsaved editor blocks guided navigation away from the draft" clicks "Create draft" inside the Post editor, where no header action exists any more. It activates "Overview" instead, dismisses the discard prompt, and still asserts one prompt, the kept text and no prepare request.
- `apps/web/test/studio-review.test.mjs` — "AC-1 healthy Both reaches artifact review after one start and zero intervening clicks" clicks "Create draft". It becomes "Generate draft" with the same request counts.
- `apps/web/test/topic-workspace.test.mjs` — "Library shows independent output heads and refreshes evidence on return" expects "Review evidence →", which becomes "Recheck evidence →".

**US-005**

- `apps/web/test/studio-run.test.mjs` — New topic cases select "Preview AI draft request", which becomes "Generate draft". "AC-1 opening a topic restores observations with zero model requests" waits for the Guided studio region and "No active draft run."; it now asserts that the region is absent, while the current-run read and zero non-GET requests stay asserted.
- `apps/web/test/topic-workspace.test.mjs` — the "Generate opens a shareable topic page" cases click "Production tools" on the library card, which becomes "Work by hand" with the same address and downloads.

**US-006**

- `apps/web/test/freeze-brief.test.mjs` — selects the "Freeze brief" button. It becomes "Confirm brief". Request bodies and recovery behaviour stay the same.
- `apps/web/test/brief.test.mjs` — selects the "Freeze brief" button. It becomes "Confirm brief".
- `apps/web/test/outputs.test.mjs` — selects "Freeze a brief first." and "Reload outputs". They become "Confirm the brief to start writing." and "Reload drafts".
- `apps/web/test/storyboard-save.test.mjs` — selects "Freeze a brief first." and "Reload outputs". They become "Confirm the brief to start writing." and "Reload drafts".
- `apps/web/test/save-revision.test.mjs` — selects "Save revision", "Reload outputs" and "Freeze a brief first.". They become "Save draft", "Reload drafts" and "Confirm the brief to start writing.".
- `apps/web/test/writing-send.test.mjs` — selects "Save revision" and "Reload outputs". They become "Save draft" and "Reload drafts".
- `apps/web/test/writing-accept.test.mjs` — selects "Save revision". It becomes "Save draft".
- `apps/web/test/post-compare.test.mjs` — selects "Save revision" and "Reload outputs". They become "Save draft" and "Reload drafts".
- `apps/web/test/post-editor.test.mjs` — selects "Save revision" and "Reload outputs". They become "Save draft" and "Reload drafts".
- `apps/web/test/post-restore.test.mjs` — selects "Save revision" and "Reload outputs". They become "Save draft" and "Reload drafts".
- `apps/web/test/post-export-recovery.test.mjs` — selects "Save revision" and "Reload outputs". They become "Save draft" and "Reload drafts".
- `apps/web/test/editorial-actions.test.mjs` — selects or matches "Reload outputs". It becomes "Reload drafts".
- `apps/web/test/cut-review.test.mjs` — selects or matches "Reload outputs". It becomes "Reload drafts".
- `apps/web/test/video-preview.test.mjs` — selects or matches "Reload outputs". It becomes "Reload drafts".
- `apps/web/test/review-launch.test.mjs` — selects or matches "Reload outputs". It becomes "Reload drafts".

### Seams

- US-001 produces the `evidence` blocker and its `nextAction.label`. US-002 consumes both from the prepare response.
- US-002 owns the evidence step that US-004 leads to when a topic without evidence opens the guided studio.
- US-004 owns the header action and the progress block. US-005 changes what surrounds them and US-006 rewords the progress block.

## Acceptance Criteria

### US-001: Refuse a paid draft without evidence

- [unit] `prepareStudio` for a new topic with no catalog match returns exactly one blocker with code `evidence`.
- [unit] That blocker has next action kind `clarify` and label "Add a source".
- [unit] `prepareStudio` for a saved topic that has a source and no claim returns an `evidence` blocker labelled "Record a claim".
- [unit] `prepareStudio` for a saved topic with one open, unverified claim returns no `evidence` blocker.
- [unit] `prepareStudio` for a new topic whose title matches a catalog entry returns no `evidence` blocker.
- [unit] With no configured pair and no excerpts, the blocker codes returned for a Post topic are `setup-required` then `evidence`, in that order.
- [unit] `consumeConsent` rejects with status 409 for a fresh preparation that carries the `evidence` blocker.
- [unit] `prepareStudio` with the `runId` of an existing run and no excerpts returns no `evidence` blocker.
- [integration] `POST /studio/runs` with the token of a preparation without evidence answers 409.
- [integration] That refused request does not call `startRun` on the store.
- [integration] `POST /topics/:id/studio/runs` answers 200 after a claim is recorded on the topic and a new preparation is confirmed.

**Out of scope:** Expiry, replay, ownership and concurrent confirmation keep their existing behaviour and tests.

### US-002: Lead the creator to evidence

- [integration] When the prepare response for a saved topic carries an `evidence` blocker labelled "Record a claim", the preview shows a button named "Record a claim".
- [integration] In that preview, Confirm create draft is disabled.
- [integration] Activating "Record a claim" opens the topic with address parameter `section=research`.
- [integration] When the prepare response for an unsaved topic carries an `evidence` blocker, the preview shows a button named "Save topic and add a source".
- [integration] Activating "Save topic and add a source" twice in the same tick sends exactly one `POST /api/topics`.
- [integration] That request body holds the title, format and style shown in the preview.
- [integration] After that save succeeds, the page shows the Research section of the returned topic id.
- [integration] That journey sends no request to `/api/studio/runs`.
- [integration] When that save answers 503, the preview shows "Could not save this topic. Check the API and try again."
- [integration] After a 503, activating "Save topic and add a source" again sends a second `POST /api/topics`.
- [integration] In Social Studio's video production window, activating the evidence button opens a new tab with address parameters `topic` set to that topic id and `section=research`.

### US-003: Explain AI setup

- [integration] Opening Nax-AI with an empty pair list shows the heading "Connect an AI model".
- [integration] That setup view names VEYRA_AI_PAIRS.
- [integration] That setup view contains no input element.
- [integration] Activating Recheck after a pair is configured shows the Provider field without reopening the dialog.
- [integration] When Recheck receives a failed response, the dialog shows "Cannot load providers".
- [integration] After that failure, activating Recheck sends another options request.
- [integration] Opening Explore ideas with an empty pair list shows "No AI model is connected."
- [integration] Opening Writing assistance with an empty pair list shows "No AI model is connected."
- [integration] Opening Explore ideas when the options request fails does not show "No AI model is connected."
- [integration] Opening Writing assistance when the options request fails does not show "No AI model is connected."

### US-004: Choose one next action per topic

- [integration] A library card for a topic with no source and no output shows "Generate draft →".
- [integration] Activating that button opens the topic with address parameter `section=studio`.
- [integration] A library card whose progress request failed shows "Generate draft →".
- [integration] The topic header shows "Generate draft" when progress loads without a row for that topic.
- [integration] A topic with an evidence flag on its Post shows the header action "Recheck evidence".
- [integration] Activating "Recheck evidence" opens the Brief section.
- [integration] The Overview shows no button whose name ends with the arrow used on library cards.
- [integration] The Overview shows no button named "Create draft".
- [integration] A direct link with `section=research` for a topic with no output shows an enabled "Generate draft" header action once progress is read.
- [integration] While the progress response is pending, the header action is disabled.
- [integration] The Post editor section shows no header action.
- [integration] The rename view shows no header action.
- [integration] The Overview of an archived topic shows no header action.
- [integration] The Overview of a topic with no output and a stopped run shows the header action "Open draft run".
- [integration] With an unsaved brief direction, activating the header action keeps the typed direction when the creator returns to the Brief section.

### US-005: Move manual tools aside

- [integration] Activating "Work by hand" on a library card opens the topic with address parameter `section=generate`.
- [integration] That page shows the heading "Work by hand".
- [integration] The topic header offers a "Work by hand" button on the Overview.
- [integration] The Work by hand page of a topic with a saved Post shows "Open guided draft".
- [integration] Activating "Open guided draft" opens the guided studio section.
- [integration] The Work by hand page shows no "Open guided draft" button when the topic has no output.
- [integration] The Work by hand page shows no "Open guided draft" button when progress is unavailable.
- [integration] The Overview of a topic with no run shows no Guided studio region.
- [integration] When reading the current run answers 503, the Overview shows "Recheck run".
- [integration] Cancelling the preview in the guided studio section shows one "Generate draft" button.
- [integration] Activating that button sends a new prepare request.
- [integration] Activating "Generate draft" in the New topic dialog sends one prepare request with the typed title.
- [integration] Pressing Enter in the New topic title field sends one `POST /api/topics`.
- [integration] Pressing Enter in the New topic title field sends no prepare request.

### US-006: Use plain words on topic pages

- [integration] The Outputs editor of a topic with no brief shows "Confirm the brief to start writing."
- [integration] Activating "Confirm brief" with a valid direction and one verified claim sends one brief request.
- [integration] The Brief section of a topic with no snapshot shows "No confirmed briefs yet."
- [integration] The progress block of a topic with brief version 2 shows "Brief 2 confirmed".
- [integration] Activating "Save draft" on a changed Post sends one revision request with the typed text.
- [integration] After a failed save, the message names "Reload drafts".
- [integration] Activating "Reload drafts" reads the revisions again.
