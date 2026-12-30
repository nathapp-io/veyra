"""Synthetic loopback protocol and decoded-media tests for candidate production."""
from __future__ import annotations

import base64
import importlib
import io
import json
import subprocess
import sys
import threading
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from PIL import Image
from test_composition import Reply, serve

JOB = "33333333-3333-4333-8333-333333333333"
LEASE = "44444444-4444-4444-8444-444444444444"
INPUT = "55555555-5555-4555-8555-555555555555"
DIGEST = "a" * 64
BEATS = ("Hook", "Setup", "Change", "Result", "Takeaway")


def claim(step: str = "visuals", style: str = "Simple") -> dict[str, Any]:
    payload: dict[str, Any] = {
        "style": style,
        "scene": {"seconds": 1, "line": "Synthetic example.", "caption": "A clear result", "note": ""},
        "asset": None, "label": "Illustration",
    }
    if step == "narration":
        payload = {"line": "Synthetic example.", "voice": "Puck", "speed": 95, "seed": 0}
    return {"version": 1, "jobId": JOB, "leaseId": LEASE, "step": step,
            "scene": "Hook", "inputDigest": DIGEST, "inputs": [], "payload": payload}


def response(data: object, status: int = 200) -> Reply:
    return status, {"Content-Type": "application/json"}, json.dumps({"ret": 0, "data": data}).encode()


class Api:
    """Strict synthetic v1 API: rejects extra lease keys and malformed finishes."""
    def __init__(self, job: dict[str, Any] | None) -> None:
        self.job = job
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.errors: list[str] = []
        self.cancel = False

    def __call__(self, method: str, path: str, raw: bytes) -> Reply:
        body = json.loads(raw)
        self.calls.append((path, body))
        try:
            assert method == "POST"
            if path == "/studio-jobs/heartbeat":
                assert set(body) == {"version", "workerId", "capabilities"}
                assert body["version"] == 1
                assert all(v is True for v in body["capabilities"].values())
                return response({"accepted": True})
            if path == "/studio-jobs/claim":
                assert body == {}
                return response(self.job)
            assert self.job is not None
            lease = {k: self.job[k] for k in ("version", "jobId", "leaseId", "step", "inputDigest")}
            if path == "/studio-jobs/renew":
                assert body == lease
                return response({"renewed": True}, 409 if self.cancel else 200)
            assert path == "/studio-jobs/finish"
            assert {k: body[k] for k in lease} == lease
            assert set(body) - {"misheard"} in (set(lease) | {"result"}, set(lease) | {"error"})
            assert "misheard" not in body or body["error"] == "speech"
            if "result" in body:
                key = "audio" if self.job["step"] == "narration" else "clip"
                assert set(body["result"]) == {key}
                encoded = body["result"][key]
                decoded = base64.b64decode(encoded, validate=True)
                assert base64.b64encode(decoded).decode() == encoded
                assert 0 < len(decoded) <= (4 if key == "audio" else 10) * 1024 * 1024
                assert decoded.startswith(b"fLaC") if key == "audio" else b"ftyp" in decoded[:32]
            else:
                assert body["error"] in {"media", "needs-media", "rights", "duration", "limit", "tooling", "worker", "speech"}
            return response({"accepted": True})
        except (AssertionError, KeyError, ValueError) as error:
            self.errors.append(str(error) or "strict fixture rejected request")
            return response(None, 400)


@pytest.fixture
def modules() -> tuple[Any, Any]:
    return importlib.import_module("veyra_worker.studio"), importlib.import_module("veyra_worker.studio_media")


def decode_frames(data: bytes, tmp_path: Path) -> list[bytes]:
    path = tmp_path / "decode.mp4"
    path.write_bytes(data)
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-vf", "scale=64:64", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], capture_output=True, check=True, timeout=30).stdout
    size = 64 * 64 * 3
    return [raw[i:i + size] for i in range(0, len(raw), size)]


