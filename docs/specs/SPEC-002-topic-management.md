# SPEC: V02 Topic management

## Summary

Give a creator a searchable studio for opening, retitling, archiving and restoring topics in either PostgreSQL or the single-instance demo. Keep the original identity, format and video treatment across every change. Use the [approved studio](../ui/README.md) for the Topics and Archive surfaces.

## Motivation

V01 preserves a backlog but offers only creation and listing. Creators need to correct a title and put finished work away without starting over. V03 needs a stable topic to own its sources.

## Design

### Approach

Keep the V01 public Topic shape. Read one collection at a time and open a topic from the loaded rows by UUID. The active and archived collections are disjoint. Use explicit archive targets rather than a toggle. Each write changes a single field atomically. Concurrent edits to distinct fields compose. For the same field, the last applied write wins.

Follow [Topics](../ui/topics.png) and the [studio guide](../ui/README.md). Show genuine title, format, optional treatment and visible count. The API has insertion order but no modification time, so offer Newest first, Oldest first and Title A–Z. Select collection, then intersect a trimmed case-insensitive literal title substring with format membership, then sort. Both participates in Post and Video. The Both filter selects only dual outputs.

### Failure Handling

| Condition | Observable recovery | Owner |
| --- | --- | --- |
| Invalid patch or collection selector | HTTP 400 before storage | US-002 |
| Valid UUID absent | HTTP 404 | US-002 |
| Store rejects read or write | Stable public HTTP 503, manual retry | US-002 |
| Collection load fails | Visible load alert and Retry for that collection | US-004 |
| Creation fails | Retain the entered title for correction | US-004 |
| Management write fails | Retain confirmed data and show an alert with a manual recovery path | US-005 |

### Integration


Grounded at `052d6f3`. Read-only references:

- `packages/contracts/src/index.ts` gives Topic the fields id, title, format and optional style. Result<T> wraps successful data with ret. Public responses stay compatible.
- `apps/api/src/modules/topics/create-topic.dto.ts` checks raw title length 1–160 and a non-whitespace character. Keep existing POST behavior and its single topic.created event.
- `apps/api/test/db/topics-http.test.mjs` demonstrates Fastify injection, isolated fixtures and spying on the selected TOPIC_STORE. Its AC-7 checks the argument-free active read. Use synthetic data and disposable schemas in the database suite.
- `apps/web/test/studio-footer.test.mjs` reads the literal footer in page.tsx. Retain its static demo and PostgreSQL guidance. Keep the approved brand mark in `apps/web/app/icon.svg`.

Baselines locate existing code only. Implement the targets.

| Location | Baseline | Target |
| --- | --- | --- |
| apps/api/prisma/schema.prisma · Topic | id, title, format, style, unique seq | Add internal archived Boolean with default false in a forward migration preserving existing rows and seq |
| topic-store.ts · TopicStore, topic-storage.module.ts · MemoryTopicStore, prisma-topic.repository.ts · PrismaTopicRepository | list() returns Promise<Topic[]> newest first | list(archived?: boolean) returns Promise<Topic[]> for one collection, default active. Add patchTopic(id: string, change: { title: string } or { archived: boolean }) returning Promise<Topic or null> |
| topics.service.ts · TopicsService | list() delegates to the selected store | list(archived?: boolean) preserves the zero-argument active call. Add patchTopic with a validated single-field change and missing-record handling |
| topics.controller.ts · TopicsController | list() wraps active data | list accepts an optional archived selector. Add PATCH /topics/:id and return the saved public Topic |
| apps/web/next.config.mjs · rewrites() | Exact /api/topics proxy | Preserve collection queries and also forward /api/topics/:id to the matching loopback API path |
| apps/web/app/page.tsx · topics<T> and Studio() | Collection-only fetch helper and inline creation form | Address collection and individual requests. Present the approved studio shell, creation dialog, selected topic and archive with confirmed data |
| apps/web/app/studio.css | Single column backlog | Responsive grid, list and mobile navigation following docs/ui/studio.css |

Example store operation inside the existing Nathapp repository. A narrow write avoids overwriting another field from a stale read. Keep the existing transaction context and public mapper. A missing record maps to null before the service translates transport failures.

