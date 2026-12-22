# SPEC: V04 Evidence brief

## Summary

Give each topic a Brief view. The creator writes a direction, checks the verified evidence and freezes a numbered snapshot. Every snapshot preserves its original wording and citations. When a captured claim loses verification, mark that snapshot for review.

## Motivation

[V03](SPEC-003-sources-and-claims.md) records the current state of research. A creator needs a stable record of exactly what supported a draft even after they reconsider a claim. V05 will link each output revision to a snapshot ID. Use the [studio reference](../ui/README.md) and the Brief and Research views in [the mockup](../ui/studio.js).

## Design

### Creator workflow

1. Open Brief from a saved topic in Topics or Archive. Show the latest frozen direction as the starting text, or a blank Direction field for a new brief. Label the editable preview separately from snapshot history.
2. Show all currently verified claims in original claim insertion order, each with its source. Give separate counts for open and disputed claims. Check sources opens Research for the same topic. Returning refreshes the preview and preserves the unsaved direction for that open topic.
3. Freeze brief saves the trimmed direction and exactly the verified evidence shown. The server builds the snapshot from stored records. Direction is author-written guidance. Only the structured evidence list carries verification status. Each explicit successful freeze creates a new version, even when the wording is unchanged. Only an intentional submission against a fresh preview can create another version.
4. Inspect read-only history newest first. Show **Needs review** on each affected version independently. A newer snapshot starts clean and leaves historical flags intact. A frozen record is never edited or replaced in place.

### Review policy

A transition from verified to either open or disputed flags every snapshot containing that verification of the claim. Returning to verified cannot clear historical flags. A newly verified claim appears in the next preview and leaves existing snapshots alone. Source additions, unrelated status changes, retitling, archive and restore leave frozen evidence intact. V03 has no edit operation for source values or claim text.

For example, freeze version 1 with a 1,000 KB original and a 600 KB conversion verified. A separate quality claim remains open. Verifying quality adds it to the preview. Version 1 stays clean. Disputing the 600 KB claim flags version 1. Verify a new 650 KB claim and freeze version 2. Version 2 contains the 1,000 KB, quality and 650 KB claims. Version 1 still quotes 600 KB with its original source.

### Integration

Baseline is merged V03 at `319927e`. Follow the [engineering rules](../../.nax/constitution.md). Paths below are repository relative.

- **Contracts.** `packages/contracts/src/index.ts` exports Claim, ResearchSource, Research and Result<T>. Add type-only exports below. Keep Topic, Research, Claim and the V03 HTTP payloads unchanged.
- **Storage.** `TopicStore` currently exposes research and setClaimStatus. Add readBrief(topicId) and freezeBrief(topicId, input) to that same TOPIC_STORE binding in MemoryTopicStore and PrismaTopicRepository. Preserve the per-app lifetime and configured PostgreSQL selection. Return null for a missing topic. Return a distinct conflict result for a stale or ineligible freeze. Reads and successful freezes return the complete BriefView.
- **HTTP.** Extend TopicsController and TopicsService using the existing uuid, fields, evidenceText and callStore patterns. Translate missing and conflict results after callStore handles rejected operations. Continue using TopicStorageUnavailableFilter and JsonResponse.Ok.
- **Studio.** Studio in `apps/web/app/page.tsx` owns detailMode and the existing keyed ResearchPanel. Add Brief beside Research in topic detail. Keep the direction draft above the switching panels, scoped to the open topic. Clear the draft on close or topic change. Keep Research reachable independently. Use explicit Next rewrites and relative browser requests.

### Wire contract

| Export | Fields |
| --- | --- |
| BriefEvidence | claimId, text, sourceId, kind and value copied from one verified Claim and its ResearchSource. IDs are UUID strings. kind uses ResearchSource's existing union. |
| BriefSnapshot | id and topicId UUID strings, version (positive integer per topic), direction (string), evidence (ordered BriefEvidence array). |
| BriefHistoryEntry | snapshot (BriefSnapshot) and needsReview (boolean computed separately from the frozen data). |
| BriefView | previewToken (opaque string), verified (BriefEvidence array), openCount and disputedCount (nonnegative integers), history (BriefHistoryEntry array). |
| FreezeBriefInput | direction and previewToken strings only. |

