# SPEC: V03 Sources and claims

## Summary

Open Research from a saved topic, attach a URL or manual citation, then record claims against that evidence and review their status. Follow the [studio reference](../ui/README.md) for Research.

## Motivation

V02 preserves a topic across edits. A creator still has to remember which statements a source supports. The next feature, V04, needs stable evidence identifiers to freeze a brief.

## Design

### Approach

Use Node 24 and the existing Bun workspaces. Keep research separate from Topic responses. Support all formats and both collections. Archive changes visibility in the backlog only, so research remains editable in both collections while Rename stays active-only in the UI. Use one source per claim and allow many claims per source. Correct evidence by adding a citation and disputing the earlier claim. Show citations as inert text. Never contact a supplied URL.

### Integration

- Baseline packages/contracts/src/index.ts exports Topic and Result<T>. Target adds type-only ResearchSource {id, kind, value}, Claim {id, sourceId, text, status}, Research {sources, claims} and corresponding write inputs. IDs are UUID strings. Both arrays use insertion order, oldest first.
- Baseline TopicStore has insert, list and patchTopic. Extend MemoryTopicStore and PrismaTopicRepository with research(topicId), addSource(topicId, source), addClaim(topicId, claim), setClaimStatus(topicId, claimId, status). Return the snapshot for read, saved entity for writes and null for missing references. Keep demo state instance-local and use the existing transaction client for PostgreSQL. Add tables with independent sequence columns and a composite topic/source foreign key. Scope status updates by topic and claim. Read a consistent snapshot. Concurrent inserts must compose. Last applied status wins.
- Baseline TopicsController and TopicsService expose topic CRUD short of deletion. Add these routes under /topics/:id using JsonResponse.Ok, existing callStore translation and TopicStorageUnavailableFilter. Generate IDs server-side. Preserve topic.created semantics.
  - GET /topics/:id/research returns 200 with Research.
  - POST /topics/:id/sources accepts {kind: "url" | "citation", value: string} and returns 201 with ResearchSource.
  - POST /topics/:id/claims accepts {sourceId, text: string} and returns 201 with Claim at status "open".
  - PATCH /topics/:id/claims/:claimId accepts {status: "open" | "verified" | "disputed"} and returns 200 with Claim.
- Baseline Studio shows a detail dialog. Target mounts a keyed Research panel on demand within detail. Mirror all four paths under /api using explicit Next rewrites. Keep confirmed data until success, append successful creations and replace changed claims by ID. Ignore stale completions after navigation. Provide accessible labels, wrapped text and separate status groups.

### Failure Handling

Require exact JSON objects, canonicalize V02-compatible UUIDs to lowercase, reject NUL and malformed Unicode. Count raw Unicode code points before trimming. Require nonblank trimmed values. Limit citations and claims to 1000 and URLs to 2048. Require an explicit http:// or https:// prefix, a parseable host and no embedded credentials or internal whitespace. Preserve trimmed spelling. Reject invalid input with 400 before storage. Use 404 for absent or foreign references and sanitized 503 for storage errors. Offer manual reload after failure. Preserve drafts on rejected writes and avoid automatic replay after an ambiguous response.

## Out of Scope

- Defer brief snapshots and downstream rechecks to V04 and later features.
- Exclude source fetching, external navigation, AI inference and publishing.
- Defer edits to citation values or claim text, deletion and multi-source claims.
- Keep existing topic payloads, events and database selection unchanged.

## Stories

1. **US-001: Define research contracts** — `Workdir: packages/contracts`. No dependencies. Export the shared type-only requests and results described under Integration. Verify via consumer type checks. **No-test:** Type declarations have no runtime behavior.
2. **US-002: Persist topic evidence** — `Workdir: apps/api`. Depends on US-001. Implement the four TopicStore operations in both stores with scoped IDs, detached results and additive migrations. Use disposable schemas for database tests.
3. **US-003: Expose research through Fastify** — `Workdir: apps/api`. Depends on US-002. Implement all four exact routes and validate before calling storage. Use real Fastify injection and spy on TOPIC_STORE. Cover both storage modes.
4. **US-004: Open Research and attach sources** — `Workdir: apps/web`. Depends on US-003. Add explicit rewrites and mount Research in Studio. Reuse the existing built Next browser test pattern. Guard pending writes and stale responses.
5. **US-005: Record and review claims** — `Workdir: apps/web`. Depends on US-004. Complete the Research panel with source selection, claim entry and three status groups. Keep changes local to the selected topic.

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

