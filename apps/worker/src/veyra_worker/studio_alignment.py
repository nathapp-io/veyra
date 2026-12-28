"""Offline complete-speech alignment and pinned timed-board composition.

Recognition is independent of the requested script (no forced text/prompt that
could hallucinate a missing ending). Only exact, ordered words from a confident
scene or explicit pronunciation aliases can support a cue. Nothing downloads a model.
"""
from __future__ import annotations

import base64
import difflib
import html
import itertools
import json
import math
import os
import re
import sys
import tempfile
import threading
import time
import unicodedata
import wave
from array import array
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
from .studio_transcribe import model_format

BEATS = ("Hook", "Setup", "Change", "Result", "Takeaway")
PREFIX = "VeyraStoryboard/1\n"
_MIN_CONFIDENCE = 0.8
_MIN_KEY_CONFIDENCE = 0.5  # The last word and every number.
_MIN_WORD_CONFIDENCE = 0.1
_MIN_LOUD = 480 * 100 ** 2  # Speech below about -50 dBFS counts as none.
_FRAME = 480  # 10 ms at 48 kHz.
_MIN_PAUSE = 12  # Frames; longer than the silence inside a spoken word.
# Marks that are never spoken. A sign such as % or $ is, so it always counts as heard.
_SENTENCE_MARKS = " \t\n.,;:!?\"'()[]“”‘’…"


# Words that read badly at the end of a caption because the next word completes them.
_LEADS_ON = frozenset(["a", "an", "the", "this", "that", "these", "those", "my", "your", "our", "its", "their", "and", "or", "but", "nor", "so", "if", "as", "than", "to", "of", "in", "on", "at", "by", "for", "from", "with", "without", "into", "is", "are", "was", "were", "be", "been", "can", "could", "will", "would", "may", "might", "must", "should", "do", "does", "did", "not", "it", "i", "you", "we", "they", "he", "she", "which", "who", "whose", "where", "when", "while", "because", "one", "two", "three", "four", "five"])


def _number(value: object) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise MediaError("alignment")
    return float(value)


def _tokens(value: str) -> list[str]:
    return re.findall(r"[^\W_]+", unicodedata.normalize("NFKC", value).casefold())


def _characters(parts: list[str]) -> tuple[str, list[int]]:
    """Comparable speech, and which part each character came from.

    Letter spacing is ignored, but a break between two digits is kept: "." for a
    decimal point and " " for any other, so 3.5 never equals 35 or 3-5. Only a thousands comma is dropped: 1,500 equals 1500.
    """
    parts = [unicodedata.normalize("NFKC", part).casefold() for part in parts]
    source = " ".join(parts)
    part_of = [index for index, part in enumerate(parts) for _ in range(len(part) + 1)]
    characters, owners, last_end = "", [], 0
    for match in re.finditer(r"[^\W_]+|%", source):
        token = "%" if match[0] == "percent" else match[0]
        gap = source[last_end:match.start()]
        if (characters[-1:].isdigit() and token[0].isdigit()
                and not (gap.lstrip() == "," and re.match(r"\d{3}(?!\d)", token))):
            token = ("." if gap.lstrip() == "." else " ") + token
        characters += token
        owners.extend([part_of[match.start()]] * len(token))
        last_end = match.end()
    return characters, owners


def _phrases(words: list[str]) -> list[tuple[int, str]]:
    """Split one sentence into the fewest cues that fit, as evenly as possible.

    Equal cue counts are compared by balance, which avoids leaving one word
    behind. A break is better after a comma and worse after a word that
    needs the next one, such as "a" or "of". English words only guide the
    choice; other languages are split by balance alone.
    """
    def fits(part: list[str]) -> bool:
        return len(part) == 1 or (len(part) <= 7 and len(" ".join(part)) <= 42)

    # best[i] is the least (cues, cost) for the first i words, and where its last cue starts.
    best: list[tuple[int, float, int]] = [(0, 0.0, 0)]
    for end in range(1, len(words) + 1):
        options: list[tuple[int, float, int]] = []
        for start in range(max(0, end - 7), end):
            part = words[start:end]
            if not fits(part):
                continue
            # Squared length is least when a fixed number of cues is balanced.
            cost = (len(" ".join(part)) / 10) ** 2 + (12 if len(part) == 1 else 0)
            if end < len(words):
                cost += -3 if part[-1].endswith(",") else 6 if part[-1].lower() in _LEADS_ON else 0
            options.append((best[start][0] + 1, best[start][1] + cost, start))
        best.append(min(options))
    starts: list[int] = []
    end = len(words)
    while end:
        end = best[end][2]
        starts.insert(0, end)
    return [(start, " ".join(words[start:stop])) for start, stop in zip(starts, [*starts[1:], len(words)], strict=True)]


