# SPEC: Motion clips

## Summary

Turn the approved still assigned to one saved Video beat into a short, silent Wan clip. Let the creator compare the result with the source and explicitly choose which one to use. Keep the original photo and its rights record intact.

## Motivation

A still can illustrate a scene, but moving a camera across it can feel static. Generated motion can also distort an object or suggest an event that never happened. A creator needs a private way to inspect the result before it affects a render. A failed experiment must leave the existing edit usable.

## Design

### Approach

Applies to: all stories.

One manual request covers one confirmed visual slot of the current saved Color or Simple storyboard. Require an active topic, an unflagged brief and a same-topic imported PNG or JPEG still assigned to that beat. Use the saved board, even if editor text differs. Show the source filename and ID, rights, beat, motion direction, seed, workflow version and destination before submission. Require explicit permission to animate this image and send it to the operator's ComfyUI instance. Explain that the instance may retain uploads, history and outputs. Never infer permission to animate from the original import alone.

Use a separate job for each deliberate attempt. Persist the exact trimmed direction, source asset ID, beat, seed and workflow version. Keep the candidate private to that job until the creator selects Use clip. Show a looping muted comparison with the source and label the result Generated motion. Ask the creator to check for deformation and misleading action. A successful render alone never changes a slot. Restore still reselects the original asset. Keep the candidate available for comparison. No implicit script approval, cut approval or publishing.

### Versioned workflow

Applies to: US-006.

Define wan22-i2v-v1 as a worker-owned graph built from constants. Pin wan2.2_ti2v_5B_fp16.safetensors, umt5_xxl_fp8_e4m3fn_scaled.safetensors and wan2.2_vae.safetensors. Use CLIPLoader type wan, ModelSamplingSD3 shift 8 and Wan22ImageToVideoLatent with the uploaded image, 480 × 832, 49 frames and batch 1. KSampler uses the saved seed, 20 steps, CFG 5, uni_pc, simple and denoise 1. Encode the direction as plain positive text. Fix the negative text to "frozen shot, warped geometry, duplicate objects, subtitles, watermarks, jump cuts". Decode with the matching VAE. CreateVideo at 24 fps and SaveVideo as H.264 MP4 under video/veyra/J. Bump the version for any graph or preset change. Retain applicable template attribution and the MIT notice if adapting the pilot template.

### CLI Behavior

Applies to: US-006.

From apps/worker run `uv run --locked python -m veyra_worker.motion --exclusive` for one supervised job in an operator-approved GPU window. Missing or extra flags exit 2 with usage on stderr before any network request. Use loopback API port 8080 and ComfyUI port 8188, optionally forwarded privately by the operator. No remote address supplied by the browser. Exit 0 with exactly `idle` or `ready` on stdout. Exit 1 with only `motion failed` on stderr for operational failures. No work at import.

### Failure Handling

Applies to: all stories.

Use queued, running, interrupted, failed and ready states. Only claim queued jobs. Use a fresh lease per claim with a 20-minute deadline. Expired running jobs become interrupted on the next read, queue or claim. Reject stale finishes even before any such read. Never automatically submit an interrupted job again. Surface a warning that ComfyUI might still be running after a timeout. On an uncertain queue reply, retain the exact request and UUID in the mounted panel. Offer explicit recovery by replaying the same POST with that ID, then refresh GET P by returned job ID, even if already terminal. Block fresh submissions for that beat until reconciled. Do not match by direction or seed. After remount show saved history before a new deliberate request. Keep active assignments and prior cuts unchanged on failure. Discard late responses from a different topic, revision, source or job.

### Integration

Applies to: all stories.

Grounded on Veyra main 95f8bc6. All paths below are relative to this checkout. No new workspace package.

#### Existing behavior to preserve

In packages/contracts/src/index.ts, MediaImport requires approved true and rights. Before a job exists show metadata from MediaView.assets only. Load source bytes for comparison through that job after consent. The persisted MediaAsset keeps rights and private bytes. There is no stored approval boolean. A stored import plus the new explicit animation permission is the source of authority.

In apps/api/src/modules/topics/topic-store.ts, slotAcceptsMime(slot, mime) permits MP4 on every visual slot. In preview-view.ts, styleAdmitsVisuals(style, visuals, mimes) checks MP4 for Documentary. Enforce provenance at assignment. File type alone cannot establish real footage.

