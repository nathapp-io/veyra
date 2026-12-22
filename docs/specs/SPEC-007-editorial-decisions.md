# SPEC: V07 Editorial decisions

## Summary

Let a creator approve or request changes to the exact saved Post or Video revision they reviewed. Keep the decision with that revision when the creator saves another draft or the supporting evidence needs a recheck.

## Motivation

[V06](SPEC-006-post-editor.md) makes earlier copy easy to compare and restore. Today a creator cannot tell which version passed review. A decision made in a tab showing Post 2 must never approve Post 3, even when both have identical text. [V08](../MASTER-PLAN.md) needs to distinguish an approved current Post from a historical approval.

## Design

### Approach

Follow the [review mock](../ui/studio.js) and [studio guide](../ui/README.md) in Outputs. Review the saved head in its history row, separate from editable text. Support active and archived topics like V05. The head for each kind moves from Draft to In review to either Approved or Changes requested. Both outcomes are final. Save a new revision to reconsider. A linked evidence warning takes precedence over every status for eligibility, leaving the recorded outcome visible. For example, a flagged Approved Post 2 still shows its decision under Recheck. Saving Post 3 with eligible evidence starts Draft, leaving Video unchanged.

### Wire contract

POST /topics/:id/outputs/:kind/decisions (browser prefix /api) accepts exactly one of these JSON bodies. R represents a UUID string, kind is Post or Video. Status values are case sensitive.

```json
{"revisionId":"R","status":"In review"}
{"revisionId":"R","status":"Approved"}
{"revisionId":"R","status":"Changes requested","note":"Explain the sample size."}
```

HTTP 201 returns Result<RevisionView> with ret 0 and the full updated view in data. RevisionEntry.editorial is absent for Draft. Otherwise it carries precisely the body's status and any required trimmed note, without revisionId. Existing GET and save responses use the same projection. No extra read endpoint.

### Failure Handling

Reject malformed requests with 400 before storage. Then resolve missing topic as 404, then incompatible kind, missing or mismatched head, flagged brief or invalid transition as 409. Storage errors use sanitized 503. Failed transitions leave state intact. On conflict, offline failure or ambiguous response, block further decisions until successful manual Reload. Never replay a write automatically.

### Integration

Grounded at 9b20eed under the [constitution](../../.nax/constitution.md). Baselines locate code only. Implement the targets.

- Baseline: RevisionEntry has revision, briefVersion and needsReview. Target: add optional editorial in [contracts](../../packages/contracts/src/index.ts). Existing RevisionView.history is newest first.
- Baseline: OutputRevision in apps/api/prisma/schema.prisma has UUID id. Target: optional one-to-one EditorialDecision row keyed by revisionId referencing that id, status and nullable note. A missing row means Draft. Keep editorial state outside immutable revision text. Baseline: projectRevisionView in brief-view.ts projects stored revisions and evidence. Target: include editorial when present in the same consistent projection in memory and PostgreSQL.
- Baseline: TopicStore supplies readRevisions and saveRevision through TOPIC_STORE. Target: MemoryTopicStore and PrismaTopicRepository also expose recordDecision(topicId: string, kind: OutputKind, input: DecisionInput) returning Promise<ReadRevisionsResult> (view, null or {conflict:true}). Example following saveRevision and claim locking in apps/api/src/modules/topics:

```text
join the active transaction and lock the topic before reading the projection
check kind, head id, linked evidence and transition against that locked view
insert for submission or finalize the In review row once
return the projected view inside the transaction
```

  In memory the equivalent check and write can run without yielding. The existing lockTopic covers saves and verification loss.
- Baseline: TopicsController and TopicsService offer revision reads and saves. Target: add the decisions POST through the service to the store. Existing uuid, outputKind, fields, evidenceText, callStore and JsonResponse.Ok illustrate validation, error handling and envelopes.
- Baseline: next.config.mjs rewrites revisions. OutputsPanel in apps/web/app/outputs.tsx holds per-kind views, selections and drafts. Target: proxy decisions and add saved review controls with the same panel props. Use the [mock](../ui/index.html) for confirmation dialogs. Example request binding is the captured topic, kind and revision ID at dialog open, never a replacement head from a later render. The existing topic-actions.test.mjs suite owns port 8080.

## Out of Scope

