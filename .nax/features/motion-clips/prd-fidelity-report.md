# V16 Motion clips fidelity review

Compared the [specification](../../../docs/specs/SPEC-016-motion-clips.md) at 312467e with the [offline PRD](prd.json) on feat/motion-clips.

| Story | Workspace | Depends on | Exact criteria | Context files | New files |
|---|---|---|---:|---:|---:|
| US-001 | packages/contracts | None | 13 | 2 | 1 |
| US-002 | apps/api | US-001 | 14 | 5 | 4 |
| US-003 | apps/api | US-002 | 15 | 5 | 3 |
| US-004 | apps/api | US-003 | 15 | 5 | 3 |
| US-005 | apps/api | US-004 | 15 | 5 | 2 |
| US-006 | apps/worker | US-005 | 15 | 5 | 3 |
| US-007 | apps/web | US-006 | 15 | 5 | 2 |

## Specification review

The independent reviewer found no blocker, two major ambiguities and two minor ones. The studio now presents the filename, ID and rights before consent. Comparison bytes come from the authorized job. A lost queue response requires explicit replay using the original request ID. Claim accepts an empty object and rejects extra keys. Motion adds a nonempty mdat check beyond V17 box presence. Each correction has a test in the spec. Strict lint passed with zero warnings.

Two synthetic H.264 fixtures at 480 × 832 and 24 fps decoded all 49 frames in FFmpeg. A trailing free box brought them to 10,485,760 and 10,485,761 bytes. Each compact finish request measured 13,981,080 bytes including a UUID lease, below the 16 MiB wire limit. This verifies the boundary examples only. No inference or application implementation was run.

## PRD review

The seven story IDs, workspaces, dependencies, 102 criteria, five exclusions and ordered file lists match the specification. All read paths exist and all 18 creation paths are free. No edits to existing tests are authorized. Each description has 12 bullets. The classifier is in shadow mode, so criterion counts place every story in the complex tier.

Independent Phase 9 found no blockers and one major omission. The compiler skipped the preservation rule under Modifies. Restored its exact wording in US-001, US-005 and US-007 descriptions. Existing import fixtures remain valid, and the six-route test in video-preview.test.mjs filters preview paths separately. The integration rules under Seams survive in the descriptions and criteria. All shared design sections and three worker-only sections reached their intended stories. The compiler check passed with zero added criteria.
