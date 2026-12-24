# SPEC: Video approval and export

## Summary

Review a finished private preview at a precise playback time, request a revision or approve that exact render, then download its MP4 and matching WebVTT captions. Extend the saved Video workflow without a new worker job.

## Motivation

One storyboard can produce several cuts with different media or narration. A creator needs to know which cut was approved and recover the same pair of files without carrying approval to another cut. Post decisions remain independent.

## Design

### Approach

Applies to: all stories.

Keep the saved script decision and the finished cut decision visible separately. Require V07 Approved on the current Video revision before deciding a cut. Never change the script or Post decision from the player. A ready job starts undecided. Validate approval and feedback as disjoint types, using optional never for forbidden fields. Approve or request changes once per job. To reconsider, queue a fresh render, even for a sound-only fix. A new job never inherits an earlier decision.

Review the exact lastReady job displayed by the player. Require an active topic, the current saved Video head, unflagged evidence, both artifacts and unchanged effective V17 inputs. Compare visual slots and the frozen soundtrack mode against saved selections under the topic lock. Ignore irrelevant audio changes in silent mode and irrelevant narration changes for uploaded audio. A pending or failed replacement leaves the last ready cut available if still eligible. A newer ready cut supersedes it. A non-head revision also counts as superseded. Any blocker disables both flags. Retain historical decisions. Recheck eligibility on each write and each download.

### Studio (US-005, US-006)

Place revision number, cut ID, soundtrack and review controls below playback. Show script status and cut status in text. Require loaded media. Pause and capture the current position when opening feedback. Show the frozen time as mm:ss.SSS, permit recapture and seek back from saved feedback. For example, at 12.340 seconds request “Hold the result longer” at 12340 ms. Confirm approval explicitly against the displayed cut. Keep changes to unsaved copy intact. Disable actions during conflicting operations and discard late responses after navigation or a cut change. Preserve feedback on failure for the original cut only.

### Failure Handling (US-002, US-003, US-004, US-005, US-006)

Reject invalid UUIDs, unknown fields, invalid decisions and malformed timestamps with 400. Missing or mismatched topic, revision or job returns 404. Ineligible or already decided writes and ineligible exports return 409. Sanitize storage failures as 503. Never auto-retry a decision. Reload after conflict or uncertain outcome before allowing another action. Keep playback available under V17 rules. These controls govern approved exports only. Anyone with local playback access can already save preview bytes.

### Integration

Applies to: all stories.

Grounded at 7155f76. Baselines locate the existing code. Implement the targets.

- Baseline: packages/contracts/src/index.ts defines PreviewView.latest and lastReady. Target: keep PreviewView unchanged and add CutDecision and CutReview for a separate per-job read. CutDecision is exactly one of the two POST bodies below. CutReview carries topicId, revisionId, jobId, decision (nullable), canDecide, canExport and blockedBy (null or one of archived, superseded, evidence, script, inputs, artifacts). Return the first applicable blocker in that order. When unblocked, allow a decision only if absent and export only if Approved.
- Baseline: PreviewJob owns PreviewArtifact rows in apps/api/prisma/schema.prisma. Target: add an optional one-to-one PreviewDecision keyed by job UUID with status, nullable note and nullable integer positionMs. Add migration 0012_preview_decisions. Existing jobs start undecided.
- Baseline: TopicStore, MemoryTopicStore in topic-storage.module.ts and PrismaTopicRepository expose readPreview and readPreviewMedia. Target: add readCutReview, decideCut and exportCut, each taking topicId, revisionId and jobId strings. Append CutDecision for writes or PreviewArtifactKind for export. Return promises of CutReview for reads and writes or Buffer for export, with null for missing and {conflict:true} for conflicts.
- See PrismaTopicRepository.readPreview in apps/api/src/modules/topics for the transaction and lockTopic pattern. In memory perform the same work without yielding. PostgreSQL finishPreview locks the job alone. Determine lastReady and candidate job state in one ordered query under the topic lock. That query is the eligibility instant. A finish committed before it counts. A finish committed later cannot cancel an accepted action, even if the response is still in flight. Exercise both orders with a second database session and a barrier around the query. No guarantee of commit ordering across overlapping operations. Read projectPreviewView in preview-view.ts for lastReady ordering by creation sequence. Compare effective inputs with the frozen renderer version, as in previewKey. Use cue timing parsing from preview-artifacts.ts for the maximum end time, including narration overruns.
- Baseline: TopicsService and PreviewController serve private preview bytes. Target: add review and export operations beside them. Preserve playback range responses. Add explicit browser rewrites in apps/web/next.config.mjs for each new path.
- Baseline: apps/web/app/outputs.tsx mounts VideoPreview from video-preview.tsx for the saved storyboard. Target: pass the saved revision number and refresh review state after a script decision. Bind the controls to the rendered lastReady ID. Only load review for a visible ready cut on open, manual refresh, input refresh and job change. Keep playback usable if review fails. Validate returned identity and status before enabling actions. Require consistent flags, known blockers and a matching decision on write acknowledgement.