In apps/worker/src/veyra_worker/renderer.py, V17 already trims long clips and holds the final frame of short ones. Keep that behavior for the 49-frame insert. An accepted clip changes the effective V17 visual ID. V18 must then block export of a cut using the old still. Restoring every original input can make that cut eligible again under existing rules.

Follow queueTake(topicId, revisionId, request), claimTake() and finishTake(takeId, finish) for job separation. Mirror the split between NarrationController and NarrationJobsController in narration.controller.ts. Reuse the bounded direct HTTP pattern in apps/worker/src/veyra_worker/narration.py without changing its endpoints.

#### Changes

- Baseline: MediaAsset exposes id, name, mime, size and rights. Target: add optional generated provenance {jobId, sourceAssetId, revisionId, beat, workflow} only on derived MP4 metadata. Add type-only QueueMotion, MotionJob, MotionView, MotionChoice, MotionClaim and MotionFinish contracts. Keep lease, bytes and provider details out of creator metadata.
- Baseline: apps/api/prisma/schema.prisma stores topic-scoped assets and revision slots. Target: migration 0013_motion_clips adds MotionJob with immutable inputs, request identity, insertion order, state, lease expiry, private candidate bytes and nullable unique promoted asset reference. Use composite ownership constraints for topic, Video revision and source. Preserve old imports. Derive provenance from the job relation. Keep a single copy of the clip after promotion.
- Baseline: TopicStore, MemoryTopicStore in topic-storage.module.ts and PrismaTopicRepository expose readMedia and setMedia(topicId, revisionId, input). Target: add readMotion(T,R), queueMotion(T,R,request), claimMotion(), finishMotion(J,finish), readMotionBytes(T,R,J,kind) and chooseMotion(T,R,J,choice). Return MotionView, MotionJob, nullable MotionClaim, MotionJob, typed bytes and MediaView respectively on success. Preserve missing and conflict conventions. Serialize slot decisions with lockTopic in PostgreSQL and no intervening await in memory. Both stores must reject generic setMedia attempts to assign derived assets, including cross-revision and Documentary attempts. Ordinary imports remain selectable.
- Baseline: TopicsService, topics.module.ts and apps/web/next.config.mjs handle creator actions and allowlisted rewrites. Target: register separate motion controllers and proxy only the creator routes below. Keep worker traffic direct to the API.
- Baseline: apps/web/app/outputs.tsx mounts MediaLibrary for a saved board and wires onInputsChanged to previewInputsChanged. Target: put the motion panel in media-library.tsx beside confirmed assignments. Pass revision eligibility and style from Outputs. Label generated assets and exclude them from generic assignment options while still displaying an assigned clip. On confirmed change replace local MediaView and call onInputsChanged once. Keep unsaved drafts, other beats and Audio intact.
- Baseline: the optional worker already has independent narration and composition commands. Target: add veyra_worker.motion and a versioned graph builder with a synthetic golden graph test. No dependency on the parent workspace at runtime.

### Creator and worker boundaries

Applies to: all stories.

T, R, J, A and Q stand for UUIDs. P is /topics/T/outputs/Video/revisions/R/motion. Use exact JSON keys, the existing success envelope and private no-store responses. Return 400 for malformed input, 404 for missing or foreign resources, 409 for stale or incompatible state and 413 for oversized bodies.

- GET P returns {revisionId,jobs} in insertion order. Each job exposes {id,revisionId,beat,sourceAssetId,direction,seed,workflow,state,assetId}. The promoted asset ID stays null until first use. POST P queues one job. Example with UUID placeholders follows.

```json
{"requestId":"Q","beat":"Hook","sourceAssetId":"A","direction":"Move slowly toward the subject. Keep its shape fixed.","seed":42,"workflow":"wan22-i2v-v1","allowTransfer":true}
```

- Use the five visual beat names, a trimmed 1–500 character direction without NUL or unpaired surrogates and an integer seed from 0 through 2147483647. A repeated request ID on the same revision with identical normalized input returns its original job even after a slot change. Changed payload conflicts. Reject another live job for that revision and beat. A deliberate retry uses a fresh request ID.
- GET P/J/source returns the original image. GET P/J/clip streams the ready candidate or its promoted bytes with V17 range handling. POST P/J/choice accepts {action:"use" or "restore",expectedAssetId}. Verify identity and eligibility again. An unknown response requires refresh before retry. The following operation is atomic.

