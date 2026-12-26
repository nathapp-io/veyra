# SPEC: Video composition

## Summary

Turn one saved five-beat Video storyboard into a private vertical MP4 preview with synchronized captions. Play it in the studio using an uploaded WAV, five selected narration takes or explicit silence.

## Motivation

The preparation receipt confirms that the worker saw a job. A creator still cannot hear whether the last word survives the cut or see whether the caption changes with the picture. Preview must work offline with supplied assets, even without a generation service.

## Design

### Integration (US-001, US-002, US-003, US-004)

- Baseline — packages/contracts/src/index.ts exposes RenderJob with a prepared receipt and RenderClaim version 1. Target — preserve them and add separate typed preview requests, public states, private claims and completion messages. A preview never depends on a prior preparation run.
- Baseline — TopicStore.queueRender(topicId, revisionId, slots) keys preparation by six slots. Target — add queuePreview, readPreview, claimPreview, readPreviewInput, renewPreview, finishPreview and readPreviewMedia to TopicStore, MemoryTopicStore and PrismaTopicRepository. Follow the existing topic lock and transaction in apps/api/src/modules/topics. Add migration 0011_video_previews with schema.prisma. Store private artifacts separately from status.

### Studio integration (US-007)

- Baseline — MediaLibrary and Narration manage separate confirmed selections. Target — mount a sibling preview panel on the saved storyboard. Read a unified server snapshot before queueing. Follow existing pending guards, invalidate on revision or assignment changes and ignore late responses. Retain unsaved edits.

### Worker integration (US-005, US-006)

- Use renderer.render(board, soundtrack, assets, workdir, cancel) returning MP4 and VTT paths. Pass assets as five nullable visual paths and ordered audio paths. Mirror the worker transport in apps/worker/src/veyra_worker/narration.py with a separate composition entry point. Preserve python -m veyra_worker and its preparation protocol.

### Approach (US-001, US-002, US-007)

Under the topic lock compare the submitted revision, visual IDs and chosen soundtrack with saved inputs. Require an active topic and current saved storyboard. Use decodeNarrationBoard from narration-view.ts. Freeze the parsed board, effective asset references, soundtrack and renderer version. Never re-resolve mutable assignments during render. Supplied audio ignores narration changes and vice versa. Silent mode must be explicit. Reject incomplete narration with the missing beats identified.

### Styles (US-002, US-005, US-006, US-007)

Color uses a stable dark field and a gold caption. Simple uses a high-contrast caption on a solid field and permits empty visual slots. Documentary requires real footage in each beat and offers an explicit change to Simple in the editor when missing. Color requires five images or clips. Fit images and clips without cropping, center with padding, discard clip sound, freeze short clips on their final frame and trim long clips. Never silently change style.

### Timing (US-005)

For the ending fixture use four two-second silent takes and a 2.25-second 880 Hz final tone at 48 kHz. Assert normalized absolute decoded peak above 0.02 in [10.24,10.25) seconds. Use integer 48 kHz sample counts after decoding and 30 fps. One frame spans 1600 samples. Compute the timeline before encoding. For example, five two-second scenes with a 2.25-second final take require 68 final frames and 308 total frames. Retain the whole take and pad the remaining 800 samples.

```text
frames[i] = seconds[i] * 30
if narration: frames[i] = max(frames[i], ceil(samples[i] / 1600))
if supplied: frames[4] += max(0, ceil(wavSamples / 1600) - sum(frames))
start[i] = sum(frames before i)
cue[i] = [round(start[i]*1000/30), round((start[i]+frames[i])*1000/30))
```

Pad each short take to its adjusted beat. Pad a short WAV once at the end. Keep the WAV continuous from zero. Generate silence for silent mode. Never time-stretch or truncate speech. Reject adjusted durations above 450 seconds with a specific message. Derive every cue boundary from cumulative frames to avoid rounding drift.

### File format (US-001, US-003, US-004, US-005, US-006, US-007)

