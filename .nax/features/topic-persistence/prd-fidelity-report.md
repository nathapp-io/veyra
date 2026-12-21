# Topic persistence · PRD fidelity review

**Phases run** — 1 of 9 (--phase 9: phases 1-8 skipped by request)

[Spec](../../../docs/specs/SPEC-001-topic-persistence.md) at 7344d3c · [PRD](prd.json) · native-codex-ds

## Summary

Phase 9 passed with no blockers or major findings. All 38 criteria retain their original assertion, inputs and outputs. Two additional review criteria come from existing design constraints. Four stories fit the 15-story limit. No implementation was started.

| Story | Effective directory | Dependencies | Spec → PRD criteria | Description length |
| --- | --- | --- | --- | ---: |
| US-001 | apps/api | None | 13 → 13 | 4428 |
| US-002 | apps/api | US-001 | 15 → 15 | 6043 |
| US-003 | apps/web | US-002 | 2 → 3 | 1231 |
| US-004 | . | US-002 | 8 → 9 | 3152 |

## File roles and scope

All 4 dependency sets and 3 edges match. All 13 reads and 8 creates retained their roles. Zero modified-file authorizations were requested or granted. US-001 owns postgres-topic-store.ts and US-002 reads it after US-001. The upstream file warning is expected. The planner included a Prisma migration lock and isolated fixture helper under US-001 expectedFiles. Both support existing requirements.

**Minor — extra context.** Relative to the spec's Context Files section, US-001 adds apps/api/src/app-wiring.ts and US-004 adds package.json and turbo.json. All three exist and support startup or command verification. Keep them. Each story still has at most five context entries.

**Minor — implicit repository root.** The spec's US-004 declaration explicitly names the root. The PRD defaults to the root and omits workdir. Nax warned about this fallback. The intended root commands apply. Retain root execution and verify the resolved scope again if replanning.

All 10 exclusions match verbatim, including 4 story-specific prefixes. No scope inversions or added exclusions. No terminal cleanup or deleted meta criteria. Both copy and workflow stories retain no-test routing.

## Assertion and interface checks

US-003.3 protects the database URL as required by Design / Failure Handling. US-004.9 preserves the ordinary database-free CI path required by Design / Integration. Both are review checks within scope.

The PRD retains the test URL isolation, fixture separation, setup instructions, generation before type checking and API workspace launch guidance in executable criteria or descriptions. The API success shape and both storage operations match the target interfaces.

Seven references checked across criteria and interface text — PostgresTopicStore, insert(topic), list(), VEYRA_DATABASE_URL, VEYRA_TEST_DATABASE_URL, topic.created and create(input). No spelling or arity drift. US-002.6, .7 and .10 exercise the new store through HTTP. The new methods are introduced by US-001. For US-002.11, .12 and .15 the existing POST route calls TopicsService.create through topics.controller.ts line 13 and emits topic.created in topics.service.ts line 21. The pending and rejected write guards belong to US-002.

## Quality and readiness

Native nax gates passed type checking, lint and tests. Build is a review command and passed separately. Configured commands also passed from all five package directories, including scoped Node tests. The future database suite is outside the current executable checks.

Precheck passed with 21 checks green and five warnings. Three descriptions exceed the 3,000-character warning threshold. The longest story has 15 criteria. Shorten repeated design material before execution if desired, preserving all interface and failure contracts. The optional CLAUDE.md is absent. The remaining three warnings concern global Strata provider routing and HTTP credential transport. Verify the provider destination and use HTTPS before sending credentials. No global provider changes were made.

## Criterion mapping

Each destination is a one-based index within the same story. Text comparison ignores Markdown code delimiters and the verification tag. Tags were checked separately.

