# V08 Post export — PRD fidelity

**Phases run** — 1 of 9 (--phase 9: phases 1-8 skipped by request)

## Summary

Phase 9 passed for the [PRD](prd.json) against [SPEC-008](../../../docs/specs/SPEC-008-post-export.md) on 8af8413. All 45 runtime criteria map to the same stories. No unresolved blockers or major findings.

**One minor difference.** Nax added the existing apps/web/package.json as read-only context for US-001. Its test script is relevant and the story stays within five context files. Kept the generated PRD unchanged.

## Checks

- All 30 integration criteria are verbatim. The 15 unit criteria retain order, arguments and expected results. Nax spells out filename and blob.type for 1–4, blob.arrayBuffer() for 5–6 including final CRLF, and blob.text() for 7–15. URL fragments, query strings and literal fallback examples survive. No orphan criteria or missing checks.
- Three story descriptions have 0, 3 and 0 list bullets respectively. All three agree on formatPostExport(revision, format), the saved Post identity and the existing panel boundary.

- All three stories target apps/web. US-001 is independent, US-002 depends on US-001 and US-003 depends on US-002. Each has 15 criteria within the project limit.
- All 11 context entries and four creates retain their roles. US-002 reads the formatter created by US-001. US-003 reads the download test created by US-002. No modifiedFiles authorizations, cleanup story or review-only checks are needed.
- All seven scope exclusions survive. The eligibility guarantee ends at the server read. No server write or change to shared types is required.
- The new formatPostExport call takes the checked revision and md or txt from the saved review button. The repeated click uses the same two arguments once. These three invocation checks describe new wiring. The existing GET returns the fields used for identity, eligibility and file bytes.
- Review corrections survive in the download records, enabled controls, block through automatic reload and explicit retry criteria. The validation is for planning only.

## Criterion mapping

Positions start at one within each story. Each row preserves the same runtime assertion.

