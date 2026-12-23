# V10 assisted discovery and research — PRD fidelity

**Phases run** — 1 of 9 (--phase 9: phases 1-8 skipped by request)

## Summary

Phase 9 passed. Nax 0.96.16 generated the [PRD](prd.json) using native-codex-ds on feat/assisted-research from e2ff501. All 80 [spec criteria](../../../docs/specs/SPEC-010-assisted-research.md) match verbatim in the original story and position. No missing or extra criteria, blockers or unresolved major findings. All six stories remain pending.

## Delivery checks

| Story | Spec | PRD | Reads | Creates | Depends on | Workspace |
|---|---:|---:|---:|---:|---|---|
| US-001 | 7 | 7 | 2 | 1 | None | packages/contracts |
| US-002 | 13 | 13 | 3 | 2 | US-001 | apps/api |
| US-003 | 15 | 15 | 5 | 2 | US-002 | apps/api |
| US-004 | 15 | 15 | 5 | 2 | US-003 | apps/web |
| US-005 | 15 | 15 | 5 | 1 | US-004 | apps/web |
| US-006 | 15 | 15 | 5 | 1 | US-005 | apps/web |

All six workspace assignments and dependency sets agree. Each story has at most 15 criteria, five context files and no description list bullets. All 24 declared reads and eight creates retain their roles. The three lint warnings cover US-002’s parser consumed in US-003 and US-004’s panel consumed in US-005 and US-006. All three reads follow the producer in the dependency chain.

Two additional file references are accepted. US-003 creates apps/api/src/modules/ai/ai-suggestions-failed.filter.ts for the specified generic 503 response following V09’s filter pattern. US-004 reads the existing docs/ui/studio.js referenced in Design. No story references globals.css. No existing-test authorizations, cleanup story or review-only checks are required. All 11 exclusions survive verbatim including the three story-specific prefixes.

## Behavioral checks

Reviewed all six descriptions and interface blocks against their criteria. AiSuggestionInput and AiSuggestions retain the five request fields and ordered items. parseSuggestions accepts kind and completion text. POST /ai/suggest passes unchanged stopped text to that parser. Model selection and complete arguments agree with the existing SDK boundary. SuggestionPanel carries kind, disabled and onApply(text) through the web stories. No new invocation criteria or changed signatures were introduced.

US-002 and US-006 retain Unicode and NUL checks. US-003 and US-004 agree on local preview and independent server reconstruction. US-005 preserves edits and requires a new preview on retry. US-006 guards busy and populated fields, invalidates stale mode and source selections and preserves explicit saves with open claims. The US-001 compiler fixture note survives. These checks concern the plan. Implementation and runtime testing remain pending.

## Criterion mapping

Each entry reproduces the identical criterion from both artifacts.

