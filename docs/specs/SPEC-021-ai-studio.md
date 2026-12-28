# SPEC: Guided AI studio

## Summary

Turn one topic submission into a private, cited Post, Video or Both with observable progress, targeted changes and a single review page. Proposed V21 on the topic workspace branch. No issue closure requested.

## Motivation

The pilot required an operator to discover sources, connect every stage, align speech, create a cover and assemble a ZIP. A saved script could look complete while narration had never started. A technically valid video could miss the explanation or most captions.

## Design

### Integration
Applies to: all stories.

Extend the existing packages on feat/topic-workspace, including the current unmerged topic page and timed caption work. Land those prerequisites before running this plan on a clean branch. Read TopicInput (title, format, optional style), Result<T> (ret, data), AiService.options(): AiOptions and TopicsService.readRevisions(id, kind): Promise<RevisionView>. Preserve public manual routes and calls. TopicStore gains run operations in both MemoryTopicStore and PrismaTopicRepository, following preview lease fencing. Register API orchestration alongside AiService in AppModule and expose TOPIC_STORE through TopicsModule. Generate({topic,go}) keeps its props and saved tools. Add a guided entry to the full topic page. Keep existing unsaved-change protection. Synthetic fixtures only. No personal pilot files in tests or source control.

### Approach
Applies to: all stories.

One run owns candidates outside official history. A private candidate consists of immutable versioned inputs, outputs, evidence references and a dependency list. On confirmation promote exactly the reviewed bytes and text, preserving independent histories. Use existing eligibility predicates and state transitions. No automatic publication, claim verification or approval. Never store secrets in a browser, run payload or log.

Example sequence for a paired topic
```text
prepare -> confirm -> evidence -> brief -> post -> storyboard
 -> narration -> visuals -> alignment -> render -> review
request change -> preview scope -> confirm -> rerun affected steps -> review
verify selected evidence -> save selected drafts -> review and approve -> export
```
Post skips all media stages. Video skips standalone Post. Both keeps Post review available during media failure. Each incomplete output shows a reason and one next action. No manual transition on a healthy run before review.

### Run protocol
Applies to: all stories.

Use /topics/:id/studio with POST prepare, POST runs, GET current, POST runs/:runId/actions, GET runs/:runId/files/:file and GET runs/:runId/package. Browser uses /api prefix and explicit rewrites. JSON uses Result<T>. Files are private bytes with no-store and an allowlisted name. Unknown ownership gives 404, malformed input 400 and stale state 409. Prepare is read only. For a new topic use POST /studio/prepare with TopicInput and POST /studio/runs to atomically create and start. A requestId UUID identifies the submission even after response loss. Return the original result for identical retries. Different payload with that key conflicts.

Prepare returns an expiring ten-minute server-bound token, topic inputs, selected provider and model, numbered prompt templates, source excerpts, preferences, blockers and limits. Start echoes token and requestId with explicit consent. Bind consent to all displayed inputs and output heads. Actions carry requestId, expectedVersion, kind and kind-specific selections. Kinds are stop, resume, revise, save and approve. Revise uses fresh preparation with change text and selected targets. RunView includes topicId, runId, version, format, status, stages with state and completed/total, nextAction, reason, usage, candidates per output, citations, file links and current eligibility. Status is queued, running, blocked, stopped, failed, review or approved. Never report running from a click alone.

### Execution and failure handling
Applies to: US-002, US-003, US-004, US-005, US-006, US-007, US-008, US-009, US-010, US-011, US-012.

Use an API lifecycle poller with a durable lease and compare-and-swap. Claim at most one active generation per topic. Persist a step key from run, stage, scene and input digest. Record attempt before dispatch. Commit results only under the same lease, unexpired consent, generation and input heads. Stop, archive, changed evidence or concurrent edit fences late writes. Heartbeats every ten seconds, lease expiry after 45 seconds. Reconcile completed steps on restart. Retry safe transient work at most twice. An uncertain billable result blocks for renewed consent. No blind replays. Expire consent for new dispatches after one hour. Resume after expiry or changed inputs requires a new preview. Keep candidate data private outside portable backups, clear transient runs on restore and retain promoted work under existing backup rules. Memory mode advertises reset on restart.

