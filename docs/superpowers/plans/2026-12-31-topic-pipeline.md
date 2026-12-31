# Topic Pipeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The topic overview says what each stage holds and where it stands, and an empty storyboard starts with five scenes.

**Architecture:** A pure module, `app/pipeline.ts`, turns facts into rows. A component, `app/topic-pipeline.tsx`, reads the topic and renders them. The empty storyboard is a change to how `app/outputs.tsx` hydrates its local draft.

**Tech Stack:** Next.js 16, React 19, TypeScript, `node:test` with Playwright against the built app.

**Spec:** [SPEC-025](../../specs/SPEC-025-topic-pipeline.md)

## Global Constraints

- Changes stay in `apps/web` and `docs`. No API, contract, database or dependency change.
- The overview sends GET requests only.
- A row's button keeps the stage name as its accessible name. Contents and state are its description.
- No sideways scrolling at 320, 390, 1000 and 1440 px. Rows are at least 44 px high.
- Tests wait for the settled page and never read an address or state once right after a click.
- Browser tests need `bun run build` first. Synthetic data only.

## Review Focus

- A finished cut whose evidence changed: Preview must not read Approved (Task 1).
- A new render running after an approved cut: Preview says a render is running (Task 1).
- One failed read: the other rows keep their facts (Task 2).
- Leaving an untouched empty storyboard: no discard question (Task 3).
- Plain text chosen, then Reload drafts: the scenes do not come back over it (Task 3).

---

### Task 1: Stage rules

**Files:** Create `apps/web/app/pipeline.ts`, `apps/web/test/pipeline.test.mjs`

**Interfaces:** Produces

- `type StageKey = "research" | "brief" | "post" | "video" | "media" | "narration" | "preview"`
- `type Stage = { key: StageKey; detail: string; state: string | null }`
- `type Facts = { progress?: TopicProgress; research?: { sources: number; verified: number }; video?: VideoFacts | "failed" }`
- `type VideoFacts = { version: number | null; scenes: { count: number; seconds: number } | null; style: Style | null; production: Production | null }`
- `type Production = { preview: PreviewView; takes: number; decision: "Approved" | "Changes requested" | "Pending" | null }`
- `stages(format: Format, facts: Facts): Stage[]`

- [ ] **Step 1:** Write failing unit tests for every row of the table in R2, the recheck rule, and the first two lines of Review Focus.
- [ ] **Step 2:** Run `node --test apps/web/test/pipeline.test.mjs`. Expected: the module cannot be found.
- [ ] **Step 3:** Implement. Imports are type-only, so Node loads the file directly.
- [ ] **Step 4:** Run the tests. Expected: pass.
- [ ] **Step 5: Commit** `feat(web): derive topic stages from saved work`

### Task 2: The list on the overview

**Files:** Create `apps/web/app/topic-pipeline.tsx`, `apps/web/test/topic-pipeline.test.mjs`. Modify `app/page.tsx`, `app/topic-workspace.tsx`, `app/topic-progress.tsx`, `app/studio.css`

**Interfaces:** Consumes `stages` and its types. Produces `TopicPipeline({ topic, progress, archived, disabled, go })`.

- [ ] **Step 1:** Write failing browser tests: a full topic, a new topic, a failed production read with Retry, an archived topic with no reads, Post-only stages, a refresh on focus, GET only, and widths.
- [ ] **Step 2:** Run them. Expected: fail.
- [ ] **Step 3:** Implement. Read `/research` and, for Video formats, `/outputs/Video/revisions`, then `/previews`, `/narration` and the last cut's `/review` for a saved storyboard. Remove the tile branch from `TopicSections` and the unused `action` prop from `Progress`.
- [ ] **Step 4:** Run lint, types, build and the topic suites. Expected: pass.
- [ ] **Step 5: Commit** `feat(web): show the topic pipeline on the overview`

### Task 3: Five scenes from the start

**Files:** Modify `apps/web/app/outputs.tsx`, `apps/web/app/storyboard-editor.tsx`. Test: `apps/web/test/storyboard-start.test.mjs`, plus a switch to plain text in existing tests that type a first Video draft as text

**Interfaces:** `StoryboardEditor` gains `pristine?: ReactNode`, shown in place of the corrections.

- [ ] **Step 1:** Write failing browser tests for R4 and the last two lines of Review Focus.
- [ ] **Step 2:** Run them. Expected: fail.
- [ ] **Step 3:** Implement with a `plain` flag on the local storyboard draft.
- [ ] **Step 4:** Run lint, types, build and all web tests. Expected: pass.
- [ ] **Step 5: Commit** `feat(web): open an empty storyboard with its five scenes`

### Task 4: Full check

- [ ] Run the whole suite and the FFmpeg smoke test, look at the overview and empty storyboard at 390, 1000 and 1440 px, then review the branch.
