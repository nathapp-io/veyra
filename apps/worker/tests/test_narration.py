"""Behaviour of the optional local narration worker entry point."""

from __future__ import annotations

import base64
import http.server
import io
import json
import os
import runpy
import socket
import threading
import urllib.parse
import urllib.request
from collections.abc import Callable, Iterator
from contextlib import contextmanager, redirect_stderr, redirect_stdout
from dataclasses import dataclass, field
from typing import cast
from unittest.mock import patch

import pytest

TAKE = "33333333-3333-4333-8333-333333333333"
LEASE = "44444444-4444-4444-8444-444444444444"
REVISION = "22222222-2222-4222-8222-222222222222"
PROMPT_ID = "55555555-5555-4555-8555-555555555555"
LINE = "Try this."
SEED = 42

CLAIM: dict[str, object] = {
    "version": 1,
    "id": TAKE,
    "lease": LEASE,
    "line": LINE,
    "voice": "River",
    "seed": SEED,
}
TAKE_PUBLIC: dict[str, object] = {
    "id": TAKE,
    "revisionId": REVISION,
    "beat": "Hook",
    "voice": "River",
    "seed": SEED,
    "state": "ready",
}
VOICE_DESIGN = {
    "River": "Adult female speaking conversational English in a clear, warm midrange. Lively and matter-of-fact at first, then pleasantly surprised, as if sharing a discovery with a close friend.",
    "Cedar": "Adult male speaking conversational American English, warm lower midrange with a little texture. Relaxed, telling a friend what happened, slightly amused at the unexpected result.",
}

# The complete 54-byte synthetic FLAC fixture used by the API suite.
TINY_FLAC = base64.b64decode("ZkxhQ4AAACIAEAAQAAAAAAAAAfQA8AAAABAAAAAAAAAAAAAAAAAAAAAA//hgAAAPxwAAAHIe")
TINY_AUDIO = base64.b64encode(TINY_FLAC).decode("ascii")

BLOCK_SAMPLES = 16
SAMPLE_RATE = 8000


def _crc8(data: bytes) -> int:
    crc = 0
    for byte in data:
        crc ^= byte
        for _ in range(8):
            crc = ((crc << 1) ^ 0x07) & 0xFF if crc & 0x80 else (crc << 1) & 0xFF
    return crc


def _crc16(data: bytes) -> int:
    crc = 0
    for byte in data:
        crc ^= byte << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x8005) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    return crc


def _stream_info(total_samples: int = BLOCK_SAMPLES, bits_per_sample: int = 16) -> bytes:
    info = bytearray(34)
    info[0:2] = BLOCK_SAMPLES.to_bytes(2, "big")
    info[2:4] = BLOCK_SAMPLES.to_bytes(2, "big")
    packed = (
        (SAMPLE_RATE << 44) | ((bits_per_sample - 1) << 36) | total_samples
    )
    for index in range(8):
        info[10 + index] = (packed >> (56 - 8 * index)) & 0xFF
    return bytes(info)


def _metadata_block(block_type: int, payload: bytes, last: bool) -> bytes:
    header = bytearray(4)
    header[0] = (0x80 if last else 0x00) | block_type
    header[1:4] = len(payload).to_bytes(3, "big")
    return bytes(header) + payload


def _frame_header(frame_number: int = 0) -> bytes:
    return bytes([0xFF, 0xF8, 0x60, 0x00, frame_number, BLOCK_SAMPLES - 1])


def _checked_frame(header: bytes, subframe: bytes) -> bytes:
    body = header + bytes([_crc8(header)]) + subframe
    checksum = _crc16(body)
    return body + bytes([(checksum >> 8) & 0xFF, checksum & 0xFF])


def _audio_frame(frame_number: int = 0) -> bytes:
    return _checked_frame(_frame_header(frame_number), bytes([0x00, 0x00, 0x00]))


def _twelve_bit_alignment_flac(padding: int) -> bytes:
    metadata = _metadata_block(0, _stream_info(bits_per_sample=12), True)
    frame = _checked_frame(_frame_header(), bytes([0x00, 0x12, 0x30 | padding]))
    return b"fLaC" + metadata + frame


def _zero_min_block_flac() -> bytes:
    data = bytearray(TINY_FLAC)
    data[8:10] = (0).to_bytes(2, "big")
    return bytes(data)


def _frame_size_bounds_flac(min_frame_size: int, max_frame_size: int) -> bytes:
    """The tiny recording (one twelve-byte frame) with encoded frame-size bounds."""
    data = bytearray(TINY_FLAC)
    data[12:15] = min_frame_size.to_bytes(3, "big")
    data[15:18] = max_frame_size.to_bytes(3, "big")
    return bytes(data)

