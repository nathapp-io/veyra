# Social studio master plan

Owner Codex • Started 30 Dec 2026 MYT • [Studio roadmap](MASTER-PLAN.md)

Goal — Manage several accounts per network and brand from a single topic through review, distribution, measurement and conversation. Preserve the existing private workflow. A manual posting reminder and a provider-confirmed publication are distinct outcomes.

## Tracking rules

Work in dependency order. A local test proves only the local behavior. Record live acceptance separately with sanitized evidence, operator, date and next action. Never count a simulated success as a publication. No blanket posting, messaging or model permission follows from this plan.

| ID | Deliverable | Depends on | Acceptance | Status |
|---|---|---|---|---|
| S1 | Accounts, plans and calendar | Studio revisions | Two brands, repeated networks, independent copy, time, pause, cancel and manual receipt | Local workflow tested |
| S2 | Owner, OAuth and scheduler | S1 | Durable replay protection, stale-source hold, reauthorization, crash recovery, secrets excluded from archives | Local persistence, owner and simulated dispatch tested. Local recovery and simulated renewal tested. Live renewal open |
| S3 | Meta | S2 | Select Pages and professional accounts, text and video delivery, reconcile remote IDs and partial failures | Adapters and OAuth tested with doubles. Live Meta acceptance open |
| S4 | X and TikTok | S2 | Spend ceiling and duplicate checks, TikTok manual handoff, eligible upload only after review | X controls tested with doubles. TikTok manual only |
| S5 | History and analytics | S1, S3–4 for remote sync | Imports deduplicate, compare comparable windows, distinguish zero from missing | Manual entry and simulated Meta snapshots tested. Live data validation open |
| S6 | AI optimization | S5 | Explain timing and content advice using observed samples, show prompt and require consent | Consent and model double tested. Quality evaluation open |
| S7 | Engagement | S2–5 | Unified inbox, conversation status, draft assistance, explicit send and confirmed delivery where supported | Private drafts and simulated Meta replies tested. Live acceptance open |

## Operational milestones

1. Use synthetic data locally. Exercise a mixed publication group, reload and verify account isolation. Verify the unauthenticated demo cannot send anything.
2. In a separate deployment with owner access, isolate OAuth callbacks, request minimal scopes, test grant expiry and revoke. Verify a restored installation cannot dispatch. Keep the renderer independent of the scheduler. Monitor worker heartbeat, queue age, provider cost and unknown outcomes.
3. Verify one approved test per network and identity. Require per-destination consent binding content, time, visibility and media. Stop on ambiguous outcomes, reconcile before retry. Revoking a grant pauses its destinations. Roll back by stopping dispatch first and retaining receipts.
4. Expand to read-only import and metrics at 24 hours and seven days. Confirm platform scope, retention and deletion rules before enabling messages. Avoid sending private messages or identifiers to models by default.

## After S7 — learning from outcomes

Start only after S1–S7 acceptance and reliable measurement. Each stage needs its own review before expansion.

| Stage | Experiment and output | Exit criterion |
|---|---|---|
| L1 Measurement | Link variant, hook, format, language, topic and production cost to immutable 24h and 7d outcomes. Track missing data, timezone, paid promotion and metric definition. | Reproduce a weekly report from snapshots, explain exclusions and audit attribution. |
| L2 Weekly editorial brief | Compare within brand, account, language and format. Show sample size, median, uncertainty and linked examples. Use retention where available. | Suppress sparse comparisons and review recommendations against a held-out week. |
| L3 Topic suggestions | Suggest five ideas with rationale, sources to verify, audience and estimated effort. Detect repeats across existing topics. | Accepting creates an unverified topic draft. Track accepted, rejected and edited suggestions without automatically publishing. |
| L4 Experiments | Test one change at a time, such as a hook or posting window. Preselect an outcome and sample target per account. Avoid duplicate posts. | Compare with baseline over multiple cycles, label inconclusive results and document confounders. |
| L5 Adaptive planning | Produce a proposed weekly calendar within budget, frequency and brand boundaries. Allow lock, undo and dismissal. | Compare time saved, corrections, cost per meaningful engagement and retention against manual planning. Roll back if quality falls. |

## Delivery log

- 30 Dec · Ruling: use one local owner and separate account identities per network — matches the self-hosted studio. Shared teams would need a separate permissions migration.
- 30 Dec · Ruling: build manual handoff before activation — TikTok restricts internal Direct Post tools and provider grants are separate. This leaves final posting with the creator.

