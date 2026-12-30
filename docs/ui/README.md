# Veyra studio UI reference

[Open the prototype](index.html) in a browser from the local checkout. It works offline. The illustrations, observations and output revisions are synthetic. Reload to reset. The [master plan](../MASTER-PLAN.md) defines delivery order.

[Topics](topics.png) · [Research](research.png) · [Post editor](post.png) · [Storyboard](storyboard.png) · [Phone review](review.png)

![Topic grid showing an approved post alongside a video awaiting review](topics.png)

## Connected studio

Each topic has a full page with a stable `?topic=<id>` address. Section links
add `&section=generate`, `&section=media` or another workspace section.
Archive addresses also include `&archive=1`. The library filters stay mounted
while a topic is open. Browser Back returns to the library after opening a
topic from a card. Protect unsaved output text when changing sections.

The Production tools button opens the actions available for that saved topic. See
[Topic pages](../../README.md#topic-pages) for the implemented behavior.
The static prototype below still illustrates the earlier navigation.

## Walk through a project

1. Open **How much space does WebP save?** Two file sizes are verified. The quality claim stays open. Compare Research with Brief.
2. Choose Review → Review Post. Download the approved r2 as Markdown or text.
3. Open Video → Takeaway. Edit the ending, save r3 and return to Review. Only the video returns to draft. Send it to review. The approved post stays downloadable.
4. At phone width, open Review queue and play the silent storyboard. Seek to a scene and request a change. Confirm that the note records the revision and timestamp.
5. Change the WebP source from 600 KB to 650 KB. Both outputs need a recheck. Reconcile the claim and brief, then save and approve a fresh revision before export. The sample numbers and text are authored examples. They do not recalculate automatically.

Use the file URL fragments `#research`, `#post`, `#video` and `#review` on a fresh page to open the example directly. The clickable prototype illustrates state transitions in memory. It has no API, persistent storage or publishing path. Provider requests, voice selection, assets, rendering, video export and restore are simulations. The phone player steps through captions over stills.

## Build order for apps/web

Build the shell and topic controls first. Introduce later controls alongside their backing feature. Hide unavailable actions and data. Keep the connected app's demo storage warning and API failure states. A database error must never show an empty demo backlog.

| Plan | Web surface | Implementation guidance |
| --- | --- | --- |
| V01–V02 | Studio shell, Topics, Archive | Use stable topic IDs. Offer search, grid/list, sort, format filters, rename, archive and restore. Post and Video filters include Both. Omit source counts and revision labels until available. Keep a neutral illustrated cover when media is missing. |
| V03–V04 | Research and Brief | Reference each claim to its source. Show open and disputed claims separately from verified material. Preserve immutable brief snapshots and flag affected outputs after evidence changes. |
| V05–V08 | Post, revision history, Review | Compare revisions and restore as a new draft. Bind decisions to an exact revision. Require current approval and no recheck for Markdown and text export. |
| V09–V11 | Settings, New topic, suggestions | Make assistance optional. Preview provider, model and outgoing material. Require explicit acceptance. Unverified suggestions and failures leave the human draft intact. |
| V12–V13 | Video and Media library | Keep five editable scene beats, durations, delivery notes, captions and a 9:16 preview. Use Color for comparison, Simple for teaching and Documentary for footage. Track rights, surface missing assets and offer an explicit fallback. |
| V14–V17 | Render jobs, narration and motion | Associate each job with one revision. Show progress, interruption and recovery. Support supplied audio, one-line replacement and retained originals after failed motion. |
| V18–V19 | Review queue and phone review | Put playback before decisions. Show exact revision, timestamp and feedback. Export the approved MP4 with matching captions. Keep access private. |
| V20 | Settings → Backup and restore | Preview contents and destination. Verify references and approvals after restore. |

## Visual and interaction rules

Use the [studio styles](studio.css) for reference and [the app mark](../../apps/web/app/icon.svg) with Veyra in system sans. Build reusable React components for the shell, topic card, output status, evidence row, revision controls, storyboard preview and decision panel. The static scripts demonstrate interactions only. Keep the API authoritative for state, revision IDs and export eligibility.

- Use midnight navy `#101126` for the canvas, `#15162E` for navigation, `#1B1C37` for panels and `#30314C` for borders. Primary text is `#FAF9FF`, secondary text `#A3A6C3`.
- Use violet `#8866FF` for selection, `#7853ED` behind white primary actions, mist `#C7BBFF` for focus, coral `#FF998B` for review, mint `#62D7B2` for approvals and amber `#FFCC81` for rechecks. Pair each state with text.
- Desktop uses a 226 px rail, 73 px header, 34 px page titles, 16 px panel corners and roughly 24 px gaps. Use consistent cover crops. Below 1251 px narrow the rail. At 900 px and below move it into a drawer.
- Use four columns from 1650 px, three from 1111 px, two from 701 px and one below that. Keep editorial work and supporting context side by side until 700 px. On phones, put the playable revision above approval actions.
- Preserve visible keyboard focus, descriptive control names, Escape dismissal and reduced motion. Keep menus separate from the card link. Provide touch targets of at least 44 px in the application. Confirm unsaved edits before navigation and reject stale approval requests on the server.

Validate at 390, 768 and 1440 px with long titles, missing assets, empty results, offline mode and a stale review. Keep production data and private files out of reference screenshots.
