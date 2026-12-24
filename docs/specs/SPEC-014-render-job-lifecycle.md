# SPEC: Render job lifecycle

## Summary

Queue a private preparation job for the approved current Video revision and its assigned media. An optional local Python worker claims one job per invocation and reports progress. Show the creator whether preparation completed.

## Motivation

Saved media assignments can change while a worker is offline. A crash or a repeated click must not produce duplicate results. Keep the Post workflow independent of Python and GPU availability.

## Design

### Approach

One private, version 1 preparation receipt per input. After locating an owned Video revision and before deduplication, check the Video head, approval, evidence and confirmed media in a single snapshot. Freeze that snapshot for preparation even after later edits. A receipt only acknowledges preparation of those IDs. It never certifies current eligibility or a playable file.

### Integration

Baselines locate existing code only. Implement the targets.

- Baseline — packages/contracts/src/index.ts exposes Result<T>, RevisionEntry and MediaView. Target — add type-only RenderSlots, QueueRender, RenderJob, RenderClaim and RenderReport matching the examples. RenderSlots narrows the five visual values to strings and retains nullable Audio.
- Baseline — TopicStore in apps/api/src/modules/topics/topic-store.ts supports readMedia(topicId, revisionId) returning a promise of MediaView or null. Target — extend MemoryTopicStore and PrismaTopicRepository through this interface with queueRender(T,R,S), readRender(T,R), claimRender() and reportRender(J,L,p). Follow the topic lock and active transaction pattern in setMedia. Keep Prisma schema and 0009_render_jobs together. Use a unique canonical key including explicit null Audio. In memory a synchronous critical section suffices.
- Baseline — TopicsController and TopicsService expose revision media under topics. Target — add creator paths there and register worker routes at API root in TopicsModule. Follow the existing storage filter. Use synthetic Fastify injection and shared memory and isolated database cases.
- Baseline — MediaLibrary({topicId, revisionId}) shows confirmed slots. Target — extend the same pending guard and generation tracking to Queue and Refresh for the saved storyboard. Extend next.config.mjs with P. Follow docs/ui/README.md and the built browser harness.
- The scaffold in apps/worker uses src/veyra_worker. Verify with uv build, uv run --locked pytest, uv run --locked mypy src tests and uv run --locked ruff check . Python is independent of Bun.

### Wire format

Use symbolic canonical lowercase UUIDs T, R, J, A and L for topic, revision, job, asset and lease. S denotes this complete slots object. Examples show data inside HTTP 200 JSON {"ret":0,"data":...}.

```json
{
  "queueBody":{"slots":{"Hook":"A","Setup":"A","Change":"A","Result":"A","Takeaway":"A","Audio":null}},
  "job":{"id":"J","topicId":"T","revisionId":"R","slots":{"Hook":"A","Setup":"A","Change":"A","Result":"A","Takeaway":"A","Audio":null},"state":"queued","progress":0,"receipt":null},
  "claim":{"version":1,"id":"J","topicId":"T","revisionId":"R","slots":{"Hook":"A","Setup":"A","Change":"A","Result":"A","Takeaway":"A","Audio":null},"lease":"L"},
  "progressBody":{"lease":"L","progress":50},
  "finishBody":{"lease":"L","progress":100},
  "receipt":{"version":1,"jobId":"J"}
}
```

Creator path P = /topics/T/outputs/Video/revisions/R/render-job. POST P with queueBody returns a job. GET P returns the job matching current saved slots or null. Browser adds /api. POST /render-jobs/claim with {} returns claim or null. POST /render-jobs/J/report with either report body returns J's public job. Exact input keys throughout. No worker proxy.

### State transitions

Queued (0) → running (0 then 50) → prepared (100, embedded receipt). A running lease expires at server time >= claim time + 60 seconds without renewal. Display expired as interrupted with last progress. One atomic claim picks the oldest eligible queued or expired job by creation time then id, replaces the lease and resets progress. A report first checks job identity, then current live lease, then strictly ordered progress. Prepared is terminal. Use a server clock at the serialized transition, including after lock waits.

Illustrative transaction sketch

```text
enqueue(T,R,S)
  lock topic and check saved head, editorial status, evidence and slots
  key = canonical tuple(T,R,Hook,Setup,Change,Result,Takeaway,Audio)
  return existing by key or insert queued row with unique key
report(J,L,p)
  lock J and recheck lease, deadline and next progress
  persist progress and, for 100, the receipt in the same row
```

### CLI Behavior

One invocation of `python -m veyra_worker` uses the fixed http://127.0.0.1:8080 API. Claim once, validate the versioned snapshot, report 50 and then 100 after confirming the first response. Emit exactly one stdout line `idle` or `prepared J` with exit 0.

