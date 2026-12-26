# SPEC: Private media library

## Summary

Let a creator import approved photos, audio and clips for a topic, record permission to use them and see which media a saved Video storyboard still needs before rendering.

## Motivation

V12 preserves five timed scenes and their captions. A creator still has to remember which local files belong to each scene and whether they have permission to use them. An offline checklist should identify the exact gaps while the Post remains available for independent review and export.

## Design

### Approach

Use a topic library with immutable imports. Store private bytes alongside metadata in PostgreSQL and use process memory for the resettable demo. Require explicit approval and a rights note for every import. Show a checklist for the exact saved storyboard, with one photo or clip for each of Hook, Setup, Change, Result and Takeaway. Audio is optional for the entire revision. Reusing a visual is allowed. Media readiness answers only whether the selected assets are present. It confers no editorial approval.

### Integration

Baselines locate the current implementation. Implement the targets.

- Baseline — packages/contracts/src/index.ts exposes Result<T> with ret and data. Target — extend the type-only barrel with MediaImport, MediaAsset, MediaSelection and MediaView.
- Baseline — TopicStore in apps/api/src/modules/topics/topic-store.ts handles revisions through MemoryTopicStore and PrismaTopicRepository. Target — add importMedia(topicId, input), readMedia(topicId, revisionId), listMedia(topicId) and setMedia(topicId, revisionId, input) to both backends. Follow the existing transaction and schema selection in prisma-topic.repository.ts. Extend schema.prisma with media and slot rows.
- Baseline — TopicsController and TopicsService handle revision routes. Target — expose the three media operations below through the existing service and storage failure mapping.
- Baseline — apps/web/next.config.mjs rewrites selected topic paths. Target — add both media paths. Baseline — OutputsPanel renders saved history in apps/web/app/outputs.tsx. Target — mount a revision-keyed MediaLibrary for the saved Video head when revisionStoryboard(kind, entry) returns a board. That existing helper calls decodeStoryboard(entry.revision.text). Keep the V12 text format intact.
- Read only — apps/web/test/outputs-browser.mjs supplies a built studio with request interception. Use synthetic data following docs/ui/README.md.

### Wire example

Use symbolic UUIDs T for topic, R for revision and A for asset throughout. Under /topics/T, POST media accepts MediaImport and returns 201 with a MediaAsset. GET outputs/Video/revisions/R/media returns 200 with a MediaView. PUT at that same path accepts MediaSelection and returns 200 with the updated MediaView. Use the existing Result envelope with ret 0 on success. Browser paths add /api.

```json
{
  "import": {"name":"demo.png","mime":"image/png","base64":"iVBORw0KGgo=","approved":true,"rights":"Original work"},
  "asset": {"id":"A","name":"demo.png","mime":"image/png","size":8,"rights":"Original work"},
  "selection": {"slot":"Hook","assetId":"A"},
  "view": {"revisionId":"R","assets":[{"id":"A","name":"demo.png","mime":"image/png","size":8,"rights":"Original work"}],"slots":{"Hook":"A","Setup":null,"Change":null,"Result":null,"Takeaway":null,"Audio":null}}
}
```

The synthetic payload illustrates signature checking only. Use the exact shape for each operation separately. A null assetId clears one slot. The API binds slots to any same-topic saved Video revision. Only the web client interprets storyboard text.

### Validation and operation

For the import route alone allow a 16 MiB JSON wire body. A Fastify onRoute hook before route registration is one possible way to set bodyLimit only for that POST. First enforce the wire cap, then exact fields and types, then trimmed name and rights (1–120 and 1–500 Unicode code points respectively, no NUL or unpaired surrogates in either field, no control characters or path separators in names). Use standard canonical base64 including required padding. After decoding enforce the 10 MiB cap before checking signatures. PNG starts with the example bytes, JPEG with FF D8 FF, WAV with RIFF at offset 0 and WAVE at 8, MP4 with ftyp at 4. Store trimmed labels. Use distinct UUIDs and database insertion sequence for ordering. A slot key is (topic, revision, slot). Persist a single validated replacement atomically or clear that key. Use composite foreign keys from slots to (topicId,id) on both assets and output_revisions. Add matching unique constraints in 0007 for assets and 0008 for revisions. Asset bytes are immutable and private.

