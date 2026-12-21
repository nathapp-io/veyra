# SPEC: Durable topic backlog

## Summary

Save topics in PostgreSQL when Veyra has a database URL. Preserve the single-process demo when the URL is absent. Keep the existing topic HTTP contract, newest-first order and local creation event. Explain both modes in the studio and exercise persistence in CI.

## Motivation

The current backlog disappears on every API restart. A creator needs to return to the same topic before attaching sources or writing either output. A trial installation still needs to work without infrastructure.

## Design

### Approach

Select storage once per API instance. Only an absent `VEYRA_DATABASE_URL` selects memory. A present value must be a nonblank absolute PostgreSQL URL with a host and database name. Accept the postgres and postgresql schemes. A configured installation has one source of truth. Use the existing Node 24 and Nathapp NestJS application. The reference layout below assumes Prisma with a PostgreSQL adapter and versioned migrations in apps/api. The generated lockfile update follows API dependency changes.

Model a topic as a UUID primary key, trimmed title, format, nullable style and a unique database-generated increasing sequence. Sort descending by that sequence, including after restart. The sequence is internal. Gaps are valid. A POST represents a new topic even if another has the same title. A completed insert precedes event delivery.

### Failure Handling

| Condition | Observable result | Owner |
| --- | --- | --- |
| Blank or malformed URL, unreachable database or missing topic table at startup | Stop before serving requests with a sanitized configuration or availability error. Operator retries startup after correction. | US-002 |
| Insert or list fails after startup | Respond HTTP 503 with a stable public message. Leave retry to the user. An unconfirmed write emits no creation event. | US-002 |
| Invalid topic | Existing DTO validation returns 400 before storage. | US-002 |

The studio footer describes both modes without exposing configuration. No additional status endpoint is needed.

### Integration

Read-only references

- `packages/contracts/src/index.ts` defines `TopicInput` with title, format and optional style. `Topic` adds id. `Result<T>` supplies ret and data on success.
- `apps/api/src/modules/topics/create-topic.dto.ts` validates nonblank titles of 1–160 characters and requires Color, Simple or Documentary for Video and Both.
- `apps/api/src/app-wiring.ts` exposes async `createApp()`. Mirror `apps/api/test/topics.test.mjs` by awaiting app initialization before Fastify injection and closing each instance. The service already emits `topic.created` through EventEmitter2.
- `apps/api/src/app.module.ts` loads configuration globally and enables the in-process event bus. Follow the registration style in `apps/api/src/config/security.ts`.

The following baselines only locate edits. Implement the target behavior.

| Location | Baseline | Target |
| --- | --- | --- |
| TopicsModule in apps/api/src/modules/topics/topics.module.ts | Provides TopicsService directly | Bind one app-scoped storage provider by configuration and check readiness before serving |
| TopicsService in apps/api/src/modules/topics/topics.service.ts | list() returns Topic[] and create(input) returns Topic using an instance array | list() returns Promise<Topic[]> and create(input) returns Promise<Topic> through the selected store |
| TopicsController in apps/api/src/modules/topics/topics.controller.ts | list() and create(input) wrap immediate values | Resolve values before returning the existing success envelope |
| Studio in apps/web/app/page.tsx | Unconditional session-only footer | Static guidance covering demo and durable operation |

Proposed new module shape in `apps/api/src/modules/topics/postgres-topic-store.ts`. Keep the memory implementation internal to the provider. For example, the write path can look like this.

```ts
// Within TopicsService.create, after the DTO has passed validation
const topic: Topic = {
  id: randomUUID(), title: input.title.trim(), format: input.format,
  ...(input.format === "Post" ? {} : { style: input.style }),
};
const saved = await this.store.insert(topic);
this.events.emit("topic.created", { id: saved.id });
return saved;
```

The proposed `PostgresTopicStore` takes a URL and exposes `insert(topic: Topic): Promise<Topic>` and `list(): Promise<Topic[]>`. Use an application lifecycle hook for resource release. A readiness probe can issue a lightweight read against the migrated table. An example successful POST body is `{"title":"A","format":"Both","style":"Color"}`. The HTTP 201 body is `{"ret":0,"data":{"id":"5a377351-ae29-4951-8656-570e22935f24","title":"A","format":"Both","style":"Color"}}` with a fresh ID per request.

Database tests use an isolated, disposable PostgreSQL database supplied via `VEYRA_TEST_DATABASE_URL`. Pass this value into the test instance only. Keep ordinary tests isolated from developer data. Use synthetic records and a fresh schema for each independent case. A distinct database test command can run after building the API without making the normal suite require a database.

