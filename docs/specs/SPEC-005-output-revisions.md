# SPEC: V05 Independent output revisions

## Summary

Give each saved topic a separate, numbered history for each selected output. A revision preserves its text and the exact frozen brief that supported it. Saving a Post leaves Video untouched and vice versa.

## Motivation

[V04](SPEC-004-evidence-brief.md) preserves evidence, but a creator cannot yet tell which snapshot supported a particular draft. For a Both topic, Post 2 might cite brief 3 while Video 1 still cites brief 1. Each draft needs a stable identity before [the editor and approval workflows](../MASTER-PLAN.md) can refer to it.

## Design

### Creator workflow

From a saved topic in Topics or Archive open Outputs. Offer Post or Video according to format, both separately for Both. Show saved text newest first with revision number, brief version and any Needs review warning. Select any unflagged frozen brief on this topic, including an older one. Default to the newest eligible one on the first successful load. Reload preserves a still eligible selection and otherwise leaves selection empty. A selected brief becoming flagged requires explicit reselection. Keep the link on earlier revisions. Match the [mock HTML](../ui/index.html), [editor and history](../ui/studio.js) and [styles](../ui/studio.css) within the existing shell. Use the [studio guide](../ui/README.md) for focus, touch targets and responsive behavior. Put brief selection and the draft in the left panel and history on the right, stacking at 700 px and below. Confirm before discarding unsaved text on in-app navigation.

### Wire contract

Use GET and POST at `/topics/:id/outputs/:kind/revisions` with case-sensitive Post or Video. Browser paths prepend /api. Success returns Result<RevisionView> with ret 0 and data holding the full view, HTTP 200 on read and 201 on save.

| Type in @veyra/contracts | Shape |
| --- | --- |
| OutputKind | "Post" or "Video" |
| SaveRevisionInput | Exactly snapshotId (UUID string), expectedHeadId (UUID string or null for empty history), text (string) |
| OutputRevision | id, topicId and snapshotId (UUID strings), kind (OutputKind), version (positive integer per topic and kind), text (string) |
| RevisionEntry | revision (OutputRevision), briefVersion (positive integer), needsReview (boolean from the linked BriefHistoryEntry) |
| RevisionView | topicId (UUID string), kind (OutputKind), history (RevisionEntry[] newest first), choices (array of eligible {snapshotId: string, briefVersion: number} newest first) |

### Approach

Use append-only storage. For example, on Both, submit Post with {snapshotId: S1, expectedHeadId: null, text: "A"}, then Video with the same brief and null head. Each gets version 1. Submitting Post with its own head ID and S2 creates Post 2. Losing verification on a claim unique to S1 flags only the two first versions. Reverification leaves these warnings intact.

### Failure Handling

Reject malformed input before storage (400). Resolve valid requests in order of missing topic (404), unsupported topic format (409), then ineligible snapshot or stale head (409). Failed saves append nothing. Storage rejection uses the existing sanitized 503. Keep drafts after failure, require a successful manual reload and an explicit save before retry. A reload shows what persisted after a lost response. Never automatically repeat a save.

### Integration

Grounded at 8dc7787. Follow the [constitution](../../.nax/constitution.md). Baselines locate the existing code. Implement the targets.

- Read Topic.format, BriefHistoryEntry.snapshot and needsReview from packages/contracts/src/index.ts. The existing projectBriefView projection defines review semantics in both stores.
- Baseline: BriefSnapshot has a unique topicId/version pair. Target: add unique (topicId,id) and an inverse relation for a new OutputRevision model in migration 0005_output_revisions. Reference (topicId,snapshotId) to that composite key. Use a UUID primary key and unique (topicId,kind,version). Earlier migration fixtures need no new relations loaded for legacy reads.
- Baseline: TopicStore has readBrief and freezeBrief on the TOPIC_STORE binding. Target: extend MemoryTopicStore in topic-storage.module.ts and PrismaTopicRepository with readRevisions(topicId: string, kind: OutputKind) and saveRevision(topicId: string, kind: OutputKind, input: SaveRevisionInput). Each resolves to RevisionView on success, null for missing topic or {conflict:true} for a domain conflict. Example transaction outline for save follows.

```text
join active Nathapp transaction and use its scoped client
lock the topic as in freezeBrief and setClaimStatus
load format, brief projection and requested history in the same transaction
check format, snapshot eligibility and expectedHeadId against current state
insert next version, then project the complete result before commit
```

  For memory perform the operation without yielding between check and append. Return detached values. Read a consistent view in either store.
