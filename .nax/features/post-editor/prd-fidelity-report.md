# V06 Post editor PRD fidelity

**Phases run** — 1 of 9 (--phase 9: phases 1-8 skipped by request)

**Verdict** — Pass. No blockers, majors or minors. No changes to the generated [PRD](prd.json).

## Phase 9 summary

Compared the [reviewed spec](../../../docs/specs/SPEC-006-post-editor.md) with Nax 0.96.16 native-codex-ds output on feat/post-editor from 4266eb7. The earlier spec audit ran separately.

All 45 integration criteria retain their inputs and expected outcomes in the same story and order. No orphan criteria, static checks, new exports or cleanup work. Both dependency edges, all three apps/web assignments, 15 read entries, three new browser suites and two test modification reasons match. All seven exclusions survived without conflicting instructions. Each story has 15 criteria, five reads and at most four description bullets.

The final US-001 instructions retain the Draft label, blocked reload precedence, dirty state after a changed head and both browser assertion corrections. The final PRD includes separate modifiedFiles authorizations for save-revision.test.mjs and outputs.test.mjs. US-002 keeps the 768 px comparison and 390 px mobile checks. US-003 stages text without writing and checks duplicate activation and explicit retry.

Checked three new test filenames and zero new exported symbols for spelling drift. The [existing panel](../../../apps/web/app/outputs.tsx) and [contracts](../../../packages/contracts/src/index.ts) support all four save fixtures. US-001 criteria 11–12 and US-003 criteria 9 and 15 use the Post endpoint with snapshotId, expectedHeadId and text. The current Post head supplies the expected ID, including null for new Posts and P4 after recovery. This is a plan review. Application tests have not run for V06.

## Criterion mapping

Numbers are one-based within each story. Every row preserves the specified behavior.

### US-001 Continue a Post draft

| Spec | PRD | Spec criterion |
| ---: | ---: | --- |
| 1 | 1 | Opening Outputs on a Post topic shows the heading Post editor with a Standalone label. |
| 2 | 2 | Opening Post on a Both topic shows the Companion post label even without a saved Video. |
| 3 | 3 | Opening Post with empty history shows an empty Markdown textarea. |
| 4 | 4 | Opening Post with r2 above r1 fills the Markdown textarea with r2's literal multiline source. |
| 5 | 5 | Leaving a freshly populated Post through Back to topic triggers zero discard prompts. |
| 6 | 6 | Without a blocked save, a successful Post Reload advancing a clean r2 to r3 replaces the editor value with r3 text. |
| 7 | 7 | A delayed first Post response preserves text typed before the response arrived. |
| 8 | 8 | Reload advancing to r3 while a different unsaved Post draft is held keeps that draft. |
| 9 | 9 | Reload returning a head matching the held Post text permits Back to topic without a discard prompt. |
| 10 | 10 | A delayed Post read after switching to Video leaves the Video editor value untouched. |
| 11 | 11 | Saving edited Markdown on a standalone Post with no history sends exactly {snapshotId: S1, expectedHeadId: null, text: "# Title"} to POST /api/topics/:id/outputs/Post/revisions for selected S1 and input "# Title". |
| 12 | 12 | On Both with Video head V2 and Post head P1, editing Post to "Copy" and saving with S2 selected sends exactly {snapshotId: S2, expectedHeadId: P1, text: "Copy"} to POST /api/topics/:id/outputs/Post/revisions. |
| 13 | 13 | After a 409 saving clean r3 text with a different eligible brief, Reload to different r4 text retains r3 in Draft. |
| 14 | 14 | After a 409 saving clean r3 with another brief and Reload to different r4 text, Back to topic prompts before discarding retained r3 text. |
| 15 | 15 | At 390 px the Post editor panel sits above Revision history. |

### US-002 Compare saved Posts

| Spec | PRD | Spec criterion |
| ---: | ---: | --- |
| 1 | 1 | Opening Post with fewer than two saved revisions offers zero Compare controls. |
| 2 | 2 | Opening Post with r3, r2 and r1 offers exactly Compare r2 and Compare r1 as comparison actions. |
| 3 | 3 | Activating Compare r1 by keyboard shows a read-only pair labeled r1 · Brief 1 and r3 · Brief 3 for those saved versions. |
| 4 | 4 | Comparing r1 against r3 while editing unsaved text shows r3's saved text as the current side. |
| 5 | 5 | Comparing r1 with multiline "&lt;b&gt;old&lt;/b&gt;" source displays its literal lines as text. |
| 6 | 6 | Comparing flagged r1 with unflagged r3 places Needs review only on the r1 comparison side. |
| 7 | 7 | Switching from Compare r1 to Compare r2 preserves the unsaved Markdown value. |
| 8 | 8 | Closing Compare r1 restores focus to its Compare r1 button. |
| 9 | 9 | A successful Post Reload closes an open comparison. |
| 10 | 10 | Saving a new Post successfully closes an open comparison. |
| 11 | 11 | Switching to Video and back leaves the Post comparison closed. |
| 12 | 12 | At 768 px the two saved Post texts appear side by side. |
| 13 | 13 | At 390 px the older Post text stacks above the current text. |
| 14 | 14 | At 390 px comparing a 4000-character unbroken Post keeps the page within viewport width. |
| 15 | 15 | At 390 px each Compare r1 button has a touch height of at least 44 px. |

### US-003 Restore as a new draft

| Spec | PRD | Spec criterion |
| ---: | ---: | --- |
| 1 | 1 | With selected eligible S2, Restore as new draft from flagged r1 on S1 fills the editor with r1 text after accepting discard of a dirty draft. |
| 2 | 2 | Declining the discard prompt on Restore as new draft preserves the unsaved Markdown text. |
| 3 | 3 | Restoring r1 over clean r3 stages its text without a discard prompt. |
| 4 | 4 | Activating Restore as new draft sends zero POST requests before explicit Save revision. |
| 5 | 5 | After staging different r1 text, Back to topic requests discard confirmation. |
| 6 | 6 | With no selected eligible brief, Restore as new draft is disabled. |
| 7 | 7 | During a pending Post Reload, Restore as new draft is disabled in the open comparison. |
| 8 | 8 | During a pending Post save, Restore as new draft is disabled in the open comparison. |
| 9 | 9 | After staging "Earlier copy" from r1 on S1 over r3 with S2 selected, intercept Save revision and observe exactly {snapshotId: S2, expectedHeadId: P3, text: "Earlier copy"} at POST /api/topics/:id/outputs/Post/revisions. |
| 10 | 10 | Repeated Save revision activation while the restored Post request is pending produces only one POST. |
| 11 | 11 | A 201 returning restored r4 above r3 through r1 displays the four returned history entries in that order with their original text. |
| 12 | 12 | Saving staged text identical to the current Post head with the same snapshot sends zero POST requests. |
| 13 | 13 | A 409 after saving restored text keeps that text in the Markdown editor. |
| 14 | 14 | After a 409 the restored Post Save revision control remains disabled until successful manual Reload. |
| 15 | 15 | After a 409 and successful Reload to P4 with S2 still selected, explicitly saving the edited restoration sends exactly {snapshotId: S2, expectedHeadId: P4, text: "Edited"} to POST /api/topics/:id/outputs/Post/revisions for input "Edited". |
