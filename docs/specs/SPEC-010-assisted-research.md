# SPEC: V10 Assisted discovery and research

## Summary

Preview a request to a configured model and review its suggested topics, sources or claims before choosing what to save. Every saved generated claim starts unverified.

## Motivation

Creators currently enter each idea and research lead manually. The V09 connection check establishes access but offers no way to explore leads while retaining editorial control.

## Design

### Approach

Offer one optional assistant in New topic and contextual actions in Research. Each invocation targets one of topic, source (manual citation) or claim. Show generated leads as unverified text. Use a dedicated editable review field. Applying a suggestion fills an empty destination only. The existing form still requires explicit save. Bind claims to the selected saved source locally.

POST /ai/suggest accepts JSON such as {"provider":"alpha","modelId":"one","kind":"topic","query":"Photography","prompt":"Suggest topic ideas as a JSON array of strings. Input: Photography"}. Build the preview locally in the browser. On Send the server independently reconstructs the prompt and checks exact equality. Both concatenate "Suggest ", the kind, " ideas as a JSON array of strings. Input: " and the unchanged query. Only that prompt goes to the selected model. The response is {"ret":0,"data":{"items":["Compare two cameras"]}} with optional standard envelope metadata. The browser uses /api prefixes.

Treat strings as Unicode code points for limits. Query length is 1–1000 before trimming with nonblank content. Parse the entire stopped completion as JSON. Accept one to three strings, each NUL-free, well-formed Unicode, nonblank after trimming, single-line (no CR or LF) and at most 160 points for topic or 1000 for source and claim after trimming. Preserve order and duplicates. Reject the entire list on any invalid member.

### Failure Handling

Reject invalid input before SDK access. Return a generic 503 on admitted failure including a 30 second deadline. Keep manual editing available if options fail. Failed sends preserve edits and require a fresh preview. Dismissal invalidates pending results locally.

### Integration

Read-only references include AiPair, AiOptions, Result<T>, TopicInput, SourceInput and ClaimInput in packages/contracts/src/index.ts. AiService.options(): AiOptions supplies startup pairs. AiService.loadSdk() and scheduleDeadline(milliseconds, onDeadline) illustrate replaceable boundaries. The fixed probe in apps/api/src/modules/ai/ai.service.ts and AiTestFailedFilter illustrate deadline and error handling. The SDK call pattern below is illustrative apart from the observable constraints in the criteria.

```ts
const providers = await sdk.piProviders([input.provider])
const client = sdk.createClient({ providers, protocols: sdk.piProtocols(), transportRetries: 0 })
const model = await client.model(input.provider, input.modelId)
const result = await client.complete(model, { messages: [{ role: "user", content: input.prompt }] })
```

Baselines locate existing code only. Implement the targets.

- Baseline: AiController serves options and test. Target: also expose POST /ai/suggest using AiSuggestionInput and AiSuggestions. An internal parser may be shared within the API package.
- Baseline: Next rewrites options and test. Target: also forward /api/ai/suggest.
- Baseline: Studio in apps/web/app/page.tsx owns draftTitle and create(). Target: offer optional suggestions beside the New topic form using a shared SuggestionPanel with kind, disabled and onApply(text) props. Placing the panel outside submitting forms can avoid accidental submits.
- Baseline: ResearchPanel in apps/web/app/research.tsx owns kind, value, sourceId and text. Target: offer the same panel for citation and claim drafts. A session key including topic, mode and claim source can isolate late responses. Follow docs/ui/studio.js for preview and discard interactions.

## Out of Scope

- Exclude web search, URL fetching and automatic source verification. Treat generated sources as manual citation leads only.
- Defer assisted writing to V11. Exclude publishing, video generation and changes to approval state.
- Exclude persistence of suggestion sessions, new storage and background jobs. Only existing explicit form saves persist data.
- Exclude changes to the fixed V09 test, dependencies and provider configuration.
- Exclude real providers in tests. Use synthetic fixtures with fake SDK and intercepted browser requests.
- Exclude remote deployment, authentication and tenant isolation for this loopback studio. The SDK owns credential storage, validation and expiry.
- Exclude rate limiting, replay protection and cross-client deduplication. Each valid direct request is independent.
- Exclude recall of already transmitted data and guaranteed provider cancellation after timeout.
- US-004 only: Defer sending and editing suggestions to US-005 so preview can be verified separately.
- US-005 only: Exclude cross-tab coordination because pending state belongs to a single panel.
- US-006 only: Exclude cross-client draft locking because unpublished suggestions stay in one panel.