- `apps/api/src/modules/topics/topics.controller.ts`
- `apps/api/src/modules/topics/topics.service.ts`
- `apps/api/src/modules/topics/topic-store.ts`
- `apps/api/test/topic-management-http.test.mjs`
- `apps/api/test/db/topic-management-http.test.mjs`

**US-004**

- `apps/web/app/page.tsx`
- `apps/web/app/studio.css`
- `apps/web/next.config.mjs`
- `apps/web/test/topic-actions.test.mjs`
- `apps/web/test/studio-browser.test.mjs`

**US-005**

- `apps/web/app/research.tsx`
- `apps/web/app/studio.css`
- `apps/web/test/research.test.mjs`
- `apps/web/app/page.tsx`

### Creates

**US-002**

- `apps/api/prisma/migrations/0003_research/migration.sql`
- `apps/api/test/research-cases.mjs` — shared integration scenarios
- `apps/api/test/research-store.test.mjs`
- `apps/api/test/db/research-store.test.mjs`

**US-003**

- `apps/api/test/research-http.test.mjs`
- `apps/api/test/db/research-http.test.mjs`

**US-004**

- `apps/web/app/research.tsx`
- `apps/web/test/research-browser.mjs` — shared browser setup
- `apps/web/test/research.test.mjs`

**US-005**

- `apps/web/test/claims.test.mjs`

### Modifies

**US-002**

- `apps/api/test/db/topic-store.test.mjs` — rename the fixture table to simulate unavailability with incoming foreign keys.
- `apps/api/test/db/topics-http.test.mjs` — use the same rename in isolated outage fixtures. Keep every assertion.

**US-004**

- `apps/web/test/topic-actions.test.mjs` — add a serial proxy case alongside startUpstreamSpy to avoid parallel port 8080 listeners. Preserve existing assertions.

### Seams

- US-001 to US-002 and US-003 use type-only imports checked by the workspace build.
- US-002 to US-003 exercise all four store methods from injected HTTP requests.
- US-003 to US-004 and US-005 verify the Next proxy and exact browser requests.
- US-004 to US-005 select a just-created source by its returned ID in the browser.

## Acceptance Criteria

### US-001: Define research contracts

- [review] In packages/contracts/src/index.ts the exported ResearchSource and source input encode the two citation kinds.
- [review] In packages/contracts/src/index.ts the exported Claim and write inputs distinguish creation from status changes.
- [review] In packages/contracts/src/index.ts Research contains typed source and claim arrays.

### US-002: Persist topic evidence

- [integration] Applying 0003_research over a populated V02 database leaves archived and active topic lists identical to their pre-migration values.
- [integration] In each store research on an existing topic starts with two empty arrays.
- [integration] Both stores return null for each operation on a missing topic.
- [integration] After inserting two sources and two claims on one source both stores read the exact supplied records in insertion order.
- [integration] Both stores return null for addClaim on B referencing A's source without creating a row.
- [integration] A direct PostgreSQL insert linking B to A's source fails a foreign key constraint.
- [integration] Both stores return null for a status update under B targeting A's claim and preserve A's snapshot.
- [integration] Repeated updates from verified to disputed and back to open in either store preserve all fields except status.
- [integration] In both stores concurrent source inserts on one topic leave both records readable.
- [integration] Each store retains research after retitle, archive, a status change while archived and restore.
- [integration] Mutating returned objects leaves the demo store's next read unchanged.
- [integration] During overlapping snapshot reads and sequential source then claim creation, each returned claim references a source in that snapshot in both stores.
- [integration] A second demo application has no access to the first application's research.
- [integration] Reopening the PostgreSQL application returns the saved snapshot including the last status.

