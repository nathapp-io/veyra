# Review Queue Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans, native execution, one review of the whole branch at the end.

**Goal:** One page lists every decision that waits in the topics and links to where it is made.

**Architecture:** The shared topic progress read gains four optional facts in both stores. A pure function turns topics and progress into ordered rows. The page renders those rows and keeps skips in the browser. Nothing is written to the API.

**Tech Stack:** NestJS, Prisma raw query, Next.js, `node:test`, Playwright.

**Spec:** `docs/specs/SPEC-029-review-queue.md`

## Global Constraints

- One read for all topics, no table, no dependency, no AI request.
- New progress fields are optional and carry ids, counts and flags only. Never claim text, script, note or reason.
- Memory and PostgreSQL return the same rows.
- A failed or partly unreadable read never says that nothing waits.
- `/` stays the topic library. The phone bar keeps five items.

## Review Focus

- A cut whose script is not approved, whose newer render is still running, or whose evidence changed.
- A run held back because the creator saved by hand, with every output saved or with one still missing.
- An example that waits, against a run that is blocked for another reason.
- Skips when the browser refuses storage, holds damaged data, or another tab wrote in between.
- An unreadable row beside readable ones, and a topic archived between the two reads.

## Tasks

### Task 1: Facts in the shared read

**Files:** `packages/contracts/src/index.ts`, `studio-store.ts`, `topic-storage.module.ts`, `prisma-topic.repository.ts`; tests in `studio-store-cases.mjs`, `research-cases.mjs`, `cut-review-cases.mjs`, which run against both stores.

**Produces:**
- `TopicProgress.openClaims?: number`, absent at zero
- `OutputProgress.cut?: { id: string; status: "Approved" | "Changes requested" | null }`, the newest finished render of the latest storyboard
- `RunProgress.example?: true`, `RunProgress.held?: true`, `RunProgress.mark?: string` as `generation.version`

- [ ] Failing cases, implement, commit.

### Task 2: What waits

**Files:** create `apps/web/app/progress-row.ts` (`validProgress`, moved from `topic-progress.tsx`) and `apps/web/app/review/waiting.ts`; test `apps/web/test/review-queue.test.mjs`.

**Produces:** `waiting(topics: Topic[], rows: Map<string, TopicProgress>): Waiting[]` with `{ key, group, topic, title, text, action, href }`, ordered by group and then by topic. `key` changes when the thing asked about changes.

- [ ] Failing cases for each group and each exclusion, implement, commit.

### Task 3: The page

**Files:** create `apps/web/app/review/page.tsx`, `layout.tsx`, `skips.ts`; modify `rail.tsx`, `page.tsx` (Archive link), `studio.css`; tests in `review-queue.test.mjs`, `shell.test.mjs`, `brands.test.mjs`.

- [ ] Failing browser cases: rows and links, empty, failed, partly unreadable, focus refresh, skip, bring back, reload, refused storage, keyboard, 320 to 1440 px.
- [ ] Implement, look at screenshots, commit.

### Task 4: Finish

- [ ] All suites in parallel parts, PostgreSQL suite, smoke test against real data read-only, README line, one review, fixes with tests, PR.