def align_scene(line: object, timestamps: object, duration: float, *, aliases: object = ()) -> dict[str, Any]:
    """Check every recorded word before producing up to twelve readable cues.

    Display spelling, punctuation and case come only from the original line.
    Recognition never sees the script, so an exact ordered match is the main
    evidence. A scene averaging below .8, a last word or number below .5, or any
    word below .1 still pauses. See _characters for what counts as equal.
    Sentence boundaries, seven-word phrases and 42-character phrases require a
    new cue, placed by _phrases; we never merge excess phrases just to bypass the twelve-cue cap.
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
    heard: list[str] = []
    times: list[tuple[float, float]] = []
    confidences: list[float] = []
    last_end = 0.0
    for raw in timestamps:
        w = record(raw, {"word", "start", "end", "confidence"})
        word = text(w["word"], 200)
        start, end, confidence = (_number(w[k]) for k in ("start", "end", "confidence"))
        # Whisper rounds a very short word to no length; check_sound looks for it.
        minimum = _MIN_KEY_CONFIDENCE if start == end or re.search(r"\d", word) else _MIN_WORD_CONFIDENCE
        if (not re.search(r"[^\W_]|%", word) or start < last_end or end < start or end > duration
                or not minimum <= confidence <= 1):
            raise MediaError("alignment")
        heard.append(word)
        times.append((start, end))
        confidences.append(confidence)
        last_end = end
    if (sum(confidences) / len(confidences) < _MIN_CONFIDENCE or confidences[-1] < _MIN_KEY_CONFIDENCE
            or times[-1][0] == times[-1][1]):
        raise MediaError("alignment")
    recognized, heard_in = _characters(heard)

    # Detached punctuation has no spoken timestamp of its own. Keep it with
    # its neighbouring display word instead of creating an unalignable cue.
    display: list[str] = []
    positions: list[int] = []
    prefix = ""
    for position, chunk in enumerate(script.split()):
        if not _tokens(chunk):
            if display:
                display[-1] += " " + chunk
            else:
                prefix += chunk + " "
        else:
            display.append(prefix + chunk)
            positions.append(position)
            prefix = ""
    expected, shown_in = _characters([
        " ".join(pronunciations[key]) if (key := tuple(_tokens(word))) in pronunciations else word
        for word in display])
    if not expected:
        raise MediaError("speech")
    if recognized != expected:
        same = len(os.path.commonprefix([recognized, expected]))
        # "And" for "an" differs only after the whole word: the added sound is still that word's.
        if (0 < same < len(recognized) and heard_in[same] == heard_in[same - 1]
                and (same == len(expected) or shown_in[same] != shown_in[same - 1])):
            same -= 1
        raise MediaError("speech", positions[shown_in[same]] if same < len(expected) else None)

    def spoken_at(index: int) -> float:
        """When a display word starts, estimated if one heard word covers several."""
        character = shown_in.index(index)
        first = heard_in.index(heard_in[character])
        start, end = times[heard_in[character]]
        return start + (end - start) * (character - first) / heard_in.count(heard_in[character])

    phrases: list[tuple[int, str]] = []
    first = 0
    for index, word in enumerate(display):
        if index + 1 == len(display) or re.search(r"[.!?;:][\"'’”)]*$", word):
            phrases += [(first + at, part) for at, part in _phrases(display[first:index + 1])]
            first = index + 1
    if len(phrases) > 12:
        raise MediaError("alignment")
    frames = [0 if i == 0 else math.floor(spoken_at(index) * 30 + 0.5)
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


def check_sound(timestamps: object, pcm: Path) -> None:
    """Block a word that recognition reports where the recording is silent.

    Whisper can fill in a missing word from context with high confidence, so
    each word needs sound for at least half of its time. A 10 ms frame is
    silent when it is 40 dB below the loud speech inside the reported words.
    A word reported without length needs clear sound, within 20 dB for 40 ms, in
    the gap its neighbours leave; a missing word leaves no such gap.
    """
    samples = array("h", pcm.read_bytes())
    if sys.byteorder != "little":
        samples.byteswap()
    power = [sum(value * value for value in samples[i:i + _FRAME])
             for i in range(0, len(samples) - _FRAME + 1, _FRAME)]
    if not isinstance(timestamps, list):
        raise MediaError("speech")
    times = [(_number(word["start"]), _number(word["end"])) for word in
             (record(raw, {"word", "start", "end", "confidence"}) for raw in timestamps)]
    spans = []
    gaps = []
    for index, (start, end) in enumerate(times):
        if start == end:
            before = times[index - 1][1] if index else 0.0
            after = times[index + 1][0] if index + 1 < len(times) else end
            gaps.append(power[math.ceil(before * 100 - 1e-6):int(after * 100 + 1e-6)])
        else:
            first = int(start * 100)
            spans.append(power[first:max(first + 1, math.ceil(end * 100 - 1e-6))])
    levels = sorted(itertools.chain.from_iterable(spans))
    loud = levels[len(levels) * 9 // 10] if levels else 0
    if loud < _MIN_LOUD or any(
            not frames or sum(value * 10_000 < loud for value in frames) * 2 > len(frames) for frames in spans
    ) or any(sum(value * 100 >= loud for value in frames) < 4 for frames in gaps):
        raise MediaError("speech")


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
    if not model or model_format(path) is None:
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


def _sounds(lines: list[str], work: Path, cancel: threading.Event) -> list[str] | None:
    """How the local voice would say each line, without stress marks; None if it cannot tell."""
    if not os.environ.get("VEYRA_KOKORO_DIR"):
        return None
    source = work / "sounds.json"
    source.write_text(json.dumps(lines), encoding="utf-8")
    try:
        code, output = renderer._capture_command(
            [os.environ.get("VEYRA_KOKORO_PYTHON", sys.executable),
             str(Path(__file__).with_name("kokoro_sounds.py")), str(source)], 60, cancel, str(work), 256 * 1024)
        said = json.loads(output) if code == 0 else None
    except renderer.RenderError:
        renderer._check_cancel(cancel)
        return None
    except (OSError, ValueError):
        return None
    if not isinstance(said, list) or len(said) != len(lines) or not all(isinstance(item, str) and item.strip() for item in said):
        return None
    return ["".join(re.sub("[ˈˌ]", "", item).split()) for item in said]


_FULL_FORMS: dict[str, set[tuple[str, ...]]] = {
    "won't": {("will", "not")}, "can't": {("can", "not"), ("cannot",)},
    "shan't": {("shall", "not")}, "let's": {("let", "us")}}
_IS_OR_HAS = frozenset(("it", "that", "what", "there", "here", "he", "she", "who", "where", "how"))


def _full_forms(word: str, following: str) -> set[tuple[str, ...]]:
    """The words a contraction stands for, or nothing if it is none or could mean more than one thing."""
    core = word.strip(_SENTENCE_MARKS).replace("’", "'").casefold()
    if core in _FULL_FORMS:
        return _FULL_FORMS[core]
    stem, mark, ending = core.rpartition("'")
    if not stem.isalpha() or not mark:
        return set()
    if ending == "t" and stem.endswith("n") and len(stem) > 2:
        return {(stem[:-1], "not")}
    if ending == "s" and stem in _IS_OR_HAS:
        # "It has a problem" is not "it's a problem", so "has" needs a word that proves it.
        return {(stem, "has" if following in ("been", "got") else "is")}
    full = {"re": "are", "ll": "will", "ve": "have", "m": "am"}.get(ending)
    return {(stem, full)} if full else set()


def _contracted(script: list[str], heard: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Read "they are" as the script's "they're", and the reverse. The words are the same, only shortened."""
    def core(word: str) -> str:
        return word.strip(_SENTENCE_MARKS).replace("’", "'").casefold()

    result: list[dict[str, Any]] = []
    matcher = difflib.SequenceMatcher(a=[core(w) for w in script], b=[core(w["word"]) for w in heard], autojunk=False)
    for kind, a, a_end, b, b_end in matcher.get_opcodes():
        written, said = script[a:a_end], heard[b:b_end]
        wanted, spoken = tuple(core(w) for w in written), tuple(core(w["word"]) for w in said)
        following = core(script[a_end]) if a_end < len(script) else ""
        same = kind == "replace" and ((len(written) == 1 and spoken in _full_forms(written[0], following))
                                      or (len(said) == 1 and wanted in _full_forms(said[0]["word"], following)))
        if same and len(written) == 1:
            result.append({"word": written[0], "start": said[0]["start"], "end": said[-1]["end"],
                           "confidence": min(w["confidence"] for w in said)})
        elif same:
            middle = (said[0]["start"] + said[0]["end"]) / 2
            result += [{**said[0], "word": written[0], "end": middle}, {**said[0], "word": written[1], "start": middle}]
        else:
            result += said
    return result