### US-003: Expose research through Fastify

- [integration] GET /topics/:id/research with an uppercase UUID calls research with lowercase id and returns the snapshot in the 200 success envelope.
- [integration] POST /topics/:id/sources for both kinds calls addSource with canonical topic id and a generated UUID plus trimmed input, returning the saved source in the 201 envelope.
- [integration] POST /topics/:id/claims calls addClaim with canonical IDs, generated claim UUID, trimmed text and open status, returning the saved claim in the 201 envelope.
- [integration] PATCH /topics/:id/claims/:claimId for each allowed status calls setClaimStatus with lowercase IDs and that status, returning the saved claim in the 200 envelope.
- [integration] Malformed path or source UUIDs yield 400 before store access.
- [integration] Missing, extra or wrongly typed fields including client-supplied initial status yield 400 before storage.
- [integration] Unknown kinds and unsupported status values yield 400 before storage.
- [integration] Blank, NUL or unpaired surrogate text in any evidence field yields 400 before storage.
- [integration] Raw inputs at 1000 code points for citation or claim and 2048 for valid URLs succeed including supplementary characters.
- [integration] One extra raw code point including trailing padding yields 400 before storage for each limit.
- [integration] Non-HTTP schemes, malformed hosts, missing explicit scheme, credentials and internal whitespace yield 400 before addSource.
- [integration] Null store results including cross-topic source and claim references map to 404 on the corresponding route.
- [integration] Rejected calls on all four routes return sanitized 503 without a synthetic driver secret.
- [integration] In demo and PostgreSQL the creation and status workflow reads back the same linked evidence via GET without extra topic.created events.

### US-004: Open Research and attach sources

- [integration] A loopback upstream spy receives all four rewritten requests with exact method, path and body from built Next.
- [integration] Opening Research from active or archived detail requests GET /api/topics/:id/research for the selected ID.
- [integration] An empty snapshot offers URL and manual citation entry with labeled controls.
- [integration] Submitting either kind sends one POST /api/topics/:id/sources with only kind and trimmed value despite repeated clicks during a pending request.
- [integration] Source forms reject raw over-limit input including trailing padding before sending any request.
- [integration] A successful source response appends the server record once without reloading.
- [integration] URL and HTML-like citation fixtures render as inert text without external requests.
- [integration] A failed read shows an alert and Retry loads the selected topic.
- [integration] A failed source write retains input and confirmed records without automatic retry.
- [integration] After a lost source response manual reload shows the committed source once without replaying the POST.
- [integration] Opening B before A completes prevents late reads or writes for A appearing under B.
- [integration] At 360 and 1280 pixels long citations fit the dialog without horizontal scrolling.

### US-005: Record and review claims

- [integration] An empty source list prevents claim submission and explains how to add evidence.
- [integration] Adding a source makes its returned ID selectable immediately.
- [integration] Raw claim text over 1000 code points including trailing padding prevents submission.
- [integration] Submitting a claim sends only the selected sourceId and trimmed text to POST /api/topics/:id/claims.
- [integration] The saved claim appears in Open beside its matching citation even with two available sources.
- [integration] Choosing each status sends PATCH /api/topics/:id/claims/:claimId with only the target status.
- [integration] A confirmed update moves just that claim to its new group without duplication.
- [integration] Repeated pending claim submissions or status changes produce only one request per action.
- [integration] Failed creation preserves the selected source and claim draft with an alert.
- [integration] Failed status writes preserve the confirmed group and offer manual recovery.
- [integration] Reopening Research renders all three groups from GET including prior saved statuses.
- [integration] After a lost claim response manual reload shows the committed claim once without replaying the POST.
- [integration] Switching topics ignores late claim creation and status responses.
- [integration] At 360 and 1280 pixels a keyboard user can submit and reclassify a long claim without horizontal scrolling.