Produce fast-start MP4 with 720 × 1280 square pixels, H.264 yuv420p at 30 fps and AAC at 48 kHz. Pair it with UTF-8 WebVTT containing five adjacent cues from the saved captions. Renderer 2 burns each saved caption into its scene. Identify WebVTT cues as `veyra-burned-1` through `veyra-burned-5` so players can hide the duplicate layer while keeping the sidecar downloadable. Older previews keep default WebVTT playback. Escape cue markup and normalize embedded blank lines so captions cannot introduce new cues. Keep timing and captions bound to the same job. Use a 64 MiB MP4 limit and 64 KiB caption limit. Check duration, stream properties and final decoded sound in synthetic fixtures.

### HTTP and persistence (US-001, US-002, US-003, US-004, US-005, US-006, US-007)

Let P be /topics/T/outputs/Video/revisions/R/previews. GET P returns confirmed inputs and latest job. POST P queues a snapshot. GET P/J/video and P/J/captions serve only matching ready artifacts with private no-store headers. Support single byte ranges for video seeking. Forward only creator routes through apps/web/next.config.mjs. Use Result envelopes for JSON and raw bytes for successful media responses.

Example queue body with symbolic IDs

```json
{"requestId":"Q","visuals":["A","B","C","D","E"],"soundtrack":{"kind":"wav","assetId":"W"}}
```

Visuals are ordered Hook through Takeaway with null permitted for Simple. Alternative soundtracks are {"kind":"silent"} and {"kind":"narration","takeIds":["F","G","H","I","K"]}. Use UUIDs. States are queued, running, interrupted, ready and failed. Replay an identical request ID and payload as the original job even after a lost response. Reject changed payloads under an existing ID. Deduplicate concurrent equivalent active jobs by effective inputs, retaining every request mapping. Scope identity to topic, revision and renderer version. Check replay before comparing current selections. Keep previously ready previews playable by job ID and label stale results.

### Shared state (US-001, US-002, US-003, US-004, US-005, US-006, US-007)

Use type-only exports in @veyra/contracts. T, R, J, Q and L denote topic, revision, job, request and lease UUIDs. All paths are relative to the API root. JSON success is HTTP 200 with {"ret":0,"data":value}. Treat keys as exact. GET P returns {visuals, visualMimes, audioId, selected, latest, lastReady}. Use visualMimes as a parallel five-slot tuple of image/png, image/jpeg, video/mp4 or null for empty. Use five-element nullable ID tuples for visuals and selected, nullable UUID for audioId and nullable public jobs for latest and lastReady. POST P returns a public job. A public job has {id, topicId, revisionId, visuals, soundtrack, state, error}. Only failed jobs carry a non-null error from media, duration, limit, tooling or worker. Project expired running as interrupted. Order jobs by insertion sequence. Show outdated when the effective inputs differ. Refresh shows the latest job but cannot prove delivery. Only explicit replay of the identical body resolves an uncertain request. Keep that body separate from subsequent selections.

### Lease protocol (US-001, US-003, US-004, US-005, US-006)

POST /preview-jobs/claim returns null or a versioned manifest with job ID, lease, board and ordered input descriptors. Under /preview-jobs/J use POST inputs/N with lease for a referenced binary, POST renew with lease and POST finish with lease and either a failure code or a validated artifact pair. Send the pair as canonical base64 JSON with a 90 MiB wire limit scoped to finish. Reject oversized or malformed artifacts before storage. Never accept file paths or URLs. Renew every 20 seconds against a 60-second lease. Reclaim expired jobs with a new lease. Check ownership and expiry atomically at completion. Commit both artifacts and ready state together.

