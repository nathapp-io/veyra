"""Complete-speech alignment and composition, using only synthetic fixtures."""
from __future__ import annotations

import base64
import copy
import importlib
import json
import os
import re
import subprocess
import sys
import threading
import wave
from array import array
from io import BytesIO
from pathlib import Path
from typing import Any

import pytest
from PIL import Image

from veyra_worker import renderer, studio, studio_media

BEATS = ("Hook", "Setup", "Change", "Result", "Takeaway")


@pytest.fixture
def alignment() -> Any:
    return importlib.import_module("veyra_worker.studio_alignment")


class FakeArray(list[float]):
    def astype(self, _: object) -> FakeArray:
        return self

    def reshape(self, _: int, width: int) -> FakeArray:
        return FakeArray([sum(self[i:i + width]) / width for i in range(0, len(self), width)])

    def mean(self, axis: int) -> FakeArray:
        assert axis == 1
        return self

    def __truediv__(self, value: float) -> FakeArray:
        return FakeArray([item / value for item in self])


class FakeNumpy:
    float32 = "float32"

    @staticmethod
    def frombuffer(data: bytes, kind: str) -> FakeArray:
        assert kind == "<i2"
        return FakeArray([float(int.from_bytes(data[i:i + 2], "little", signed=True)) for i in range(0, len(data), 2)])


def words(line: str, *, start: float = 0, spacing: float = 0.4) -> list[dict[str, object]]:
    return [{"word": word, "start": start + i * spacing,
             "end": start + i * spacing + 0.2, "confidence": 0.99}
            for i, word in enumerate(line.split())]


def test_ac1_missing_last_word_blocks(alignment: Any) -> None:
    with pytest.raises(studio_media.MediaError, match="speech"):
        alignment.align_scene("Keep the complete ending.", words("Keep the complete"), 2.0)


@pytest.mark.parametrize(("line", "heard", "word"), [
    ("Put it on the drive in swap now.", "Put it on the drive and swap now.", 5),
    ("Keep the complete ending.", "Keep the complete", 3),
    ("Ask - then wait here.", "Ask then stay here.", 3),
    ("Keep the ending.", "Keep the ending now.", None),
    # A sound added to the end of a word is that word's, not the next one's.
    ("Edit an image and save.", "Edit and image and save.", 1),
    ("Keep the ending.", "Keep the endings.", 2),
])
def test_a_mismatch_names_the_first_misheard_word(alignment: Any, line: str, heard: str, word: int | None) -> None:
    with pytest.raises(studio_media.MediaError, match="speech") as caught:
        alignment.align_scene(line, words(heard), 4.0)
    assert caught.value.word == word


def test_ac2_uncertain_match_blocks(alignment: Any) -> None:
    timestamps = words("Keep the ending.")
    timestamps[-1]["confidence"] = 0.49
    with pytest.raises(studio_media.MediaError, match="alignment"):
        alignment.align_scene("Keep the ending.", timestamps, 2.0)


def test_one_unsure_short_word_passes_but_an_unsure_scene_blocks(alignment: Any) -> None:
    line = "Ask what is under the mug and it can say a blue book."
    timestamps = words(line)
    timestamps[10]["confidence"] = 0.15
    assert alignment.align_scene(line, timestamps, 6)["cues"]
    for word in timestamps:
        word["confidence"] = 0.79
    with pytest.raises(studio_media.MediaError, match="alignment"):
        alignment.align_scene(line, timestamps, 6)


def test_spelled_letters_match_however_they_are_grouped(alignment: Any) -> None:
    for line, heard in (("A V L M reads pictures.", "A VLM reads pictures."),
                        ("Here vLLM serves models.", "Here VLL, M serves models."),
                        ("Here vLLM serves models.", "Here v l l m serves models.")):
        result = alignment.align_scene(line, words(heard), 4)
        assert " ".join(cue["text"] for cue in result["cues"]) == line
    # A later phrase still starts at its own first word.
    timed = alignment.align_scene("A V L M. It reads.", words("A VLM. It reads."), 4)
    assert timed["cues"][1] == {"start": 24 / 30, "end": 4, "text": "It reads."}
    for heard in ("A VLLM reads pictures.", "A VL reads pictures."):
        with pytest.raises(studio_media.MediaError, match="speech"):
            alignment.align_scene("A VLM reads pictures.", words(heard), 4)


@pytest.mark.parametrize(("line", "heard"), [
    ("Use version 3.5 now.", "Use version 35 now."),
    ("It costs $1.20 today.", "It costs $120 today."),
    ("It costs $120 today.", "It costs $1 .20 today."),
    ("Pages 10-20 only.", "Pages 1020 only."),
    ("Wait 3-5 hours.", "Wait 3.5 hours."),
    ("Add 1/2 cup.", "Add 1.2 cup."),
    ("Try 3. 5 more help.", "Try 3.5 more help."),
    ("Try 1, 500 times.", "Try 1,500 times."),
    ("Now 75% smaller.", "Now 75 smaller."),
])
def test_a_different_number_blocks(alignment: Any, line: str, heard: str) -> None:
    with pytest.raises(studio_media.MediaError, match="speech"):
        alignment.align_scene(line, words(heard), 4)


