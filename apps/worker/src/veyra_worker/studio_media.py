"""Private candidate speech and visuals. No URLs, model tools or shell execution.

Illustrations use only the fixed layouts in studio_graphics. Documentary never
uses one: it requires matching, rights-recorded moving footage.
The API still owns the final rights/selection check at promotion and export.
"""
from __future__ import annotations

import base64
import binascii
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from io import BytesIO
from pathlib import Path
from typing import Any, cast

from PIL import Image

from . import narration, renderer, studio_graphics

ASSET_LIMIT = 10 * 1024 * 1024
AUDIO_LIMIT = 4 * 1024 * 1024
BEAT_ORDER = ("Hook", "Setup", "Change", "Result", "Takeaway")
BEATS = set(BEAT_ORDER)
STYLES = {"Color", "Simple", "Documentary"}
FAILURES = {"media", "needs-media", "rights", "duration", "limit", "tooling", "worker", "speech", "alignment"}


class MediaError(ValueError):
    """A sanitized protocol failure, never raw tool output or private text."""
    def __init__(self, code: str, word: int | None = None) -> None:
        super().__init__(code)
        self.code = code
        self.word = word  # Position in the line of the first word not heard as written.


def record(value: object, keys: set[str]) -> dict[str, Any]:
    if not isinstance(value, dict) or set(value) != keys:
        raise MediaError("media")
    return cast(dict[str, Any], value)


def text(value: object, limit: int, *, empty: bool = False) -> str:
    if not isinstance(value, str) or len(value) > limit or (not empty and not value.strip()):
        raise MediaError("media")
    if any(ord(c) < 32 and c not in "\n\t" or 0xD800 <= ord(c) <= 0xDFFF for c in value):
        raise MediaError("media")
    return value