```ts
const rows = await this.tx.getClient<PrismaClient>().topic.updateManyAndReturn({
  where: { id },
  data: change,
});
return rows.length ? this.toDomain(rows[0]) : null;
```

The memory equivalent updates by ID in the original insertion position and returns a public copy. Collection reads exclude the other state. A repeated archive or restore succeeds with the same membership. Archive state stays internal. The editor offers retitling on active topics. Field writes by ID remain valid in either state.

Wire example for topic A, UUID `5a377351-ae29-4951-8656-570e22935f24`, a Both topic with Color treatment. PATCH /topics/5a377351-ae29-4951-8656-570e22935f24 accepts exactly one of `{"title":"  Sunset  "}`, `{"archived":true}` or `{"archived":false}`. Validate the raw title length against 1–160 characters before trimming. For example, 159 ASCII letters between two spaces is invalid. A successful retitle yields HTTP 200 with `{"ret":0,"data":{"id":"5a377351-ae29-4951-8656-570e22935f24","title":"Sunset","format":"Both","style":"Color"}}`. GET /topics?archived=true reads the archive. GET /topics and GET /topics?archived=false read active rows. Browser paths add /api.

For browser verification the existing web Node test glob can launch the built Next app on a free loopback port and intercept requests in Chromium. An isolated loopback upstream can exercise the actual Next rewrite. The root test task already builds first. A root development dependency and browser setup in the check job keep web stories within apps/web.


## Out of Scope

- Permanent deletion and retention timers are excluded. Archived topics remain recoverable indefinitely.
- Changing format or video treatment after creation is excluded. V02 edits title and archive membership only.
- Per-topic URLs, server-side search, pagination and modification timestamps are deferred. This release opens loaded rows in the studio.
- Source counts, approval states, research and production controls belong to V03–V20. Omit unavailable data and future navigation destinations.
- Authentication, tenant isolation and remote exposure require a separate access design. Preserve loopback access.
- New event types, request deduplication and automatic replay after an ambiguous write are deferred. The creator can reload confirmed state.
- US-001 only: Optimistic version checks and conflict prompts for concurrent changes to the same field are deferred because each field uses last applied write wins.
- US-002 only: Custom error text for HTTP 400 and 404 is deferred to existing framework conventions. Status codes remain binding.
- US-004 only: Exact pixel parity, animation and saved layout preferences are deferred. The approved responsive hierarchy and functional controls remain in scope.
- US-005 only: Cross-tab synchronization is deferred. Another tab can reload its collection.
- Changes to nax configuration and rule stores are outside the workflow. Any required adjustments are manual follow-up.

## Stories

1. **US-001: Persist reversible topic changes** — `Workdir: apps/api`. No dependencies. Extend both selected stores with filtered reads and atomic field updates. Add a forward migration, preserve insertion order and exercise upgrade, isolation and restart. Producer S1.
2. **US-002: Manage collections through Fastify** — `Workdir: apps/api`. Depends on US-001. Expose collection selection and single-field PATCH through TopicsController and TopicsService. Exercise the real Nest wiring with disposable PostgreSQL and isolated demo tests. Consumer S1 and producer S2.
3. **US-003: Prepare browser verification** — `Workdir: .`. No dependencies. Declare Playwright at the workspace root, refresh the Bun lock and provision Chromium before the existing check job runs tests. Document the local setup and build prerequisite in the root README. Producer S3. **No-test:** Only dependency metadata, CI setup and contributor instructions change.
4. **US-004: Browse and create in the studio** — `Workdir: apps/web`. Depends on US-002, US-003. Implement the responsive Topics and Archive views, search, filters, ordering, grid/list, loading recovery and creation dialog. Exercise the built app in Chromium from the existing Node test suite. Consumer S2 and S3, producer S4.
5. **US-005: Open and manage a topic** — `Workdir: apps/web`. Depends on US-002, US-004. Add topic detail, title editing, archive and restore actions with failure recovery and individual proxy routing. Use the US-004 studio surfaces. Consumer S2 and S4.