For a built proxy smoke test use an isolated process pair on loopback with the rewrite destination redirected to a free test port through test-only configuration or an isolated manual verification on 8080 outside parallel test processes. Stub no proxy in this case. For other studio cases intercept requests. Render readiness from confirmed selections only. Treat structurally invalid responses, duplicate asset IDs and incorrect revision identity as unknown. Structurally valid unresolved or mistyped slot references are missing and block Media ready, including a selected but invalid Audio. Only null Audio is optional. Give each mutation one pending state shared across controls. Discard stale results when identity changes.

### Failure Handling

Reject invalid imports before storage. Reject wrong-topic assignments without changing existing selections. Treat unreadable responses as unknown readiness. Offer manual refresh after ambiguous writes. Never silently repeat an import.

## Out of Scope

- Exclude rendering, job dispatch, generation, playback, export and publication from this library.
- Exclude external media requests, public file URLs, raw byte downloads and media or rights content in logs.
- Exclude authentication and remote hosting because the studio runs on trusted loopback.
- Exclude legal verification, automatic license expiry, editing rights, asset deletion and retention policies because imports are immutable creator attestations.
- Exclude file deduplication, resumable uploads and aggregate quotas because each explicit import creates an independent record in this local pilot.
- Exclude deep codec inspection and malware scanning because V13 checks signatures without decoding or executing content.
- On Video save, copy the previous head’s assigned imports and optional WAV atomically. For a generated clip, carry the original source photo because a promotion is specific to its revision. Keep old slots independent and leave new jobs, approvals and decisions empty.
- Exclude cross-client conflict prompts because each slot uses the last committed valid selection.
- Exclude changes to revision text, decisions, Post exports and provider configuration.

## Stories

1. **US-001: Define media contracts** — `Workdir: packages/contracts`. No dependencies. Check typed fixtures including negative assignments with the existing contracts type-check.
2. **US-002: Persist approved imports** — `Workdir: apps/api`. Depends on US-001. Extend both stores with importMedia and listMedia(topicId) using 0007_media and private bytes. Share store cases across demo and isolated PostgreSQL.
3. **US-003: Bind media to saved Video revisions** — `Workdir: apps/api`. Depends on US-002. Add readMedia and setMedia with 0008_media_slots. Extend the shared store cases. Call listMedia(T) for the library in a valid readMedia(T,R).
4. **US-004: Expose validated media routes** — `Workdir: apps/api`. Depends on US-003. Validate the wire inputs and connect both backends through TopicsService. Exercise the real Fastify app with synthetic payloads.
5. **US-005: Import media from the studio** — `Workdir: apps/web`. Depends on US-004. Add rewrites for both paths. Mount MediaLibrary with topicId and revisionId on the saved storyboard head. Offer explicit load, import and refresh.
6. **US-006: Check and assign saved media** — `Workdir: apps/web`. Depends on US-005. Extend MediaLibrary with per-slot choices and confirmed readiness. Use the existing browser harness and separate synthetic fixtures.

### Context Files

**US-001**

- `packages/contracts/src/index.ts`
- `packages/contracts/src/writing-contracts.test.ts`

**US-002**

- `apps/api/prisma/schema.prisma`
- `apps/api/src/modules/topics/topic-store.ts`
- `apps/api/src/modules/topics/topic-storage.module.ts`
- `apps/api/src/modules/topics/prisma-topic.repository.ts`
- `apps/api/test/db/fixtures.mjs`

**US-003**

- `apps/api/prisma/schema.prisma`
- `apps/api/src/modules/topics/topic-store.ts`
- `apps/api/src/modules/topics/topic-storage.module.ts`
- `apps/api/src/modules/topics/prisma-topic.repository.ts`
- `apps/api/test/media-store-cases.mjs` — created by US-002

**US-004**

- `apps/api/src/app-wiring.ts`
- `apps/api/src/modules/topics/topics.controller.ts`
- `apps/api/src/modules/topics/topics.service.ts`
- `apps/api/src/modules/topics/topic-store.ts`
- `apps/api/test/revision-http-cases.mjs`

**US-005**

- `apps/web/next.config.mjs`
- `apps/web/app/outputs.tsx`
- `apps/web/test/outputs-browser.mjs`
- `packages/contracts/src/index.ts`
- `docs/ui/README.md`

**US-006**

- `apps/web/app/media-library.tsx` — created by US-005
- `apps/web/app/outputs.tsx`
- `apps/web/test/outputs-browser.mjs`
- `apps/web/test/media-library.test.mjs` — created by US-005
- `apps/web/app/storyboard.ts`

### Creates

