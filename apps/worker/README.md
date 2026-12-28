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

## Guided studio scene drawings

Color and Simple scenes without an approved image get an original drawing.
Color is dark, Simple is light. The storyboard step picks one of six fixed
layouts per scene and fills in short words:

| Layout | Shows |
| --- | --- |
| `card` | A title and subtitle on one solid panel |
| `grid` | Two to four things side by side |
| `steps` | Two to four stages joined by arrows |
| `inside` | A whole and its one to three parts, or a group and its kinds, in no order |
| `ask` | A text input, a question and its answer |
| `ask-photo` | The same with a picture symbol as the input |

When the topic title compares exactly two things, an opening `card` becomes
`versus`: both names from the title, in two equally strong panels. The API makes
this change; the storyboard step cannot pick `versus`. A title whose names do not
stand alone, such as a question, keeps the card. After an update, restart the
worker together with the API: an older worker refuses `versus`.

Words shrink to fit and stay above the highest point a burned-in caption can
reach. A scene without a usable drawing gets a plain title card. The API drops
a drawing that shows a number its scene, topic title or cited quotes do not
contain. Other on-screen words are not checked against sources; the review page
lists them under the script so you can read them before approval.

## Guided studio alignment and composition

Run `uv run --locked python -m veyra_worker.studio` for supervised candidate
jobs. It remains loopback-only and does not change the manual workers.
FFmpeg/ffprobe are required. Missing local voice or alignment tooling is
omitted from the heartbeat; Post work remains usable independently.

For word timestamps, provision a separate Python environment with one of these
runtimes and an already downloaded, complete Whisper model directory:

- `faster-whisper` with a CTranslate2 model (`model.bin`, config, tokenizer and
  vocabulary files). Runs on the CPU.
- `mlx-whisper` with an MLX model (`config.json` and `weights.npz` or
  `weights.safetensors`). Apple silicon only.

The files in the directory pick the runtime. Set explicit absolute local paths;
model names and remote URLs are refused. Nothing installs or downloads a model
when the worker runs.

```sh
export VEYRA_ALIGNER_PYTHON=/path/to/aligner-env/bin/python
export VEYRA_ALIGNER_MODEL=/path/to/local/whisper-model
```

Readiness loads that local model offline (`int8` for `faster-whisper`).
Recognition receives decoded audio, **not** the script or a prompt hint.
Every recognized letter and digit must match the requested line in order,
including the ending; letter spacing is ignored, so "V L M" may be heard as
"VLM". Decimal points, ranges and percent signs must match: 3.5 is never 35 or
3-5. Minus signs and currency symbols are not compared, so listen for those.
Average confidence must be at least 0.8, the last word and every number at
least 0.5, and any other word at least 0.1. Whisper can fill in a missing word
from context with high confidence, so each word also needs sound for at least
half of its time. A word Whisper reports without length needs clear sound of
its own between its neighbours, and never counts as the ending. A short word
cut out without leaving a gap can still go unnoticed; listen before approving.
A word heard under
another spelling, such as "sighted" for "cited", passes only if the local Kokoro
voice would say the whole line identically with either one. Without Kokoro it
still blocks. A contraction and its full form, such as "they're" and "they are",
are the same words; "can't" is never "can". A scene that
does not match is recognized once more, one sentence at a time, because a name
heard often in a scene can colour a similar one. Explicit `{word, say}` pronunciation
aliases affect matching, never caption spelling or case. Missing, additional,
uncertain, overlapping or out-of-duration words pause the job. A missing model
reports tooling unavailable; it never falls back to a hosted service.

When a word does not match, the worker reports its position in the line. The API
then has the scene said again, at most twice: first with a pause before each
"and", then with a pause only before that word. Every take faces the same check.

Sentences become at most twelve scene-local, 30 fps cues. A sentence over seven
words or 42 characters is split evenly, at a comma or a natural pause where
possible, avoiding a caption with a single word.
Alignment returns whole seconds covering decoded audio; the API extends and
pins the canonical timed board. Composition rejects duration drift and boards
over 4,000 Unicode code points including the version prefix and JSON escapes.
It renders all five narration takes against the exact pinned board, with MP4,
WebVTT, matching SRT and a 1080×1920 PNG cover returned together. Failures and
cancellation expose no partial artifact. These tests use deterministic word
fixtures and synthetic FFmpeg media, not a downloaded speech model.