### Wire contract

Applies to: all stories.

Use /topics/:id/outputs/Video/revisions/:revisionId/previews/:jobId as the base. Browser requests prepend /api. GET /review returns 200 for an existing ready job including blocked and historical cuts. POST /review returns 201. Both return Result<CutReview> with ret 0 and no-store. Nonready jobs return 409.

```json
{"status":"Approved"}
{"status":"Changes requested","positionMs":12340,"note":"Hold the result longer"}
```

Trim notes and reject lengths outside 1–500 Unicode code points. Reject extra fields on both variants. Require integer milliseconds from zero through the maximum WebVTT cue end inclusive, within signed 32-bit range. Map an otherwise eligible out-of-timeline write to 400 via a distinct {invalidPosition:true} store result. A missing or unusable caption file blocks the action. Export always ignores Range. Validate all request shapes before store access. Round player seconds to the nearest millisecond. Render feedback as plain text.

GET /export/video and GET /export/captions return 200 with the full original video/mp4 or text/vtt bytes, Cache-Control no-store and attachment filenames veyra-<jobId>.mp4 and veyra-<jobId>.vtt. Use two labeled download buttons. Require status 200, the matching MIME essence, exact attachment filename for the displayed job and nonempty bytes. Reject redirects. Fetch and validate each response before saving a Blob, release object URLs and never save an error body. Refuse a stale second download even if the first succeeded.

```text
within one topic transaction or synchronous memory operation
  resolve the scoped ready job and derive current blockers and decision
  read → return the projection
  decide → require canDecide, validate feedback against captions, insert once, return updated projection
  export → require canExport, copy the requested artifact from this job
```

Use synthetic video with 458 frames at 30 fps. Use five WebVTT cues starting at 0, 3, 6, 9 and 12 seconds, each ending at the next start and the last ending at 15.267. Stub loaded browser metadata with this duration. For the maximum-end parser case alone swap the last two cue blocks. Ignore timestamps in NOTE blocks. Use a 206 playback fixture separately from full export responses.

For review writes test all blockers individually by starting from an undecided eligible cut and changing only the indicated condition. Include missing video, absent captions and invalid WebVTT for artifacts. Combine blockers in priority order for read tests. Supply feedback after seek with a trimmed note and check the acknowledgement against that normalized payload. A mismatched identity, inconsistent flags, malformed response or timeout makes a write uncertain.

Race fixture: two tabs see cut A. Tab one approves A. Tab two requests changes on A and receives 409. When cut B becomes ready, both downloads for A conflict, its approval remains readable and B starts undecided.

## Out of Scope

- Publishing and public share links remain unavailable.
- Private tunnel access and mobile review are deferred to V19.
- Motion generation remains separate in V16.
- Re-encoding, burned-in captions and archive downloads are excluded.
- Collaborative discussions and decision reversal are excluded.

