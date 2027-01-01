# Draft Only Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans, native execution, one review of the whole branch at the end.

**Goal:** Veyra starts drafts for picked topics under a standing consent for each brand, and stops when told.

**Architecture:** Pure rules decide what a consent allows and whether a pick may start. Both stores keep consents and picks in two new tables and start an automatic run under one lock that repeats those rules. A scheduler looks once a minute. The existing runner asks before every AI request whether the standing consent still holds, so no run has to be changed when a brand is turned off.

**Tech Stack:** NestJS, Prisma, Next.js, `node:test`, Playwright.

**Spec:** `docs/specs/SPEC-031-draft-only.md`

## Global Constraints

- Off is the absence of a stored consent. Nothing starts without one.
- 1 to 10 drafts a day, end date 1 to 90 days ahead, 8 requests for each run, at most five unsaved automatic drafts, one written at a time.
- The day starts at midnight Malaysia time.
- One additive migration: `brand_automation` and `topic_picks`. Neither is in a backup.
- Runs started by hand send and store exactly what they do today.
- Errors and logs name ids and counts only.

## Review Focus

- Two processes, a restart, or a turn-off between the check and the start.
- A run that waits for its example while its brand is turned off, paused, ended, deleted or given a new consent.
- The daily count around midnight, and after a run was stopped or its topic archived.
- A creator who renews an automatic run by hand: from then on the usual consent rules apply.
- A pick whose topic changed brand, was archived, or gained a run or a saved Post.

## Tasks

### Task 1: Rules and storage

**Files:** `packages/contracts/src/index.ts`; create `apps/api/src/modules/automation/standing.ts`, `memory-automation.ts`, `prisma-automation.ts`; migration `0026_draft_only`; both stores; tests `automation-rules.test.mjs`, `automation-store-cases.mjs` for both stores.

**Produces:** `StandingConsent`, `AutomaticRun`, `mayStart`, `standingState`, `dayStart`; `AutomationStore` with `listStanding`, `changeStanding`, `listPicks`, `setPick`, `listAutomaticRuns`, `startAutomatic`; `StudioRun.auto`.

### Task 2: Scheduler and fence

**Files:** create `automation.service.ts`, `automation.controller.ts`; `studio-runner.ts`, `studio-prepare.ts`, `app.module.ts`, `next.config.mjs`; test `automation.test.mjs`.

**Produces:** `GET /automation`, `DELETE /automation`, `GET /brands/:id/automation/terms`, `PUT`, `DELETE /brands/:id/automation`, `POST /brands/:id/automation/continue`, `GET`, `PUT /topics/:id/automation`; `RunView.automatic`, `RunProgress.auto`.

### Task 3: Pages

**Files:** create `apps/web/app/use-automation.ts`, `brands/automatic-work.tsx`, `topic-pick.tsx`; Brands, Overview, New topic, run and Review pages; test `automation.test.mjs`.

### Task 4: Finish

- [ ] Every suite, migration rehearsed on a temporary copy of real data, scheduler exercised there with a synthetic model, guide, one review, fixes with tests, PR.
