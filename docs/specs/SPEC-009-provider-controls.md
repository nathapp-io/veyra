# SPEC: V09 Nax-AI provider controls

## Summary

Choose a server-configured provider and model in the local studio. Review the exact message before deciding whether to send it. Cancel without contacting the provider.

## Motivation

The [studio reference](../ui/studio.js) simulates a preview. The existing server adapter writes a post and adds instructions to its input. Creators need a way to check their provider choice without sharing work or changing a draft. The studio must remain usable without model credentials.

## Design

### Approach

Use an opt-in allowlist on the loopback API. VEYRA_AI_PAIRS is JSON, for example `[{"provider":"alpha","modelId":"one"},{"provider":"beta","modelId":"two"}]`. These are public identifiers, never credential values. Each entry has exactly those two keys. Each string matches the entire ASCII pattern [A-Za-z0-9][A-Za-z0-9._:/-]* with no trimming. Validate the whole array before keeping the first occurrence of each exact case-sensitive pair. Membership indicates operator permission, not credential readiness.

GET /ai/options returns HTTP 200 with `{"ret":0,"data":{"pairs":[{"provider":"alpha","modelId":"one"}],"prompt":"Reply with OK"}}` for a single configured pair. POST /ai/test takes application/json with exactly `{"provider":"alpha","modelId":"one","prompt":"Reply with OK"}`. Require a valid object shape, the literal prompt and exact pair membership before SDK access. Construct the single user message from the server constant. A successful probe returns HTTP 200 with `{"ret":0,"data":{"connected":true}}`. Additional standard envelope metadata is fine. Use /api before both paths in Next.

Follow Settings and Preview request in the studio reference. Open Nax-AI from the navigation rail. Keep selections local to the open dialog. Select explicitly even for a single option. Preview locks the pair and prompt. Cancel returns to selection. Only Send test can dispatch. Warn that the request can incur provider charges. Use synthetic fixtures and a fake Nax-AI client throughout verification.

### Failure Handling

Absent or invalid configuration yields no choices. Reject invalid JSON objects or unlisted pairs with 400 before provider access. Translate provider exceptions, unsuccessful completions and the 15 second server deadline into a generic 503 with public message "Connection test failed". First settlement wins. Never retry automatically. Dismissal discards late UI results. Recover from an options error by reopening and from a test error by previewing again.

### Integration

Grounded at 17d6c5a. Baselines locate existing code only. Implement the targets.

- Baseline: packages/contracts/src/index.ts exports Result<T> with numeric ret and data of type T. Target: extend the barrel with type-only AiPair, AiOptions, AiTestInput and AiTestResult. Keep Result unchanged.
- Baseline: AppModule.register() includes TopicsModule.register(). Target: retain existing registration and add AI routes with a Nest service. Examples include TopicsController's unknown body checks, JsonResponse.Ok and the createApp() Fastify harness in apps/api/test/topics.test.mjs.
- Read-only: draftPost(provider, modelId, brief) in apps/api/src/modules/ai/nax-ai.ts adds writing instructions. Reuse its lazy library loading pattern in a separate probe. The installed Nax-AI client supports transportRetries and complete(model, request). Stub the lazy library boundary in tests so real routing, model resolution arguments and completion inputs remain observable.
- Baseline: next.config.mjs rewrites topic paths to loopback port 8080. Target: preserve those paths and add two exact AI rewrites. Baseline: Studio() in app/page.tsx renders Topics and Archive in the rail. Target: add an independent Nax-AI dialog there, keeping topic state intact. Follow the built Next browser tests and studio.css phone layout.

Illustrative probe inside the service after admission, under one deadline covering setup through completion.

```text
sdk = await loadSdk()
client = sdk.createClient({providers: await sdk.piProviders([provider]), protocols: sdk.piProtocols(), transportRetries: 0})
model = await client.model(provider, modelId)
result = await client.complete(model, {messages: [{role: "user", content: "Reply with OK"}]})
success = result.stopReason == "stop" and result.text.trim() == "OK"
```

