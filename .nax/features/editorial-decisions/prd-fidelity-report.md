# V07 Editorial decisions — PRD fidelity

**Phases run** — 1 of 9 (--phase 9: phases 1-8 skipped by request)

## Summary

**Phase 9 passed.** The [PRD](prd.json) generated with `native-codex-ds` preserves all 65 [spec criteria](../../../docs/specs/SPEC-007-editorial-decisions.md) verbatim in order. No omissions, additions or corrections. All six stories use the intended workspace and predecessor set. Five dependency edges, 26 context entries, 10 new files, one authorized test adjustment and eight feature exclusions match. No blockers, major or minor findings.

## Checks

- Story sizes are 4, 8, 15, 13, 10 and 15. Each stays within 15 criteria, 15 description bullets and five context files. US-001 retains four type-only review checks. The remaining 61 are integration checks.
- The exact US-002 authorization for apps/api/test/db/revisions.test.mjs survives in modifiedFiles. The fixture applies 0006 before the joined read and preserves the 0005 upgrade assertions. No other authorization or upstream-created context is required.
- The six interface sections agree on EditorialState, DecisionInput, RevisionEntry.editorial, EditorialDecision, recordDecision and the decisions POST. Existing readRevisions takes topic ID and kind. The new store call adds DecisionInput. The browser prefix, 201 envelope and unchanged OutputsPanel props match.
- US-005 retains the existing Needs review heading. US-006 preserves the pending kind lock and validation of topic, kind, head and outcome before clearing uncertainty. The race cases and dialog checks name their production targets.
- All eight exclusions survive at feature level without conflicting story scope. No cleanup story, removals or new dependency edges. This checks planning fidelity only.

## Criterion mapping

Numbers are one-based within each story. Each destination has identical wording and verification tag.

### US-001 — Define editorial contracts

- Spec 1 → PRD US-001 AC 1 · [review] packages/contracts/src/index.ts exports EditorialState as a discriminated union of {status:"In review"}, {status:"Approved"} and {status:"Changes requested", note:string}, with note forbidden on the first two branches.
- Spec 2 → PRD US-001 AC 2 · [review] packages/contracts/src/index.ts exports DecisionInput combining revisionId:string with EditorialState.
- Spec 3 → PRD US-001 AC 3 · [review] packages/contracts/src/index.ts extends RevisionEntry with editorial?: EditorialState.
- Spec 4 → PRD US-001 AC 4 · [review] packages/contracts/src/index.ts keeps OutputRevision limited to id, topicId, snapshotId, kind, version and text.

### US-002 — Read saved editorial state

- Spec 1 → PRD US-002 AC 1 · [integration] After applying 0006_editorial_decisions to populated 0005 data, readRevisions returns the complete original RevisionView with editorial absent on every legacy entry.
- Spec 2 → PRD US-002 AC 2 · [integration] In memory readRevisions after the first save returns a head with editorial absent.
- Spec 3 → PRD US-002 AC 3 · [integration] In PostgreSQL inserting an EditorialDecision for an unknown revisionId fails its foreign key.
- Spec 4 → PRD US-002 AC 4 · [integration] In PostgreSQL inserting a second EditorialDecision for one revisionId fails uniqueness.
- Spec 5 → PRD US-002 AC 5 · [integration] After reconnecting, readRevisions maps seeded In review and Approved rows to exactly {status:"In review"} and {status:"Approved"} on their respective entries.
- Spec 6 → PRD US-002 AC 6 · [integration] Reading a seeded Changes requested revision yields editorial {status:"Changes requested",note:"Show the math"} for that revision alone.
- Spec 7 → PRD US-002 AC 7 · [integration] Saving a newer Post over a seeded Approved Post returns the previous approval on history[1] only.
- Spec 8 → PRD US-002 AC 8 · [integration] After verification loss, readRevisions returns the affected seeded Approved entry with needsReview true and its original editorial value.

### US-003 — Serialize review transitions