Verification notes. Run `bun run lint`, `bun run type-check`, `bun run test` and `bun run build` from the root. The API database suite runs after the API build with `bun run test:db` in apps/api and a disposable VEYRA_TEST_DATABASE_URL. Keep ordinary API tests database-free. The root browser setup serves both web stories. Retitling is a data edit with no code removals or terminal cleanup.

### Context Files

**US-001**

- `apps/api/prisma/schema.prisma` — public and internal model fields
- `apps/api/src/modules/topics/topic-store.ts` — selected storage contract
- `apps/api/src/modules/topics/prisma-topic.repository.ts` — Nathapp transaction-aware implementation
- `apps/api/src/modules/topics/topic-storage.module.ts` — demo store and binding
- `apps/api/test/db/fixtures.mjs` — disposable schemas and custom migration hook

**US-002**

- `apps/api/src/modules/topics/topic-store.ts` — S1 contract extended by US-001
- `apps/api/src/modules/topics/topics.service.ts` — normalization and failure translation
- `apps/api/src/modules/topics/topics.controller.ts` — Fastify entry points
- `apps/api/src/modules/topics/create-topic.dto.ts` — existing input limits
- `apps/api/test/db/topics-http.test.mjs` — live store spies and response invariants

**US-003**

- `package.json` — root tooling and Bun version
- `.github/workflows/ci.yml` — existing check job
- `turbo.json` — build-before-test dependency
- `README.md` — local setup instructions

**US-004**

- `docs/ui/README.md` — approved hierarchy, status visibility and responsive rules
- `docs/ui/studio.css` — palette and layout reference
- `apps/web/app/page.tsx` — current studio, requests and storage footer
- `apps/web/app/studio.css` — existing application styles
- `packages/contracts/src/index.ts` — public topic and result types

**US-005**

- `apps/web/app/page.tsx` — studio and confirmed collection state from US-004
- `apps/web/app/studio.css` — shared styles from US-004
- `apps/web/next.config.mjs` — current collection rewrite
- `apps/web/test/studio-browser.test.mjs` — browser scenarios created by US-004
- `docs/ui/README.md` — topic and archive interaction guidance

### Creates

**US-001**

- `apps/api/prisma/migrations/0002_topic_archive/migration.sql` — additive archive flag
- `apps/api/test/db/topic-management.test.mjs` — upgrade and repository checks
- `apps/api/test/memory-topic-management.test.mjs` — isolated demo operations

**US-002**

- `apps/api/test/topic-management-http.test.mjs` — validation, error translation and demo routing
- `apps/api/test/db/topic-management-http.test.mjs` — persisted route behavior

**US-004**

- `apps/web/test/studio-browser.test.mjs` — built Next app and browser interactions

**US-005**

- `apps/web/test/topic-actions.test.mjs` — topic management and proxy checks

### Modifies

None. Existing assertions remain valid. In particular GET /topics still calls list with zero arguments, V01 public objects remain exact, and the literal footer in page.tsx retains both storage explanations. Add separate behavior tests without weakening existing suites.

### Seams

- S1 · US-001 → US-002. Spy on TOPIC_STORE from an initialized application. Enter through GET /topics?archived=true and PATCH /topics/:id to check the selected arguments.
- S2 · US-002 → US-004 and US-005. Browser navigation and confirmed edits exercise collection queries and exact single-field request bodies. Verify the Next proxy separately at its upstream HTTP boundary.
- S3 · US-003 → US-004. Browser coverage consumes the root installation and hosted Chromium setup. No new application symbol crosses this tooling boundary.
- S4 · US-004 → US-005. Open rows by ID in both views. Reuse the same component-local collection state. Verify user actions at the network boundary with duplication and failure cases.


## Acceptance Criteria

### US-001: Persist reversible topic changes