| Spec | PRD | Criterion |
| --- | --- | --- |
| US-001.1 | US-001.1 | After applying the initial migration to an empty PostgreSQL database, PostgresTopicStore.list() returns an empty array. |
| US-001.2 | US-001.2 | Calling PostgresTopicStore.insert for a Post with a supplied UUID and title "A" returns exactly the original public Topic object. |
| US-001.3 | US-001.3 | Reading that Post through a second PostgresTopicStore instance yields exactly its id, title and format. |
| US-001.4 | US-001.4 | A Video with style Simple round-trips through PostgresTopicStore.insert and list as the identical Topic. |
| US-001.5 | US-001.5 | A Both topic with style Documentary round-trips through PostgresTopicStore.insert and list as the identical Topic. |
| US-001.6 | US-001.6 | After sequential inserts A then B with equal titles and distinct IDs, list() returns the records in order B, A. |
| US-001.7 | US-001.7 | Two simultaneous PostgresTopicStore.insert calls with distinct UUIDs into an empty database yield exactly one row per supplied ID. |
| US-001.8 | US-001.8 | A second PostgresTopicStore.insert of the same UUID with changed text rejects as a conflict. |
| US-001.9 | US-001.9 | After that conflict, list() returns only the original record. |
| US-001.10 | US-001.10 | Closing the Nest test application that owns PostgresTopicStore releases its database connections as observed from a separate PostgreSQL session. |
| US-001.11 | US-001.11 | Starting the database test suite without VEYRA_TEST_DATABASE_URL fails before any connection attempt. |
| US-001.12 | US-001.12 | When VEYRA_TEST_DATABASE_URL points to the disposable database, two independent fixture setups use distinct empty PostgreSQL schemas. |
| US-001.13 | US-001.13 | With a synthetic VEYRA_DATABASE_URL set in the developer environment, the ordinary topics.test.mjs Fastify fixture makes zero connections to that destination. |
| US-002.1 | US-002.1 | With VEYRA_DATABASE_URL absent, GET /topics on a second fresh API instance returns an empty data array after a Post was saved in the first. |
| US-002.2 | US-002.2 | Initializing the API with a present empty or whitespace-only VEYRA_DATABASE_URL fails with "Invalid topic database URL". |
| US-002.3 | US-002.3 | Initializing the API with malformed text, a non-PostgreSQL scheme, a missing host or a missing database name fails with "Invalid topic database URL". |
| US-002.4 | US-002.4 | With VEYRA_DATABASE_URL pointing to a closed database port or a database lacking the topic table, API initialization fails with "Topic database unavailable". |
| US-002.5 | US-002.5 | For VEYRA_DATABASE_URL carrying a distinctive password, captured startup diagnostics on failure exclude that password. |
| US-002.6 | US-002.6 | With a migrated database, a spy on PostgresTopicStore.insert observes one call from POST /topics with body `{"title":" A ","format":"Post","style":"Color"}`, carrying exactly the response UUID, title "A" and format Post. |
| US-002.7 | US-002.7 | After database initialization a spy on PostgresTopicStore.list observes a single zero-argument call from GET /topics. |
| US-002.8 | US-002.8 | For both postgres and postgresql URL schemes, create Post, Video with Simple and Both with Color through POST /topics. After closing and initializing a second API instance against that database, GET /topics returns exactly the three original response data objects in reverse submission order in the success envelope. |
| US-002.9 | US-002.9 | A POST /topics with format Video and no style returns HTTP 400 in database mode. |
| US-002.10 | US-002.10 | A spy on PostgresTopicStore.insert records zero calls for POST /topics with a whitespace-only title. |
| US-002.11 | US-002.11 | With PostgresTopicStore.insert held pending during POST /topics, the topic.created listener has received zero events before the write resolves. |
| US-002.12 | US-002.12 | After a successful database POST /topics, the listener observes exactly one topic.created payload whose sole field id equals the returned ID. |
| US-002.13 | US-002.13 | When the selected store rejects an insert or list with a credential-bearing error, the corresponding POST or GET /topics returns HTTP 503. |
| US-002.14 | US-002.14 | When insert or list rejects with a credential-bearing error, POST or GET /topics yields exactly `{"ret":-503,"message":"Topic database unavailable"}` as the public response body. |
| US-002.15 | US-002.15 | A failed POST /topics insert leaves the topic.created listener with zero events. |
| US-003.1 | US-003.1 | The Studio footer in apps/web/app/page.tsx explains that demo topics clear on API restart. |
| US-003.2 | US-003.2 | The Studio footer in apps/web/app/page.tsx states that configured PostgreSQL storage preserves topics. |
| US-004.1 | US-004.1 | The database job in .github/workflows/ci.yml provisions a disposable PostgreSQL service with a readiness check. |
| US-004.2 | US-004.2 | The database job in .github/workflows/ci.yml scopes VEYRA_TEST_DATABASE_URL to the disposable service. |
| US-004.3 | US-004.3 | The database job in .github/workflows/ci.yml applies the explicit API migration before the database tests. |
| US-004.4 | US-004.4 | The database job in .github/workflows/ci.yml builds the API before invoking its dedicated database suite. |
| US-004.5 | US-004.5 | README.md under Run locally describes the default demo reset behavior. |
| US-004.6 | US-004.6 | README.md under Run locally documents VEYRA_DATABASE_URL with a synthetic PostgreSQL example and the explicit migration step. |
| US-004.7 | US-004.7 | README.md under Run locally gives separate API and web workspace launch instructions for shell-provided VEYRA_DATABASE_URL because the root Turbo dev task filters environment variables. |
| US-004.8 | US-004.8 | README.md under Checks identifies the dedicated database suite and its disposable database prerequisite. |

Reviewed PRD SHA-256 — 1001afef63a263ba8679f655b7a8c05d8a691dcf8ec1953da6f174d7d74f720b