- Baseline: TopicsController and TopicsService expose the two Brief routes. Target: add the revision routes and service delegation. See uuid, fields, evidenceText, callStore, JsonResponse.Ok and TopicStorageUnavailableFilter for existing conventions. Count 1–4000 raw Unicode code points before trimming like direction. Reject blank, NUL and unpaired surrogates.
- Baseline: Studio in apps/web/app/page.tsx hosts Research and Brief via detailMode. Target: include Outputs and mount a topic-scoped panel. Extend apps/web/next.config.mjs for the explicit revision path. Keep real proxy tests in topic-actions.test.mjs which owns loopback port 8080.

## Out of Scope

- Defer post-specific editing, comparison and restore-as-new to V06.
- Defer storyboard scenes, timing, media and rendering to V12 and later video features.
- Defer approval, export and publication to later workflows.
- Exclude AI calls and inference dependencies from manual revision work.
- Exclude editing or deleting historical rows and changing topic format.
- Exclude authentication and multi-tenant access control for this private loopback pilot.
- Defer pagination and retention policies for small local histories.
- Exclude durable retry receipt storage because a repeated stale head already conflicts.

## Stories

1. **US-001: Define revision contracts** — `Workdir: packages/contracts`. No dependencies. Extend the shared declarations per Wire contract. **No-test:** Type-only exports verified through workspace type checks.
2. **US-002: Read independent histories** — `Workdir: apps/api`. Depends on US-001. Add the migration and readRevisions to both stores. Seed PostgreSQL histories directly. Use empty and brief-only memory fixtures here and repeat populated read scenarios through saveRevision in US-003. Exercise shared scenarios in memory and isolated PostgreSQL, including upgrade from populated V04.
3. **US-003: Append revisions atomically** — `Workdir: apps/api`. Depends on US-002. Extend both stores with saveRevision. Repeat populated read scenarios and exercise lifecycle in both modes and races using independent PostgreSQL clients.
4. **US-004: Expose HTTP reads and saves** — `Workdir: apps/api`. Depends on US-003. Wire both routes via TopicsService. Exercise Fastify injection with synthetic fixtures and repeat the round trip against PostgreSQL.
5. **US-005: Show output histories and brief choices** — `Workdir: apps/web`. Depends on US-004. Add Outputs in Studio, GET and POST proxy coverage in the existing serial loopback suite and browser history checks. Match the mock HTML, editor and history styles at all three reference widths.
6. **US-006: Save plain text and recover drafts** — `Workdir: apps/web`. Depends on US-005. Extend the Outputs panel and exercise real browser actions. Match the mock editor controls and protect dirty drafts during navigation.

### Context Files

**US-001**

- `packages/contracts/src/index.ts`

**US-002**

- `apps/api/prisma/schema.prisma`
- `apps/api/src/modules/topics/topic-store.ts`
- `apps/api/src/modules/topics/topic-storage.module.ts`
- `apps/api/src/modules/topics/prisma-topic.repository.ts`
- `apps/api/src/modules/topics/brief-view.ts`

**US-003**

- `apps/api/src/modules/topics/topic-store.ts`
- `apps/api/src/modules/topics/topic-storage.module.ts`
- `apps/api/src/modules/topics/prisma-topic.repository.ts`
- `apps/api/test/db/freeze-brief.test.mjs`
- `apps/api/prisma/schema.prisma`

**US-004**

- `apps/api/src/modules/topics/topics.controller.ts`
- `apps/api/src/modules/topics/topics.service.ts`
- `apps/api/src/modules/topics/topic-store.ts`
- `apps/api/src/modules/topics/topic-storage-unavailable.filter.ts`
- `apps/api/test/brief-http-cases.mjs`

**US-005**

- `apps/web/app/page.tsx`
- `apps/web/next.config.mjs`
- `docs/ui/index.html`
- `docs/ui/studio.js`
- `docs/ui/studio.css`

**US-006**

- `apps/web/app/outputs.tsx` — created by US-005
- `apps/web/test/outputs-browser.mjs` — created by US-005
- `docs/ui/index.html`
- `docs/ui/studio.js`
- `docs/ui/studio.css`

### Creates

**US-002**

- `apps/api/prisma/migrations/0005_output_revisions/migration.sql`
- `apps/api/test/revision-cases.mjs`
- `apps/api/test/revisions.test.mjs`
- `apps/api/test/db/revisions.test.mjs`

**US-003**

- `apps/api/test/save-revision-cases.mjs`
- `apps/api/test/save-revision.test.mjs`
- `apps/api/test/db/save-revision.test.mjs`

**US-004**