## Out of Scope

- Historical in-memory topics have no durable source to import.
- Editing, archiving, sources and revisions belong to later features.
- Authentication and tenant isolation require a separate access model. Keep the existing loopback boundary.
- AI, rendering and publishing are independent of topic storage.
- Automatic migration on application startup is excluded. Operators apply versioned migrations explicitly.
- US-001 only: Gapless sequence values and strict commit-time order across overlapping writes are unnecessary for stable display.
- US-002 only: Request deduplication and exactly-once event replay require a separate delivery contract. Each submission is independent.
- US-002 only: Recovery after an ambiguous commit or an event listener failure is deferred because the local event bus is transient.
- US-003 only: Live mode detection would require another API contract. Use static guidance.
- Manual follow-up after merge updates the local nax context and database gate settings if needed. Workflow stories leave nax configuration untouched.

## Stories

1. **US-001: Persist ordered topic records** — `Workdir: apps/api`. No dependencies. Provide PostgreSQL storage, schema, deployable migration, application shutdown support and dedicated database tests. Wire API dependencies, client generation before type checking, dev startup and compilation when needed, and the database test command. Keep the ordinary demo suite independent. Verification uses a clean install followed by `bun run type-check` before any build, matching CI.
2. **US-002: Connect topic routes to the selected store** — `Workdir: apps/api`. Depends on US-001. Resolve the typed configuration at startup. Preserve validation, normalized payloads and event timing through both routes. Verify failure handling and a two-instance restart.
3. **US-003: Explain storage in the studio** — `Workdir: apps/web`. Depends on US-002. Correct the static footer for both configurations. **No-test:** The edit is literal explanatory copy with no conditional rendering or state changes.
4. **US-004: Exercise database setup in CI** — `Workdir: .`. Depends on US-002. Add a disposable PostgreSQL service to a dedicated check and document setup. **No-test:** Only workflow configuration and contributor documentation change. Review the diff and the hosted job.

### Context Files

**US-001**

- `apps/api/package.json` — existing compiler and Node test commands
- `apps/api/tsconfig.json` — source root and output paths
- `packages/contracts/src/index.ts` — public output shape
- `apps/api/test/topics.test.mjs` — existing harness

**US-002**

- `apps/api/src/modules/topics/postgres-topic-store.ts` — produced by US-001
- `apps/api/src/modules/topics/topics.module.ts` — provider selection
- `apps/api/src/modules/topics/topics.service.ts` — normalization and emission
- `apps/api/src/modules/topics/topics.controller.ts` — awaited envelopes
- `apps/api/test/topics.test.mjs` — existing validation and event expectations

**US-003**

- `apps/web/app/page.tsx` — Studio footer

**US-004**

- `.github/workflows/ci.yml` — existing SHA-256 checkout and Bun setup
- `README.md` — starting instructions and storage description
- `apps/api/package.json` — database scripts from US-001

### Creates

**US-001**

- `apps/api/prisma/schema.prisma` — topic storage model
- `apps/api/prisma/migrations/0001_topics/migration.sql` — initial schema
- `apps/api/prisma.config.ts` — explicit deployment configuration
- `apps/api/src/modules/topics/postgres-topic-store.ts` — database implementation
- `apps/api/test/db/topic-store.test.mjs` — real PostgreSQL coverage

**US-002**

- `apps/api/src/config/topics.ts` — typed storage configuration
- `apps/api/test/db/topics-http.test.mjs` — persistence across app instances
- `apps/api/test/topic-storage.test.mjs` — configuration and simulated failures

### Modifies

None. The current Fastify test asserts public values, validation, ordering and events. All remain valid in isolated demo mode. No existing assertion needs relaxation.

### Seams

- US-001 → US-002. Spy on the real store after initialization. POST /topics passes a normalized Topic to insert. GET /topics calls list without arguments. Verify actual persisted fields after restarting the app.
- US-001 → US-004. The database check uses the API workspace scripts for deployment and real tests. Verify the workflow configuration in review.

## Acceptance Criteria

### US-001: Persist ordered topic records