GET `/topics/:id/brief` returns HTTP 200 with Result<BriefView>. POST `/topics/:id/brief` accepts exactly FreezeBriefInput and returns HTTP 201 with Result<BriefView> including the new head and a fresh previewToken. Return the existing success envelope with ret equal to zero and the view in data. The browser uses `/api/topics/:id/brief` for both. Return empty arrays and zero counts for an existing empty topic. No history paging in this local pilot.

### Approach

- Add migration `0004_evidence_brief`. Use append-only snapshot rows with a server-generated UUID, topic foreign key, unique (topicId, version), direction and an ordered JSONB copy of the evidence including internal verification counters. Keep the counters private. Start at version 1 per topic. Model both stores with the same observable behavior. Capture one full citation per claim, including when several claims reference the same source.
- Add an internal nonnegative integer to each claim, with a database default of zero for both existing and new rows. Increment it exactly once on leaving verified. Compare the saved counter for each captured claim to its live counter to derive needsReview. Treat a missing captured claim as requiring review. Never rebuild historical text from live joins. Keep V03 response projections explicit.
- Both stores produce an opaque previewToken as a lowercase 64-character SHA-256 digest of the same stable serialization of topic ID, latest snapshot ID or null, and ordered verified evidence with counters. The token detects stale submissions. The server independently selects all verified evidence. Excluded counts are informational and have no effect on the token.
- Read each view consistently. Freeze must compare the token, validate eligibility, allocate the version and persist the copy atomically. Serialize competing freezes and status transitions per topic. For PostgreSQL use the Nathapp transaction manager and its active Prisma client, with a common topic row lock acquired before reading competing state. Respect configured schemas and outer rollbacks. Use a consistent read for the returned view. For memory finish the read/check/write without yielding and return detached copies. Enforce uniqueness in storage as a backstop.
- Reject a stale token even if the verified set has returned to its earlier visible state after loss and restoration of a claim captured in that preview. When a freeze races a loss, either the loss wins and the request conflicts, or the freeze wins and the next read shows the new snapshot flagged. No partial write may survive a failed freeze.

### Failure Handling

| Condition | Response and recovery |
| --- | --- |
| Invalid UUID, malformed token, wrong body shape or invalid direction | HTTP 400 before storage. Require a plain JSON object with exactly the two named string fields. Count 1–4,000 raw Unicode code points before trimming. Reject blank trimmed content, NUL and unpaired surrogates. |
| Valid UUID absent | HTTP 404. Show an unavailable message and allow return to the topic list. |
| Preview changed, another freeze won, or no verified claims | HTTP 409 with no insert. Retain direction. Require a manual refresh of the preview and a new explicit freeze. |
| Store failure | Stable sanitized HTTP 503 as in V03. Preserve the last confirmed view and draft. |
| Lost response or transport failure | Keep the draft. Require reload before another freeze. Show history so the creator can check whether the save succeeded. Never replay automatically. |
| Navigation while pending | Ignore stale completions, including after closing and reopening the same topic. On return load fresh server data. |

## Out of Scope

- Defer output revision links, approvals, downstream rechecks and export gates to V05 and subsequent features.
- Exclude new source or claim editing, deletion, multi-source support and changes to V03 public contracts.
- Exclude persistent autosave of drafts, snapshot editing, deletion, restoration and selective evidence picking.
- Exclude URL fetching, AI calls, media generation and publishing.
- Exclude new authentication, hosting changes and storage mode changes.

## Stories