## Stories

1. **US-001: Define suggestion contracts** — `Workdir: packages/contracts`. No dependencies. Extend the type-only barrel. Exercise typed fixtures with bun run type-check.
2. **US-002: Validate model output** — `Workdir: apps/api`. Depends on US-001. Introduce parseSuggestions(kind, text) returning AiSuggestions or null. Test the complete input classes in isolation.
3. **US-003: Request suggestions** — `Workdir: apps/api`. Depends on US-002. Extend AiController and AiService with the confirmed endpoint. Exercise Fastify injection with fake SDK and controlled time. Use AiSuggestionInput and return Result<AiSuggestions>.
4. **US-004: Preview a request** — `Workdir: apps/web`. Depends on US-003. Wire the suggestion rewrite and mount SuggestionPanel in New topic. Build a frozen AiSuggestionInput from explicit selection and user text. Use built Next with intercepted routes.
5. **US-005: Review topic suggestions** — `Workdir: apps/web`. Depends on US-004. Wire the shared panel send, review and apply actions. Exercise delayed Playwright fixtures from New topic.
6. **US-006: Review research leads** — `Workdir: apps/web`. Depends on US-005. Connect SuggestionPanel to ResearchPanel for manual citations and source-bound claims. Exercise both paths through the existing Research screen. For the component spy, a test-only browser bundle of the real Studio with SuggestionPanel intercepted at import is an option. Use built Next for user flows.

### Context Files

**US-001**

- `packages/contracts/src/index.ts`
- `packages/contracts/src/ai-contracts.test.ts`

**US-002**

- `packages/contracts/src/index.ts`
- `apps/api/src/modules/ai/ai.service.ts`
- `apps/api/test/ai-test.test.mjs`

**US-003**

- `packages/contracts/src/index.ts`
- `apps/api/src/modules/ai/suggestions.ts` — created by US-002
- `apps/api/src/modules/ai/ai.service.ts`
- `apps/api/src/modules/ai/ai.controller.ts`
- `apps/api/test/ai-test.test.mjs`

**US-004**

- `packages/contracts/src/index.ts`
- `apps/web/app/page.tsx`
- `apps/web/next.config.mjs`
- `apps/web/test/ai-options.test.mjs`

**US-005**

- `packages/contracts/src/index.ts`
- `apps/web/app/page.tsx`
- `apps/web/app/suggestion-panel.tsx` — created by US-004
- `apps/web/next.config.mjs`
- `apps/web/test/ai-send.test.mjs`

**US-006**

- `packages/contracts/src/index.ts`
- `apps/web/app/suggestion-panel.tsx` — created by US-004
- `apps/web/app/research.tsx`
- `apps/web/test/research-browser.mjs`
- `apps/web/test/ai-send.test.mjs`

### Creates

**US-001**

- `packages/contracts/src/suggestion-contracts.test.ts`

**US-002**

- `apps/api/src/modules/ai/suggestions.ts`
- `apps/api/test/suggestions.test.mjs`

**US-003**

- `apps/api/test/ai-suggest.test.mjs`

**US-004**

- `apps/web/app/suggestion-panel.tsx`
- `apps/web/test/suggestion-preview.test.mjs`

**US-005**

- `apps/web/test/topic-suggestions.test.mjs`

**US-006**

- `apps/web/test/research-suggestions.test.mjs`

### Modifies

None. Optional controls preserve manual flows, existing tests and the fixed probe. Existing assertions need no relaxation.

### Seams

US-001 has type-only exports. US-003 observes parseSuggestions through POST. US-004 observes options when opening assistance. US-005 observes the suggestion request and repeated Send through New topic. US-006 exercises the shared panel through Research and captures each save.

## Acceptance Criteria

### US-001: Define suggestion contracts

- [unit] An AiSuggestionInput fixture from the barrel accepts {provider:"alpha",modelId:"one",kind:"topic",query:"Photography",prompt:"Suggest topic ideas as a JSON array of strings. Input: Photography"}.
- [unit] Assigning source and claim as kind alternatives in AiSuggestionInput succeeds.
- [unit] Assigning kind "post" to AiSuggestionInput fails type checking.
- [unit] Omitting any of provider, modelId, kind, query or prompt from AiSuggestionInput fails type checking.
- [unit] Non-string provider, modelId, query or prompt values fail AiSuggestionInput type checking.
- [unit] A Result<AiSuggestions> fixture accepts {ret:0,data:{items:["Camera"]}}.
- [unit] AiSuggestions rejects a fixture with a numeric items member at type check time.

