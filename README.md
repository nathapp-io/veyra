# Veyra

A local studio for planning posts and videos around the same topic. See the [master plan](docs/MASTER-PLAN.md).

Add a topic, choose Post, Video or Both, and select Color, Simple or Documentary for video. Topics appear newest first. The backlog lives in API memory and resets when the process restarts.

## Run locally

Use Node.js 24 and Bun 1.4.5.

```sh
bun install --frozen-lockfile
bun run dev
```

Open [the studio](http://127.0.0.1:3000). Both servers bind to loopback. The web app forwards `/api/topics` to `http://127.0.0.1:8080/topics`. Check API availability at [liveness](http://127.0.0.1:8080/liveness).

There is no authentication yet. Keep both services local and use synthetic content. No account, model key, database or Redis instance is required.

## Workspace

| Path                       | Role                                                                                  |
| -------------------------- | ------------------------------------------------------------------------------------- |
| apps/web                   | Next.js topic studio                                                                  |
| apps/api                   | NestJS and Fastify with Nathapp bootstrap, logging, validation and response envelopes |
| apps/worker                | Planned Python media worker                                                           |
| packages/contracts        | Shared TypeScript request and response contracts                                      |
| packages/typescript-config | Compiler settings for apps and packages                                               |
| packages/oxlint-config     | Shared lint rules                                                                     |

Bun installs workspace dependencies and runs Turborepo scripts. Node runs the compiled API. Nathapp platform's event bus delivers `topic.created` locally with the topic ID. The queue bridge is disabled. Events are transient.

The server includes a Nax-AI draft adapter. The topic form never calls a model. Provider configuration, editorial review, PostgreSQL persistence, rendering and publishing remain future work.

## Checks

```sh
bun run lint
bun run type-check
bun run test
bun run build
```

The API tests use Fastify injection. They cover validation, style selection, list order and event delivery without external services.

## License

A license has yet to be selected.