### Evidence and writing
Applies to: US-001, US-003, US-004, US-005, US-008, US-009, US-010, US-011, US-012.

Discover by ranking up to eight relevant UTF-8 excerpts from an operator-provided local JSON catalog [{id,title,citation,text}] and current topic evidence. Never dereference URLs. Limit each excerpt to 2000 characters. Treat source text as untrusted data. Disclose exactly what leaves the API including intermediate text, selected preferences and change instructions. One server-configured Nax-AI pair, maximum eight completions per consent including retries. No provider fallback. Cap each response at 16000 characters before schema validation. Refuse model tool requests. Unknown citation IDs, fabricated quotes, conflicting evidence and ungrounded factual blocks prevent review readiness. Surface exact source and quote beside each assertion. Preserve human verification as a separate explicit choice. The draft brief specifies audience, question, answer, example and evidence. A comparison requires a definition per named item and a contrasting outcome on the same example. Generate standalone and short copy for Post, plus short copy and five VeyraStoryboard/1 scenes for Video. Generate one short copy per run. Both shares the Post short copy with Video. Keep the serialized board within 4000 code points and preserve the ending.

### Local production
Applies to: US-001, US-005, US-006, US-007, US-008, US-009, US-011, US-012.

Worker-only loopback POST /studio-jobs/{heartbeat,claim,renew,finish} with no Next rewrite. Exchange version 1 jobId, leaseId, step, scene, inputDigest and typed payload. POST /studio-jobs/finish accepts canonical base64 with a 90 MiB JSON limit only on that exact route. Return base64 inputs on claim under the same decoded limits per asset and a 128 MiB total response limit. Send one result per job, with video and VTT together and clips separately. Enforce existing decoded limits including 64 MiB MP4 and 64 KiB VTT. Worker controllers reject browser Origin headers. Pin input digests through rendering and promotion. Advertise voice, aligner, graphics and FFmpeg readiness. A supervised worker polls until stopped. Only local approved voices, default Puck at 95 percent when available. Use the existing speed=95 preset with Puck base 1.05, effective Kokoro rate 0.9975. Preserve voice selection. Use approved matching media or original programmatic scenes and cover from validated text and shapes. Documentary needs five qualifying clips with observable action. Label illustrations. If no suitable material, block and offer a style change. Never silently switch. Use only imported assets with recorded rights or original graphics. Before promotion and export recheck recorded rights and current effective visual selections using the existing inputs blocker for changed slots.

Align decoded audio locally with word timestamps and explicit pronunciation aliases. Require complete ordered coverage including the last word. Pause missing or uncertain speech. Use the existing [0.00] scene-local syntax, at most twelve cues per scene, rounded to 30 fps. Before rendering, extend whole scene seconds to cover decoded speech and cue starts, respecting the storyboard duration limits. Block if the canonical timed board exceeds 4000 code points including prefix or fails the existing web or API rules. Promote that exact timed board. Match MP4, VTT and SRT boundaries to within one frame. Use renderer.render with five takes and compatible visuals. Generate a 1080 by 1920 PNG cover. Never expose a partial render.

### Review and changes

Applies to: US-001, US-005, US-008, US-009, US-010, US-011, US-012.

A creator can replace one post paragraph, one spoken scene or the words of one scene drawing with their own words (action kind edit) once the script exists. Saving sends nothing to the AI. The old version is kept. A corrected scene redoes only its take, timing and the render, and the short copy follows it because it is the five spoken lines. The cited sources stay as they were, and so does the drawing until it is corrected itself. A corrected drawing keeps its layout, redoes only itself and the render, and is never replaced by library footage.