# AC-1
def test_heartbeat_omits_unavailable_voice(modules: tuple[Any, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    studio, _media = modules
    monkeypatch.delenv("VEYRA_KOKORO_DIR", raising=False)
    api = Api(None)
    with serve(api) as server:
        worker = studio.Worker(api_url=server.url)
        assert worker.run_once(threading.Event()) == "idle"
    heartbeat = api.calls[0][1]
    assert "voice" not in heartbeat["capabilities"]
    assert heartbeat["capabilities"] == {"graphics": True, "ffmpeg": True}
    assert not api.errors


@pytest.mark.parametrize(("code", "word", "sent"), [("speech", 5, 5), ("speech", None, None), ("worker", 5, None)])
def test_only_a_failed_speech_check_names_a_word(modules: tuple[Any, Any], monkeypatch: pytest.MonkeyPatch,
                                                 code: str, word: int | None, sent: int | None) -> None:
    studio, media = modules
    def process(job: object, cancel: threading.Event) -> None:
        raise media.MediaError(code, word)
    monkeypatch.setattr(media, "process", process)
    api = Api(claim())
    with serve(api) as server:
        assert studio.Worker(api_url=server.url).run_once(threading.Event()) == code
    assert api.calls[-1][1].get("misheard") == sent
    assert not api.errors


# AC-2
def test_live_lease_renewed_after_ten_seconds(modules: tuple[Any, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    studio, media = modules
    now = [0.0]
    release = threading.Event()
    def process(job: object, cancel: threading.Event) -> dict[str, str]:
        assert release.wait(5)
        return {"clip": base64.b64encode(b"\0\0\0\x18ftypmp42fixture").decode()}
    monkeypatch.setattr(media, "process", process)
    api = Api(claim())
    original = api.__call__
    def respond(method: str, path: str, raw: bytes) -> Reply:
        result = original(method, path, raw)
        if path.endswith("/claim"):
            now[0] = 10.0
        if path.endswith("/renew"):
            release.set()
        return result
    with serve(respond) as server:
        assert studio.Worker(api_url=server.url, clock=lambda: now[0]).run_once(threading.Event()) == "ready"
    assert sum(path.endswith("/renew") for path, _ in api.calls) == 1
    assert not api.errors


# AC-3
def test_claim_dispatch_pins_scene_and_digest(modules: tuple[Any, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    studio, media = modules
    seen: list[dict[str, Any]] = []
    job = claim()
    def process(value: dict[str, Any], cancel: threading.Event) -> dict[str, str]:
        seen.append(value)
        return {"clip": base64.b64encode(b"\0\0\0\x18ftypmp42fixture").decode()}
    monkeypatch.setattr(media, "process", process)
    api = Api(job)
    with serve(api) as server:
        assert studio.Worker(api_url=server.url).run_once(threading.Event()) == "ready"
    assert seen == [job]
    assert seen[0]["scene"] == "Hook" and seen[0]["inputDigest"] == DIGEST
    assert api.calls[-1][1]["inputDigest"] == DIGEST


@pytest.fixture
def local_voice(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    """Optional Kokoro executable seam emits deterministic PCM, not a real model."""
    executable = tmp_path / "local-voice"
    recorded = tmp_path / "rate.json"
    executable.write_text(f"#!{sys.executable}\n" +
        "import sys, math, struct, json\n" +
        f"open({str(recorded)!r}, 'w').write(json.dumps(sys.argv[2:]))\n" +
        "sys.stdin.buffer.read()\n" +
        "sys.stdout.buffer.write(b''.join(struct.pack('<h', int(2000*math.sin(i/13))) for i in range(24000)))\n")
    executable.chmod(0o700)
    monkeypatch.setenv("VEYRA_KOKORO_PYTHON", str(executable))
    yield recorded


# AC-4
def test_puck_uses_local_voice_at_09975(modules: tuple[Any, Any], local_voice: Path) -> None:
    _, media = modules
    result = media.process(claim("narration"), threading.Event())
    voice, rate = json.loads(local_voice.read_text())
    assert voice == "am_puck" and float(rate) == pytest.approx(0.9975)
    audio = base64.b64decode(result["audio"], validate=True)
    assert audio.startswith(b"fLaC")
    decoded = subprocess.run(["ffmpeg", "-v", "error", "-i", "pipe:0", "-f", "s16le", "pipe:1"], input=audio, capture_output=True, check=True, timeout=30).stdout
    assert len(decoded) == 48000


# AC-5
@pytest.mark.parametrize("rights", ["", "   ", None])
def test_rejects_unapproved_supplied_footage(modules: tuple[Any, Any], rights: object) -> None:
    _, media = modules
    job = claim(style="Documentary")
    job["payload"]["asset"] = {"inputId": INPUT, "mime": "video/mp4", "bytes": 10, "rights": rights}
    with pytest.raises(media.MediaError) as failure:
        media.process(job, threading.Event())
    assert failure.value.code == "rights"


# AC-6
def test_approved_shape_template_draws_labeled_illustration(modules: tuple[Any, Any], tmp_path: Path) -> None:
    _, media = modules
    frame = media.illustration(claim()["payload"])
    assert isinstance(frame, Image.Image)
    assert frame.info["label"] == "Illustration"
    assert frame.info["template"] == "simple-card-v1"
    # Label is visibly painted, not just metadata.
    assert len(frame.crop((40, 40, 680, 110)).getcolors(100000) or []) > 1
    result = media.process(claim(), threading.Event())
    assert len(decode_frames(base64.b64decode(result["clip"]), tmp_path)) == 30
    bad = claim()["payload"]
    bad["label"] = "Actual footage"
    with pytest.raises(media.MediaError):
        media.illustration(bad)


# AC-7
def test_documentary_five_approved_moving_clips(modules: tuple[Any, Any], tmp_path: Path) -> None:
    _, media = modules
    source = tmp_path / "synthetic-action.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=180x320:rate=30:duration=1", "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(source)], check=True, timeout=30)
    data = source.read_bytes()
    for beat in BEATS:
        job = claim(style="Documentary")
        job["scene"] = beat
        job["payload"]["asset"] = {"inputId": INPUT, "mime": "video/mp4", "bytes": len(data), "rights": "Original synthetic test fixture, approved for this scene"}
        job["inputs"] = [{"source": "media", "id": INPUT, "mime": "video/mp4", "bytes": len(data), "base64": base64.b64encode(data).decode()}]
        result = media.process(job, threading.Event())
        frames = decode_frames(base64.b64decode(result["clip"], validate=True), tmp_path)
        assert len(frames) == 30
        assert frames[0] != frames[-1]


# AC-8
def test_unsupported_documentary_returns_needs_media(modules: tuple[Any, Any]) -> None:
    studio, _ = modules
    api = Api(claim(style="Documentary"))
    with serve(api) as server:
        assert studio.Worker(api_url=server.url).run_once(threading.Event()) == "needs-media"
    assert api.calls[-1][1]["error"] == "needs-media"
    assert "result" not in api.calls[-1][1]
    assert api.job is not None and api.job["payload"]["style"] == "Documentary"
    assert not api.errors


# AC-9
def test_cover_is_1080_by_1920_png(modules: tuple[Any, Any]) -> None:
    _, media = modules
    cover = media.cover({"title": "Synthetic space saving", "subtitle": "An illustrated example", "style": "Color"})
    with Image.open(io.BytesIO(cover)) as image:
        image.load()
        assert image.format == "PNG" and image.size == (1080, 1920)
    with pytest.raises(media.MediaError):
        media.cover({"title": "x" * 4001, "subtitle": "", "style": "Color"})


# AC-10
@pytest.mark.parametrize("lost_lease", [False, True])
def test_cancelled_job_never_submits_success(modules: tuple[Any, Any], monkeypatch: pytest.MonkeyPatch, lost_lease: bool) -> None:
    studio, media = modules
    stop = threading.Event()
    now = [0.0]
    def process(job: object, cancel: threading.Event) -> dict[str, str]:
        if lost_lease:
            now[0] = 10.0
            assert cancel.wait(5)
        else:
            stop.set()
        return {"clip": base64.b64encode(b"\0\0\0\x18ftypmp42late").decode()}
    monkeypatch.setattr(media, "process", process)
    api = Api(claim())
    api.cancel = lost_lease
    with serve(api) as server:
        assert studio.Worker(api_url=server.url, clock=lambda: now[0]).run_once(stop) == "cancelled"
    assert not any(path.endswith("/finish") for path, _ in api.calls)
    assert not api.errors


# AC-11
def test_version_one_finish_accepted_by_strict_api(modules: tuple[Any, Any], tmp_path: Path) -> None:
    studio, _ = modules
    api = Api(claim(style="Color"))
    with serve(api) as server:
        assert studio.Worker(api_url=server.url).run_once(threading.Event()) == "ready"
    finish = api.calls[-1][1]
    assert finish["version"] == 1 and finish["inputDigest"] == DIGEST
    assert len(decode_frames(base64.b64decode(finish["result"]["clip"]), tmp_path)) == 30
    assert not api.errors


# US-007 AC-7: the API bounds the poster text; the worker accepts that bound and no more.
def test_cover_accepts_the_api_bounded_subtitle(modules: tuple[Any, Any]) -> None:
    _, media = modules
    script = (
        "Synthetic compression keeps one image intact while the second one drops most of the detail. "
        "In this synthetic example the same picture shrinks from one thousand kilobytes to six hundred kilobytes. "
        "Compare quality before choosing a format for your own project."
    )
    assert len(script) > 240
    # The API pins the poster text to the opening of the shared short copy.
    subtitle = script[: script.rfind(" ", 0, 240)]
    assert 0 < len(subtitle) <= 240 and script.startswith(subtitle)
    cover = media.cover({"title": "Synthetic compression", "subtitle": subtitle, "style": "Simple"})
    with Image.open(io.BytesIO(cover)) as image:
        image.load()
        assert image.format == "PNG" and image.size == (1080, 1920)
    with pytest.raises(media.MediaError):
        media.cover({"title": "Synthetic compression", "subtitle": "x" * 241, "style": "Simple"})


def test_short_insert_resolves_to_card_without_stretching_documentary(
    modules: tuple[Any, Any], tmp_path: Path,
) -> None:
    _, media = modules
    source = tmp_path / "insert.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                    "color=blue:size=180x320:rate=24", "-frames:v", "49", "-an",
                    "-c:v", "libx264", str(source)], check=True, timeout=30)
    data = source.read_bytes()
    job = claim()
    job["payload"]["scene"]["seconds"] = 4
    job["payload"]["asset"] = {"inputId": INPUT, "mime": "video/mp4", "bytes": len(data), "rights": "Synthetic"}
    job["inputs"] = [{"source": "media", "id": INPUT, "mime": "video/mp4", "bytes": len(data),
                      "base64": base64.b64encode(data).decode()}]
    result = media.process(job, threading.Event())
    frames = decode_frames(base64.b64decode(result["clip"]), tmp_path)
    assert len(frames) == 120
    assert frames[0][2] > 230 and frames[-1][0] > 140
    job["payload"]["style"] = "Documentary"
    with pytest.raises(media.MediaError):
        media.process(job, threading.Event())
