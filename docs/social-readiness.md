# Social Studio readiness review · 30 Dec 2026 MYT

**Decision — keep pilots offline.** Local testing supports continued private evaluation. No live account, provider permission, model quality or financial outcome was validated.

## Findings and corrections

| Priority | Finding | Correction and evidence |
|---|---|---|
| High | A public reply could proceed with a stale connection or comment if the account was paused, disconnected or edited during the database write that reserves delivery. | [Reply handling](../apps/api/src/modules/social/sync.controller.ts) rechecks the saved reservation, account, comment and grant after the write. [Three regression cases](../apps/api/test/social-sync.test.mjs) reproduced the issue before the fix. Each now makes zero provider writes and preserves the draft. |
| Medium | A sync accepted against an unchanged account could discard the fetched data because it advanced an older browser version. | Save against the snapshot read by the server. A disposable PostgreSQL check preserved a previous unrelated edit and rejected a pause committed during the simulated fetch. |
| Medium | Importing while a publication awaited its receipt could create a second record. A manually entered link could also duplicate a provider receipt with a www prefix or trailing slash. | Block sync while that account has a delivery in progress. [Receipt checks](../apps/api/src/modules/social/board.ts) compare normalized link variants. Regression tests cover account isolation and duplicate import. Existing duplicates still need manual review. |
| Medium | The [Studio change fixture](../apps/api/test/studio-changes.test.mjs) destroyed its worker before driving it manually. A wait for a post could loop indefinitely. | Disable the automatic polling hook in this fixture and bound the wait. Keep production shutdown behavior intact. All 32 fixture tests passed. |

An operation already submitted to a provider cannot be recalled by pausing locally. Database and provider operations are separate. If a submission or receipt is ambiguous, verify it on the native platform before taking further action. A provider edit is visible locally only after synchronization.

## Coverage and remaining gates

| Area | Local evidence | Required before wider use |
|---|---|---|
| S1–S2 | Brand and account filtering, version conflicts, scheduled reminders, approval checks, paused recovery, owner authentication and worker status | Keep the application on loopback. Rehearse access controls, vault separation, backup retention and alerts in the intended deployment. |
| S3–S4 | Synthetic grant renewal, provider adapters, identity checks, retry handling, duplicate checks and spend reservations | Require explicit authorization per test identity and action. Confirm current permissions, billing and receipts with approved accounts. TikTok remains manual. |
| S5–S7 | Synthetic recent imports, immutable measurement windows, consent-gated model double, reply cancellation and ambiguous outcomes | Define customer data retention and deletion. Verify bounded imports and comment handling separately before any public write. |
| L1–L2 | MYT cohorts, missing values, incomparable metrics, sparse samples, held-out weeks and retention trade-offs | Check attribution and interaction definitions against approved data. |
| L3–L4 | Topic duplicate checks, transactional acceptance, experiment assignments, locked plans, confounders and remapped recovery | Review editorial quality and test comparable pairs. An observed direction cannot establish causality. |
| L5 | Remaining budget, account frequency, lock, dismissal, undo, local export and comparison | Compare matched manual and assisted weeks. Track time, corrections, cost per meaningful interaction and video completion. Return to manual planning if results worsen. |

## Local verification

- Build, lint and type checks passed. All 1,016 API tests passed with three concurrent test workers.
- Disposable PostgreSQL checks covered fresh migration through 0023, upgrade from a populated 0020 planner, isolation between writes, rollback, owner access, a simulated model request, and two-schema archive restore. The test container was stopped.
- See the [master plan](SOCIAL-PLAN.md), [operations guide](social-operations.md) and [sync procedures](social-sync.md) for operator steps and outstanding acceptance work.
- The combined run exposed the worker fixture failure and one timeout opening the motion media library. After correcting the fixture, the separate web suite passed all 1,039 tests with six concurrent workers and unchanged deadlines, including the motion case and both storyboard suites. The full API and web results come from separate runs.