| Spec | PRD | Behavior |
|---|---|---|
| US-001 #1 | US-001 #1 | Calling formatPostExport(revision, "md") with saved Post version 2 returns filename topic-{revision.topicId}-post-r2.md. |
| US-001 #2 | US-001 #2 | Calling formatPostExport(revision, "txt") with version 12 returns filename topic-{revision.topicId}-post-r12.txt. |
| US-001 #3 | US-001 #3 | The md result's blob.type is text/markdown;charset=utf-8. |
| US-001 #4 | US-001 #4 | The txt result's blob.type is text/plain;charset=utf-8. |
| US-001 #5 | US-001 #5 | The md blob bytes equal the original UTF-8 bytes for "# Café" with CRLF, a Markdown link and trailing spaces. |
| US-001 #6 | US-001 #6 | The txt blob bytes for "# Café" followed by CRLF, "茶" and final CRLF equal UTF-8 "Café" followed by CRLF, "茶" and final CRLF. |
| US-001 #7 | US-001 #7 | The txt result for "###### Title" is "Title". |
| US-001 #8 | US-001 #8 | The txt result for "#tag and a_b" is "#tag and a_b". |
| US-001 #9 | US-001 #9 | The txt result for "\*\*bold\*\* *soft* `code`" is "bold soft code". |
| US-001 #10 | US-001 #10 | The txt result for "See \*\*this\*\* \[guide](https://example.test/a_b#step)." is "See this guide (https://example.test/a_b#step).". |
| US-001 #11 | US-001 #11 | The txt result for "\[A](http://a.test) \[B](https://b.test?q=x&n=1)" is "A (http://a.test) B (https://b.test?q=x&n=1)". |
| US-001 #12 | US-001 #12 | The txt result for "https://a.test/x_y#p*z*" preserves that entire bare URL. |
| US-001 #13 | US-001 #13 | The txt result for "\[broken](https://a.test" preserves the literal line. |
| US-001 #14 | US-001 #14 | The txt result for "\[local](./a)" preserves the literal line. |
| US-001 #15 | US-001 #15 | The txt result for "A *literal" preserves the unmatched star. |
| US-002 #1 | US-002 #1 | Opening an archived Both topic with an unflagged Approved Post r2 and Draft Video shows the exact download label list \[Markdown, Plain text] in Post r2 Private review. |
| US-002 #2 | US-002 #2 | In the mounted studio only an unflagged Approved Post head offers downloads across empty history, Draft, In review, Changes requested, Recheck over Approved, historical Approved and Approved Video fixtures. |
| US-002 #3 | US-002 #3 | Clicking either download in an active Post topic issues one fresh GET /api/topics/{topicId}/outputs/Post/revisions with cache no-store. |
| US-002 #4 | US-002 #4 | With a spy on formatPostExport, clicking Markdown and resolving a matching eligible GET calls it once with the checked head revision and "md". |
| US-002 #5 | US-002 #5 | With a spy on formatPostExport, clicking Plain text and resolving a matching eligible GET calls it once with the checked head revision and "txt". |
| US-002 #6 | US-002 #6 | Clicking Markdown with a dirty editor yields one browser download record equal to {filename: topic-{topicId}-post-r2.md, bytes: saved r2 UTF-8}. |
| US-002 #7 | US-002 #7 | Clicking Plain text on approved r2 with "\[A](https://a.test)" yields one browser download record equal to {filename: topic-{topicId}-post-r2.txt, bytes: UTF-8 of "A (https://a.test)"}. |
| US-002 #8 | US-002 #8 | After a successful Markdown dispatch the browser releases the temporary object URL. |
| US-002 #9 | US-002 #9 | Clicking either download produces no file for a non-success HTTP response, invalid JSON, nonzero ret or missing data. |
| US-002 #10 | US-002 #10 | A fresh GET failing validView for the captured topic and Post produces no download. |
| US-002 #11 | US-002 #11 | A fresh GET with empty history or versions outside strictly decreasing positive safe integers produces no download. |
| US-002 #12 | US-002 #12 | A fresh GET whose head differs from the captured revision in id, version, snapshotId or text produces no download even if approved. |
| US-002 #13 | US-002 #13 | A fresh GET whose head lacks Approved status produces no download. |
| US-002 #14 | US-002 #14 | A fresh GET whose Approved head has needsReview true produces no download. |
| US-002 #15 | US-002 #15 | A successful download leaves the unsaved Post draft intact in the editor. |
| US-003 #1 | US-003 #1 | While a Markdown GET is held, triggering Plain text also results in just one export GET in total. |
| US-003 #2 | US-003 #2 | With a formatPostExport spy, triggering Markdown twice before resolving the held matching GET results in only one call with the checked revision and "md". |
| US-003 #3 | US-003 #3 | The mounted Post review disables downloads during a save, a revisions load or a blocked save or decision recovery. |
| US-003 #4 | US-003 #4 | While an export GET is held with a valid dirty draft, the enabled subset of \[Save, Reload outputs] is empty. |
| US-003 #5 | US-003 #5 | Switching to Video and back before the old Post export response arrives prevents that response from starting a file. |
| US-003 #6 | US-003 #6 | Closing Outputs and reopening the same topic before the old export fails leaves the new panel free of that stale error. |
| US-003 #7 | US-003 #7 | A failed network read or any rejected export response displays "Could not verify Post. Reload to retry." in Private review. |
| US-003 #8 | US-003 #8 | After failed verification, recording enabled download labels immediately, after Post to Video to Post with a successful automatic read, and after failed manual Reload yields the trace \[\[], \[], \[]]. |
| US-003 #9 | US-003 #9 | After failed verification a successful manual Reload of an eligible head enables a new explicit download. |
| US-003 #10 | US-003 #10 | The browser download count stays zero through failed verification and successful manual Reload until another explicit click. |
| US-003 #11 | US-003 #11 | A successful manual Reload showing a newer Draft leaves the old approval ineligible for download. |
| US-003 #12 | US-003 #12 | A browser download dispatch exception displays "Download failed. Try again." in Private review. |
| US-003 #13 | US-003 #13 | A dispatch exception releases the allocated object URL. |
| US-003 #14 | US-003 #14 | Clicking Markdown after a local dispatch failure starts a fresh verification GET. |
| US-003 #15 | US-003 #15 | After a successful Markdown download a subsequent Plain text click starts its own fresh verification GET. |