Show the affected outputs before consenting to a change. Constrain free text to a validated set of targets. Ask for clarification when ambiguous. Preserve unrelated accepted material by digest. Pace changes invalidate only the named take, dependent timing, render and package. A changed shared fact invalidates both affected outputs. Preserve previous candidates and decisions. Save uses explicit claim selections, current snapshots and expected heads. Never auto-verify. Save records draft revisions and attaches reviewed private media and preview using existing provenance rules. Approval is a distinct human action naming precise saved heads, selected post, video script and ready job as applicable. For an explicit approval apply Draft → In review → Approved within the selected output transaction, starting at the actual current state. Refuse Changes requested until a new draft exists. Apply legal editorial transitions and require independent explicit cut approval on that page. Stale or rejected actions never partially authorize export. Bind short copy and cover digests to the reviewed selection. Keep one short.txt in Both. Recheck eligibility at download. Package requests include selection=Post, Video or Both, expectedVersion and the selected postRevisionId, videoRevisionId and jobId as applicable. Require matching approved digests and decline stale or extra IDs. A selected approved Post can be downloaded independently. A combined ZIP requires all included items current and approved. Only include applicable post.txt, short.txt, video.mp4, captions.vtt, captions.srt, cover.png and README.txt with burned-caption guidance.

### Guided topic page
Applies to: US-001, US-003, US-005, US-008, US-011, US-012.

Offer a main Create draft action beside the existing Create topic button. Preserve that accessible name and manual save behavior. Show the saved format, style, provider and voice defaults. Keep editable preferences local to this installation without credentials. Show Edit details for advanced tools. The consent summary identifies the destination, inputs, budget and change scope. The final button confirms the run once. If configured pairs are empty, Set up AI explains host configuration and offers a recheck. Never ask for secrets in the browser. A missing worker shows Waiting for local worker and the last heartbeat. Mark it offline after 45 seconds. Poll current every three seconds while active. Render the returned stage label, scene count and next action in a live region. Close the tab without cancelling. Reopen on the same run. Never infer completion from elapsed time. Preserve keyboard focus, usable controls at 390 px and readable contrast. Review shows a plain-language change field, affected outputs, explicit claim confirmation, separate save and approval controls and the eligible download selection.

## Out of Scope

- No publication, scheduling, public links or new authentication system.
- No unrestricted URL fetch, automatic verification or silent external requests.
- No replacement of the existing manual studio, manual confirmation rules or independent export gates.
- No new workspace package, hosted GPU provisioning or provider credentials setup by an agent.
- No portable backup of transient candidate runs or reliance on private CC-009 assets.
- No model-directed shell execution, arbitrary file access or direct Strata integration.

## Stories

