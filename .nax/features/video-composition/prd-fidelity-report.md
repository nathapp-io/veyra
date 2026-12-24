# V17 Video composition fidelity review

Compared the [reviewed specification](../../../docs/specs/SPEC-017-video-composition.md) at cc65f47 with the [offline PRD](prd.json) on feat/video-composition.

| Story | Workspace | Depends on | Exact criteria | Context files | New files |
|---|---|---|---:|---:|---:|
| US-001 | packages/contracts | None | 13 | 2 | 1 |
| US-002 | apps/api | US-001 | 15 | 6 | 4 |
| US-003 | apps/api | US-002 | 15 | 4 | 2 |
| US-004 | apps/api | US-003 | 15 | 5 | 2 |
| US-005 | apps/worker | US-004 | 15 | 2 | 2 |
| US-006 | apps/worker | US-005 | 15 | 2 | 2 |
| US-007 | apps/web | US-006 | 15 | 6 | 2 |

The first review identified missing visual MIME information, ambiguous input IDs, incomplete claim identity and uncertain replay handling. The specification now defines the snapshot fields, source and ID pairs, acknowledgement checks and authoritative replay. It also specifies boundary fixtures and renderer inputs. A second reviewer cleared phases 1–8. Strict lint passed without warnings.

FFprobe read 30 video packets from a synthetic 64 MiB MP4 and five cues from a 64 KiB WebVTT fixture. A separate synthetic timing check preserved a tone in the last intended 10 ms across a 308-frame encode. These checks exercise the examples only.

Independent phase 9 found zero blockers, majors or minors. All 103 criteria, five exclusions, design assignments, dependencies and paths survived compilation. The story text covers the seams and preservation rules. Existing tests require no authorized changes. Compiler check returned ok with zero added criteria.

The classifier runs in shadow mode. Criterion counts place all seven stories in the complex tier. Precheck passed 22 checks with zero failures and four warnings concerning Strata routing, HTTP credential transport, credential source and story size. All stories remain pending.