- `apps/api/test/revision-http-cases.mjs`
- `apps/api/test/revision-http.test.mjs`
- `apps/api/test/db/revision-http.test.mjs`

**US-005**

- `apps/web/app/outputs.tsx`
- `apps/web/test/outputs.test.mjs`
- `apps/web/test/outputs-browser.mjs`

**US-006**

- `apps/web/test/save-revision.test.mjs`

### Modifies

None. The new routes, optional detail action and additive relation leave existing response shapes and migration expectations intact. Extend proxy coverage without weakening assertions.

### Seams

- US-001 supplies types consumed in both stores, Fastify and Studio.
- US-002 and US-003 supply store methods exercised through the US-004 routes. Use forwarding spies on TOPIC_STORE.
- US-004 supplies both endpoints to US-005 and US-006 through Next. Verify fetch arguments and the real proxy separately.
- US-005 supplies the panel and selected snapshot. US-006 saves from that same mounted panel using the current format head.

## Acceptance Criteria

### US-001: Define revision contracts

- [review] OutputKind in packages/contracts/src/index.ts admits only Post and Video.
- [review] SaveRevisionInput in packages/contracts/src/index.ts requires snapshotId, nullable expectedHeadId and text.
- [review] OutputRevision in packages/contracts/src/index.ts declares all six immutable record fields from Wire contract.
- [review] RevisionEntry in packages/contracts/src/index.ts pairs the revision with briefVersion and needsReview.
- [review] RevisionView in packages/contracts/src/index.ts declares topicId, kind, ordered history and snapshot choices per Wire contract.

### US-002: Read independent histories

- [integration] Applying 0005_output_revisions to a populated V04 database preserves the complete readBrief result.
- [integration] Inserting the same (topicId,kind,version) twice in PostgreSQL fails uniqueness even with different UUIDs.
- [integration] A PostgreSQL insert linking topic A to topic B's snapshot fails the composite foreign key.
- [integration] readRevisions for an unknown topic returns null.
- [integration] readRevisions for the opposite kind on a single-format topic returns {conflict:true}.
- [integration] An existing empty Both topic yields {topicId,kind,history:[],choices:[]} for either requested kind.
- [integration] Given interleaved fixtures, readRevisions returns only the requested topic and kind in descending version order.
- [integration] A seeded RevisionEntry returns the exact six stored revision fields with its linked brief version.
- [integration] Given clean briefs 1 and 3 and flagged brief 2, choices returns only the IDs and versions for 3 then 1.
- [integration] After losing verification on a claim unique to brief 1, only revisions linked to brief 1 show needsReview on reread across both kinds.
- [integration] Restoring verification leaves needsReview true on the next readRevisions call.
- [integration] Mutating a returned RevisionView leaves subsequent reads unchanged.
- [integration] Reading during a status change yields a coherent view where a flagged revision's snapshot never appears in choices.

### US-003: Append revisions atomically

- [integration] saveRevision for an unknown topic resolves to null.
- [integration] On a Post-only or Video-only topic, saving the opposite kind yields conflict without an insert.
- [integration] Saving against an absent or foreign snapshot yields conflict even with a matching head.
- [integration] Saving against a flagged snapshot yields conflict even after the underlying claim is reverified.
- [integration] Saving against an older clean snapshot with a matching head returns a full RevisionView headed by a fresh UUID revision with that snapshot and supplied text.
- [integration] On Both, saving Post, Video, Post with each respective current head yields versions 1, 1, 2.
- [integration] After interleaved saveRevision calls, earlier records in both histories remain byte-for-byte identical.
- [integration] A stale expectedHeadId including null on a populated history or another kind's ID yields conflict without consuming a version.
- [integration] Concurrent identical saves with one expectedHeadId produce one append and one conflict in both stores.
- [integration] Simultaneous first saveRevision calls of different kinds on Both succeed at version 1 for each kind.
- [integration] Racing saveRevision against verification loss on the selected snapshot yields either conflict before append or one flagged saved entry on reread.
- [integration] Rolling back an enclosing Nathapp transaction after saveRevision leaves the PostgreSQL history unchanged.
- [integration] After PostgreSQL reconnection readRevisions on an archived topic returns the revision saved while archived.
- [integration] Memory saves return detached views whose mutation cannot alter stored revisions.
- [integration] Replaying the original saveRevision input after a lost response conflicts without adding another entry.

### US-004: Expose HTTP reads and saves