- Defer Markdown and plain text download to V08.
- Defer playback, timestamp feedback, rendered video approval and mobile queue to V18 and V19.
- Exclude publication, scheduling and external notifications from private review.
- Exclude authentication, reviewer identity and multi-tenancy from the loopback studio.
- Exclude AI, workers and media processing from manual decisions.
- Exclude reopening a final decision or editing saved revision content in place.
- Exclude separate audit events and timestamps for intermediate transitions. Preserve each revision's resulting state.
- Exclude retry receipts and automatic retries because repeated transitions conflict.

## Stories

1. **US-001: Define editorial contracts** — `Workdir: packages/contracts`. No dependencies. Extend the shared type declarations. **No-test:** Type-only changes checked by the workspace compiler.
2. **US-002: Read saved editorial state** — `Workdir: apps/api`. Depends on US-001. Add migration 0006_editorial_decisions and projection. Seed reviewed rows directly in PostgreSQL. Exercise memory Draft reads here and populated memory results in US-003.
3. **US-003: Serialize review transitions** — `Workdir: apps/api`. Depends on US-002. Implement recordDecision in both stores. Use shared cases and separate PostgreSQL connections for races.
4. **US-004: Expose decisions over HTTP** — `Workdir: apps/api`. Depends on US-003. Exercise the controller and service via Fastify injection in demo and database modes.
5. **US-005: Review the saved head** — `Workdir: apps/web`. Depends on US-004. Present review state in history and extend the real Next proxy suite. Exercise the mounted studio with synthetic responses.
6. **US-006: Confirm decisions and recover stale reviews** — `Workdir: apps/web`. Depends on US-005. Add confirmation dialogs and recovery to the saved head. Exercise real browser interactions with intercepted requests.

### Context Files

**US-001**

- `packages/contracts/src/index.ts`

**US-002**

- `apps/api/prisma/schema.prisma`
- `apps/api/src/modules/topics/brief-view.ts`
- `apps/api/src/modules/topics/prisma-topic.repository.ts`
- `apps/api/src/modules/topics/topic-storage.module.ts`
- `apps/api/test/db/revisions.test.mjs`

**US-003**

- `apps/api/src/modules/topics/topic-store.ts`
- `apps/api/src/modules/topics/topic-storage.module.ts`
- `apps/api/src/modules/topics/prisma-topic.repository.ts`
- `apps/api/src/modules/topics/brief-view.ts`
- `apps/api/test/db/save-revision.test.mjs`

**US-004**

- `apps/api/src/modules/topics/topics.controller.ts`
- `apps/api/src/modules/topics/topics.service.ts`
- `apps/api/src/modules/topics/topic-store.ts`
- `apps/api/test/revision-http-cases.mjs`
- `packages/contracts/src/index.ts`

**US-005**

- `apps/web/app/outputs.tsx`
- `apps/web/next.config.mjs`
- `apps/web/test/topic-actions.test.mjs`
- `apps/web/test/outputs-browser.mjs`
- `docs/ui/studio.js`

**US-006**

- `apps/web/app/outputs.tsx`
- `apps/web/app/studio.css`
- `apps/web/test/outputs-browser.mjs`
- `docs/ui/studio.js`
- `packages/contracts/src/index.ts`

### Creates

**US-002**

- `apps/api/prisma/migrations/0006_editorial_decisions/migration.sql`
- `apps/api/test/db/editorial-read.test.mjs`

**US-003**

- `apps/api/test/decision-cases.mjs`
- `apps/api/test/decisions.test.mjs`
- `apps/api/test/db/decisions.test.mjs`

**US-004**

- `apps/api/test/decision-http-cases.mjs`
- `apps/api/test/decision-http.test.mjs`
- `apps/api/test/db/decision-http.test.mjs`

**US-005**

- `apps/web/test/editorial-review.test.mjs`

**US-006**

- `apps/web/test/editorial-actions.test.mjs`

### Modifies

**US-002**

- `apps/api/test/db/revisions.test.mjs` — The V04 upgrade case calls readRevisions after only 0005. Apply 0006 before the first joined revision read, preserving the original 0005 table, legacy brief, empty history and seeded revision assertions.

### Seams