- Spec 1 → PRD US-003 AC 1 · [integration] In both stores recordDecision on a clean Draft head with {revisionId:R,status:"In review"} returns the prior full view with just that entry's editorial set to {status:"In review"}.
- Spec 2 → PRD US-003 AC 2 · [integration] In both stores approving an In review head persists {status:"Approved"} on readRevisions even after mutating the returned decision object.
- Spec 3 → PRD US-003 AC 3 · [integration] In both stores requesting changes on an In review head persists {status:"Changes requested",note:"Cite source"} on readRevisions for that input.
- Spec 4 → PRD US-003 AC 4 · [integration] In both stores each transition outside Draft to In review and In review to either final state returns {conflict:true} without changing the view, including repeat submissions and final decisions.
- Spec 5 → PRD US-003 AC 5 · [integration] In both stores recordDecision for a missing topic returns null.
- Spec 6 → PRD US-003 AC 6 · [integration] In both stores recordDecision for an unsupported kind or empty history returns {conflict:true}.
- Spec 7 → PRD US-003 AC 7 · [integration] In both stores recordDecision for an older, unknown, other-topic or other-kind revisionId returns {conflict:true} without changing either history.
- Spec 8 → PRD US-003 AC 8 · [integration] In both stores every otherwise valid transition on a needsReview head returns {conflict:true} even after claim reverification.
- Spec 9 → PRD US-003 AC 9 · [integration] On an archived Both topic in either store, submitting Video leaves the approved Post view identical.
- Spec 10 → PRD US-003 AC 10 · [integration] In both stores saveRevision over either final state returns a Draft head above the unchanged decision even for identical text.
- Spec 11 → PRD US-003 AC 11 · [integration] Concurrent recordDecision submissions of one Draft in either store produce exactly one success with every loser returning conflict.
- Spec 12 → PRD US-003 AC 12 · [integration] Concurrent recordDecision approval and change request in either store leave exactly the single successful outcome on reread with the loser reporting conflict.
- Spec 13 → PRD US-003 AC 13 · [integration] A PostgreSQL recordDecision submission waiting behind a committed same-kind save returns conflict for the former head.
- Spec 14 → PRD US-003 AC 14 · [integration] A PostgreSQL recordDecision approval waiting behind committed verification loss on its supporting claim returns conflict.
- Spec 15 → PRD US-003 AC 15 · [integration] Rolling back an outer PostgreSQL transaction after successful recordDecision restores the complete prior RevisionView.

### US-004 — Expose decisions over HTTP

- Spec 1 → PRD US-004 AC 1 · [integration] With a forwarding TOPIC_STORE spy, POST /topics/:id/outputs/Post/decisions for uppercase UUIDs and In review calls recordDecision once with normalized topic ID, "Post" and {revisionId:lowercaseId,status:"In review"}.
- Spec 2 → PRD US-004 AC 2 · [integration] Injecting POST /topics/:id/outputs/Video/decisions for Approved on a submitted Video calls the store spy once with the topic ID, "Video" and {revisionId:R,status:"Approved"}.
- Spec 3 → PRD US-004 AC 3 · [integration] Injecting POST /topics/:id/outputs/Post/decisions with a padded change reason calls the store spy once with the topic ID, "Post" and {revisionId:R,status:"Changes requested",note:"Show units"} for input " Show units ".
- Spec 4 → PRD US-004 AC 4 · [integration] A successful decisions POST for each transition returns HTTP 201 with Result<RevisionView> carrying ret 0 and the complete updated view as data in both storage modes.
- Spec 5 → PRD US-004 AC 5 · [integration] GET /topics/:id/outputs/:kind/revisions after a decision returns the same view as the successful POST in each storage mode.
- Spec 6 → PRD US-004 AC 6 · [integration] A decisions POST with an invalid topic UUID, invalid revision UUID or kind outside Post and Video returns 400.
- Spec 7 → PRD US-004 AC 7 · [integration] A decisions POST with non-object JSON, missing keys, extra keys, unknown status or a note on approval or submission returns 400.
- Spec 8 → PRD US-004 AC 8 · [integration] A change request with missing, non-string, blank, NUL-bearing, unpaired-surrogate or over-500-code-point raw note returns 400 before trimming.
- Spec 9 → PRD US-004 AC 9 · [integration] A change request on a submitted head with one or 500 nonblank Unicode code points including astral characters returns 201.
- Spec 10 → PRD US-004 AC 10 · [integration] Repeating a decisions POST with an extra key after a valid submission leaves the recordDecision spy at one call.
- Spec 11 → PRD US-004 AC 11 · [integration] A well-formed decisions POST for an absent topic returns 404.
- Spec 12 → PRD US-004 AC 12 · [integration] A decisions POST producing a store conflict returns 409, including stale approval after an intervening edit.
- Spec 13 → PRD US-004 AC 13 · [integration] A rejected recordDecision storage promise produces the existing sanitized 503 response without the injected database message.

### US-005 — Review the saved head

