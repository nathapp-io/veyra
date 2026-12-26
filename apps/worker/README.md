# Media worker

This optional Python 3.11+ package processes local media jobs.
The studio runs independently. No queue or render process starts on import.

Run these checks from this directory with uv.

```sh
uv sync --locked
uv run --locked pytest
uv run --locked ruff check .
uv run --locked mypy src tests
uv build
```

## Narration

Update the studio, API and worker together. Apply migrations through 0016 with
`bun run db:migrate` from `apps/api` when using PostgreSQL. The local API listens
on 127.0.0.1 port 8080. Install FFmpeg on the worker PATH for Kokoro and for
tempo changes to VoxCPM2 audio.

| Preset | Local setup | Starting speed |
| --- | --- | --- |
| River, Cedar | VoxCPM2, original directions | 100% |
| A3 | VoxCPM2 with synthetic River reference | 100% |
| C3 | VoxCPM2 with synthetic Cedar reference | 80% |
| D | Same direction as A3 without a reference | 100% |
| Puck, Heart | Kokoro ONNX with base rates 1.05 and 1.03 | 100% |

For VoxCPM2, start ComfyUI locally on 127.0.0.1 port 8196 with VoxCPM_TTS
and Apple MPS. A3 and C3 also need VoxCPM_VoiceCloning and the approved
synthetic recordings in the ComfyUI input directory. Name the original River
recording `cc005-river.flac` and Cedar `cc005-cedar.flac`. Keep them private
and provision them separately after restoring a backup. ComfyUI keeps its own
history and output files. A missing reference fails the request.

For Puck and Heart, use a separate Python environment with
`kokoro-onnx==0.6.1` and NumPy. Put `kokoro-v1.0.onnx` and `voices-v1.0.bin`
in the model directory. Set these worker-only variables to absolute paths.

```sh
export VEYRA_KOKORO_PYTHON=/path/to/kokoro-env/bin/python
export VEYRA_KOKORO_DIR=/path/to/models
```

Open Narration on a saved storyboard. Choose a beat or Continuous, select
a voice, adjust speed (75–125%) and confirm. From `apps/worker`, run
`uv run --locked python -m veyra_worker.narration` once per queued take.
Refresh Narration to listen. Kokoro is deterministic for the same settings.
VoxCPM2 uses the displayed seed and FFmpeg changes tempo after synthesis.

Choose a ready take per beat for the Narration takes soundtrack. For a single
continuous performance, select **Prepare WAV for Media**, review rights,
approve and import the file, assign it to Audio and select **Supplied WAV audio**
in Preview. This uses saved scene durations. Check the timing against the
captions before approval. No beat selection or Audio assignment changes
automatically. Limits are 4 MiB per FLAC take and 10 MiB per imported WAV.

## Embedded preview captions

Run `uv sync --locked` in `apps/worker` before starting the updated worker.
Update the worker and API together. Renderer 2 burns the saved caption into
each scene and still produces a five-cue WebVTT file. Existing MP4s retain
their original playback behavior. Queue a new preview to embed captions.

Pillow looks for Arial Bold or DejaVu Sans Bold and falls back to its built-in
font. Set `VEYRA_CAPTION_FONT` to a readable local font file for other scripts.
Check glyph coverage in a preview before approval. Shorten a caption if it
cannot fit in six lines. Scene timing follows the storyboard, including with
a continuous WAV.