## Out of Scope

- Defer topic discovery and research to V10 and assisted writing to V11. Exclude user prompts, topic content and draftPost calls.
- Exclude publishing, persistence, topic mutations and background jobs.
- Exclude browser credentials, custom endpoints, provider discovery and credential management. Nax-AI owns authentication and credential expiry.
- Exclude live provider calls in tests. Use a synthetic allowlist and fake SDK.
- Exclude authentication, tenant isolation and remote deployment for this single-user loopback studio.
- Exclude server replay protection, rate limits and cross-client deduplication. Each valid direct API request authorizes one independent probe.
- Exclude guaranteed cancellation of an already dispatched provider request. Dismissal and timeout cannot recall transmitted data.
- Exclude token accounting, response text display and provider-specific diagnostics.
- Exclude dependency changes and edits to existing topic assertions.
- US-004 only: Exclude sharing choices across tabs because selection belongs to one dialog.
- US-005 only: Exclude deduplication across dialogs because reopening requires fresh confirmation.

## Stories

1. **US-001: Define probe contracts** — `Workdir: packages/contracts`. No dependencies. Extend the type-only barrel and exercise typed synthetic values in the existing compiler fixture style. Verify with bun run type-check.
2. **US-002: Offer configured pairs** — `Workdir: apps/api`. Depends on US-001. Register the controller and service in AppModule. Parse operator configuration once per application. Expose a service method options() returning AiOptions for both routes. Exercise GET with Node and Fastify injection.
3. **US-003: Test a permitted connection** — `Workdir: apps/api`. Depends on US-002. Extend the AI controller and service with the confirmed POST using AiTestInput and AiTestResult. Isolate all provider access behind a replaceable lazy loader. Exercise the real endpoint with fake SDK methods and controlled time.
4. **US-004: Select and preview** — `Workdir: apps/web`. Depends on US-003. Extend Studio and studio.css with rail access and dialog state. Add the options rewrite. Use AiOptions and capture the preview as AiTestInput. Test in built Next with intercepted responses. Leave dispatch for US-005.
5. **US-005: Send and recover** — `Workdir: apps/web`. Depends on US-004. Add the test rewrite and complete the dialog with Send test and validate AiTestResult. Guard submission synchronously in the current dialog session. Use delayed browser fixtures.

### Context Files

**US-001**

- `packages/contracts/src/index.ts`
- `packages/contracts/src/editorial-contracts.test.ts`

**US-002**

- `packages/contracts/src/index.ts`
- `apps/api/src/app.module.ts`
- `apps/api/src/modules/topics/topics.controller.ts`
- `apps/api/test/topics.test.mjs`

**US-003**

- `apps/api/src/modules/ai/ai.controller.ts` — created by US-002
- `apps/api/src/modules/ai/ai.service.ts` — created by US-002
- `apps/api/src/modules/ai/nax-ai.ts`
- `apps/api/test/ai-options.test.mjs` — created by US-002
- `packages/contracts/src/index.ts`

**US-004**

- `apps/web/app/page.tsx`
- `apps/web/app/studio.css`
- `apps/web/next.config.mjs`
- `apps/web/test/studio-browser.test.mjs`
- `packages/contracts/src/index.ts`

**US-005**

- `apps/web/app/page.tsx`
- `apps/web/app/studio.css`
- `apps/web/next.config.mjs`
- `apps/web/test/ai-options.test.mjs` — created by US-004
- `packages/contracts/src/index.ts`

### Creates

**US-001**

- `packages/contracts/src/ai-contracts.test.ts`

**US-002**

- `apps/api/src/modules/ai/ai.controller.ts`
- `apps/api/src/modules/ai/ai.service.ts`
- `apps/api/test/ai-options.test.mjs`

**US-003**

- `apps/api/test/ai-test.test.mjs`

**US-004**

- `apps/web/test/ai-options.test.mjs`

**US-005**

- `apps/web/test/ai-send.test.mjs`

### Modifies