```text
lock topic and reload saved head, job and slot
require eligible current revision and ready job belonging to this beat
require saved slot == expectedAssetId
use     -> require slot == job.sourceAssetId
           reuse job.assetId or create a generated MP4 with inherited rights
           move candidate bytes on first use and set slot to job.assetId
restore -> require job.assetId exists and slot == job.assetId
           set slot to job.sourceAssetId
return updated MediaView
```

- POST /motion-jobs/claim with {} returns null or {version:1,id,lease,workflow,direction,seed,image:{mime,base64}}. Claim the oldest queued eligible job atomically. Fail stale queued work before exposing its bytes. POST /motion-jobs/J/finish accepts {lease,clipBase64} with null for failure. Validate the live lease and canonical base64, MP4 container and 10 MiB decoded limit before storage. Never expose candidate bytes through metadata reads. A source edit during inference must never authorize replacement of the new selection.
- Validate actual still type and decode one bounded frame locally. Re-encode a metadata-free PNG with a job-specific name. Upload once with /upload/image, reject renamed or unsafe paths, submit one /prompt and poll only its UUID at /history/{id}. Accept one MP4 from the pinned SaveVideo node under the job prefix. Fetch via encoded /view parameters. Reject redirects, environment proxies, traversal, unrelated outputs and oversized replies. Use a 15-minute monotonic work budget, ten seconds per exchange, a 1 MiB ComfyUI JSON limit and a 10 MiB media limit. Allow 16 MiB for base64 API envelopes.
- Verify full offline decode, H.264, dimensions, timing, frame count and absence of audio before reporting success. Sandbox media reads to local inputs. On a known failure after claim report null once while the lease is valid. Never retry an ambiguous submission or finish. Keep logs free of content, paths, prompts and leases.

### Implementation details

Applies to: all stories.

Use generated as the optional MediaAsset field. Preserve existing import metadata exactly. MotionJob has non-null assetId only after first use, including after restore. Use string UUIDs and literal workflow wan22-i2v-v1, version 1, boolean literal true for consent, numeric seed and a non-null expectedAssetId. Store consent with the job. Use UUIDs for leases. No extra creator fields. MotionView.jobs is oldest first. Expose only job metadata on finish. On choice recompute eligibility except for the source assignment, which uses the action-specific compare shown above. Generated assets belong to a single revision and beat. Do not trust filenames or rights strings as provenance.

Use direction length in Unicode code points after trimming. Validate IDs and request shape before replay. Null means missing, {conflict:true} means conflict. Map malformed base64 and malformed MP4 to invalid (400), oversized decoded bytes to tooLarge (413), without consuming the lease. Follow the top-level box bounds checks in preview-artifacts.ts, accepting either moov order. Require ftyp, moov and at least one mdat with payload beyond its header. The existing preview check only tests box presence. For size tests pad a valid silent clip with a trailing free box inclusive of its eight-byte header to reach 10485760 or 10485761 bytes. Expire at or after the deadline. Use a unique revision/request constraint and serialize active-job checks with queue admission. Acquire locks in topic then job order when both are needed. Recheck eligibility and state under lock. Claim across topics by insertion sequence. Reject two concurrent finishes for one lease after the first commits.

Return 200 and {ret:0,data:value} for successful JSON calls, including idle data null. POST /motion-jobs/claim takes {}. In apps/api/src/app-wiring.ts add only /motion-jobs/:jobId/finish to WIRE_LIMITS at 16777216 bytes. Binary responses bypass envelopes. Support a single byte range for clip with 206 and 416 for unsatisfiable ranges. Only GET/POST P, GET P/J/source, GET P/J/clip and POST P/J/choice are creator operations. Proxy these paths under /api, never /motion-jobs. Read media through the existing saved revision MediaView and validate generated metadata in validAsset. Baseline: apps/web/app/page.tsx tracks collection while OutputsPanel receives no archive flag. Target: pass active collection status to OutputsPanel, then combine it with the saved head, needsReview and decoded storyboard style for MediaLibrary. Server checks remain authoritative on every mutation. Require a matching revision, beat, job and expected resulting slot before adopting a choice. Reload both views after conflicts or uncertain writes.