- [integration] Inject GET /topics/:id/outputs/Post/revisions with a forwarding store spy and observe readRevisions(lowercaseId, "Post") once.
- [integration] Inject POST /topics/:id/outputs/Video/revisions with uppercase UUIDs and padded text and observe saveRevision(lowercaseId, "Video", {snapshotId: lowerSnapshot, expectedHeadId: lowerHead, text: "cut"}) once for " cut ".
- [integration] A successful injected GET returns HTTP 200 with {ret:0,data:view} for the requested history.
- [integration] A successful first POST with null expectedHeadId returns HTTP 201 with {ret:0,data:view} including the saved head.
- [integration] Invalid topic UUIDs or kinds including Both and post yield 400 before any store call on either route.
- [integration] POST with non-object JSON, arrays, missing or extra keys yields 400 before saving.
- [integration] POST with invalid snapshotId or non-null invalid expectedHeadId yields 400 before saving.
- [integration] POST with non-string, blank, NUL or unpaired surrogate text yields 400 before saving.
- [integration] POST accepts one through 4000 raw Unicode code points including astral text and preserves internal line breaks.
- [integration] POST with 4001 raw code points yields 400 even when trimming would shorten it.
- [integration] On either injected route a missing topic yields 404 ahead of any domain conflict.
- [integration] On either injected route a store conflict yields 409.
- [integration] On either injected route rejected storage yields the existing sanitized 503 envelope.
- [integration] A PostgreSQL-backed POST followed by GET returns identical RevisionView data without leaking verification counters.

### US-005: Show output histories and brief choices

- [integration] Open Outputs from Topics and Archive with a fetch spy and observe GET /api/topics/{id}/outputs/{kind}/revisions for the selected kind.
- [integration] Outputs on a single-format topic offers only its configured output.
- [integration] On Both, switching from Post to Video displays the Video history in place of the Post history.
- [integration] A late Outputs GET after changing topic or kind cannot replace the active history.
- [integration] Through the built Next server the loopback stub receives GET and POST at /topics/{id}/outputs/{kind}/revisions with method and submitted JSON preserved.
- [integration] Opening Post revisions shows newest-first rows labelled rN · Brief M with saved text rendered literally including markup.
- [integration] Flagged rows display an amber #FFCC81 Needs review label beside their original brief reference.
- [integration] On first successful load the brief selector lists every choices entry by briefVersion with the newest selected.
- [integration] An empty history displays No revisions yet.
- [integration] Empty choices display Freeze a brief first.
- [integration] Outputs Reload retains only a still eligible selection, leaving the selector unselected even when a previously empty list gains its first option.
- [integration] A failed GET shows a visible error with Reload while preserving any confirmed view for that topic and kind.
- [integration] At 768 and 1440 px the mock's two panels sit side by side with #1B1C37 backgrounds, #30314C borders and 16 px corners.
- [integration] At 390 px the Outputs panels stack without horizontal overflow even with long unbroken revision text.
- [integration] Keyboard navigation shows a visible focus indicator on the selected Outputs format control.

### US-006: Save plain text and recover drafts

- [integration] From Outputs choose older brief S1 and click Save revision with a fetch spy observing one POST /api/topics/{id}/outputs/Post/revisions carrying exactly {snapshotId:S1,expectedHeadId:null,text:"First"} on empty Post history.
- [integration] With Video head V1 and Post head P2, Save revision on Video sends exactly {snapshotId:S2,expectedHeadId:V1,text:"Shot"} to POST /api/topics/{id}/outputs/Video/revisions for selected S2.
- [integration] While Save revision is pending the draft form is disabled.
- [integration] Repeated Save revision activation during a pending request sends no second POST.
- [integration] A successful Save revision displays the confirmed head as the clean draft baseline.
- [integration] With no eligible selection or a pending or failed load, Save revision cannot submit.
- [integration] A rejected save including 400, 404, 409, 503 or network loss preserves entered text alongside a visible error.
- [integration] After save failure no retry POST occurs until a successful manual Reload and another explicit Save revision.
- [integration] Reload after a conflict retains the draft and shows the newly confirmed head.
- [integration] Reload that flags the selected brief requires explicit selection of another eligible snapshot before saving.
- [integration] Cancelling the dirty-draft confirmation on switch, Back or Escape preserves the current editor.
- [integration] Confirming discard on Outputs navigation prevents unsaved text from leaking into another output.
- [integration] A delayed POST response after navigation cannot change another topic or kind's editor.
- [integration] At 390, 768 and 1440 px the labelled editor has a white-on-#7853ED Save revision button with a target at least 44 px high.
- [integration] From the keyboard a creator can focus the plain-text field, enter multiline text and activate Save revision.
