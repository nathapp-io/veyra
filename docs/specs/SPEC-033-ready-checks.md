# SPEC: Ready to post

## Summary

Every planned post in Social studio shows a short list of checks: what is fine, what to look at, and what must be fixed before Veyra may publish it. AI-made media is marked for disclosure by default. Images get a description for people who cannot see them. The checks work for posts that are posted by hand, so they need no connected account. It follows [SPEC-028](SPEC-028-post-versions.md), whose caption checks it reuses.

## Motivation

A post passes through an approval of its source, but nothing looks at the post itself. A caption edited afterwards can hold a number nobody checked, Markdown signs that show as characters, or too much text for its network. Veyra's videos use a synthetic voice, and Meta and TikTok ask creators to label realistic AI-made video and audio. Veyra has no place to record that and no reminder.

## Approaches

- **Checks calculated from the saved post, with a few that block live publishing.** Nothing goes out of date, and a creator who posts by hand is helped and never stopped. Proposed.
- **Checks that block every reminder.** Stricter, but a wrong hint would stop a reminder that publishes nothing, and creators would learn to click past it.
- **An AI review of each post.** Could judge tone and openings, but it costs a request for each post, and its answer is an opinion that looks like a check.

## Changes to the proposal

- **No check for a strong first line.** Code cannot judge that, and a wrong verdict would look like a fact.
- **No AI draft of an image description.** The current model request carries text only. The creator writes it.
- **No label burned into the video.** William decided this on 31 December 2026, together with disclosure on by default, a reason for switching it off, and no label on reviewed text.

## Requirements

### R1 The list

- Each open post in Posts and Calendar has a `Ready to post` line with its result: `Ready`, `2 to look at` or `1 to fix`. Opening it shows every check with one sentence and, where there is one, the place to fix it.
- A check has one of four results: fine, look at, fix, or could not check. A check that could not run is never shown as fine, and the line then says so.
- No score and no percentage. Posted and cancelled posts have no list.
- The list describes the saved post. With unsaved edits it says that it shows the saved version.

### R2 The checks

| Check | Look at | Fix |
|---|---|---|
| Length | Over 280 on X, where some accounts may post more. Over 2,200 on TikTok. No documented limit on Facebook, so only the count is shown | Over 2,200 on Instagram |
| Hashtags | More than 5 on Instagram | More than 30 on Instagram |
| Mentions | | More than 20 on Instagram |
| Leftovers | Markdown signs such as `**`, `##` or `[text](link)`, and placeholders such as `TODO` or `[link]` | |
| Facts | Numbers and links that the approved source does not have | |
| Avoided words | Words the brand avoids, when a brand profile matches | |
| Repeats | The same or nearly the same text as another post of this account, planned or posted, within 90 days | |
| Source | No source is linked, so nothing was compared | The source changed or is no longer approved |
| AI disclosure | Veyra cannot tell whether the media was made with AI, or the label was switched off | |
| Image description | An attached image has none | |
| Captions | The video has no captions, or words of the approved script are missing from them | |

- Length, hashtag, number, link and avoided-word rules are the ones of SPEC-028. X posts keep their stricter rule about similar text.
- Facts compares a caption with the text of its linked Post or script. A caption in another language follows the same allowances as a post version.
- A video that was shortened in Social keeps the captions inside it, so complete captions stay complete. When words are missing from the full captions, the result for the shorter cut is `Could not check`. An imported clip reads `Could not check` too, because Veyra cannot see its captions.
- The composer counts while the creator types and the server counts again. One set of captions tests both.

### R3 What blocks

- `Fix` blocks `Review live publishing`, and the API refuses the same approval. Nothing else is blocked: saving, reminders, pausing and recording a post by hand work as before.
- The API runs the blocking checks again just before it sends. A post that no longer passes is paused with the reason, and nothing is sent.
- The approval records whether the media carries the label. If that differs when the post is due, it is paused and nothing is sent.
- `Look at` never blocks. The live confirmation repeats those lines, so they are read once more.

### R4 AI disclosure