Reply = tuple[int, dict[str, str], bytes]
Responder = Callable[[str, str, bytes], Reply]


@dataclass(frozen=True)
class Request:
    method: str
    path: str
    body: bytes


class Server(http.server.ThreadingHTTPServer):
    """A loopback stand-in for one of the two local services."""

    daemon_threads = True

    def __init__(self, responder: Responder) -> None:
        super().__init__(("127.0.0.1", 0), Handler)
        self.responder = responder
        self.requests: list[Request] = []
        address = cast(tuple[str, int], self.server_address)
        self.url = f"http://127.0.0.1:{address[1]}"


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        self._handle()

    def do_POST(self) -> None:
        self._handle()

    def _handle(self) -> None:
        server = cast(Server, self.server)
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length) if length else b""
        server.requests.append(Request(self.command, self.path, raw))
        status, headers, payload = server.responder(self.command, self.path, raw)
        if status == 0:
            # A dropped connection: the request arrived but no reply exists.
            self.close_connection = True
            try:
                self.connection.shutdown(socket.SHUT_RDWR)
            except OSError:
                return
            return
        try:
            self.send_response(status)
            for name, value in headers.items():
                self.send_header(name, value)
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
        except (BrokenPipeError, ConnectionResetError):
            return

    def log_message(self, format: str, *args: object) -> None:
        return None


@contextmanager
def serve(responder: Responder) -> Iterator[Server]:
    server = Server(responder)
    thread = threading.Thread(
        target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True
    )
    thread.start()
    try:
        yield server
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


@contextmanager
def services(api: Responder, comfy: Responder) -> Iterator[tuple[Server, Server]]:
    with serve(api) as api_server, serve(comfy) as comfy_server:
        yield api_server, comfy_server


