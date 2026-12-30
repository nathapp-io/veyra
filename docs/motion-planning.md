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