- Each post with media has one setting: `Label as made with AI`, or `No label`.
- It starts as `Label` for a video with narration made by Veyra or with a generated scene, and for a generated clip. Veyra takes this from its own records of the cut and the asset, never from a file name.
- Switching it off for one of these asks for a short reason, which is stored with the post and shown in its history.
- For imported media Veyra cannot know. The setting starts as `Not decided`, the check says `Look at`, and the creator chooses. `No label` needs no reason there.
- A text post without media has no setting and no label.
- Choosing another cut or attachment starts the setting again. A reason belongs to the media it was given for.
- Changing the setting withdraws a live approval that is still queued, like any other edit.

### R5 Where the label goes

- **Posting by hand.** The post shows the steps for its network, such as `Turn on the AI-generated content setting before you post`. They name the setting in general words, because the apps change their menus.
- **Instagram through Veyra.** The request carries `is_ai_generated` when the post is labeled. Meta documents the field but does not say whether it covers Reels. If Instagram refuses it, the post is paused. It is never sent again without the label.
- **X and Facebook through Veyra.** Only text is sent there today, so no label is needed. Media added later must bring its own label.
- A labeled video is never approved for live publishing to a network that cannot receive the label.

### R6 Image descriptions

- A post with an attached image has a field `Describe the image`, at most 1,000 characters, which is the limit Instagram documents.
- It belongs to the post, because it is written in that account's language. `Duplicate` takes it along.
- Posting by hand shows it with a `Copy` button. Veyra does not send images today, so it is sent nowhere.
- An image that only decorates can be marked `No description needed`.

### R7 Storage and access

- The setting, its reason and the description are stored in the planned post. No table or column is added.
- Older posts have none of them and read as not decided. The social backup includes them, and older backups restore as before.
- The list is calculated when it is read and is not stored. It needs the social owner key, like the rest of Social.
- Logs and errors name ids and the name of a check, never a caption, a description or a reason.

## Out of Scope

- Checking facts, tone, spelling or the quality of an opening.
- Paid partnership and promotion labels, music rights, and tracking links.
- AI requests of any kind.
- Checks on the topic pages before a post reaches Social.
- Listing posts on the Review page, which has no access to the social key.

## Known Limits

- The list cannot say that a post is allowed or lawful. The creator decides whether content is realistic enough to need a label, and the default is to label.
- Imported media made with AI elsewhere is known only when the creator says so.
- A wrong statement without a number or link is not found.
- Veyra cannot see whether the label was really switched on in an app.
- The captions are compared with the script, not with the sound. A word the voice dropped or changed is not noticed here.

## Acceptance

- A video with Veyra's narration starts labeled. Switching that off without a reason is refused, by the page and by the API.
- Another cut or attachment starts the setting again, and an old reason never carries over.
- An imported clip reads `Not decided`, and a text post shows no setting.
- An Instagram caption of 2,200 characters passes and one of 2,201 blocks live approval. Both can still be a reminder.
- A post that is approved and then fails a blocking check is paused before anything is sent.
- The Instagram request holds the label exactly when the post is labeled. A refusal of the label never leads to a request without it.
- A changed number, Markdown signs, a placeholder, an avoided word and a repeated caption are each listed once. A clean post is `Ready`.
- A source or media file that cannot be read gives `Could not check`, and never `Ready`.
- Old posts, old backups and the demo work as before.
- Every provider request in the tests goes to a local stand-in. Nothing is published.
- The list, the setting and the fields work by keyboard and at 320, 390, 1000 and 1440 px.

## Sources

Read on 1 January 2027, except where noted.

- [Instagram publishing reference](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media): 2,200 characters, 30 hashtags, 20 mentions, `is_ai_generated`, and `alt_text` for images up to 1,000 characters.
- [Meta on labeling AI-made content](https://about.fb.com/news/2024/02/labeling-ai-generated-images-on-facebook-instagram-and-threads/): asks for a label on photorealistic video and realistic-sounding audio. Seen as a search summary only, and the announcement is from 2024. Meta's current help page could not be read.
- [TikTok on AI-generated content](https://support.tiktok.com/en/using-tiktok/creating-videos/ai-generated-content): asks for a label on realistic images, audio and video. Seen as a search summary only.
- [TikTok direct post reference](https://developers.tiktok.com/doc/content-posting-api-reference-direct-post): 2,200 UTF-16 units.
