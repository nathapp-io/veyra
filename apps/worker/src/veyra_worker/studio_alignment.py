"""Offline complete-speech alignment and pinned timed-board composition.

Recognition is independent of the requested script (no forced text/prompt that
could hallucinate a missing ending). Only exact, ordered, confident words or
explicit pronunciation aliases can support a cue. Nothing downloads a model.
"""
from __future__ import annotations

import base64
import html
import itertools
import json
import math
import os
import re
import sys
import tempfile
import threading
import unicodedata
import wave
from pathlib import Path
from typing import Any

from . import renderer
from .studio_media import (
    ASSET_LIMIT,
    AUDIO_LIMIT,
    MediaError,
    _read,
    cover,
    decoded,
    record,
    text,
)

BEATS = ("Hook", "Setup", "Change", "Result", "Takeaway")
PREFIX = "VeyraStoryboard/1\n"
_MIN_CONFIDENCE = 0.8


def _number(value: object) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise MediaError("alignment")
    return float(value)


def _tokens(value: str) -> list[str]:
    return re.findall(r"[^\W_]+", unicodedata.normalize("NFKC", value).casefold())


def align_scene(line: object, timestamps: object, duration: float, *, aliases: object = ()) -> dict[str, Any]:
    """Check every recorded word before producing up to twelve readable cues.

    Display spelling, punctuation and case come only from the original line.
    ASR confidence is deliberately conservative: below .8 pauses for review.
    Sentence boundaries, seven-word phrases and 42-character phrases require a
    new cue; we never merge excess phrases just to bypass the twelve-cue cap.
    """
    script = text(line, 2000)
    duration = _number(duration)
    if not 0 < duration <= 90:
        raise MediaError("duration")
    if not isinstance(aliases, (list, tuple)) or len(aliases) > 100:
        raise MediaError("alignment")
    pronunciations: dict[tuple[str, ...], list[str]] = {}
    for alias in aliases:
        a = record(alias, {"word", "say"})
        word = text(a["word"], 100)
        say = text(a["say"], 200)
        key = tuple(_tokens(word))
        if not key or not _tokens(say) or key in pronunciations or len(word.split()) != 1:
            raise MediaError("alignment")
        pronunciations[key] = _tokens(say)
    if not isinstance(timestamps, list) or not 0 < len(timestamps) <= 2000:
        raise MediaError("speech")
    recognized: list[str] = []
    starts: list[float] = []
    last_end = 0.0
    for raw in timestamps:
        w = record(raw, {"word", "start", "end", "confidence"})
        tokens = _tokens(text(w["word"], 200))
        start, end, confidence = (_number(w[k]) for k in ("start", "end", "confidence"))
        if (not tokens or start < last_end or end <= start or end > duration
                or not _MIN_CONFIDENCE <= confidence <= 1):
            raise MediaError("alignment")
        recognized.extend(tokens)
        starts.extend([start] * len(tokens))
        last_end = end

    # Detached punctuation has no spoken timestamp of its own. Keep it with
    # its neighbouring display word instead of creating an unalignable cue.
    display: list[str] = []
    prefix = ""
    for chunk in script.split():
        if not _tokens(chunk):
            if display:
                display[-1] += " " + chunk
            else:
                prefix += chunk + " "
        else:
            display.append(prefix + chunk)
            prefix = ""
    expected: list[str] = []
    offsets: list[int] = []
    for word in display:
        offsets.append(len(expected))
        tokens = _tokens(word)
        expected.extend(pronunciations.get(tuple(tokens), tokens))
    if not expected or recognized != expected:
        raise MediaError("speech")

    phrases: list[tuple[int, str]] = []
    phrase: list[str] = []
    first = 0
    for index, word in enumerate(display):
        if phrase and (len(phrase) >= 7 or len(" ".join([*phrase, word])) > 42):
            phrases.append((first, " ".join(phrase)))
            phrase = []
        if not phrase:
            first = index
        phrase.append(word)
        if re.search(r"[.!?;:][\"'’”)]*$", word):
            phrases.append((first, " ".join(phrase)))
            phrase = []
    if phrase:
        phrases.append((first, " ".join(phrase)))
    if len(phrases) > 12:
        raise MediaError("alignment")
    frames = [0 if i == 0 else math.floor(starts[offsets[index]] * 30 + 0.5)
              for i, (index, _) in enumerate(phrases)]
    if any(b <= a for a, b in itertools.pairwise(frames)):
        raise MediaError("alignment")
    # Include a full frame at the last start. The whole-second value is sent
    # to the API, which pins it in the canonical saved timed board.
    seconds = max(math.ceil(duration), frames[-1] // 30 + 1)
    if seconds > 90:
        raise MediaError("duration")
    ends = [*frames[1:], seconds * 30]
    result = {"seconds": seconds, "cues": [
        {"start": a / 30, "end": b / 30, "text": phrase_text}
        for a, b, (_, phrase_text) in zip(frames, ends, phrases, strict=True)]}
    validate_result(result)
    return result


def validate_result(value: object) -> None:
    result = record(value, {"cues", "seconds"})
    seconds, cues = result["seconds"], result["cues"]
    if type(seconds) is not int or not 1 <= seconds <= 90 or not isinstance(cues, list) or not 1 <= len(cues) <= 12:
        raise MediaError("alignment")
    previous = 0.0
    for cue in cues:
        c = record(cue, {"start", "end", "text"})
        start, end = _number(c["start"]), _number(c["end"])
        text(c["text"], 2000)
        if start != previous or end <= start or end > seconds or any(abs(t * 30 - round(t * 30)) > 1e-5 for t in (start, end)):
            raise MediaError("alignment")
        previous = end
    if previous != seconds:
        raise MediaError("alignment")


def _adapter() -> list[str]:
    model = os.environ.get("VEYRA_ALIGNER_MODEL", "")
    path = Path(model)
    if not model or not path.is_absolute() or not path.is_dir() or not (path / "model.bin").is_file():
        raise MediaError("tooling")
    return [os.environ.get("VEYRA_ALIGNER_PYTHON", sys.executable),
            str(Path(__file__).with_name("studio_transcribe.py")), str(path)]


def available() -> bool:
    """Readiness means the explicit local model actually loads, not just imports."""
    try:
        argv = _adapter()
        with tempfile.TemporaryDirectory(prefix="veyra-aligner-probe-") as directory:
            code, output = renderer._capture_command(argv, 10, None, directory, 1024)
        return code == 0 and json.loads(output) is True
    except (OSError, ValueError, renderer.RenderError):
        return False


def transcribe(wav: Path, work: Path, cancel: threading.Event) -> object:
    argv = _adapter()
    code, output = renderer._capture_command([*argv, str(wav)], 300, cancel, str(work), 256 * 1024)
    if code != 0:
        raise MediaError("alignment")
    try:
        return json.loads(output)
    except (ValueError, UnicodeDecodeError) as error:
        raise MediaError("alignment") from error


def _decode(item: dict[str, Any], work: Path, cancel: threading.Event) -> tuple[Path, int]:
    if item["source"] != "take" or item["mime"] != "audio/flac":
        raise MediaError("media")
    source = work / (item["id"] + ".flac")
    source.write_bytes(decoded(item["base64"], AUDIO_LIMIT))
    tools = renderer._resolve_tools(cancel, str(work))
    info = renderer._probe_media(str(source), tools, cancel, str(work))
    if info.kind != "flac":
        raise MediaError("media")
    pcm = work / (item["id"] + ".pcm")
    samples = renderer._decode_audio(str(source), "flac", tools, cancel, str(work), str(pcm), renderer._Budget(10 * 1024 * 1024))
    if samples > 90 * 48000:
        raise MediaError("duration")
    return pcm, samples


def alignment_job(job: dict[str, Any], work: Path, cancel: threading.Event) -> dict[str, Any]:
    p = record(job["payload"], {"line", "aliases", "maxCues", "fps"})
    if type(p["maxCues"]) is not int or p["maxCues"] != 12 or type(p["fps"]) is not int or p["fps"] != 30 or len(job["inputs"]) != 1:
        raise MediaError("alignment")
    pcm, samples = _decode(job["inputs"][0], work, cancel)
    wav = work / "decoded.wav"
    with wave.open(str(wav), "wb") as target:
        target.setnchannels(1)
        target.setsampwidth(2)
        target.setframerate(48000)
        target.writeframes(pcm.read_bytes())
    return align_scene(p["line"], transcribe(wav, work, cancel), samples / 48000, aliases=p["aliases"])


def canonical_board(value: object) -> str:
    """Mirror web/API canonical key order, Unicode counting and timed cue rules."""
    board = renderer._validate_board(value)
    canonical = {"style": board.style, "scenes": [
        {"seconds": s.seconds, "line": s.line, "caption": s.caption, "note": s.note}
        for s in board.scenes]}
    encoded = PREFIX + json.dumps(canonical, ensure_ascii=False, separators=(",", ":"))
    if len(encoded) > 4000:
        raise MediaError("limit")
    for scene in board.scenes:
        if not scene.caption.startswith("[0.00]"):
            raise MediaError("alignment")
        renderer._scene_cues(scene.caption, scene.seconds * 30)
    return encoded


def _srt(vtt: bytes) -> bytes:
    blocks = vtt.decode("utf-8").strip().split("\n\n")
    if blocks.pop(0) != "WEBVTT" or not blocks:
        raise MediaError("media")
    output = []
    for index, block in enumerate(blocks, 1):
        lines = block.splitlines()
        if len(lines) < 3 or not re.fullmatch(r"\d{2}:\d{2}:\d{2}\.\d{3} --> \d{2}:\d{2}:\d{2}\.\d{3}", lines[1]):
            raise MediaError("media")
        output.append(f"{index}\n{lines[1].replace('.', ',')}\n" + html.unescape("\n".join(lines[2:])))
    data = ("\n\n".join(output) + "\n").encode("utf-8")
    if len(data) > 64 * 1024:
        raise MediaError("limit")
    return data


def render_job(job: dict[str, Any], work: Path, cancel: threading.Event) -> dict[str, str]:
    p = record(job["payload"], {"board", "audio", "visuals", "cover"})
    canonical_board(p["board"])  # Before any media processing or render dispatch.
    poster = cover(p["cover"])
    if p["cover"]["style"] != p["board"]["style"]:
        raise MediaError("media")
    if not isinstance(p["audio"], list) or not isinstance(p["visuals"], list) or len(p["audio"]) != 5 or len(p["visuals"]) != 5:
        raise MediaError("media")
    inputs = {item["id"]: item for item in job["inputs"]}
    audio: list[str] = []
    takes: list[str] = []
    for index, descriptor in enumerate(p["audio"]):
        d = record(descriptor, {"inputId", "beat", "mime", "bytes"})
        if not isinstance(d["inputId"], str) or d["inputId"] not in inputs:
            raise MediaError("media")
        item = inputs[d["inputId"]]
        if d["beat"] != BEATS[index] or d["mime"] != "audio/flac" or type(d["bytes"]) is not int or d["bytes"] != item["bytes"] or d["inputId"] in takes:
            raise MediaError("media")
        _, samples = _decode(item, work, cancel)
        # Rendering must not silently extend the pinned/promotable board.
        if samples > p["board"]["scenes"][index]["seconds"] * 48000:
            raise MediaError("duration")
        audio.append(str(work / (item["id"] + ".flac")))
        takes.append(item["id"])
    visuals: list[str] = []
    for input_id in p["visuals"]:
        if not isinstance(input_id, str) or input_id not in inputs:
            raise MediaError("media")
        item = inputs[input_id]
        if item["source"] not in ("clip", "media") or item["mime"] not in ("video/mp4", "image/png", "image/jpeg"):
            raise MediaError("media")
        if p["board"]["style"] == "Documentary" and item["mime"] != "video/mp4":
            raise MediaError("needs-media")
        path = work / (input_id + ".visual")
        path.write_bytes(decoded(item["base64"], ASSET_LIMIT))
        visuals.append(str(path))
    if set(inputs) != set(takes + p["visuals"]):
        raise MediaError("media")
    assets = renderer.RenderAssets(visuals=(visuals[0], visuals[1], visuals[2], visuals[3], visuals[4]), audio=tuple(audio))
    mp4, vtt_path = renderer.render(p["board"], {"kind": "narration", "takeIds": takes}, assets, str(work), cancel)
    video, vtt = _read(Path(mp4), 64 * 1024 * 1024), _read(Path(vtt_path), 64 * 1024)
    # All four outputs are made available together, never a partial render.
    return {key: base64.b64encode(value).decode("ascii")
            for key, value in {"mp4": video, "vtt": vtt, "srt": _srt(vtt), "cover": poster}.items()}