**US-001**

- `packages/contracts/src/media-contracts.test.ts`

**US-002**

- `apps/api/prisma/migrations/0007_media/migration.sql`
- `apps/api/test/media-store-cases.mjs`
- `apps/api/test/media-store.test.mjs`
- `apps/api/test/db/media-store.test.mjs`

**US-003**

- `apps/api/prisma/migrations/0008_media_slots/migration.sql`

**US-004**

- `apps/api/test/media-http.test.mjs`

**US-005**

- `apps/web/app/media-library.tsx`
- `apps/web/test/media-library.test.mjs`

**US-006**

- `apps/web/test/media-selection.test.mjs`

### Modifies

None. Existing migration assertions use pinned historical fixtures. New tables and opt-in media calls preserve the existing revision responses and default browser traffic.

### Seams

US-004 exercises the US-002 import and US-003 read and selection methods through HTTP. For valid R, readMedia calls listMedia(T) on the same store to populate assets. US-005 exercises both browser rewrites. US-006 verifies PUT from a saved scene. Shared contracts are type-only.

## Acceptance Criteria

Use synthetic fixtures. Run package type checks and lint. Build before running API and web tests. Run the isolated API database suite with bun run test:db. Exercise the built studio with outputs-browser.mjs.

### US-001: Define media contracts

- [unit] MediaImport accepts the example for each mime in image/png, image/jpeg, audio/wav and video/mp4 with string name, rights and base64 plus literal true approved.
- [unit] MediaImport rejects an omitted field in each typed fixture.
- [unit] MediaImport rejects approved false at compile time.
- [unit] MediaImport rejects image/svg+xml at compile time.
- [unit] Result<MediaAsset> accepts the example metadata with string UUID id, name, rights, allowed mime and numeric size.
- [unit] A MediaAsset object literal with base64 fails type checking.
- [unit] MediaSelection accepts a string assetId or null for each of the six named slots.
- [unit] MediaSelection rejects slot Intro at compile time.
- [unit] Result<MediaView> accepts the complete example with string revisionId, MediaAsset array and six nullable string slots.
- [unit] MediaView rejects a slots record missing any named key at compile time.

### US-002: Persist approved imports

- [integration] Applying 0007_media to populated 0006 data preserves the existing RevisionView.
- [integration] Each store's importMedia(T, example) resolves to the example asset with a generated UUID for A.
- [integration] Reading the PostgreSQL media row for A after reopening yields the exact eight decoded bytes.
- [integration] An importMedia call for a missing topic resolves to null.
- [integration] Two concurrent identical importMedia calls on T produce distinct IDs.
- [integration] listMedia(T) resolves to only T's metadata in insertion order, including archived T.
- [integration] listMedia for an unknown topic resolves to null.
- [integration] After mutation of a returned asset, listMedia(T) still returns the original metadata.
- [integration] A new demo store's listMedia for a recreated T resolves to an empty array.
- [integration] Rolling back a PostgreSQL importMedia transaction leaves no asset row for that import.
- [integration] After PostgreSQL restart listMedia(T) reproduces the complete saved metadata.

### US-003: Bind media to saved Video revisions

- [integration] readMedia(T,R) for a new Video revision resolves to the example view with all six slots null when T owns A alone.
- [integration] readMedia(T,R) resolves to null for absent, foreign-topic or Post revision R.
- [integration] setMedia(T,R,selection) resolves to null for absent, foreign-topic or Post revision R.
- [integration] setMedia(T,R,example selection) returns the example view.
- [integration] setMedia permits the same photo or clip in all five visual slots of R.
- [integration] setMedia assigns an audio/wav asset to Audio.
- [integration] setMedia returns {conflict:true} for an absent or foreign-topic asset.
- [integration] setMedia returns {conflict:true} for audio in a visual slot or a visual in Audio.
- [integration] After each rejected assignment readMedia(T,R) returns the unchanged selection.
- [integration] Clearing Hook with null leaves the other five slot values intact in the returned view with Hook null.
- [integration] Concurrent setMedia writes to different slots persist both choices.
- [integration] Concurrent replacements of Hook leave exactly the last committed choice for Hook.
- [integration] After reopening PostgreSQL readMedia(T,R) reproduces all six saved selections.
- [integration] After saving a second Video revision, assigning its Hook leaves the first revision's view unchanged.
- [integration] Direct PostgreSQL slot inserts with a foreign-topic asset or revision fail the corresponding composite foreign key.