## Phase acceptance register

Implementation branch `feat/social-studio`. Run the [operating guide](social-operations.md) before considering any online activation. Local checks use synthetic data. All remote gates remain closed.

| Phase | Evidence | Remaining action and owner |
|---|---|---|
| S1 | [Mobile walkthrough](../apps/web/test/social-browser.test.mjs), [account groups and state transitions](../apps/api/test/social.test.mjs) | Creator to review the planner with synthetic examples. Calendar is a chronological agenda in MYT. |
| S2 | [Persistence](../apps/api/test/social-database.mjs), [owner access](../apps/api/test/social-owner.mjs), [grants](../apps/api/test/social-grants.test.mjs) | Verify expiry, revocation and renewal with approved test identities before unattended use. |
| S3 | [Delivery tests](../apps/api/test/social-providers.test.mjs), [connection guide](social-grants.md) | Operator to verify eligible Pages, professional accounts and immutable media hosting. Require separate consent for each test. |
| S4 | [Budget and ambiguous response tests](../apps/api/test/social.test.mjs) | Operator to confirm X billing limits. Keep TikTok manual unless eligible for another method. |
| S5 | [Import and counts](../apps/api/test/social-sync.test.mjs) | Compare native counts and links with a manually requested sync. Historical 24h and 7d figures remain manual. |
| S6 | [Mock completion](../apps/api/test/social-owner.mjs) | Evaluate usefulness on approved, redacted measurements. Keep replies, caption suggestions and timing advice editable. |
| S7 | [Reply tests](../apps/api/test/social-sync.test.mjs), [data handling](social-sync.md) | Define retention and deletion policy before sync. Verify identity, visibility and reply receipt with an authorized test thread. No DM automation. |

30 Dec · Ruling: the scheduler runs inside the API independently of rendering. This reduces service setup but requires the API host to stay awake. The social owner key protects social routes only. Live actions require an eligible source revision and an explicit account confirmation. The topic backup excludes social records. See S7.2 for separate owner-authorized recovery and optional renewal.

30 Dec · Local evidence includes migration 0020 on disposable PostgreSQL, reconnect across database clients, stale-writer rejection, owner access enforcement and consent-gated fake model completion. Provider credentials and personal media were not used.

## Verification · 30 Dec MYT

- Build, lint, type checks and all new social tests passed. The mobile browser walkthrough used the built web app and Fastify injection with synthetic records. The final owner and storage checks used a disposable database. No production database was migrated.
- The parallel regression run timed out under load. The reduced-concurrency API suite on Node 24 passed 976 of 978. Both storage diagnostics passed separately, including a focused 55-test run. The web suite on Node 26 passed 1,019 of 1,021, including Social studio. Two existing storyboard tests exceeded Playwright's 10-second fill deadline with 4,001 and 4,200 characters. Their assertions passed in temporary copies using a 60-second fill deadline. Original tests remain unchanged.
- Follow up on long-text entry timing in storyboard-save and storyboard-timing. Keep the full suite marked incomplete until both pass at their normal deadlines. Grant recovery and dispatch tests cover disconnect during Reel processing, replay after restore with the separate vault intact, pause, cancellation, budget exhaustion and lost responses.

## S7.1 — Review fixes and regression checks

Local implementation on feat/social-studio following review of 6ae2b95. Provider acceptance stays open.

| Review | Change | Evidence |
|---|---|---|
| CR-01 | Pause invalidates pending delivery attempts even after immediate resume. Check again after media validation and before each write. | [Dispatch races](../apps/api/test/social.test.mjs) |
| CR-02 | Enforce the original 15-minute deadline through retries and Reel processing. | [Late retry tests](../apps/api/test/social.test.mjs) |
| CR-03 | Validate the saved thread before reserving submission. Preserve receipts across unrelated edits and allow manual closure without replay. | [Reply tests](../apps/api/test/social-sync.test.mjs) |
| CR-04 | Allow manual matching of an uncertain row to an imported same-account receipt with history, metrics and comments preserved. | [Reconciliation tests](../apps/api/test/social.test.mjs) |
| CR-05 | Retain unsaved delivery copy, date and link by delivery ID in the open page. Require a choice if the saved post changes during editing. | [Mobile tests](../apps/web/test/social-browser.test.mjs) |
| CR-06 | Use the edited destination text in AI previews. | [Prompt assertion](../apps/web/test/social-browser.test.mjs) |
| CR-07 | Migrate existing boards to versioned records. Reject overlapping writes while accepting independent edits. | [Upgrade and concurrency test](../apps/api/test/social-upgrade.mjs) |
| CR-08 | Extract accounts, composer, queue, delivery editor, analytics, inbox and shared helpers. | [Social UI](../apps/web/app/social/) |

