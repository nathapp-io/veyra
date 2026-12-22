# V02 topic management · PRD fidelity review

**Reviewed against** — Veyra at `052d6f3` with the local [SPEC-002](../../../docs/specs/SPEC-002-topic-management.md) and [PRD](prd.json)
**Date** — 2026-12-21
**Phases run** — 1 of 9 (--phase 9: phases 1-8 skipped by request)
**Verdict** — Phase 9 passed. Execution precheck requires a clean worktree.

## Summary

Phase 9 examined 62 spec criteria against 65 generated criteria, then rechecked 63 final criteria. All 62 map to the same story and ordinal. Two sizing majors were corrected. Zero blockers or majors remain. Two minor differences are recorded below. Five dependency sets, five edges, 31 declared file roles, one additional read, 11 exclusions and seven forward references were checked. Profile `native-codex-ds`. No implementation was started.

| Story | Effective workdir | Dependencies | Spec | Generated | Final | Reads | Creates |
|---|---|---|---:|---:|---:|---:|---:|
| US-001 | `apps/api` | None | 14 | 14 | 14 | 5 | 3 |
| US-002 | `apps/api` | US-001 | 15 | 16 | 15 | 5 | 2 |
| US-003 | `.` | None | 4 | 5 | 5 | 5 | 0 |
| US-004 | `apps/web` | US-002, US-003 | 15 | 16 | 15 | 5 | 1 |
| US-005 | `apps/web` | US-002, US-004 | 14 | 14 | 14 | 5 | 1 |

## Findings and disposition

- **Resolved major · US-002.16** exceeded the 15-criterion ceiling. Removed only the extra zero-argument active list check. US-002 still specifies the call, and AC-7 in [topics-http.test.mjs](../../../apps/api/test/db/topics-http.test.mjs) checks it through Fastify.
- **Resolved major · US-004.16** also exceeded the ceiling. Removed only the extra footer check. US-004 retains the literal copy and [studio-footer.test.mjs](../../../apps/web/test/studio-footer.test.mjs) covers both explanations. Verified the two deletions were the only JSON changes after generation.
- **Minor · US-003** defaults to root instead of explicitly recording `.`. Root tooling and CI are the intended scope. Keep the effective root commands.
- **Minor · US-003** adds the existing `bun.lock` as a fifth context file. It supports the required lock refresh.
- **Additional review check · US-003.5** makes Chromium provisioning a prerequisite for the check job's test step. This follows the setup order in US-003. It introduces no product behavior. All four original review checks remain under no-test routing.

## Contracts and scope

All 24 declared reads and seven creates retain their roles. US-004 creates `apps/web/test/studio-browser.test.mjs` before US-005 reads it. The missing-file lint warning is expected. No self-created reads, missing dependencies, additional creations or modified-file authorizations. No terminal cleanup applies. All 11 exclusions match verbatim, including the four story-specific prefixes. No exclusion is inverted or contradicted.

The forward references checked against descriptions and criteria were archived, list(archived?), store patchTopic, service patchTopic, GET /topics?archived=true, PATCH /topics/:id and the /api/topics/:id rewrite. The nullable store return and non-null service success return stay distinct. S1–S4 preserve injected-store arguments, exact browser payloads, Chromium setup and UUID-based selection. Existing Studio creation reaches the collection fetch helper. The old active GET reaches TopicsController.list, TopicsService.list and the injected store's argument-free list. New selector and PATCH paths are implementation targets. No generated call requires a missing pre-existing path.

The raw title length check before trimming, padded 161-character rejection, editing an archived ID, responsive grid dimensions and Newest first order survive in delivery text. No credit was given for analysis-only content. The 16 paraphrases preserve their inputs, ordering, results and mechanisms. No behavior became a source-text check. The PRD retains 58 integration criteria and five tooling review checks.

## Execution boundary

The separate precheck stopped on uncommitted documentation in the checkout. The fidelity verdict does not certify a full execution precheck. Recheck after committing the planning artifacts. No trust or execution changes were made.

## Criterion map

Numbers are one-based within the named story. Exact comparisons ignore markup around identifiers and verification tags.

### US-001 · Persist reversible topic changes

