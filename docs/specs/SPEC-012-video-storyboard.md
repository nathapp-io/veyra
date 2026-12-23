# SPEC: Video storyboard

## Summary

Extend the studio's Video output so a creator can plan a short video, preview its scenes in a vertical frame and save a reviewable Video revision without changing a companion Post.

## Motivation

A plain Video draft does not show when a caption appears, how long a result stays visible or whether the narration reaches the takeaway. A private storyboard lets a creator check those choices before collecting media or running a worker.

## Design

### Approach

Follow the [studio reference](../ui/README.md) and [Video prototype](../ui/index.html#video). Use the existing Outputs surface for Video and Both. A creator selects a scene and sees its caption in a 9:16 still preview. Color highlights the comparison, Simple uses a heading and one fact, Documentary reserves space for footage with a clearly labeled placeholder. Make the controls available by keyboard and stack the preview below the editor on a phone.

Use the synthetic example from the [master plan](../MASTER-PLAN.md). Start with a 1,000 KB original, show the 600 KB conversion and report 400 KB saved (40%). End with a spoken reminder to check image quality. Preview only the creator's text. Never invent measurements or present a placeholder as evidence.

### Integration

- Baseline — apps/web/app/page.tsx passes detail.id, detail.format and navigation callbacks to OutputsPanel. Target — also pass detail.style as an optional Style from @veyra/contracts.
- Baseline — apps/web/app/outputs.tsx offers one Draft textarea per selected kind. Video keeps held text on read. Target — retain the existing plain editor and add a Video storyboard editor with the same dirty navigation guard.
- Baseline — the saved head shows revision.text in Private review and older rows show literal text. Target — display saved scenes read-only for storyboard entries in both places. Keep decisions tied to the saved head.
- Read only — apps/web/test/outputs-browser.mjs starts the built web app on a free loopback port and supplies Playwright fixtures through studio. Use synthetic topics and intercepted requests. Run the web build before browser tests.

### Storage

Keep the API contract unchanged. Use a versioned document in Video revision text. The server continues treating this as opaque text. Format validation belongs to the web editor. A future worker must independently validate its input.

### File Format

Prefix compact JSON with the literal VeyraStoryboard/1 followed by one LF. Illustrative payload after the prefix:

```json
{"style":"Color","scenes":[{"seconds":4,"line":"How much smaller?","caption":"Smaller?","note":""},{"seconds":6,"line":"Start with 1,000 KB.","caption":"1,000 KB","note":""},{"seconds":6,"line":"Convert to 600 KB.","caption":"600 KB","note":""},{"seconds":7,"line":"That saves 400 KB.","caption":"40% saved","note":"Pause"},{"seconds":7,"line":"Check the image quality.","caption":"Check quality","note":""}]}
```

Use exactly these keys and write them in example order. Accept Color, Simple or Documentary. Index the five scenes as Hook, Setup, Change, Result and Takeaway. New drafts start with the example durations and empty strings, using the topic style or Color if absent. A saved style overrides the topic default. Switching styles changes only the draft.

Require integer seconds from 1 through 90 per scene. The last line is the spoken ending. Require nonblank narration and caption on each scene. Allow empty delivery notes. Preserve whitespace. Reject NUL or unpaired surrogates in decoded strings before serialization. Limit the entire encoded document to 4,000 Unicode code points, including prefix and escapes.

### Editing and persistence

- Offer Start storyboard explicitly alongside the existing Video draft. Confirm before replacing nonempty unsaved text. Opening a plain revision leaves its saved text visible in history.
- Keep incomplete scene inputs editable in local state, including a cleared duration. Mark changes dirty across scene switches. Derive each start from preceding durations. Suppress totals for invalid durations. Only explicit Save creates a revision.
- Baseline — canSave and saveRevision validate the current draft string. Target — apply the same eligibility checks to a validated storyboard serialization in both paths. Keep Save disabled for storyboard mode until persistence is wired.
- Baseline — GET and POST /api/topics/:id/outputs/Video/revisions return Result<RevisionView>. Keep the POST body exactly {snapshotId, expectedHeadId, text}. Use the selected eligible brief and current Video head ID or null. Preserve the synchronous pending guard and unchanged text plus same brief suppression.
- Baseline — load retains held Video text. Target — hydrate clean storyboard drafts from the newest valid saved board on open and reload. A plain or unreadable head clears any clean storyboard mode. Keep dirty or blocked edits through reload. Reset after confirmed discard or successful matching save. Ignore responses belonging to abandoned sessions.

### Failure Handling

Treat absent markers, unsupported versions, malformed JSON and invalid documents as literal text. Never interpret markup. Keep legacy plain-text saving available. Invalid scene input or oversized encoding keeps the draft visible with a corrective message and prevents submission. On rejected or uncertain saves preserve the draft and block retries until a successful manual reload. Never replay a request automatically. For storyboard saves require a successful envelope and validView for the captured topic and Video with a head matching both submitted text and snapshotId. Treat a mismatch as uncertain. On recovery only clear dirty state when the returned head matches that pair and the creator has made no further changes. Preserve a still eligible selection across reload.

## Out of Scope

- Defer importing media and tracking usage rights to V13.
- Defer job queues, rendering and video export to later video features.
- Defer voice generation, audio playback and AI storyboard suggestions.
- Defer timestamped review comments and timed playback.
- Keep Post editing, approval and export rules unchanged.
- Keep the storyboard private and omit publishing.
- Keep the existing API, database schema and contracts unchanged.
- Defer custom scene counts and reordering.

## Stories

1. **US-001: Define the storyboard format** — `Workdir: apps/web`. No dependencies. Implement pure encodeStoryboard and decodeStoryboard helpers in storyboard.ts. Test with Node against the sample and boundary mutations.
2. **US-002: Open the Video editor** — `Workdir: apps/web`. Depends on US-001. Pass topic style into OutputsPanel. Mount StoryboardEditor for explicit creation or a valid saved Video head. Show seconds and treatment read-only until US-003 and US-004 respectively. Wire dirty protection and editing of lines, captions and notes. Disable storyboard Save until US-005.
3. **US-003: Edit timing and the spoken ending** — `Workdir: apps/web`. Depends on US-002. Extend StoryboardEditor with editable seconds, cumulative timing and full narration ending in Takeaway. Surface validation before saving.
4. **US-004: Preview scene treatments** — `Workdir: apps/web`. Depends on US-003. Render StoryboardPreview from current fields. Support treatment selection and responsive keyboard operation.
5. **US-005: Save and recover Video revisions** — `Workdir: apps/web`. Depends on US-004. Connect eligible serialized drafts to the existing guarded save path. Reconcile reloads and uncertain writes.
6. **US-006: Review saved scenes independently** — `Workdir: apps/web`. Depends on US-005. Use SavedStoryboard for valid Video entries in history and Private review. Exercise approval isolation on Both.

### Context Files

**US-001**

- `packages/contracts/src/index.ts`
- `apps/web/app/outputs.tsx`
- `apps/web/test/post-export.test.mjs`

**US-002**

- `apps/web/app/storyboard.ts` — created by US-001
- `apps/web/app/outputs.tsx`
- `apps/web/app/page.tsx`
- `apps/web/test/outputs-browser.mjs`
- `docs/ui/README.md`

**US-003**

- `apps/web/app/storyboard-editor.tsx` — created by US-002
- `apps/web/app/storyboard.ts` — created by US-001
- `apps/web/test/outputs-browser.mjs`
- `docs/ui/studio.js`

**US-004**

- `apps/web/app/storyboard-editor.tsx` — created by US-002
- `apps/web/app/storyboard.ts` — created by US-001
- `apps/web/test/outputs-browser.mjs`
- `apps/web/app/studio.css`
- `docs/ui/README.md`

**US-005**

- `apps/web/app/outputs.tsx`
- `apps/web/app/storyboard.ts` — created by US-001
- `apps/web/app/storyboard-editor.tsx` — created by US-002
- `apps/web/test/outputs-browser.mjs`
- `apps/web/test/save-revision.test.mjs`

**US-006**

- `apps/web/app/outputs.tsx`
- `apps/web/app/storyboard.ts` — created by US-001
- `apps/web/test/outputs-browser.mjs`
- `apps/web/test/editorial-review.test.mjs`
- `apps/web/app/studio.css`

### Creates

**US-001**

- `apps/web/app/storyboard.ts`
- `apps/web/test/storyboard-format.test.mjs`

**US-002**

- `apps/web/app/storyboard-editor.tsx`
- `apps/web/test/storyboard-editor.test.mjs`

**US-003**

- `apps/web/test/storyboard-timing.test.mjs`

**US-004**

- `apps/web/app/storyboard-preview.tsx`
- `apps/web/test/storyboard-preview.test.mjs`

**US-005**

- `apps/web/test/storyboard-save.test.mjs`

**US-006**

- `apps/web/app/saved-storyboard.tsx`
- `apps/web/test/storyboard-review.test.mjs`

### Modifies

None. Existing tests remain intact. Add production changes in the context files and new coverage in the listed test files.

### Seams

US-002 consumes US-001 via saved Video reads. US-003 preserves US-002 fields while switching scenes. US-004 previews US-003 timing. US-005 persists US-004 treatment changes. US-006 reads actual US-005 save results independently of live edits.

Use Node test files listed per story. US-002 through US-006 exercise the built studio through outputs-browser.mjs. Use the File Format example as a complete synthetic draft unless a case specifies a mutation. Use a selected eligible brief unless stated otherwise. S1 and S2 denote fixture snapshot IDs and V1 denotes a Video revision ID. encodedExample is the complete prefixed example and encodedSimpleExample substitutes Simple for Color. Run bun run build, bun run type-check, bun run lint and bun run test at the repository root for final verification.

## Acceptance Criteria

### US-001: Define the storyboard format

- [unit] Encoding the example produces exactly the specified prefix and compact JSON.
- [unit] Decoding the encoded example reproduces the complete input including notes.
- [unit] Decoding plain text, a different version or malformed JSON returns the literal-text fallback.
- [unit] Decoding a syntactically valid marked document that fails validation returns the literal-text fallback.
- [unit] Encoding refuses missing or extra keys at either object level.
- [unit] Encoding refuses a non-array or scene counts other than five.
- [unit] Encoding refuses any style outside the three listed values.
- [unit] Encoding accepts seconds at both 1 and 90.
- [unit] Encoding refuses seconds of 0, 91, 1.5 or string "5".
- [unit] Encoding refuses a non-string line, caption or note.
- [unit] Encoding refuses whitespace-only narration or caption.
- [unit] Encoding refuses a NUL or lone surrogate in a field even when JSON could escape it.
- [unit] A round trip preserves leading spaces, newlines, quotes and emoji in notes.
- [unit] Padding a note to exactly 4,000 encoded code points including one emoji succeeds.
- [unit] Adding one further ASCII character to that boundary fixture fails encoding.

### US-002: Open the Video editor

- [integration] Post offers no Start storyboard action.
- [integration] Opening Video with an ordinary text head keeps the Draft textarea editable.
- [integration] A legacy Video draft still posts the literal text "Shot".
- [integration] Starting a storyboard on Video presents Hook, Setup, Change, Result and Takeaway in order.
- [integration] Starting on Both with a Simple topic initializes Simple as the treatment.
- [integration] A Video topic missing its optional style initializes Color.
- [integration] A new storyboard matches the empty five-scene fixture defined in File Format.
- [integration] Opening the saved example on a Documentary topic selects the saved Color treatment.
- [integration] Opening the saved example populates Result with the exact saved scene object.
- [integration] A malformed marked Video head remains visible as literal history text.
- [integration] Declining Start storyboard replacement keeps the unsaved plain draft.
- [integration] Confirming replacement opens the empty storyboard.
- [integration] Editing a scene then cancelling a switch to Post retains the edited value.
- [integration] Confirming discard on Back and reopening shows the saved board without the discarded edit.
- [integration] Starting and editing sends no revision write.

### US-003: Edit timing and the spoken ending

- [integration] A new board shows durations 4, 6, 6, 7 and 7 seconds in order.
- [integration] The example shows scene starts at 0, 4, 10, 16 and 23 seconds.
- [integration] Changing Setup to 8 seconds moves Takeaway to 25 seconds.
- [integration] The same change updates total duration to 32 seconds.
- [integration] A cleared seconds input remains empty after a scene switch.
- [integration] Invalid seconds suppress the total.
- [integration] For empty, fractional, zero or 91 seconds a visible error identifies the affected beat.
- [integration] Correcting the only invalid duration restores the total.
- [integration] Editing a caption leaves narration unchanged.
- [integration] Switching away and back preserves the edited delivery note.
- [integration] The narration summary reads all five lines in order ending with the complete edited Takeaway.
- [integration] A blank Takeaway line identifies the missing spoken ending.
- [integration] A blank caption identifies the affected beat.
- [integration] A board exceeding the encoded limit displays a 4,000-character limit warning.

### US-004: Preview scene treatments

- [integration] Selecting Result shows its current caption in the preview.
- [integration] Editing that caption updates the frame before Save.
- [integration] Changing Result to 9 seconds updates its preview duration.
- [integration] Color presents the caption on a distinct highlighted comparison card.
- [integration] Simple presents the beat heading above a single caption without artwork.
- [integration] Documentary shows an explicitly labeled footage placeholder.
- [integration] Switching through all treatments preserves the draft scene values.
- [integration] At 390 and 1280 CSS pixels viewport width the frame's measured height is within two pixels of width times 16/9.
- [integration] At 390 pixels the frame stacks below the scene editor.
- [integration] A long unbroken caption causes no horizontal page overflow at 390 pixels.
- [integration] Keyboard navigation can select Takeaway.
- [integration] Keyboard navigation can select Documentary.
- [integration] An HTML-like caption appears as literal text in the preview.
- [integration] Changing treatment issues no network write.

### US-005: Save and recover Video revisions

- [integration] With no head the first explicit Save posts exactly {snapshotId:S1, expectedHeadId:null, text:encodedExample} to /api/topics/:id/outputs/Video/revisions using the selected brief S1.
- [integration] With Video head V1 and a Post head on Both, saving a style change to Simple against S2 posts exactly {snapshotId:S2,expectedHeadId:V1,text:encodedSimpleExample} to the Video revisions route.
- [integration] No eligible brief prevents Save.
- [integration] Invalid duration, missing line, blank caption or oversized document prevents a revision POST.
- [integration] Saving unchanged head text against the same snapshot sends nothing.
- [integration] Two immediate Save activations issue one POST.
- [integration] While Save is pending the storyboard cannot be edited.
- [integration] Reopening after a successful save restores every saved scene field and treatment.
- [integration] Reloading a clean board after a newer plain head removes the stale board editor.
- [integration] Rejected, lost, malformed or mismatched save responses (including wrong topic, kind, text or brief) block further submissions pending manual reload.
- [integration] Manual reload after failure keeps the draft dirty for a different head, including identical text on S1 when S2 was submitted.
- [integration] A reload matching a lost save clears the dirty navigation prompt.
- [integration] Reload after an uncertain save sends no automatic POST.
- [integration] After conflict and reload an explicit retry binds to the refreshed Video head ID.
- [integration] A late Video save response after confirmed navigation cannot replace the Post editor.

### US-006: Review saved scenes independently

- [integration] Saving the example renders all five saved beats in Private review in order.
- [integration] The saved Result displays the exact scene contents from the example.
- [integration] The review identifies the saved treatment.
- [integration] An unsaved change to Takeaway leaves the saved spoken ending intact in review.
- [integration] An older storyboard row retains its original ending after saving an edited revision.
- [integration] No valid storyboard row displays the serialization prefix.
- [integration] An older ordinary Video revision still shows literal markup.
- [integration] An unsupported storyboard version renders as literal text in Private review.
- [integration] An HTML-like note appears as literal text in the saved scene.
- [integration] A flagged storyboard retains its Needs review label.
- [integration] Submitting the saved storyboard sends exactly {revisionId: savedVideoId, status: "In review"} to POST /api/topics/:id/outputs/Video/decisions.
- [integration] Saving a corrected ending after Video approval shows Draft for the new Video revision.
- [integration] The companion Post retains Approved after the Video save.
- [integration] The approved companion Post still downloads its original Markdown after the Video save.
