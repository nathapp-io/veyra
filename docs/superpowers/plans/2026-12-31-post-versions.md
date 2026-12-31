# Post Versions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans, native execution, one review of the whole branch at the end.

**Goal:** One reviewed request writes a version of the starting copy for each chosen account.

**Architecture:** `versions.ts` in the API's social module builds the request, holds each preview in memory and checks the answer. The Social controller only authorizes and passes the board. The composer keeps versions beside its captions and never writes one by itself. Length is computed in the browser because it follows typing.

**Tech Stack:** NestJS, Next.js, `node:test`, Playwright.

**Spec:** `docs/specs/SPEC-028-post-versions.md`

## Global Constraints

- 1 to 6 accounts of one brand, copy up to 10,000 characters, answer up to 16,000, preview valid for ten minutes.
- One confirmation sends at most one request. No automatic retry.
- No new dependency, table or column. Draft run requests stay byte identical.
- Copy, profile text, account names and ids never appear in errors or logs. Names and ids never reach the model.

## Review Focus

- Two confirmations at once, a confirmation after an account changed, and an unreadable answer.
- Links beside Chinese text or punctuation, numbers inside links, and `1,000` against `1000`.
- Joined emoji, flags and accents in the X count.
- Versions of accounts that are unchosen, paused or in another brand by the time they arrive.
- Use, edit, undo in every order, and `Use all` over edited captions.

## Tasks

### Task 1: Hashtags in the profile

`BrandGuide.hashtags?: string[]`, absent when empty. `brandInput` and `brandUpdate` accept the optional key, add a missing `#`, keep a tag once whatever its case, and refuse a tag without a letter. Draft runs drop the field. Backups carry it. The brand form edits it, one per line.

- [ ] Failing cases, implement, commit.

### Task 2: The request and its checks

**Produces:** contracts `VersionsInput`, `VersionsPreview`, `PostVersion`; `versionFacts(copy, text)` for numbers and links; class `PostVersions` with `preview(board, body)` and `send(board, body)`; routes `POST /social/versions/preview` and `POST /social/versions` with their rewrites.

- [ ] Failing cases, implement, commit.

### Task 3: The composer

`caption-length.ts` with `captionNote(network, text)`; `versions.tsx` with the review dialog and the version beside a caption; composer state for versions and undo.

- [ ] Failing cases, implement, check at 320, 390, 1000 and 1440 px, commit.

### Task 4: Finish

- [ ] All suites, smoke test, operations guide, one review, fixes with tests, PR.