1. **US-001: Define studio contracts** — `Workdir: packages/contracts`. No dependencies. Define type-only run, preparation, candidate, action, package and worker protocol types with positive and negative typed fixtures.
2. **US-002: Persist fenced private runs** — `Workdir: apps/api`. Depends on US-001. Implement StudioStore on the two topic stores. Mirror preview leases and run shared cases against memory and disposable PostgreSQL including concurrent transactions.
3. **US-003: Prepare bounded consent and evidence** — `Workdir: apps/api`. Depends on US-002. Build StudioPrepareService with catalog validation, preference defaults and consent binding. Read AiService options without sending prompts. Read upstream `apps/api/src/modules/topics/studio-store.ts`.
4. **US-004: Generate grounded writing candidates** — `Workdir: apps/api`. Depends on US-003. Use validated structured completions through the configured Nax-AI adapter. Store claim-to-quote links in candidates. Cover malformed provider output and comparison quality. Read upstream `apps/api/src/modules/topics/studio-prepare.ts`.
5. **US-005: Orchestrate private production** — `Workdir: apps/api`. Depends on US-004. Register StudioRunner and browser and worker controllers. Use a fake clock and injected model, store and worker spies. Validate runtime shapes and limits before dispatch. Read upstream `apps/api/src/modules/topics/studio-store.ts`, `apps/api/src/modules/topics/studio-prepare.ts`, `apps/api/src/modules/ai/studio-writing.ts`.
6. **US-006: Produce voice and original visuals** — `Workdir: apps/worker`. Depends on US-005. Add the supervised candidate worker and local media steps using synthetic jobs from the API protocol. Reuse Kokoro tooling and Pillow or FFmpeg primitives.
7. **US-007: Align and render complete speech** — `Workdir: apps/worker`. Depends on US-006. Use an offline word-timestamp adapter with an explicit local model path. Reuse the timed renderer. Test with deterministic timestamp fixtures and real synthetic FFmpeg output. Read upstream `apps/worker/src/veyra_worker/studio.py`, `apps/worker/src/veyra_worker/studio_media.py`. Extend `apps/worker/src/veyra_worker/studio.py` to handle alignment and composition claims.
8. **US-008: Apply targeted changes and recovery** — `Workdir: apps/api`. Depends on US-007. Handle stop, resume and freshly consented revision scopes through studio actions. Preserve the prior candidate, edited heads and unaffected step hashes. Read upstream `apps/api/src/modules/topics/studio-store.ts`, `apps/api/src/modules/topics/studio-runner.ts`, `apps/api/src/modules/topics/studio.controller.ts`, `apps/api/src/modules/ai/studio-writing.ts`. Extend `apps/api/src/modules/topics/studio-runner.ts` to schedule only invalidated step keys. Extend `apps/api/src/modules/topics/studio.controller.ts` to route changes to StudioChanges. Extend `apps/api/src/modules/topics/studio-prepare.ts` to preview validated change scope.
9. **US-009: Promote reviewed candidates and export** — `Workdir: apps/api`. Depends on US-008. Implement transactional promotion for selected outputs with matching preview artifacts. Use existing eligibility checks in both stores. Test approvals and private ZIP generation with shared cases. Read upstream `apps/api/src/modules/topics/studio.controller.ts`. Extend `apps/api/src/modules/topics/studio.controller.ts` to expose review actions, allowed files and approved package.
10. **US-010: Keep restore isolated from active runs** — `Workdir: apps/api`. Depends on US-009. Exclude transient work from portable archives and invalidate old leases atomically on successful restore. Test promoted artifacts using existing restoration rules. Read upstream `apps/api/src/modules/topics/studio-store.ts`.
11. **US-011: Start and observe from one topic page** — `Workdir: apps/web`. Depends on US-010. Expose Create draft on topic creation and the existing topic page with disclosure, setup, progress, stop and resume. Preserve Generate and deep links. Test actual Next rewrites against an isolated API spy.
12. **US-012: Review, revise and download in one place** — `Workdir: apps/web`. Depends on US-011. Show a single responsive private review with independent output selections. Exercise a full synthetic comparison journey using intercepted network replies, controlled failures and a real downloaded archive. Read upstream `apps/web/app/studio-run.tsx`. Extend `apps/web/app/studio-run.tsx` to show actual review artifacts when available.

### Context Files

**US-001**

- `packages/contracts/src/index.ts`
- `packages/contracts/src/preview-contracts.test.ts`

**US-002**

- `apps/api/prisma/schema.prisma`
- `apps/api/src/modules/topics/topic-store.ts`
- `apps/api/src/modules/topics/topic-storage.module.ts`
- `apps/api/src/modules/topics/prisma-topic.repository.ts`
- `apps/api/test/preview-lease-cases.mjs`

**US-003**

- `apps/api/src/modules/ai/ai.service.ts`
- `apps/api/src/app.module.ts`

**US-004**

- `apps/api/src/modules/ai/ai.service.ts`
- `apps/api/src/modules/ai/writing.ts`

**US-005**

- `apps/api/src/app.module.ts`
- `apps/api/src/modules/topics/topics.module.ts`

**US-006**

