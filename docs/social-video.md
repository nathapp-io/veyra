# AI video in Social Studio

Open [the local Social Studio](http://127.0.0.1:51847/social) on the [offline stage](social-stage.md). The main workspace uses the social owner key. Use synthetic material only. The separate browser simulator does not run a model or worker.

## Make a campaign video

1. Choose **Create AI video** or **Campaigns → Add AI video**. Create a Video and Post topic or link an active Video or Both topic. Choose the brand, enter the title, campaign and starting caption, then select destinations. Each selected account gets its own caption and proposed MYT delivery time. If you leave starting copy empty the title seeds newly selected accounts.
2. **Save video drafts** creates the topic and drafts together. No generation job starts. In Posts open **Generate & review** above the linked accounts. The group count reflects current filters. Calendar keeps deliveries in date order. Review the guided request, source excerpts, model, available budget and consent before starting. The linked accounts share this production. Use **Return to campaign** to close the review panel. Closing it leaves running jobs alone.
3. Review evidence, script, scene directions, on-screen text, narration and the rendered video. For individual edits use **Full workspace**, **Storyboard**, **Media & motion**, **Narration** or **Review cut**. The optional Wan workflow animates an approved still from a saved Color or Simple storyboard. Check image rights, motion instructions and ComfyUI destination before submitting each request. A generated scene requires selection before rendering. Use the original still when output is unsuitable. See the [motion spec](specs/SPEC-016-motion-clips.md).
4. Approve the current script and separately approve the rendered cut. Use **Linked video drafts** on the topic or **Media → Open linked videos** to return. A missing approval, archived topic, changed evidence or newer ready cut may require fresh review.
5. On each destination draft expand **Preview and approve rendition**. Choose the original size or 9:16 (720×1280), square (1080×1080) or 16:9 (1280×720). Fit keeps the full frame with bars. Center crop fills the frame. Trim times refer to the source in seconds. End zero keeps the remainder. **Load approved video** prepares a private copy. Subtitle placement and timing apply to the separate WebVTT file. Captions already embedded in pixels remain fixed. Check frame edges, speech timing and text legibility.
6. Choose a cover frame during playback. Enter an optional allocated MYR cost for this delivery. Split shared costs across destinations to avoid double counting. Play to the end and confirm **Approve rendition**. The draft stores the topic, revision, render job, edit settings and MP4 digest. Reopen and load the approved version to download MP4, cover JPEG and available captions. Keep downloaded files private. The social archive stores references, so retain the matching topic media backup.
7. Select the reviewed posts and choose **Schedule reminders**. Draft creation, model consent, cut approval, rendition approval, scheduling and live authorization are separate actions. Missed slots need new times. Existing duplicate-text rules still apply on X. Use **Manage post** to update captions and times. To change a rendition, return to draft and review a new preview.
8. Record the actual link after posting. In **Analytics → Video performance**, select a publication week and 24-hour or seven-day window. Review views, interactions, video completion and allocated cost by destination and rendition. Enter completion only if the platform supplies it. Missing data stays distinct from zero. No billing data is fetched.

## Deployment and delivery

- Configure a model and the [media worker](../apps/worker/README.md) for real generation. The offline stage omits provider settings. Guided generation uses the existing Studio workflow. Wan image-to-video is optional and separate from guided scene drawings. No text-to-video service, model subscription or GPU is provisioned by this feature.
- Put FFmpeg with libx264 on the API host for resizing or trimming. Temporary files are removed after each render. One transformation can run at a time per API process. A changed encoder may require reapproval. The original untrimmed export bypasses transcoding.
- **Media** accepts rights-confirmed original MP4s up to 10 MiB. One-MiB chunks can resume after a failed transfer by retrying the same file, name, topic and rights within 15 minutes on the same API process. Restarting clears partial uploads. Generated scenes appear separately and cannot be attached as original media.
- Only Instagram Reels has a live video adapter. Follow the [owner delivery guide](social-operations.md) and provide the approved rendition through the configured immutable HTTPS origin with the digest filename. Check the hosted file yourself. Veyra checks the URL and local rendition and does not host or retrieve the remote file. Review the destination and approve each live job individually. Facebook, TikTok and X video delivery uses manual export and receipt entry. Covers and caption files are manual downloads. Never host private pilot assets.

## Offline verification

After a production build, run these from the checkout root using Node 24.

```sh
node --test apps/api/test/social-video.test.mjs
node --test apps/web/test/social-video-smoke.mjs
```

The [integration test](../apps/web/test/social-video-smoke.mjs) uses synthetic AI Studio steps and substitutes an FFmpeg test pattern for fixture video bytes after approval. It needs FFmpeg, ffprobe and a browser with H.264 playback. It checks four destinations, different framing, manual scheduling, media navigation and digest matching without contacting social networks. The [PostgreSQL check](social-stage.md#optional-campaign-storage-check) exercises the shared topic transaction using temporary tables. These checks do not validate GPU output quality, real costs or live delivery.
