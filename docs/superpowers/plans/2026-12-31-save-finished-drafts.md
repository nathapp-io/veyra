# Save Finished Drafts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans, native execution, one review of the whole branch at the end.

**Goal:** A finished run is saved after its cited quotes are checked, without a new AI request.

**Architecture:** One pure module resolves what the current drafts cite against the topic's sources and claims. A read returns that list to the run review. The existing save action takes the checked quotes instead of a snapshot and claim ids, resolves the list again inside its transaction, records evidence and brief, then saves as before. The page never decides what a quote matches.

**Tech Stack:** NestJS, both topic stores, Next.js, `node:test`, Playwright.

**Spec:** `docs/specs/SPEC-030-save-finished-drafts.md`

## Global Constraints

- No AI request, table, column or dependency.
- Everything a save records happens in one `studioReviewTransaction`. A refusal records nothing.
- A quote bound to a topic claim is only ever covered by that claim. An unbound quote may be covered by any claim of the same source that contains it.
- Only a quote named in the confirmation is verified. Claim text at most 1,000 characters, source link at most 2,048, direction at most 4,000, as the Research and Brief forms allow.
- Errors never repeat quotes, links or draft text.

## Review Focus

- A quote inside another, the same quote in two drafts, and the same quote from two sources.
- A claim that is disputed while another claim holds the same quote.
- Evidence or a saved head that changes between the read and the confirmation.
- A Post saved while the run still makes its video, and approval after either kind of save.
- Ticks across a refresh, a refused save and an uncertain answer.

## Tasks

### Task 1: The list of quotes

**Files:** `packages/contracts/src/index.ts`; create `apps/api/src/modules/topics/studio-evidence.ts`; test `apps/api/test/studio-evidence.test.mjs`.

**Produces:**
- `StudioQuote { claimId: string | null; citation; title; quote; usedBy: StudioOutput[]; state: "new" | "open" | "verified" | "disputed" | "long"; newSource: boolean; inBrief: boolean }`
- `StudioEvidence { topicId; runId; version; quotes; direction; blocked: "topic" | "saved" | "stopped" | "writing" | null }`
- `citedQuotes(run, research): StudioQuote[]`

- [ ] Failing cases, implement, commit.

### Task 2: Read and save

**Files:** `studio-review.ts`, `studio.controller.ts`, `next.config.mjs`; tests in `studio-review-cases.mjs` (both stores) and `studio-review.test.mjs`.

**Produces:** `GET topics/:id/studio/runs/:runId/evidence`; `StudioSaveAction { quotes: StudioQuoteRef[]; outputs; jobId }` with `StudioQuoteRef { claimId; citation; quote }`, in place of `snapshotId` and `confirmedClaimIds`.

- A brief is confirmed when anything was recorded or the current one lacks a needed claim. Its direction is the drafted main answer.
- A save adopts the evidence as it is afterwards. An approval still never does.
- When evidence changed, the topic's title, format and style must still equal those the run was prepared from. A renewal records them, because a run can be restyled on its own.

- [ ] Failing cases, implement, both stores, commit.

### Task 3: Check the evidence

**Files:** create `apps/web/app/studio-evidence.tsx`; modify `studio-review.tsx`, `studio.css`; tests in `studio-review.test.mjs`.

- [ ] Failing browser cases: list, links, ticks, what is left, confirmation, refusal, uncertain answer, leaving, keyboard, 320 to 1440 px.
- [ ] Implement, look at screenshots, commit.

### Task 4: Finish

- [ ] All suites, a run from a temporary copy of real data saved without a model key, guide lines, one review, fixes with tests, PR.