### Worker transport (US-006)

Use standard-library HTTP with direct fixed origins. Require valid UUIDs, literal version, known workflow, direction and seed bounds, MIME and canonical base64 before upload. Treat an assigned valid job ID and lease as necessary to report failure. Use FFmpeg and FFprobe with local-only protocols, forced image or MP4 demuxers, bounded output and remaining time. Reject stills above 10 MiB, over 12000 pixels on either axis, over 50 million pixels in total or inconsistent with PNG/JPEG MIME. Produce one PNG frame at most 10 MiB, scaling a still of more than 2.4 million pixels down in proportion. Use multipart field image, type input, overwrite false, filename veyra-J.png. Require that exact name, input type and empty subfolder in the reply. Connect the pinned VAE to both the latent and decoder. Link LoadImage to Wan22ImageToVideoLatent.start_image. Feed positive and negative CLIPTextEncode nodes from the pinned text encoder. Wire the shifted UNET and latent to the sampler, then VAEDecode, CreateVideo and SaveVideo. POST {"prompt":graph} once. Poll every two seconds until success or error. Read the images list, ignoring separate animated flags. Allow only a single type output entry in the SaveVideo node with subfolder video/veyra and basename J_ followed by digits and an optional underscore before .mp4. Reject path components in basenames. Require one fully decodable 24 fps constant-rate H.264 video stream, 49 frames at 480 × 832 and no other streams. Validate the finish acknowledgement against the submitted job ID and state.

### Verification plan

Applies to: all stories.

Use synthetic image and silent MP4 fixtures, fake clocks, a stub ComfyUI server, both store implementations, Fastify injection and the built browser proxy. Cover concurrent queue, claim and choice races, expiry, duplicate delivery, failure before promotion, a changed source, use and restore, and direct generic assignment bypasses. Exercise the saved still → approved cut → clip selection → blocked old export → restore flow. Verify the unmodified Post remains downloadable. Keep a supervised visual check separate from automated verification.

## Out of Scope

- Defer text-to-video, multiple input images, batch generation and custom workflow uploads.
- Exclude generated motion from Documentary footage and factual evidence.
- Leave model installation, GPU scheduling, tunnel setup and remote cleanup to the operator.
- Exclude hosted inference, automated publishing and changes to Post, narration or soundtrack selection.
- Keep generation optional. No GPU, live provider or real private photograph is required for development or automated tests.

## Stories

1. **US-001: Define motion contracts** — `Workdir: packages/contracts`. No dependencies. Use erased types and executable positive and negative TypeScript fixtures under bun run type-check.
2. **US-002: Admit saved stills for motion** — `Workdir: apps/api`. Depends on US-001. Add the migration and implement readMotion and queueMotion in both stores with shared memory and database scenarios. Test races using separate PostgreSQL sessions.
3. **US-003: Lease jobs and store private candidates** — `Workdir: apps/api`. Depends on US-002. Implement claimMotion, finishMotion and readMotionBytes for both stores. Use controlled clocks, concurrent sessions and structurally valid synthetic clips.
4. **US-004: Choose clips and restore source photos** — `Workdir: apps/api`. Depends on US-003. Implement chooseMotion and protect generic assignment. Exercise both stores including the real V17 preview and V18 cut eligibility paths.
5. **US-005: Expose creator and worker routes** — `Workdir: apps/api`. Depends on US-004. Register both controllers, service delegation and the finish wire limit. Test through Fastify injection, including a complete memory round trip.
6. **US-006: Run one supervised Wan job** — `Workdir: apps/worker`. Depends on US-005. Implement the optional command and graph with standard Python, FFmpeg and FFprobe. Test using stub transports, synthetic files and a fake clock. Keep uv locked. Run pytest, strict mypy, Ruff and build.
7. **US-007: Compare motion and choose a visual** — `Workdir: apps/web`. Depends on US-006. Integrate a private comparison in the saved media panel. Run browser tests against built Next with an isolated loopback API target and controlled delayed replies.

### Context Files

**US-001**