None. Adding routes and an independent dialog preserves existing assertions. Keep the dialog unmounted while closed and preserve the 44 px phone control minimum.

### Seams

US-001 types have no runtime exports. US-002 proves the options read through GET. US-003 spies on options() from POST and observes the fake SDK. US-004 and US-005 intercept both browser routes at real user actions. Repeated Send test during a pending request produces one POST.

## Acceptance Criteria

### US-001: Define probe contracts

- [unit] Constructing an AiPair from the contracts barrel accepts {provider:"alpha",modelId:"one"} as two required strings.
- [unit] An AiPair fixture missing modelId fails type checking.
- [unit] A Result<AiOptions> fixture accepts {ret:0,data:{pairs:[{provider:"alpha",modelId:"one"}],prompt:"Reply with OK"}}.
- [unit] Constructing an AiTestInput accepts {provider:"alpha",modelId:"one",prompt:"Reply with OK"}.
- [unit] Substituting "Write" for the literal "Reply with OK" in either AiOptions or AiTestInput fails type checking.
- [unit] A Result<AiTestResult> fixture accepts {ret:0,data:{connected:true}}.
- [unit] Assigning false to AiTestResult.connected fails type checking.

### US-002: Offer configured pairs

- [integration] Injecting GET /ai/options with VEYRA_AI_PAIRS unset and no credentials returns 200 with ret 0 and data {pairs:[],prompt:"Reply with OK"}.
- [integration] Injecting GET /ai/options with the two example pairs and a synthetic credential returns exactly {pairs:[{provider:"alpha",modelId:"one"},{provider:"beta",modelId:"two"}],prompt:"Reply with OK"} in data.
- [integration] With a spy on the AI service, GET /ai/options calls options() once without arguments.
- [integration] GET /ai/options for malformed JSON, a non-array root or an empty array returns data.pairs equal to [].
- [integration] GET /ai/options for a valid pair followed by null, an array, a primitive or an object with missing or extra keys returns no pairs.
- [integration] GET /ai/options returns no pairs if either identifier in any entry is non-string, empty, starts with punctuation or includes whitespace, Unicode or characters outside [A-Za-z0-9._:/-].
- [integration] GET /ai/options preserves {provider:"a-B",modelId:"m_2.1/x:y"} exactly.
- [integration] GET /ai/options for alpha/one, Alpha/one, alpha/two and repeated alpha/one returns those first three distinct pairs in order.
- [integration] GET /ai/options after changing VEYRA_AI_PAIRS on a running app still reports the startup pairs.
- [integration] Captured application logs during GET /ai/options with an extra apiKey field omit its synthetic secret value.

### US-003: Test a permitted connection

Use the example pairs and the exact JSON POST from Design unless overridden. Compare each endpoint result as one response tuple of status and public payload. Observe the lazy SDK loader through a spy and use a fake client.

- [integration] Injecting POST /ai/test calls the AI service's options() without arguments to obtain the allowed pairs.
- [integration] POST /ai/test with null, array, scalar, missing key, extra key or non-string field returns 400.
- [integration] POST /ai/test with a changed prompt including a trailing space returns 400.
- [integration] POST /ai/test with empty options, swapped alpha/two or differently cased Alpha/one returns 400.
- [integration] Across rejected POST /ai/test bodies the SDK loader records zero calls.
- [integration] POST /ai/test passes transportRetries set to 0 to the fake SDK's createClient.
- [integration] POST /ai/test calls the fake client's model("alpha","one") once.
- [integration] POST /ai/test on both completion success and completion rejection calls complete exactly once with the resolved model and exactly {messages:[{role:"user",content:"Reply with OK"}]} as request.
- [integration] POST /ai/test for beta/two resolving with stopReason "stop" and text " OK " returns the success tuple (200, {ret:0,data:{connected:true}}) ignoring standard envelope metadata.
- [integration] POST /ai/test with any non-stop reason even for "OK", or stop with blank or nonmatching trimmed text, returns the error tuple (503, "Connection test failed").
- [integration] POST /ai/test on SDK setup, model resolution or completion rejection returns the error tuple (503, "Connection test failed").
- [integration] Captured HTTP responses across successful and failed POST /ai/test calls reveal no synthetic secret markers from credentials, exceptions or provider output.
- [integration] Captured application logs for POST /ai/test omit synthetic secret markers from credentials, exceptions and provider output.
- [integration] Advancing a controlled clock to 15000 ms during stalled setup, model resolution or completion yields a POST /ai/test settlement history of [(503, "Connection test failed")] through late success.
- [integration] Resuming a stalled loader or model after the POST /ai/test deadline records zero complete calls.