- [integration] After applying the initial migration to an empty PostgreSQL database, PostgresTopicStore.list() returns an empty array.
- [integration] Calling PostgresTopicStore.insert for a Post with a supplied UUID and title "A" returns exactly the original public Topic object.
- [integration] Reading that Post through a second PostgresTopicStore instance yields exactly its id, title and format.
- [integration] A Video with style Simple round-trips through PostgresTopicStore.insert and list as the identical Topic.
- [integration] A Both topic with style Documentary round-trips through PostgresTopicStore.insert and list as the identical Topic.
- [integration] After sequential inserts A then B with equal titles and distinct IDs, list() returns the records in order B, A.
- [integration] Two simultaneous PostgresTopicStore.insert calls with distinct UUIDs into an empty database yield exactly one row per supplied ID.
- [integration] A second PostgresTopicStore.insert of the same UUID with changed text rejects as a conflict.
- [integration] After that conflict, list() returns only the original record.
- [integration] Closing the Nest test application that owns PostgresTopicStore releases its database connections as observed from a separate PostgreSQL session.
- [integration] Starting the database test suite without VEYRA_TEST_DATABASE_URL fails before any connection attempt.
- [integration] When VEYRA_TEST_DATABASE_URL points to the disposable database, two independent fixture setups use distinct empty PostgreSQL schemas.
- [integration] With a synthetic VEYRA_DATABASE_URL set in the developer environment, the ordinary topics.test.mjs Fastify fixture makes zero connections to that destination.

**Out of scope:** Strict commit order and gapless numbering for overlapping requests have no display requirement.

### US-002: Connect topic routes to the selected store

- [integration] With VEYRA_DATABASE_URL absent, GET /topics on a second fresh API instance returns an empty data array after a Post was saved in the first.
- [integration] Initializing the API with a present empty or whitespace-only VEYRA_DATABASE_URL fails with "Invalid topic database URL".
- [integration] Initializing the API with malformed text, a non-PostgreSQL scheme, a missing host or a missing database name fails with "Invalid topic database URL".
- [integration] With VEYRA_DATABASE_URL pointing to a closed database port or a database lacking the topic table, API initialization fails with "Topic database unavailable".
- [integration] For VEYRA_DATABASE_URL carrying a distinctive password, captured startup diagnostics on failure exclude that password.
- [integration] With a migrated database, a spy on PostgresTopicStore.insert observes one call from POST /topics with body `{"title":" A ","format":"Post","style":"Color"}`, carrying exactly the response UUID, title "A" and format Post.
- [integration] After database initialization a spy on PostgresTopicStore.list observes a single zero-argument call from GET /topics.
- [integration] For both postgres and postgresql URL schemes, create Post, Video with Simple and Both with Color through POST /topics. After closing and initializing a second API instance against that database, GET /topics returns exactly the three original response data objects in reverse submission order in the success envelope.
- [integration] A POST /topics with format Video and no style returns HTTP 400 in database mode.
- [integration] A spy on PostgresTopicStore.insert records zero calls for POST /topics with a whitespace-only title.
- [integration] With PostgresTopicStore.insert held pending during POST /topics, the topic.created listener has received zero events before the write resolves.
- [integration] After a successful database POST /topics, the listener observes exactly one topic.created payload whose sole field id equals the returned ID.
- [integration] When the selected store rejects an insert or list with a credential-bearing error, the corresponding POST or GET /topics returns HTTP 503.
- [integration] When insert or list rejects with a credential-bearing error, POST or GET /topics yields exactly `{"ret":-503,"message":"Topic database unavailable"}` as the public response body.
- [integration] A failed POST /topics insert leaves the topic.created listener with zero events.

**Out of scope:** Durable event replay, deduplication and recovery from ambiguous commits or failed listeners require a separate delivery protocol.

### US-003: Explain storage in the studio

- [review] The Studio footer in apps/web/app/page.tsx explains that demo topics clear on API restart.
- [review] The Studio footer in apps/web/app/page.tsx states that configured PostgreSQL storage preserves topics.

### US-004: Exercise database setup in CI

- [review] The database job in .github/workflows/ci.yml provisions a disposable PostgreSQL service with a readiness check.
- [review] The database job in .github/workflows/ci.yml scopes VEYRA_TEST_DATABASE_URL to the disposable service.
- [review] The database job in .github/workflows/ci.yml applies the explicit API migration before the database tests.
- [review] The database job in .github/workflows/ci.yml builds the API before invoking its dedicated database suite.
- [review] README.md under Run locally describes the default demo reset behavior.
- [review] README.md under Run locally documents VEYRA_DATABASE_URL with a synthetic PostgreSQL example and the explicit migration step.
- [review] README.md under Run locally gives separate API and web workspace launch instructions for shell-provided VEYRA_DATABASE_URL because the root Turbo dev task filters environment variables.
- [review] README.md under Checks identifies the dedicated database suite and its disposable database prerequisite.