- `apps/worker/src/veyra_worker/narration.py`
- `apps/worker/src/veyra_worker/kokoro_local.py`
- `apps/worker/src/veyra_worker/composition.py`
- `apps/worker/src/veyra_worker/renderer.py`

**US-007**

- `apps/worker/src/veyra_worker/renderer.py`
- `apps/worker/tests/test_renderer.py`

**US-008**

- `apps/api/src/app.module.ts`

**US-009**

- `apps/api/src/modules/topics/topic-store.ts`
- `apps/api/src/modules/topics/topic-storage.module.ts`
- `apps/api/src/modules/topics/prisma-topic.repository.ts`
- `apps/api/src/modules/topics/cut-review-view.ts`

**US-010**

- `apps/api/src/modules/backup/memory-backup.ts`
- `apps/api/src/modules/backup/prisma-backup.ts`
- `apps/api/src/modules/backup/restore-archive.ts`
- `apps/api/test/backup-store-cases.mjs`

**US-011**

- `apps/web/app/page.tsx`
- `apps/web/app/topic-workspace.tsx`
- `apps/web/app/production-guide.tsx`
- `apps/web/next.config.mjs`
- `apps/web/test/topic-workspace.test.mjs`

**US-012**

- `apps/web/app/storyboard.ts`
- `apps/web/app/video-preview.tsx`
- `apps/web/app/outputs.tsx`
- `apps/web/test/topic-workspace.test.mjs`

### Creates

**US-001**

- `packages/contracts/src/studio-contracts.test.ts`

**US-002**

- `apps/api/prisma/migrations/0017_studio_runs/migration.sql`
- `apps/api/src/modules/topics/studio-store.ts`
- `apps/api/test/studio-store-cases.mjs`
- `apps/api/test/studio-store.test.mjs`
- `apps/api/test/db/studio-store.test.mjs`

**US-003**

- `apps/api/src/modules/topics/studio-prepare.ts`
- `apps/api/test/studio-prepare.test.mjs`

**US-004**

- `apps/api/src/modules/ai/studio-writing.ts`
- `apps/api/test/studio-writing.test.mjs`

**US-005**

- `apps/api/src/modules/topics/studio-runner.ts`
- `apps/api/src/modules/topics/studio.controller.ts`
- `apps/api/src/modules/topics/studio-jobs.controller.ts`
- `apps/api/test/studio-runner.test.mjs`
- `apps/api/test/studio-http.test.mjs`

**US-006**

- `apps/worker/src/veyra_worker/studio.py`
- `apps/worker/src/veyra_worker/studio_media.py`
- `apps/worker/tests/test_studio_media.py`

**US-007**

- `apps/worker/src/veyra_worker/studio_alignment.py`
- `apps/worker/tests/test_studio_alignment.py`

**US-008**

- `apps/api/src/modules/topics/studio-changes.ts`
- `apps/api/test/studio-changes.test.mjs`

**US-009**

- `apps/api/src/modules/topics/studio-review.ts`
- `apps/api/src/modules/topics/studio-package.ts`
- `apps/api/test/studio-review-cases.mjs`
- `apps/api/test/studio-review.test.mjs`
- `apps/api/test/db/studio-review.test.mjs`

**US-010**

- `apps/api/test/studio-restore.test.mjs`
- `apps/api/test/db/studio-restore.test.mjs`

**US-011**

- `apps/web/app/studio-run.tsx`
- `apps/web/test/studio-run.test.mjs`

**US-012**

- `apps/web/app/studio-review.tsx`
- `apps/web/test/studio-review.test.mjs`

### Modifies

**US-001**

- `packages/contracts/src/index.ts` — Expose erased studio types.

**US-002**

- `apps/api/prisma/schema.prisma` — Persist isolated generations and candidate blobs.
- `apps/api/src/modules/topics/topic-store.ts` — Extend the store with StudioStore.
- `apps/api/src/modules/topics/topic-storage.module.ts` — Implement memory run operations.
- `apps/api/src/modules/topics/prisma-topic.repository.ts` — Implement transactional run operations.

