"""Fail-closed boundaries and supervisor recovery beyond the AC happy paths."""
from __future__ import annotations

import base64
import http.client
import json
import subprocess
import threading
from pathlib import Path
from typing import Any

import pytest
from test_composition import serve
from test_studio_media import Api, claim

pytest_plugins = ("test_studio_media",)


def test_missing_documentary_material_precedes_tooling(modules: tuple[Any, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    _, media = modules
    monkeypatch.setattr(media.shutil, "which", lambda _: None)
    with pytest.raises(media.MediaError) as failure:
        media.process(claim(style="Documentary"), threading.Event())
    assert failure.value.code == "needs-media"


@pytest.mark.parametrize("field,value", [("version", True), ("jobId", "../private"), ("leaseId", "bad"), ("step", "shell"), ("scene", "Unknown"), ("inputDigest", "a" * 63), ("inputs", {}), ("payload", [])])
def test_bad_claim_fields_rejected(modules: tuple[Any, Any], field: str, value: object) -> None:
    _, media = modules
    job = claim()
    job[field] = value
    with pytest.raises(media.MediaError):
        media.validate_job(job)


@pytest.mark.parametrize("value", ["!!!!", "AB==", "YWJj\n", ""])
def test_base64_must_be_canonical(modules: tuple[Any, Any], value: str) -> None:
    _, media = modules
    with pytest.raises(media.MediaError):
        media.decoded(value, 10)


def test_decoded_limit_and_descriptor_mismatch(modules: tuple[Any, Any]) -> None:
    _, media = modules
    with pytest.raises(media.MediaError) as failure:
        media.decoded(base64.b64encode(b"123456").decode(), 4)
    assert failure.value.code == "limit"
    item = {"source": "media", "id": "55555555-5555-4555-8555-555555555555", "mime": "image/png", "bytes": 2, "base64": "YWJj"}
    for patch in ({}, {"bytes": 3, "source": "remote"}, {"bytes": 3, "mime": "text/plain"}):
        job = claim()
        job["inputs"] = [{**item, **patch}]
        with pytest.raises(media.MediaError):
            media.validate_job(job)
    job["inputs"] = [{**item, "bytes": 3}] * 2
    with pytest.raises(media.MediaError):
        media.validate_job(job)


@pytest.mark.parametrize("url", ["https://127.0.0.1:8080", "http://example.org", "http://user@127.0.0.1", "http://127.0.0.1/private", "http://127.0.0.1?secret=x"])
def test_api_target_must_be_plain_loopback(modules: tuple[Any, Any], url: str) -> None:
    studio, _ = modules
    with pytest.raises(ValueError):
        studio.Worker(api_url=url)


def test_heart_preserves_voice_and_omitted_speed(modules: tuple[Any, Any], local_voice: Path) -> None:
    _, media = modules
    job = claim("narration")
    job["payload"]["voice"] = "Heart"
    del job["payload"]["speed"]
    media.process(job, threading.Event())
    voice, rate = json.loads(local_voice.read_text())
    assert voice == "af_heart" and float(rate) == 1.03


@pytest.mark.parametrize("patch", [{"voice": "remote"}, {"speed": 74}, {"seed": -1}, {"line": ""}, {"extra": "shell"}])
def test_unapproved_voice_payloads_are_rejected(modules: tuple[Any, Any], patch: dict[str, Any]) -> None:
    _, media = modules
    job = claim("narration")
    job["payload"].update(patch)
    with pytest.raises(media.MediaError):
        media.process(job, threading.Event())


def test_capabilities_probe_local_model_and_tool_readiness(modules: tuple[Any, Any], tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _, media = modules
    for name in ("kokoro-v1.0.onnx", "voices-v1.0.bin"):
        (tmp_path / name).write_bytes(b"synthetic fixture")
    monkeypatch.setenv("VEYRA_KOKORO_DIR", str(tmp_path))
    monkeypatch.setattr(media.subprocess, "run", lambda *a, **kw: subprocess.CompletedProcess([], 0))
    assert media.capabilities() == {"voice": True, "graphics": True, "ffmpeg": True}
    monkeypatch.setattr(media.subprocess, "run", lambda *a, **kw: subprocess.CompletedProcess([], 1))
    assert not media.voice_ready()
    def missing(*args: object, **kwargs: object) -> None:
        raise OSError("private executable path")
    monkeypatch.setattr(media.subprocess, "run", missing)
    assert not media.voice_ready()
    monkeypatch.setattr(media.shutil, "which", lambda _: None)
    assert media.capabilities() == {"graphics": True}


def test_static_documentary_is_not_qualifying_motion(modules: tuple[Any, Any], tmp_path: Path) -> None:
    _, media = modules
    path = tmp_path / "static.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=red:size=180x320:rate=30:duration=1", "-c:v", "libx264", str(path)], check=True, timeout=30)
    data = path.read_bytes()
    job = claim(style="Documentary")
    asset_id = "55555555-5555-4555-8555-555555555555"
    job["inputs"] = [{"source": "media", "id": asset_id, "mime": "video/mp4", "bytes": len(data), "base64": base64.b64encode(data).decode()}]
    job["payload"]["asset"] = {"inputId": asset_id, "mime": "video/mp4", "bytes": len(data), "rights": "Approved synthetic fixture"}
    with pytest.raises(media.MediaError) as failure:
        media.process(job, threading.Event())
    assert failure.value.code == "needs-media"


@pytest.mark.parametrize("elapsed", [45.0, 50.0])
def test_expired_lease_discards_queued_result(modules: tuple[Any, Any], monkeypatch: pytest.MonkeyPatch, elapsed: float) -> None:
    studio, media = modules
    now = [0.0]
    def process(job: object, cancel: threading.Event) -> dict[str, str]:
        now[0] = elapsed
        return {"clip": "YWJj"}
    monkeypatch.setattr(media, "process", process)
    api = Api(claim())
    with serve(api) as server:
        assert studio.Worker(api_url=server.url, clock=lambda: now[0]).run_once(threading.Event()) == "cancelled"
    assert not any(path.endswith("/finish") for path, _ in api.calls)


def test_unknown_media_exception_is_sanitized_and_reported_once(modules: tuple[Any, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    studio, media = modules
    def process(job: object, cancel: threading.Event) -> None:
        raise RuntimeError("secret private input")
    monkeypatch.setattr(media, "process", process)
    api = Api(claim())
    with serve(api) as server:
        assert studio.Worker(api_url=server.url).run_once(threading.Event()) == "worker"
    assert api.calls[-1][1]["error"] == "worker"
    assert "secret" not in json.dumps(api.calls)
    assert sum(path.endswith("/finish") for path, _ in api.calls) == 1


def test_lost_finish_response_is_not_replayed(modules: tuple[Any, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    studio, media = modules
    monkeypatch.setattr(media, "process", lambda *args: {"clip": "YWJj"})
    finishes = []
    api = Api(claim())
    def respond(method: str, path: str, raw: bytes) -> Any:
        if path.endswith("/finish"):
            finishes.append(raw)
            return 0, {}, b""
        return api(method, path, raw)
    with serve(respond) as server, pytest.raises(http.client.RemoteDisconnected):
        studio.Worker(api_url=server.url).run_once(threading.Event())
    assert len(finishes) == 1


def test_polling_continues_until_stopped_and_throttles_heartbeat(modules: tuple[Any, Any]) -> None:
    studio, _ = modules
    stop = threading.Event()
    api = Api(None)
    def respond(method: str, path: str, raw: bytes) -> Any:
        result = api(method, path, raw)
        if sum(p.endswith("/claim") for p, _ in api.calls) == 2:
            stop.set()
        return result
    with serve(respond) as server:
        studio.Worker(api_url=server.url).run(stop)
    assert sum(p.endswith("/claim") for p, _ in api.calls) == 2
    assert sum(p.endswith("/heartbeat") for p, _ in api.calls) == 1
    assert not api.errors


def test_cancelled_media_does_not_start_tools(modules: tuple[Any, Any]) -> None:
    _, media = modules
    cancel = threading.Event()
    cancel.set()
    with pytest.raises(media.MediaError) as failure:
        media.process(claim(), cancel)
    assert failure.value.code == "worker"


@pytest.mark.parametrize("patch", [{"style": "remote"}, {"label": ""}, {"scene": {"seconds": 0, "line": "x", "caption": "x", "note": ""}}])
def test_invalid_illustration_payload_is_refused(modules: tuple[Any, Any], patch: dict[str, Any]) -> None:
    _, media = modules
    payload = claim()["payload"]
    payload.update(patch)
    with pytest.raises(media.MediaError):
        media.illustration(payload)


def test_installed_but_broken_ffmpeg_is_not_advertised(modules: tuple[Any, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    _, media = modules
    monkeypatch.setattr(media.shutil, "which", lambda _: "/nonexistent/synthetic-ffmpeg")
    assert media.capabilities() == {"graphics": True}


def test_numeric_ack_is_not_a_boolean_ack(modules: tuple[Any, Any]) -> None:
    studio, _ = modules
    with serve(lambda *args: (200, {"Content-Type": "application/json"}, b'{"ret":0,"data":{"accepted":1}}')) as server, pytest.raises(ValueError, match="heartbeat"):
        studio.Worker(api_url=server.url).run_once(threading.Event())


@pytest.mark.parametrize("field", ["scene", "style"])
def test_structured_values_are_not_valid_enums(modules: tuple[Any, Any], field: str) -> None:
    _, media = modules
    job = claim()
    if field == "scene":
        job["scene"] = []
    else:
        job["payload"]["style"] = []
    with pytest.raises(media.MediaError):
        media.process(job, threading.Event())


def test_text_and_cover_validation(modules: tuple[Any, Any]) -> None:
    _, media = modules
    for text in ("\x00private", "\ud800", "", 42):
        with pytest.raises(media.MediaError):
            media.text(text, 200)
    with pytest.raises(media.MediaError):
        media.cover({"title": "Example", "subtitle": "", "style": "Unknown"})
    with pytest.raises(media.MediaError):
        media.record([], set())