- US-001 AC 1 → US-001 AC 1 · [unit] An AiSuggestionInput fixture from the barrel accepts {provider:"alpha",modelId:"one",kind:"topic",query:"Photography",prompt:"Suggest topic ideas as a JSON array of strings. Input: Photography"}.
- US-001 AC 2 → US-001 AC 2 · [unit] Assigning source and claim as kind alternatives in AiSuggestionInput succeeds.
- US-001 AC 3 → US-001 AC 3 · [unit] Assigning kind "post" to AiSuggestionInput fails type checking.
- US-001 AC 4 → US-001 AC 4 · [unit] Omitting any of provider, modelId, kind, query or prompt from AiSuggestionInput fails type checking.
- US-001 AC 5 → US-001 AC 5 · [unit] Non-string provider, modelId, query or prompt values fail AiSuggestionInput type checking.
- US-001 AC 6 → US-001 AC 6 · [unit] A Result<AiSuggestions> fixture accepts {ret:0,data:{items:["Camera"]}}.
- US-001 AC 7 → US-001 AC 7 · [unit] AiSuggestions rejects a fixture with a numeric items member at type check time.
- US-002 AC 1 → US-002 AC 1 · [unit] Calling parseSuggestions("topic", '[" B ","A","B"]') returns {items:["B","A","B"]}.
- US-002 AC 2 → US-002 AC 2 · [unit] Calling parseSuggestions for any supported kind with one valid JSON string in an array returns that single trimmed item in items.
- US-002 AC 3 → US-002 AC 3 · [unit] parseSuggestions returns null for non-string completion text, malformed JSON, fenced JSON or trailing commentary.
- US-002 AC 4 → US-002 AC 4 · [unit] parseSuggestions returns null for JSON primitives, null or object roots.
- US-002 AC 5 → US-002 AC 5 · [unit] parseSuggestions returns null for arrays of zero or four items.
- US-002 AC 6 → US-002 AC 6 · [unit] parseSuggestions returns null for a valid sibling beside a number, boolean, null, array or object.
- US-002 AC 7 → US-002 AC 7 · [unit] parseSuggestions returns null for a valid sibling beside an empty or whitespace-only string.
- US-002 AC 8 → US-002 AC 8 · [unit] parseSuggestions rejects the whole list for a string with NUL or an unpaired surrogate.
- US-002 AC 9 → US-002 AC 9 · [unit] parseSuggestions returns null for embedded CR or LF remaining after trimming an item.
- US-002 AC 10 → US-002 AC 10 · [unit] parseSuggestions accepts a space-padded topic of 160 supplementary Unicode characters after trimming.
- US-002 AC 11 → US-002 AC 11 · [unit] parseSuggestions rejects the entire topic list when one trimmed item has 161 code points.
- US-002 AC 12 → US-002 AC 12 · [unit] parseSuggestions accepts padded source and claim items of 1000 code points after trimming.
- US-002 AC 13 → US-002 AC 13 · [unit] parseSuggestions rejects the entire source or claim list when one trimmed item has 1001 code points.
- US-003 AC 1 → US-003 AC 1 · [integration] Inject POST /ai/suggest with matching prompt for each kind at query lengths 1 and 1000 code points. A stopped completion '[" A "]' yields HTTP 200.
- US-003 AC 2 → US-003 AC 2 · [integration] The example POST /ai/suggest with stopped completion '[" A "]' returns {ret:0,data:{items:["A"]}} allowing standard envelope metadata.
- US-003 AC 3 → US-003 AC 3 · [integration] POST /ai/suggest returns 400 for non-object JSON, arrays, missing or extra keys, non-string fields, unsupported kind, blank query, 1001 raw query code points or a prompt differing from "Suggest " + kind + " ideas as a JSON array of strings. Input: " + query including original whitespace.
- US-003 AC 4 → US-003 AC 4 · [integration] POST /ai/suggest returns 400 for absent configuration, case mismatch or a provider and modelId combined across different configured pairs.
- US-003 AC 5 → US-003 AC 5 · [integration] A loadSdk spy records zero calls for every rejected POST /ai/suggest input above.
- US-003 AC 6 → US-003 AC 6 · [integration] For the example POST /ai/suggest the fake SDK records model("alpha","one").
- US-003 AC 7 → US-003 AC 7 · [integration] The fake client factory on POST /ai/suggest receives transportRetries zero.
- US-003 AC 8 → US-003 AC 8 · [integration] For a permitted POST /ai/suggest the fake client records one complete call with the resolved model and exactly {messages:[{role:"user",content:input.prompt}]}.
- US-003 AC 9 → US-003 AC 9 · [integration] A parser spy during POST /ai/suggest records parseSuggestions with the requested kind and unchanged stopped completion text.
- US-003 AC 10 → US-003 AC 10 · [integration] POST /ai/suggest maps SDK load, provider setup, model or completion rejection, non-stop finish and null parser result to HTTP 503.
- US-003 AC 11 → US-003 AC 11 · [integration] Each admitted POST /ai/suggest failure returns the public error envelope with ret -503 and message "Suggestions unavailable".
- US-003 AC 12 → US-003 AC 12 · [integration] Advancing a controlled clock to 30000 ms from admission during SDK load, provider setup, model resolution or completion yields the same generic 503 failure.
- US-003 AC 13 → US-003 AC 13 · [integration] Resolving a delayed setup step after the POST /ai/suggest deadline produces zero subsequent complete calls.
- US-003 AC 14 → US-003 AC 14 · [integration] Captured application logs for successful and failed POST /ai/suggest omit synthetic query, output, credentials and provider error markers.
- US-003 AC 15 → US-003 AC 15 · [integration] POST /ai/suggest failure responses omit synthetic query, output, credential and provider diagnostic markers.
- US-004 AC 1 → US-004 AC 1 · [integration] Resolving the Next rewrite for /api/ai/suggest targets http://127.0.0.1:8080/ai/suggest.
- US-004 AC 2 → US-004 AC 2 · [integration] Opening Explore ideas in New topic triggers GET /api/ai/options once through the intercepted browser route.
- US-004 AC 3 → US-004 AC 3 · [integration] A successful AiOptions response offers only configured provider and model pairs.
- US-004 AC 4 → US-004 AC 4 · [integration] Explore ideas starts without a selection even with a single configured pair.
- US-004 AC 5 → US-004 AC 5 · [integration] Empty pairs, malformed options, nonzero ret, HTTP and network failures from /api/ai/options make assistance unavailable.
- US-004 AC 6 → US-004 AC 6 · [integration] New topic still accepts a manual title after options fail.
- US-004 AC 7 → US-004 AC 7 · [integration] Preview stays disabled without an explicit pair or for blank or over-1000-code-point query before trimming.
- US-004 AC 8 → US-004 AC 8 · [integration] Preview identifies the selected alpha/one pair.
- US-004 AC 9 → US-004 AC 9 · [integration] Preview at one and 1000 query code points shows exactly "Suggest topic ideas as a JSON array of strings. Input: " followed by the unchanged query.
- US-004 AC 10 → US-004 AC 10 · [integration] The New topic preview warns of possible provider charges before confirmation.
- US-004 AC 11 → US-004 AC 11 · [integration] Changing the selected pair or query is unavailable while Explore ideas Preview is locked.
- US-004 AC 12 → US-004 AC 12 · [integration] Cancelling Preview returns to editable inputs with the same pair and query.
- US-004 AC 13 → US-004 AC 13 · [integration] Opening, previewing and cancelling Explore ideas produces no browser POST even with a valid manual title.
- US-004 AC 14 → US-004 AC 14 · [integration] Reopening New topic after dismissal during a delayed options read ignores the previous session's late options.
- US-004 AC 15 → US-004 AC 15 · [integration] At 390 px viewport width every interactive Explore ideas control through preview is at least 44 px tall.
- US-005 AC 1 → US-005 AC 1 · [integration] A browser Send from the confirmed Photography preview reaches the intercepted POST /api/ai/suggest with exactly {provider:"alpha",modelId:"one",kind:"topic",query:"Photography",prompt:"Suggest topic ideas as a JSON array of strings. Input: Photography"}.
- US-005 AC 2 → US-005 AC 2 · [integration] Repeating Send synchronously and while pending produces no additional /api/ai/suggest request.
- US-005 AC 3 → US-005 AC 3 · [integration] New topic renders the returned list in order under an Unverified heading.
- US-005 AC 4 → US-005 AC 4 · [integration] HTML-looking New topic items render as inert text.
- US-005 AC 5 → US-005 AC 5 · [integration] Choosing a New topic item opens an editable review value initialized to its text.
- US-005 AC 6 → US-005 AC 6 · [integration] Use idea applies the edited review value to an empty Title only when NUL-free, well-formed Unicode, single-line, nonblank and at most 160 code points.
- US-005 AC 7 → US-005 AC 7 · [integration] Use idea or Discard leaves a populated Title unchanged even if typed while Send was pending.
- US-005 AC 8 → US-005 AC 8 · [integration] Preview, Send, Discard and Use idea cause zero /api/topics mutations.
- US-005 AC 9 → US-005 AC 9 · [integration] Explicit creation after editing an applied title triggers one POST /api/topics with {title:"Final",format:"Both",style:"Color"} for those selections.
- US-005 AC 10 → US-005 AC 10 · [integration] Network error, non-2xx status, invalid JSON, nonzero ret or malformed items including one invalid sibling show "Suggestions unavailable".
- US-005 AC 11 → US-005 AC 11 · [integration] Each such failure leaves zero usable items in New topic.
- US-005 AC 12 → US-005 AC 12 · [integration] Failed Send to /api/ai/suggest retains the query.
- US-005 AC 13 → US-005 AC 13 · [integration] Failed Send preserves manual New topic edits.
- US-005 AC 14 → US-005 AC 14 · [integration] After failure a new Send is unavailable until a fresh Preview.
- US-005 AC 15 → US-005 AC 15 · [integration] Dismissing the panel or closing New topic before settlement prevents a late success or failure appearing in a reopened session.
- US-006 AC 1 → US-006 AC 1 · [integration] Navigating from Studio into Research and opening assistance with a saved source reaches a SuggestionPanel spy with kind "source" for Manual citation and "claim" for New claim.
- US-006 AC 2 → US-006 AC 2 · [integration] Research Preview identifies the selected provider and model pair.
- US-006 AC 3 → US-006 AC 3 · [integration] Research Preview for each kind shows exactly "Suggest " + kind + " ideas as a JSON array of strings. Input: " + query.
- US-006 AC 4 → US-006 AC 4 · [integration] Research Send for each kind reaches the intercepted POST /api/ai/suggest with exactly {provider:"alpha",modelId:"one",kind,query:"Lens",prompt:"Suggest " + kind + " ideas as a JSON array of strings. Input: Lens"} even with saved evidence.
- US-006 AC 5 → US-006 AC 5 · [integration] Applying an edited source lead fills the empty Citation field under Manual citation as inert text even for a URL-looking value.
- US-006 AC 6 → US-006 AC 6 · [integration] Explicit Add source after applying and editing triggers POST /api/topics/{id}/sources with {kind:"citation",value:"Final citation"} for that value.
- US-006 AC 7 → US-006 AC 7 · [integration] Research claim assistance is unavailable without a saved source.
- US-006 AC 8 → US-006 AC 8 · [integration] Applying an edited claim fills only the empty Claim text for the originally selected saved source.
- US-006 AC 9 → US-006 AC 9 · [integration] Explicit Add claim after editing triggers POST /api/topics/{id}/claims with exactly {sourceId:selectedId,text:"Final claim"} for that value.
- US-006 AC 10 → US-006 AC 10 · [integration] A saved generated claim returned with status "open" appears in the Open group.
- US-006 AC 11 → US-006 AC 11 · [integration] Research preview, send, discard and apply produce no topic, source, claim or status mutation requests.
- US-006 AC 12 → US-006 AC 12 · [integration] Research Apply stays disabled whenever the destination is populated or ResearchPanel is busy.
- US-006 AC 13 → US-006 AC 13 · [integration] Research Apply rejects NUL, unpaired surrogates, blank, multiline or over-1000-code-point edited citation or claim values.
- US-006 AC 14 → US-006 AC 14 · [integration] Switching topic or changing the selected claim source invalidates ready and pending claim suggestions even after switching back.
- US-006 AC 15 → US-006 AC 15 · [integration] Leaving Research or switching Manual citation to URL invalidates ready and pending citation suggestions even after returning.