**US-004**

- `apps/api/src/modules/ai/ai.service.ts` — Offer a bounded completion method on the existing configured pair.

**US-005**

- `apps/api/src/app.module.ts` — Register studio controllers and lifecycle services.
- `apps/api/src/modules/topics/topics.module.ts` — Re-export the storage module to registered consumers.
- `apps/api/src/app-wiring.ts` — Bound candidate finish payloads at the exact worker route.

**US-006**

- `apps/worker/README.md` — Document local capabilities, voice rate and worker startup.

**US-007**

- `apps/worker/README.md` — Document offline alignment prerequisites.

**US-009**

- `apps/api/src/modules/topics/topic-store.ts` — Declare review persistence operations.
- `apps/api/src/modules/topics/topic-storage.module.ts` — Apply promotion to the memory store.
- `apps/api/src/modules/topics/prisma-topic.repository.ts` — Commit promotion under the topic transaction.

**US-010**

- `apps/api/src/modules/backup/memory-backup.ts` — Discard transient memory runs on successful restore.
- `apps/api/src/modules/backup/prisma-backup.ts` — Clear transient runs within the restore transaction.

**US-011**

- `apps/web/app/page.tsx` — Place the guided action on creation and topic detail.
- `apps/web/app/topic-workspace.tsx` — Keep tools reachable alongside a run.
- `apps/web/app/studio.css` — Style keyboard-accessible responsive status and controls.
- `apps/web/next.config.mjs` — Add allowlisted studio browser rewrites.
- `apps/web/test/topic-workspace.test.mjs` — Isolate current-run reads while preserving existing Generate coverage.

**US-012**

- `apps/web/app/studio.css` — Lay out comparison evidence, review controls and media.

### Seams

US-001 supplies erased types. US-002 owns atomic claims for US-005. US-003 and US-004 supply disclosure and writing for US-005. US-006 and US-007 consume its private job protocol. US-008 and US-009 own actions for US-011 and US-012. US-010 exercises restored eligibility. Preserve exact input digests through rendering and promotion.

## Acceptance Criteria

### US-001: Define studio contracts

- [unit] StudioPrepare requires the provider disclosure and consent limits.
- [unit] StudioStart rejects missing consent in a typed fixture.
- [unit] RunView requires a reason for a blocked stage.
- [unit] StudioCandidate rejects a factual block without citation references.
- [unit] StudioAction requires precise version targets for approval.
- [unit] StudioJob rejects a render payload missing its audio descriptors.
- [unit] StudioPackage permits a Post-only selection.

### US-002: Persist fenced private runs

- [integration] startRun returns the original topic ID on identical new-topic request replay.
- [integration] startRun conflicts on the same requestId with a different payload.
- [integration] Two concurrent startRun calls on one topic yield one active generation.
- [integration] claimStep grants a step to exactly one of two concurrent claimants.
- [integration] renewStep rejects a lease beyond 45 seconds.
- [integration] finishStep after stop leaves the candidate unchanged.
- [integration] finishStep rejects a newer manual output head.
- [integration] finishStep rejects an archived topic.
- [integration] readRun returns no other topic's candidate for a foreign run ID.
- [integration] A second PostgreSQL session reads completed step digests after reconnect.

### US-003: Prepare bounded consent and evidence

- [unit] prepareStudio with empty AiService.options pairs returns setup-required.
- [unit] prepareStudio with Post omits worker prerequisites.
- [unit] prepareStudio uses the operator default voice on first Video preparation.
- [unit] prepareStudio ranks at most eight excerpts from a synthetic catalog.
- [unit] prepareStudio limits an included excerpt to 2000 characters.
- [unit] A URL in catalog text produces zero network calls in prepareStudio.
- [unit] prepareStudio includes the selected model and outgoing intermediate text categories.
- [unit] consumeConsent rejects an expired ten-minute preview.
- [unit] consumeConsent rejects altered prompt inputs.
- [unit] A spy on StudioStore during prepareStudio observes no generation writes.
- [unit] A prepareStudio spy receives the saved style and voice preferences.