def same_sound(line: str, timestamps: object, work: Path, cancel: threading.Event) -> object:
    """Give a word heard under another spelling its script spelling, if both sound the same.

    "Cited" and "sighted" are one sound, so no recording can tell them apart. A
    word is respelled only when the voice would say the whole line identically
    with either one. Anything else is returned as heard and still blocks.

    A contraction and its full form also count as the same words.
    """
    # Over the limit nothing has checked the words yet.
    if (not isinstance(timestamps, list) or len(timestamps) > 2000
            or not all(isinstance(w, dict) and isinstance(w.get("word"), str) for w in timestamps)):
        return timestamps
    script = [word for word in line.split() if _tokens(word)]
    timestamps = _contracted(script, timestamps)
    heard = [w["word"].strip() for w in timestamps]
    matcher = difflib.SequenceMatcher(a=[_characters([w])[0] for w in script], b=[_characters([w])[0] for w in heard], autojunk=False)
    swaps: list[tuple[int, int, str]] = []
    for kind, a, a_end, b, b_end in matcher.get_opcodes():
        if kind != "replace" or a_end - a != b_end - b:
            continue
        for at, to in zip(range(a, a_end), range(b, b_end), strict=True):
            confidence = timestamps[to].get("confidence")
            # Numbers keep their stricter confidence even when spelled out.
            if re.search(r"\d", script[at] + heard[to]) and not (isinstance(confidence, (int, float)) and confidence >= _MIN_KEY_CONFIDENCE):
                continue
            other = heard[to].strip(_SENTENCE_MARKS)
            # The English voice reads any other script as one placeholder sound.
            if other and script[at].strip(_SENTENCE_MARKS).replace("’", "'").isascii() and other.replace("’", "'").isascii():
                written = script[at].strip(_SENTENCE_MARKS)
                before, _, after = script[at].partition(written)
                spoken = before + other + after
                swaps.append((at, to, " ".join([*script[:at], spoken, *script[at + 1:]])))
    if not swaps or len(swaps) > 20:
        return timestamps
    said = _sounds([" ".join(script), *(swapped for _, _, swapped in swaps)], work, cancel)
    if said is None:
        return timestamps
    result = [dict(w) for w in timestamps]
    for (at, to, _), sound in zip(swaps, said[1:], strict=True):
        if sound == said[0]:
            result[to]["word"] = script[at]
    return result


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