@dataclass
class FakeClock:
    now: float = 1000.0
    start: float = 1000.0
    sleeps: list[float] = field(default_factory=list)

    def monotonic(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.now += seconds


def api_envelope(data: object, status: int = 200) -> Reply:
    body = json.dumps({"ret": 0, "data": data}, separators=(",", ":")).encode()
    return status, {"Content-Type": "application/json"}, body


def raw_reply(status: int, payload: bytes, content_type: str = "text/plain") -> Reply:
    return status, {"Content-Type": content_type}, payload


def comfy_json(data: object, status: int = 200) -> Reply:
    payload = json.dumps(data, separators=(",", ":")).encode()
    return status, {"Content-Type": "application/json"}, payload


def redirect(location: str = "/followed") -> Reply:
    return 302, {"Location": location}, b""


def api_responder(claim_reply: Reply, finish_reply: Reply | None = None) -> Responder:
    def respond(method: str, path: str, body: bytes) -> Reply:
        if method == "POST" and path == "/narration-jobs/claim":
            return claim_reply
        if method == "POST" and path == f"/narration-jobs/{TAKE}/finish":
            if finish_reply is not None:
                return finish_reply
            payload = cast(dict[str, object], json.loads(body))
            state = "failed" if payload.get("audio") is None else "ready"
            return api_envelope({**TAKE_PUBLIC, "state": state})
        return raw_reply(404, b"missing")

    return respond


def success_entry(
    item: dict[str, object] | None = None,
    extra_outputs: dict[str, object] | None = None,
    audio: list[object] | None = None,
) -> dict[str, object]:
    chosen = item or {
        "filename": f"{TAKE}_00001_.flac",
        "subfolder": "veyra",
        "type": "output",
    }
    outputs: dict[str, object] = {"2": {"audio": audio if audio is not None else [chosen]}}
    if extra_outputs:
        outputs.update(extra_outputs)
    return {
        PROMPT_ID: {
            "outputs": outputs,
            "status": {"status_str": "success"},
        }
    }


def comfy_responder(
    *,
    prompt_reply: Reply | None = None,
    history_reply: Reply | None = None,
    history_replies: list[Reply] | None = None,
    view_reply: Reply | None = None,
) -> Responder:
    pending_history = list(history_replies) if history_replies is not None else None

    def respond(method: str, path: str, body: bytes) -> Reply:
        if method == "POST" and path == "/prompt":
            if prompt_reply is not None:
                return prompt_reply
            return comfy_json({"prompt_id": PROMPT_ID})
        if method == "GET" and path == f"/history/{PROMPT_ID}":
            if pending_history is not None:
                if len(pending_history) > 1:
                    return pending_history.pop(0)
                return pending_history[0]
            if history_reply is not None:
                return history_reply
            return comfy_json(success_entry())
        if method == "GET" and path.startswith("/view?"):
            if view_reply is not None:
                return view_reply
            return 200, {"Content-Type": "audio/flac"}, TINY_FLAC
        return raw_reply(404, b"missing")

    return respond


def run_narration(
    api: Server, comfy: Server, clock: FakeClock | None = None
) -> tuple[int, str, str]:
    namespace = runpy.run_module("veyra_worker.narration", run_name="veyra_worker_narration_cli")
    namespace["_API_URL"] = api.url
    namespace["_COMFY_URL"] = comfy.url
    if clock is not None:
        namespace["_monotonic"] = clock.monotonic
        namespace["_sleep"] = clock.sleep
    main = cast(Callable[[], int], namespace["main"])
    stdout, stderr = io.StringIO(), io.StringIO()
    with redirect_stdout(stdout), redirect_stderr(stderr):
        code = main()
    return code, stdout.getvalue(), stderr.getvalue()


def body_json(request: Request) -> dict[str, object]:
    value = json.loads(request.body)
    assert isinstance(value, dict)
    return cast(dict[str, object], value)


def test_entry_point_claim_is_one_direct_post_with_proxy_environment() -> None:
    """AC-1: the module entry point posts {} once directly to the claim route."""
    with (
        services(api_responder(api_envelope(None)), comfy_responder()) as (api, comfy),
        patch.dict(
            os.environ,
            {
                "HTTP_PROXY": "http://proxy.invalid:8888",
                "http_proxy": "http://proxy.invalid:8888",
                "HTTPS_PROXY": "http://proxy.invalid:8888",
                "ALL_PROXY": "http://proxy.invalid:8888",
            },
            clear=False,
        ),
    ):
        os.environ.pop("NO_PROXY", None)
        os.environ.pop("no_proxy", None)
        code, out, err = run_narration(api, comfy)
    assert (code, out, err) == (0, "idle\n", "")
    assert [(request.method, request.path) for request in api.requests] == [
        ("POST", "/narration-jobs/claim")
    ]
    assert api.requests[0].body == b"{}"
    assert comfy.requests == []


def test_importing_narration_makes_no_network_requests() -> None:
    """AC-2: importing the module initiates no network requests."""
    with patch.object(
        urllib.request, "build_opener", side_effect=AssertionError("network on import")
    ):
        namespace = runpy.run_module("veyra_worker.narration", run_name="narration_import_probe")
    assert callable(namespace["main"])


def test_null_claim_is_idle() -> None:
    """AC-3: a null claim terminates with the idle result and exit 0."""
    with services(api_responder(api_envelope(None)), comfy_responder()) as (api, comfy):
        code, out, err = run_narration(api, comfy)
    assert (code, out, err) == (0, "idle\n", "")
    assert [(request.method, request.path) for request in api.requests] == [
        ("POST", "/narration-jobs/claim")
    ]
    assert comfy.requests == []


@pytest.mark.parametrize(
    "bad_claim",
    [
        {**CLAIM, "version": 2},
        {**CLAIM, "version": True},
        {**CLAIM, "version": 1.0},
        {key: value for key, value in CLAIM.items() if key != "lease"},
        {**CLAIM, "extra": True},
        {**CLAIM, "id": "not-a-uuid"},
        {**CLAIM, "id": "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA"},
        {**CLAIM, "lease": "not-a-lease"},
        {**CLAIM, "lease": "BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB"},
        *[{**CLAIM, "speed": speed} for speed in (74, 126, 80.1, True, "80", None)],
        {**CLAIM, "voice": "Echo"},
        {**CLAIM, "seed": -1},
        {**CLAIM, "seed": 2147483648},
        {**CLAIM, "seed": 42.0},
        {**CLAIM, "seed": True},
        {**CLAIM, "seed": "42"},
        {**CLAIM, "line": 7},
        {**CLAIM, "line": "   "},
        [],
        "claim",
    ],
)
def test_malformed_or_unsupported_claims_make_no_comfyui_request(bad_claim: object) -> None:
    """AC-4: malformed or unsupported claims produce no ComfyUI request."""
    with services(api_responder(api_envelope(bad_claim)), comfy_responder()) as (api, comfy):
        code, out, err = run_narration(api, comfy)
    assert (code, out, err) == (1, "", "narration failed\n")
    assert comfy.requests == []
    assert [request.path for request in api.requests] == ["/narration-jobs/claim"]


@pytest.mark.parametrize("voice", ["River", "Cedar"])
def test_valid_claim_posts_exact_two_node_graph_for_either_preset(voice: str) -> None:
    """AC-5: a valid claim posts the exact two-node graph for either preset."""
    claim = {**CLAIM, "voice": voice}
    take = {**TAKE_PUBLIC, "voice": voice}
    with services(
        api_responder(api_envelope(claim), api_envelope(take)),
        comfy_responder(),
    ) as (api, comfy):
        code, out, err = run_narration(api, comfy)
    assert (code, out, err) == (0, "ready\n", "")
    assert len(comfy.requests) >= 1
    assert (comfy.requests[0].method, comfy.requests[0].path) == ("POST", "/prompt")
    expected_graph = {
        "prompt": {
            "1": {
                "class_type": "VoxCPM_TTS",
                "inputs": {
                    "model_name": "VoxCPM2",
                    "lora_name": "None",
                    "text": LINE,
                    "voice_design": VOICE_DESIGN[voice],
                    "cfg": 2,
                    "steps": 10,
                    "normalize_text": False,
                    "seed": SEED,
                    "force_offload": False,
                    "device": "mps",
                    "dtype": "auto",
                },
            },
            "2": {
                "class_type": "SaveAudio",
                "inputs": {
                    "audio": ["1", 0],
                    "filename_prefix": f"veyra/{TAKE}",
                },
            },
        }
    }
    assert body_json(comfy.requests[0]) == expected_graph


def test_a3_uses_fixed_local_reference_and_claim_seed() -> None:
    claim = {**CLAIM, "voice": "A3", "seed": 187}
    take = {**TAKE_PUBLIC, "voice": "A3", "seed": 187}
    with services(
        api_responder(api_envelope(claim), api_envelope(take)),
        comfy_responder(),
    ) as (api, comfy):
        assert run_narration(api, comfy) == (0, "ready\n", "")
    assert body_json(comfy.requests[0]) == {
        "prompt": {
            "1": {
                "class_type": "VoxCPM_TTS",
                "inputs": {
                    "model_name": "VoxCPM2", "lora_name": "None", "text": LINE,
                    "voice_design": (
                        "A woman chatting with a mate, slightly amused, loose and spontaneous, "
                        "talking quietly right into a studio microphone, dry clean unaccompanied speech."
                    ),
                    "voice_config": ["4", 0], "cfg": 1.4, "steps": 10,
                    "normalize_text": False, "seed": 187, "force_offload": False,
                    "device": "mps", "dtype": "auto",
                },
            },
            "2": {
                "class_type": "SaveAudio",
                "inputs": {"audio": ["1", 0], "filename_prefix": f"veyra/{TAKE}"},
            },
            "3": {"class_type": "LoadAudio", "inputs": {"audio": "cc005-river.flac"}},
            "4": {
                "class_type": "VoxCPM_VoiceCloning",
                "inputs": {"reference_audio": ["3", 0], "trim_silence": False},
            },
        }
    }


def test_repeated_pending_history_polls_do_not_resubmit_prompt() -> None:
    """AC-6: pending history polls never cause a second prompt submission."""
    clock = FakeClock()
    history = [
        comfy_json({}),
        comfy_json({PROMPT_ID: {"status": {"status_str": "pending"}}}),
        comfy_json(success_entry()),
    ]
    with services(
        api_responder(api_envelope(CLAIM)),
        comfy_responder(history_replies=history),
    ) as (api, comfy):
        code, out, err = run_narration(api, comfy, clock)
    assert (code, out, err) == (0, "ready\n", "")
    prompt_posts = [
        request for request in comfy.requests if request.path == "/prompt"
    ]
    history_polls = [
        request
        for request in comfy.requests
        if request.path == f"/history/{PROMPT_ID}"
    ]
    assert len(prompt_posts) == 1
    assert len(history_polls) == 3
    assert clock.sleeps == [2.0, 2.0]


def test_success_history_requests_only_matching_encoded_output_via_view() -> None:
    """AC-7: success requests only outputs['2'].audio[0] with encoded query fields."""
    chosen: dict[str, object] = {
        "filename": "J_00001_ copy.flac",
        "subfolder": "veyra",
        "type": "output",
    }
    history = success_entry(
        audio=[
            chosen,
            {"filename": "second.flac", "subfolder": "veyra", "type": "output"},
        ],
        extra_outputs={
            "1": {
                "audio": [
                    {"filename": "decoy.flac", "subfolder": "veyra", "type": "output"}
                ]
            },
            "3": {"text": ["ignored"]},
        },
    )
    with services(
        api_responder(api_envelope(CLAIM)),
        comfy_responder(history_reply=comfy_json(history)),
    ) as (api, comfy):
        code, out, err = run_narration(api, comfy)
    assert (code, out, err) == (0, "ready\n", "")
    views = [request for request in comfy.requests if request.path.startswith("/view")]
    assert len(views) == 1
    parsed = urllib.parse.urlsplit(views[0].path)
    assert parsed.path == "/view"
    assert " " not in parsed.query
    assert urllib.parse.parse_qs(parsed.query, strict_parsing=True) == {
        "filename": ["J_00001_ copy.flac"],
        "subfolder": ["veyra"],
        "type": ["output"],
    }
    assert len(comfy.requests) == 3


@pytest.mark.parametrize(
    ("filename", "subfolder"),
    [
        ("/etc/passwd", "veyra"),
        ("../secret.flac", "veyra"),
        ("..", "veyra"),
        ("a/b.flac", "veyra"),
        ("C:\\secret.flac", "veyra"),
        ("safe.flac", "/veyra"),
        ("safe.flac", "../outside"),
        ("safe.flac", "other"),
        ("safe.flac", "veyra/../other"),
        ("safe.flac", "veyra/./other"),
        ("safe.flac", "veyra\\..\\other"),
        ("safe.flac", "veyra/"),
        ("safe.flac", ""),
        ("safe.flac", "veyra_evil"),
    ],
)
def test_unsafe_output_paths_never_call_view(filename: str, subfolder: str) -> None:
    """AC-8: unsafe output paths prevent any /view call."""
    item: dict[str, object] = {
        "filename": filename,
        "subfolder": subfolder,
        "type": "output",
    }
    with services(
        api_responder(api_envelope(CLAIM)),
        comfy_responder(history_reply=comfy_json(success_entry(item=item))),
    ) as (api, comfy):
        code, out, err = run_narration(api, comfy)
    assert (code, out, err) == (1, "", "narration failed\n")
    assert not any(request.path.startswith("/view") for request in comfy.requests)
    finish = api.requests[-1]
    assert finish.path == f"/narration-jobs/{TAKE}/finish"
    assert body_json(finish) == {"lease": LEASE, "audio": None}


@pytest.mark.parametrize("target", ["claim", "prompt", "history", "view", "finish"])
def test_no_http_redirect_is_followed_on_either_loopback_service(target: str) -> None:
    """AC-9: neither loopback service redirect is followed."""
    claim_reply = redirect() if target == "claim" else api_envelope(CLAIM)
    finish_reply = redirect() if target == "finish" else None
    prompt_reply = redirect() if target == "prompt" else None
    history_reply = redirect() if target == "history" else None
    view_reply = redirect() if target == "view" else None
    with services(
        api_responder(claim_reply, finish_reply),
        comfy_responder(
            prompt_reply=prompt_reply,
            history_reply=history_reply,
            view_reply=view_reply,
        ),
    ) as (api, comfy):
        code, out, err = run_narration(api, comfy)
    assert (code, out, err) == (1, "", "narration failed\n")
    assert all(request.path != "/followed" for request in api.requests)
    assert all(request.path != "/followed" for request in comfy.requests)
    if target == "claim":
        assert len(api.requests) == 1
        assert comfy.requests == []
    elif target == "finish":
        assert [request.path for request in api.requests] == [
            "/narration-jobs/claim",
            f"/narration-jobs/{TAKE}/finish",
        ]
    else:
        assert [request.path for request in api.requests] == [
            "/narration-jobs/claim",
            f"/narration-jobs/{TAKE}/finish",
        ]
        assert len(comfy.requests) == (1 if target == "prompt" else 2 if target == "history" else 3)


def test_successful_run_submits_one_finish_with_lease_and_audio_base64() -> None:
    """AC-10: success submits one finish with the original lease and FLAC base64."""
    with services(
        api_responder(api_envelope(CLAIM)),
        comfy_responder(),
    ) as (api, comfy):
        code, out, err = run_narration(api, comfy)
    assert (code, out, err) == (0, "ready\n", "")
    assert [(request.method, request.path) for request in api.requests] == [
        ("POST", "/narration-jobs/claim"),
        ("POST", f"/narration-jobs/{TAKE}/finish"),
    ]
    assert body_json(api.requests[1]) == {"lease": LEASE, "audio": TINY_AUDIO}


def test_confirmed_ready_finish_response_yields_ready_cli_result() -> None:
    """AC-11: a confirmed ready finish response yields the ready CLI result."""
    with services(
        api_responder(api_envelope(CLAIM), api_envelope(TAKE_PUBLIC)),
        comfy_responder(),
    ) as (api, comfy):
        code, out, err = run_narration(api, comfy)
    assert (code, out, err) == (0, "ready\n", "")


def history_for(item: dict[str, object]) -> dict[str, object]:
    return success_entry(item=item)


@pytest.mark.parametrize(
    "failure",
    [
        "unsafe-output",
        "wrong-type",
        "malformed-audio",
        "empty-audio",
        "truncated-flac",
        "truncated-frame",
        "bad-frame-checksum",
        "nonzero-alignment",
        "zero-min-block",
        "reversed-frame-size-bounds",
        "frame-below-min-frame-size",
        "frame-above-max-frame-size",
        "oversized-view",
        "oversized-history",
        "malformed-history",
        "error-status",
        "bad-prompt-id",
        "view-404",
        "prompt-500",
    ],
)
def test_generation_errors_report_null_finish(failure: str) -> None:
    """AC-12: generation errors report a null finish."""
    comfy_kwargs: dict[str, object] = {}
    if failure == "unsafe-output":
        comfy_kwargs["history_reply"] = comfy_json(
            history_for({"filename": "take.flac", "subfolder": "../outside", "type": "output"})
        )
    elif failure == "wrong-type":
        comfy_kwargs["history_reply"] = comfy_json(
            history_for({"filename": "take.flac", "subfolder": "veyra", "type": "temp"})
        )
    elif failure == "malformed-audio":
        comfy_kwargs["view_reply"] = raw_reply(200, b"RIFF not a flac", "audio/flac")
    elif failure == "empty-audio":
        comfy_kwargs["view_reply"] = raw_reply(200, b"", "audio/flac")
    elif failure == "truncated-flac":
        comfy_kwargs["view_reply"] = raw_reply(200, TINY_FLAC[:20], "audio/flac")
    elif failure == "truncated-frame":
        comfy_kwargs["view_reply"] = raw_reply(200, TINY_FLAC[:-1], "audio/flac")
    elif failure == "bad-frame-checksum":
        bad = TINY_FLAC[:-1] + bytes([TINY_FLAC[-1] ^ 0x01])
        comfy_kwargs["view_reply"] = raw_reply(200, bad, "audio/flac")
    elif failure == "nonzero-alignment":
        comfy_kwargs["view_reply"] = raw_reply(
            200, _twelve_bit_alignment_flac(0x0F), "audio/flac"
        )
    elif failure == "zero-min-block":
        comfy_kwargs["view_reply"] = raw_reply(200, _zero_min_block_flac(), "audio/flac")
    elif failure == "reversed-frame-size-bounds":
        comfy_kwargs["view_reply"] = raw_reply(
            200, _frame_size_bounds_flac(13, 11), "audio/flac"
        )
    elif failure == "frame-below-min-frame-size":
        comfy_kwargs["view_reply"] = raw_reply(
            200, _frame_size_bounds_flac(13, 0), "audio/flac"
        )
    elif failure == "frame-above-max-frame-size":
        comfy_kwargs["view_reply"] = raw_reply(
            200, _frame_size_bounds_flac(0, 11), "audio/flac"
        )
    elif failure == "oversized-view":
        comfy_kwargs["view_reply"] = raw_reply(
            200, b"fLaC" + b"\0" * (4 * 1024 * 1024 - 3), "audio/flac"
        )
    elif failure == "oversized-history":
        comfy_kwargs["history_reply"] = raw_reply(
            200, b"{}" + b" " * (1024 * 1024 - 1), "application/json"
        )
    elif failure == "malformed-history":
        comfy_kwargs["history_reply"] = raw_reply(200, b"not json", "application/json")
    elif failure == "error-status":
        comfy_kwargs["history_reply"] = comfy_json(
            {PROMPT_ID: {"outputs": {}, "status": {"status_str": "error"}}}
        )
    elif failure == "bad-prompt-id":
        comfy_kwargs["prompt_reply"] = comfy_json({"prompt_id": "not-a-uuid"})
    elif failure == "view-404":
        comfy_kwargs["view_reply"] = raw_reply(404, b"missing")
    elif failure == "prompt-500":
        comfy_kwargs["prompt_reply"] = raw_reply(500, b"server error")
    responder = comfy_responder(
        prompt_reply=cast(Reply | None, comfy_kwargs.get("prompt_reply")),
        history_reply=cast(Reply | None, comfy_kwargs.get("history_reply")),
        view_reply=cast(Reply | None, comfy_kwargs.get("view_reply")),
    )
    with services(api_responder(api_envelope(CLAIM)), responder) as (api, comfy):
        code, out, err = run_narration(api, comfy)
    assert (code, out, err) == (1, "", "narration failed\n")
    finishes = [
        request
        for request in api.requests
        if request.path == f"/narration-jobs/{TAKE}/finish"
    ]
    assert len(finishes) == 1
    assert body_json(finishes[0]) == {"lease": LEASE, "audio": None}
    if failure in {"unsafe-output", "wrong-type"}:
        assert not any(request.path.startswith("/view") for request in comfy.requests)


def test_exhausted_generation_budget_reports_null_finish() -> None:
    """AC-13: exhausting the monotonic generation budget reports a null finish."""
    clock = FakeClock()
    with services(
        api_responder(api_envelope(CLAIM)),
        comfy_responder(history_reply=comfy_json({})),
    ) as (api, comfy):
        code, out, err = run_narration(api, comfy, clock)
    assert (code, out, err) == (1, "", "narration failed\n")
    finishes = [
        request
        for request in api.requests
        if request.path == f"/narration-jobs/{TAKE}/finish"
    ]
    assert len(finishes) == 1
    assert body_json(finishes[0]) == {"lease": LEASE, "audio": None}
    assert clock.now - clock.start == 900.0
    assert clock.sleeps == [2.0] * 450
    history_polls = [
        request for request in comfy.requests if request.path == f"/history/{PROMPT_ID}"
    ]
    assert len(history_polls) == 450
    assert sum(1 for request in comfy.requests if request.path == "/prompt") == 1


def test_view_crossing_generation_deadline_reports_null_finish() -> None:
    """AC-13: a /view whose answer arrives after the budget reports a null finish."""
    clock = FakeClock()
    base = comfy_responder()

    def responder(method: str, path: str, body: bytes) -> Reply:
        reply = base(method, path, body)
        if method == "GET" and path.startswith("/view?"):
            # The recording arrives, but only once the monotonic generation
            # budget has been spent.
            clock.now = clock.start + 900.0
        return reply

    with services(api_responder(api_envelope(CLAIM)), responder) as (api, comfy):
        code, out, err = run_narration(api, comfy, clock)
    assert (code, out, err) == (1, "", "narration failed\n")
    finishes = [
        request
        for request in api.requests
        if request.path == f"/narration-jobs/{TAKE}/finish"
    ]
    assert len(finishes) == 1
    assert body_json(finishes[0]) == {"lease": LEASE, "audio": None}
    assert len([request for request in comfy.requests if request.path.startswith("/view")]) == 1


def test_complete_zero_alignment_recording_is_accepted() -> None:
    """AC-12: the valid alignment twin is a complete recording the worker submits."""
    aligned = _twelve_bit_alignment_flac(0x00)
    with services(
        api_responder(api_envelope(CLAIM)),
        comfy_responder(view_reply=raw_reply(200, aligned, "audio/flac")),
    ) as (api, comfy):
        code, out, err = run_narration(api, comfy)
    assert (code, out, err) == (0, "ready\n", "")
    finishes = [
        request
        for request in api.requests
        if request.path == f"/narration-jobs/{TAKE}/finish"
    ]
    assert body_json(finishes[0]) == {
        "lease": LEASE,
        "audio": base64.b64encode(aligned).decode("ascii"),
    }


def test_frame_size_bounds_admitting_the_frame_are_accepted() -> None:
    """AC-12: nonzero frame-size bounds holding the twelve-byte frame are valid."""
    bounded = _frame_size_bounds_flac(12, 12)
    with services(
        api_responder(api_envelope(CLAIM)),
        comfy_responder(view_reply=raw_reply(200, bounded, "audio/flac")),
    ) as (api, comfy):
        code, out, err = run_narration(api, comfy)
    assert (code, out, err) == (0, "ready\n", "")
    finishes = [
        request
        for request in api.requests
        if request.path == f"/narration-jobs/{TAKE}/finish"
    ]
    assert body_json(finishes[0]) == {
        "lease": LEASE,
        "audio": base64.b64encode(bounded).decode("ascii"),
    }


@pytest.mark.parametrize("mode", ["lost-response", "invalid-envelope"])
def test_lost_finish_response_never_triggers_second_finish(mode: str) -> None:
    """AC-14: an unknown finish outcome never retries the finish request."""
    finish_reply = (
        (0, {}, b"")
        if mode == "lost-response"
        else raw_reply(200, b'{"ret":0,"data":null,"extra":true}', "application/json")
    )
    with services(
        api_responder(api_envelope(CLAIM), finish_reply),
        comfy_responder(),
    ) as (api, comfy):
        code, out, err = run_narration(api, comfy)
    assert (code, out, err) == (1, "", "narration failed\n")
    finishes = [
        request
        for request in api.requests
        if request.path == f"/narration-jobs/{TAKE}/finish"
    ]
    assert len(finishes) == 1
    assert body_json(finishes[0])["audio"] == TINY_AUDIO


@pytest.mark.parametrize("scenario", ["claim-503", "history-error", "finish-503"])
def test_failure_is_sanitized_despite_private_upstream_diagnostics(scenario: str) -> None:
    """AC-15: failures print only 'narration failed' despite upstream diagnostics."""
    marker = "PRIVATE-UPSTREAM-DIAGNOSTIC-MARKER-7f3a"
    if scenario == "claim-503":
        claim_reply = raw_reply(503, marker.encode())
        finish_reply = None
        history_reply = None
    elif scenario == "history-error":
        claim_reply = api_envelope(CLAIM)
        finish_reply = None
        history_reply = comfy_json(
            {
                PROMPT_ID: {
                    "outputs": {},
                    "status": {
                        "status_str": "error",
                        "messages": [["execution_error", {"exception_message": marker}]],
                    },
                }
            }
        )
    else:
        claim_reply = api_envelope(CLAIM)
        finish_reply = raw_reply(503, marker.encode())
        history_reply = None
    with services(
        api_responder(claim_reply, finish_reply),
        comfy_responder(history_reply=history_reply),
    ) as (api, comfy):
        code, out, err = run_narration(api, comfy)
    assert (code, out, err) == (1, "", "narration failed\n")
    assert marker not in out
    assert marker not in err


@pytest.mark.parametrize("voice,reference", [("C3", "cc005-cedar.flac"), ("D", None)])
def test_continuous_vox_recipes(voice: str, reference: str | None) -> None:
    claim = {**CLAIM, "voice": voice}
    take = {**TAKE_PUBLIC, "voice": voice, "beat": "Continuous"}
    with services(
        api_responder(api_envelope(claim), api_envelope(take)), comfy_responder(),
    ) as (api, comfy):
        assert run_narration(api, comfy) == (0, "ready\n", "")
    graph = body_json(comfy.requests[0])["prompt"]
    assert isinstance(graph, dict)
    inputs = graph["1"]["inputs"]
    assert inputs["cfg"] == 1.4 and inputs["text"] == LINE
    if reference:
        assert inputs["voice_design"].startswith("A man ")
        assert graph["3"]["inputs"]["audio"] == reference
        assert inputs["voice_config"] == ["4", 0]
    else:
        assert inputs["voice_design"].startswith("A woman ")
        assert set(graph) == {"1", "2"} and "voice_config" not in inputs


@pytest.mark.parametrize("voice,model,rate", [("Puck", "am_puck", 1.05), ("Heart", "af_heart", 1.03)])
def test_kokoro_uses_local_process_and_native_tempo(voice: str, model: str, rate: float) -> None:
    from veyra_worker import narration

    claim = narration._validate_claim({**CLAIM, "voice": voice, "speed": 80})
    with (
        patch("subprocess.run") as run,
        patch.object(narration, "_encode_audio", return_value=b"encoded") as encode,
        patch.object(narration, "_submit_prompt") as submit,
    ):
        run.return_value.stdout = b"pcm"
        narration._generate(claim)
    submit.assert_not_called()
    assert run.call_args.args[0][-2] == model
    assert float(run.call_args.args[0][-1]) == pytest.approx(rate * 0.8)
    assert run.call_args.kwargs["input"] == LINE.encode()
    assert encode.call_args.args[:3] == (b"pcm", True, 80)


def test_changed_tempo_reaches_encoder_and_finish() -> None:
    from veyra_worker import narration

    claim = narration._validate_claim({**CLAIM, "voice": "C3", "speed": 80})
    with (
        patch.object(narration, "_comfy_audio", return_value=b"source"),
        patch.object(narration, "_encode_audio", return_value=b"adjusted") as encode,
    ):
        assert base64.b64decode(narration._generate(claim)) == b"adjusted"
    assert encode.call_args.args[:3] == (b"source", False, 80)
    take = {**TAKE_PUBLIC, "voice": "C3", "speed": 80, "beat": "Continuous"}
    assert narration._validate_take(take, claim) == "ready"
    with pytest.raises(ValueError):
        narration._validate_take({**take, "speed": 100}, claim)