**Out of scope:** Server replay and cross-client locks are unnecessary for independent direct requests. The SDK owns credentials. A timeout cannot recall an in-flight call.

### US-004: Select and preview

- [integration] Resolving Next rewrites maps /api/ai/options to http://127.0.0.1:8080/ai/options.
- [integration] Opening Nax-AI in the studio rail triggers one fresh GET /api/ai/options.
- [integration] With returned pairs alpha/one, alpha/two and beta/two, the ordered Provider option values are ["","alpha","beta"].
- [integration] Selecting alpha yields ordered Model option values ["","one","two"].
- [integration] Changing Provider to beta clears a previously selected Model even when two is shared.
- [integration] With even a single pair, Preview request remains disabled until both Provider and Model are chosen explicitly.
- [integration] Preview request for alpha/one shows the read-only summary (alpha, one, "Reply with OK").
- [integration] Preview request displays a warning about possible provider charges.
- [integration] Cancel in preview returns to editable selection.
- [integration] Opening Nax-AI, selecting, previewing and cancelling or dismissing before Send test produces zero POST /api/ai/test requests.
- [integration] Empty pairs replace the form with "No providers configured".
- [integration] A failed GET /api/ai/options, nonzero ret, malformed envelope, invalid pair under the server identifier rules or wrong prompt replaces the form with "Cannot load providers".
- [integration] Reopening Nax-AI after a failed load offers the fresh successful choices.
- [integration] A delayed GET /api/ai/options from a dismissed dialog cannot replace the reopened dialog's choices.

**Out of scope:** Sharing choices across tabs is unnecessary because each dialog starts fresh.

### US-005: Send and recover

- [integration] Resolving Next rewrites maps /api/ai/test to http://127.0.0.1:8080/ai/test.
- [integration] At 390 px width the completed Nax-AI dialog fits without horizontal overflow.
- [integration] At 390 px width the shortest Nax-AI dialog control measures at least 44 px tall.
- [integration] In the built studio clicking Send test on the alpha/one preview issues one application/json POST /api/ai/test with exactly {"provider":"alpha","modelId":"one","prompt":"Reply with OK"}.
- [integration] After cancelling alpha/one and previewing beta/two, Send test posts exactly {"provider":"beta","modelId":"two","prompt":"Reply with OK"}.
- [integration] Re-triggering Send test synchronously before a response keeps the intercepted POST /api/ai/test count at one.
- [integration] During a pending POST /api/ai/test the only enabled dialog action is Close.
- [integration] HTTP 200 with {ret:0,data:{connected:true}} replaces the Nax-AI preview with "Connected".
- [integration] HTTP failure, network rejection, nonzero ret, unreadable JSON or missing or non-true data.connected replaces the preview with "Connection test failed".
- [integration] An intercepted POST /api/ai/test failure with a synthetic provider diagnostic exposes only the generic failure to the creator.
- [integration] After failure the intercepted POST /api/ai/test count stays at one until a fresh preview is confirmed.
- [integration] After failure a new Preview request followed by Send test can reach "Connected".
- [integration] Closing and reopening Nax-AI before POST /api/ai/test settles ignores late success and failure from the prior dialog.
- [integration] Completing or failing Send test preserves an existing Search topics value.

**Out of scope:** Deduplication across dialogs is excluded because each new preview requires fresh consent.