@pytest.mark.parametrize(("line", "heard"), [
    ("Use version 3.5 now.", "Use version 3 .5 now."),
    ("It costs $1,500 today.", "It costs $1 ,500 today."),
    ("Save 1,000 files.", "Save 1000 files."),
    ("Now 75% smaller.", "Now 75 % smaller."),
    ("Now 75 percent smaller.", "Now 75% smaller."),
    ("Add 24 GB now.", "Add 24GB now."),
])
def test_the_same_number_passes_however_it_is_written(alignment: Any, line: str, heard: str) -> None:
    assert " ".join(cue["text"] for cue in alignment.align_scene(line, words(heard), 4)["cues"]) == line


def test_an_unsure_number_or_a_guess_blocks(alignment: Any) -> None:
    line = "Ask what is under the mug and it can say 3 blue books."
    for index, confidence in ((10, 0.45), (5, 0.05)):
        timestamps = words(line)
        timestamps[index]["confidence"] = confidence
        with pytest.raises(studio_media.MediaError, match="alignment"):
            alignment.align_scene(line, timestamps, 6)


def test_a_cue_inside_one_heard_word_starts_partway_through_it(alignment: Any) -> None:
    heard = [{"word": "nowhere", "start": 1.0, "end": 2.4, "confidence": 0.99}]
    assert alignment.align_scene("Now. Here.", heard, 3)["cues"][1]["start"] == pytest.approx(1.6)


def pcm_file(path: Path, spoken: list[tuple[float, float]], seconds: float, *, noise: int = 0) -> Path:
    samples = array("h", [noise, -noise]) * int(seconds * 24000)
    for start, end in spoken:
        for i in range(int(start * 48000), int(end * 48000)):
            samples[i] = 8000 if i // 100 % 2 else -8000
    path.write_bytes(samples.tobytes())
    return path


def test_a_word_reported_over_silence_blocks_however_certain(alignment: Any, tmp_path: Path) -> None:
    timestamps = words("Keep the complete ending.")
    spoken = [(float(str(w["start"])), float(str(w["end"]))) for w in timestamps]
    alignment.check_sound(timestamps, pcm_file(tmp_path / "whole.pcm", spoken, 2))
    # A short pause inside a word's reported time is normal speech.
    alignment.check_sound(timestamps, pcm_file(tmp_path / "pause.pcm", [*spoken[:3], (1.2, 1.32)], 2))
    for index in range(4):
        gap = [span for i, span in enumerate(spoken) if i != index]
        with pytest.raises(studio_media.MediaError, match="speech"):
            alignment.check_sound(timestamps, pcm_file(tmp_path / "gap.pcm", gap, 2))
    with pytest.raises(studio_media.MediaError, match="speech"):
        alignment.check_sound(timestamps, pcm_file(tmp_path / "silent.pcm", [], 2))


def test_a_word_rounded_to_no_length_needs_its_own_sound(alignment: Any, tmp_path: Path) -> None:
    line = "Read. It works."
    timestamps = words(line)
    timestamps[1].update(start=0.8, end=0.8)  # Said between 0.2 and 0.8.
    assert len(alignment.align_scene(line, timestamps, 2)["cues"]) == 2
    alignment.check_sound(timestamps, pcm_file(tmp_path / "said.pcm", [(0, 0.2), (0.6, 0.66), (0.8, 1.0)], 2))
    with pytest.raises(studio_media.MediaError, match="speech"):
        alignment.check_sound(timestamps, pcm_file(tmp_path / "gap.pcm", [(0, 0.22), (0.8, 1.0)], 2))
    timestamps[1]["end"] = 0.7
    with pytest.raises(studio_media.MediaError, match="alignment"):
        alignment.align_scene(line, timestamps, 2)


@pytest.mark.parametrize("missing", [["not"], ["not", "have", "to"]])
def test_missing_words_squeezed_between_others_block(alignment: Any, tmp_path: Path, missing: list[str]) -> None:
    def at(word: str, start: float, end: float) -> dict[str, object]:
        return {"word": word, "start": start, "end": end, "confidence": 0.99}
    timestamps = [at("You", 0, 0.2), at("do", 0.2, 0.5), *(at(word, 0.5, 0.5) for word in missing), at("sign.", 0.5, 1)]
    with pytest.raises(studio_media.MediaError, match="speech"):
        alignment.check_sound(timestamps, pcm_file(tmp_path / "take.pcm", [(0, 1)], 2))


def test_an_ending_or_unsure_word_without_length_blocks(alignment: Any) -> None:
    line = "Keep the ending."
    for index, confidence in ((2, 0.99), (1, 0.45)):
        timestamps = words(line)
        timestamps[index].update(end=timestamps[index]["start"], confidence=confidence)
        with pytest.raises(studio_media.MediaError, match="alignment"):
            alignment.align_scene(line, timestamps, 2)


def test_silence_check_ignores_how_much_of_the_scene_is_quiet(alignment: Any, tmp_path: Path) -> None:
    timestamps = words("Keep the complete ending.")
    spoken = [(float(str(w["start"])), float(str(w["end"]))) for w in timestamps]
    alignment.check_sound(timestamps, pcm_file(tmp_path / "long.pcm", spoken, 12))
    with pytest.raises(studio_media.MediaError, match="speech"):
        alignment.check_sound(timestamps, pcm_file(tmp_path / "noise.pcm", spoken[:3], 12, noise=20))
    with pytest.raises(studio_media.MediaError, match="speech"):
        alignment.check_sound(timestamps, pcm_file(tmp_path / "only-noise.pcm", [], 12, noise=20))