def decoded(value: object, limit: int) -> bytes:
    if not isinstance(value, str) or not value or len(value) > 4 * ((limit + 2) // 3):
        raise MediaError("limit")
    try:
        data = base64.b64decode(value, validate=True)
    except (ValueError, binascii.Error) as error:
        raise MediaError("media") from error
    if len(data) > limit:
        raise MediaError("limit")
    if base64.b64encode(data).decode("ascii") != value:
        raise MediaError("media")
    return data


def validate_job(value: object) -> dict[str, Any]:
    job = record(value, {"version", "jobId", "leaseId", "step", "scene", "inputDigest", "inputs", "payload"})
    if type(job["version"]) is not int or job["version"] != 1 or not all(narration._is_uuid(job[k]) for k in ("jobId", "leaseId")):
        raise MediaError("media")
    if not isinstance(job["inputDigest"], str) or not re.fullmatch(r"[a-f0-9]{64}", job["inputDigest"]):
        raise MediaError("media")
    if job["step"] not in ("narration", "visuals", "alignment", "render"):
        raise MediaError("media")
    if job["step"] == "render":
        if job["scene"] is not None:
            raise MediaError("media")
    elif not isinstance(job["scene"], str) or job["scene"] not in BEATS:
        raise MediaError("media")
    if not isinstance(job["payload"], dict) or not isinstance(job["inputs"], list) or len(job["inputs"]) > 10:
        raise MediaError("media")
    ids: set[str] = set()
    for raw_input in job["inputs"]:
        item = record(raw_input, {"source", "id", "mime", "bytes", "base64"})
        if not narration._is_uuid(item["id"]) or item["id"] in ids or item["source"] not in ("media", "take", "clip"):
            raise MediaError("media")
        ids.add(item["id"])
        if item["mime"] not in ("video/mp4", "image/png", "image/jpeg", "audio/flac", "audio/wav"):
            raise MediaError("media")
        limit = AUDIO_LIMIT if item["source"] == "take" else ASSET_LIMIT
        data = decoded(item["base64"], limit)
        if type(item["bytes"]) is not int or item["bytes"] != len(data):
            raise MediaError("media")
    return job


def voice_ready() -> bool:
    """Probe only the operator-configured local environment; never download."""
    directory = os.environ.get("VEYRA_KOKORO_DIR")
    if not directory or not all((Path(directory) / name).is_file() for name in ("kokoro-v1.0.onnx", "voices-v1.0.bin")):
        return False
    try:
        result = subprocess.run(
            [os.environ.get("VEYRA_KOKORO_PYTHON", sys.executable), "-c",
             ("import sys; from kokoro_onnx import Kokoro; from pathlib import Path; "
              "p=Path(sys.argv[1]); Kokoro(str(p/'kokoro-v1.0.onnx'),str(p/'voices-v1.0.bin'))"), directory],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            timeout=10, check=False,
        )
        return result.returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def capabilities() -> dict[str, bool]:
    ready = {"graphics": True}
    if shutil.which("ffmpeg") and shutil.which("ffprobe"):
        try:
            with tempfile.TemporaryDirectory(prefix="veyra-studio-probe-") as directory:
                renderer._resolve_tools(threading.Event(), directory)
        except (OSError, renderer.RenderError):
            return ready
        ready["ffmpeg"] = True
        if voice_ready():
            ready["voice"] = True
    from . import studio_alignment
    if ready.get("ffmpeg") and studio_alignment.available():
        ready["aligner"] = True
    return ready


def _scene(payload: object) -> dict[str, Any]:
    # An older API or a scene without a usable graphic sends no graphic at all.
    drawn = isinstance(payload, dict) and "graphic" in payload
    p = record(payload, {"style", "scene", "asset", "label"} | ({"graphic"} if drawn else set()))
    if not isinstance(p["style"], str) or p["style"] not in STYLES:
        raise MediaError("media")
    scene = record(p["scene"], {"seconds", "line", "caption", "note"})
    if type(scene["seconds"]) is not int or not 1 <= scene["seconds"] <= 90:
        raise MediaError("duration")
    for key in ("line", "caption", "note"):
        text(scene[key], 2000, empty=key == "note")
    text(p["label"], 80)
    if drawn:
        try:
            studio_graphics.validate(p["graphic"])
        except ValueError as error:
            raise MediaError("media") from error
        if p["asset"] is not None or p["style"] == "Documentary":
            raise MediaError("media")
    return p


def illustration(payload: object, beat: int | None = None) -> Image.Image:
    p = _scene(payload)
    if p["style"] == "Documentary":
        raise MediaError("needs-media")
    if p["asset"] is not None or p["label"] != "Illustration":
        raise MediaError("media")
    graphic = p.get("graphic") or studio_graphics.fallback(p["scene"]["caption"])
    try:
        return studio_graphics.paint(graphic, p["style"], beat=beat)
    except ValueError as error:
        raise MediaError("media") from error


def cover(payload: object) -> bytes:
    p = record(payload, {"title", "subtitle", "style"})
    title = text(p["title"], 160)
    subtitle = text(p["subtitle"], 240, empty=True)
    if not isinstance(p["style"], str) or p["style"] not in STYLES:
        raise MediaError("media")
    graphic: dict[str, Any] = {"layout": "card", "title": title, "subtitle": subtitle, "items": [], "highlight": None}
    try:
        image = studio_graphics.paint(graphic, p["style"], size=(1080, 1920), bottom=studio_graphics.COVER_BOTTOM)
    except ValueError as error:
        raise MediaError("media") from error
    with BytesIO() as sink:
        image.save(sink, format="PNG")
        return sink.getvalue()


def _read(path: Path, limit: int) -> bytes:
    if not path.is_file() or not 0 < path.stat().st_size <= limit:
        raise MediaError("limit")
    return path.read_bytes()


def _speech(payload: object, work: Path, cancel: threading.Event) -> dict[str, str]:
    if not isinstance(payload, dict) or set(payload) - {"speed"} != {"line", "voice", "seed"}:
        raise MediaError("speech")
    p = cast(dict[str, Any], payload)
    line = text(p["line"], 2000)
    voice = p["voice"]
    if not isinstance(voice, str) or voice not in narration._KOKORO:
        raise MediaError("speech")
    speed = p.get("speed", 100)  # API default is Puck/95; omission explicitly means 100.
    if type(speed) is not int or not 75 <= speed <= 125 or type(p["seed"]) is not int or not 0 <= p["seed"] <= 2147483647:
        raise MediaError("speech")
    name, base = narration._KOKORO[voice]
    script = work / "line.txt"
    script.write_text(line, encoding="utf-8")
    pcm = work / "speech.pcm"
    with script.open("rb") as source, pcm.open("wb") as sink:
        try:
            process = subprocess.Popen(
                [os.environ.get("VEYRA_KOKORO_PYTHON", sys.executable),
                 str(Path(narration.__file__).with_name("kokoro_local.py")), name, str(base * speed / 100)],
                stdin=source, stdout=sink, stderr=subprocess.DEVNULL,
            )
        except OSError as error:
            raise MediaError("tooling") from error
        deadline = time.monotonic() + 900
        try:
            while process.poll() is None:
                renderer._check_cancel(cancel)
                if time.monotonic() >= deadline or pcm.stat().st_size > 10 * 1024 * 1024:
                    raise MediaError("limit")
                cancel.wait(0.02)
            if process.returncode != 0:
                raise MediaError("speech")
        finally:
            renderer._terminate(process)
    _read(pcm, 10 * 1024 * 1024)
    audio = work / "speech.flac"
    renderer._run_command(
        ["ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file", "-f", "s16le", "-ar", "24000", "-ac", "1", "-i", str(pcm),
         "-map_metadata", "-1", "-c:a", "flac", str(audio)], 120, cancel, str(audio), AUDIO_LIMIT,
    )
    data = _read(audio, AUDIO_LIMIT)
    narration._validate_flac(data)
    return {"audio": base64.b64encode(data).decode("ascii")}


def _visual(job: dict[str, Any], work: Path, cancel: threading.Event) -> dict[str, str]:
    p = _scene(job["payload"])
    seconds = p["scene"]["seconds"]
    asset = p["asset"]
    if p["style"] == "Documentary" and asset is None:
        raise MediaError("needs-media")
    tools = renderer._resolve_tools(cancel, str(work))
    fit = "scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2,fps=30,setsar=1"
    video_args = ["-map", "0:v:0", "-vf", fit]
    if asset is None:
        source = work / "illustration.png"
        illustration(p, BEAT_ORDER.index(job["scene"])).save(source, format="PNG")
        input_args = ["-loop", "1", "-framerate", "30", "-i", str(source)]
    else:
        if not isinstance(asset, dict) or not isinstance(asset.get("rights"), str) or not asset["rights"].strip():
            raise MediaError("rights")
        a = record(asset, {"inputId", "mime", "bytes", "rights"})
        text(a["rights"], 2000)
        matches = [i for i in job["inputs"] if i["id"] == a["inputId"]]
        if len(matches) != 1 or matches[0]["source"] not in ("media", "clip") or a["mime"] not in ("image/png", "image/jpeg", "video/mp4"):
            raise MediaError("media")
        item = matches[0]
        if a["mime"] != item["mime"] or type(a["bytes"]) is not int or a["bytes"] != item["bytes"]:
            raise MediaError("media")
        data = decoded(item["base64"], ASSET_LIMIT)
        source = work / ("input.mp4" if a["mime"] == "video/mp4" else "input.png")
        source.write_bytes(data)
        info = renderer._probe_media(str(source), tools, cancel, str(work))
        is_clip = info.kind == "clip"
        if is_clip != (a["mime"] == "video/mp4"):
            raise MediaError("media")
        if p["style"] == "Documentary" and not is_clip:
            raise MediaError("needs-media")
        input_args = ([] if is_clip else ["-loop", "1", "-framerate", "30"]) + ["-i", str(source)]
        if (is_clip and p["style"] != "Documentary" and info.seconds is not None
                and seconds - info.seconds >= 0.5 and info.seconds >= 0.3):
            # Follow the insert with a labelled graphic drawn from the saved
            # caption. Never stretch the action or invent documentary footage.
            card = work / "end-card.png"
            illustration({**p, "asset": None, "label": "Illustration"},
                         BEAT_ORDER.index(job["scene"])).save(card, format="PNG")
            input_args += ["-loop", "1", "-framerate", "30", "-i", str(card)]
            normalize = fit + ",format=yuv420p,settb=1/30,setpts=PTS-STARTPTS"
            transition = (f"[0:v]{normalize}[insert];[1:v]{normalize}[card];"
                          f"[insert][card]xfade=transition=fade:duration=0.2:offset={info.seconds-0.27:.4f}[out]")
            video_args = ["-filter_complex", transition, "-map", "[out]"]
    output = work / "scene.mp4"
    renderer._run_command(
        [tools.ffmpeg, "-nostdin", "-v", "error", "-protocol_whitelist", "file", "-format_whitelist", renderer._DEMUXER_WHITELIST,
         *input_args, "-t", str(seconds), *video_args, "-an", "-sn", "-dn", "-map_metadata", "-1",
         "-c:v", "libx264", "-preset", "ultrafast", "-crf", "28", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(output)],
        180, cancel, str(output), ASSET_LIMIT,
    )
    data = _read(output, ASSET_LIMIT)
    # Decode bounded thumbnails to reject truncated/static Documentary footage.
    code, raw = renderer._capture_command(
        [tools.ffmpeg, "-nostdin", "-v", "error", "-protocol_whitelist", "file", "-format_whitelist", "mov", "-i", str(output),
         "-t", str(seconds), "-vf", "fps=2,scale=32:32", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"],
        120, cancel, str(work), 200 * 1024,
    )
    if code != 0 or len(raw) < seconds * 2 * 1024:
        raise MediaError("needs-media" if p["style"] == "Documentary" else "duration")
    if p["style"] == "Documentary":
        frames = [raw[i:i + 1024] for i in range(0, len(raw), 1024)]
        if not any(sum(abs(a - b) for a, b in zip(frames[0], frame, strict=True)) > 2048 for frame in frames[1:]):
            raise MediaError("needs-media")
    return {"clip": base64.b64encode(data).decode("ascii")}


def process(job: object, cancel: threading.Event) -> dict[str, Any]:
    """Produce one whole result or raise one sanitized failure; no partial files."""
    # Check rights before reading supplied media or invoking any decoder.
    if isinstance(job, dict) and job.get("step") == "visuals":
        payload = job.get("payload")
        if isinstance(payload, dict) and payload.get("asset") is not None:
            asset = payload["asset"]
            if not isinstance(asset, dict) or not isinstance(asset.get("rights"), str) or not asset["rights"].strip():
                raise MediaError("rights")
    j = validate_job(job)
    try:
        renderer._check_cancel(cancel)
        with tempfile.TemporaryDirectory(prefix="veyra-studio-") as directory:
            work = Path(directory)
            if j["step"] == "narration":
                result = _speech(j["payload"], work, cancel)
            elif j["step"] == "visuals":
                result = _visual(j, work, cancel)
            else:
                from . import studio_alignment
                if j["step"] == "alignment":
                    result = studio_alignment.alignment_job(j, work, cancel)
                else:
                    result = studio_alignment.render_job(j, work, cancel)
            renderer._check_cancel(cancel)
            return result
    except renderer.RenderError as error:
        raise MediaError(error.code) from error
    except (OSError, ValueError) as error:
        if isinstance(error, MediaError):
            raise
        raise MediaError("media") from error