- `packages/contracts/src/index.ts`
- `packages/contracts/src/media-contracts.test.ts`

**US-002**

- `apps/api/src/modules/topics/topic-store.ts`
- `apps/api/src/modules/topics/topic-storage.module.ts`
- `apps/api/src/modules/topics/prisma-topic.repository.ts`
- `apps/api/src/modules/topics/preview-view.ts`
- `apps/api/prisma/schema.prisma`

**US-003**

- `apps/api/src/modules/topics/topic-store.ts`
- `apps/api/src/modules/topics/topic-storage.module.ts`
- `apps/api/src/modules/topics/prisma-topic.repository.ts`
- `apps/api/src/modules/topics/preview-artifacts.ts`
- `apps/api/test/preview-lease-cases.mjs`

**US-004**

- `apps/api/src/modules/topics/topic-store.ts`
- `apps/api/src/modules/topics/topic-storage.module.ts`
- `apps/api/src/modules/topics/prisma-topic.repository.ts`
- `apps/api/src/modules/topics/preview-view.ts`
- `apps/api/test/cut-review-cases.mjs`

**US-005**

- `apps/api/src/modules/topics/topics.service.ts`
- `apps/api/src/modules/topics/topics.module.ts`
- `apps/api/src/modules/topics/narration.controller.ts`
- `apps/api/src/modules/topics/preview.controller.ts`
- `apps/api/src/app-wiring.ts`

**US-006**

- `apps/worker/src/veyra_worker/narration.py`
- `apps/worker/src/veyra_worker/composition.py`
- `apps/worker/src/veyra_worker/renderer.py`
- `apps/worker/tests/test_narration.py`
- `apps/worker/pyproject.toml`

**US-007**

- `apps/web/app/page.tsx`
- `apps/web/app/outputs.tsx`
- `apps/web/app/media-library.tsx`
- `apps/web/app/video-preview.tsx`
- `apps/web/next.config.mjs`

### Creates

**US-001**

- `packages/contracts/src/motion-contracts.test.ts`

**US-002**

- `apps/api/prisma/migrations/0013_motion_clips/migration.sql`
- `apps/api/test/motion-queue-cases.mjs`
- `apps/api/test/motion-queue.test.mjs`
- `apps/api/test/db/motion-queue.test.mjs`

**US-003**

- `apps/api/test/motion-lease-cases.mjs`
- `apps/api/test/motion-lease.test.mjs`
- `apps/api/test/db/motion-lease.test.mjs`

**US-004**

- `apps/api/test/motion-choice-cases.mjs`
- `apps/api/test/motion-choice.test.mjs`
- `apps/api/test/db/motion-choice.test.mjs`

**US-005**

- `apps/api/src/modules/topics/motion.controller.ts`
- `apps/api/test/motion-http.test.mjs`

**US-006**

- `apps/worker/src/veyra_worker/motion.py`
- `apps/worker/src/veyra_worker/motion_graph.py`
- `apps/worker/tests/test_motion.py`

**US-007**

- `apps/web/app/motion.tsx`
- `apps/web/test/motion.test.mjs`

### Modifies

None. Preserve the existing import fixtures and six preview rewrites. Exercise the separate motion routes in new tests.

### Seams

US-001 supplies shared types. US-002 admits the same revision and input that US-003 leases. US-004 promotes that exact result. US-005 exposes those store operations to US-006 directly and to US-007 through creator rewrites. Motion choice refreshes existing preview eligibility.

## Acceptance Criteria

### US-001: Define motion contracts

- [unit] QueueMotion accepts the documented request for each visual beat.
- [unit] QueueMotion rejects Audio.
- [unit] QueueMotion rejects omitted or false allowTransfer.
- [unit] QueueMotion rejects a different workflow or a string seed.
- [unit] MotionJob accepts all five states with nullable assetId.
- [unit] MotionJob rejects lease and clipBase64 in separate creator literals.
- [unit] MotionView requires revisionId and an ordered array of MotionJob values.
- [unit] MotionChoice accepts use and restore with expectedAssetId and rejects a missing guard.
- [unit] MotionClaim accepts the version 1 claim with image MIME and base64.
- [unit] MotionClaim rejects a video image MIME and unknown versions.
- [unit] MotionFinish accepts a lease with either base64 text or null and rejects missing lease.
- [unit] MediaAsset accepts original metadata and the documented generated provenance.
- [unit] MediaAsset rejects incomplete generated provenance.