### Failure Handling

Reject malformed requests with 400, missing resources with 404, conflicts with 409 and storage outages with sanitized 503. Worker errors stop the invocation with exit 1, empty stdout and one stderr line `Preparation failed`. Use a 10 second timeout per HTTP operation and reject redirects. No automatic retries. Studio ambiguity requires explicit Refresh.

## Out of Scope

- Defer FFmpeg composition, playback and playable output to V17. A receipt is the sole result. Exclude worker output files.
- Exclude narration, motion generation, provider calls, media byte transfer and publishing.
- Exclude remote access, authentication, tenant separation and hostile local clients because V14 assumes trusted loopback.
- Exclude eviction, retention windows, quotas and rate limits because this pilot retains jobs for the lifetime of the store.
- Exclude heartbeat renewal, cancellation, background polling, automatic worker retries and attempt limits because each invocation processes one short snapshot.
- Exclude server parsing of storyboard text and reapproval after media changes because approval covers revision text only.
- Exclude invalidating admitted jobs after edits because preparation references frozen IDs and grants no export permission.
- Exclude Nax configuration edits from implementation. Worker checks are wired separately.
- Preserve Post behavior and existing media and editorial wire formats.

## Stories

1. **US-001: Define preparation contracts** — `Workdir: packages/contracts`. No dependencies. Use positive and negative typed fixtures.
2. **US-002: Queue and look up saved inputs** — `Workdir: apps/api`. Depends on US-001. Add the complete lifecycle schema in 0009_render_jobs and both store implementations for admission and lookup.
3. **US-003: Claim work and finalize receipts** — `Workdir: apps/api`. Depends on US-002. Extend shared cases with controlled time and concurrent PostgreSQL connections. Implement expiry projection on read and deduplicated queue responses.
4. **US-004: Expose local HTTP routes** — `Workdir: apps/api`. Depends on US-003. Validate JSON and connect both controllers to the store through TopicsService.
5. **US-005: Process one claim** — `Workdir: apps/worker`. Depends on US-004. Exercise the module with a stub loopback transport.
6. **US-006: Queue and refresh in the studio** — `Workdir: apps/web`. Depends on US-005. Expose only creator traffic through Next. Test the built studio with synthetic fixtures.

### Context Files

**US-001**

- `packages/contracts/src/index.ts`
- `packages/contracts/src/media-contracts.test.ts`

**US-002**

- `apps/api/prisma/schema.prisma`
- `apps/api/src/modules/topics/topic-store.ts`
- `apps/api/src/modules/topics/topic-storage.module.ts`
- `apps/api/src/modules/topics/prisma-topic.repository.ts`
- `apps/api/test/db/media-store.test.mjs`

**US-003**

- `apps/api/prisma/schema.prisma`
- `apps/api/src/modules/topics/topic-store.ts`
- `apps/api/src/modules/topics/topic-storage.module.ts`
- `apps/api/src/modules/topics/prisma-topic.repository.ts`
- `apps/api/test/render-store-cases.mjs` — created by US-002

**US-004**

- `apps/api/src/modules/topics/topics.controller.ts`
- `apps/api/src/modules/topics/topics.service.ts`
- `apps/api/src/modules/topics/topics.module.ts`
- `apps/api/src/modules/topics/topic-store.ts`
- `apps/api/test/media-http-cases.mjs`

**US-005**

- `apps/worker/pyproject.toml`
- `apps/worker/src/veyra_worker/__init__.py`
- `packages/contracts/src/index.ts`

**US-006**

- `apps/web/app/media-library.tsx`
- `apps/web/next.config.mjs`
- `apps/web/test/media-selection.test.mjs`
- `apps/web/test/outputs-browser.mjs`
- `apps/web/test/media-proxy.test.mjs`

### Creates

**US-001**

- `packages/contracts/src/render-contracts.test.ts`

**US-002**

- `apps/api/prisma/migrations/0009_render_jobs/migration.sql`
- `apps/api/test/render-store-cases.mjs`
- `apps/api/test/render-store.test.mjs`
- `apps/api/test/db/render-store.test.mjs`

**US-003**

- `apps/api/test/db/render-races.test.mjs`

**US-004**

- `apps/api/src/modules/topics/render-worker.controller.ts`
- `apps/api/test/render-http.test.mjs`

**US-005**

- `apps/worker/src/veyra_worker/__main__.py`
- `apps/worker/tests/test_worker.py`

**US-006**

- `apps/web/test/render-job.test.mjs`

### Modifies

None. Historical migration fixtures are pinned. Opt-in routes leave revision shapes and default requests intact.

### Seams

