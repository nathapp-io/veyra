# SPEC: V06 Post editor

## Summary

Continue a standalone Post or the companion Post on a Both topic, compare saved versions and restore earlier copy as a new Post revision.

## Motivation

[V05](SPEC-005-output-revisions.md) lists saved text but reopens the draft blank. A writer must copy from history to keep writing or recover an earlier version, risking loss of edits and confusion about which brief supports the copy.

## Design

### Approach

Follow the [studio reference](../ui/README.md) and [editor mock](../ui/studio.js) within Outputs. Use the existing editor and history panels. Keep Draft as the visible textarea label. Markdown describes the editable plain text format. Compare a selected older revision beside the current saved head. Stacking the pair on phones keeps the text readable. A staged restore lets the writer check the selected eligible brief and edit before Save revision.

### Failure Handling

Keep dirty text on refresh. Confirm before replacing it. A rejected save retains the staged text for a manual Reload and explicit retry. Preserve V05's eligibility and duplicate protections.

### Integration

Grounded at 4266eb7. Baselines only locate existing code. Implement the targets.

- Baseline: [OutputsPanel](../../apps/web/app/outputs.tsx) accepts topicId, format, onBack and onDirtyChange. Its load(target, manual) keeps held.draft even on first read.
- Target: same props. Retain held text first when blocked or dirty, marking it dirty exactly when it differs from the returned head. Otherwise populate clean Post drafts from the latest successful view. Preserve edits made even during loading. Keep Video behavior intact. Scope comparison by mounted topic, kind and revision ID.
- Existing helpers headText(view) and headId(view) read history[0]. Existing saveRevision() uses the active draft and selection. The [shared contracts](../../packages/contracts/src/index.ts) supply RevisionView.history with revision.id, version, text, snapshotId and entry.briefVersion and needsReview. Choices supply snapshotId and briefVersion.
- GET and POST /api/topics/:id/outputs/Post/revisions return Result<RevisionView> with ret 0 and data on success. For example, restoring r1 over r3 with Brief 2 selected stages r1 text. Save posts exactly {snapshotId: S2, expectedHeadId: P3, text: "Earlier copy"} with S2 and P3 standing for UUIDs. HTTP 201 returns history headed by r4. Compare reads saved values even during edits.

## Out of Scope

- Leave contracts, API and storage unchanged because V05 already enforces atomic head checks and snapshot eligibility.
- Exclude new retry receipts, autosave and persistent local drafts because saving stays explicit.
- Defer rich text rendering, Markdown preview and automatic diff highlighting.
- Exclude Video editing changes and topic format changes.
- Defer editorial decisions, export, AI writing and publishing to later work.
- Exclude new authentication and tenancy behavior for the private loopback pilot.
- Exclude viewing the full brief body here because revision choices carry only IDs and versions.

## Stories

1. **US-001: Continue a Post draft** — `Workdir: apps/web`. No dependencies. Extend OutputsPanel in app/outputs.tsx and app/studio.css for the mock Post editor. Exercise clean and dirty loads with the existing browser harness.
2. **US-002: Compare saved Posts** — `Workdir: apps/web`. Depends on US-001. Add an inline comparison in OutputsPanel using app/studio.css. Place controls outside the existing history row heading. Exercise the same editor with saved versions.
3. **US-003: Restore as a new draft** — `Workdir: apps/web`. Depends on US-002. Add Restore as new draft to the comparison in OutputsPanel. Stage text for the existing Save revision action. Exercise writes through the browser harness.

### Context Files

**US-001**

- `apps/web/app/outputs.tsx`
- `apps/web/test/outputs-browser.mjs`
- `apps/web/test/save-revision.test.mjs`
- `docs/ui/studio.js`
- `apps/web/test/outputs.test.mjs`

**US-002**

- `apps/web/app/outputs.tsx`
- `apps/web/test/outputs-browser.mjs`
- `apps/web/test/outputs.test.mjs`
- `docs/ui/studio.js`
- `docs/ui/README.md`

**US-003**

- `apps/web/app/outputs.tsx`
- `apps/web/test/outputs-browser.mjs`
- `apps/web/test/save-revision.test.mjs`
- `docs/ui/studio.js`
- `docs/ui/README.md`

### Creates

**US-001**

- `apps/web/test/post-editor.test.mjs`

**US-002**

- `apps/web/test/post-compare.test.mjs`

**US-003**

- `apps/web/test/post-restore.test.mjs`

### Modifies

**US-001**

- `apps/web/test/save-revision.test.mjs` — Replace the populated Post conflict fixture's empty opening assertion with Original head while preserving its dirty text and 409 recovery checks.

- `apps/web/test/outputs.test.mjs` — Scope saved Post text waits and positive history counts to [data-role="outputs-history"] because Draft now repeats the head text. Preserve exact row counts and panel-wide absence checks for stale content.

### Seams

No new exports. The stories share component state. Exercise the existing HTTP boundary by intercepting the Post request from Save revision after restoring. Repeat activation while pending to exercise the duplicate guard.

