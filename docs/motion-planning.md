# Motion planning and the paired Wan trial

## C1 · Decide what belongs in the scene

Open a saved Color or Simple video and its media library. Assign an imported PNG or JPEG to a visual beat. Open Motion and select that beat. A flagged brief, archived topic or Documentary board is ineligible.

Choose Slow push, Side slide or Locked camera locally, or select **Plan with AI**. The first click looks up the configured model. Review the saved line, caption, note, duration and beat before confirming. The model receives those fields and planning instructions. The image, filename and rights details stay out of the planning request. The planner uses the first configured Studio model. No model is required for the presets.

The AI can recommend real footage, a graphic, the original still or an illustrative move. Only a motion recommendation offers an editable direction. Applying a suggestion resets transfer consent. Changing the selected still clears an unedited suggestion. Check any manually entered text when reusing it across beats.

## C2 · Inspect before transferring

**Preview input crop** reads the assigned image from the local API and estimates the 480 × 832 centered framing. It reports the approximate fraction of original area retained. Check both ends of connections and critical features. Orientation handling and rounding can differ in the installed worker. Reframe the original separately and assign it again if necessary.

The timing warning compares the saved scene with 49 frames at 24 fps. It leaves the edit intact. Use a shorter insert with a graphic or choose footage that covers the whole scene. [The original permission and comparison steps](specs/SPEC-016-motion-clips.md) still apply. Planning does not queue anything.

## C3 · Offline comparison

From apps/worker, use a new private directory outside the checkout.

```sh
uv run --locked python -m veyra_worker.motion_trial /absolute/private/path/trial-01
```

This writes three synthetic illustration controls, twelve job-specific PNG copies and API graph files, a private key.csv, a blank scores.csv and a local review.html. Existing directories are refused. No GPU work starts. The fixtures exercise rigid connections, product geometry and foliage. Results on drawings cannot establish photorealism.

For an approved supervised comparison, use one exclusive GPU window. Check the ComfyUI queue, available memory, pinned nodes and model files first. The operator can import each control into a separate private test storyboard, then use key.csv in order to set the exact direction and seed for that still. Confirm each transfer separately. Use the existing single-job worker from apps/worker with `uv run --locked python -m veyra_worker.motion --exclusive`. Use an isolated queue so only the intended job can be claimed. The API supplies its own job ID. The saved graphs describe the expected workflow with trial IDs. Do not also submit them separately.

Keep a private mapping from trial job to actual job. Save each verified candidate beside review.html as the full blind_id followed by .mp4. Reload the gallery. Missing or undecodable clips show “Awaiting render”. Reviewers use only the gallery and scores.csv. Keep the key separate until scoring is complete. Pairs use seeds 4201 and 4202 in alternating A/B order. Only direction changes within each pair apart from job identity.

Rate identity, physical plausibility, stability, motion and usefulness on a 1–5 scale. Reject any changing device state, missing part or invented action. Require at least 4 in each category and preference over the still before considering a clip usable. Log actual time, memory, model versions and first failing frames. A mock worker pass verifies the request and media handling only.

## C4 · Inspect and compare

Select a ready attempt in Motion. Open **Check quality & compare** and click **Check frames**. The browser uses a separate local video element to sample 49 positions at 24 fps in a 480 × 832 clip. It downsamples each to 48 × 80 for brightness comparisons. The scan stops on playback failure, unexpected dimensions or duration, or timeout. No image is sent for analysis.

The initial heuristics flag 12 consecutive intervals with mean brightness change below 0.6, adjacent mean changes above 45, and frames whose average brightness falls below 8 or above 247 on a 0–255 scale. They can miss localized defects and can flag intentional movement. They are screening thresholds awaiting real-world calibration.

Score each candidate across five dimensions. Every rating must reach 4 for a strong result. Rejection overrides the average in the comparison. Ratings last for the current panel session. Use the offline scores file for a durable experiment. The separate **Use clip** action remains a human decision.

## C5 · Short clips and scene timing

The preview worker reads video stream duration. In Color and Simple scenes with captions, a known gap of at least one second fades the picture to the style background beneath the existing timed captions. Short end holds, stills, unknown durations and Documentary previews retain their prior behavior. Narration and cue timing stay unchanged.

To assign an imported insert in guided Color or Simple scenes, start the approved MP4 filename with its beat name, such as Hook-tour.mp4 or Setup.mp4. The first word must be Hook, Setup, Change, Result or Takeaway. Other MP4s stay out of the automatic selection. Existing pinned media and creator-edited illustrations retain priority.

In guided Color and Simple scenes, a clip of at least 0.3 seconds with at least 0.5 seconds left in the scene transitions to a labelled illustration from the saved caption. The 0.2-second dissolve uses FFmpeg xfade. Guided Documentary still requires sufficient real moving footage. Review the transition in the final cut, particularly when a file reports an inaccurate duration.

## C6 · Model and workflow selection

Apply migration 0024_motion_profiles before using the new choices with PostgreSQL. Update the worker before admitting new profiles. Each request freezes the selected name in its job and provenance. Switching profiles clears consent. Profile version and claim envelope version are independent. Each profile uses the original silent 49-frame H.264 output contract.

| Profile | Worker graph | Availability |
|---|---|---|
| wan22-i2v-v1 | Wan 2.2 TI2V 5B, 20 steps, shift 8 | Existing default |
| wan22-5b-shift5-v1 | Same 5B weights and seed handling, shift 5 | Experimental comparison |
| wan22-a14b-v1 | Wan 2.2 I2V A14B, Euler, 20 steps, CFG 3.5, switch experts at step 10 | Experimental and disabled by default on the worker |

A14B requires both wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors and wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors, wan_2.1_vae.safetensors and the existing UMT5 encoder. See the [ComfyUI Wan guide](https://docs.comfy.org/tutorials/video/wan/wan2_2). The graph uses WanImageToVideo and two KSamplerAdvanced nodes. The preset has only been tested with stubs. Verify installed nodes, capacity and weights independently. Enable VEYRA_ENABLE_WAN_A14B=yes only on a supervised compatible worker. A disabled worker fails a claimed A14B job before transferring the still. There is no automatic model download or fallback.

## C7 · Social Studio

In a video draft choose **Generate & review**. The production dialog includes AI Studio, Storyboard, Media & motion, Narration and Review cut for the same topic. Save work before switching tools. Opening the production room clears any loaded destination preview. Reload and inspect the rendition after changes. Choosing a model, scanning a candidate or navigating back to a campaign never approves or schedules a delivery.

For local verification, run the motion tests with VEYRA_TEST_MOTION_SCAN=yes to exercise real H.264 browser decoding with a synthetic frozen clip. The Social Studio video smoke test covers the in-dialog media and review steps.