US-004 reaches all four store methods through Fastify. US-005 drives the worker routes through the module entry point. US-006 exercises creator routes through browser actions. US-001 types are erased and checked by typed fixtures.

## Acceptance Criteria

Use synthetic UUIDs and assets. Exercise both stores including isolated PostgreSQL with bun run test:db after API build. Verify package lint and type checks. Build before running browser tests. Use the worker checks in Design.

### US-001: Define preparation contracts

- [unit] RenderSlots accepts five visual UUID strings with Audio either null or a UUID string in a typed fixture.
- [unit] RenderSlots rejects a null Hook at compile time.
- [unit] QueueRender accepts the exact queueBody literal with slots S.
- [unit] Result<RenderJob> accepts the example queued job under ret 0.
- [unit] RenderJob typed fixtures accept running or interrupted at progress 0 or 50 with null receipt.
- [unit] RenderJob accepts prepared at 100 with receipt {version:1,jobId:J}.
- [unit] RenderJob rejects prepared with null receipt at compile time.
- [unit] RenderJob rejects a public object literal carrying lease L.
- [unit] A Result wrapping a nullable RenderClaim accepts the example claim or null in typed fixtures.
- [unit] RenderClaim rejects version 2 at compile time.
- [unit] RenderReport accepts {lease:L,progress:p} for p in 50,100.
- [unit] RenderReport rejects progress 75 at compile time.

### US-002: Queue and look up saved inputs

- [integration] First admission via queueRender(T,R,S) returns the exact queued job shape for the approved unflagged current Video with matching complete media.
- [integration] queueRender(T,R,S) returns null for an absent, foreign or Post revision.
- [integration] queueRender(T,R,S) returns conflict for a superseded Video head.
- [integration] queueRender(T,R,S) returns conflict for each editorial state other than Approved including no decision.
- [integration] queueRender(T,R,S) returns conflict for needsReview true even on a previously queued input.
- [integration] queueRender(T,R,S) returns conflict when any visual is unassigned.
- [integration] queueRender(T,R,S) returns conflict when any submitted slot differs from the saved selection including Audio.
- [integration] A concurrent setMedia(T,R,input) racing queueRender(T,R,S) permits only a snapshot consistent with one serialized order.
- [integration] Simultaneous queueRender(T,R,S) calls with shuffled object keys persist exactly one job.
- [integration] Repeating queueRender(T,R,S) while still eligible returns the same job ID.
- [integration] Changing any one saved slot and queueing the corresponding new S yields a distinct job ID.
- [integration] readRender(T,R) returns null for an absent, foreign or Post revision.
- [integration] readRender(T,R) returns {job:matching public job} after a PostgreSQL reconnect.
- [integration] readRender(T,R) returns {job:null} (mapped to null data) for an existing Video without a matching current selection job.

### US-003: Claim work and finalize receipts

- [integration] claimRender() returns null with no eligible jobs.
- [integration] claimRender() returns the version 1 claim for the earliest eligible (creation time,id) with original frozen S even after media changes.
- [integration] Two simultaneous claimRender() calls on one queued or expired job yield exactly one non-null claim.
- [integration] readRender(T,R) projects running at 0 immediately after claim with S unchanged.
- [integration] reportRender(J,L,50) under a fresh lease returns running at 50.
- [integration] reportRender(J,L,p) returns conflict for each invalid transition fixture (initial 100, repeated 50, lease from another job).
- [integration] At 60000 ms repeated eligible queueRender(T,R,S) projects interrupted with last progress.
- [integration] At 59999 ms claimRender() skips the sole running job even after progress 50.
- [integration] At 60000 ms readRender(T,R) shows interrupted with last progress even after progress 50.
- [integration] reportRender(J,L,100) reaching the serialized check at or after expiry returns conflict even if requested before expiry.
- [integration] claimRender() at expiry issues a fresh lease for the same J starting a new attempt at zero.
- [integration] After reclaim reportRender(J,oldLease,50) returns conflict.
- [integration] Concurrent reportRender(J,L,100) calls after 50 produce exactly one prepared transition with embedded {version:1,jobId:J}.
- [integration] Repeating queueRender(T,R,S) with the same eligible input after completion returns the existing prepared job at 100 with its original receipt.
- [integration] claimRender() skips a prepared job even after the former deadline.

### US-004: Expose local HTTP routes