## Stories

1. **US-001: Define cut review contracts** — `Workdir: packages/contracts`. No dependencies. Use positive and negative typed fixtures with bun run type-check. Keep all contracts erased.
2. **US-002: Persist decisions on ready cuts** — `Workdir: apps/api`. Depends on US-001. Implement readCutReview and decideCut including the full eligibility policy, timestamps and migration. Run shared cases in memory and disposable PostgreSQL with real synthetic artifact pairs. Use separate sessions for races.
3. **US-003: Recheck eligibility and export artifacts** — `Workdir: apps/api`. Depends on US-002. Implement exportCut using the same policy in both stores. Exercise changed state after approval in both suites.
4. **US-004: Expose private review and export routes** — `Workdir: apps/api`. Depends on US-003. Exercise registered routes by Fastify injection through TopicsService with store spies.
5. **US-005: Review the playing cut** — `Workdir: apps/web`. Depends on US-004. Use built Next browser tests with synthetic media, controlled metadata and an isolated rewrite target. Add the review rewrite only.
6. **US-006: Download approved video and captions** — `Workdir: apps/web`. Depends on US-005. Add both export rewrites. Exercise browser downloads through an isolated Next rewrite target.

### Context Files

**US-001**

- `packages/contracts/src/index.ts`
- `packages/contracts/src/preview-contracts.test.ts`

**US-002**

- `apps/api/src/modules/topics/topic-store.ts`
- `apps/api/src/modules/topics/topic-storage.module.ts`
- `apps/api/src/modules/topics/prisma-topic.repository.ts`
- `apps/api/src/modules/topics/preview-artifacts.ts`
- `apps/api/prisma/schema.prisma`

**US-003**

- `apps/api/src/modules/topics/topic-store.ts`
- `apps/api/src/modules/topics/topic-storage.module.ts`
- `apps/api/src/modules/topics/prisma-topic.repository.ts`
- `apps/api/src/modules/topics/preview-view.ts`
- `apps/api/test/preview-lease-cases.mjs`

**US-004**

- `apps/api/src/modules/topics/topics.service.ts`
- `apps/api/src/modules/topics/preview.controller.ts`
- `apps/api/src/modules/topics/topics.module.ts`
- `apps/api/src/app-wiring.ts`
- `apps/api/test/preview-http.test.mjs`

**US-005**

- `apps/web/app/outputs.tsx`
- `apps/web/app/video-preview.tsx`
- `apps/web/next.config.mjs`
- `apps/web/test/video-preview.test.mjs`

**US-006**

- `apps/web/app/video-preview.tsx`
- `apps/web/next.config.mjs`
- `apps/web/test/post-export.test.mjs`
- `apps/web/test/video-preview.test.mjs`

### Creates

**US-001**

- `packages/contracts/src/cut-contracts.test.ts`

**US-002**

- `apps/api/prisma/migrations/0012_preview_decisions/migration.sql`
- `apps/api/test/cut-review-cases.mjs`
- `apps/api/test/cut-review.test.mjs`
- `apps/api/test/db/cut-review.test.mjs`

**US-003**

- `apps/api/test/cut-export-cases.mjs`
- `apps/api/test/cut-export.test.mjs`
- `apps/api/test/db/cut-export.test.mjs`

**US-004**

- `apps/api/test/cut-http.test.mjs`

**US-005**

- `apps/web/test/cut-review.test.mjs`

**US-006**

- `apps/web/test/cut-export.test.mjs`

### Modifies

**US-005**

- `apps/web/test/video-preview.test.mjs` — isolate review replies and expand the exact three-route assertion to four with /review. Preserve worker denial.

**US-006**

- `apps/web/test/video-preview.test.mjs` — expand the exact four-route assertion to six with /export/video and /export/captions. Preserve worker denial.

### Seams

