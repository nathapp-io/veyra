# Automatic Reminders Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans, native execution, one review of the whole branch at the end.

**Goal:** An approved Post becomes one planned post per chosen account, with a reminder when every check is fine.

**Architecture:** A brand's standing consent gains an optional part with accounts, hour and posts a week. Approving a Post writes one record for its topic in the same transaction. A service looks once a minute, claims the oldest due record, sends one request, stores the answer, and then plans the posts on the Social board in one save. The Review page and Telegram read counts derived from the board and the records.

**Tech Stack:** NestJS, Prisma, Next.js, `node:test`, Playwright.

**Spec:** `docs/specs/SPEC-034-auto-reminders.md`, approved by William on 1 January 2027.

## Global Constraints

- 1 to 6 accounts on X or Facebook; hour 8 to 21, default 20; 1 to 7 posts a week, default 3; at most 10 requests a day for a brand; five minutes after the approval; 14 days ahead; Malaysia time, weeks from Monday.
- One request for each topic, ever. Nothing is repeated by itself.
- No code in this branch creates `Delivery.dispatch`.
- One additive migration, `0028_auto_reminders`: `topic_posts`. Not in backups.
- `AUTOMATIC_INPUTS` and the consent rows of `Draft only` brands stay as they are.
- Offered only with PostgreSQL and the social owner key.
- Errors and logs name ids, counts and check names only.

## Review Focus

- The level turned off and on again while an old approval waits: the old one must not be sent.
- The process dies after the board was saved and before the record was closed: no second set of posts.
- Two processes place the same answer, or the creator adds a post in the same moment.
- A record in `sending` whose process is gone: listed as failed, never sent again.
- Lock order: automation lock, then topic. An approval takes only the topic lock.

## Tasks

### Task 1: Rules and storage

**Files:** `packages/contracts/src/index.ts`, `social.ts`; create `apps/api/src/modules/reminders/reminder-rules.ts`; `automation/standing.ts`, `memory-automation.ts`, `prisma-automation.ts`; both stores' `recordDecision`; migration; `automation.service.ts` (`agree` keeps the part for the same consent and model, the pause counts version requests); tests `reminder-cases.mjs` for both stores, `reminders.test.mjs`.

**Produces:** `ReminderChoice`, `TopicPosts`, `levelOf(row, now, provider)`, `freeTime(posts, account, choice, now)`, `ReminderStore` with `listTopicPosts()` and `changeTopicPosts(topicId, change)`; `Delivery.auto`.

- [ ] Tests first: an approval is recorded once with its time and only while the level is on; a skip before or after it; off and on again; `freeTime` on a taken day, a full week, across a year end and with no free day.

### Task 2: Service

**Files:** create `reminders/reminders.service.ts`, `reminders.controller.ts`, `social/sources.ts` (`isCurrent`, moved from the controller); `social/versions.ts` exports `versionsPrompt` and `readVersions`; `social/board.ts` op `read`; `social/archive.ts`; `social/dispatch.ts`; `app.module.ts`; `next.config.mjs`.

**Produces:** `GET /social/reminders`, `POST /social/reminders` with `op` `agree`, `off` or `dismiss` (owner key); `GET`, `PUT /topics/:id/reminders`; `GET /reminders/waiting` (counts only, no key).

- [ ] Tests first: every acceptance line of the spec that names a request, a crash, a check, a time or a race.

### Task 3: Notices

**Files:** `notices/notice-rules.ts`, `notices.service.ts`; `notice-cases.mjs`.

**Produces:** kinds `due`, `unread`, `unwritten`; `due` skips the five minutes and ends after 24 hours.

### Task 4: Pages

**Files:** create `apps/web/app/social/auto-reminders.tsx`, `apps/web/app/topic-posts.tsx`, `apps/web/app/review/social-line.tsx`; `social/navigation.tsx`, `page.tsx`, `queue.tsx`; `outputs.tsx`, `studio-review.tsx`, `brands/automatic-work.tsx`, `review/page.tsx`; test `auto-reminders.test.mjs`.

### Task 5: Finish

- [ ] Every suite, both stores, the migration rehearsed on a temporary copy of real data, guide in `docs/social-operations.md`, one review, fixes with tests, PR.