| Spec AC | Requirement | PRD AC | Result |
|---:|---|---:|---|
| 1 | Apply 0001_topics, insert a fixture, then apply 0002_topic_archive in that schema. The original topic's archived value is false. | 1 | Equivalent wording |
| 2 | The migration preserves the existing fixture's original id and seq pair exactly. | 2 | Equivalent wording |
| 3 | In both TOPIC_STORE implementations, patchTopic(A.id, {title:"Sunset"}) returns exactly A with title Sunset, including the original Both format and Color style. | 3 | Exact |
| 4 | For a Post in each store, patchTopic with archived true returns the original public Post object exactly. | 4 | Exact |
| 5 | In each store, list() after archiving A from a newest-first collection [B,A] returns [B]. | 5 | Exact |
| 6 | In each store, list(true) after archiving A then B returns [B,A] in insertion order with the newest insertion first. | 6 | Exact |
| 7 | Applying archived true twice to A in each store leaves list(true) equal to [A]. | 7 | Equivalent wording |
| 8 | Applying archived false twice to archived A in each store returns the active list to [B,A] when B was inserted later. | 8 | Equivalent wording |
| 9 | For either supported change to a missing UUID, patchTopic returns null in each store. | 9 | Exact |
| 10 | Overlapping title and archive changes on A in each store leave list(true) equal to [A with the new title]. | 10 | Equivalent wording |
| 11 | Two successive title changes on A in each store leave the second title in list(). | 11 | Equivalent wording |
| 12 | A forced rollback around patchTopic(A.id, {archived:true}) in the Nathapp transaction manager leaves A active. | 12 | Equivalent wording |
| 13 | A new PostgreSQL application on the same schema reads the retitled A from list(true) after the writing application archives A and closes. | 13 | Equivalent wording |
| 14 | A fresh demo application sees an empty archive after a different demo instance archives A. | 14 | Equivalent wording |

### US-002 · Manage collections through Fastify

| Spec AC | Requirement | PRD AC | Result |
|---:|---|---:|---|
| 1 | With a spy on the injected store, Fastify GET /topics?archived=true calls list once with true (S1). | 1 | Exact |
| 2 | GET /topics?archived=false returns the same active Result envelope as GET /topics in both modes. | 2 | Exact |
| 3 | After archiving A, the JSON response to GET /topics?archived=true equals {"ret":0,"data":[A]} in either storage mode. | 3 | Exact |
| 4 | GET /topics rejects any supplied archived selector except a single literal true or false with HTTP 400, including blank, 1 and repeated selectors. | 4 | Exact |
| 5 | With a store spy, PATCH /topics/5a377351-ae29-4951-8656-570e22935f24 with {"title":"  Sunset  "} calls patchTopic once with A.id and {"title":"Sunset"} (S1). | 5 | Exact |
| 6 | For each boolean target, PATCH /topics/5a377351-ae29-4951-8656-570e22935f24 calls the selected store's patchTopic once with A.id and the exact {"archived":true} or {"archived":false} request (S1). | 6 | Exact |
| 7 | For each valid PATCH example on a freshly created Both topic in either mode, compare the complete result to (200, {"ret":0,"data":expectedTopic}). Use the assigned UUID. The expectedTopic fixture is A with title Sunset for the title case and A unchanged for either boolean. | 7 | Equivalent wording |
| 8 | In both modes PATCH with archived true followed by archived false restores the original public record to GET /topics. | 8 | Equivalent wording |
| 9 | In both modes, archive A via PATCH, then PATCH its ID with {"title":"Sunset"}. GET /topics?archived=true returns the single archived record A with title Sunset. | 9 | Equivalent wording |
| 10 | For each malformed request fixture, Fastify returns HTTP 400. Fixtures cover PATCH /topics/bad-id with {"archived":true} and PATCH to a valid ID with empty or non-object body, mixed fields, any unknown field, non-boolean archived or non-string title. | 10 | Equivalent wording |
| 11 | PATCH for an existing topic returns HTTP 400 for each invalid raw title, including empty, whitespace-only, NUL-bearing, unpaired surrogate and 161 characters made of 159 letters surrounded by two spaces. | 11 | Exact |
| 12 | In each invalid request fixture, a spy on the relevant store method records zero calls (patchTopic for PATCH or list for an invalid archived selector). | 12 | Exact |
| 13 | PATCH of either change to an unknown valid UUID returns HTTP 404. | 13 | Exact |
| 14 | For either list(true) or patchTopic rejecting with a synthetic connection detail, the complete Fastify response tuple equals (503, {"ret":-503,"message":"Topic database unavailable"}). | 14 | Exact |
| 15 | An EventEmitter2 listener registered after creation observes zero topic.created events across title edit, archive and restore. | 15 | Exact |

### US-003 · Prepare browser verification

| Spec AC | Requirement | PRD AC | Result |
|---:|---|---:|---|
| 1 | The root package.json devDependencies declares playwright as shared browser tooling. | 1 | Exact |
| 2 | The root workspace entry in bun.lock records the matching playwright dependency for frozen installs. | 2 | Exact |
| 3 | The check job in .github/workflows/ci.yml provisions Chromium and its Linux dependencies from the installed Playwright version before web tests. | 3 | Exact |
| 4 | The local setup section of README.md describes installing Chromium and building the web app before running its workspace tests directly. | 4 | Exact |

### US-004 · Browse and create in the studio

