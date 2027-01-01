# Telegram Notices Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans, native execution, one review of the whole branch at the end.

**Goal:** Veyra tells the creator on Telegram, in numbers only, when background work starts to wait.

**Architecture:** Pure rules turn the shared progress read and the standing consents into noticeable items with opaque keys, and decide which of them are due. One stored record holds the on or off state and, per item, when it was first seen and whether it was told. A scheduler looks once a minute, claims what it will send under the store's lock, sends, and then confirms or releases the claim. A small client is the only code that knows the token.

**Tech Stack:** NestJS, Prisma, Next.js, `fetch`, `node:test`, Playwright. No new dependency.

**Spec:** `docs/specs/SPEC-032-telegram-notices.md`

## Global Constraints

- Nothing is sent while notices are off or not set up, except a test.
- Wait 5 minutes, 30 minutes between messages, quiet from 22:00 to 08:00 in Malaysia, each item told once.
- Messages hold numbers and fixed words only. Logs, errors and responses never hold the token, the chat or the request address.
- Requests go only to `https://api.telegram.org`, with redirects refused and a ten second limit.
- One additive migration, `0027_telegram_notices`, one row. Not in backups.
- Tests use a local stand-in. No test reaches Telegram.

## Review Focus

- Two processes, a restart, or a turn-off between claiming and sending.
- An item handled, changed or archived while it waits for five minutes, for 30 minutes or for the morning.
- A failed or partial progress read must not count as everything being handled, or old items would be told twice.
- A refused token, a rate limit with a long wait, a hung connection, an answer that is not JSON.
- The rules on the page and on the server give the same answer for the same rows.

## Tasks

### Task 1: Rules and storage

**Files:** `packages/contracts/src/index.ts`; create `apps/api/src/modules/notices/notice-rules.ts`, `memory-notices.ts`, `prisma-notices.ts`; migration `0027_telegram_notices`; both stores; shared rows `packages/contracts/test/waiting-rows.json`; tests `notice-cases.mjs`, `notices.test.mjs`, `db/notices.test.mjs`.

**Produces:** `noticeItems(rows, formats, standing, now)`, `planNotice(state, items, now)`, `noticeText(items)`, `quiet(now)`; `NoticeStore.readNotices()`, `NoticeStore.changeNotices(change)`.

### Task 2: Client, scheduler and routes

**Files:** create `telegram-client.ts`, `notices.service.ts`, `notices.controller.ts`; `app.module.ts`, `next.config.mjs`.

**Produces:** `GET /notices`, `PUT /notices` with `{ on, confirmed? }`, `POST /notices/test`; `TelegramNotices { state: "unset" | "off" | "on" | "problem"; problem: "refused" | "unreachable" | null; example: string }`.

### Task 3: Review page

**Files:** create `apps/web/app/use-notices.ts`, `review/telegram-line.tsx`; `review/page.tsx`, `studio.css`; test `telegram-notices.test.mjs`.

### Task 4: Finish

- [ ] Every suite, migration rehearsed on a temporary copy of real data with the full table comparison, guide, one review, fixes with tests, PR.
