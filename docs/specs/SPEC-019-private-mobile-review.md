# SPEC: Private mobile review

## Summary

Let the creator open one saved Post or one rendered Video cut on a phone over a user-managed private tunnel. Read the saved copy or play the captioned cut, then confirm approval or request changes against that exact target. Keep exports in the local studio.

## Motivation

The [release checkpoint](../MASTER-PLAN.md#release-checkpoints) calls for narrow-screen review. Desktop playback and automated downloads cannot establish whether the spoken ending is clear or captions work muted. The unauthenticated studio also offers edits, generation and access to unrelated material. A phone review should expose only the work selected for that session.

## Design

### Approach

Applies to: all stories.

One creator operates the review session. The studio shows a copyable launch command for the saved Post head already In review or the displayed eligible lastReady cut. Show the revision number and full cut ID beside it. Copying never launches a server or sends data. Use only validated UUIDs in generated arguments. Keep the private HTTPS origin in operator configuration.

Run a dedicated, opt-in Node listener in apps/web on 127.0.0.1:8090. The creator maps only this port through an access-controlled private HTTPS tunnel preserving Host. Keep Next and Nest on loopback. One process serves one immutable target for 30 minutes. Stop or restart to revoke access. No topic picker. An old page must never act on a replacement session even if a second tab pairs again on the same origin.

### CLI Behavior

Applies to: US-003, US-006.

From apps/web with VEYRA_REVIEW_ORIGIN set to the exact external HTTPS origin, use this form for a Post.

```sh
bun run review --post 11111111-1111-4111-8111-111111111111 22222222-2222-4222-8222-222222222222
```

For a Video use --cut followed by topic, revision and job UUIDs in that order. Reject invalid configuration or arguments before binding with exit 2. Check eligibility on startup. Unavailable targets, upstream failures and bind errors exit 1. Use sanitized stderr for errors. On success print the origin and expiry to stdout, for example "Review https://review.example.test/ until 2026-12-25T10:30:00Z". Show a single-use random pairing secret only on the interactive terminal. Fail closed without a terminal. Stop on expiry or interrupt with exit 0.

### Access and identity

Applies to: all stories.

Serve a generic pairing page at GET /. Enter the terminal secret on the phone. POST /pair consumes it once and sets a fresh opaque Secure, HttpOnly, SameSite=Strict host-only cookie scoped to /. Generate independent secrets with Node crypto, keep them in memory, bound attempts and enforce expiry on every request. Never place secrets in links, analytics, storage APIs or logs. Validate the configured Host and exact Origin on writes, accept only JSON writes, deny cross-origin reads and framing, and disable caching. Ignore forwarded routing headers. Serve only fixed local assets.

Return a fresh per-launch public session ID with the authenticated view. Bind subsequent media URLs and decisions to that ID. For example, the handler follows this sequence.

```text
GET /session -> authenticate -> project pinned target and launch ID
GET /session/{launch}/video or /captions -> authenticate and match launch -> read pinned cut bytes
POST /session/{launch}/decision -> authenticate and match launch -> validate body -> call pinned decision route once
```

Every upstream URL uses fixed loopback origin http://127.0.0.1:8080 and immutable startup IDs. Refuse redirects. Never forward browser credentials, arbitrary paths, headers or query strings. Forward only a validated playback Range where applicable. Reject unknown routes, verbs and extra decision fields. Return only the projected view or requested media. Terminate active streams on shutdown. Already delivered preview bytes can be saved by the viewer.

### Phone experience

Applies to: US-005.

Follow the [studio guide](../ui/README.md) at 390, 768 and 1440 px. Wrap long text and IDs, provide visible keyboard focus, labelled touch controls and text status. Show Post revision, saved plain text with line breaks and editorial state. Show Video revision, job ID, script and cut status, inline 9:16 controls and matching WebVTT before decisions. Support seeking, mute and captions without autoplay. Require loaded media for Video actions. Pause on feedback and freeze the position in milliseconds with a visible mm:ss.SSS value. Allow recapture before confirmation. Display recorded feedback and seek to its time.

Offer Approve and Request changes with a separate confirmation naming the exact target. Cancel leaves state unchanged. Require a nonblank note for changes. Show the returned outcome only after matching the response to the target and submitted decision. Refresh the desktop view manually to see phone decisions.

### Failure Handling

Applies to: all stories.

Deny unauthorized access before contacting the API. Clear private content and stop playback on observed expiry or lost authorization. A changed head, replaced cut, recheck or other blocker disables decisions without following the replacement. Preserve only same-target feedback in memory during recovery. Reject concurrent submissions. On conflict, offline failure, malformed acknowledgement or uncertain write, require a successful explicit Reload of the same target before another decision. Never retry writes automatically. Surface sanitized errors and distinguish a recorded decision from a failed read.

### Integration

Applies to: all stories.

Grounded at cefc4fe. Baselines locate existing code. Implement the targets.

- Baseline: apps/web/package.json runs the loopback studio with dev and start. Target: add a separate review script for the dedicated listener, leaving both studio commands unchanged.
- Baseline: OutputsPanel in apps/web/app/outputs.tsx uses the confirmed history head and confirmDecision for V07. Target: retain its props and add the Post launch action beside the eligible saved head. Exclude unsaved copy.
- Baseline: VideoPreview in apps/web/app/video-preview.tsx tracks view.lastReady, revisionNumber and scriptStatus. Target: preserve props and add the cut launch action only for the matching actionable review. Clear it when the displayed target changes.
- Read apps/web/next.config.mjs for route names only. Its rewrites also expose creator functions. The listener calls the API directly and requires no new rewrite.
- Read packages/contracts/src/index.ts for Result<T>, RevisionView, RevisionEntry, DecisionInput, CutReview and CutDecision. Validate ret 0, data shape and all identities before projecting. Never expose full history, choices, brief internals or other revisions.
- [V07](SPEC-007-editorial-decisions.md) uses GET /topics/:id/outputs/Post/revisions. Require history[0].revision.id equal to the pinned revision, needsReview false and editorial status In review to decide. Preserve V07 archive semantics. POST /topics/:id/outputs/Post/decisions adds the pinned revisionId to the phone body. Verify the returned head and editorial state on 201.
- For Video read the corresponding Video revisions for head version and script status. Under /topics/:id/outputs/Video/revisions/:revisionId/previews/:jobId use GET /review, /video and /captions. Preserve 200, 206 and 416 playback semantics and matching range headers. Require [V18](SPEC-018-video-approval-export.md) canDecide with no blocker or decision. POST /review returns 201 with CutReview. The API rechecks eligibility atomically on writes for both formats.
- Accept {"status":"Approved"} or {"status":"Changes requested","note":"Explain the units"} for Post. Cut changes also require positionMs, for example 12340. Follow each upstream note and timestamp validator. Mobile never submits In review or approves a script.

### Listener contract

Applies to: all stories.

Use dependency-injected transport, clock and terminal for tests only. Production uses Node built-ins and browser modules. Read from the fixed API with a ten-second timeout per call. readTarget(target) returns kind, topicId, revisionId, version and either Post text and editorial or Video jobId, scriptStatus and decision. Include canDecide and blockedBy (a textual blocker or null). Map only these fields, including only status, note and applicable positionMs from recorded outcomes. Preserve decided views as read-only. Map absent editorial to {"status":"Draft"} for Post and scriptStatus Draft for Video. Use the upstream status string for other script states. Treat empty history or a valid different head for the same topic and kind as 409. Malformed identities or mismatched cut review identities are 503. Evidence warnings outrank recorded status. For cuts preserve V18 blocker priority archived, superseded, evidence, script, inputs, artifacts. Require canDecide exactly when unblocked and undecided and canExport exactly when unblocked and approved. Reject contradictory reads with 503, including an unblocked review alongside flagged history or a script lacking approval. submitDecision(target, body) returns the same projection after upstream acknowledgement. Preserve the verified version and script status from the pinned read for a cut. The upstream write is authoritative.

Use 128 random bits each for the base64url pairing code, cookie and launch ID. Print the code once directly to the controlling terminal. Refuse redirected secret output. Wrong codes, replay and attempts after five wrong codes return 401 without a cookie. Lock pairing until restart on the fifth failure. POST /pair accepts only {"code":"0123456789abcdefghijkg"} with the issued value and returns 204. GET /session and successful decision POST return 200 JSON with launch, expiresAt (UTC ISO string) and target (the projection). Wrap writes in a single in-flight guard. Only uncertain writes and upstream decision conflicts lock writes until a fresh successful session read. Local stale-launch and contention responses do not alter this lock. Apply guards in order of host and origin, exact route and method, private authentication, launch match, content type, byte cap, JSON shape, then atomic admission. Recheck expiry at dispatch. Reject unauthorized or expired access with 401, host or origin failures with 403, invalid payloads with 400, bodies over 16 KiB with 413 and unsupported media type with 415. Unknown paths or methods return 404. Wrong launch returns 409. Preserve upstream 400, 404 and 409. Other upstream errors become 503. Never relay raw errors.

Use a dedicated origin. Set Cache-Control no-store on every response, same-origin resource policy, nosniff, no-referrer and a self-only content policy with framing, base and object disabled. Reject foreign Origin when present and cross-site browser fetch metadata. Use a single __Host-veyra-review cookie with lifetime bounded by the fixed deadline. No generic proxy. Serve pairing markup with generic instructions in US-003. US-005 replaces that shell at GET / and adds two fixed assets /phone.mjs and /phone.css. Keep the pairing contract intact.

### Decision validation (US-002, US-005)

Count Unicode code points before trimming Post notes and after trimming cut notes. Require 1 to 500, nonblank after trimming, valid Unicode and no NUL. Trim before submission. Require a cut feedback position from 0 through 2147483647 inclusive. Leave cue-end validation to the API. Floor playback seconds multiplied by 1000. Confirm status and normalized payload against the returned projection.

### Verification

Applies to: all stories.

Use node:test with synthetic API responses. Exercise HTTP with injected ephemeral loopback ports in tests. Verify production binding via a listen spy without reserving port 8090. Drive browser tests with Playwright and an isolated HTTPS origin via interception or local test TLS. Keep the same request checks enabled. Test expiry by advancing an injected clock. Keep existing studio, worker isolation and export checks passing. No provider, tunnel or real credentials needed.

## Out of Scope

- Leave tunnel provisioning, DNS, TLS termination and network access policy to the operator.
- Exclude public links, accounts, invitations and multi-reviewer coordination.
- Keep editing, script submission, generation, export and publishing off the phone review surface.
- Preserve existing API decision rules and storage schemas.
- Defer backup and restore to V20.

## Stories

1. **US-001: Read one saved review target** — `Workdir: apps/web`. No dependencies.
2. **US-002: Submit one exact decision** — `Workdir: apps/web`. Depends on US-001.
3. **US-003: Pair a phone with the private listener** — `Workdir: apps/web`. Depends on US-002.
4. **US-004: Serve pinned playback and captions** — `Workdir: apps/web`. Depends on US-003.
5. **US-005: Review and decide on a phone** — `Workdir: apps/web`. Depends on US-004.
6. **US-006: Offer launch controls in the studio** — `Workdir: apps/web`. Depends on US-005.

### Context Files

**US-001**

- `packages/contracts/src/index.ts`
- `apps/web/app/outputs.tsx`
- `apps/web/app/video-preview.tsx`

**US-002**

- `packages/contracts/src/index.ts`
- `apps/api/src/modules/topics/preview.controller.ts`

**US-003**

- `apps/web/package.json`
- `apps/web/next.config.mjs`

**US-004**

- `apps/api/src/modules/topics/preview.controller.ts`
- `apps/api/src/modules/topics/byte-range.ts`

**US-005**

- `apps/web/test/studio-browser.test.mjs`
- `docs/ui/README.md`

**US-006**

- `apps/web/app/outputs.tsx`
- `apps/web/app/video-preview.tsx`
- `apps/web/test/cut-review.test.mjs`

### Creates

**US-001**

- `apps/web/review/target.mjs`
- `apps/web/test/review-target.test.mjs`

**US-002**

- `apps/web/review/decision.mjs`
- `apps/web/test/review-decision.test.mjs`

**US-003**

- `apps/web/review/cli.mjs`
- `apps/web/review/server.mjs`
- `apps/web/test/review-server.test.mjs`

**US-004**

- `apps/web/review/playback.mjs`
- `apps/web/test/review-playback.test.mjs`

**US-005**

- `apps/web/review/phone.mjs`
- `apps/web/review/phone.css`
- `apps/web/review/phone.html`
- `apps/web/test/review-phone.test.mjs`

**US-006**

- `apps/web/app/review-launch.tsx`
- `apps/web/test/review-launch.test.mjs`

### Modifies

None. Existing assertions remain binding. Test the separate listener and launch controls in new suites.

### Seams

Read prior story modules under apps/web/review as they land. US-002 uses target.mjs. US-003 wires target.mjs and decision.mjs from cli.mjs and server.mjs. US-004 extends server.mjs with playback.mjs. US-005 connects the phone assets to server.mjs. US-006 targets cli.mjs. US-003 calls the US-001 reader and US-002 writer behind a single immutable target. US-004 adds two media paths behind the same guards. US-005 consumes that listener through the paired browser. US-006 generates arguments accepted by the US-003 launcher.

## Acceptance Criteria

### US-001: Read one saved review target

- [integration] `readTarget` requests only the pinned Post revisions URL and returns the saved head text, version, IDs and In review state with canDecide true.
- [integration] **`readTarget`** — A Post with absent editorial maps to Draft. A Draft, Approved or Changes requested Post is read-only and retains its exact recorded status and any note.
- [integration] **`readTarget`** — A flagged Post shows an evidence blocker even when already approved.
- [integration] **`readTarget`** — A matching archived Post in review remains actionable under V07.
- [integration] **`readTarget`** — Empty history or a valid different head for the same topic and kind returns 409 without returning replacement copy or older rows.
- [integration] For Video, `readTarget` requests the matching Video history and exact job review and returns the version, job ID, Approved script and actionable undecided cut.
- [integration] **`readTarget`** — Missing Video editorial projects scriptStatus Draft. Each V18 blocker disables actions and keeps any recorded decision visible.
- [integration] **`readTarget`** — An unblocked decided cut returns its status and applicable feedback fields with canDecide false.
- [integration] **`readTarget`** — A projection from fixtures carrying unrelated history, script copy, choices and extra private keys exposes only the documented phone fields.
- [integration] **`readTarget`** — Malformed IDs, mismatched topic or kind, wrong cut review revision or job, invalid version or malformed text fails closed with 503.
- [integration] **`readTarget`** — A nonzero ret, unknown blocker, malformed decision or contradictory eligibility flags returns 503.
- [integration] **`readTarget`** — An unblocked cut alongside a flagged head or unapproved script returns 503. Retain an earlier archived or superseded blocker when evidence is flagged.
- [integration] **`readTarget`** — Upstream 404 and 409 retain their status without leaking the upstream body.
- [integration] **`readTarget`** — A redirect, invalid JSON, network failure or ten-second timeout yields sanitized 503 without following or retrying.

### US-002: Submit one exact decision

- [integration] `submitDecision` posts only revisionId and Approved to the pinned Post decisions route and returns the confirmed read-only head.
- [integration] **`submitDecision`** — Post feedback forwards the trimmed note on the pinned revision and verifies the matching 201 editorial outcome.
- [integration] **`submitDecision`** — Post feedback accepts exactly 500 raw Unicode code points including astral characters and rejects 501 even with surrounding spaces.
- [integration] **`submitDecision`** — Cut approval posts only Approved to the pinned job review URL and verifies the returned job and decision.
- [integration] **`submitDecision`** — Cut feedback forwards trimmed text of 1 through 500 code points and the exact integer position including zero or 2147483647.
- [integration] **`submitDecision`** — Cut feedback rejects missing, fractional, negative, string or larger positions and overlong trimmed notes before transport.
- [integration] **`submitDecision`** — Both kinds refuse blank, NUL-bearing or ill-formed notes before transport.
- [integration] **`submitDecision`** — Arrays, In review, extra keys, caller IDs, approval with notes and Post timestamps produce 400 with zero upstream writes.
- [integration] **`submitDecision`** — A successful cut response retains the verified version and script status and exposes only the projected result.
- [integration] **`submitDecision`** — Wrong identities, status, note, timestamp or inconsistent flags in a 201 response produce sanitized 503.
- [integration] **`submitDecision`** — An unexpected success code or nonzero result fails acknowledgement.
- [integration] **`submitDecision`** — Upstream 400 including past-end feedback, 404 and 409 return sanitized matching failures.
- [integration] **`submitDecision`** — A redirect, disconnect after send or timeout produces 503 with exactly one attempt.

### US-003: Pair a phone with the private listener

- [integration] **`cli.mjs`** — Through the review script, valid Post and cut launches call readTarget once with the selected IDs before a listen spy observes 127.0.0.1:8090. Test-only port injection permits ephemeral binds.
- [integration] **`cli.mjs`** — Missing or malformed HTTPS origin, extra URL parts, invalid UUIDs, incompatible switches or extra arguments exit 2 without binding.
- [integration] **`cli.mjs`** — A missing terminal, ineligible target, failed read or address conflict exits 1 with sanitized stderr and no code disclosure.
- [integration] **`cli.mjs`** — Success prints the origin and fixed expiry to stdout and a fresh 128-bit pairing code only once on the controlling terminal, absent from logs and URLs.
- [integration] **`server.mjs`** — GET / before pairing serves a generic page without target data. All replies including errors carry the specified privacy headers and grant no cross-origin access.
- [integration] **`server.mjs`** — Wrong Host, foreign Origin, cross-site metadata or missing write Origin yields 403 before any upstream action despite forwarded headers.
- [integration] **`server.mjs`** — Reject writes before dispatch in order of media type (415), size over 16 KiB even if malformed (413), then invalid JSON (400).
- [integration] **`server.mjs`** — Five wrong codes close pairing until restart. Wrong, locked and replay attempts return 401 without setting a cookie. Concurrent correct POST /pair requests produce one 204 with the specified independent cookie and refuse replay.
- [integration] **`server.mjs`** — Absent, wrong, duplicate or prior-launch cookies return 401 on private routes without upstream requests.
- [integration] **`server.mjs`** — Paired GET /session calls readTarget with the original IDs and returns only the documented envelope with stable launch and deadline.
- [integration] **`server.mjs`** — A matching decision POST invokes submitDecision once with the pinned target and supplied body, returning the confirmed envelope. Concurrent submissions receive 409 without changing the recovery lock.
- [integration] **`server.mjs`** — A stale launch ID yields 409 without locking or dispatch even with a new valid cookie. Unknown verbs, queries, encoded aliases and studio or worker routes return 404.
- [integration] **`server.mjs`** — After an upstream decision conflict or uncertain write, further submissions fail until a successful session read begun after the failure. A late earlier read cannot unlock writes.
- [integration] **`cli.mjs`** — At 30 minutes or interrupt, the process closes sockets and exits 0. No request at or after expiry dispatches even if the timer is delayed.
- [integration] **`server.mjs`** — On launch and restart a forwarding spy verifies independent Node crypto.randomBytes(16) draws for the code, cookie and launch ID with canonical base64url encoding. No secrets appear in failure output or upstream headers.

### US-004: Serve pinned playback and captions

- [integration] **`playback.mjs`** — Authenticated GET /session/{launch}/video reaches the playback handler with exactly the pinned cut and returns its complete MP4 with 200.
- [integration] **`playback.mjs`** — The captions route returns only the matching 200 text/vtt bytes with UTF-8 metadata.
- [integration] **`playback.mjs`** — A single valid bounded, open or suffix Range reaches the exact video endpoint and returns matching 206 body, Accept-Ranges, Content-Length and Content-Range.
- [integration] **`playback.mjs`** — An unsatisfiable video range preserves 416 and bytes */length without forwarding the API error body.
- [integration] **`playback.mjs`** — Malformed or multiple ranges and caption Range headers are omitted upstream and yield whole responses.
- [integration] **`playback.mjs`** — Requests for a Post session, wrong launch or unpaired browser never fetch media.
- [integration] **`playback.mjs`** — Invalid Host, cross-site requests, expired sessions and alternate paths cannot reach playback.
- [integration] **`playback.mjs`** — A playback request forwards no cookies, authorization, forwarding headers or extra client headers to the fixed API.
- [integration] **`playback.mjs`** — Redirects, unexpected types and inconsistent range metadata fail before response bytes with sanitized 503.
- [integration] **`playback.mjs`** — A missing artifact returns sanitized 404. No alternative cut is fetched.
- [integration] **`playback.mjs`** — Client disconnect or listener shutdown cancels upstream reads and closes live streams.
- [integration] **`playback.mjs`** — A midstream upstream failure terminates playback without appending error text or replaying a request.

### US-005: Review and decide on a phone

- [integration] **`phone.mjs`** — Opening / in a fresh browser shows only pairing. Submitting the code posts JSON once to /pair and loads /session after 204 without persisting the code.
- [integration] **`phone.mjs`** — A 401 from pairing leaves a generic retry state without exposing target data.
- [integration] **`phone.mjs`** — At 390, 768 and 1440 px long IDs and multiline Post text fit without horizontal scrolling. Markup in text and feedback renders literally.
- [integration] **`phone.mjs`** — Keyboard traversal exposes visible focus and named touch controls. Revision, script, cut and blocker states use text.
- [integration] **`phone.mjs`** — The Video view requests the pinned launch video and captions and presents inline 9:16 playback before decisions with seek, mute, captions and autoplay off. For a first cue ID of `veyra-burned-1`, hide the WebVTT layer and label captions as embedded.
- [integration] **`phone.mjs`** — Video actions stay disabled until media is loaded and on playback failure or blocked review.
- [integration] **`phone.mjs`** — Opening feedback at 12.340 seconds pauses playback and freezes 00:12.340. Recapture updates the displayed and submitted milliseconds.
- [integration] **`phone.mjs`** — Both formats show a target-specific confirmation. Cancel sends nothing and double confirmation sends only one matching launch decision.
- [integration] **`phone.mjs`** — Change requests enforce the applicable note rules and send a timestamp only for cuts. Approval sends only status.
- [integration] **`phone.mjs`** — Matching acknowledgement displays the final read-only state and saved cut feedback seeks to the recorded position.
- [integration] **`phone.mjs`** — Conflict, offline failure, uncertain result or mismatched acknowledgement disables submission until explicit successful same-target Reload without automatic replay.
- [integration] **`phone.mjs`** — Failed reload retains only same-target unsent feedback. A different launch or target clears feedback and refuses to adopt replacement work.
- [integration] **`phone.mjs`** — A stale response after reload cannot restore eligibility or overwrite the current decision.
- [integration] **`phone.mjs`** — After pairing, observed 401 or the session deadline clears private text, feedback and media sources and stops playback, including on page restoration.
- [integration] **`phone.mjs`** — Time spent offline beyond expiry prevents further decisions even if playback was buffered.

### US-006: Offer launch controls in the studio

- [integration] **`review-launch.tsx`** — Opening the saved eligible Post history row invokes the launch control with confirmed topic and revision IDs and shows the saved version.
- [integration] **`review-launch.tsx`** — Copy from a dirty Post editor generates only the --post command accepted by the launcher and preserves unsaved text.
- [integration] **`review-launch.tsx`** — Draft, flagged, decided or unconfirmed Post heads provide no actionable command.
- [integration] **`review-launch.tsx`** — An eligible archived Post follows the same launch rules as V07.
- [integration] **`review-launch.tsx`** — Opening VideoPreview with an actionable lastReady review supplies the control with the matching topic, revision and job IDs and displays version and full job ID.
- [integration] **`review-launch.tsx`** — Copy with a newer pending render generates the accepted --cut command for the displayed lastReady job.
- [integration] **`review-launch.tsx`** — An unresolved, blocked, decided or mismatched cut review has no actionable command.
- [integration] **`review-launch.tsx`** — Changing topic, revision or displayed cut clears stale controls even when an older response arrives late.
- [integration] **`review-launch.tsx`** — Malformed IDs never reach the clipboard or visible command.
- [integration] **`review-launch.tsx`** — Copy performs no network request, decision or automatic launch and excludes secrets, origin and content.
- [integration] **`review-launch.tsx`** — Clipboard denial leaves a selectable command and accessible feedback with the apps/web working directory and private origin setup.
- [integration] **`review-launch.tsx`** — Studio instructions identify only the review port for the private tunnel, explain terminal pairing and stopping, and direct the creator to refresh after a phone decision.
- [integration] **`review-launch.tsx`** — Existing Post downloads and cut playback and exports still work independently without a review process.
