# Social Composer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A compact composer card per account with a live preview, one-button suggestions and a correctable language.

**Architecture:** One new case in the pure `changeBoard`. The account card moves out of `composer.tsx` into its own file with a small menu component. The page's request review learns an optional `use` that turns an answer into a caption.

**Tech Stack:** NestJS, Next.js 16, React 19, TypeScript, `node:test`, Playwright against the built app.

**Spec:** [SPEC-026](../../specs/SPEC-026-social-composer.md)

## Global Constraints

- No database change and no new dependency. `apps/web/app/social/demo` is not touched.
- Nothing is sent to a model without `Send to model`, and nothing is saved by `Use this`.
- No sideways scrolling at 320, 390, 1000 and 1440 px. Controls are at least 44 px high.
- Browser tests need `bun run build` first and wait for the settled page. Synthetic data only.

## Review Focus

- The caption is edited after the request was opened: `Use this` for hashtags adds to the current text (Task 3).
- An answer that repeats hashtags already in the caption: no duplicates (Task 3).
- The language is changed while a post is being composed: the draft survives and the tag follows (Task 1, 2).
- Another tab changed the same account first: the language change is refused, not merged silently (Task 1).
- A menu left open: Escape closes the menu and does not leave the composer (Task 2).

---

### Task 1: Language

**Files:** `packages/contracts/src/social.ts`, `apps/api/src/modules/social/board.ts`, `apps/api/src/modules/social/social.controller.ts`, `apps/api/test/social.test.mjs`, `apps/web/app/social/accounts.tsx`, `apps/web/app/social/languages.ts`, `apps/web/test/social-composer.test.mjs`

**Interfaces:** Produces `{ op: "language"; id: string; language: string }`, and `languageChoices(current?: string): string[]`, the three languages with an unknown current one first.

- [ ] Failing API tests: only the language changes, blank, long and NUL text is refused, an unknown account is refused, and a stale write to the same account answers 409.
- [ ] Implement, run `bun run build --filter=@veyra/api && node --test apps/api/test/social.test.mjs`. Expected: pass.
- [ ] Failing browser tests for the new account list and the Settings choice, then implement.
- [ ] Commit `feat(social): let an account's language be corrected`

### Task 2: Account card

**Files:** Create `apps/web/app/social/account-card.tsx`, `apps/web/app/social/menu.tsx`. Modify `composer.tsx`, `workspace.css`, tests that use the old labels.

**Interfaces:** `Menu({ label, name, items }: { label: string; name: string; items: [string, () => void][] })`. `AccountCard` takes the props of the former `Variant`. Accessible names: `Caption for NAME`, `Time for NAME`, `Improve NAME`, `More for NAME`.

- [ ] Failing browser tests for R1 and R2, then implement, then run the Social suites.
- [ ] Commit `feat(social): give each account a compact card with a live preview`

### Task 3: Use this

**Files:** Create `apps/web/app/social/suggestion.ts`. Modify `shared.tsx`, `page.tsx`, `account-card.tsx`

**Interfaces:** `type Use = { current: () => string; merge: (caption: string, answer: string) => string | null; apply: (caption: string) => void }`, `Ask = (prompt: string, use?: Use) => void`, `adapted(caption, answer)` and `withHashtags(caption, answer)`, both returning `string | null`.

- [ ] Failing unit tests for merging, failing browser tests for R3, then implement.
- [ ] Commit `feat(social): use a suggestion without copying it`

### Task 4: Guide and full check

- [ ] Update `docs/social-operations.md`. Run lint, types, the full suite and the FFmpeg smoke test. Look at the composer at 390, 1000 and 1440 px. Review the branch.
