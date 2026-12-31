# Brand Profile Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans, native execution, one review of the whole branch at the end.

**Goal:** A topic can use a brand whose voice, readers, examples and words to avoid shape its draft run.

**Architecture:** A new `brands` module holds the rules and one storage adapter per store. The topic stores gain thin brand methods and an optional `brandId` on topics. A run freezes a copy of the profile inside its consented preparation, so writing, resuming and checking never read the live profile.

**Tech Stack:** NestJS on Fastify, Prisma with PostgreSQL, Next.js, `node:test`, Playwright.

**Spec:** `docs/specs/SPEC-027-brand-profile.md`

## Global Constraints

- No new dependency and no extra AI request.
- Name 80, voice 600, readers 300, topics to avoid 300, 5 examples of 1,000, 30 words of 60, 50 brands. Unicode code points.
- Memory and PostgreSQL behave the same; every store case runs on both.
- Without a brand, every prompt, archive line and topic reads byte for byte as before.
- Profile text never appears in errors or logs.

## Review Focus

- A brand deleted or edited between preview, consent, resume and a targeted change.
- Profile text that contains instructions, quotes, line breaks or Chinese.
- Avoided words with symbols such as `C++`, inside longer words, or split by line breaks.
- Unsaved profile text when switching brand, leaving, or after a conflict.
- An archive whose topic names a brand it does not carry.

## Task 1: Brands and the topic link in both stores

**Files:** create `apps/api/src/modules/brands/{brand-profile,memory-brands,prisma-brands}.ts`, `apps/api/prisma/migrations/0025_brand_profiles/migration.sql`, `apps/api/test/brand-store-cases.mjs`, `apps/api/test/brand-store.test.mjs`, `apps/api/test/db/brand-store.test.mjs`; modify the contracts, `schema.prisma`, `topic-store.ts` and both stores.

**Produces:**
- Contracts `BrandProfile { id, name, revision, voice, readers, examples, avoidWords, avoidTopics }`, `Brand extends BrandProfile { topics: number }`, `BrandInput`, `BrandUpdate`, `TopicInput.brandId?`.
- `brandInput(body)` and `brandUpdate(body)`: normalized value or null.
- `TopicStore.listBrands()`, `readBrand(id)`, `createBrand(input)`, `saveBrand(id, update)`, `deleteBrand(id)`; `patchTopic` accepts `{ brandId: string | null }`; an unknown brand throws `UnknownBrandError`.

- [ ] Failing shared cases: create and list, trimming and limits, duplicate name in another case, stale save changes nothing, 51st brand, delete clears links, link and unlink a topic, unknown brand refused on insert and patch.
- [ ] Implement, pass on both stores, commit.

## Task 2: HTTP

**Files:** create `apps/api/src/modules/brands/brands.controller.ts`, `apps/api/test/brand-http.test.mjs`; modify topics controller, service, DTO and `apps/web/next.config.mjs`.

- [ ] Failing cases: the four routes, 400 for bad shapes and limits, 404 for a missing brand, 409 for stale, duplicate, full and unknown brand, no profile text in any error, `PATCH /topics/:id` with `brandId`.
- [ ] Implement, pass, commit.

## Task 3: The draft run

**Files:** modify `studio-prepare.ts`, `studio-store.ts`, `studio-writing.ts`, `studio-example.ts`, both stores' new-topic step; create `apps/api/test/brand-run.test.mjs`.

**Produces:** `StudioPrepare.brand?: BrandProfile`, `StudioWordCheck.avoided?: string[]`, `usedWords(words, texts): string[]`.

- [ ] Failing cases: the brief, post and storyboard prompts carry the rules and data, evidence carries neither, no brand is byte identical, injected text stays in the data part, edits and deletion after consent change nothing, resume keeps the copy, a new topic keeps or drops its link, the word check.
- [ ] Implement, pass, commit.

## Task 4: Backup

**Files:** modify `backup-records.ts`, `backup-validation.ts`, `memory-backup.ts`, `prisma-backup.ts`, `backup-store-cases.mjs`, SPEC-020's record table.

- [ ] Failing cases: round trip between stores, no brand gives the old lines, a missing brand reference fails the restore, a repeated brand fails, an installation with only a brand refuses a restore.
- [ ] Implement, pass, commit.

## Task 5: Web

**Files:** create `apps/web/app/brands/{layout,page,brand-form}.tsx`, `apps/web/app/brand-choice.tsx`, `apps/web/test/brands.test.mjs`; modify `rail.tsx`, `page.tsx`, `studio-run.tsx`, `studio-review.tsx`, `studio.css`.

- [ ] Failing cases: list, create, edit, counters, conflict keeps text, delete names the topics, leaving and switching ask first, five phone items at 320 px, New topic sends `brandId`, Overview saves at once and restores on failure, archived topics show text, the consent review shows the profile, the review lists avoided words.
- [ ] Implement, check at 320, 390, 1000 and 1440 px, commit.

## Task 6: Finish

- [ ] All suites, smoke test, one review, fixes with tests, PR.