def test_alignment_job_blocks_a_word_reported_over_silence(alignment: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    line = "Keep the complete ending."
    spoken = [(float(str(w["start"])), float(str(w["end"]))) for w in words(line)]
    monkeypatch.setattr(alignment, "transcribe", lambda *_: words(line))
    claimed = {"payload": {"line": line, "aliases": [], "maxCues": 12, "fps": 30}, "inputs": [{}]}
    pcm = pcm_file(tmp_path / "take.pcm", spoken, 2)
    monkeypatch.setattr(alignment, "_decode", lambda *_: (pcm, 96000))
    assert alignment.alignment_job(claimed, tmp_path, threading.Event())["seconds"] == 2
    pcm_file(pcm, [*spoken[:1], *spoken[2:]], 2)
    with pytest.raises(studio_media.MediaError, match="speech"):
        alignment.alignment_job(claimed, tmp_path, threading.Event())


def test_a_silent_word_blocks_even_when_the_script_joins_it_into_a_contraction(
        alignment: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    def job_for(line: str, heard: list[tuple[str, float, float]], spoken: list[tuple[float, float]]) -> Any:
        monkeypatch.setattr(alignment, "transcribe", lambda *_: [
            {"word": word, "start": start, "end": end, "confidence": 0.99} for word, start, end in heard])
        pcm = pcm_file(tmp_path / "take.pcm", spoken, 2)
        monkeypatch.setattr(alignment, "_decode", lambda *_: (pcm, 96000))
        return alignment.alignment_job(
            {"payload": {"line": line, "aliases": [], "maxCues": 12, "fps": 30}, "inputs": [{}]}, tmp_path, threading.Event())

    for end in (0.9, 0.7):  # The second "not" is reported without any length.
        heard = [("It", 0.0, 0.2), ("is", 0.4, 0.7), ("not", 0.7, end), ("safe.", 1.2, 1.4)]
        assert job_for("It isn't safe.", heard, [(0, 0.2), (0.4, 0.9), (1.2, 1.4)])["seconds"] == 2
        with pytest.raises(studio_media.MediaError, match="speech"):
            job_for("It isn't safe.", heard, [(0, 0.2), (0.4, 0.7), (1.2, 1.4)])
    # A short pause at the end of one heard word stays normal speech when the script writes two.
    assert job_for("They are safe.", [("They're", 0.0, 0.5), ("safe.", 0.8, 1.2)], [(0, 0.3), (0.8, 1.2)])["seconds"] == 2


class Listener:
    """Hears a wrong name in the whole take, and the given words in each sentence alone."""
    def __init__(self, whole: str, alone: list[str]) -> None:
        self.whole, self.alone, self.lengths = whole, alone, list[float]()

    def __call__(self, wav: Path, work: Path, cancel: threading.Event) -> object:
        with wave.open(str(wav), "rb") as take:
            self.lengths.append(take.getnframes() / 48000)
        if len(self.lengths) == 1:
            return words(self.whole)
        # The cut leaves about a tenth of a second of quiet before a later sentence.
        return words(self.alone[len(self.lengths) - 2], start=0 if len(self.lengths) == 2 else 0.1)


def heard_twice(alignment: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, line: str, listener: Listener) -> dict[str, Any]:
    monkeypatch.delenv("VEYRA_KOKORO_DIR", raising=False)
    monkeypatch.setattr(alignment, "transcribe", listener)
    spoken = [(float(str(w["start"])), float(str(w["end"]))) for w in words(line)]
    pcm = pcm_file(tmp_path / "take.pcm", spoken, 4)
    monkeypatch.setattr(alignment, "_decode", lambda *_: (pcm, 4 * 48000))
    claimed = {"payload": {"line": line, "aliases": [], "maxCues": 12, "fps": 30}, "inputs": [{}]}
    result: dict[str, Any] = alignment.alignment_job(claimed, tmp_path, threading.Event())
    return result


def test_a_mismatch_is_heard_again_one_sentence_at_a_time(alignment: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    listener = Listener("VLLM is here. VLLM is there.", ["VLM is here.", "VLLM is there."])
    result = heard_twice(alignment, tmp_path, monkeypatch, "VLM is here. VLLM is there.", listener)
    assert [cue["text"] for cue in result["cues"]] == ["VLM is here.", "VLLM is there."]
    # The cut falls in the quiet between the sentences, and times count from the scene start.
    assert listener.lengths[0] == 4 and sum(listener.lengths[1:]) == pytest.approx(4)
    assert 1.0 < listener.lengths[1] < 1.2
    assert result["cues"][1]["start"] == pytest.approx(listener.lengths[1] + 0.1, abs=0.04)


@pytest.mark.parametrize(("line", "whole", "alone"), [
    ("VLM is here. VLLM is there.", "VLLM is here. VLLM is there.", ["VLLM is here.", "VLLM is there."]),
    ("It is here. It is there.", "It is here. It is not there.", ["It is here.", "It is not there."]),
    ("It is here. It is there.", "It is here. It is.", ["It is here.", "It is."]),
])
def test_a_sentence_heard_wrong_twice_still_blocks(alignment: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
                                                   line: str, whole: str, alone: list[str]) -> None:
    with pytest.raises(studio_media.MediaError, match="speech"):
        heard_twice(alignment, tmp_path, monkeypatch, line, Listener(whole, alone))


def test_a_silence_inside_a_word_is_never_cut(alignment: Any, tmp_path: Path) -> None:
    heard = [{"word": "start.", "start": 0.6, "end": 1.2, "confidence": 0.99}, {"word": "It", "start": 1.5, "end": 1.7, "confidence": 0.99}]
    pieces: list[float] = []

    def cut(name: str, spoken: list[tuple[float, float]], following: float = 1.5) -> list[float]:
        pieces.clear()
        heard[1].update(start=following, end=following + 0.2)
        alignment._by_sentence(heard, pcm_file(tmp_path / name, spoken, 2), tmp_path, threading.Event())
        return pieces[:1]

    def listen(pcm: bytes, *_: object) -> list[dict[str, object]]:
        pieces.append(len(pcm) / 96000)
        return []

    original, alignment._listen = alignment._listen, listen
    try:
        # The closure before the final "t" is 60 ms; the pause after the word is 300 ms.
        assert cut("t.pcm", [(0.6, 1.08), (1.14, 1.2), (1.5, 1.7)]) == [pytest.approx(1.35, abs=0.03)]
        # Without a clear pause between the sentences there is no cut at all.
        assert cut("joined.pcm", [(0.6, 1.08), (1.14, 1.25), (1.3, 1.7)], 1.25) == []
    finally:
        alignment._listen = original


def test_a_last_word_past_a_piece_ends_with_it(alignment: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    for gap in range(1, 40):
        second = 1 + gap / 97
        heard = [{"word": "One.", "start": 0.1, "end": 0.6, "confidence": 0.99}, {"word": "Two.", "start": second, "end": second + 0.4, "confidence": 0.99}]
        monkeypatch.setattr(alignment, "_listen", lambda *_: [{"word": "x", "start": 0.0, "end": 9.0, "confidence": 0.99}])
        result = alignment._by_sentence(heard, pcm_file(tmp_path / "p.pcm", [(0.1, 0.6), (second, second + 0.4)], 3), tmp_path, threading.Event())
        assert result[0]["end"] <= result[1]["start"] and result[1]["end"] <= 3


def test_a_match_or_a_single_sentence_is_heard_once(alignment: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    listener = Listener("It is here. It is there.", [])
    heard_twice(alignment, tmp_path, monkeypatch, "It is here. It is there.", listener)
    single = Listener("VLLM is here.", [])
    with pytest.raises(studio_media.MediaError, match="speech"):
        heard_twice(alignment, tmp_path, monkeypatch, "VLM is here.", single)
    assert len(listener.lengths) == len(single.lengths) == 1


def test_ac3_alias_normalizes_and_preserves_display_case(alignment: Any) -> None:
    result = alignment.align_scene("Use PostgreSQL Today.", words("use post gres cue ell today"), 3.0,
                                   aliases=[{"word": "PostgreSQL", "say": "post gres cue ell"}])
    assert result["cues"] == [{"start": 0, "end": 3, "text": "Use PostgreSQL Today."}]
    with pytest.raises(studio_media.MediaError, match="speech"):
        alignment.align_scene("Use PostgreSQL Today.", words("use post gres cue ell today"), 3.0)


def test_ac4_words_past_decoded_duration_block(alignment: Any) -> None:
    with pytest.raises(studio_media.MediaError, match="alignment"):
        alignment.align_scene("Complete ending.", words("Complete ending.", start=0.8), 1.0)


def test_ac5_sentences_become_changing_frame_rounded_phrases(alignment: Any) -> None:
    line = "First result. Next useful step! Keep the ending."
    result = alignment.align_scene(line, words(line, start=0.11, spacing=0.41), 4.0)
    cues = result["cues"]
    assert [cue["text"] for cue in cues] == ["First result.", "Next useful step!", "Keep the ending."]
    assert [cue["start"] for cue in cues] == pytest.approx([0, 28 / 30, 65 / 30])
    assert all(abs(cue[k] * 30 - round(cue[k] * 30)) < 1e-5 for cue in cues for k in ("start", "end"))
    assert [cue["end"] for cue in cues[:-1]] == [cue["start"] for cue in cues[1:]]


def test_ac6_more_than_twelve_required_cues_pauses(alignment: Any) -> None:
    line = " ".join(f"Sentence {i}." for i in range(13))
    with pytest.raises(studio_media.MediaError, match="alignment"):
        alignment.align_scene(line, words(line), 12.0)


def test_ac12_missing_local_model_reports_unavailable(alignment: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VEYRA_ALIGNER_MODEL", str(tmp_path / "missing"))
    assert alignment.available() is False
    assert "aligner" not in studio_media.capabilities()
    with pytest.raises(studio_media.MediaError, match="tooling"):
        alignment.transcribe(tmp_path / "decoded.wav", tmp_path, threading.Event())


@pytest.fixture(scope="module")
def audio(tmp_path_factory: pytest.TempPathFactory) -> bytes:
    directory = tmp_path_factory.mktemp("studio-speech")
    path = directory / "speech.flac"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=3.1",
                    "-c:a", "flac", str(path)], check=True, capture_output=True, timeout=30)
    return path.read_bytes()


def job(step: str, payload: dict[str, Any], inputs: list[dict[str, Any]]) -> dict[str, Any]:
    return {"version": 1, "jobId": "33333333-3333-4333-8333-333333333333",
            "leaseId": "44444444-4444-4444-8444-444444444444", "step": step,
            "scene": None if step == "render" else "Hook", "inputDigest": "a" * 64,
            "inputs": inputs, "payload": payload}


def asset(index: int, source: str, mime: str, data: bytes) -> dict[str, Any]:
    return {"source": source, "id": f"{index:08x}-1111-4111-8111-111111111111", "mime": mime,
            "bytes": len(data), "base64": base64.b64encode(data).decode()}


def render_job(audio: bytes, *, long: bool = False) -> dict[str, Any]:
    image = BytesIO()
    Image.new("RGB", (36, 64), "#f4f1ea").save(image, format="PNG")
    inputs = [asset(i + 1, "take", "audio/flac", audio) for i in range(5)]
    inputs += [asset(i + 6, "media", "image/png", image.getvalue()) for i in range(5)]
    counts = [5, 5, 5, 6, 6] if long else [2] * 5
    durations = [10, 10, 12, 12, 14] if long else [4] * 5
    scenes = []
    for i, count in enumerate(counts):
        texts = [f"Scene {i + 1} phrase {n + 1}." if n % 2 == 0 else "A MUCH LONGER CHANGING CAPTION." for n in range(count)]
        scenes.append({"seconds": durations[i], "line": " ".join(texts),
                       "caption": "\n".join(f"[{n * 2:.2f}] {text}" for n, text in enumerate(texts)), "note": ""})
    return job("render", {"board": {"style": "Simple", "scenes": scenes},
                          "audio": [{"inputId": inputs[i]["id"], "beat": BEATS[i], "mime": "audio/flac", "bytes": inputs[i]["bytes"]} for i in range(5)],
                          "visuals": [item["id"] for item in inputs[5:]],
                          "cover": {"title": "Synthetic example", "subtitle": "Private fixture", "style": "Simple"}}, inputs)


def test_ac7_render_claim_invokes_renderer_with_all_five_takes(audio: bytes, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    claimed = render_job(audio)
    seen: list[object] = []
    def render(board: object, soundtrack: object, assets: renderer.RenderAssets, workdir: object, cancel: object) -> tuple[str, str]:
        seen.append(board)
        assert board == claimed["payload"]["board"]
        assert soundtrack == {"kind": "narration", "takeIds": [i["id"] for i in claimed["inputs"][:5]]}
        assert len(set(assets.audio)) == 5
        assert all(Path(path).read_bytes() == audio for path in assets.audio)
        assert len(assets.visuals) == 5 and all(assets.visuals)
        mp4, vtt = tmp_path / "preview.mp4", tmp_path / "preview.vtt"
        mp4.write_bytes(b"synthetic renderer seam")
        vtt.write_text("WEBVTT\n\nveyra-burned-1\n00:00:00.000 --> 00:00:20.000\nFixture\n")
        return str(mp4), str(vtt)
    monkeypatch.setattr(renderer, "render", render)
    result = studio_media.process(claimed, threading.Event())
    assert len(seen) == 1 and set(result) == {"mp4", "vtt", "srt", "cover"}
    studio.Worker._validate_result("render", result)
    with Image.open(BytesIO(base64.b64decode(result["cover"]))) as image:
        assert image.size == (1080, 1920) and image.format == "PNG"


@pytest.fixture(scope="module")
def rendered(audio: bytes, tmp_path_factory: pytest.TempPathFactory) -> tuple[dict[str, Any], Path]:
    claimed = render_job(audio, long=True)
    directory = tmp_path_factory.mktemp("studio-complete-render")
    # Five real synthetic takes cover the entire 58 seconds, not short audio
    # padded to an otherwise unrelated caption timeline.
    for i, seconds in enumerate((10, 10, 12, 12, 14)):
        path = directory / f"take-{i}.flac"
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                        f"sine=frequency={440 + i * 110}:sample_rate=48000:duration={seconds}",
                        "-c:a", "flac", str(path)], check=True, capture_output=True, timeout=30)
        item = asset(i + 1, "take", "audio/flac", path.read_bytes())
        claimed["inputs"][i] = item
        claimed["payload"]["audio"][i]["bytes"] = item["bytes"]
    result = studio_media.process(claimed, threading.Event())
    mp4 = directory / "preview.mp4"
    mp4.write_bytes(base64.b64decode(result["mp4"], validate=True))
    return result, mp4


def test_ac8_58_second_render_keeps_all_27_vtt_cues(rendered: tuple[dict[str, Any], Path]) -> None:
    result, mp4 = rendered
    vtt = base64.b64decode(result["vtt"]).decode()
    assert vtt.count(" --> ") == 27
    assert "Scene 5 phrase 5." in vtt and "00:00:58.000" in vtt
    info = json.loads(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=nb_frames", "-of", "json", str(mp4)],
                                     capture_output=True, check=True, timeout=30).stdout)
    assert int(info["streams"][0]["nb_frames"]) == 58 * 30


def caption_frame(mp4: Path, frame: int) -> bytes:
    return subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{frame / 30:.6f}", "-i", str(mp4), "-frames:v", "1",
                           "-vf", "crop=720:240:0:800,scale=180:60", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"],
                          capture_output=True, check=True, timeout=30).stdout


def difference(first: bytes, second: bytes) -> float:
    assert len(first) == len(second) == 180 * 60
    return sum(abs(a - b) for a, b in zip(first, second, strict=True)) / len(first)


def test_ac9_mp4_captions_change_within_one_frame_of_vtt(rendered: tuple[dict[str, Any], Path]) -> None:
    result, mp4 = rendered
    vtt = base64.b64decode(result["vtt"]).decode()
    for transition in (2, 34, 54):  # Early, fourth scene, final scene.
        assert f"00:00:{transition:02d}.000 -->" in vtt
        before = caption_frame(mp4, transition * 30 - 2)
        last = caption_frame(mp4, transition * 30 - 1)
        first = caption_frame(mp4, transition * 30)
        after = caption_frame(mp4, transition * 30 + 1)
        assert difference(before, last) < 0.5
        assert difference(first, after) < 0.5
        assert difference(last, first) > 3


def test_ac10_final_srt_boundary_matches_vtt(rendered: tuple[dict[str, Any], Path]) -> None:
    result, _ = rendered
    vtt = base64.b64decode(result["vtt"]).decode()
    srt = base64.b64decode(result["srt"]).decode()
    vtt_bounds = re.findall(r"(\d\d:\d\d:\d\d\.\d{3}) --> (\d\d:\d\d:\d\d\.\d{3})", vtt)
    srt_bounds = re.findall(r"(\d\d:\d\d:\d\d,\d{3}) --> (\d\d:\d\d:\d\d,\d{3})", srt)
    assert len(srt_bounds) == len(vtt_bounds) == 27
    assert [(a.replace(",", "."), b.replace(",", ".")) for a, b in srt_bounds] == vtt_bounds
    assert srt_bounds[-1][1] == "00:00:58,000"


def test_ac11_failed_render_has_no_ready_artifact(audio: bytes, monkeypatch: pytest.MonkeyPatch) -> None:
    claimed = render_job(audio)
    paths: list[Path] = []
    def fail(board: object, soundtrack: object, assets: object, workdir: str, cancel: object) -> tuple[str, str]:
        partial = Path(workdir) / "partial.mp4"
        partial.write_bytes(b"partial")
        paths.append(partial)
        raise renderer.RenderError("duration", "synthetic failure")
    monkeypatch.setattr(renderer, "render", fail)
    finishes: list[dict[str, Any]] = []
    worker = studio.Worker()
    def request(name: str, payload: dict[str, Any]) -> object:
        if name == "heartbeat":
            return {"accepted": True}
        if name == "claim":
            return claimed
        assert name == "finish"
        finishes.append(payload)
        return {"accepted": True}
    monkeypatch.setattr(worker, "request", request)
    assert worker.run_once(threading.Event()) == "duration"
    assert paths and all(not p.exists() for p in paths)
    assert len(finishes) == 1 and finishes[0]["error"] == "duration" and "result" not in finishes[0]


def test_ac13_oversized_canonical_board_blocks_before_render(audio: bytes, monkeypatch: pytest.MonkeyPatch) -> None:
    claimed = render_job(audio)
    claimed["payload"]["board"]["scenes"][0]["note"] = "x" * 4000
    invoked: list[object] = []
    monkeypatch.setattr(renderer, "render", lambda *args: invoked.append(args))
    with pytest.raises(studio_media.MediaError, match="limit"):
        studio_media.process(claimed, threading.Event())
    assert invoked == []


def test_ac14_late_cue_extends_canonical_scene_to_next_second(alignment: Any, audio: bytes, monkeypatch: pytest.MonkeyPatch) -> None:
    line = "Start here. Finish completely."
    timestamps = words("Start here.") + words("Finish completely.", start=2.5, spacing=0.3)
    def transcribe(wav: Path, work: Path, cancel: threading.Event) -> object:
        import wave
        with wave.open(str(wav)) as source:
            assert source.getnframes() / source.getframerate() == pytest.approx(3.1)
        return timestamps
    monkeypatch.setattr(alignment, "transcribe", transcribe)
    take = asset(1, "take", "audio/flac", audio)
    result = studio_media.process(job("alignment", {"line": line, "aliases": [], "maxCues": 12, "fps": 30}, [take]), threading.Event())
    assert result["seconds"] == 4
    assert result["cues"][1]["start"] == 2.5
    claimed = render_job(audio)
    saved = claimed["payload"]["board"]["scenes"][0]
    saved["seconds"] = 1  # The second cue (2.50) is past this original duration.
    assert result["cues"][1]["start"] > saved["seconds"]
    saved.update(seconds=result["seconds"], line=line,
                 caption="\n".join(f'[{cue["start"]:.2f}] {cue["text"]}' for cue in result["cues"]))
    # This is the exact board the API pins from the alignment finish, not a render-only extension.
    assert saved["caption"] == "[0.00] Start here.\n[2.50] Finish completely."
    assert renderer._scene_cues(saved["caption"], saved["seconds"] * 30)[1].start == 75


def test_alias_order_and_invalid_timestamp_guards(alignment: Any) -> None:
    for timestamps in (words("ending Complete."), words("Complete extra ending."),
                       [{"word": "Complete", "start": 0, "end": 0.8, "confidence": 1},
                        {"word": "ending", "start": 0.5, "end": 1, "confidence": 1}]):
        with pytest.raises(studio_media.MediaError):
            alignment.align_scene("Complete ending.", timestamps, 2)
    invalid = words("Complete ending.")
    invalid[0]["start"] = float("nan")
    with pytest.raises(studio_media.MediaError):
        alignment.align_scene("Complete ending.", invalid, 2)


def test_long_sentences_split_without_losing_words(alignment: Any) -> None:
    line = " ".join(["LongWord"] * 20) + "."
    result = alignment.align_scene(line, words(line), 9)
    assert len(result["cues"]) > 1
    assert " ".join(cue["text"] for cue in result["cues"]) == line


def test_render_descriptor_and_timeline_drift_guards(audio: bytes) -> None:
    claimed = render_job(audio)
    wrong = copy.deepcopy(claimed)
    wrong["payload"]["audio"][0]["beat"] = "Takeaway"
    with pytest.raises(studio_media.MediaError, match="media"):
        studio_media.process(wrong, threading.Event())
    wrong = copy.deepcopy(claimed)
    wrong["payload"]["board"]["scenes"][0]["seconds"] = 3
    with pytest.raises(studio_media.MediaError, match="duration"):
        studio_media.process(wrong, threading.Event())


def test_offline_adapter_uses_only_explicit_local_model(alignment: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    model = tmp_path / "local-model"
    model.mkdir()
    (model / "model.bin").write_bytes(b"synthetic")
    executable = tmp_path / "python"
    executable.write_text(f"#!{sys.executable}\nimport sys,json,pathlib\n"
                          "assert pathlib.Path(sys.argv[2]).is_dir()\n"
                          "print(json.dumps(True if len(sys.argv)==3 else "
                          "[{'word':'Fixture','start':0,'end':0.5,'confidence':0.99}]))\n")
    executable.chmod(0o700)
    monkeypatch.setenv("VEYRA_ALIGNER_MODEL", str(model))
    monkeypatch.setenv("VEYRA_ALIGNER_PYTHON", str(executable))
    assert alignment.available()
    wav = tmp_path / "decoded.wav"
    wav.write_bytes(b"synthetic adapter seam")
    assert alignment.transcribe(wav, tmp_path, threading.Event()) == [{"word": "Fixture", "start": 0, "end": 0.5, "confidence": 0.99}]
    assert studio_media.capabilities().get("aligner") is True


def test_punctuation_only_phrase_does_not_invent_a_word(alignment: Any) -> None:
    line = "One two three four five six seven !"
    result = alignment.align_scene(line, words("One two three four five six seven"), 4)
    assert " ".join(c["text"] for c in result["cues"]) == line


def test_canonical_limit_counts_prefix_escapes_and_unicode(alignment: Any, audio: bytes) -> None:
    board = render_job(audio)["payload"]["board"]
    size = len(alignment.canonical_board(board))
    board["scenes"][0]["note"] = "😀" * (4000 - size)
    assert len(alignment.canonical_board(board)) == 4000
    board["scenes"][0]["note"] += "x"
    with pytest.raises(studio_media.MediaError, match="limit"):
        alignment.canonical_board(board)
    board["scenes"][0]["note"] = "\n" * ((4000 - size) // 2 + 1)
    with pytest.raises(studio_media.MediaError, match="limit"):
        alignment.canonical_board(board)


@pytest.mark.parametrize("mutation", ["duration", "empty", "confidence", "duplicate-alias", "collision", "invalid-cues"])
def test_alignment_failure_guards(alignment: Any, mutation: str) -> None:
    if mutation == "invalid-cues":
        with pytest.raises(studio_media.MediaError, match="alignment"):
            studio.Worker._validate_result("alignment", {"seconds": 2, "cues": [{"start": 0.1, "end": 2, "text": "Words."}]})
        return
    timestamps = words("One. Two.")
    duration, aliases = 2.0, []
    if mutation == "duration":
        duration = 90.1
    elif mutation == "empty":
        timestamps = []
    elif mutation == "confidence":
        timestamps[0]["confidence"] = float("inf")
    elif mutation == "duplicate-alias":
        aliases = [{"word": "One", "say": "one"}, {"word": "one", "say": "one"}]
    elif mutation == "collision":
        timestamps[0].update(start=0, end=0.001)
        timestamps[1].update(start=0.002, end=0.003)
    with pytest.raises(studio_media.MediaError):
        alignment.align_scene("One. Two.", timestamps, duration, aliases=aliases)


def test_real_adapter_entrypoint_is_offline_and_has_no_script_hint(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from types import SimpleNamespace

    from veyra_worker import studio_transcribe
    monkeypatch.setenv("HF_HUB_OFFLINE", "0")
    monkeypatch.setenv("TRANSFORMERS_OFFLINE", "0")
    model = tmp_path / "model"
    model.mkdir()
    (model / "model.bin").write_bytes(b"synthetic")
    wav = tmp_path / "decoded.wav"
    wav.write_bytes(b"synthetic")
    calls: list[object] = []
    class Model:
        def __init__(self, path: str, **options: object) -> None:
            calls.append((path, options))
        def transcribe(self, path: str, **options: object) -> tuple[list[object], None]:
            calls.append((path, options))
            return [SimpleNamespace(words=[SimpleNamespace(word="Fixture", start=0, end=1, probability=0.99)])], None
    monkeypatch.setitem(sys.modules, "faster_whisper", SimpleNamespace(WhisperModel=Model))
    monkeypatch.setattr(sys, "argv", ["studio_transcribe.py", str(model), str(wav)])
    assert studio_transcribe.main() == 0
    assert calls == [(str(model), {"device": "cpu", "compute_type": "int8", "local_files_only": True}),
                     (str(wav), {"word_timestamps": True, "beam_size": 5, "condition_on_previous_text": False, "vad_filter": False})]
    assert os.environ["HF_HUB_OFFLINE"] == "1"
    monkeypatch.setattr(sys, "argv", ["studio_transcribe.py", str(model)])
    assert studio_transcribe.main() == 0
    monkeypatch.setattr(sys, "argv", ["studio_transcribe.py", "remote-model-name"])
    assert studio_transcribe.main() == 1


def mlx_model(tmp_path: Path) -> Path:
    model = tmp_path / "mlx-model"
    model.mkdir()
    (model / "config.json").write_text("{}")
    (model / "weights.npz").write_bytes(b"synthetic")
    return model


def write_wav(path: Path, *, rate: int = 48000) -> None:
    with wave.open(str(path), "wb") as target:
        target.setnchannels(1)
        target.setsampwidth(2)
        target.setframerate(rate)
        target.writeframes(b"\x00\x40" * 4800)


def test_mlx_adapter_reads_decoded_audio_offline_without_a_script_hint(
        tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    from types import SimpleNamespace

    from veyra_worker import studio_transcribe
    monkeypatch.setenv("HF_HUB_OFFLINE", "0")
    monkeypatch.setenv("TRANSFORMERS_OFFLINE", "0")
    model, wav = mlx_model(tmp_path), tmp_path / "decoded.wav"
    write_wav(wav)
    calls: list[Any] = []

    def transcribe(samples: Any, **options: object) -> dict[str, object]:
        calls.append((samples, options))
        return {"segments": [{"words": [{"word": " Fixture", "start": 0.0, "end": 0.1, "probability": 0.99}]}, {}]}
    monkeypatch.setitem(sys.modules, "mlx_whisper", SimpleNamespace(transcribe=transcribe))
    monkeypatch.setitem(sys.modules, "mlx_whisper.load_models",
                        SimpleNamespace(load_model=lambda path: calls.append(path)))
    monkeypatch.setitem(sys.modules, "numpy", FakeNumpy)
    monkeypatch.setattr(sys, "argv", ["studio_transcribe.py", str(model), str(wav)])
    assert studio_transcribe.main() == 0
    assert json.loads(capsys.readouterr().out) == [{"word": " Fixture", "start": 0.0, "end": 0.1, "confidence": 0.99}]
    samples, options = calls.pop()
    # 48 kHz speech becomes the 16 kHz signal Whisper expects.
    assert len(samples) == 1600 and samples[0] == 0.5
    assert options == {"path_or_hf_repo": str(model), "word_timestamps": True, "temperature": 0.0,
                       "condition_on_previous_text": False}
    assert os.environ["HF_HUB_OFFLINE"] == "1"
    monkeypatch.setattr(sys, "argv", ["studio_transcribe.py", str(model)])
    assert studio_transcribe.main() == 0
    assert capsys.readouterr().out.strip() == "true"
    assert calls == [str(model)]
    write_wav(wav, rate=44100)
    monkeypatch.setattr(sys, "argv", ["studio_transcribe.py", str(model), str(wav)])
    assert studio_transcribe.main() == 1


def test_alignment_accepts_either_local_model_format(alignment: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    model = mlx_model(tmp_path)
    monkeypatch.setenv("VEYRA_ALIGNER_MODEL", str(model))
    assert alignment._adapter()[-1] == str(model)
    (model / "weights.npz").rename(model / "weights.safetensors")
    assert alignment._adapter()[-1] == str(model)
    (model / "config.json").unlink()
    with pytest.raises(studio_media.MediaError, match="tooling"):
        alignment._adapter()


def test_offline_adapter_failure_guards(alignment: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    model = tmp_path / "model"
    model.mkdir()
    (model / "model.bin").write_bytes(b"synthetic")
    monkeypatch.setenv("VEYRA_ALIGNER_MODEL", str(model))
    monkeypatch.setenv("VEYRA_ALIGNER_PYTHON", "/missing/python")
    assert not alignment.available()
    for code, output in ((1, b""), (0, b"invalid-json")):
        monkeypatch.setattr(renderer, "_capture_command", lambda *args, code=code, output=output: (code, output))
        assert not alignment.available()
        with pytest.raises(studio_media.MediaError, match="alignment"):
            alignment.transcribe(tmp_path / "audio.wav", tmp_path, threading.Event())


@pytest.mark.parametrize(("sentence", "expected"), [
    ("It feeds visual information into a large language model.", ["It feeds visual information", "into a large language model."]),
    ("A red mug sits on a blue book.", ["A red mug sits", "on a blue book."]),
    ("They are not four versions of one thing.", ["They are not four versions", "of one thing."]),
    ("What's under the mug?", ["What's under the mug?"]),
])
def test_a_long_sentence_splits_evenly_without_leaving_one_word(alignment: Any, sentence: str, expected: list[str]) -> None:
    assert [part for _, part in alignment._phrases(sentence.split())] == expected


def test_balanced_cues_keep_the_limits_and_never_add_a_cue(alignment: Any) -> None:
    def greedy(parts: list[str]) -> int:
        count, phrase = 1, [parts[0]]
        for part in parts[1:]:
            if len(phrase) >= 7 or len(" ".join([*phrase, part])) > 42:
                count, phrase = count + 1, []
            phrase.append(part)
        return count

    for size in range(1, 40):
        for shape in ([3], [1, 9, 2], [12, 4], [45, 2], [8, 7, 1, 1]):
            parts = ["x" * shape[i % len(shape)] for i in range(size)]
            split = alignment._phrases(parts)
            assert " ".join(part for _, part in split) == " ".join(parts)
            assert [start for start, _ in split] == sorted({start for start, _ in split}) and split[0][0] == 0
            assert all(len(part.split()) == 1 or (len(part.split()) <= 7 and len(part) <= 42) for _, part in split)
            assert len(split) == greedy(parts), "the twelve-cue limit is reached no sooner than before"