Use {} to claim. The version 1 claim is {version:1,id,topicId,revisionId,lease,board,visuals,soundtrack,inputs}. Board is the decoded VeyraStoryboard/1 object with style and five ordered scenes containing seconds, line, caption and note. Each distinct non-null (source, ID) pair appears once in first-use order across visuals then audio as {source,id,mime,bytes} with integer byte length. Use source media for images, clips and audio/wav and take for audio/flac. Resolve each reference by source and ID even when the same UUID appears in both namespaces. N is its zero-based index. Use {lease:L} for input and renew. Renew returns true. Finish accepts {lease:L,error:code} or {lease:L,mp4:base64,vtt:base64} and returns the terminal public job. Reject empty data, invalid base64, invalid MP4 box bounds or missing ftyp/moov/mdat, and invalid UTF-8 or malformed WebVTT cue timing. The worker owns full decode verification. No automatic terminal retries.

### Boundary fixtures (US-004)

Pad a tiny valid MP4 with a final free box, including its eight-byte header in the target length. Pad a five-cue UTF-8 VTT with a trailing NOTE block of ASCII spaces and a newline. Exercise each decoded cap and cap plus one within the wire limit. Use trailing JSON whitespace to cross 90 MiB. Check wire limit before parsing and decoded size before format checks.

### CLI behavior (US-005, US-006)

From apps/worker run uv run --locked python -m veyra_worker.composition once per job. Require local ffmpeg and ffprobe with H.264 and AAC encoding. Print idle or ready and the job ID on success. Exit zero for idle or ready and nonzero with a sanitized reason on failure. Use a bounded local temporary directory, generated names and argument arrays. Restrict demuxers to supported media, disable network and external references, bound decode dimensions, execution time and output bytes, and clean up on every exit. Use synthetic fixtures only. Use Pillow and a local font to draw the caption as pixels for FFmpeg. Wrap up to six lines and fail with a limit error if the caption cannot fit. Keep subprocess tests deterministic with fakes and run a separate real FFmpeg fixture when tools are installed.

Use the same API base as narration with redirects and environment proxies disabled. Validate UUIDs, tuples, board, descriptor order, MIME, length and response identity before trusting them. Cap each imported input at 10 MiB and each FLAC at 4 MiB. Use bounded probe and decode processes with a 15-minute overall job deadline, maximum 4096 pixels per clip dimension, maximum 12000 pixels per still dimension with 50 million in total and 512 MiB temporary file budget. Keep renewals independent of encoding and transfers. Repeat a renewal that got no usable answer while the lease is still live, and give up at once when one is refused. Report a refused manifest as a worker failure when its job ID and lease are valid. For disposition of a lost finish response, exit nonzero without overwriting a possible success.

### Failure handling (US-002, US-003, US-004, US-005, US-006, US-007)

Return 400 for malformed requests, 404 for inaccessible resources, 409 for stale inputs or leases, 413 for excessive payloads and 503 for unavailable storage. Fail closed on invalid media, missing codecs or exceeded limits. Stop subprocesses on lost ownership. Never expose raw tool output, paths, lease values or input bytes in status. Refresh after uncertain writes. Preserve the last playable preview on failure and require explicit retry with a new request ID after a confirmed failure.

## Out of Scope

- Defer motion generation to V16.
- Defer approval, revision requests and MP4 or caption download controls to V18.
- Keep remote access, publishing and private mobile review outside this feature.
- Preserve preparation jobs, uploaded media, narration selections and Post history.
- Exclude automatic generation, music mixing and external provider calls.
## Stories

1. **US-001: Define preview contracts** — `Workdir: packages/contracts`. No dependencies. Use positive and negative compiler fixtures for erased types.
2. **US-002: Freeze and queue preview inputs** — `Workdir: apps/api`. Depends on US-001. Add the complete schema and migration. Exercise the same cases in memory and disposable PostgreSQL using saved fixtures.
3. **US-003: Lease previews and persist artifacts** — `Workdir: apps/api`. Depends on US-002. Use controlled clocks and concurrent database sessions. Test both stores.
4. **US-004: Expose preview HTTP routes** — `Workdir: apps/api`. Depends on US-003. Exercise registered routes by Fastify injection through the real service with store spies.
5. **US-005: Compose synchronized video** — `Workdir: apps/worker`. Depends on US-004. Implement renderer.render(board, soundtrack, assets, workdir, cancel) returning paths to MP4 and VTT. Pass assets as five nullable visual paths and ordered audio paths. Use locked pytest, Ruff, mypy and uv build.
6. **US-006: Run one composition job** — `Workdir: apps/worker`. Depends on US-005. Drive the module entry with stub loopback transport and controlled time. Use the same locked worker checks.
7. **US-007: Play private previews in the studio** — `Workdir: apps/web`. Depends on US-006. Mount in outputs.tsx. Use built Next browser tests, synthetic requests and an isolated rewrite target. Load only when opened.