def _listen(pcm: bytes, work: Path, cancel: threading.Event) -> object:
    wav = work / "decoded.wav"
    with wave.open(str(wav), "wb") as target:
        target.setnchannels(1)
        target.setsampwidth(2)
        target.setframerate(48000)
        target.writeframes(pcm)
    return transcribe(wav, work, cancel)


def _runs(quiet: list[bool]) -> list[tuple[int, list[bool]]]:
    """Each stretch of quiet frames, with where it starts."""
    at, found = 0, []
    for is_quiet, group in itertools.groupby(quiet):
        run = list(group)
        if is_quiet:
            found.append((at, run))
        at += len(run)
    return found


def _by_sentence(heard: object, pcm: Path, work: Path, cancel: threading.Event) -> list[dict[str, Any]] | None:
    """Recognize each heard sentence on its own; None if there is only one.

    The cuts come from the first recognition and a clear pause near each
    sentence end, never from the script, so this is evidence of equal worth.
    """
    if not isinstance(heard, list):
        return None
    samples = array("h", pcm.read_bytes())
    if sys.byteorder == "big":
        samples.byteswap()
    cuts = [0]
    for word, following in itertools.pairwise(heard):
        if not re.search(r"[.!?][\"'”’)]*$", word["word"].strip()):
            continue
        first = max(cuts[-1] // _FRAME + 1, int((word["end"] - 0.15) * 100))
        last = min(len(samples) // _FRAME, int((following["start"] + 0.15) * 100) + 1)
        quiet = [sum(v * v for v in samples[at * _FRAME:(at + 1) * _FRAME]) < _MIN_LOUD for at in range(first, last)]
        # A word such as "start" holds a short silence of its own, so only a
        # clear pause is cut, in its middle. Without one the sentences stay joined.
        length, pause = max(((len(run), at) for at, run in _runs(quiet)), default=(0, 0))
        if length >= _MIN_PAUSE:
            cuts.append(_FRAME * (first + pause) + _FRAME * length // 2)
    if len(cuts) < 2 or len(cuts) > 12:
        return None
    result: list[dict[str, Any]] = []
    deadline = time.monotonic() + 300
    for start, stop in itertools.pairwise([*cuts, len(samples)]):
        piece = samples[start:stop]
        if sys.byteorder == "big":
            piece.byteswap()
        words = _listen(piece.tobytes(), work, cancel) if time.monotonic() < deadline else None
        if not isinstance(words, list):
            return None
        for raw in words:
            w = record(raw, {"word", "start", "end", "confidence"})
            # Whisper may place a last word slightly past the end of a short piece.
            begin, end = (min(_number(w[k]) + start / 48000, stop / 48000) for k in ("start", "end"))
            result.append({**w, "start": begin, "end": end})
    return result


def alignment_job(job: dict[str, Any], work: Path, cancel: threading.Event) -> dict[str, Any]:
    p = record(job["payload"], {"line", "aliases", "maxCues", "fps"})
    if type(p["maxCues"]) is not int or p["maxCues"] != 12 or type(p["fps"]) is not int or p["fps"] != 30 or len(job["inputs"]) != 1:
        raise MediaError("alignment")
    pcm, samples = _decode(job["inputs"][0], work, cancel)
    line, duration = text(p["line"], 2000), samples / 48000

    def match(timestamps: object) -> dict[str, Any]:
        try:
            return align_scene(line, timestamps, duration, aliases=p["aliases"])
        except MediaError as error:
            if error.code != "speech":
                raise
        return align_scene(line, same_sound(line, timestamps, work, cancel), duration, aliases=p["aliases"])

    heard = _listen(pcm.read_bytes(), work, cancel)
    try:
        result = match(heard)
    except MediaError as error:
        if error.code != "speech":
            raise
        # A name heard often in a scene can colour a similar one, such as VLLM
        # and VLM, so listen once more to each sentence without the others.
        again = _by_sentence(heard, pcm, work, cancel)
        if again is None:
            raise
        result, heard = match(again), again
    # The words as heard: joining "is not" into "isn't" would hide a silent "not".
    check_sound(heard, pcm)
    return result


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