### US-002: Validate model output

- [unit] Calling parseSuggestions("topic", '[" B ","A","B"]') returns {items:["B","A","B"]}.
- [unit] Calling parseSuggestions for any supported kind with one valid JSON string in an array returns that single trimmed item in items.
- [unit] parseSuggestions returns null for non-string completion text, malformed JSON, fenced JSON or trailing commentary.
- [unit] parseSuggestions returns null for JSON primitives, null or object roots.
- [unit] parseSuggestions returns null for arrays of zero or four items.
- [unit] parseSuggestions returns null for a valid sibling beside a number, boolean, null, array or object.
- [unit] parseSuggestions returns null for a valid sibling beside an empty or whitespace-only string.
- [unit] parseSuggestions rejects the whole list for a string with NUL or an unpaired surrogate.
- [unit] parseSuggestions returns null for embedded CR or LF remaining after trimming an item.
- [unit] parseSuggestions accepts a space-padded topic of 160 supplementary Unicode characters after trimming.
- [unit] parseSuggestions rejects the entire topic list when one trimmed item has 161 code points.
- [unit] parseSuggestions accepts padded source and claim items of 1000 code points after trimming.
- [unit] parseSuggestions rejects the entire source or claim list when one trimmed item has 1001 code points.

### US-003: Request suggestions

- [integration] Inject POST /ai/suggest with matching prompt for each kind at query lengths 1 and 1000 code points. A stopped completion '[" A "]' yields HTTP 200.
- [integration] The example POST /ai/suggest with stopped completion '[" A "]' returns {ret:0,data:{items:["A"]}} allowing standard envelope metadata.
- [integration] POST /ai/suggest returns 400 for non-object JSON, arrays, missing or extra keys, non-string fields, unsupported kind, blank query, 1001 raw query code points or a prompt differing from "Suggest " + kind + " ideas as a JSON array of strings. Input: " + query including original whitespace.
- [integration] POST /ai/suggest returns 400 for absent configuration, case mismatch or a provider and modelId combined across different configured pairs.
- [integration] A loadSdk spy records zero calls for every rejected POST /ai/suggest input above.
- [integration] For the example POST /ai/suggest the fake SDK records model("alpha","one").
- [integration] The fake client factory on POST /ai/suggest receives transportRetries zero.
- [integration] For a permitted POST /ai/suggest the fake client records one complete call with the resolved model and exactly {messages:[{role:"user",content:input.prompt}]}.
- [integration] A parser spy during POST /ai/suggest records parseSuggestions with the requested kind and unchanged stopped completion text.
- [integration] POST /ai/suggest maps SDK load, provider setup, model or completion rejection, non-stop finish and null parser result to HTTP 503.
- [integration] Each admitted POST /ai/suggest failure returns the public error envelope with ret -503 and message "Suggestions unavailable".
- [integration] Advancing a controlled clock to 30000 ms from admission during SDK load, provider setup, model resolution or completion yields the same generic 503 failure.
- [integration] Resolving a delayed setup step after the POST /ai/suggest deadline produces zero subsequent complete calls.
- [integration] Captured application logs for successful and failed POST /ai/suggest omit synthetic query, output, credentials and provider error markers.
- [integration] POST /ai/suggest failure responses omit synthetic query, output, credential and provider diagnostic markers.

**Out of scope:** Server replay protection and cancellation of dispatched calls are excluded because each admitted request is independent.

### US-004: Preview a request