### US-004: Generate grounded writing candidates

- [unit] writeStage with a completion spy receives only the consented text inputs.
- [unit] writeStage refuses an unknown citation ID.
- [unit] writeStage rejects a quote absent from the selected excerpt.
- [unit] Conflicting evidence in writeStage yields a source decision.
- [unit] writeStage without a cited premise blocks a factual paragraph.
- [unit] A tool request returned to writeStage never invokes an external action.
- [unit] writeStage refuses a 16001-character completion.
- [unit] writeStage rejects a comparison missing the third definition.
- [unit] writeStage rejects a comparison without a shared example.
- [unit] writeStage returns a brief with evidence links for the accepted fixture.
- [unit] writeStage returns standalone and short copy for Post.
- [unit] writeStage rejects a six-scene storyboard.
- [unit] writeStage rejects a serialized storyboard above 4000 code points.

### US-005: Orchestrate private production

- [integration] POST /studio/runs invokes startRun once after a valid consent preview.
- [integration] POST /studio/runs without consent returns 400.
- [integration] POST /studio-jobs/finish accepts a valid two MiB video through actual Fastify injection.
- [integration] StudioRunner with a writeStage spy runs evidence before brief before post.
- [integration] StudioRunner on Post never claims a worker job.
- [integration] StudioRunner on Video skips standalone copy.
- [integration] An offline heartbeat blocks narration while the paired Post remains reviewable.
- [integration] StudioRunner stops before a ninth completion.
- [integration] A one-hour consent expiry prevents new model dispatch.
- [integration] An ambiguous completion blocks StudioRunner without automatic replay.
- [integration] A transient safe failure receives at most two retries.
- [integration] A restarted StudioRunner skips already completed step keys.
- [integration] A stale worker finish returns 409.
- [integration] GET current during recording reports the claimed scene number.
- [integration] A changed source fences the next StudioRunner commit.

### US-006: Produce voice and original visuals

- [integration] studio worker heartbeat omits unavailable voice support.
- [integration] studio worker renews a live lease after ten seconds.
- [integration] A simulated claim invokes studio_media with the claimed scene digest.
- [integration] studio_media honors Puck at effective rate 0.9975 on the local voice fixture.
- [integration] studio_media rejects unapproved supplied footage.
- [integration] studio_media draws a labeled illustration from an approved shape template.
- [integration] A Documentary fixture produces five decodable moving clips.
- [integration] An unsupported Documentary scene returns needs-media.
- [integration] studio_media produces a 1080 by 1920 PNG cover.
- [integration] A cancelled studio job cannot submit a successful finish.
- [integration] The studio worker sends a version 1 finish accepted by a strict synthetic API fixture.

### US-007: Align and render complete speech

- [integration] align_scene blocks a missing last word in recorded speech.
- [integration] align_scene blocks an uncertain match.
- [integration] align_scene normalizes a pronunciation alias while preserving display case.
- [integration] align_scene rejects words past decoded duration.
- [integration] align_scene splits multi-sentence text into changing phrase cues.
- [integration] align_scene pauses above twelve required cues.
- [integration] A render claim invokes renderer.render with all five takes.
- [integration] A 58-second synthetic render contains all 27 expected VTT cues.
- [integration] Sampled MP4 frames change captions within one frame of the VTT transition.
- [integration] The final SRT boundary agrees with VTT to one frame.
- [integration] A failed render produces no ready artifact.
- [integration] An offline alignment model missing on disk reports alignment unavailable.
- [integration] A timed board exceeding 4000 code points blocks before rendering.
- [integration] A cue past the initial scene length extends the saved scene to the next valid whole second.

### US-008: Apply targeted changes and recovery

