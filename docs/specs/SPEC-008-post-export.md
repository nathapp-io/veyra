# SPEC: V08 Post export

## Summary

Download the current approved Post as Markdown or plain text from Private review. Preserve links and identify the saved revision in the filename.

## Motivation

[V07](SPEC-007-editorial-decisions.md) records approval against one immutable revision. Copying from the editor can include unsaved work, and yesterday's approval can survive a change to the evidence. Creators need a local file tied to the saved Post that still qualifies at download time.

## Design

### Approach

Follow the [studio example](../ui/studio.js) in the saved head's Private review region, including archived topics. A download belongs to a saved revision, independent of the editable draft and Video status. Recheck the captured Post against one fresh read. Eligibility is point-in-time at that read. No server write is needed.

### File format

Use UTF-8 without an added BOM. For topic 00000000-0000-4000-8000-000000000001 and version 2, suggest topic-00000000-0000-4000-8000-000000000001-post-r2.md or the same stem with .txt. For example, the saved Markdown

```text
# Café
See **this** [guide](https://example.test/a_b#step).
```

becomes

```text
Café
See this guide (https://example.test/a_b#step).
```

Use a small literal subset for text. Remove one leading heading marker (one to six hashes followed by a space). Scan left to right, treating simple inline links and bare HTTP(S) URLs as opaque before stripping paired double stars, single stars or single backticks around simple words. A simple link has a nonempty plain label and a whitespace-free HTTP(S) destination without parentheses. Preserve other characters. A line with unsupported bracket syntax can fall back to the original line unchanged.

### Failure Handling

Fail closed. A failed or inconsistent read offers manual Reload before retry. Discard superseded results silently. A local file initiation error permits another explicit click with a fresh check.

### Integration

Grounded at 8af8413. Baselines locate current code only. Implement the targets.

- Baseline: OutputsPanel in apps/web/app/outputs.tsx shows the head at slot.view.history[0] with decisions. Target: retain topicId, format, onBack and onDirtyChange props and add two downloads to the saved Post review. Reuse the session and pending patterns around selectKind and goBack.
- Read-only: GET /api/topics/{topicId}/outputs/Post/revisions with no-store returns Result<RevisionView> with ret 0 and data on success. validView(value, topicId, kind) validates identity and entry shapes but does not establish descending version order. RevisionEntry carries revision, needsReview and optional editorial.status. OutputRevision carries id, topicId, snapshotId, kind, version and text. The existing [browser fixture](../../apps/web/test/outputs-browser.mjs) supplies studio and revisionView.
- New web helper in app/post-export.ts. Example wiring for a matching head, with format md or txt and revision from the checked response.

```text
file = formatPostExport(revision, format)
create a temporary browser URL for the file's blob
start a download with file.filename
release the temporary URL after dispatch even on failure
```

## Out of Scope

- Exclude publishing, sharing, clipboard actions and Video downloads.
- Exclude AI, remote conversion, workers and external link fetching.
- Exclude API, database and shared contract changes. Use the existing revisions read.
- Exclude full Markdown parsing, HTML rendering and formatting inside nested constructs.
- Exclude authentication and access control in the private loopback studio.
- Exclude atomicity across devices after the successful read. Another client can change state before the browser saves the file.
- Exclude detecting browser cancellation or disk errors after dispatch because the page lacks a completion signal.

## Stories

1. **US-001: Format Post files** — `Workdir: apps/web`. No dependencies. Build a pure formatter for saved Post revisions. Exercise the TypeScript module with Node 24.
2. **US-002: Download a verified Post** — `Workdir: apps/web`. Depends on US-001. Add saved review controls and validate a fresh read before dispatch. Use the built studio and synthetic browser responses. Exercise the formatter seam with a spy in a mounted panel or a browser module substitution during testing.
3. **US-003: Recover interrupted exports** — `Workdir: apps/web`. Depends on US-002. Guard concurrent attempts and delayed results. Give the creator a recovery path in the mounted studio.

### Context Files

**US-001**

- `packages/contracts/src/index.ts`
- `docs/ui/studio.js`

**US-002**

- `apps/web/app/outputs.tsx`
- `apps/web/app/post-export.ts` — created by US-001
- `apps/web/test/outputs-browser.mjs`
- `apps/web/test/editorial-review.test.mjs`
- `docs/ui/studio.js`

**US-003**

- `apps/web/app/outputs.tsx`
- `apps/web/test/outputs-browser.mjs`
- `apps/web/test/editorial-actions.test.mjs`
- `apps/web/test/post-download.test.mjs` — created by US-002

### Creates

**US-001**

- `apps/web/app/post-export.ts`
- `apps/web/test/post-export.test.mjs`

**US-002**

- `apps/web/test/post-download.test.mjs`

**US-003**

- `apps/web/test/post-export-recovery.test.mjs`

### Modifies

None. Existing editorial assertions concern decisions and saved review state. The downloads are separate controls and existing tests retain their expectations.

### Seams

US-002 exercises formatPostExport from both download buttons after a fresh read. US-003 verifies a pending second click cannot invoke it again. The existing GET supplies all data.

