# SPEC: Narration

## Summary

Audition a saved Video storyboard one spoken line at a time or as a continuous performance. Listen to alternative synthetic takes and explicitly choose one per beat. Reuse unchanged lines when correcting a script.

## Motivation

A creator who likes four performances should be able to redo the ending without paying for five more generations or losing a previous choice. A failed audition must leave the existing soundtrack and all Post work intact.

## Design

### Approach (US-001, US-002, US-003, US-004, US-005, US-006)

Treat audition as private drafting before editorial approval. Give each generation a source Video revision and beat. Use the exact saved line including whitespace. Only a current saved storyboard can queue or change selections. No visual assignments required. Each confirmation gets a fresh request UUID used as take ID. A retry after uncertain delivery uses the same ID and payload. A deliberate new audition uses a new ID and seed.

The selection belongs to one revision and beat. Show that revision's own takes plus ready takes from the same topic with the same beat and identical line. Each new Video inherits the previous head’s selected ready takes only when the same beat still has the exact saved line. An unchosen alternative stays unchosen. The creator can choose an unchanged earlier performance without synthesis. A changed Takeaway cannot inherit the old words. Preserve all old selections. A selection never overwrites the uploaded Audio slot or changes editorial status.

### Storage integration (US-002, US-003)

- Extend TopicStore, MemoryTopicStore in topic-storage.module.ts and PrismaTopicRepository in apps/api/src/modules/topics. Follow queueRender's topic lock and active transaction. Keep memory operations synchronous inside each critical section. Add migration 0010_narration alongside schema.prisma with unique take ID, immutable input, queue time, state, lease and expiry, private audio bytes and unique selection per revision and beat.
- Validate stored revision text inside the API against the web decodeStoryboard rules. Match the VeyraStoryboard/1 newline prefix, 4000 code point limits before and after canonical serialization, exact style and scenes keys, Color/Simple/Documentary, five ordered scenes with exact seconds, line, caption and note keys. Require integer seconds 1–90, nonblank line and caption, string note, no NUL or unpaired surrogate. Use parity fixtures. Never trust browser text alone.

### HTTP integration (US-004)

- Follow TopicsService and RenderWorkerController for Fastify injection, JsonResponse.Ok and the storage filter. Register separate narration routes in TopicsModule. In app-wiring.ts allow a 6 MiB wire body solely on the new finish POST in addition to the existing media exception.

### Worker integration (US-005)

- Keep python -m veyra_worker for V14. Add a separate optional command. Avoid mixing slow generation with receipt claims.

### Studio integration (US-006)

- In apps/web/app/outputs.tsx mount a revision-keyed audition panel beside MediaLibrary for savedBoard. Follow docs/ui/README.md. Use next.config.mjs for creator routes only. Load on explicit open. Keep unsaved editor text isolated.

### Wire format (US-001, US-002, US-003, US-004, US-005, US-006)

T, R, J and L represent canonical lowercase UUIDs for topic, revision, take and lease. Beat is Hook, Setup, Change, Result or Takeaway in scene order. Queue and take also accept Continuous as a target. Join the five saved lines in order with a single space between them, preserving their original whitespace. The choice map and selection API retain only the five beats. Voice is Puck, Heart, River, Cedar, A3, C3 or D. Queue, public take, claim and backup take optionally include speed, a whole percent from 75 to 125. Omission means 100. Compare the speed on retries and keep it with the saved take. Existing rows and backups default to 100. Seed is an integer from 0 through 2147483647. Use exact JSON keys. Example values inside HTTP 200 {"ret":0,"data":...} follow. The audio field denotes canonical padded base64 of a complete recording.

```json
{
  "queue":{"id":"J","beat":"Hook","line":"Try this.","voice":"River","seed":42},
  "take":{"id":"J","revisionId":"R","beat":"Hook","voice":"River","seed":42,"state":"ready"},
  "view":{"takes":[{"id":"J","revisionId":"R","beat":"Hook","voice":"River","seed":42,"state":"ready"}],"selected":{"Hook":"J","Setup":null,"Change":null,"Result":null,"Takeaway":null}},
  "select":{"beat":"Hook","takeId":"J","expected":null},
  "claim":{"version":1,"id":"J","lease":"L","line":"Try this.","voice":"River","seed":42},
  "finish":{"lease":"L","audio":"<base64 of complete FLAC>"},
  "failure":{"lease":"L","audio":null}
}
```

