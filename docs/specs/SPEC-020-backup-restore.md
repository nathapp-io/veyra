# SPEC: Backup and restore

## Summary

Let the operator copy a whole Veyra installation into one checksummed archive file and restore that file into an empty installation. The restored studio shows the same topics, sources, claims, frozen briefs, Post and Video revisions, editorial and cut decisions, media, narration, previews and motion clips. A small command in apps/api drives two loopback API routes. The studio gets no new screen.

## Motivation

The [release checkpoint](../MASTER-PLAN.md#release-checkpoints) for a self-hosted release candidate asks for the example project to be restored. Every private byte of an installation lives in its PostgreSQL database, including imported media, recordings, rendered cuts and motion clips. Today the only way to move or protect that work is a raw database dump, which ties the copy to one schema version, cannot be checked without a database and gives the memory demo no path at all. A creator who loses the database loses every approval with it.

## Design

### Approach

Applies to: all stories.

Backup and restore is one capability delivered in ten small stories. A backup is a storage-neutral list of records. Each store can write its whole state as records and can build its whole state from records. A codec turns records into one archive stream and back. The API exposes the two operations on loopback. A command moves an archive between a file and the API. An archive written by the memory store restores into PostgreSQL and the reverse.

A backup holds the whole installation. A restore is accepted only by an installation that stores no topic at all, archived topics included, and no brand, and it applies every record or none. Restore keeps every identifier, version number and insertion order.

Finished work is copied exactly. A queued job stays queued. A running job is written with the public state interrupted and its last progress. A worker lease and its deadline are never written to an archive. Provider credentials and review pairing secrets are not stored by the API and are not part of a backup.

Put new logic in new files under apps/api/src/modules/backup. The existing store classes gain only the two thin methods of the store contract. No Prisma schema change and no migration is needed.

### File Format

Applies to: US-001, US-002, US-003, US-004, US-005.

The archive is a gzip stream of UTF-8 lines, each one JSON object ending in a line feed. The conventional file extension is .veyra-backup and the media type is application/vnd.veyra.backup.

```text
{"format":"VeyraBackup/1","createdAt":"2026-12-25T08:00:00.000Z"}
{"type":"topic","row":{"id":"11111111-1111-4111-8111-111111111111","title":"Image conversion","format":"Both","style":"Color","archived":false}}
{"type":"source","row":{"id":"22222222-2222-4222-8222-222222222222","topicId":"11111111-1111-4111-8111-111111111111","kind":"url","value":"https://example.test/a"}}
{"type":"end","records":2,"sha256":"<64 lowercase hex characters>"}
```

The first line is the header. The last line is the trailer. Its records value counts the record lines between them. Its sha256 value is the SHA-256 of every uncompressed byte before the trailer line, line feeds included. Nothing follows the trailer.

A BackupRecord is exactly the parsed JSON of one record line: a type and a row of plain JSON values. Records appear grouped by type in the order of the table below, and within one type in insertion order. Every row field named in the table is required and no other key is accepted. Identifiers are UUID strings. Timestamps are UTC ISO-8601 strings. Bytes are canonical padded base64 strings under a key ending in Base64.

| type | row | identity | references that must already have appeared |
| --- | --- | --- | --- |
| brand | id, name, revision, voice, readers, examples, avoidWords, avoidTopics, and hashtags only for a brand with some | id, and name whatever its case | none |
| topic | id, title, format, style or null, archived, and brandId only for a topic with a brand | id | the named brand |
| source | id, topicId, kind, value | id | topic |
| claim | id, topicId, sourceId, text, status, verificationLosses | id | source of the same topic |
| brief | the StoredSnapshot fields of brief-view.ts | id, and topicId with version | topic |
| revision | the StoredRevision fields of brief-view.ts | id, and topicId with kind and version | brief of the same topic |
| decision | the StoredDecision fields of brief-view.ts | revisionId | revision |
| media | id, topicId, name, mime, size, rights, bytesBase64 | id | topic |
| slot | topicId, revisionId, slot, assetId | revisionId with slot | revision and media of the same topic |
| renderJob | the StoredRenderJob fields of render-view.ts without lease and leaseExpiresAt, plus dedupeKey and createdAt | id | revision and every named media of the same topic |
| narrationTake | the StoredNarrationTake fields of narration-view.ts without lease and leaseExpiresAt, plus audioBase64 or null | id | revision of the same topic |
| narrationSelection | the StoredNarrationSelection fields of narration-view.ts | revisionId with beat | revision and narrationTake of the same topic |
| previewJob | the StoredPreviewJob fields of preview-view.ts without lease and leaseExpiresAt, plus dedupeKey | id | revision and every named media and narrationTake of the same topic |
| previewRequest | topicId, revisionId, requestId, payloadKey, jobId | revisionId with requestId | previewJob of the same revision |
| previewArtifact | topicId, jobId, kind, bytesBase64 | jobId with kind | previewJob of the same topic |
| previewDecision | jobId, status, note or null, positionMs or null | jobId | previewJob |
| motionJob | the StoredMotionJob fields of motion-view.ts without lease, leaseExpiresAt and seq | id | revision and every named media of the same topic |
| motionCandidate | topicId, jobId, bytesBase64 | jobId | motionJob of the same topic |

The state of a renderJob is queued, interrupted or prepared. The state of a narrationTake or previewJob is queued, interrupted, ready or failed. The state of a motionJob is queued, interrupted, failed or ready. No record carries the state running. The decoded length of media bytesBase64 equals its size field. One line is at most 100663296 bytes, which fits the largest stored artifact as base64.

The archive carries no insertion sequence and no timestamp other than those in the table. Record order within a type is the insertion order.

### Codec contract (US-001, US-002)

backup-records.ts exports the BackupRecord types, BACKUP_RECORD_TYPES in table order, BackupCounts as a count per record type, BackupHeader and BackupSummary. backup-archive.ts exports the codec.

```ts
export interface BackupHeader { format: "VeyraBackup/1"; createdAt: string }
export interface BackupSummary extends BackupHeader { records: number; counts: BackupCounts }
export interface DecodedBackup { header: BackupHeader; records: AsyncIterable<BackupRecord> }

export function encodeBackup(records: AsyncIterable<BackupRecord>, createdAt: Date): Readable;
export function decodeBackup(archive: Readable): Promise<DecodedBackup>;
export function summarizeBackup(archive: Readable): Promise<BackupSummary>;
```

encodeBackup writes the header line before it pulls the first record and ends the stream with an error when the record iteration throws. decodeBackup resolves once the header is valid and rejects for a format failure. Its records iterable yields each record as soon as that record is valid, so a consumer learns of a later failure only when the iteration throws. summarizeBackup drains an archive and resolves only when the whole archive is valid.

Every failure is a BackupInvalidError whose reason is one of four fixed words. The first failing check in stream order decides the reason. Within one line the record checks run before the reference checks.

- format: the stream does not start as gzip, the first line is not a header object, or its format value is not exactly VeyraBackup/1.
- record: a line is over the line limit, is not a JSON object, has an unknown type, has a missing or extra row key, has a value of the wrong JSON type, has an identifier that is not a UUID string, has a state outside the list for its type, has non-canonical base64, has a media size that differs from its decoded bytes, or appears after a later type's first record.
- reference: a record repeats an identity of the table, or names a topic, source, brief, revision, media, take or job that has not appeared or that the table requires to belong to the same topic or revision.
- checksum: the gzip stream is truncated or corrupt after the header, the uncompressed content ends without a trailer line, the trailer's records or sha256 value does not match, or any line follows the trailer.

The error message is "Backup archive is invalid: " followed by the reason. It never contains record content. backup-validation.ts exports createBackupValidator, which returns a function that takes one parsed record line and returns it as a BackupRecord or throws BackupInvalidError. The returned function keeps the identities it has seen, so decodeBackup creates one validator per archive and calls it once per record line in stream order. US-001 creates createBackupValidator returning an accept-all function and delivers the format and checksum checks. US-002 fills it with the record and reference checks without changing its signature.

### Store contract (US-003, US-004, US-005, US-007)

BackupStore is a new interface in backup-store.ts, apart from TopicStore, so each store gains it in its own story. MemoryTopicStore and PrismaTopicRepository both implement it, and the TOPIC_STORE provider of either mode satisfies it.

```ts
export type RestoreResult = BackupCounts | { readonly conflict: true };

export interface BackupStore {
  exportBackup(): AsyncIterable<BackupRecord>;
  restoreBackup(records: AsyncIterable<BackupRecord>): Promise<RestoreResult>;
}
```

exportBackup yields the records of one consistent view of the store taken when iteration starts. A write that lands after the first record was yielded is absent from that export. A job the store reads as running or interrupted is written with state interrupted.

restoreBackup resolves to the count of applied records for every record type. It resolves to a conflict, without pulling any record, when the store holds any topic. When the record iteration throws, restoreBackup rejects with that same error and the store is left holding no topic. Two restores that overlap never both succeed. Both stores reject exportBackup iteration and restoreBackup with TopicStorageUnavailableError for a storage failure, while an error thrown by the record iterable is rethrown unchanged.

A restored interrupted job is stored in whatever form makes that store read it as interrupted. PostgreSQL requires a lease on every running narration and preview row, so there such a job is stored as running with a new placeholder lease whose deadline has already passed. A restored interrupted render job or preview job is claimed again by the next worker claim, as after an outage. A restored interrupted narration take or motion job is never claimed again, as today, and the creator queues a new one. A restored motionJob is stored with the transfer consent it was admitted with, which is always true. A preview request replay with a restored request identity answers its original job. New rows sort after restored rows wherever insertion order is observable.

In PostgreSQL a restore runs in one transaction and an export reads from one snapshot, each with an explicit transaction timeout far above the five-second default. Each record is written by its own statement, so the pool's per-query limit stays as it is. A record sequence that passes the codec but breaks a unique constraint, the one database error code the driver wrapper in config/prisma.ts preserves, rejects the restore with a BackupInvalidError of reason reference and leaves no topic. Every other statement failure is a storage failure.

### API routes (US-006, US-007, US-009)

Both routes live on the loopback API only and get no rewrite in apps/web/next.config.mjs, so the studio origin cannot reach them. A request that carries an Origin header is refused with 403 before any other check and before any storage call. The controller pipes streams and does not collect a whole archive in one buffer.

GET /backup pulls the first record before it sends response headers, so a storage failure at that point answers the existing 503 body. It then answers 200 with Content-Type application/vnd.veyra.backup, Cache-Control no-store and Content-Disposition attachment with a filename of the form veyra-20261225T080000Z.veyra-backup taken from the server clock. A failure after the headers ends the connection early, and the bytes received are not a valid archive.

POST /restore accepts only Content-Type application/vnd.veyra.backup, with no body size limit from WIRE_LIMITS or the default JSON limit. Checks run in this order: Origin gives 403, any other content type gives 415, an installation that already holds a topic gives 409 with message "Installation is not empty", an invalid archive gives 400 with the BackupInvalidError message, a storage failure gives the existing 503 body. The 409 precedes a 400 of reason record, reference or checksum. A format failure may answer 400 on an installation that holds a topic. Success answers 201 with the Result envelope around a BackupSummary built from the decoded header and the restoreBackup counts.

```json
{"ret":0,"data":{"format":"VeyraBackup/1","createdAt":"2026-12-25T08:00:00.000Z","records":2,"counts":{"topic":1,"source":1,"claim":0,"brief":0,"revision":0,"decision":0,"media":0,"slot":0,"renderJob":0,"narrationTake":0,"narrationSelection":0,"previewJob":0,"previewRequest":0,"previewArtifact":0,"previewDecision":0,"motionJob":0,"motionCandidate":0}}
```

Any refusal leaves the installation unchanged.

### CLI Behavior (US-008, US-009)

Run from apps/api after a build. apps/api/package.json gains the script backup, which runs the compiled cli module. The command talks only to the API origin, which defaults to the exported DEFAULT_API_ORIGIN "http://127.0.0.1:8080", and refuses redirects.

```sh
bun run backup create ./veyra.veyra-backup
bun run backup verify ./veyra.veyra-backup
bun run backup restore ./veyra.veyra-backup
```

The exported run function takes the argument list and one options object and resolves to the exit code. The options are origin, stdout and stderr, all optional. Tests pass the origin of an ephemeral loopback listener and capture the two streams. The module starts nothing when imported. Executed as a process, it calls run with the process arguments and exits with the resolved code.

create refuses a path that already exists before contacting the API. It writes GET /backup into a sibling file with the suffix .partial, replacing any leftover one, created with mode 0600. It validates the archive while writing and then renames the file to the requested path. On any failure it removes the partial file. verify reads the file offline and contacts nothing. restore validates the whole file offline first, then sends it to POST /restore.

Success prints one line to stdout and resolves 0.

```text
Backup written to ./veyra.veyra-backup (2 records, 1 topics)
Backup is valid (2 records, 1 topics, created 2026-12-25T08:00:00.000Z)
Restored 2 records, 1 topics
```

A missing or unknown subcommand, a missing path or an extra argument prints "Usage: bun run backup create|verify|restore <file>" to stderr and resolves 2 without touching a file or the network. Every other failure prints one fixed line to stderr and resolves 1.

| Condition | stderr line |
| --- | --- |
| create target exists | File already exists |
| verify or restore file missing or unreadable | File could not be read |
| create cannot write its file | File could not be written |
| file fails validation, or download ends early or fails validation | the BackupInvalidError message |
| API answers 409 | Installation is not empty |
| connection refused or redirected, or reset during an upload | API is not reachable on 127.0.0.1:8080 |
| any other API answer | Backup request failed |

No archive content is ever printed.

### Failure Handling

Applies to: US-003, US-004, US-005, US-007, US-008, US-009.

A restore never leaves a partly restored installation. An archive that fails any check, a store that fails mid-restore and a client that disconnects mid-upload all end with zero topics. A backup that fails mid-stream produces bytes that verify and restore both refuse. Errors shown to the operator are the fixed messages above and never include driver details, connection strings or record content. Nothing retries automatically.

### Integration

Applies to: US-001, US-002, US-003, US-004, US-005, US-006, US-007, US-008, US-009.

Grounded at 12711a8. Each story edits only the existing files named for it here and otherwise adds new files.

- US-003 adds exportBackup and restoreBackup to MemoryTopicStore in apps/api/src/modules/topics/topic-storage.module.ts. US-004 extends those two methods. The memory store keeps topics newest first and keeps preview artifacts and motion candidates in maps beside the topics.
- US-005 adds the same two methods to PrismaTopicRepository in apps/api/src/modules/topics/prisma-topic.repository.ts. It runs transactions through this.tx.run, whose options accept timeout, maxWait and isolationLevel, and addresses raw statements through TOPIC_SCHEMA.
- US-006 registers the new controller in apps/api/src/modules/topics/topics.module.ts, which lists the controllers that receive TOPIC_STORE. US-007 may edit apps/api/src/app-wiring.ts to accept the archive media type as a stream. WIRE_LIMITS there governs JSON bodies only and stays unchanged.
- US-008 adds the backup script to apps/api/package.json.
- Read only: the Stored shapes in brief-view.ts, render-view.ts, narration-view.ts, preview-view.ts and motion-view.ts. The projections read a running render, narration or preview job whose lease deadline is null or past as interrupted. PostgreSQL check constraints allow a null lease on a running row only for render_jobs. Motion stores interrupted as its own state.
- Read only: apps/api/src/modules/topics/topic-storage-unavailable.filter.ts turns TopicStorageUnavailableError into the public 503 body.
- Read only: apps/api/test/storage-context.mjs opens either store through openStorage. Shared store cases live in a cases file run by test/ for memory and by test/db/ for PostgreSQL, as test/cut-export-cases.mjs shows.
- Read only: apps/web/review/cli.mjs is the existing pattern for a command with validated arguments, fixed stderr lines and exit codes 0, 1 and 2.

### Verification

Applies to: US-001, US-002, US-003, US-004, US-005, US-006, US-007, US-008, US-009.

Use node:test against compiled files with synthetic fixtures. Build the API before running its tests. Memory store, codec, route and command cases run in the ordinary suite with bun run test. PostgreSQL cases live under apps/api/test/db, skip without VEYRA_TEST_DATABASE_URL and run with bun run test:db against a disposable database. Route cases use Fastify injection, and cases that need a real socket listen on an ephemeral loopback port. Use small synthetic bytes, never real media.

## Out of Scope

- Do not encrypt or sign the archive. SHA-256 detects damage, not tampering. The operator protects the file.
- Do not restore into an installation that already holds a topic, and do not merge, overwrite or wipe existing data.
- Do not export or import a single topic.
- Do not add a studio screen, a web route or a rewrite in apps/web/next.config.mjs for backup or restore.
- Do not change packages/contracts. Backup types stay in apps/api because no studio screen consumes them.
- Do not change the Prisma schema, add a migration, or change the pool query_timeout in apps/api/src/config/prisma.ts.
- Do not schedule backups, rotate files or copy archives off the machine.
- Do not read or write the database directly from the command. It works only through the loopback API.
- Do not support a format other than VeyraBackup/1, and do not convert archives between formats.
- Do not include provider credentials, environment configuration or review pairing secrets in an archive.
- Do not validate text lengths, enum members other than job state, board documents or per-type byte limits in the codec. An archive is trusted to come from a Veyra export once its structure, references and checksum hold.
- Do not measure memory use or stream back-pressure in tests.
- Do not coordinate a restore with other studio writes that arrive during it, beyond refusing a second overlapping restore. The operator restores into an idle installation.
- US-003 only: the memory store does not re-check uniqueness rules that only PostgreSQL constraints enforce.
- US-004 only: the memory store does not re-check uniqueness rules that only PostgreSQL constraints enforce, such as one live preview job per input.
- US-005 only: do not test a restore that outlasts the default five-second transaction limit with a large fixture. Setting an explicit timeout is enough.
- US-009 only: do not handle an API that answers 409 and closes the connection before the upload finishes differently from an unreachable API.

## Stories

1. **US-001: Encode and read a backup archive** — `Workdir: apps/api`. No dependencies.
2. **US-002: Reject malformed and dangling backup records** — `Workdir: apps/api`. Depends on US-001.
3. **US-003: Back up and restore editorial work in the memory store** — `Workdir: apps/api`. Depends on US-001.
4. **US-004: Back up and restore media and jobs in the memory store** — `Workdir: apps/api`. Depends on US-003.
5. **US-005: Back up and restore the PostgreSQL store** — `Workdir: apps/api`. Depends on US-004.
6. **US-006: Download a backup over the loopback API** — `Workdir: apps/api`. Depends on US-001, US-004.
7. **US-007: Restore a backup over the loopback API** — `Workdir: apps/api`. Depends on US-002, US-006.
8. **US-008: Create and verify a backup from the command line** — `Workdir: apps/api`. Depends on US-002, US-006.
9. **US-009: Restore a backup from the command line** — `Workdir: apps/api`. Depends on US-007, US-008.
10. **US-010: Document backup and restore for the operator** — `Workdir: .`. Depends on US-009. **No-test:** documentation only, no runtime behaviour.

### Context Files

**US-001**

- `apps/api/prisma/schema.prisma`
- `apps/api/src/modules/topics/brief-view.ts`
- `apps/api/src/modules/topics/render-view.ts`
- `apps/api/src/modules/topics/preview-view.ts`
- `apps/api/src/modules/topics/motion-view.ts`

**US-002**

- `apps/api/src/modules/backup/backup-records.ts` — created by US-001
- `apps/api/src/modules/backup/backup-archive.ts` — created by US-001
- `apps/api/src/modules/backup/backup-validation.ts` — created by US-001, filled here
- `apps/api/test/backup-archive.test.mjs` — created by US-001
- `apps/api/src/modules/topics/narration-view.ts`

**US-003**

- `apps/api/src/modules/topics/topic-storage.module.ts`
- `apps/api/src/modules/topics/topic-store.ts`
- `apps/api/src/modules/backup/backup-records.ts` — created by US-001
- `apps/api/test/storage-context.mjs`
- `apps/api/test/revision-cases.mjs`

**US-004**

- `apps/api/src/modules/topics/topic-storage.module.ts`
- `apps/api/src/modules/backup/memory-backup.ts` — created by US-003
- `apps/api/test/backup-store-cases.mjs` — created by US-003
- `apps/api/test/cut-export-cases.mjs`
- `apps/api/test/motion-choice-cases.mjs`

**US-005**

- `apps/api/src/modules/topics/prisma-topic.repository.ts`
- `apps/api/src/modules/backup/backup-store.ts` — created by US-003
- `apps/api/test/backup-store-cases.mjs` — created by US-003
- `apps/api/test/backup-jobs-cases.mjs` — created by US-004
- `apps/api/test/db/fixtures.mjs`

**US-006**

- `apps/api/src/modules/topics/topics.module.ts`
- `apps/api/src/modules/topics/preview.controller.ts`
- `apps/api/src/modules/topics/topic-storage-unavailable.filter.ts`
- `apps/api/src/modules/backup/backup-archive.ts` — created by US-001
- `apps/api/src/modules/backup/backup-store.ts` — created by US-003

**US-007**

- `apps/api/src/app-wiring.ts`
- `apps/api/src/modules/backup/backup.controller.ts` — created by US-006
- `apps/api/test/backup-http.test.mjs` — created by US-006
- `apps/api/src/modules/backup/backup-archive.ts` — created by US-001

**US-008**

- `apps/api/package.json`
- `apps/web/review/cli.mjs`
- `apps/api/src/modules/backup/backup-archive.ts` — created by US-001
- `apps/api/src/modules/backup/backup.controller.ts` — created by US-006

**US-009**

- `apps/api/src/modules/backup/cli.ts` — created by US-008
- `apps/api/test/backup-cli.test.mjs` — created by US-008
- `apps/api/src/modules/backup/backup.controller.ts` — created by US-006

**US-010**

- `README.md`
- `apps/api/src/modules/backup/cli.ts` — created by US-008

### Creates

**US-001**

- `apps/api/src/modules/backup/backup-records.ts`
- `apps/api/src/modules/backup/backup-archive.ts`
- `apps/api/src/modules/backup/backup-validation.ts`
- `apps/api/test/backup-archive.test.mjs`

**US-002**

- `apps/api/test/backup-validation.test.mjs`

**US-003**

- `apps/api/src/modules/backup/backup-store.ts`
- `apps/api/src/modules/backup/memory-backup.ts`
- `apps/api/test/backup-store-cases.mjs`
- `apps/api/test/backup-store.test.mjs`

**US-004**

- `apps/api/test/backup-jobs-cases.mjs`
- `apps/api/test/backup-jobs.test.mjs`

**US-005**

- `apps/api/src/modules/backup/prisma-backup.ts`
- `apps/api/test/db/backup-store.test.mjs`

**US-006**

- `apps/api/src/modules/backup/backup.controller.ts`
- `apps/api/test/backup-http.test.mjs`

**US-007**

- `apps/api/test/restore-http.test.mjs`

**US-008**

- `apps/api/src/modules/backup/cli.ts`
- `apps/api/test/backup-cli.test.mjs`

**US-009**

- `apps/api/test/restore-cli.test.mjs`

### Modifies

None. No existing test pins the route list, the store classes' method lists or the package scripts, so existing assertions remain binding. New behaviour is tested in new suites.

### Seams

US-001 exports encodeBackup, decodeBackup, summarizeBackup, BackupInvalidError and the record types. US-002 fills createBackupValidator, whose validator decodeBackup already calls on every record line. US-003, US-004 and US-005 produce and consume BackupRecord values of exactly those types. US-006 pipes exportBackup through encodeBackup for GET /backup. US-007 pipes decodeBackup into restoreBackup for POST /restore. US-008 and US-009 validate files with summarizeBackup and call the two routes. Each consumer proves its wiring through its outermost entry point: the routes through HTTP with a real store, the command through run against a listening API.

## Acceptance Criteria

### US-001: Encode and read a backup archive

- [unit] The records iterable of `decodeBackup` over the stream from `encodeBackup` yields records deeply equal to the input records, in the same order, for a fixture holding one record of every type.
- [unit] `decodeBackup` resolves with a header whose format is "VeyraBackup/1" and whose createdAt is the UTC ISO string of the date given to `encodeBackup`.
- [unit] `encodeBackup` ends the stream with a trailer line whose records value equals the number of records written.
- [unit] The trailer written by `encodeBackup` carries a sha256 equal to the SHA-256 of every preceding uncompressed byte.
- [unit] The stream from `encodeBackup` emits its header line before the record iterable is first pulled.
- [unit] `summarizeBackup` of an archive that `encodeBackup` wrote from zero records resolves with records 0.
- [unit] `summarizeBackup` resolves with a counts object that has one key for every entry of `BACKUP_RECORD_TYPES`, zero for an absent type.
- [unit] `decodeBackup` rejects with `BackupInvalidError` of reason "format" for a stream that is not gzip.
- [unit] `decodeBackup` rejects with `BackupInvalidError` of reason "format" for a header whose format is "VeyraBackup/2".
- [unit] The records iterable of `decodeBackup` yields every complete record and then throws `BackupInvalidError` of reason "checksum" when the uncompressed content ends without a trailer line.
- [unit] The records iterable of `decodeBackup` throws `BackupInvalidError` of reason "checksum" for a gzip stream truncated after the header.
- [unit] The records iterable of `decodeBackup` throws `BackupInvalidError` of reason "checksum" for a trailer whose sha256 value is wrong.
- [unit] The records iterable of `decodeBackup` throws `BackupInvalidError` of reason "checksum" for a trailer whose records value is wrong.
- [unit] The records iterable of `decodeBackup` throws `BackupInvalidError` of reason "checksum" for an archive with one more line after its trailer.
- [unit] The message of a `BackupInvalidError` thrown by the records iterable of `decodeBackup` for a wrong trailer equals "Backup archive is invalid: checksum".

### US-002: Reject malformed and dangling backup records

- [unit] The records iterable of `decodeBackup` throws `BackupInvalidError` of reason "record" for a line whose type is not in `BACKUP_RECORD_TYPES`.
- [unit] The records iterable of `decodeBackup` throws `BackupInvalidError` of reason "record" for a topic row that lacks its title key.
- [unit] The records iterable of `decodeBackup` throws `BackupInvalidError` of reason "record" for a topic row that carries a key outside the record table.
- [unit] The records iterable of `decodeBackup` throws `BackupInvalidError` of reason "record" for a renderJob row whose state is "running".
- [unit] The records iterable of `decodeBackup` throws `BackupInvalidError` of reason "record" for a media row whose bytesBase64 is not canonical padded base64.
- [unit] The records iterable of `decodeBackup` throws `BackupInvalidError` of reason "record" for a media row whose decoded bytesBase64 length differs from its size field.
- [unit] The records iterable of `decodeBackup` throws `BackupInvalidError` of reason "record" for a line longer than 100663296 bytes, including when that line is not JSON.
- [unit] The records iterable of `decodeBackup` throws `BackupInvalidError` of reason "record" for a source record that appears after the first claim record.
- [unit] The records iterable of `decodeBackup` throws `BackupInvalidError` of reason "reference" for a second topic record that repeats an id.
- [unit] The records iterable of `decodeBackup` throws `BackupInvalidError` of reason "reference" for a second brief record with the same topicId and version as an earlier one.
- [unit] The records iterable of `decodeBackup` throws `BackupInvalidError` of reason "reference" for a source whose topicId names no earlier topic.
- [unit] The records iterable of `decodeBackup` throws `BackupInvalidError` of reason "reference" for a revision whose snapshotId names a brief of another topic.
- [unit] The records iterable of `decodeBackup` throws `BackupInvalidError` of reason "reference" for a slot whose assetId names a media record of another topic.
- [unit] The records iterable of `decodeBackup` throws `BackupInvalidError` of reason "reference" for a previewArtifact whose jobId names no earlier previewJob.
- [unit] The records iterable of `decodeBackup` throws `BackupInvalidError` of reason "record", not "reference", for a claim row that both lacks its text key and names an unknown source.

### US-003: Back up and restore editorial work in the memory store

- [integration] After `restoreBackup` consumes the records of `exportBackup` from a seeded memory store, `list` on the restored store returns the same unarchived topics in the same order.
- [integration] After `restoreBackup`, `list` with the archived filter returns the same archived topics as the source store.
- [integration] After `restoreBackup`, `research` returns sources and claims deeply equal to the source store's for every topic.
- [integration] After `restoreBackup`, `readBrief` returns a view deeply equal to the source store's for a topic whose brief was flagged for review before the backup.
- [integration] After `restoreBackup`, `readRevisions` for Post returns the same history, version numbers and editorial decisions with their notes as the source store.
- [integration] After `restoreBackup`, `readRevisions` for Video returns the same history as the source store while the Post history of the same topic is unchanged.
- [integration] After `restoreBackup`, `saveRevision` against the restored Post head appends the next version number.
- [integration] The records of `exportBackup`, written through `encodeBackup`, form an archive that `summarizeBackup` accepts.
- [integration] A topic inserted after the first record of `exportBackup` was pulled is absent from the remaining records of that export.
- [integration] `restoreBackup` on a store that holds one archived topic resolves to `{conflict:true}` without pulling a record from the iterable.
- [integration] When the record iterable throws after several records, `restoreBackup` rejects with that error and `list` on the store returns no topic.
- [integration] `restoreBackup` resolves to counts whose value for every record type equals the number of records of that type it consumed.
- [integration] Two overlapping `restoreBackup` calls on one empty memory store end with exactly one resolved count and one `{conflict:true}`.
- [integration] After `restoreBackup`, a topic inserted next is returned by `list` ahead of every restored topic.

### US-004: Back up and restore media and jobs in the memory store

- [integration] After `restoreBackup` consumes the records of `exportBackup`, `listMedia` returns the same assets with the same names, sizes and rights as the source store.
- [integration] After `restoreBackup`, `readMedia` returns the same slot assignments for a saved Video revision as the source store.
- [integration] After `restoreBackup`, `exportCut` of an approved cut returns the same MP4 bytes as the source store.
- [integration] After `restoreBackup`, `readCutReview` returns the same recorded cut decision as the source store.
- [integration] After `restoreBackup`, `readNarration` shows the take selected before the backup as the selected take for its beat.
- [integration] After `restoreBackup`, `readTakeAudio` of a ready take returns the same recording bytes as the source store.
- [integration] After `restoreBackup`, `listMedia` reports a clip promoted before the backup as a derived asset with its original provenance.
- [integration] `exportBackup` writes a render job that was running as state "interrupted", and `readRender` on the restored store reads that job as interrupted with its last progress.
- [integration] After `restoreBackup`, `claimRender` returns the render job that was restored as interrupted.
- [integration] After `restoreBackup`, `claimTake` does not return a narration take that was restored as interrupted.
- [integration] `exportBackup` writes a queued preview job as queued, and `claimPreview` on the restored store returns that job.
- [integration] `exportBackup` writes a preview job that was running as state "interrupted", and `claimPreview` on the restored store returns that job.
- [integration] `exportBackup` writes a motion job that was running as state "interrupted", and `claimMotion` on the restored store does not return it.
- [integration] The lease value returned by `claimRender` on the source store appears nowhere in the records `exportBackup` yields.
- [integration] After `restoreBackup`, `queuePreview` repeated with its original request id and body returns the job that request created before the backup.

### US-005: Back up and restore the PostgreSQL store

- [integration] Every shared case of `backup-store-cases.mjs` passes against `PrismaTopicRepository` in the database suite.
- [integration] Every shared case of `backup-jobs-cases.mjs` passes against `PrismaTopicRepository` in the database suite.
- [integration] Records from `exportBackup` of a memory store restore into `PrismaTopicRepository` with `readRevisions` results equal to the memory store's.
- [integration] Records from `exportBackup` of `PrismaTopicRepository` restore into a memory store with `exportCut` bytes equal to the database store's.
- [integration] When the record iterable throws after several records, `restoreBackup` on `PrismaTopicRepository` rejects and a new connection counts zero rows in the topics table.
- [integration] Two overlapping `restoreBackup` calls with different archives on one empty database end with exactly one resolved count and one `{conflict:true}`.
- [integration] After `restoreBackup` on `PrismaTopicRepository`, `insert` of a new topic succeeds and `list` returns it ahead of every restored topic.
- [integration] After `restoreBackup` on `PrismaTopicRepository`, `importMedia` of a new asset succeeds and `listMedia` returns it after every restored asset.
- [integration] A topic committed by a second connection after the first record of `exportBackup` was pulled is absent from that export.
- [integration] `restoreBackup` on `PrismaTopicRepository` rejects with `BackupInvalidError` of reason "reference" for two renderJob records that share one dedupeKey, and the topics table stays empty.
- [integration] After `restoreBackup` on `PrismaTopicRepository`, `readMotion` returns a restored motion job, which proves its row was stored with transfer consent.
- [integration] A database failure during `exportBackup` rejects the iteration with `TopicStorageUnavailableError` and no driver detail in its message.
- [integration] A database failure during `restoreBackup` on `PrismaTopicRepository` rejects with `TopicStorageUnavailableError`.

### US-006: Download a backup over the loopback API

- [integration] `GET /backup` on a seeded app answers 200 with Content-Type application/vnd.veyra.backup.
- [integration] The body of `GET /backup` is an archive that `summarizeBackup` accepts with a topic count equal to the number of seeded topics.
- [integration] `GET /backup` on an app with no topic answers 200 with an archive of zero records.
- [integration] `GET /backup` sets Cache-Control no-store.
- [integration] `GET /backup` sets a Content-Disposition attachment filename of the form veyra-<UTC timestamp>.veyra-backup taken from the server clock.
- [integration] `GET /backup` with an Origin header answers 403 and makes no `exportBackup` call.
- [integration] `GET /backup` answers the existing 503 storage body when `exportBackup` fails with `TopicStorageUnavailableError` on its first pull.
- [integration] When `exportBackup` fails after its first record, the `GET /backup` connection ends and `summarizeBackup` rejects the received bytes.

### US-007: Restore a backup over the loopback API

- [integration] Posting the body of `GET /backup` from one app to `POST /restore` on a fresh app answers 201, and `GET /topics` on the fresh app returns the same topics.
- [integration] Posting to `POST /restore` the `GET /backup` body of an app seeded with at least one record of every type answers 201 with a count of at least 1 for every record type.
- [integration] The 201 body of `POST /restore` is the Result envelope with ret 0 and data equal to the `summarizeBackup` result for the same archive.
- [integration] `POST /restore` accepts a 4 MiB archive sent over a real loopback socket, which is larger than the default JSON body limit.
- [integration] `POST /restore` with Content-Type application/json answers 415 and makes no `restoreBackup` call.
- [integration] `POST /restore` with an Origin header answers 403 and makes no `restoreBackup` call.
- [integration] `POST /restore` with both an Origin header and Content-Type application/json answers 403, not 415.
- [integration] `POST /restore` on an app that holds one topic answers 409 with message "Installation is not empty".
- [integration] `POST /restore` on an app that holds one topic answers 409, not 400, when the posted archive also has a wrong checksum.
- [integration] `POST /restore` with an archive whose trailer checksum is wrong answers 400 with message "Backup archive is invalid: checksum".
- [integration] After `POST /restore` answered 400, `GET /topics` returns no topic.
- [integration] `POST /restore` whose upload is cut off by the client mid-body leaves `GET /topics` returning no topic.
- [integration] `POST /restore` answers the existing 503 storage body when `restoreBackup` rejects with `TopicStorageUnavailableError`.

### US-008: Create and verify a backup from the command line

- [integration] `run` with create and a new path against a listening seeded API writes a file that `summarizeBackup` accepts.
- [integration] `run` with create prints "Backup written to" with the path, record count and topic count to stdout and resolves 0.
- [integration] `run` with create and a path that already exists prints "File already exists" to stderr, resolves 1 and makes no request.
- [integration] `run` with create writes through a sibling .partial file created with mode 0600.
- [integration] `run` with create leaves no .partial file after success.
- [integration] `run` with create removes the .partial file and leaves the requested path absent when the downloaded stream ends before its trailer.
- [integration] `run` with create prints "File could not be written" to stderr and resolves 1 when the target directory does not exist.
- [integration] `run` with create prints "API is not reachable on 127.0.0.1:8080" to stderr and resolves 1 when the connection is refused.
- [integration] `run` with create resolves 1 without following when the API answers with a redirect.
- [integration] `run` with verify and a valid file prints "Backup is valid" with the record count, topic count and createdAt, and resolves 0.
- [integration] `run` with verify makes no request.
- [integration] `run` with verify and a file whose checksum is wrong prints "Backup archive is invalid: checksum" to stderr and resolves 1.
- [integration] `run` with verify and a missing file prints "File could not be read" to stderr and resolves 1.
- [integration] `run` with no subcommand, an unknown subcommand, a missing path or an extra argument prints the Usage line to stderr and resolves 2.
- [integration] The compiled `cli` module executed as a child process with verify and a valid file prints "Backup is valid" and exits with code 0.

### US-009: Restore a backup from the command line

- [integration] `run` with restore and a file created from one listening API restores into a second listening API, whose `GET /topics` then returns the same topics.
- [integration] `run` with restore prints "Restored" with the record count and topic count to stdout and resolves 0.
- [integration] `run` with restore and a file whose checksum is wrong prints "Backup archive is invalid: checksum" to stderr, resolves 1 and makes no request.
- [integration] `run` with restore and a missing file prints "File could not be read" to stderr and resolves 1.
- [integration] `run` with restore prints "Installation is not empty" to stderr and resolves 1 when the API answers 409.
- [integration] `run` with restore prints "API is not reachable on 127.0.0.1:8080" to stderr and resolves 1 when the connection is refused.
- [integration] `run` with restore prints "Backup request failed" to stderr and resolves 1 when the API answers 503.
- [integration] `DEFAULT_API_ORIGIN` exported by the `cli` module equals "http://127.0.0.1:8080", and importing the module starts no request and writes no output.

### US-010: Document backup and restore for the operator

- [review] `README.md` gains a "Backup and restore" section placed between "Run locally" and "Workspace".
- [review] The `README.md` section "Backup and restore" shows the three commands create, verify and restore as run from apps/api after a build.
- [review] The `README.md` section "Backup and restore" states that restore needs a running API whose installation holds no topic and that PostgreSQL migrations are applied first.
- [review] The `README.md` section "Backup and restore" states that the archive is not encrypted and holds every private media byte.
- [review] The `README.md` section "Backup and restore" states that a job that was running at backup time comes back as interrupted.