- [integration] Resolving the Next rewrite for /api/ai/suggest targets http://127.0.0.1:8080/ai/suggest.
- [integration] Opening Explore ideas in New topic triggers GET /api/ai/options once through the intercepted browser route.
- [integration] A successful AiOptions response offers only configured provider and model pairs.
- [integration] Explore ideas starts without a selection even with a single configured pair.
- [integration] Empty pairs, malformed options, nonzero ret, HTTP and network failures from /api/ai/options make assistance unavailable.
- [integration] New topic still accepts a manual title after options fail.
- [integration] Preview stays disabled without an explicit pair or for blank or over-1000-code-point query before trimming.
- [integration] Preview identifies the selected alpha/one pair.
- [integration] Preview at one and 1000 query code points shows exactly "Suggest topic ideas as a JSON array of strings. Input: " followed by the unchanged query.
- [integration] The New topic preview warns of possible provider charges before confirmation.
- [integration] Changing the selected pair or query is unavailable while Explore ideas Preview is locked.
- [integration] Cancelling Preview returns to editable inputs with the same pair and query.
- [integration] Opening, previewing and cancelling Explore ideas produces no browser POST even with a valid manual title.
- [integration] Reopening New topic after dismissal during a delayed options read ignores the previous session's late options.
- [integration] At 390 px viewport width every interactive Explore ideas control through preview is at least 44 px tall.

**Out of scope:** Sending and editing suggestions belong to US-005.

### US-005: Review topic suggestions

- [integration] A browser Send from the confirmed Photography preview reaches the intercepted POST /api/ai/suggest with exactly {provider:"alpha",modelId:"one",kind:"topic",query:"Photography",prompt:"Suggest topic ideas as a JSON array of strings. Input: Photography"}.
- [integration] Repeating Send synchronously and while pending produces no additional /api/ai/suggest request.
- [integration] New topic renders the returned list in order under an Unverified heading.
- [integration] HTML-looking New topic items render as inert text.
- [integration] Choosing a New topic item opens an editable review value initialized to its text.
- [integration] Use idea applies the edited review value to an empty Title only when NUL-free, well-formed Unicode, single-line, nonblank and at most 160 code points.
- [integration] Use idea or Discard leaves a populated Title unchanged even if typed while Send was pending.
- [integration] Preview, Send, Discard and Use idea cause zero /api/topics mutations.
- [integration] Explicit creation after editing an applied title triggers one POST /api/topics with {title:"Final",format:"Both",style:"Color"} for those selections.
- [integration] Network error, non-2xx status, invalid JSON, nonzero ret or malformed items including one invalid sibling show "Suggestions unavailable".
- [integration] Each such failure leaves zero usable items in New topic.
- [integration] Failed Send to /api/ai/suggest retains the query.
- [integration] Failed Send preserves manual New topic edits.
- [integration] After failure a new Send is unavailable until a fresh Preview.
- [integration] Dismissing the panel or closing New topic before settlement prevents a late success or failure appearing in a reopened session.

**Out of scope:** Cross-tab coordination is excluded because pending state belongs to one panel.

### US-006: Review research leads

- [integration] Navigating from Studio into Research and opening assistance with a saved source reaches a SuggestionPanel spy with kind "source" for Manual citation and "claim" for New claim.
- [integration] Research Preview identifies the selected provider and model pair.
- [integration] Research Preview for each kind shows exactly "Suggest " + kind + " ideas as a JSON array of strings. Input: " + query.
- [integration] Research Send for each kind reaches the intercepted POST /api/ai/suggest with exactly {provider:"alpha",modelId:"one",kind,query:"Lens",prompt:"Suggest " + kind + " ideas as a JSON array of strings. Input: Lens"} even with saved evidence.
- [integration] Applying an edited source lead fills the empty Citation field under Manual citation as inert text even for a URL-looking value.
- [integration] Explicit Add source after applying and editing triggers POST /api/topics/{id}/sources with {kind:"citation",value:"Final citation"} for that value.
- [integration] Research claim assistance is unavailable without a saved source.
- [integration] Applying an edited claim fills only the empty Claim text for the originally selected saved source.
- [integration] Explicit Add claim after editing triggers POST /api/topics/{id}/claims with exactly {sourceId:selectedId,text:"Final claim"} for that value.
- [integration] A saved generated claim returned with status "open" appears in the Open group.
- [integration] Research preview, send, discard and apply produce no topic, source, claim or status mutation requests.
- [integration] Research Apply stays disabled whenever the destination is populated or ResearchPanel is busy.
- [integration] Research Apply rejects NUL, unpaired surrogates, blank, multiline or over-1000-code-point edited citation or claim values.
- [integration] Switching topic or changing the selected claim source invalidates ready and pending claim suggestions even after switching back.
- [integration] Leaving Research or switching Manual citation to URL invalidates ready and pending citation suggestions even after returning.

**Out of scope:** No cross-client draft locking is needed because unpublished suggestions stay in one panel.