P = /topics/T/outputs/Video/revisions/R/narration. GET P calls readNarration(T,R). POST P calls queueTake(T,R,queue). POST P/selection calls selectTake(T,R,select), where expected is the previously selected ID or null. All return a view ordered by queue time then ID ascending. GET P/takes/J/audio calls readTakeAudio(T,R,J) and returns raw audio/flac with Cache-Control no-store only for a ready take visible in that view. The browser prefixes P with /api.

POST /narration-jobs/claim with {} calls claimTake() returning claim or null. POST /narration-jobs/J/finish calls finishTake(J,finish) with audio or null and returns the terminal public take. No worker proxy. Use type-only contracts in packages/contracts/src/index.ts named QueueTake, NarrationTake, NarrationView, SelectTake, TakeClaim and FinishTake.

### State and failure handling (US-001, US-002, US-003, US-004, US-005, US-006)

Check ownership and saved format before mutations. Reject stale head or mismatched saved line. Under a topic lock deduplicate identical queue requests, conflict on ID reuse with different input or scope, and compare expected selection atomically before switching to a visible ready take for that beat. Enforce uniqueness across topics even on concurrent inserts. Reads allow historical saved boards. Check current head before duplicate lookup, including retries. For selection, check head, then candidate visibility and readiness, then expected. Reselecting the current ID with matching expected succeeds unchanged.

Claim the oldest queued take by time then ID under serialized selection. Freeze admitted text even after edits. Transition queued to running with a fresh lease valid for 20 minutes. Use server time after lock waits. Project expiry at or beyond the deadline as interrupted. Never resubmit automatically. A creator may confirm a fresh attempt. Only a live matching lease may finish once, atomically storing ready bytes or failed with no bytes. No partial playback. Preserve original choices on every failure.

Missing in the store means null. State conflicts return {conflict:true}. Invisible or wrong-beat selection candidates count as missing. Apply the wire limit first. Oversized bodies return 413 before JSON validation. A compact finish for 4 MiB or one byte more uses 5,592,408 base64 bytes plus JSON overhead within 6 MiB. Use 5 MiB of audio to exceed the wire limit. Within the limit malformed input returns 400, missing or inaccessible resource 404, stale input, incompatible board, selection race or invalid lease 409, storage outage 503. Redact diagnostics. Limit decoded audio to 4 MiB with FLAC signature and a complete STREAMINFO header. Reject empty, malformed base64 and invalid headers. For a boundary fixture use a tiny synthetic decodable FLAC. Clear the final metadata flag on its last block and insert a final PADDING block before the first frame with a three-byte length and zero payload sized to reach exactly 4,194,304 total bytes including the four-byte block header. Browser playback errors remain recoverable. Refresh after conflicts or ambiguous writes before presenting success.

### CLI behavior (US-005)

Run uv run --locked python -m veyra_worker.narration from apps/worker. Use fixed loopback API port 8080 and local ComfyUI port 8196 over HTTP without redirects or proxies. One claim per run. Print idle or ready on stdout with exit 0. Exit 1 with only narration failed on stderr on failure. No import effects. Use ten seconds per exchange, a monotonic 15 minute generation budget and bounded reads (1 MiB per JSON reply, 4 MiB for /view, reject excess before parsing). Submit once. After a valid claim, report null on generation failure. Never retry a finish whose outcome is unknown.

### Voice directions (US-005, US-006)

POST /prompt with {"prompt":graph}. Node 1 is VoxCPM_TTS with model_name VoxCPM2, lora_name None as a string, text from the claim, voice_design from the chosen preset, cfg 2 for River and Cedar or 1.4 for A3, C3 and D, steps 10, normalize_text false, seed from the claim, force_offload false, device mps and dtype auto. Use fixed original voice_design prompts. River uses “Adult female speaking conversational English in a clear, warm midrange. Lively and matter-of-fact at first, then pleasantly surprised, as if sharing a discovery with a close friend.” Cedar uses “Adult male speaking conversational American English, warm lower midrange with a little texture. Relaxed, telling a friend what happened, slightly amused at the unexpected result.” These are directions, with no guarantee of identical speaker identity across seeds. Node 2 is SaveAudio with audio ["1",0] and filename_prefix "veyra/J". Use ComfyUI class_type and inputs for both nodes.

A3 uses “A woman chatting with a mate, slightly amused, loose and spontaneous, talking quietly right into a studio microphone, dry clean unaccompanied speech.” Add node 3 LoadAudio with audio "cc005-river.flac" from the local ComfyUI input directory and node 4 VoxCPM_VoiceCloning with reference_audio ["3",0] and trim_silence false. Connect node 1 voice_config to ["4",0]. The operator provisions the approved synthetic clip privately. A missing reference fails the take. Never fall back to a different voice. Keep the clip outside the repository, API payloads and backups.