1. **US-001: Define brief contracts** — `Workdir: packages/contracts`. No dependencies. Extend the shared type-only entry point with the five exports in Wire contract. **No-test:** Declaration-only change verified by type checks in the workspace and consumers.
2. **US-002: Read verified evidence and snapshot history** — `Workdir: apps/api`. Depends on US-001. Introduce the additive schema, readBrief and the shared projection for both stores. Extend setClaimStatus to maintain the verification counter transactionally. Use shared scenarios against memory and the isolated database fixtures. Use seeded rows for history assertions until US-003 provides creation. Upgrade the custom V03 store fixture after its migration assertion and before opening the current Prisma client.
3. **US-003: Freeze evidence atomically** — `Workdir: apps/api`. Depends on US-002. Implement freezeBrief and the conflict result. Serialize eligibility checks with status transitions. Exercise the same lifecycle against both stores and cover real PostgreSQL concurrency and rollback.
4. **US-004: Expose brief reads and freezes** — `Workdir: apps/api`. Depends on US-003. Add the two Fastify routes to TopicsController. Validate using V03 boundary conventions, delegate via TopicsService, map domain results and reuse stable storage error handling. Exercise injected routes with real store bindings.
5. **US-005: Show the preview and history** — `Workdir: apps/web`. Depends on US-004. Expose Brief for each open topic, add the Next proxy, and implement the live preview, read-only history, reload and Check sources navigation. Support returning to Brief from Research. Reuse the serial proxy test file to avoid port contention.
6. **US-006: Write and freeze a direction** — `Workdir: apps/web`. Depends on US-005. Complete the editable direction, pending and failure states in the Brief panel. Keep drafts scoped to the open topic and show the confirmed head after success. Enter through the built studio and assert browser requests.

### Context Files

**US-001**

- `packages/contracts/src/index.ts`

**US-002**

- `apps/api/prisma/schema.prisma`
- `apps/api/src/modules/topics/topic-store.ts`
- `apps/api/src/modules/topics/topic-storage.module.ts`
- `apps/api/src/modules/topics/prisma-topic.repository.ts`
- `apps/api/test/db/fixtures.mjs`

**US-003**

- `apps/api/src/modules/topics/topic-store.ts`
- `apps/api/src/modules/topics/topic-storage.module.ts`
- `apps/api/src/modules/topics/prisma-topic.repository.ts`
- `apps/api/test/db/topic-management.test.mjs`
- `apps/api/test/db/research-store.test.mjs`

**US-004**

- `apps/api/src/modules/topics/topics.controller.ts`
- `apps/api/src/modules/topics/topics.service.ts`
- `apps/api/src/modules/topics/topic-store.ts`
- `apps/api/test/research-cases.mjs`
- `apps/api/test/db/research-http.test.mjs`

**US-005**

- `apps/web/app/page.tsx`
- `apps/web/app/research.tsx`
- `apps/web/app/studio.css`
- `apps/web/next.config.mjs`
- `apps/web/test/topic-actions.test.mjs`

**US-006**

- `apps/web/app/page.tsx`
- `apps/web/app/studio.css`
- `apps/web/test/claims.test.mjs`
- `apps/web/test/research.test.mjs`
- `apps/web/test/topic-actions.test.mjs`

### Creates

**US-002**

- `apps/api/prisma/migrations/0004_evidence_brief/migration.sql`
- `apps/api/src/modules/topics/brief-view.ts`
- `apps/api/test/brief-cases.mjs`
- `apps/api/test/brief-store.test.mjs`
- `apps/api/test/db/brief-store.test.mjs`

**US-003**

- `apps/api/test/freeze-brief.test.mjs`
- `apps/api/test/db/freeze-brief.test.mjs`
- `apps/api/test/freeze-cases.mjs`

**US-004**

- `apps/api/test/brief-http.test.mjs`
- `apps/api/test/db/brief-http.test.mjs`
- `apps/api/test/brief-http-cases.mjs`

**US-005**

- `apps/web/app/brief.tsx`
- `apps/web/test/brief-browser.mjs`
- `apps/web/test/brief.test.mjs`

**US-006**

- `apps/web/test/freeze-brief.test.mjs`

### Modifies

**US-002**

- `apps/api/test/db/research-store.test.mjs` — the custom migration hook currently stops at 0003. Apply 0004_evidence_brief after the 0003 preservation assertion and before openStorage so the current Prisma client sees the counter. Preserve every existing assertion including the direct SQL foreign key check.

**US-005**