Local verification passed on Node 24 for API and web builds, lint, type checks, 28 focused API tests and three browser tests. Clean migration and seeded upgrade through 0021 passed on disposable PostgreSQL. Full unrelated regression suite was not repeated during S7.1. The earlier storyboard timing follow-up remains open. No change to the online release gates.

## S7.2 · Local operations and recovery

| Work | Evidence | Remaining gate |
|---|---|---|
| Two brands, five destinations, distinct Instagram copy, calendar, receipt, metrics and reply draft | [Browser walkthrough](../apps/web/test/social-browser.test.mjs) | Operator usability review on intended device |
| Opt-in X and Instagram renewal with generation checks and bounded retry frequency | [Simulated exchanges](../apps/api/test/social-grants-renew.test.mjs) | Approved provider validation. Facebook Pages still require reconnection. TikTok remains manual. |
| Separate owner-protected social backup with paused restoration and interrupted delivery review | [Archive tests](../apps/api/test/social-archive.test.mjs) and [PostgreSQL drill](../apps/api/test/social-recovery.mjs) | Validate deployment backup retention, encryption and larger database recovery |
| In-app worker status, missed schedules, expiry and pending review | [Monitor tests](../apps/api/test/social-monitor.test.mjs) | External uptime and alert delivery remain future work |

Keep pilots offline. The next release decision is whether to authorize a controlled provider test with designated identities and an explicit action list. See the [operating guide](social-operations.md) for setup and recovery.

Local checks passed for both builds, lint, type checks, 167 social and backup tests, four browser checks and a two-schema restore on disposable PostgreSQL. The final recovery drill disables unrelated topic polling during API teardown. A separate shutdown race was observed when the topic runner logged after the logger stopped. Track that independently. The full unrelated suite was not repeated.

## S7.3 and L1 · 30 Dec 2026 MYT