| Spec AC | Requirement | PRD AC | Result |
|---:|---|---:|---|
| 1 | Opening / in Chromium with an intercepted GET /api/topics yields the server-ordered sequence of active topic IDs in the default grid (S2). | 1 | Exact |
| 2 | For six topics, measure the first grid row in Chromium. Its card count is three at 1440 px and one at 390 px. | 2 | Equivalent wording |
| 3 | At 390 px with a 160-character title in Topics, the page scroll width stays within the viewport. | 3 | Exact |
| 4 | Selecting List view for six topics at 1440 px yields six distinct row positions. | 4 | Exact |
| 5 | For each format filter, compare the visible ID sequence against this table for the same Post P, Video V and Both A fixture in server order. All topics → [P,V,A], Post → [P,A], Video → [V,A], Both → [A]. | 5 | Equivalent wording |
| 6 | Searching for "  SUN.  " under Post returns only Post and Both titles with the literal substring "sun." regardless of case. | 6 | Exact |
| 7 | For each sort selection compare the ordered titles of the filtered matches against the expected sequence. Newest first → [Zulu, Alpha, Delta], Oldest first → [Delta, Alpha, Zulu], Title A–Z → [Alpha, Delta, Zulu]. | 7 | Equivalent wording |
| 8 | Clicking Archive from the visible desktop rail at 1440 px or the opened studio drawer at 390 px records one GET /api/topics?archived=true on the browser network spy (S2). | 8 | Exact |
| 9 | In Archive, the visible count equals the intersection of archived rows, the search term and the selected format. | 9 | Exact |
| 10 | An older active response delivered after the archive response leaves only the archive rows visible. | 10 | Exact |
| 11 | When the active GET /api/topics fails, the collection status region shows the load alert as its sole state. | 11 | Exact |
| 12 | Clicking Retry after a failed archive load renders the recovered archive response. | 12 | Exact |
| 13 | Submitting New topic for a Post titled Shore after choosing a video treatment then switching to Post sends exactly {"title":"Shore","format":"Post"} to POST /api/topics. | 13 | Exact |
| 14 | For a Video or Both submission titled Shore with Documentary selected, the first card in the default grid shows the confirmed summary “Shore · Video · Documentary” or “Shore · Both · Documentary” for the corresponding fixture. | 14 | Exact |
| 15 | A failed POST /api/topics leaves the title Shore available in the creation dialog for another attempt. | 15 | Exact |

### US-005 · Open and manage a topic

| Spec AC | Requirement | PRD AC | Result |
|---:|---|---:|---|
| 1 | In Grid and List fixtures, opening the second of two same-title topics presents its unique “Video · Simple” summary in the detail view (S4). | 1 | Exact |
| 2 | Selecting Rename for A and confirming Sunset sends exactly one PATCH /api/topics/5a377351-ae29-4951-8656-570e22935f24 with {"title":"Sunset"} through the browser network spy (S2). | 2 | Exact |
| 3 | A successful edit replaces only A's visible title with the server-returned title when another topic shares its old title. | 3 | Exact |
| 4 | Cancelling Rename leaves the browser PATCH request count at zero. | 4 | Exact |
| 5 | Confirming Archive topic on A sends exactly one PATCH /api/topics/5a377351-ae29-4951-8656-570e22935f24 with {"archived":true} (S2). | 5 | Exact |
| 6 | After successfully archiving A from [A,B] with identical titles, the visible active ID sequence equals [B]. | 6 | Exact |
| 7 | Confirming Restore topic on archived A sends exactly one PATCH /api/topics/5a377351-ae29-4951-8656-570e22935f24 with {"archived":false} (S2). | 7 | Exact |
| 8 | After restoring retitled A and reloading Topics, the active collection equals [B,A with title Sunset] for a later-inserted B. | 8 | Exact |
| 9 | Re-triggering the same confirmation while a title or membership request is pending leaves the PATCH count at one. | 9 | Exact |
| 10 | A failed PATCH from Rename, Archive topic or Restore topic preserves the last confirmed collection for a network failure, HTTP 400, 404 or 503. | 10 | Exact |
| 11 | Each failed PATCH presents a recovery alert offering Reload. | 11 | Exact |
| 12 | Clicking Reload in the recovery alert requests the current collection again. | 12 | Exact |
| 13 | With an upstream HTTP spy at the loopback API, PATCH /api/topics/5a377351-ae29-4951-8656-570e22935f24 through Next forwards the corresponding PATCH /topics/5a377351-ae29-4951-8656-570e22935f24 with {"archived":true} unchanged. | 13 | Exact |
| 14 | With the upstream HTTP spy, opening Archive through the built Next app delivers GET /topics?archived=true to the API. | 14 | Exact |

## Reviewed file fingerprints

- `SPEC-002-topic-management.md` SHA-256 `51760032b3d9b79c81e4f83ed9ecb17cc2f85f8d8e46ad684a82d4ad6b3633b9`
- `prd.json` SHA-256 `9bc40f30c0610b7666bb3667dc02c12fa8a0ef0ea41a09f29fb84d3a5ce19c25`