### US-002: Admit saved stills for motion

- [integration] Both stores return an empty MotionView on readMotion for a newly saved Video.
- [integration] queueMotion returns queued metadata for PNG and JPEG sources in both eligible styles.
- [integration] queueMotion returns null for foreign revisions, missing topics or Post revisions.
- [integration] queueMotion conflicts for archived topics, superseded revisions or flagged evidence.
- [integration] queueMotion conflicts for undecodable boards and Documentary.
- [integration] queueMotion conflicts on an empty slot, foreign source, changed selection or assigned MP4.
- [integration] readMotion returns jobs in insertion order scoped to one revision without private fields.
- [integration] queueMotion replay returns the same job after the assigned slot changes.
- [integration] queueMotion rejects a changed direction, seed, beat or source under a used request ID.
- [integration] Concurrent queueMotion calls with the same request and ID return one persisted job.
- [integration] Concurrent queueMotion calls with distinct IDs on one beat admit one live job.
- [integration] queueMotion allows another beat while the first is queued.
- [integration] After queueMotion the original readMedia view is unchanged.
- [integration] After reopening PrismaTopicRepository the original request still resolves to its stored job.

### US-003: Lease jobs and store private candidates

- [integration] claimMotion returns null for an idle queue.
- [integration] claimMotion skips and fails stale queued work and leases the oldest eligible job with the exact frozen image and inputs.
- [integration] Concurrent claimMotion calls on a single job grant one lease.
- [integration] readMotion shows running before expiry and interrupted at the 20-minute boundary.
- [integration] queueMotion and claimMotion each reconcile expired work without a prior read.
- [integration] finishMotion conflicts on a wrong or expired lease even without an intervening read.
- [integration] Concurrent finishMotion calls for one lease yield one terminal result.
- [integration] finishMotion with null marks failed and permits a fresh request while replay returns the failure.
- [integration] finishMotion rejects malformed base64, a truncated box or a header-only mdat without consuming a live lease.
- [integration] finishMotion accepts 10 MiB and refuses one byte more with tooLarge.
- [integration] readMotionBytes returns the original source and the exact ready candidate for their respective kinds.
- [integration] readMotionBytes refuses nonready clips and foreign job paths.
- [integration] A successful finishMotion leaves listMedia and readMedia unchanged.
- [integration] After a source change finishMotion cannot change the new slot.
- [integration] claimMotion never resubmits interrupted jobs.

### US-004: Choose clips and restore source photos

- [integration] chooseMotion use promotes the exact ready clip to an MP4 with inherited rights and complete generated metadata.
- [integration] After chooseMotion the original source remains readable and every other slot is unchanged.
- [integration] chooseMotion restore returns the original photo ID and preserves the promoted clip bytes.
- [integration] A second chooseMotion use after restore reuses the asset ID without another library entry.
- [integration] chooseMotion rejects stale expectedAssetId or a different source.
- [integration] chooseMotion restore conflicts when another asset replaced the promoted clip.
- [integration] chooseMotion rejects nonready jobs and returns null for foreign job paths.
- [integration] chooseMotion conflicts after archival, head replacement or verification loss.
- [integration] Racing chooseMotion use requests on one original slot yield one successful promotion.
- [integration] setMedia rejects generic assignments of the derived ID including Documentary and another beat.
- [integration] setMedia still accepts ordinary imported MP4 footage.
- [integration] readMotionBytes returns the same clip after promotion and repository reopen.
- [integration] After chooseMotion use, queuePreview accepts the newly confirmed visual ID and claims its exact bytes.
- [integration] readCutReview blocks a previously exportable still cut after use and permits it again after exact restore with no other changes.
- [integration] After chooseMotion the approved Post revision and its decision are unchanged.

### US-005: Expose creator and worker routes