- Spec 1 → PRD US-005 AC 1 · [integration] Opening Outputs with empty history shows no saved review region.
- Spec 2 → PRD US-005 AC 2 · [integration] Opening Outputs with a saved head exposes a Private review region named with the active kind and revision number on that head alone.
- Spec 3 → PRD US-005 AC 3 · [integration] Editing Draft or selecting a different brief leaves the review region showing the original saved text and linked brief version.
- Spec 4 → PRD US-005 AC 4 · [integration] Opening a mixed history labels each entry with Draft for absent editorial or the returned In review, Approved or Changes requested status.
- Spec 5 → PRD US-005 AC 5 · [integration] A Changes requested history entry displays its markup-like note as literal text on that revision only.
- Spec 6 → PRD US-005 AC 6 · [integration] A flagged Approved head displays Recheck as its primary state with Approved still visible as history, separate from the unchanged rN · Brief B Needs review heading.
- Spec 7 → PRD US-005 AC 7 · [integration] Switching from Post to Video on Both shows only Video's review state even after a delayed Post read.
- Spec 8 → PRD US-005 AC 8 · [integration] In the real Next suite POST /api/topics/T/outputs/Post/decisions with {revisionId:R,status:"Approved"} reaches the upstream spy once at /topics/T/outputs/Post/decisions with the same method and JSON for UUIDs T and R.
- Spec 9 → PRD US-005 AC 9 · [integration] A real Next Video decisions POST propagates the upstream 409 to the browser.
- Spec 10 → PRD US-005 AC 10 · [integration] At 390, 768 and 1440 px the saved review region fits the viewport with a long unbroken change reason.

### US-006 — Confirm decisions and recover stale reviews

- Spec 1 → PRD US-006 AC 1 · [integration] On an eligible Draft, confirming Send to review calls the browser fetch spy once at POST /api/topics/T/outputs/K/decisions with exactly {revisionId:R,status:"In review"} for the displayed topic T, kind K and saved head R.
- Spec 2 → PRD US-006 AC 2 · [integration] On an eligible In review head, confirming Approve rN calls the fetch spy once at POST /api/topics/T/outputs/K/decisions with exactly {revisionId:R,status:"Approved"} for the displayed T, K and R.
- Spec 3 → PRD US-006 AC 3 · [integration] On an eligible In review head, confirming Request changes with " Fix units " calls the fetch spy once at POST /api/topics/T/outputs/K/decisions with exactly {revisionId:R,status:"Changes requested",note:"Fix units"} for the displayed T, K and R.
- Spec 4 → PRD US-006 AC 4 · [integration] For both kinds, the available decision controls at rest are exactly Send to review on Draft, Approve rN and Request changes on In review, and none for either final state.
- Spec 5 → PRD US-006 AC 5 · [integration] A flagged, historical or save-blocked revision exposes no actionable decision controls regardless of status.
- Spec 6 → PRD US-006 AC 6 · [integration] Opening any OutputsPanel decision dialog identifies the captured topic, kind and revision number before confirmation.
- Spec 7 → PRD US-006 AC 7 · [integration] Pressing Escape cancels the dialog without a decisions POST.
- Spec 8 → PRD US-006 AC 8 · [integration] A blank or over-500-code-point raw Review note prevents Request changes confirmation.
- Spec 9 → PRD US-006 AC 9 · [integration] Repeating confirmation while the first POST is pending leaves the fetch spy at one decisions request.
- Spec 10 → PRD US-006 AC 10 · [integration] While a decision is pending, attempting Save revision, Reload or a kind switch leaves the panel locked on the same request.
- Spec 11 → PRD US-006 AC 11 · [integration] A successful 201 updates the displayed history from data while preserving unsaved Draft text and a still eligible brief selection.
- Spec 12 → PRD US-006 AC 12 · [integration] A delayed OutputsPanel success after leaving the reviewed topic cannot replace the next topic's history.
- Spec 13 → PRD US-006 AC 13 · [integration] A 409 displays a stale review alert requiring Reload without retargeting the decision to the new head.
- Spec 14 → PRD US-006 AC 14 · [integration] Offline failure or any response outside the confirmed success contract (201, ret 0, complete RevisionView matching captured topic, kind, head ID and submitted editorial value including trimmed note) keeps decision writes blocked for that kind through failed Reload attempts and kind switches without replay.
- Spec 15 → PRD US-006 AC 15 · [integration] A successful manual Reload after a lost response offers actions only for the returned head's current state, requiring a fresh confirmation for another write.
