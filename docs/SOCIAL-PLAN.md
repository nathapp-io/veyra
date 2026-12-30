# Social studio master plan

Owner Codex • Started 30 Dec 2026 MYT • [Studio roadmap](MASTER-PLAN.md)

Goal — Manage several accounts per network and brand from a single topic through review, distribution, measurement and conversation. Preserve the existing private workflow. A manual posting reminder and a provider-confirmed publication are distinct outcomes.

## Tracking rules

Work in dependency order. A local test proves only the local behavior. Record live acceptance separately with sanitized evidence, operator, date and next action. Never count a simulated success as a publication. No blanket posting, messaging or model permission follows from this plan.

| ID | Deliverable | Depends on | Acceptance | Status |
|---|---|---|---|---|
| S1 | Accounts, plans and calendar | Studio revisions | Two brands, repeated networks, independent copy, time, pause, cancel and manual receipt | Local workflow tested |
| S2 | Owner, OAuth and scheduler | S1 | Durable replay protection, stale-source hold, reauthorization, crash recovery, secrets excluded from archives | Local persistence, owner and simulated dispatch tested. Live renewal and recovery drill open |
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
| S2 | [Persistence](../apps/api/test/social-database.mjs), [owner access](../apps/api/test/social-owner.mjs), [grants](../apps/api/test/social-grants.test.mjs) | Operator to test grant expiry, revocation and a stopped-worker restore on a separate deployment. Consider background renewal before long-range scheduling. |
| S3 | [Delivery tests](../apps/api/test/social-providers.test.mjs), [connection guide](social-grants.md) | Operator to verify eligible Pages, professional accounts and immutable media hosting. Require separate consent for each test. |
| S4 | [Budget and ambiguous response tests](../apps/api/test/social.test.mjs) | Operator to confirm X billing limits. Keep TikTok manual unless eligible for another method. |
| S5 | [Import and counts](../apps/api/test/social-sync.test.mjs) | Compare native counts and links with a manually requested sync. Historical 24h and 7d figures remain manual. |
| S6 | [Mock completion](../apps/api/test/social-owner.mjs) | Evaluate usefulness on approved, redacted measurements. Keep replies, caption suggestions and timing advice editable. |
| S7 | [Reply tests](../apps/api/test/social-sync.test.mjs), [data handling](social-sync.md) | Define retention and deletion policy before sync. Verify identity, visibility and reply receipt with an authorized test thread. No DM automation. |

30 Dec · Ruling: the scheduler runs inside the API independently of rendering. This reduces service setup but requires the API host to stay awake. The social owner key protects social routes only. Live actions require an eligible source revision and an explicit account confirmation. Short-lived grants constrain live scheduling. Private backups omit the planner.

30 Dec · Local evidence includes migration 0020 on disposable PostgreSQL, reconnect across database clients, stale-writer rejection, owner access enforcement and consent-gated fake model completion. Provider credentials and personal media were not used.

## Verification · 30 Dec MYT

- Build, lint, type checks and all new social tests passed. The mobile browser walkthrough used the built web app and Fastify injection with synthetic records. The final owner and storage checks used a disposable database. No production database was migrated.
- The parallel regression run timed out under load. The reduced-concurrency API suite on Node 24 passed 976 of 978. Both storage diagnostics passed separately, including a focused 55-test run. The web suite on Node 26 passed 1,019 of 1,021, including Social studio. Two existing storyboard tests exceeded Playwright's 10-second fill deadline with 4,001 and 4,200 characters. Their assertions passed in temporary copies using a 60-second fill deadline. Original tests remain unchanged.
- Follow up on long-text entry timing in storyboard-save and storyboard-timing. Keep the full suite marked incomplete until both pass at their normal deadlines. Grant recovery and dispatch tests cover disconnect during Reel processing, replay after restore with the separate vault intact, pause, cancellation, budget exhaustion and lost responses.
