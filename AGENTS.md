# Agent Instructions

This file is auto-generated from `.nax/context.md`.
DO NOT EDIT MANUALLY — run `nax generate` to regenerate.

These instructions apply to all AI coding agents in this project.

---

## Project Metadata

> Auto-injected by `nax generate`

**Project:** `veyra`

**Language:** TypeScript

**Key dependencies:** typescript

**Commands:** test: `bun run test` | lint: `bun run lint` | typecheck: `bun run type-check`

---
# Veyra contributor guide

Veyra is a self-hosted studio for researching one topic and preparing a Post,
a Video or both. Creators freeze evidence, edit independent revisions and
review their work privately. Keep the written workflow usable without a GPU,
media worker or model credentials.

Edit `.nax/context.md` at the repository root to change this guide. Run
`nax generate` from that root and commit the regenerated agent files with the
source. Direct edits to AGENTS.md, CLAUDE.md, GEMINI.md and codex.md are lost
on regeneration.

## Where to start

- Read `docs/MASTER-PLAN.md` for product boundaries and the relevant
  `docs/specs/SPEC-*.md` for the feature's acceptance criteria. Roadmap
  entries describe intended work. Check the implementation before relying on it.
- For studio changes, use `docs/ui/README.md` and `docs/ui/index.html` as
  interaction references. Their synthetic examples simulate some features.
- When working from a Nax story, follow its workspace, dependencies and
  exclusions. Paths in this guide are relative to the Veyra repository.

## Workspace boundaries

| Path | Responsibility |
| --- | --- |
| `apps/web` | Next.js and React studio, editing, previews and local Post downloads |
| `apps/api` | NestJS on Fastify, validation, storage, editorial decisions and model calls |
| `packages/contracts` | Type-only request and response definitions shared by both apps |
| `packages/typescript-config` | Strict TypeScript base and framework configurations |
| `packages/oxlint-config` | Shared Oxlint rules used by workspace lint scripts |
| `apps/worker` | Optional Python 3.11+ worker package managed by uv |

The browser calls relative `/api/...` paths. Explicit rewrites in
`apps/web/next.config.mjs` forward them to the API without the `/api` prefix.
When adding an endpoint, check the rewrite, controller, shared contract and
browser handling together. Keep the existing `Result<T>` envelope with
`ret` and `data`. Validate untrusted values at runtime.

The API starts in `apps/api/src/main.ts`. Keep shared bootstrap, logging,
validation, filters and security in `apps/api/src/app-wiring.ts`. The topics
module owns the `TopicStore` interface and its memory and PostgreSQL
implementations. Keep their observable behavior consistent. The local
`topic.created` event carries the topic ID and is transient.

## Local setup and checks

Use Node 24 and Bun 1.4.5. Run these commands from the repository root
unless a workspace is specified. Bun runs the Turborepo tasks.

| Command | Purpose |
| --- | --- |
| `bun install --frozen-lockfile` | Install the locked workspace dependencies |
| `bunx playwright install chromium` | Install the browser for studio tests |
| `bun run dev` | Start the local demo on loopback, web port 3000 and API port 8080 |
| `bun run lint` | Check workspace code with Oxlint |
| `bun run type-check` | Check the API, web app and shared contracts |
| `bun run test` | Build test targets and run the ordinary database-free suites |
| `bun run build` | Build workspace applications |

- API tests import compiled files. For one case, run
  `bun run build --filter=@veyra/api` followed by
  `node --test apps/api/test/topics.test.mjs` from the root.
- Browser tests launch a built Next.js app. For direct workspace tests,
  run `bun run build` before `bun run test` in `apps/web`. Use synthetic
  fixtures and intercepted requests for deterministic browser scenarios.
- Contracts use typed fixtures checked by `bun run type-check`. Check shared
  configuration changes through their consumers. The API uses its local
  TypeScript compiler for Nest builds and the root compiler for type checks.

From `apps/worker`, run `uv sync --locked`, `uv run --locked pytest`,
`uv run --locked ruff check .`, `uv run --locked mypy src tests` and `uv build`.
The Python package has separate Nax checks outside the Bun tasks.

## Storage and isolation

Without `VEYRA_DATABASE_URL`, the API uses memory and resets on restart.
With a configured PostgreSQL URL, apply versioned migrations explicitly
with `bun run db:migrate` in `apps/api`. Run `bun run dev` in each app
separately for this mode because root Turbo tasks filter shell variables.
Keep Prisma schema changes and versioned migrations together. Preserve
existing data and regenerate the client through the API build.

Use a disposable PostgreSQL database for `bun run test:db` in `apps/api`.
Build the API first. Keep `VEYRA_TEST_DATABASE_URL` separate from the
application URL. Follow the database job in `.github/workflows/` for setup.

## Editorial and privacy rules

- Keep both services on loopback. The studio has no authentication. Use
  synthetic fixtures and keep private media, secrets and connection strings
  out of Git, logs and browser responses.
- Store source URLs and manual citations as text. Research suggestions start
  unverified. Only verified claims support a new frozen evidence brief.
- Preserve historical brief snapshots. A verification loss flags affected
  evidence for review. Reverification leaves historical flags intact.
- Keep Post and Video histories independent. Save against the expected head
  and tie review decisions to the exact saved revision. An approved Post
  still needs a current eligibility check before download.
- Preserve plain Video text alongside versioned storyboard documents.
  Keep the editor and saved preview consistent with `apps/web/app/storyboard.ts`.
- Keep model credentials server-side. Preview the request and require explicit
  confirmation before sending. Accepting a writing suggestion fills the editor.
  Saving remains a separate action. Protect unsaved work on errors.
- Keep review and export private. Publishing requires explicit approval.
