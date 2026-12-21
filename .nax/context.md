# Veyra contributor guide

Veyra is a local studio for planning a post, a video or both from one topic.
The current backlog lives in memory and resets on API restart.

## Setup and checks

Use Node 24 and Bun 1.4.5 from the workspace root.

- Install with `bun install --frozen-lockfile`.
- Run `bun run dev` for the studio on 127.0.0.1:3000 and API on 127.0.0.1:8080.
- Run `bun run type-check`, `bun run lint`, `bun run test` and `bun run build`.
- To run one test, run `bun run build --filter=@veyra/api` followed by
  `node --test apps/api/test/topics.test.mjs`. Tests import compiled API files.

## Workspaces and request flow

1. Shared compiler and lint rules live in packages/typescript-config and
   packages/oxlint-config. Both packages contain configuration only.
2. packages/api-client exports shared TypeScript types for topics and responses.
   Its consumers import types directly. It has no runtime HTTP implementation.
3. apps/api/src/main.ts starts the Nathapp Fastify application. app-wiring.ts
   sets up logging, validation, filters and security. The topics module owns
   GET and POST /topics and emits topic.created with the ID.
4. apps/web/app/page.tsx handles topic entry and backlog display. The Next.js
   rewrite in apps/web/next.config.mjs forwards /api/topics to the API.

Only apps/api has tests today. The workspace test task builds dependencies
before running Node tests. Packages without a local gate use workspace checks
to cover consumers. apps/worker is reserved for future media work.