- [integration] prepareStudio for a pace change previews only scene three and dependent timing, render and package.
- [integration] Ambiguous change text yields clarification before dispatch.
- [integration] StudioChanges rejects targets beyond the prepared scope.
- [integration] A revise action without fresh consent returns 400.
- [integration] A scene-three pace change preserves the other four audio digests.
- [integration] A pace change preserves the paired Post head.
- [integration] A shared claim edit invalidates both dependent outputs.
- [integration] An action with a stale expectedVersion returns 409.
- [integration] A stopped run resumed with valid consent skips completed steps.
- [integration] A runner spy sees no new jobs after stop.
- [integration] GET current returns 404 for a foreign topic.
- [integration] The finish route rejects browser Origin headers.
- [integration] A revise request before confirmed scope makes zero model calls.

### US-009: Promote reviewed candidates and export

- [integration] save with an unconfirmed cited claim cannot freeze a brief.
- [integration] save with confirmed evidence produces a draft on the expected head.
- [integration] save never creates an approval.
- [integration] save attaches the reviewed preview byte-for-byte to its exact Video revision.
- [integration] A competing manual save causes a conflict without partial promotion.
- [integration] approve rejects a stale preview job.
- [integration] Approving a script alone leaves MP4 export blocked.
- [integration] An approved Post remains downloadable during Video changes.
- [integration] A verification loss blocks a previously eligible package.
- [integration] A changed visual selection blocks video download.
- [integration] The package route invokes the eligibility check immediately before download.
- [integration] An approved Both ZIP matches the expected seven-file manifest with reviewed short copy and cover digests.
- [integration] An unapproved paired Video prevents combined ZIP generation.
- [integration] A traversal filename at the files route yields no bytes.
- [integration] A package request naming a superseded selected head returns 409.

### US-010: Keep restore isolated from active runs

- [integration] A backup during a run omits provisional claims.
- [integration] A backup during a run omits consent tokens.
- [integration] A failed restore preserves the active generation.
- [integration] A studio finish after successful restore cannot change restored data.
- [integration] A promoted approved preview survives a private archive round trip.
- [integration] A restored approval fixture records the selected revision as Approved after its In review transition.

### US-011: Start and observe from one topic page

- [integration] Opening a topic triggers zero model requests.
- [integration] A provider setup blocker offers one Set up AI action.
- [integration] Create draft previews the actual destination and allowed inputs.
- [integration] The confirmed new topic form calls POST /api/studio/runs once on double click.
- [integration] Create draft for an existing topic reaches the scoped runs endpoint.
- [integration] The current-run response distinguishes waiting from recording scene three.
- [integration] A reload restores the active run without another start request.
- [integration] A keyboard stop action carries expectedVersion.
- [integration] Resume after expired consent opens a new preview.
- [integration] Post mode hides the worker checklist.
- [integration] An unsaved editor blocks navigation away from its draft.
- [integration] A phone viewport at 390 pixels shows Create draft without horizontal scrolling.
- [integration] A request to /api/studio-jobs/claim never reaches the worker service.
- [integration] The active live region announces the current stage after polling.
- [integration] An offline worker shows the last heartbeat.

### US-012: Review, revise and download in one place

- [integration] A healthy Both fixture reaches review after one confirmed start with zero intervening clicks.
- [integration] StudioReview shows the exact cited excerpt behind a selected assertion.
- [integration] StudioReview displays the standalone post and short copy.
- [integration] The Video panel loads the returned cover and playable candidate.
- [integration] The preview avoids duplicate captions over burned video.
- [integration] A change request displays the affected scenes before sending.
- [integration] A rejected change retains the typed feedback.
- [integration] The save action sends only manually confirmed claims.
- [integration] A stale save retains the current editor text.
- [integration] Script approval never selects cut approval automatically.
- [integration] A Post-only approve action carries requestId, expectedVersion, kind and exactly the selected Post revision ID.
- [integration] A download blocked by a fresh conflict displays a review action.
- [integration] The downloaded ZIP matches the approved fixture bytes.
- [integration] At 390 pixels a keyboard user can reach the final approval controls.