### Context Files

**US-001**

- `packages/contracts/src/index.ts`
- `packages/contracts/src/narration-contracts.test.ts`

**US-002**

- `apps/api/src/modules/topics/topic-store.ts`
- `apps/api/src/modules/topics/topic-storage.module.ts`
- `apps/api/src/modules/topics/prisma-topic.repository.ts`
- `apps/api/prisma/schema.prisma`
- `apps/api/src/modules/topics/narration-view.ts`
- `apps/api/test/narration-store-cases.mjs`

**US-003**

- `apps/api/src/modules/topics/topic-store.ts`
- `apps/api/src/modules/topics/topic-storage.module.ts`
- `apps/api/src/modules/topics/prisma-topic.repository.ts`
- `apps/api/test/db/narration-races.test.mjs`

**US-004**

- `apps/api/src/app-wiring.ts`
- `apps/api/src/modules/topics/topics.module.ts`
- `apps/api/src/modules/topics/topics.service.ts`
- `apps/api/src/modules/topics/narration.controller.ts`
- `apps/api/test/narration-http.test.mjs`

**US-005**

- `apps/worker/src/veyra_worker/narration.py`
- `apps/worker/pyproject.toml`

**US-006**

- `apps/worker/src/veyra_worker/narration.py`
- `apps/worker/tests/test_narration.py`

**US-007**

- `apps/web/app/outputs.tsx`
- `apps/web/app/storyboard.ts`
- `apps/web/app/media-library.tsx`
- `apps/web/app/narration.tsx`
- `apps/web/next.config.mjs`
- `apps/web/test/narration.test.mjs`

### Creates

**US-001**

- `packages/contracts/src/preview-contracts.test.ts`

**US-002**

- `apps/api/prisma/migrations/0011_video_previews/migration.sql`
- `apps/api/test/preview-store-cases.mjs`
- `apps/api/test/preview-store.test.mjs`
- `apps/api/test/db/preview-store.test.mjs`

**US-003**

- `apps/api/test/db/preview-races.test.mjs`
- `apps/api/test/preview-lease.test.mjs`

**US-004**

- `apps/api/src/modules/topics/preview.controller.ts`
- `apps/api/test/preview-http.test.mjs`

**US-005**

- `apps/worker/src/veyra_worker/renderer.py`
- `apps/worker/tests/test_renderer.py`

**US-006**

- `apps/worker/src/veyra_worker/composition.py`
- `apps/worker/tests/test_composition.py`

**US-007**

- `apps/web/app/video-preview.tsx`
- `apps/web/test/video-preview.test.mjs`

### Modifies

None. Preserve the existing preparation and narration protocols. The new panel loads on explicit open.

### Seams

US-001 supplies erased types. US-004 spies on US-002 and US-003 store methods through HTTP. US-006 spies on the US-005 renderer through the module entry. US-007 intercepts creator routes from browser actions.

## Acceptance Criteria

### US-001: Define preview contracts