- US-001 types bind the API and browser payloads. US-002 reads expose editorial state through the same history used by US-003.
- US-004 reaches US-003 via TOPIC_STORE from POST. Invalid bodies stop before the store.
- US-005 proxies the US-004 endpoint. US-006 submits from the head shown by US-005. Capture each body and guard duplicate confirmation.

## Acceptance Criteria

### US-001: Define editorial contracts

- [review] packages/contracts/src/index.ts exports EditorialState as a discriminated union of {status:"In review"}, {status:"Approved"} and {status:"Changes requested", note:string}, with note forbidden on the first two branches.
- [review] packages/contracts/src/index.ts exports DecisionInput combining revisionId:string with EditorialState.
- [review] packages/contracts/src/index.ts extends RevisionEntry with editorial?: EditorialState.
- [review] packages/contracts/src/index.ts keeps OutputRevision limited to id, topicId, snapshotId, kind, version and text.

### US-002: Read saved editorial state

- [integration] After applying 0006_editorial_decisions to populated 0005 data, readRevisions returns the complete original RevisionView with editorial absent on every legacy entry.
- [integration] In memory readRevisions after the first save returns a head with editorial absent.
- [integration] In PostgreSQL inserting an EditorialDecision for an unknown revisionId fails its foreign key.
- [integration] In PostgreSQL inserting a second EditorialDecision for one revisionId fails uniqueness.
- [integration] After reconnecting, readRevisions maps seeded In review and Approved rows to exactly {status:"In review"} and {status:"Approved"} on their respective entries.
- [integration] Reading a seeded Changes requested revision yields editorial {status:"Changes requested",note:"Show the math"} for that revision alone.
- [integration] Saving a newer Post over a seeded Approved Post returns the previous approval on history[1] only.
- [integration] After verification loss, readRevisions returns the affected seeded Approved entry with needsReview true and its original editorial value.

### US-003: Serialize review transitions

- [integration] In both stores recordDecision on a clean Draft head with {revisionId:R,status:"In review"} returns the prior full view with just that entry's editorial set to {status:"In review"}.
- [integration] In both stores approving an In review head persists {status:"Approved"} on readRevisions even after mutating the returned decision object.
- [integration] In both stores requesting changes on an In review head persists {status:"Changes requested",note:"Cite source"} on readRevisions for that input.
- [integration] In both stores each transition outside Draft to In review and In review to either final state returns {conflict:true} without changing the view, including repeat submissions and final decisions.
- [integration] In both stores recordDecision for a missing topic returns null.
- [integration] In both stores recordDecision for an unsupported kind or empty history returns {conflict:true}.
- [integration] In both stores recordDecision for an older, unknown, other-topic or other-kind revisionId returns {conflict:true} without changing either history.
- [integration] In both stores every otherwise valid transition on a needsReview head returns {conflict:true} even after claim reverification.
- [integration] On an archived Both topic in either store, submitting Video leaves the approved Post view identical.
- [integration] In both stores saveRevision over either final state returns a Draft head above the unchanged decision even for identical text.
- [integration] Concurrent recordDecision submissions of one Draft in either store produce exactly one success with every loser returning conflict.
- [integration] Concurrent recordDecision approval and change request in either store leave exactly the single successful outcome on reread with the loser reporting conflict.
- [integration] A PostgreSQL recordDecision submission waiting behind a committed same-kind save returns conflict for the former head.
- [integration] A PostgreSQL recordDecision approval waiting behind committed verification loss on its supporting claim returns conflict.
- [integration] Rolling back an outer PostgreSQL transaction after successful recordDecision restores the complete prior RevisionView.

### US-004: Expose decisions over HTTP