C3 uses the same direction with “A man” in place of “A woman” and cc005-cedar.flac. D uses the A3 direction without nodes 3 and 4 or voice_config. Keep River as the default. Show the local reference requirement before confirming A3 or C3. Start A3, C3 and D at seed 187. Continuous River and Cedar start at seed 42. New take varies the seed and Retry preserves the request. Apply migrations through 0016.

C3 starts at 80% in the studio. Other voices start at 100%. Apply VoxCPM2 tempo changes with FFmpeg atempo before storing the FLAC. Puck and Heart use local Kokoro ONNX am_puck and af_heart at base rates 1.05 and 1.03 multiplied by the selected speed. Run locally without ComfyUI. The seed is recorded for request identity and has no effect on Kokoro. See the [worker setup](../../apps/worker/README.md#narration).

A ready Continuous take can be staged as mono 48 kHz PCM16 WAV in the existing Media form. Preserve unfinished imports and require the usual rights confirmation, import and Audio assignment. Use the supplied WAV soundtrack for composition. Keep saved scene timing and the five beat choices intact.

### Output retrieval (US-005)

Validate prompt_id as a UUID. Poll GET /history/{prompt_id} every two seconds until that key reports status.status_str success or error. On success use only its outputs["2"].audio[0] with type output. GET /view with encoded filename, subfolder and type query fields. Reject absolute paths, traversal segments and unexpected output folders outside veyra. Keep ComfyUI's local history and output retention visible in the confirmation. No direct filesystem paths in API responses.

### Creator workflow (US-006)

Open Narration on a saved board. Display the beat, exact saved line, voice direction, seed and local retention notice before Confirm. Cancel without a write. Disable repeat submission while pending. Refresh manually to see queued, running, interrupted, failed and ready states. After queue timeout refresh GET P. If J appears, show it without resubmitting. Otherwise offer explicit Retry using the identical body. New take always uses a different ID and seed. Ignore late responses after changing revision. Provide labeled playback controls for alternatives, stop the previous player when another starts and revoke temporary URLs on teardown. Identify reused takes by source revision. Mark a choice only after the server confirms it. Let the creator switch back to an earlier ready take.

## Out of Scope

- Exclude user-provided voice samples, arbitrary reference paths, real speaker cloning and uploaded workflow graphs.
- Exclude batch generation, automatic retries and unattended GPU startup.
- Preserve V14 preparation jobs, supplied Audio, Post workflows and existing editorial decisions.
- Defer motion generation, timing alignment, soundtrack assembly and MP4 composition to later features.
- Exclude remote providers, publishing and automatic deletion of ComfyUI history.
- Keep private recordings, credentials and real service calls out of tests.

## Stories

1. **US-001: Define narration contracts** — `Workdir: packages/contracts`. No dependencies. Check type-only exports with compiler fixtures.
2. **US-002: Persist auditions and choices** — `Workdir: apps/api`. Depends on US-001. Implement the complete migration, queue, view and selection in both stores. Seed ready records in test fixtures for selection tests. Exercise memory and isolated PostgreSQL with the same cases.
3. **US-003: Claim takes and store audio** — `Workdir: apps/api`. Depends on US-002. Exercise both stores with controlled time and PostgreSQL races. Use generated FLAC fixtures.
4. **US-004: Expose private narration routes** — `Workdir: apps/api`. Depends on US-003. Use Fastify injection and store spies through TopicsService. Validate exact request keys and map storage outcomes.
5. **US-005: Generate one local audition** — `Workdir: apps/worker`. Depends on US-004. Exercise python -m veyra_worker.narration with stub loopback transports and controlled time. Use locked pytest, Ruff, strict mypy and uv build.
6. **US-006: Compare and replace one performance** — `Workdir: apps/web`. Depends on US-005. Use the built studio with intercepted requests and synthetic playback. Exercise Next rewrites with an isolated test port.

### Context Files

**US-001**

- `packages/contracts/src/index.ts`
- `packages/contracts/src/render-contracts.test.ts`

**US-002**

- `apps/api/prisma/schema.prisma`
- `apps/api/src/modules/topics/topic-store.ts`
- `apps/api/src/modules/topics/topic-storage.module.ts`
- `apps/api/src/modules/topics/prisma-topic.repository.ts`
- `apps/api/test/render-store-cases.mjs`

**US-003**

- `apps/api/prisma/schema.prisma`
- `apps/api/src/modules/topics/topic-store.ts`
- `apps/api/src/modules/topics/topic-storage.module.ts`
- `apps/api/src/modules/topics/prisma-topic.repository.ts`
- `apps/api/test/db/render-races.test.mjs`

**US-004**

- `apps/api/src/app-wiring.ts`
- `apps/api/src/modules/topics/topics.module.ts`
- `apps/api/src/modules/topics/topics.service.ts`
- `apps/api/src/modules/topics/render-worker.controller.ts`
- `apps/api/test/render-http.test.mjs`

**US-005**

- `apps/worker/src/veyra_worker/__main__.py`
- `apps/worker/tests/test_worker.py`

**US-006**

- `apps/web/app/outputs.tsx`
- `apps/web/app/storyboard.ts`
- `apps/web/app/media-library.tsx`
- `apps/web/next.config.mjs`
- `apps/web/test/render-job.test.mjs`

### Creates

**US-001**

- `packages/contracts/src/narration-contracts.test.ts`

**US-002**

- `apps/api/prisma/migrations/0010_narration/migration.sql`
- `apps/api/test/narration-store-cases.mjs`
- `apps/api/test/narration-store.test.mjs`
- `apps/api/test/db/narration-store.test.mjs`

**US-003**

- `apps/api/test/db/narration-races.test.mjs`

**US-004**

- `apps/api/src/modules/topics/narration.controller.ts`
- `apps/api/test/narration-http.test.mjs`

**US-005**

- `apps/worker/src/veyra_worker/narration.py`
- `apps/worker/tests/test_narration.py`

**US-006**

- `apps/web/app/narration.tsx`
- `apps/web/test/narration.test.mjs`

### Modifies

None. Existing protocol assertions remain valid. Migration history fixtures use pinned versions.

### Seams

US-001 uses erased types. US-004 tests store calls through HTTP. US-005 exercises worker routing at module entry. US-006 intercepts creator requests from browser actions including the pending guard.

## Acceptance Criteria

### US-001: Define narration contracts

- [unit] QueueTake accepts the queue literal for each of the five beats.
- [unit] QueueTake rejects a voice outside the seven supported presets.
- [unit] QueueTake rejects an Audio beat.
- [unit] NarrationTake accepts exactly the state union queued, running, interrupted, ready or failed.
- [unit] NarrationTake rejects a public literal containing a lease.
- [unit] Result<NarrationView> accepts the example view under ret 0.
- [unit] NarrationView rejects a selection map missing Takeaway.
- [unit] SelectTake accepts expected as a UUID string or null.
- [unit] TakeClaim accepts the version 1 example.
- [unit] TakeClaim rejects version 2.
- [unit] FinishTake accepts audio as a base64 string or null.

### US-002: Persist auditions and choices

- [integration] queueTake(T,R,queue) returns a view with one queued take on an unapproved current board without media.
- [integration] queueTake returns missing for a foreign, absent or Post revision.
- [integration] queueTake conflicts on legacy text or malformed boards using decoder parity fixtures.
- [integration] queueTake conflicts on a superseded head even for identical retries.
- [integration] queueTake conflicts on a whitespace-only difference from the saved line.
- [integration] Concurrent identical queueTake calls persist one take.
- [integration] Reusing J for a different input or scope conflicts even across concurrent topic inserts.
- [integration] readNarration returns the ordered visible set for a historical revision after PostgreSQL reconnect.
- [integration] readNarration excludes other revisions' takes unless ready with identical topic, beat and line.
- [integration] readNarration preserves only unchanged choices from the previous head. Reusable takes alone never imply selection.
- [integration] selectTake switches one beat to a matching earlier ready take while preserving the other four choices.
- [integration] selectTake rejects a foreign, mismatched or unfinished candidate.
- [integration] selectTake conflicts on a historical head.
- [integration] Two concurrent selectTake calls for distinct ready IDs with expected null on an unselected beat yield exactly one winner.
- [integration] Switching back via selectTake leaves the supplied Audio slot unchanged.

### US-003: Claim takes and store audio

- [integration] claimTake returns null with no queued work.
- [integration] claimTake returns the exact version 1 claim for the oldest queued (time,id) with its frozen line after a new revision.
- [integration] Concurrent claimTake calls for one queued take grant one lease.
- [integration] readNarration projects running before the deadline.
- [integration] readNarration projects interrupted exactly at expiry.
- [integration] claimTake skips interrupted work.
- [integration] finishTake rejects a lease belonging to a different job.
- [integration] finishTake conflicts when a lock wait crosses the deadline.
- [integration] Concurrent or sequential finishTake calls for the same lease permit only the first terminal transition.
- [integration] finishTake with null audio projects failed without changing a previous selection.
- [integration] finishTake with valid audio projects ready only after successful atomic persistence.
- [integration] Rolling back an outer PostgreSQL finishTake transaction leaves the claim running.
- [integration] readTakeAudio returns the original bytes for a visible ready take after PostgreSQL reconnect.
- [integration] readTakeAudio returns missing for an invisible or nonready take.

### US-004: Expose private narration routes

- [integration] GET P invokes readNarration(T,R) through TopicsService.
- [integration] POST P invokes queueTake(T,R,queue) with the exact example fields.
- [integration] POST P/selection invokes selectTake(T,R,select) with nullable expected.
- [integration] GET P/takes/J/audio invokes readTakeAudio(T,R,J).
- [integration] GET P/takes/J/audio returns the unchanged FLAC bytes with the defined private response headers.
- [integration] POST /narration-jobs/claim with {} invokes claimTake().
- [integration] POST /narration-jobs/J/finish invokes finishTake(J,finish) for each permitted finish shape.
- [integration] Successful JSON routes under P and /narration-jobs return HTTP 200 with the specified JsonResponse.Ok ret 0 data envelope.
- [integration] Under P and /narration-jobs malformed UUIDs, extra keys, invalid beat, unknown voice or out-of-range or fractional seed return 400 before store dispatch.
- [integration] POST /narration-jobs/J/finish within the wire limit returns 400 for invalid base64, malformed FLAC headers or decoded audio above 4 MiB.
- [integration] POST /narration-jobs/J/finish accepts a valid 4 MiB FLAC under a live lease.
- [integration] POST /narration-jobs/J/finish above 6 MiB returns 413 before decoding.
- [integration] GET P for a missing revision maps to 404.
- [integration] POST P/selection with stale expected maps to 409.
- [integration] GET P storage failures return a sanitized 503 without the injected diagnostic marker.

### US-005: Generate one local audition

- [integration] The veyra_worker.narration module entry point posts {} once directly to /narration-jobs/claim even with proxy variables set.
- [integration] Importing veyra_worker.narration initiates no network requests.
- [integration] A null claim terminates veyra_worker.narration with the defined idle result.
- [integration] Malformed or unsupported claims in veyra_worker.narration produce no ComfyUI request.
- [integration] A valid claim posts the exact two-node graph to /prompt for River, Cedar and D and the fixed four-node graph for A3 and C3. Puck and Heart use only the configured local Kokoro process.
- [integration] Repeated pending /history/{prompt_id} polls cause no second prompt submission.
- [integration] A successful history fetch requests only the matching encoded output via /view.
- [integration] Unsafe output paths prevent any /view call.
- [integration] veyra_worker.narration follows no HTTP redirect on either loopback service.
- [integration] A successful veyra_worker.narration invocation submits one finish with the original lease and base64 of the returned FLAC.
- [integration] A confirmed ready /narration-jobs/J/finish response yields the specified ready CLI result.
- [integration] veyra_worker.narration reports a null finish on generation errors including unsafe output, malformed audio or oversized history and FLAC responses.
- [integration] Exhausting the monotonic generation budget in veyra_worker.narration reports a null finish.
- [integration] Losing the /narration-jobs/J/finish response never triggers a second finish.
- [integration] veyra_worker.narration failure produces the specified sanitized exit result even with private upstream diagnostics.

### US-006: Compare and replace one performance

- [integration] Opening Narration on a saved board fetches GET /api plus P for that revision.
- [integration] Narration Preview shows the exact saved beat request including voice direction, seed and local retention notice despite dirty editor text.
- [integration] Narration Cancel sends no queue request.
- [integration] Confirm sends POST /api plus P with the exact queue body using fresh ID and seed for New take or the original body for explicit Retry after a timeout with J absent on refresh.
- [integration] Narration suppresses repeat submission while pending or when timeout refresh already includes J.
- [integration] Manual Narration Refresh displays each of the five take states from the returned view.
- [integration] Starting a different ready alternative in Narration stops the previous player.
- [integration] Playing J requests /api plus P/takes/J/audio for the selected revision.
- [integration] A playback failure in app/narration.tsx keeps alternative takes accessible.
- [integration] Choosing a reused take posts {beat,takeId,expected} to /api plus P/selection.
- [integration] A confirmed Narration switch shows only the changed beat updated after reload.
- [integration] A conflict or ambiguous selection write triggers GET /api plus P before marking a choice.
- [integration] A delayed GET /api plus P response for a different revision never alters the active panel.
- [integration] Post editing in app/outputs.tsx remains usable when the narration worker is unavailable.
- [integration] The next.config.mjs proxy forwards creator routes only in an isolated smoke test.