- [integration] Through createApp, POST P delegates a valid request and GET P returns the queued job in the revision view.
- [integration] POST P rejects missing or false consent, extra keys, unknown workflow and Audio.
- [integration] POST P accepts trimmed directions of 1 and 500 code points and rejects blank, 501, NUL and isolated surrogates.
- [integration] POST P accepts seed 0 and 2147483647 and rejects negative, fractional or larger seeds.
- [integration] Motion routes reject malformed UUIDs and map missing resources to 404 and conflicts to 409.
- [integration] POST /motion-jobs/claim rejects objects with extra keys.
- [integration] POST /motion-jobs/claim with {} returns enveloped null when idle.
- [integration] Through createApp a queued job reaches claim, finish, playback and choice with matching identity and bytes.
- [integration] POST /motion-jobs/J/finish accepts a 16 MiB padded JSON body and rejects one extra byte.
- [integration] POST /motion-jobs/claim retains the default body limit on a 2 MiB padded request.
- [integration] POST /motion-jobs/J/finish distinguishes invalid bytes, oversized clips and stale leases by status.
- [integration] GET P/J/source returns the source MIME and private bytes without a JSON envelope.
- [integration] GET P/J/clip returns full MP4, a valid partial range and 416 for an unsatisfiable range.
- [integration] GET P and both binary paths return no-store headers.
- [integration] POST P/J/choice rejects missing guards and unknown actions and returns MediaView for use and restore.

### US-006: Run one supervised Wan job

- [unit] Importing veyra_worker.motion makes zero transport calls.
- [cli] The motion CLI rejects absent or unexpected flags with exit 2 and usage before claiming.
- [cli] The motion CLI with --exclusive prints idle and exits 0 for a null claim without contacting ComfyUI.
- [cli] The motion CLI routes one valid claim through upload, prompt, history, view and finish and prints ready with exit 0.
- [cli] The motion CLI rejects malformed claims or unsupported versions before upload.
- [cli] The motion CLI rejects mismatched image formats, excessive dimensions and oversized inputs before submission.
- [cli] The motion CLI uploads one sanitized PNG without source metadata and rejects a renamed upload.
- [cli] The motion CLI sends the complete pinned graph with the supplied seed, direction, uploaded image and job output prefix.
- [cli] The motion CLI rejects redirects and ignores environment proxy settings on both origins.
- [cli] The motion CLI refuses malformed prompt IDs, unrelated outputs, unsafe paths and multiple candidate files.
- [cli] The motion CLI enforces reply limits and exchange and overall deadlines against a trickling stub.
- [cli] The motion CLI rejects corrupt, wrong-codec, wrong-size, wrong-rate, wrong-count and audible clips before reporting success.
- [cli] The motion CLI reports null once for a known generation failure and exits 1 with only the sanitized error.
- [cli] The motion CLI never repeats an ambiguous prompt submission or finish request.
- [cli] The motion CLI rejects a mismatched finish acknowledgement.

### US-007: Compare motion and choose a visual

- [integration] MediaLibrary offers motion only for confirmed eligible stills on saved Color and Simple boards.
- [integration] MediaLibrary shows the source filename and ID, rights, beat, direction, seed, workflow, destination and retention warning before consent.
- [integration] MediaLibrary sends no queue request without explicit permission and resets consent on source change.
- [integration] MediaLibrary sends one exact QueueMotion request for repeated clicks while pending.
- [integration] After a lost queue reply MediaLibrary replays the original request ID and recovers the same completed job without creating a duplicate.
- [integration] MediaLibrary refresh shows job states including the interrupted warning and requires a deliberate fresh retry.
- [integration] MediaLibrary compares source and ready clip with muted looping playback, generated labeling and an artifact warning.
- [integration] MediaLibrary never auto-selects a ready clip and preserves the photo on failure.
- [integration] MediaLibrary sends use and restore with the displayed expectedAssetId and adopts matching MediaView replies.
- [integration] MediaLibrary labels generated assets and excludes them from ordinary assignment options.
- [integration] MediaLibrary rejects incomplete provenance and stale replies after topic, revision, source or job changes.
- [integration] MediaLibrary reloads both views after a conflict or lost choice reply without repeating the mutation.
- [integration] Through OutputsPanel, each confirmed slot change refreshes VideoPreview eligibility once, including after restore.
- [integration] Through OutputsPanel, motion selection preserves unsaved work, Audio and approved Post downloads.
- [integration] Built Next forwards all creator motion actions including clip Range and denies both worker routes.