- `apps/web/test/topic-actions.test.mjs` — add brief forwarding assertions beside startUpstreamSpy in the existing serial suite. Preserve all V02 and V03 assertions.

### Seams

- US-001 → US-002, US-004 and US-006. Type-only contracts are checked through the repository build and type checks. No runtime import is required.
- US-002 → US-003. Exercise both selected stores through readBrief and freezeBrief. Include a verified claim that loses and regains verification between preview and submit.
- US-003 → US-004. Spy on TOPIC_STORE through the initialized Fastify routes and check exact arguments and response envelopes.
- US-004 → US-005. Check the real Next proxy independently of mocked browser requests. The browser enters through an opened topic.
- US-005 → US-006. Extend `apps/web/app/brief.tsx` and reuse `apps/web/test/brief-browser.mjs` created by US-005. Verify a Research round trip, then freeze with the refreshed token and preserved direction.

## Acceptance Criteria

### US-001: Define brief contracts

- [review] In packages/contracts/src/index.ts BriefEvidence carries the two IDs, claim text and copied citation using the existing kind union.
- [review] In packages/contracts/src/index.ts BriefSnapshot contains identity, version, direction and ordered evidence.
- [review] In packages/contracts/src/index.ts BriefHistoryEntry keeps needsReview outside BriefSnapshot.
- [review] In packages/contracts/src/index.ts BriefView exposes the token, verified evidence, both counts and history.
- [review] In packages/contracts/src/index.ts FreezeBriefInput exposes only direction and previewToken.

### US-002: Read verified evidence and snapshot history

- [integration] Applying 0004 to populated V03 fixtures preserves the original public research and topic collections including archived topics.
- [integration] Existing claim rows start with counter zero after the migration.
- [integration] PostgreSQL rejects a snapshot with a nonexistent topic.
- [integration] PostgreSQL rejects duplicate version numbers within a topic.
- [integration] In both stores readBrief on a missing topic returns null.
- [integration] In both stores an empty topic yields empty verified and history arrays, zero counts and a lowercase 64-hex token.
- [integration] A mixed fixture in each store returns only verified evidence in claim insertion order including repeated source references with exact IDs, text, kind and value.
- [integration] Both stores report independent open and disputed counts from the same mixed fixture.
- [integration] Repeated reads of unchanged evidence in both stores return the same token.
- [integration] Moving an open claim to verified changes the token in each store.
- [integration] Changing only an open claim to disputed leaves the token unchanged in both stores.
- [integration] A verified to open to verified cycle changes the token despite identical final text and status in both stores.
- [integration] A repeated verified status write preserves the token in both stores.
- [integration] A seeded PostgreSQL history returns newest first with needsReview true only for entries with a changed or missing captured verification.
- [integration] Rolling back a status change in an outer Nathapp transaction restores both verification status and the previous token.

### US-003: Freeze evidence atomically

- [integration] Both stores return null when freezing an absent topic.
- [integration] Both stores reject a fresh preview containing no verified claim with a conflict and unchanged history, including when prior snapshots exist.
- [integration] Both stores freeze the exact ordered verified preview under a new UUID and version 1 with the supplied direction, matching topic ID and needsReview false.
- [integration] A second explicit freeze with the returned token in each store creates version 2 with a different ID while preserving the original snapshot exactly.
- [integration] A different topic starts at version 1 with independent history in both stores.
- [integration] In both stores a token from another topic or an obsolete verified preview (including a loss followed by reverification) yields conflict without adding history.
- [integration] In both stores adding newly verified evidence leaves prior snapshots unflagged.
- [integration] In both stores losing verification to open or disputed flags all and only the snapshots containing that claim without altering their frozen fields.
- [integration] Reverification followed by a fresh freeze in each store leaves the affected old snapshot flagged and the new one clean.
- [integration] Retitling, archiving and restoring a topic in either store preserve its history and allow freezing while archived.
- [integration] Mutating returned nested evidence leaves subsequent memory reads intact and a separate demo app has no access to the original history.
- [integration] Two simultaneous freezes with one token in each store produce one success, one conflict and exactly one new version.
- [integration] A freeze racing a loss of verification in either store results only in a conflict or a saved snapshot marked for review on the next read.
- [integration] An outer transaction rollback after PostgreSQL freeze leaves history and the next available version unchanged.
- [integration] Reopening PostgreSQL storage retains the same snapshot IDs, citation copies and review flags.