- [unit] QueuePreview accepts exactly five ordered nullable visual IDs.
- [unit] QueuePreview rejects a four-element tuple.
- [unit] PreviewSoundtrack accepts explicit silent mode.
- [unit] PreviewSoundtrack requires an asset ID for WAV.
- [unit] PreviewSoundtrack rejects narration with fewer than five take IDs.
- [unit] PreviewJob rejects a failed state without an error code.
- [unit] PreviewJob rejects a ready state with a worker error.
- [unit] PreviewView accepts the empty latest and lastReady case.
- [unit] PreviewClaim accepts the version 1 manifest with typed scenes and descriptors.
- [unit] PreviewClaim rejects unsupported versions.
- [unit] PreviewFinish accepts a leased artifact pair.
- [unit] PreviewFinish rejects a success missing its VTT.
- [unit] PreviewFinish rejects a mixed failure and success payload.

### US-002: Freeze and queue preview inputs

- [integration] readPreview returns the saved visual IDs with their MIME types, WAV and selected take IDs in beat order.
- [integration] queuePreview rejects admission for a stale head, archived topic or a board rejected by decodeNarrationBoard.
- [integration] queuePreview conflicts on a visual assignment changed since the displayed snapshot.
- [integration] Simple accepts five empty visual slots.
- [integration] Color rejects a missing visual.
- [integration] Documentary rejects a still in a footage slot.
- [integration] WAV mode queues only the assigned WAV irrespective of narration choices.
- [integration] Narration mode requires the exact five selected ready takes in beat order.
- [integration] Silent mode queues without reading soundtrack bytes.
- [integration] A selection change after queue leaves the frozen job inputs unchanged.
- [integration] Replaying a request after an assignment change returns its original job.
- [integration] Changing the body under a known request ID conflicts.
- [integration] The set of job IDs returned by concurrent equivalent queues and replays of both requests has size one.
- [integration] A changed effective soundtrack queues a distinct job.
- [integration] An existing revision and its preparation receipt survive applying migration 0011 in PostgreSQL.

### US-003: Lease previews and persist artifacts

- [integration] Concurrent claimPreview calls award the oldest queued job only once.
- [integration] An empty claim returns null.
- [integration] The claim describes each frozen source and ID pair once even across UUID collisions in first-use order with its exact byte length.
- [integration] readPreviewInput serves only the indexed bytes from the leased snapshot.
- [integration] An expired lease cannot retrieve inputs.
- [integration] renewPreview extends a live lease to 60 seconds from renewal.
- [integration] At exactly expiry readPreview projects interrupted.
- [integration] Reclaim rotates the lease and preserves the manifest inputs. A job whose third claim also ends without a finish fails with worker, and the next job is claimed.
- [integration] The replaced lease cannot renew or finish.
- [integration] A valid completion makes both artifacts visible together.
- [integration] A failed storage transaction leaves neither artifact visible.
- [integration] Concurrent finishes allow only one terminal transition.
- [integration] A failed job retains the previous lastReady in readPreview.
- [integration] readPreviewMedia hides cross-topic, wrong-revision and unfinished artifacts.
- [integration] Ready bytes survive reopening the PostgreSQL store.

### US-004: Expose preview HTTP routes

- [integration] GET P invokes readPreview with T and R and returns the public view.
- [integration] POST P invokes queuePreview with T, R and the exact validated request once.
- [integration] POST /preview-jobs/claim with an empty object calls claimPreview once and returns its nullable result.
- [integration] POST /preview-jobs/J/inputs/N calls readPreviewInput with J, L and numeric N and returns binary input.
- [integration] POST /preview-jobs/J/renew calls renewPreview with J and L.
- [integration] POST /preview-jobs/J/finish calls finishPreview with J, L and decoded artifacts or the validated failure code.
- [integration] GET P/J/video and GET P/J/captions call readPreviewMedia with T, R, J and the requested kind and serve private no-store MP4 or WebVTT.
- [integration] A valid single video byte range returns 206 with accurate Content-Range and bytes.
- [integration] An unsatisfiable video range returns 416.
- [integration] Malformed IDs, unknown keys or invalid soundtrack variants return 400 before store access.
- [integration] Finish rejects malformed base64, broken MP4 boxes or invalid caption cues with 400.
- [integration] Finish accepts valid artifacts at both decoded limits.
- [integration] Exceeding either decoded limit or the 90 MiB finish wire limit returns 413.
- [integration] The existing media and narration routes retain their smaller body limits.
- [integration] The store outcome matrix matches the sanitized HTTP status mapping for missing, conflicting and unavailable results.