- [integration] Apply 0001_topics, insert a fixture, then apply 0002_topic_archive in that schema. The original topic's archived value is false.
- [integration] The migration preserves the existing fixture's original id and seq pair exactly.
- [integration] In both TOPIC_STORE implementations, patchTopic(A.id, {title:"Sunset"}) returns exactly A with title Sunset, including the original Both format and Color style.
- [integration] For a Post in each store, patchTopic with archived true returns the original public Post object exactly.
- [integration] In each store, list() after archiving A from a newest-first collection [B,A] returns [B].
- [integration] In each store, list(true) after archiving A then B returns [B,A] in insertion order with the newest insertion first.
- [integration] Applying archived true twice to A in each store leaves list(true) equal to [A].
- [integration] Applying archived false twice to archived A in each store returns the active list to [B,A] when B was inserted later.
- [integration] For either supported change to a missing UUID, patchTopic returns null in each store.
- [integration] Overlapping title and archive changes on A in each store leave list(true) equal to [A with the new title].
- [integration] Two successive title changes on A in each store leave the second title in list().
- [integration] A forced rollback around patchTopic(A.id, {archived:true}) in the Nathapp transaction manager leaves A active.
- [integration] A new PostgreSQL application on the same schema reads the retitled A from list(true) after the writing application archives A and closes.
- [integration] A fresh demo application sees an empty archive after a different demo instance archives A.

**Out of scope:** Version conflict prompts for same-field edits are deferred because the store applies individual field writes in database or memory order.

### US-002: Manage collections through Fastify

- [integration] With a spy on the injected store, Fastify GET /topics?archived=true calls list once with true (S1).
- [integration] GET /topics?archived=false returns the same active Result envelope as GET /topics in both modes.
- [integration] After archiving A, the JSON response to GET /topics?archived=true equals {"ret":0,"data":[A]} in either storage mode.
- [integration] GET /topics rejects any supplied archived selector except a single literal true or false with HTTP 400, including blank, 1 and repeated selectors.
- [integration] With a store spy, PATCH /topics/5a377351-ae29-4951-8656-570e22935f24 with {"title":"  Sunset  "} calls patchTopic once with A.id and {"title":"Sunset"} (S1).
- [integration] For each boolean target, PATCH /topics/5a377351-ae29-4951-8656-570e22935f24 calls the selected store's patchTopic once with A.id and the exact {"archived":true} or {"archived":false} request (S1).
- [integration] For each valid PATCH example on a freshly created Both topic in either mode, compare the complete result to (200, {"ret":0,"data":expectedTopic}). Use the assigned UUID. The expectedTopic fixture is A with title Sunset for the title case and A unchanged for either boolean.
- [integration] In both modes PATCH with archived true followed by archived false restores the original public record to GET /topics.
- [integration] In both modes, archive A via PATCH, then PATCH its ID with {"title":"Sunset"}. GET /topics?archived=true returns the single archived record A with title Sunset.
- [integration] For each malformed request fixture, Fastify returns HTTP 400. Fixtures cover PATCH /topics/bad-id with {"archived":true} and PATCH to a valid ID with empty or non-object body, mixed fields, any unknown field, non-boolean archived or non-string title.
- [integration] PATCH for an existing topic returns HTTP 400 for each invalid raw title, including empty, whitespace-only, NUL-bearing, unpaired surrogate and 161 characters made of 159 letters surrounded by two spaces.
- [integration] In each invalid request fixture, a spy on the relevant store method records zero calls (patchTopic for PATCH or list for an invalid archived selector).
- [integration] PATCH of either change to an unknown valid UUID returns HTTP 404.
- [integration] For either list(true) or patchTopic rejecting with a synthetic connection detail, the complete Fastify response tuple equals (503, {"ret":-503,"message":"Topic database unavailable"}).
- [integration] An EventEmitter2 listener registered after creation observes zero topic.created events across title edit, archive and restore.

**Out of scope:** Framework wording for bad requests and missing topics is left open because the web uses HTTP status for recovery.

### US-003: Prepare browser verification

- [review] The root package.json devDependencies declares playwright as shared browser tooling.
- [review] The root workspace entry in bun.lock records the matching playwright dependency for frozen installs.
- [review] The check job in .github/workflows/ci.yml provisions Chromium and its Linux dependencies from the installed Playwright version before web tests.
- [review] The local setup section of README.md describes installing Chromium and building the web app before running its workspace tests directly.