### US-004: Expose brief reads and freezes

- [integration] Injected GET /topics/:id/brief with an uppercase UUID invokes the selected readBrief once with the lowercase ID and returns its exact HTTP 200 success envelope.
- [integration] Injected POST /topics/:id/brief invokes the selected freezeBrief once with the normalized ID and only trimmed direction plus the supplied previewToken, returning its exact HTTP 201 success envelope.
- [integration] Invalid topic IDs on either route yield 400 before any storage access.
- [integration] Missing, extra, wrong-type or non-object POST fields including supplied evidence, version or snapshot ID yield 400 before storage.
- [integration] A token of incorrect length, case or alphabet yields 400 before storage.
- [integration] Blank, NUL or malformed Unicode direction yields 400 before storage.
- [integration] A valid direction of exactly 4000 raw code points including supplementary characters succeeds.
- [integration] An extra trailing space beyond 4000 raw code points yields 400 before storage.
- [integration] Both routes return 404 for an unknown valid topic UUID.
- [integration] A stale submission and a submission without verified evidence each return 409 with unchanged history.
- [integration] Rejection of either store operation yields the existing sanitized 503 body without a synthetic driver secret.
- [integration] In both storage modes a V03 status PATCH after a successful freeze makes the next GET show the affected history entry flagged.
- [integration] Public V03 research and V04 snapshot responses omit internal counters and persistence fields.
- [integration] Reading and freezing a brief emit no extra topic.created event.

### US-005: Show the preview and history

- [integration] A loopback upstream spy receives GET and POST through built Next at /topics/:id/brief with the POST body unchanged.
- [integration] Opening Brief from active and archived detail for Post, Video and Both fetches /api/topics/:id/brief for the correct ID.
- [integration] An empty result shows a draft state and guidance to verify a claim in Research.
- [integration] The preview renders the verified statements in order with matching citations and separate open and disputed counts.
- [integration] The history lists newest first and distinguishes affected snapshots with a visible Needs review label.
- [integration] Opening an older snapshot shows its own direction and citations as read-only content while leaving the live preview intact.
- [integration] URL and markup fixtures render as inert text without navigation or external requests.
- [integration] Check sources opens the same topic's Research and returning to Brief requests a fresh preview.
- [integration] A failed initial GET shows an alert and Retry loads the same topic.
- [integration] A 404 offers a way back to the topic list.
- [integration] Delayed responses after switching topics or reopening the same topic leave only the latest view visible.
- [integration] At widths 360 and 1280 long directions and citations wrap without horizontal dialog overflow.

### US-006: Write and freeze a direction

- [integration] A new topic starts with blank Direction and a topic with history starts with the latest frozen direction.
- [integration] Typing a direction and checking sources preserves the draft when returning with refreshed evidence.
- [integration] Closing or changing the topic discards unsaved direction without carrying it to another session.
- [integration] Blank direction, over-limit raw input including padding or zero verified claims prevent submission without network writes.
- [integration] At the 4000-code-point boundary including supplementary characters the editor permits a valid freeze.
- [integration] Freeze brief sends exactly one POST /api/topics/:id/brief with only trimmed direction and the displayed previewToken.
- [integration] A repeated submission before the first response leaves exactly one in-flight write.
- [integration] A 201 response displays the new clean head with its exact citations and preserves older review flags.
- [integration] A subsequent explicit freeze sends the latest returned token.
- [integration] A 409 retains the draft and requires reloading evidence before a fresh explicit submission.
- [integration] A rejected write preserves the prior confirmed history and the typed direction with visible recovery guidance.
- [integration] A lost response followed by manual reload shows the committed snapshot once without replaying the POST.
- [integration] A late freeze response after navigation cannot replace the destination topic's history or draft.
- [integration] At widths 360 and 1280 a keyboard user can enter Direction, freeze and inspect the saved version with visible focus.