US-001 supplies type-only contracts. US-004 exercises US-002 and US-003 through registered routes. US-005 and US-006 drive US-004 through browser actions under /api. Preserve existing playback and Post export.

## Acceptance Criteria

### US-001: Define cut review contracts

- [unit] CutDecision accepts Approved alone.
- [unit] CutDecision accepts Changes requested with a note and numeric positionMs.
- [unit] CutDecision rejects an approval carrying a note.
- [unit] CutDecision rejects an approval carrying positionMs.
- [unit] CutDecision rejects feedback missing positionMs.
- [unit] CutDecision rejects feedback missing note.
- [unit] CutDecision rejects In review.
- [unit] CutReview accepts an undecided cut with null blocker and both capability flags present.
- [unit] CutReview requires topicId, revisionId and jobId in separate omission fixtures.
- [unit] CutReview accepts each of the six documented blockers.
- [unit] CutReview rejects an unknown blocker.
- [unit] CutReview rejects each missing capability flag.

### US-002: Persist decisions on ready cuts

- [integration] In both stores readCutReview returns the exact undecided eligible projection for a ready cut on an approved script.
- [integration] With readCutReview, a ready cut on Draft, In review or Changes requested scripts reports the script blocker.
- [integration] Each of the six blockers independently makes decideCut return conflict.
- [integration] A nonready job rejects decideCut as conflict.
- [integration] With readCutReview, a job outside the requested revision resolves to null.
- [integration] With readCutReview, a timestamp at zero persists on reread with the submitted feedback.
- [integration] With decideCut, a positionMs of 15267 succeeds even with the last two cue blocks swapped.
- [integration] With decideCut, one millisecond beyond that end returns invalidPosition.
- [integration] readCutReview returns the highest priority applicable blockedBy with both flags false for each combined blocker fixture.
- [integration] After approval a fresh readCutReview returns Approved.
- [integration] With decideCut, concurrent approval and feedback produce exactly one successful decision.
- [integration] With decideCut, a second decision returns conflict even for identical approval.
- [integration] With readCutReview, a new ready job with identical inputs remains undecided after its first feedback exceeds the cue end.
- [integration] When finishPreview publishes B after the eligibility read for A, readCutReview retains the accepted decision on superseded A.
- [integration] Calling decideCut leaves the topic's Post and Video revision views identical to their pre-write snapshots.

### US-003: Recheck eligibility and export artifacts

- [integration] In both stores exportCut returns the exact approved MP4 bytes among two ready jobs.
- [integration] With exportCut, caption export returns the exact WebVTT bytes belonging to that same job.
- [integration] With exportCut, an undecided cut rejects export with conflict.
- [integration] With exportCut, Changes requested rejects export with conflict.
- [integration] With exportCut, archiving after approval blocks both downloads.
- [integration] With exportCut, a new Video head blocks export of the old revision.
- [integration] With exportCut, a newly flagged brief blocks export.
- [integration] With exportCut, a changed visual slot blocks export.
- [integration] With exportCut, replacing the assigned WAV blocks export of a WAV cut.
- [integration] With exportCut, changing a selected take blocks export of a narration cut.
- [integration] With exportCut, changing unused inputs preserves export for both silent (audio changes) and WAV (narration changes) cuts.
- [integration] With exportCut, a pending or failed replacement with unchanged inputs preserves export of the approved lastReady job.
- [integration] With exportCut, when finishPreview publishes B after the video eligibility read for A but before the caption request, the latter returns conflict.
- [integration] With exportCut, a missing companion artifact blocks the remaining file.
- [integration] With exportCut, an export for a mismatched topic returns null.

### US-004: Expose private review and export routes