## Acceptance Criteria

### US-001: Continue a Post draft

- [integration] Opening Outputs on a Post topic shows the heading Post editor with a Standalone label.
- [integration] Opening Post on a Both topic shows the Companion post label even without a saved Video.
- [integration] Opening Post with empty history shows an empty Markdown textarea.
- [integration] Opening Post with r2 above r1 fills the Markdown textarea with r2's literal multiline source.
- [integration] Leaving a freshly populated Post through Back to topic triggers zero discard prompts.
- [integration] Without a blocked save, a successful Post Reload advancing a clean r2 to r3 replaces the editor value with r3 text.
- [integration] A delayed first Post response preserves text typed before the response arrived.
- [integration] Reload advancing to r3 while a different unsaved Post draft is held keeps that draft.
- [integration] Reload returning a head matching the held Post text permits Back to topic without a discard prompt.
- [integration] A delayed Post read after switching to Video leaves the Video editor value untouched.
- [integration] Saving edited Markdown on a standalone Post with no history sends exactly {snapshotId: S1, expectedHeadId: null, text: "# Title"} to POST /api/topics/:id/outputs/Post/revisions for selected S1 and input "# Title".
- [integration] On Both with Video head V2 and Post head P1, editing Post to "Copy" and saving with S2 selected sends exactly {snapshotId: S2, expectedHeadId: P1, text: "Copy"} to POST /api/topics/:id/outputs/Post/revisions.
- [integration] After a 409 saving clean r3 text with a different eligible brief, Reload to different r4 text retains r3 in Draft.
- [integration] After a 409 saving clean r3 with another brief and Reload to different r4 text, Back to topic prompts before discarding retained r3 text.
- [integration] At 390 px the Post editor panel sits above Revision history.

**Out of scope:** Server write serialization stays with V05 because this story uses the existing head check.

### US-002: Compare saved Posts

- [integration] Opening Post with fewer than two saved revisions offers zero Compare controls.
- [integration] Opening Post with r3, r2 and r1 offers exactly Compare r2 and Compare r1 as comparison actions.
- [integration] Activating Compare r1 by keyboard shows a read-only pair labeled r1 · Brief 1 and r3 · Brief 3 for those saved versions.
- [integration] Comparing r1 against r3 while editing unsaved text shows r3's saved text as the current side.
- [integration] Comparing r1 with multiline "<b>old</b>" source displays its literal lines as text.
- [integration] Comparing flagged r1 with unflagged r3 places Needs review only on the r1 comparison side.
- [integration] Switching from Compare r1 to Compare r2 preserves the unsaved Markdown value.
- [integration] Closing Compare r1 restores focus to its Compare r1 button.
- [integration] A successful Post Reload closes an open comparison.
- [integration] Saving a new Post successfully closes an open comparison.
- [integration] Switching to Video and back leaves the Post comparison closed.
- [integration] At 768 px the two saved Post texts appear side by side.
- [integration] At 390 px the older Post text stacks above the current text.
- [integration] At 390 px comparing a 4000-character unbroken Post keeps the page within viewport width.
- [integration] At 390 px each Compare r1 button has a touch height of at least 44 px.

### US-003: Restore as a new draft

- [integration] With selected eligible S2, Restore as new draft from flagged r1 on S1 fills the editor with r1 text after accepting discard of a dirty draft.
- [integration] Declining the discard prompt on Restore as new draft preserves the unsaved Markdown text.
- [integration] Restoring r1 over clean r3 stages its text without a discard prompt.
- [integration] Activating Restore as new draft sends zero POST requests before explicit Save revision.
- [integration] After staging different r1 text, Back to topic requests discard confirmation.
- [integration] With no selected eligible brief, Restore as new draft is disabled.
- [integration] During a pending Post Reload, Restore as new draft is disabled in the open comparison.
- [integration] During a pending Post save, Restore as new draft is disabled in the open comparison.
- [integration] After staging "Earlier copy" from r1 on S1 over r3 with S2 selected, intercept Save revision and observe exactly {snapshotId: S2, expectedHeadId: P3, text: "Earlier copy"} at POST /api/topics/:id/outputs/Post/revisions.
- [integration] Repeated Save revision activation while the restored Post request is pending produces only one POST.
- [integration] A 201 returning restored r4 above r3 through r1 displays the four returned history entries in that order with their original text.
- [integration] Saving staged text identical to the current Post head with the same snapshot sends zero POST requests.
- [integration] A 409 after saving restored text keeps that text in the Markdown editor.
- [integration] After a 409 the restored Post Save revision control remains disabled until successful manual Reload.
- [integration] After a 409 and successful Reload to P4 with S2 still selected, explicitly saving the edited restoration sends exactly {snapshotId: S2, expectedHeadId: P4, text: "Edited"} to POST /api/topics/:id/outputs/Post/revisions for input "Edited".

**Out of scope:** Atomic compare-and-set on the server and durable replay receipts remain outside this browser change because V05 already rejects stale heads.