### US-005: Compose synchronized video

- [integration] Synthetic PNG and JPEG scenes retain aspect ratio and centered padding.
- [integration] Simple draws the caption over a solid field when a slot is empty.
- [integration] Color draws a gold caption against a dark field.
- [integration] Documentary keeps real clip motion through its available frames.
- [integration] A short clip holds its final frame through the beat boundary.
- [integration] A long clip ends at the requested beat boundary.
- [integration] Silent mode decodes to silence even with a sounding source clip.
- [integration] A continuous supplied WAV extending beyond the board keeps its final tone over the held last scene.
- [integration] A short WAV receives trailing silence through the last frame.
- [integration] An overlong middle FLAC shifts subsequent beat starts without overlapping the next take.
- [integration] Five two-second beats ending in a 2.25-second take produce 308 frames with audible tone in the final intended 10 ms.
- [integration] An adjusted timeline beyond 450 seconds yields a duration failure.
- [integration] A real synthetic render probes as fast-start 720 by 1280 square-pixel 30 fps H.264 yuv420p with 48 kHz AAC.
- [integration] Five adjacent WebVTT cues follow cumulative frame boundaries even with markup and blank lines in captions.
- [integration] The renderer stops on cancellation, oversized dimensions, forbidden external references or exhausted file budget.

### US-006: Run one composition job

- [integration] Running the composition module posts an empty object to /preview-jobs/claim and exits zero with idle on null.
- [integration] The module rejects malformed manifests before downloading inputs.
- [integration] The module posts the lease to each indexed input route exactly once for a repeated visual.
- [integration] A mismatched input length or unsupported media type prevents encoding.
- [integration] Running the composition module calls renderer.render once with the frozen board, soundtrack, indexed local assets, isolated directory and cancellation signal.
- [integration] While rendering the module renews ownership every 20 seconds with the current lease.
- [integration] Losing ownership cancels active processes without submitting results.
- [integration] The module sends a single canonical base64 MP4 and VTT pair with the lease to finish.
- [integration] Only a matching ready acknowledgement prints ready and the job ID with exit zero.
- [integration] A lost finish response exits nonzero without a second terminal write.
- [integration] Missing codecs or invalid media report a sanitized leased failure code.
- [integration] The overall deadline terminates a stalled operation.
- [integration] Redirects cannot send inputs or lease values outside the configured loopback API.
- [integration] Success and failure both clean up temporary files.
- [integration] A synthetic oversized output fails before artifact upload.

### US-007: Play private previews in the studio

- [integration] Opening the saved preview panel fetches GET /api plus P for that revision.
- [integration] Queue remains disabled until a soundtrack mode is explicitly chosen.
- [integration] Incomplete narration identifies the missing beats.
- [integration] Missing Documentary footage offers Simple without changing the saved board.
- [integration] Clicking Queue preview submits the confirmed tuple, new request ID and chosen soundtrack to POST /api plus P.
- [integration] A repeated click during submission sends no second request.
- [integration] After an ambiguous write Refresh reads status without automatically resubmitting.
- [integration] An explicit retry of an uncertain request reuses the same ID and body.
- [integration] Retry after confirmed failure creates a new request ID.
- [integration] Refresh displays queued, running, interrupted, failed and ready outcomes.
- [integration] A failed latest job leaves the previous ready video playable.
- [integration] Assignment changes mark an earlier result outdated without discarding unsaved work.
- [integration] A late response for a previous revision cannot replace the current panel.
- [integration] The built player loads matching video and default caption URLs for the ready job with accessible controls.
- [integration] The built Next proxy matches the creator-only routing matrix including Range forwarding and worker route denial.