- [integration] Injecting GET /review calls readCutReview once with the three canonical path IDs.
- [integration] GET /review returns 200 with the exact ret 0 projection of a blocked historical ready cut.
- [integration] Injecting POST /review for approval calls decideCut once with scoped IDs and only the Approved discriminant.
- [integration] Injecting feedback with padded text calls decideCut once with scoped IDs and the trimmed note, Changes requested status and unchanged positionMs.
- [integration] POST /review returns 201 with the exact ret 0 updated projection.
- [integration] Through Fastify injection, review validation returns 400 for invalidPosition, malformed IDs, unknown or missing status, extra keys, approval with note, missing feedback fields, blank or 501-code-point notes and nonnumeric, negative, fractional or overflowing positions.
- [integration] Through Fastify injection, a 500-code-point emoji note reaches the store intact.
- [integration] Through Fastify injection, no invalid review shape invokes the store.
- [integration] Through Fastify injection, a missing scoped resource returns 404.
- [integration] Through Fastify injection, a conflict result maps to 409 on each operation.
- [integration] Through Fastify injection, storage exceptions produce a sanitized 503 without the thrown secret.
- [integration] Injecting each export GET calls exportCut once with scoped IDs and the corresponding video or captions kind.
- [integration] Through Fastify injection, a Range request on either export yields the full original response tuple (200, complete fixture bytes).
- [integration] Through Fastify injection, each export matches the specified (Content-Type, Content-Disposition) header pair.
- [integration] Through Fastify injection, successful review and export responses carry Cache-Control no-store.

### US-005: Review the playing cut

- [integration] Opening playback with a pending latest job forwards GET /review through the rewrite for lastReady.
- [integration] In VideoPreview, the review summary below the player matches the displayed (revision, job, soundtrack) tuple.
- [integration] In VideoPreview, completing script approval refreshes cut eligibility without requeueing.
- [integration] In VideoPreview, each blockedBy reason renders a textual explanation.
- [integration] In VideoPreview, cut decisions stay disabled for each blocker, inconsistent flags or unloaded media.
- [integration] In VideoPreview, a failed review read leaves the captioned player available.
- [integration] In VideoPreview, opening feedback at 12.340 seconds freezes the review snapshot at (paused, 00:12.340).
- [integration] Submitting after a later seek forwards one POST /review for the captured job with the original 12340 ms and trimmed note.
- [integration] In VideoPreview, recapture at 13 seconds changes the submitted position to 13000.
- [integration] In VideoPreview, selecting saved feedback seeks the player to its recorded time.
- [integration] In VideoPreview, confirmation sends exactly one Approved POST for the displayed job despite repeated clicks.
- [integration] In VideoPreview, a 409, timeout, malformed acknowledgement or mismatch in returned identity, flags or submitted decision locks decisions until a successful manual reload.
- [integration] In VideoPreview, delayed review responses after navigation or job replacement never change the current controls.
- [integration] In VideoPreview, a conflict preserves the unsaved editor text.
- [integration] In VideoPreview, failed feedback stays available only on the original job.

### US-006: Download approved video and captions

- [integration] In VideoPreview, an approved eligible review exposes separate MP4 and caption download controls.
- [integration] In VideoPreview, a blocked approval disables both downloads.
- [integration] In VideoPreview, a mismatched review identity never enables download.
- [integration] In VideoPreview, clicking MP4 forwards one GET through the video export rewrite for the displayed job.
- [integration] In VideoPreview, clicking captions forwards one GET through the caption export rewrite for the same job.
- [integration] In VideoPreview, the saved MP4 matches the synthetic video bytes.
- [integration] In VideoPreview, the saved WebVTT matches the synthetic caption bytes.
- [integration] In VideoPreview, both suggested filenames use the same job UUID with the specified extensions.
- [integration] In VideoPreview, each successful download releases its object URL after use.
- [integration] In VideoPreview, an error body, redirect, wrong MIME, wrong filename or empty success produces no download.
- [integration] In VideoPreview, a caption conflict after a successful video download disables further exports until refreshed.
- [integration] In VideoPreview, a delayed download response after a job switch produces no file.
- [integration] In VideoPreview, repeated clicks while a download is pending produce one request.
- [integration] In VideoPreview, downloading leaves unsaved copy intact.
