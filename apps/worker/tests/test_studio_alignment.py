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


def words(line: str, *, start: float = 0, spacing: float = 0.4) -> list[dict[str, object]]:
    return [{"word": word, "start": start + i * spacing,
             "end": start + i * spacing + 0.2, "confidence": 0.99}
            for i, word in enumerate(line.split())]


def test_ac1_missing_last_word_blocks(alignment: Any) -> None:
    with pytest.raises(studio_media.MediaError, match="speech"):
        alignment.align_scene("Keep the complete ending.", words("Keep the complete"), 2.0)


def test_ac2_uncertain_match_blocks(alignment: Any) -> None:
    timestamps = words("Keep the ending.")
    timestamps[-1]["confidence"] = 0.49
    with pytest.raises(studio_media.MediaError, match="alignment"):
        alignment.align_scene("Keep the ending.", timestamps, 2.0)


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
