# V18 Video approval and export fidelity review

Compared the [specification](../../../docs/specs/SPEC-018-video-approval-export.md) at af65876 with the [offline PRD](prd.json) on feat/video-approval-export.

| Story | Workspace | Depends on | Exact criteria | Context files | New files | Authorized test edits |
|---|---|---|---:|---:|---:|---:|
| US-001 | packages/contracts | None | 12 | 2 | 1 | 0 |
| US-002 | apps/api | US-001 | 15 | 5 | 4 | 0 |
| US-003 | apps/api | US-002 | 15 | 5 | 3 | 0 |
| US-004 | apps/api | US-003 | 15 | 5 | 1 | 0 |
| US-005 | apps/web | US-004 | 15 | 4 | 1 | 1 |
| US-006 | apps/web | US-005 | 14 | 4 | 1 | 1 |

## Specification review

The first reviewer found that the browser suite pins the three preview routes. Both web stories now authorize the staged changes in video-preview.test.mjs, retaining worker isolation. Added rejection cases for invalid inputs, stale cuts and ambiguous responses. The second reviewer found no blockers. Addressed the remaining findings by naming test targets, covering 409 recovery and irrelevant audio changes, and defining the ordered eligibility query as the point at which concurrent completions count. Strict lint passed without warnings.

A synthetic 458-frame MP4 at 30 fps measured 15.266667 seconds in FFprobe. The matching five-cue WebVTT ended at 15267 ms. Both feedback examples fall in the final cue. This checks the fixture timing only.

## PRD review

All 86 criteria and five exclusions match the spec in order. The six workspace assignments and dependencies match their story declarations. All context files exist and the eleven creation paths are free. Both web stories retain the applicable test authorization. The classifier runs in shadow mode, so criterion counts place all six stories in the complex tier.

Independent Phase 9 found one major omission and no blockers. The compiler omitted the explicit Post export safeguard from the Seams section. Added the exact preservation sentence to US-005 and US-006 descriptions. No criteria were added. All 25 design assignments matched and the reviewer found no additional tests requiring edits. The compiler check passed after the correction.
