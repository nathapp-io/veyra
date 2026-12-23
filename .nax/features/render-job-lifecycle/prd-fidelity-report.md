# V14 render job lifecycle fidelity review

Compared [SPEC-014](../../../docs/specs/SPEC-014-render-job-lifecycle.md) with the [PRD](prd.json) on feat/render-job-lifecycle. Nax 0.96.17 used native-codex-ds.

**Phases run** 1 of 9 (--phase 9: phases 1-8 skipped by request)

## Summary

Phase 9 passed. The table maps every criterion by ordinal within its story. Each range maps one to one in order, after removing the authoring tags. The preceding independent spec reviews are separate from this comparison.

| Story | Workdir | Dependency | Spec → PRD ordinals | Reads | Creates |
|---|---|---|---|---:|---:|
| US-001 | packages/contracts | None | 1–12 → 1–12 | 2 | 1 |
| US-002 | apps/api | US-001 | 1–14 → 1–14 | 5 | 4 |
| US-003 | apps/api | US-002 | 1–15 → 1–15 | 5 | 1 |
| US-004 | apps/api | US-003 | 1–14 → 1–14 | 5 | 2 |
| US-005 | apps/worker | US-004 | 1–14 → 1–14 | 3 | 2 |
| US-006 | apps/web | US-005 | 1–14 → 1–14 | 5 | 1 |

All 83 criteria match. No missing, orphaned or weakened assertions. All 9 exclusions remain in the feature list. Dependencies match the declared sequence. No cleanup or existing assertion replacement is required. The US-003 read of render-store-cases.mjs is valid because US-002 creates it before use.

The Fastify route spies, worker transport captures and browser requests exercise new entry points. No invocation depends on an unverified existing call chain. Admission precedes deduplication. The worker stops on invalid replies. The browser checks both worker paths and requires Refresh after an ambiguous write. The receipt carries a job ID and version and grants no playback or export permission.

Nax omitted the mechanism tags as expected. 77 criteria otherwise match verbatim. US-004 criteria 1–4 preserve the injected method, path, payload, spy arguments and call count. US-006 criteria 3 and 6 preserve the built studio actions, proxy prefix and loopback requests. These six wording changes retain the test behavior. No PRD edits were necessary.

The expiry checks cover both repeated eligible admission and lookup. All 25 context paths and 11 new paths retain their roles across the four workspaces. All six stories are pending.