### US-004: Browse and create in the studio

- [integration] Opening / in Chromium with an intercepted GET /api/topics yields the server-ordered sequence of active topic IDs in the default grid (S2).
- [integration] For six topics, measure the first grid row in Chromium. Its card count is three at 1440 px and one at 390 px.
- [integration] At 390 px with a 160-character title in Topics, the page scroll width stays within the viewport.
- [integration] Selecting List view for six topics at 1440 px yields six distinct row positions.
- [integration] For each format filter, compare the visible ID sequence against this table for the same Post P, Video V and Both A fixture in server order. All topics → [P,V,A], Post → [P,A], Video → [V,A], Both → [A].
- [integration] Searching for "  SUN.  " under Post returns only Post and Both titles with the literal substring "sun." regardless of case.
- [integration] For each sort selection compare the ordered titles of the filtered matches against the expected sequence. Newest first → [Zulu, Alpha, Delta], Oldest first → [Delta, Alpha, Zulu], Title A–Z → [Alpha, Delta, Zulu].
- [integration] Clicking Archive from the visible desktop rail at 1440 px or the opened studio drawer at 390 px records one GET /api/topics?archived=true on the browser network spy (S2).
- [integration] In Archive, the visible count equals the intersection of archived rows, the search term and the selected format.
- [integration] An older active response delivered after the archive response leaves only the archive rows visible.
- [integration] When the active GET /api/topics fails, the collection status region shows the load alert as its sole state.
- [integration] Clicking Retry after a failed archive load renders the recovered archive response.
- [integration] Submitting New topic for a Post titled Shore after choosing a video treatment then switching to Post sends exactly {"title":"Shore","format":"Post"} to POST /api/topics.
- [integration] For a Video or Both submission titled Shore with Documentary selected, the first card in the default grid shows the confirmed summary “Shore · Video · Documentary” or “Shore · Both · Documentary” for the corresponding fixture.
- [integration] A failed POST /api/topics leaves the title Shore available in the creation dialog for another attempt.

**Out of scope:** Exact pixel matching and persisted view preferences are deferred. Verify the approved layout at representative desktop and phone widths.

### US-005: Open and manage a topic

- [integration] In Grid and List fixtures, opening the second of two same-title topics presents its unique “Video · Simple” summary in the detail view (S4).
- [integration] Selecting Rename for A and confirming Sunset sends exactly one PATCH /api/topics/5a377351-ae29-4951-8656-570e22935f24 with {"title":"Sunset"} through the browser network spy (S2).
- [integration] A successful edit replaces only A's visible title with the server-returned title when another topic shares its old title.
- [integration] Cancelling Rename leaves the browser PATCH request count at zero.
- [integration] Confirming Archive topic on A sends exactly one PATCH /api/topics/5a377351-ae29-4951-8656-570e22935f24 with {"archived":true} (S2).
- [integration] After successfully archiving A from [A,B] with identical titles, the visible active ID sequence equals [B].
- [integration] Confirming Restore topic on archived A sends exactly one PATCH /api/topics/5a377351-ae29-4951-8656-570e22935f24 with {"archived":false} (S2).
- [integration] After restoring retitled A and reloading Topics, the active collection equals [B,A with title Sunset] for a later-inserted B.
- [integration] Re-triggering the same confirmation while a title or membership request is pending leaves the PATCH count at one.
- [integration] A failed PATCH from Rename, Archive topic or Restore topic preserves the last confirmed collection for a network failure, HTTP 400, 404 or 503.
- [integration] Each failed PATCH presents a recovery alert offering Reload.
- [integration] Clicking Reload in the recovery alert requests the current collection again.
- [integration] With an upstream HTTP spy at the loopback API, PATCH /api/topics/5a377351-ae29-4951-8656-570e22935f24 through Next forwards the corresponding PATCH /topics/5a377351-ae29-4951-8656-570e22935f24 with {"archived":true} unchanged.
- [integration] With the upstream HTTP spy, opening Archive through the built Next app delivers GET /topics?archived=true to the API.

**Out of scope:** Synchronizing other tabs is deferred because the collection is refreshed explicitly.