## Acceptance Criteria

### US-001: Format Post files

- [unit] Calling formatPostExport(revision, "md") with saved Post version 2 returns filename topic-{revision.topicId}-post-r2.md.
- [unit] Calling formatPostExport(revision, "txt") with version 12 returns filename topic-{revision.topicId}-post-r12.txt.
- [unit] The md result's blob.type is text/markdown;charset=utf-8.
- [unit] The txt result's blob.type is text/plain;charset=utf-8.
- [unit] The md blob bytes equal the original UTF-8 bytes for "# Café" with CRLF, a Markdown link and trailing spaces.
- [unit] The txt blob bytes for "# Café" followed by CRLF, "茶" and final CRLF equal UTF-8 "Café" followed by CRLF, "茶" and final CRLF.
- [unit] The txt result for "###### Title" is "Title".
- [unit] The txt result for "#tag and a_b" is "#tag and a_b".
- [unit] The txt result for "**bold** *soft* `code`" is "bold soft code".
- [unit] The txt result for "See **this** [guide](https://example.test/a_b#step)." is "See this guide (https://example.test/a_b#step).".
- [unit] The txt result for "[A](http://a.test) [B](https://b.test?q=x&n=1)" is "A (http://a.test) B (https://b.test?q=x&n=1)".
- [unit] The txt result for "https://a.test/x_y#p*z*" preserves that entire bare URL.
- [unit] The txt result for "[broken](https://a.test" preserves the literal line.
- [unit] The txt result for "[local](./a)" preserves the literal line.
- [unit] The txt result for "A *literal" preserves the unmatched star.

### US-002: Download a verified Post

- [integration] Opening an archived Both topic with an unflagged Approved Post r2 and Draft Video shows the exact download label list [Markdown, Plain text] in Post r2 Private review.
- [integration] In the mounted studio only an unflagged Approved Post head offers downloads across empty history, Draft, In review, Changes requested, Recheck over Approved, historical Approved and Approved Video fixtures.
- [integration] Clicking either download in an active Post topic issues one fresh GET /api/topics/{topicId}/outputs/Post/revisions with cache no-store.
- [integration] With a spy on formatPostExport, clicking Markdown and resolving a matching eligible GET calls it once with the checked head revision and "md".
- [integration] With a spy on formatPostExport, clicking Plain text and resolving a matching eligible GET calls it once with the checked head revision and "txt".
- [integration] Clicking Markdown with a dirty editor yields one browser download record equal to {filename: topic-{topicId}-post-r2.md, bytes: saved r2 UTF-8}.
- [integration] Clicking Plain text on approved r2 with "[A](https://a.test)" yields one browser download record equal to {filename: topic-{topicId}-post-r2.txt, bytes: UTF-8 of "A (https://a.test)"}.
- [integration] After a successful Markdown dispatch the browser releases the temporary object URL.
- [integration] Clicking either download produces no file for a non-success HTTP response, invalid JSON, nonzero ret or missing data.
- [integration] A fresh GET failing validView for the captured topic and Post produces no download.
- [integration] A fresh GET with empty history or versions outside strictly decreasing positive safe integers produces no download.
- [integration] A fresh GET whose head differs from the captured revision in id, version, snapshotId or text produces no download even if approved.
- [integration] A fresh GET whose head lacks Approved status produces no download.
- [integration] A fresh GET whose Approved head has needsReview true produces no download.
- [integration] A successful download leaves the unsaved Post draft intact in the editor.

### US-003: Recover interrupted exports

- [integration] While a Markdown GET is held, triggering Plain text also results in just one export GET in total.
- [integration] With a formatPostExport spy, triggering Markdown twice before resolving the held matching GET results in only one call with the checked revision and "md".
- [integration] The mounted Post review disables downloads during a save, a revisions load or a blocked save or decision recovery.
- [integration] While an export GET is held with a valid dirty draft, the enabled subset of [Save, Reload outputs] is empty.
- [integration] Switching to Video and back before the old Post export response arrives prevents that response from starting a file.
- [integration] Closing Outputs and reopening the same topic before the old export fails leaves the new panel free of that stale error.
- [integration] A failed network read or any rejected export response displays "Could not verify Post. Reload to retry." in Private review.
- [integration] After failed verification, recording enabled download labels immediately, after Post to Video to Post with a successful automatic read, and after failed manual Reload yields the trace [[], [], []].
- [integration] After failed verification a successful manual Reload of an eligible head enables a new explicit download.
- [integration] The browser download count stays zero through failed verification and successful manual Reload until another explicit click.
- [integration] A successful manual Reload showing a newer Draft leaves the old approval ineligible for download.
- [integration] A browser download dispatch exception displays "Download failed. Try again." in Private review.
- [integration] A dispatch exception releases the allocated object URL.
- [integration] Clicking Markdown after a local dispatch failure starts a fresh verification GET.
- [integration] After a successful Markdown download a subsequent Plain text click starts its own fresh verification GET.

**Out of scope:** Atomicity beyond the server read is best effort because the browser cannot lock another client's writes.