- [integration] With a forwarding TOPIC_STORE spy, POST /topics/:id/outputs/Post/decisions for uppercase UUIDs and In review calls recordDecision once with normalized topic ID, "Post" and {revisionId:lowercaseId,status:"In review"}.
- [integration] Injecting POST /topics/:id/outputs/Video/decisions for Approved on a submitted Video calls the store spy once with the topic ID, "Video" and {revisionId:R,status:"Approved"}.
- [integration] Injecting POST /topics/:id/outputs/Post/decisions with a padded change reason calls the store spy once with the topic ID, "Post" and {revisionId:R,status:"Changes requested",note:"Show units"} for input " Show units ".
- [integration] A successful decisions POST for each transition returns HTTP 201 with Result<RevisionView> carrying ret 0 and the complete updated view as data in both storage modes.
- [integration] GET /topics/:id/outputs/:kind/revisions after a decision returns the same view as the successful POST in each storage mode.
- [integration] A decisions POST with an invalid topic UUID, invalid revision UUID or kind outside Post and Video returns 400.
- [integration] A decisions POST with non-object JSON, missing keys, extra keys, unknown status or a note on approval or submission returns 400.
- [integration] A change request with missing, non-string, blank, NUL-bearing, unpaired-surrogate or over-500-code-point raw note returns 400 before trimming.
- [integration] A change request on a submitted head with one or 500 nonblank Unicode code points including astral characters returns 201.
- [integration] Repeating a decisions POST with an extra key after a valid submission leaves the recordDecision spy at one call.
- [integration] A well-formed decisions POST for an absent topic returns 404.
- [integration] A decisions POST producing a store conflict returns 409, including stale approval after an intervening edit.
- [integration] A rejected recordDecision storage promise produces the existing sanitized 503 response without the injected database message.

### US-005: Review the saved head

- [integration] Opening Outputs with empty history shows no saved review region.
- [integration] Opening Outputs with a saved head exposes a Private review region named with the active kind and revision number on that head alone.
- [integration] Editing Draft or selecting a different brief leaves the review region showing the original saved text and linked brief version.
- [integration] Opening a mixed history labels each entry with Draft for absent editorial or the returned In review, Approved or Changes requested status.
- [integration] A Changes requested history entry displays its markup-like note as literal text on that revision only.
- [integration] A flagged Approved head displays Recheck as its primary state with Approved still visible as history, separate from the unchanged rN · Brief B Needs review heading.
- [integration] Switching from Post to Video on Both shows only Video's review state even after a delayed Post read.
- [integration] In the real Next suite POST /api/topics/T/outputs/Post/decisions with {revisionId:R,status:"Approved"} reaches the upstream spy once at /topics/T/outputs/Post/decisions with the same method and JSON for UUIDs T and R.
- [integration] A real Next Video decisions POST propagates the upstream 409 to the browser.
- [integration] At 390, 768 and 1440 px the saved review region fits the viewport with a long unbroken change reason.

### US-006: Confirm decisions and recover stale reviews

- [integration] On an eligible Draft, confirming Send to review calls the browser fetch spy once at POST /api/topics/T/outputs/K/decisions with exactly {revisionId:R,status:"In review"} for the displayed topic T, kind K and saved head R.
- [integration] On an eligible In review head, confirming Approve rN calls the fetch spy once at POST /api/topics/T/outputs/K/decisions with exactly {revisionId:R,status:"Approved"} for the displayed T, K and R.
- [integration] On an eligible In review head, confirming Request changes with " Fix units " calls the fetch spy once at POST /api/topics/T/outputs/K/decisions with exactly {revisionId:R,status:"Changes requested",note:"Fix units"} for the displayed T, K and R.
- [integration] For both kinds, the available decision controls at rest are exactly Send to review on Draft, Approve rN and Request changes on In review, and none for either final state.
- [integration] A flagged, historical or save-blocked revision exposes no actionable decision controls regardless of status.
- [integration] Opening any OutputsPanel decision dialog identifies the captured topic, kind and revision number before confirmation.
- [integration] Pressing Escape cancels the dialog without a decisions POST.
- [integration] A blank or over-500-code-point raw Review note prevents Request changes confirmation.
- [integration] Repeating confirmation while the first POST is pending leaves the fetch spy at one decisions request.
- [integration] While a decision is pending, attempting Save revision, Reload or a kind switch leaves the panel locked on the same request.
- [integration] A successful 201 updates the displayed history from data while preserving unsaved Draft text and a still eligible brief selection.
- [integration] A delayed OutputsPanel success after leaving the reviewed topic cannot replace the next topic's history.
- [integration] A 409 displays a stale review alert requiring Reload without retargeting the decision to the new head.
- [integration] Offline failure or any response outside the confirmed success contract (201, ret 0, complete RevisionView matching captured topic, kind, head ID and submitted editorial value including trimmed note) keeps decision writes blocked for that kind through failed Reload attempts and kind switches without replay.
- [integration] A successful manual Reload after a lost response offers actions only for the returned head's current state, requiring a fresh confirmation for another write.
