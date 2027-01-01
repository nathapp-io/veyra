# Ready to Post Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans, native execution, one review of the whole branch at the end.

**Goal:** Every planned post shows what is fine, what to look at and what must be fixed, and labeled media never leaves Veyra without its label.

**Architecture:** Pure rules judge a caption. A reader adds what Veyra knows about the source, the cut and the media, and never lets one unreadable post hide the others. Results come from a separate `GET /social/ready`, so the planner itself stays as fast and as reliable as today. The same rules form a gate that runs when a live delivery is approved and again just before it is sent.

**Tech Stack:** NestJS, Next.js, `node:test`, Playwright. No new dependency and no migration.

**Spec:** `docs/specs/SPEC-033-ready-checks.md`

## Global Constraints

- Only `fix` blocks, and only live publishing. Reminders and posting by hand are never blocked by a check.
- A check that could not run is `unknown`, never `fine`.
- The label starts on for Veyra's narration or a generated scene. Switching it off needs a reason of at most 200 characters.
- A setting or description counts only for the media it was given for.
- Logs name ids and checks, never a caption, description or reason.
- No AI request and no real provider request.

## Review Focus

- A label that is lost between approval, a retry, the two Instagram steps and a changed cut.
- A post whose source, cut or media file cannot be read: the list and the send gate.
- Old posts and backups without the new fields, and a backup with malformed ones.
- Many posts: one read of each source, and no repeated caption work.
- Captions in Chinese and Malay, emoji, and a caption that uses brackets or asterisks on purpose.

## Tasks

### Task 1: Caption rules

**Files:** create `apps/api/src/modules/social/caption-limits.ts`, `ready-rules.ts`; `packages/contracts/src/social.ts`; test `social-ready.test.mjs`.

**Produces:** `captionChecks(network, text)`, `factCheck(source, text)`, `repeatCheck(text, others)`, `missingCaptionWords(lines, vtt)`; `ReadyCheck`, `ReadyMedia`, `ReadyPost`.

### Task 2: Reader, settings and gate

**Files:** create `ready.ts`; `board.ts`, `archive.ts`, `social.controller.ts`, `dispatch.ts`, `providers.ts`, `next.config.mjs`.

**Produces:** `readyPosts(topics, board, stale, now)`, `sendGate(topics, post, network)`; changes `label` and `describe`; `ProviderInput.aiLabel`.

### Task 3: Pages

**Files:** create `apps/web/app/social/ready.tsx`; `queue.tsx`, `page.tsx`, `composer.tsx`, `workspace.css`; test `social-ready.test.mjs`.

### Task 4: Finish

- [ ] Every suite, guide, one review, fixes with tests, PR.
