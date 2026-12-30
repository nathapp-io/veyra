# Veyra master plan

Veyra is a self-hosted studio for turning one researched idea into a written post, a short video or both. A creator should be able to finish a post while the video is still waiting for narration. The first release ends at private review and local export.

## Starting point

Use the [studio UI reference](ui/README.md) and [clickable mockup](ui/index.html) when writing web stories. The mockup shows the proposed release experience. Deliver each screen in step with its API dependencies.

The Next.js studio creates, filters, renames and archives topics through a local NestJS API. V01 through V11 have merged. Creators can compare a suggested Post from a frozen brief with their current revision. Accepting fills the editor and saving remains a separate action. Creators can preview model requests and review suggested topics, sources and claims before saving. Generated claims start unverified. Creators can download an eligible approved Post as Markdown or plain text. Private review records approval or requested changes for each saved revision. The Post editor supports comparison and restore as a new draft. Topics support citations, claim review, frozen evidence briefs and independent Post and Video revisions. Configured PostgreSQL preserves topics across restarts. Without a database URL, the in-memory demo resets on restart. The shared types live in `@veyra/contracts`. Creators can preview and confirm a fixed Nax-AI connection test for a configured provider and model. The worker directory is a placeholder.

## A creator's first complete project

1. Save a topic with Both selected. Restart the server and reopen it.
2. Attach two sources, check the claims and record a brief. Mark one uncertain claim for follow-up.
3. Draft the post using verified material. Approve revision 2 and download Markdown and plain text without configuring AI or a GPU.
4. Build a Color video from the same brief. Preview the spoken ending, correct one line and render again. Keep the approved post intact.
5. Review the exact video revision on a phone over a private connection. Download the approved MP4. Nothing publishes automatically.

## Delivery map

Every row owns one spec, one PRD, one nax workflow and one reviewable branch. IDs are stable. Dependencies mean the upstream change has merged before planning the consumer. Linked rows have a drafted spec. Remaining rows are proposed scopes and story estimates. Draft each against its merged prerequisites.

| ID | Capability | Needs | Stories | Evidence at completion |
| --- | --- | --- | ---: | --- |
| V01 | [Durable topics](specs/SPEC-001-topic-persistence.md) | Scaffold | 4 | Restarting the API preserves IDs and order in PostgreSQL. An unconfigured demo still works. |
| V02 | [Topic management](specs/SPEC-002-topic-management.md) | V01 | 5 | Open, retitle, filter, archive and restore a topic without losing its identity. |
| V03 | [Sources and claims](specs/SPEC-003-sources-and-claims.md) | V02 | 5 | Attach a URL or manual citation and record which claims are verified, disputed or open. |
| V04 | [Evidence brief](specs/SPEC-004-evidence-brief.md) | V03 | 6 | Freeze a brief with source references. A revised claim marks the linked brief for review. |
| V05 | [Independent output revisions](specs/SPEC-005-output-revisions.md) | V04 | 6 | Post and Video each point to their own revision history. Editing one keeps the other intact. |
| V06 | [Post editor](specs/SPEC-006-post-editor.md) | V05 | 3 | Save a manual standalone or companion post, compare revisions and restore prior text as a new revision. |
| V07 | [Editorial decisions](specs/SPEC-007-editorial-decisions.md) | V06 | 6 | Request changes or approve a specific revision. A stale review cannot approve a newer edit. |
| V08 | [Post export](specs/SPEC-008-post-export.md) | V07 | 3 | Download the approved Markdown and plain text with predictable filenames and preserved links. |
| V09 | [Nax-AI provider controls](specs/SPEC-009-provider-controls.md) | V04 | 5 | Select a configured provider and model, preview “Reply with OK” and confirm or cancel the connection test. Use a fake provider in tests. |
| V10 | [Assisted discovery and research](specs/SPEC-010-assisted-research.md) | V09 | 6 | Preview a model request and edit suggested topics, manual citations and claims before saving. Generated claims start unverified. |
| V11 | [Assisted writing](specs/SPEC-011-assisted-writing.md) | V09, V06 | 6 | Generate a suggested post from a selected brief, compare it with the current revision and accept or discard it. |
| V12 | [Video storyboard](specs/SPEC-012-video-storyboard.md) | V05 | 6 | Edit scenes, timing, delivery notes, captions and the spoken ending. Preview Color, Simple and Documentary treatments. |
| V13 | Private media library | V12 | 4–6 | Import approved photos, audio and clips, record usage rights and surface missing assets before render. |
| V14 | Render job lifecycle | V13 | 5–7 | An optional Python worker claims one job, reports progress and recovers interrupted jobs without duplicate outputs. |
| V15 | [Narration](specs/SPEC-015-narration.md) | V14 | 4–7 | Audition a short ComfyUI take, compare alternatives and replace one line without regenerating accepted audio. |
| V16 | [Motion clips](specs/SPEC-016-motion-clips.md) | V14 | 4–7 | Derive a short clip from an approved photo through a versioned ComfyUI workflow. Keep the still available when motion fails. |
| V17 | [Video composition](specs/SPEC-017-video-composition.md) | V14, V12 | 5–7 | FFmpeg renders a vertical preview with supplied media, timed captions and a complete audio ending. User-supplied audio works without V15 or V16. |
| V18 | Video approval and export | V17, V07 | 4–6 | Inspect sound and picture at a timestamp, request a revision or download the approved MP4 with the matching captions. |
| V19 | [Private mobile review](specs/SPEC-019-private-mobile-review.md) | V18, V08 | 4–6 | Review a specific revision over a user-managed private tunnel with responsive playback and explicit decisions. |
| V20 | [Backup and restore](specs/SPEC-020-backup-restore.md) | V18, V08 | 10 | Restore a synthetic project into an empty installation and verify its source links, media references and approval history. |