- Fixed shutdown by draining the current poll and preventing new work and late logger calls. Removed the S7.2 polling workaround. [Regression tests](../apps/api/test/studio-shutdown.test.mjs) and [PostgreSQL recovery](../apps/api/test/social-recovery.mjs) passed with the worker enabled.
- [Synthetic provider tests](../apps/api/test/social-grants-renew.test.mjs) cover Facebook Pages, Instagram and X through authorization, simulated delivery, disconnect and identity mismatches. The [controlled identity check](social-grants.md#controlled-identity-check) awaits approved accounts and configured grants. Live acceptance remains open.
- L1 now includes [weekly private reports](social-operations.md#weekly-measurement-and-content-experiments), locked 24-hour and seven-day measurements, MYT grouping, attribution, explicit exclusions and a local hook experiment. [Report tests](../apps/web/test/social-performance.test.mjs) cover sparse cohorts and different formats and definitions. [Measurement tests](../apps/api/test/social-measure.test.mjs) cover timing, immutability and archive recovery. The L2 checks below cover attribution and a held-out week with synthetic data.

Verification passed for build, lint, type checks, 248 focused API tests, two report tests, four browser checks and a disposable PostgreSQL recovery drill. The full unrelated suite was not repeated.

## L2 · Weekly editorial brief · 30 Dec 2026 MYT

Implemented and verified locally. [Operating guide](social-operations.md#weekly-editorial-brief) covers the four-week lookback, account filters, video completion, comparison rules and opt-in model request.

- [Editorial tests](../apps/web/test/social-editorial.test.mjs) separate training and review weeks, reject late entries, suppress sparse or fragile comparisons and exercise both directions of a held-out result. Synthetic medians of 8 versus 2 interactions per 100 views favored questions. The following week's 2 versus 8 reversed the result without changing the original prompt.
- [Measurement tests](../apps/api/test/social-measure.test.mjs) validate optional video completion and archive recovery. [Mobile walkthrough](../apps/web/test/social-browser.test.mjs) checks linked examples, local filters, a completion trade-off and consent with a simulated model.
- Build, lint, types, 249 focused API tests, six analytics tests and five browser checks passed. No real model, provider or publication was used. Real-world usefulness remains unverified. L3 can optionally use a comparison from the current weekly brief.

## L3 · Topic suggestions · 30 Dec 2026 MYT

Implemented and verified locally in [Social studio → Ideas](social-operations.md#topic-ideas). A batch contains five angles with audience, rationale, source leads, format and estimated production minutes. English templates work offline. An optional model request can include one opening experiment from the destination’s weekly brief. Approval of the exact request is separate from saving its response.

- [Review tests](../apps/api/test/social-ideas.test.mjs) check model output, active and archived title matches, edits, rejection and acceptance as an unverified library topic. Only the title, format and any video style transfer. No evidence, delivery or approval is created.
- [Browser checks](../apps/web/test/social-browser.test.mjs) cover mobile review, model consent, draft creation and isolation when switching destinations. [Migration 0022](../apps/api/prisma/migrations/0022_social_ideas/migration.sql) stores the original and current suggestions with their decisions. [PostgreSQL recovery](../apps/api/test/social-recovery.mjs) checks competing acceptances, duplicate rollback and restored history.
- Build, Prisma validation, lint, type checks, 255 focused API tests, six analytics tests, seven browser checks and a seeded upgrade from 0020 passed. Only synthetic model responses were used. Title similarity is lexical and real editorial quality remains unevaluated.

## L4 · Experiments · 30 Dec 2026 MYT

Implemented and verified locally in [Social studio → Experiments](social-operations.md#experiments). A fixed plan compares opening styles or MYT posting hours across 3–12 pairs of distinct reminders on one account. The report uses organic measurements and shows a direction only when all planned pairs agree. Confounders and early stops stay on record.

- [Experiment tests](../apps/api/test/social-experiments.test.mjs) cover assignments and paired results. [Browser checks](../apps/web/test/social-browser.test.mjs) cover mobile registration, notes and Analytics labels.
- [Migration 0023](../apps/api/prisma/migrations/0023_social_experiments/migration.sql) persists plans and cycles. [PostgreSQL recovery](../apps/api/test/social-recovery.mjs) checks concurrent assignment and restored references. A seeded upgrade from 0020 passed.
- Build, Prisma validation, lint, type checks, 259 focused API tests, six analytics tests and eight browser tests passed with synthetic data. No real posts were published. The agreement rule is descriptive and cannot establish causality.

## L5 · Adaptive planning · 30 Dec 2026 MYT

Implemented locally in [Social studio → Weekly plan](social-operations.md#weekly-plan). The browser proposes times for existing drafts across one brand or account using remaining MYR, frequency limits, occupied days, weekly brief evidence and comparable timing experiments. Operators can lock, dismiss, undo, download or discard proposals. No schedule or approval changes.

- [Planning tests](../apps/web/test/social-planning.test.mjs) cover scope, budget, locks, MYT boundaries, conflicting evidence and incomplete outcomes. [Mobile checks](../apps/web/test/social-browser.test.mjs) exercise review, download and comparison without saving posts.
- Build, lint, type checks, ten planning and analytics tests and nine browser tests passed locally. No new migration or external service is required.
- **Field evaluation remains open.** Compare manual and assisted weeks for planning time, corrections, cost per meaningful engagement and video completion using the [evaluation guide](social-operations.md#evaluate-assisted-planning). Return to manual planning if quality falls. Synthetic checks do not establish savings or improved results.

## S1–S7 and L1–L5 readiness review · 30 Dec 2026 MYT

The [review and verification record](social-readiness.md) covers the reply race, sync conflicts, duplicate receipts and the worker test fixture. The local decision is to continue offline evaluation. Live acceptance and measured editorial benefit remain open.

## Offline staging · 30 Dec 2026 MYT

[Isolated staging](social-stage.md) passed the mobile browser check through Next, the API and PostgreSQL before and after restart. The sample board contains nine accounts, 24 drafts and six synthetic receipts. The comparison warned about a ten percentage point completion drop despite lower costs. All 59 social API tests passed with synthetic providers. No provider reads, external writes or real-world outcome comparisons were performed.

## P1–P7 · Account-free simulation · 30 Dec 2026 MYT

[Demo Mode walkthrough](social-demo.md) • [Simulation engine](../apps/web/app/social/demo/simulation.ts) • [Browser checks](../apps/web/test/social-browser.test.mjs)

| Phase | Delivered | Local verification |
|---|---|---|
| P1 | Two simulated accounts per network, add and pause controls, isolated simulation (persistence updated in U8) | Duplicate, paused and invalid destinations rejected |
| P2 | Simulated scheduling, delivery, cancellation, rate limits and manual retries | Clock jumps, overlapping slots and replay checked |
| P3 | Views, likes, sample comments, replies and follower gains | Time progression and fixed reporting windows checked |
| P4 | Platform comparison, account filter and top posts | Aggregate rates and immature cohorts checked |
| P5 | Local nearest-neighbor model with editable opening and time | Per-account learning, minimum sample size and validation checked |
| P6 | [Engine tests](../apps/web/test/social-simulation.test.mjs), mobile user flow and staging verification | No API or provider requests during browser simulation. Staging board version unchanged |
| P7 | Network checklist and guided destination setup | Manual TikTok path and disabled staging connection controls checked. Live acceptance remains open |

Build, lint, type checks, 17 web logic tests and 11 browser tests passed. The simulation intentionally stays separate from PostgreSQL. Real OAuth, provider behavior, customer data handling and measurable editorial improvements remain subject to the [readiness gates](social-readiness.md).

## Demo usability review · 30 Dec 2026 MYT

[Demo Mode](social-demo.md) now has a sample shortcut, account selection controls, a destination preview, reversible AI edits, immediate or scheduled delivery and filtered results. The activity shortcut opens analytics without seeded history. Verified the browser flow at widths from 320 to 1280 pixels. All 12 social browser checks and 17 logic tests passed, along with build, lint and type checks.

## U1–U10 · Social workspace · 30 Dec 2026 MYT

Implemented for offline use. See the [operating guide](social-operations.md#social-workspace) and [Demo Mode guide](social-demo.md).

| Phase | Delivered | Verification |
| --- | --- | --- |
| U1 | Overview with filters, account health, drafts, reminders, inbox and organic results | Synthetic eight-account dashboard |
| U2 | Shared platform icons, grouped navigation, dashboard shortcuts and redesigned sign-in | Desktop and mobile staging |
| U3 | Weekly MYT grid, drag or tap, explicit confirmation | Collision, stale, approved and experiment guards, mobile edits and desktop drag |
| U4 | Independent account copy, time and approximate platform previews | Variant isolation and edited prompt tests |
| U5 | Topic media import, preview and manual attachment | PNG upload through the test API, owner access, MP4 read and recovery checks |
| U6 | Brand-scoped campaigns, reassignment, counts and organic performance | Mixed-brand rejection, filtering and recovery |
| U7 | Optional model prompts for captions, tags and weekly ideas. Local quick tags were removed in SPEC-023. | Edited prompts, aggregate-only weekly request and disabled sending without a model |
| U8 | Browser-local demo replay, reset and stale-tab warning | Full browser restart, separate tab and reset checks |
| U9 | Responsive controls, focus outlines and keyboard-accessible alternative to dragging | Widths 320, 390 and 1280, browser interaction checks |
| U10 | Review of persistence, validation, user consent and schedule safeguards | Lint, type checks, production build, 1,019 API and 1,050 web tests. All 13 Social Studio browser tests rerun after preview refinements |

Field validation remains open. Use synthetic data until live testing is separately approved. A useful next trial is to prepare a campaign across four networks, revise one caption, move a reminder and check whether another operator can find the media and explain which deliveries are manual.

### Offline campaign validation · 30 December 2026 MYT

[Seven-day browser trial and results](social-demo.md#seven-day-campaign-trial--30-december-2026-myt) passed for all eight demo destinations with simulated recovery and complete measurement windows. The follow-up group retry is covered by V1. Live acceptance remains open.

## V1–V5 · Demo campaigns · 30 December 2026 MYT

Completed in [Demo Mode](social-demo.md#campaign-tools). All actions stay in the browser with no provider or owner API calls.

| Phase | Delivered | Evidence |
| --- | --- | --- |
| V1 | Confirmed selection of failed deliveries | Cancelled confirmation, eight retries together, paused and occupied slots rejected |
| V2 | Measurement progress and next result time | Eight measured and 48 awaiting the full week, then 56 measured |
| V3 | Named campaigns and comparison | Independent activity scope and two campaigns under the same account filter |
| V4 | Multi-caption scheduling and per-caption scenarios | Seven captions on eight accounts, replay and atomic conflict rejection |
| V5 | Campaign performance CSV | Platform and total rows, quoted names, account and window filters |

[Browser trial](../apps/web/test/social-campaign.mjs) passed alongside 19 logic tests, 13 browser regressions, lint, type checks and production build. Provider behavior and real performance remain untested.

## V1–V5 · Owner workspace rollout · 30 December 2026 MYT

Implemented [owner campaign operations](social-operations.md#owner-campaign-workflow) on the versioned PostgreSQL board. V1 reschedules confirmed failures as manual reminders with fresh individual approval required for live delivery. V2 separates waiting, ready and measured windows. V3 and V5 compare named campaigns and export account summaries and comparable organic groups. V4 supports atomic draft or reminder batches with account-specific edits.

Verified lint, types, production build, 1,021 API tests, 14 social browser tests, the [temporary PostgreSQL table check](social-stage.md#optional-campaign-storage-check), unchanged stage fixtures and the seven-day demo regression. No external publication or provider acceptance testing.

## W1–W10 · Integrated AI video and social campaigns

Choose **Create AI video** or **Campaigns → Add AI video**. Keep the brand, campaign, selected accounts, captions and proposed time in a saved draft while production runs. Reuse the [topic production workflow](MASTER-PLAN.md) and [motion workflow](specs/SPEC-016-motion-clips.md). The media library distinguishes original imports, generated scenes and linked productions. Each social handoff references a reviewed cut.

| Phase | Deliverable | Acceptance check |
| --- | --- | --- |
| W1 | Save a campaign draft and create or link a Video or Both topic | Reopening either workspace restores the correct draft and destinations |
| W2 | Connect the video library, resumable uploads, thumbnails, duration and rights | Imported footage, generated scenes and approved cuts are distinguishable |
| W3 | Draft a script, opening, scene directions and call to action from the reviewed brief | Creator can edit or reject suggestions without losing the existing storyboard |
| W4 | Generate individual scenes from approved stills with Wan via ComfyUI. Evaluate text-to-video separately | Review inputs, rights, destination and estimated cost before generation. Retry one scene or retain the still |
| W5 | Combine generated scenes and uploaded clips with narration, trimming and editable timed subtitles | Preview the assembled cut and correct timing without regenerating unrelated scenes |
| W6 | Create 9:16, 1:1 and 16:9 renditions with crop, cover and subtitle placement controls | Preview and approve each final rendition. Show failures and preserve earlier cuts |
| W7 | Return the approved cut to the originating draft and select a rendition, caption and time per destination | Pin revision and render identity. Source changes require review. Bulk scheduling creates reminders only |
| W8 | Compare campaign performance by video version and platform | Separate missing measurements from zero and show completion, interactions and generation costs where known |
| W9 | Extend network delivery where supported, with manual export available | Recheck rights, identity, revision and approval before sending. Reconcile uncertain outcomes |
| W10 | Verify offline workflow and separately track provider acceptance | Exercise a synthetic four-network campaign, cancellation, worker failure, reload, stale approvals and duplicate prevention |

The offline trial uses synthetic Studio steps, renders a vertical cut and schedules reminders for four destinations. No generation request grants permission to publish.

### Workspace rollout and remaining validation

The [AI video guide](social-video.md) covers the owner workspace. W1–W3 link campaign drafts, topics, resumable MP4 import and the existing guided Studio. W4–W5 reuse the model and worker consent flows for scenes, voice and reviewed cuts. W6–W8 add FFmpeg framing and trimming, WebVTT placement, cover selection, versioned approval and per-destination reporting. W9 extends the Instagram Reel eligibility check to the exact approved rendition. Facebook, X and TikTok videos remain manual. W10 includes the [synthetic four-destination test](../apps/web/test/social-video-smoke.mjs) and a PostgreSQL transaction check.

Open validation includes real worker and model output, GPU cost and provider acceptance. Costs are entered by the owner. Wan supports animation of approved stills. Text-to-video evaluation and additional network adapters remain future work. No generation or publishing credentials are needed for the synthetic tests.

Lint, types, build and 1,025 API tests passed. The full web run passed 1,052 of 1,053 tests. One editorial confirmation click timed out and all 25 tests in that file passed on an isolated rerun. The separate FFmpeg browser test and PostgreSQL temporary-table check passed.