### US-004: Expose validated media routes

- [integration] Across the example and every rejection fixture injected at POST /topics/T/media, the complete importMedia call log is exactly one (T, example) call for the valid request.
- [integration] POST /topics/T/media for each supported signature returns 201 with the metadata-only example envelope adjusted for that input.
- [integration] POST media accepts exactly 10485760 decoded bytes in a compact JSON request.
- [integration] POST media returns 413 for 10485761 decoded bytes or a request above 16 MiB.
- [integration] POST media returns 400 for empty, malformed or noncanonical standard padded base64 within the limits.
- [integration] POST media returns 400 for each invalid metadata fixture (missing or extra keys, wrong types, approval other than true, violations of either text rule including lone surrogates).
- [integration] POST media returns 400 for an unsupported mime or mismatched signature.
- [integration] Inject GET /topics/T/outputs/Video/revisions/R/media with call-through spies and observe the store call sequence readMedia(T,R) then listMedia(T) for valid R.
- [integration] GET /topics/T/outputs/Video/revisions/R/media with the example selection returns the exact 200 Result envelope for the example view.
- [integration] Inject PUT /topics/T/outputs/Video/revisions/R/media with the example selection or a null clear and capture setMedia(T,R,exact submitted selection).
- [integration] PUT media returns 200 with the updated MediaView envelope on success.
- [integration] Media routes return 400 for malformed UUIDs or PUT bodies outside the exact MediaSelection shape.
- [integration] Media routes return 404 for store null.
- [integration] Throwing a storage error with a private marker from importMedia, readMedia or setMedia yields the existing sanitized 503 envelope.
- [integration] PUT media returns 409 for store conflict.

### US-005: Import media from the studio

- [integration] In OutputsPanel the Open media control from MediaLibrary with topicId T and revisionId R is available exactly when the saved head R yields a board from revisionStoryboard(kind, entry), across Post, plain Video, unsaved and saved board fixtures.
- [integration] Opening media for saved R issues GET /api/topics/T/outputs/Video/revisions/R/media.
- [integration] The Next rewrite table maps both browser media paths to their matching 127.0.0.1:8080 API paths without /api.
- [integration] A successful open displays the returned assets with names, mime, byte counts and rights as literal text.
- [integration] With a selected file and rights but approval unchecked the Import button stays disabled.
- [integration] With approval checked the studio blocks Import for a missing file or blank rights.
- [integration] Selecting a file over 10 MiB shows a size error before upload.
- [integration] Clicking Import with the approved example sends POST /api/topics/T/media with exactly the example import JSON.
- [integration] A second click during pending Import sends no additional request.
- [integration] After a confirmed 201 the studio refreshes the saved R library via GET.
- [integration] After a confirmed import the next import requires fresh approval.
- [integration] On failed or ambiguous POST the studio offers manual Refresh without automatic POST retry.
- [integration] A built Next proxy forwarding an approved 10 MiB synthetic PNG to the real local API returns 201.
- [integration] A delayed library response for T cannot populate the next topic's panel.

### US-006: Check and assign saved media

- [integration] Opening the example view lists Setup, Change, Result and Takeaway as missing in beat order.
- [integration] The five visual selectors offer only same-view photo and clip assets.
- [integration] The Audio selector offers only same-view WAV assets.
- [integration] Choosing A for Hook and confirming sends PUT /api/topics/T/outputs/Video/revisions/R/media with exactly the example selection.
- [integration] Confirming clear for Audio sends that PUT with {"slot":"Audio","assetId":null}.
- [integration] A second confirmation while PUT is pending sends no additional PUT.
- [integration] While an assignment is pending the panel withholds Media ready.
- [integration] A confirmed MediaView with five valid visuals and null Audio shows Media ready.
- [integration] An unresolved ID or incompatible asset in any populated slot, including Audio with five valid visuals, produces a blocking missing-slot warning naming that slot.
- [integration] Failed GET or PUT, malformed envelopes or mismatched revisionId show unknown readiness with Refresh.
- [integration] Manual Refresh after a lost PUT response restores the selections from the returned R view.
- [integration] After saving another storyboard a delayed response for R cannot mark the new revision ready.
- [integration] Assigning a visual while editing keeps the unsaved Video text intact.
- [integration] On Both, a media assignment leaves the approved Post download available.
- [integration] At 375 CSS pixels keyboard users can reach and confirm the Takeaway selection without horizontal scrolling.