## Creative decisions to preserve

| Choice | Best fit | Review focus |
| --- | --- | --- |
| Post | Standalone explanation or companion to a clip | Lead with the useful conclusion. Keep the sources and revise independently of narration. |
| Color | Comparisons and measurable demonstrations | Hold the frame steady. Use color to distinguish values. Give viewers enough time to read the result. |
| Simple | Steps and quick teaching | Use a restrained layout with a heading and one clear fact. Allow a complete cut without source footage. |
| Documentary | Stories helped by real footage or credible motion | Use natural movement and a conversational spoken ending. If footage is missing, offer Simple and keep the original selection until the creator chooses. |

Start the storyboard with a hook, setup, observable change, result and practical takeaway. Treat 65–85 words as a starting point for a short narration. Tie spoken numbers and on-screen values to the same evidence record, including units. Keep AI suggestions editable. Never infer that a synthetic clip proves a real-world observation.

## First integration example

Use a synthetic question such as “How much space did this image conversion save?” Attach a fixture with 1,000 KB before and 600 KB after. Verify the 400 KB difference and 40% reduction. A post can explain the calculation while a Color card displays the comparison. A new 650 KB observation should flag both outputs for review. Correcting only the narration should leave the post approval intact.

## Release checkpoints

- **Persistent studio** follows V01–V02. Check both storage modes and recovery after an outage.
- **Post MVP** follows V03–V08. Demonstrate the entire written path offline. This is the first useful publishing preparation workflow.
- **Optional assistance** follows V09–V11. Schedule it independently of video. A failed model call leaves the human draft intact.
- **Video MVP** follows V12–V14 and V17–V18. V15 and V16 add generation options independently. Check narration for robotic delivery, room coloration, clipped words and timing drift. Reject implausible motion or distracting artifacts.
- **Self-hosted release candidate** follows V19–V20. Exercise the example project above, restore it and review it on a narrow screen. Resolve licensing before claiming an open-source release.

## Ownership and invariants

The API owns topics, sources, claims, brief snapshots, output revisions, decisions and jobs. The web app owns editing and preview. Keep shared wire types in `packages/contracts`. Keep storage rows, credential handling and provider configuration on the server. Use Nathapp NestJS conventions and its platform event bus for local notifications. Durable job state belongs in PostgreSQL.

A topic selects Post, Video or Both. Each active format has its own current revision. Each revision references a brief snapshot. A decision references one immutable revision. A new edit starts in draft. A source change flags affected outputs for recheck while retaining the historical decision. Export requires a current approval and no outstanding recheck.

Use Nax-AI for model interactions. Veyra has no direct Strata dependency. Use ComfyUI for optional media generation and FFmpeg for assembly. Keep worker inputs explicit and versioned. Store media privately outside Git. Use synthetic fixtures in tests and keep secrets out of logs.

## Execution policy

Target 3–7 stories per spec. **Cap each nax run at 15 stories.** Split independent capabilities first. If decomposition exceeds 15, split the spec at a testable boundary, state prerequisites and regenerate each PRD before execution. Never truncate acceptance criteria to fit.

1. Ground the next spec in current code. Assign one workspace per story and use root for repository-only work. Confirm the API request and response at each boundary.
2. Limit each story to 15 atomic acceptance criteria, 15 description bullets and five context files. Prefer smaller stories when there is an independent result.
3. Run `nax spec lint` and a fresh spec review. After planning, compare the PRD with the spec and check the actual story count before any run.
4. Verify build, lint, type checks and tests. Exercise the creator-visible path with synthetic data. Record review findings and merge prerequisites before downstream planning.
5. Before V14, decide the worker packaging and wire its real toolchain into nax. Before any remote exposure, separately design authentication and access control.

Public publishing, scheduling, analytics, billing, multi-tenant hosting and direct social-account connections require separate decisions. They are outside this release.

## Social studio expansion

Track phases S1–S7 and the subsequent learning workflow in the [social master plan](SOCIAL-PLAN.md). Live delivery remains separately gated.

## ComfyUI motion quality

[Motion planning and paired trial](motion-planning.md) extends V16. C1 adds scene advice and editable local moves. C2 previews framing and warns about short clips. C3 provides an offline trial generator with three controls and twelve planned comparisons. Real GPU quality evaluation remains pending.

[C4–C7](motion-planning.md#c4--inspect-and-compare) add local quality screening, per-take scores, transitions for short clips, versioned model choices and the campaign production dialog. Offline tests cover synthetic media and simulated model responses. GPU quality, memory use and timing remain open.