- [integration] Inject POST P with {slots:S} and observe queueRender(T,R,S) once on a store spy.
- [integration] Inject GET P and observe readRender(T,R) once on a store spy.
- [integration] Inject POST /render-jobs/claim with {} and observe claimRender() once on a store spy.
- [integration] Inject POST /render-jobs/J/report with {lease:L,progress:p} for each valid p and observe reportRender(J,L,p) once on a store spy.
- [integration] With Fastify inject on the V14 routes, each successful creator or worker request returns HTTP 200 with exactly {ret:0,data:payload} for its specified payload including null for idle and empty lookup.
- [integration] With Fastify inject on the V14 routes, each route rejects malformed path UUIDs with 400 where parameters exist.
- [integration] With Fastify inject on the V14 routes, each POST rejects non-object JSON or missing or extra body keys with 400.
- [integration] POST P rejects any invalid slots key set or noncanonical UUID value with 400 except null Audio.
- [integration] POST /render-jobs/J/report rejects an invalid lease UUID or progress outside numeric 50 and 100 with 400.
- [integration] With Fastify inject on the V14 routes, malformed JSON shapes never reach a spied store method on any POST.
- [integration] With Fastify inject on the V14 routes, for valid requests each missing topic, revision or report job yields 404.
- [integration] Store conflicts yield 409 on both POST P and POST /render-jobs/J/report.
- [integration] With Fastify inject on the V14 routes, a TopicStorageUnavailableError on any route yields the existing sanitized 503 envelope.
- [integration] With Fastify inject on the V14 routes, replaying the same valid finish request through HTTP returns 409.

### US-005: Process one claim

- [cli] At the veyra_worker module entry point, starting the module sends one POST /render-jobs/claim with JSON {} to the fixed loopback API.
- [cli] At the veyra_worker module entry point, a null claim produces (exit 0, stdout "idle" plus newline, empty stderr).
- [cli] At the veyra_worker module entry point, a null claim produces zero report requests.
- [cli] At the veyra_worker module entry point, a valid claim triggers POST /render-jobs/J/report with JSON {lease:L,progress:50}.
- [cli] At the veyra_worker module entry point, a confirmed running response at 50 triggers POST /render-jobs/J/report with JSON {lease:L,progress:100}.
- [cli] At the veyra_worker module entry point, a matching prepared response at 100 with the J receipt produces (exit 0, stdout "prepared J" plus newline, empty stderr).
- [cli] At the veyra_worker module entry point, invalid claims including unsupported version, invalid UUIDs or malformed slots produce zero reports.
- [cli] At the veyra_worker module entry point, an invalid claim or report response produces (exit 1, empty stdout, stderr "Preparation failed" plus newline).
- [cli] At the veyra_worker module entry point, the module rejects any response outside HTTP 200 and exact ret 0 data envelope including non-JSON as a preparation failure.
- [cli] At the veyra_worker module entry point, a mismatched J, T, R, S, progress, state or receipt in either report response produces a preparation failure.
- [cli] At the veyra_worker module entry point, a transport failure including expiry of the 10 second operation timeout produces a preparation failure.
- [cli] At the veyra_worker module entry point, after a failed 50 report the captured report sequence is exactly [50].
- [cli] At the veyra_worker module entry point, a lost completion acknowledgement leaves the captured report sequence exactly [50,100].
- [cli] At the veyra_worker module entry point, a redirect on any request produces zero requests to the redirect target.

### US-006: Queue and refresh in the studio

- [integration] The Next proxy returns 404 on POST to each of /api/render-jobs/claim and /api/render-jobs/J/report.
- [integration] In MediaLibrary, Queue stays disabled or unavailable without confirmed complete saved media.
- [integration] In MediaLibrary, click Queue with confirmed S in the built studio through /api plus P and capture one POST P with JSON {slots:S} at the loopback API even with unsaved proposed choices.
- [integration] In MediaLibrary, a second Queue click during the pending request produces no additional POST.
- [integration] In MediaLibrary, during a pending media mutation Queue cannot dispatch a POST.
- [integration] In MediaLibrary, click Refresh in the built studio through /api plus P and capture GET P for the selected revision at the loopback API.
- [integration] In MediaLibrary, a valid job response renders the saved revision ID with the matching queued, running, interrupted or prepared state and percentage.
- [integration] In MediaLibrary, a prepared receipt displays “Preparation complete”.
- [integration] In MediaLibrary, a successful null lookup displays “No job for this selection”.
- [integration] In MediaLibrary, a malformed or mismatched response including wrong T, R or S displays unknown status with Refresh.
- [integration] In MediaLibrary, an ambiguous network failure or malformed or mismatched success leaves Queue unavailable until successful Refresh.
- [integration] In MediaLibrary, a rejected admission with HTTP 409 displays guidance to check approval and reload media.
- [integration] In MediaLibrary, a late response after topic, revision or saved slots change leaves the new selection's job display untouched.
- [integration] In MediaLibrary, changing confirmed slots clears the prior job display.
