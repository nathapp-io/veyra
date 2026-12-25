"""Behaviour of the local video composition worker entry point.

Every acceptance criterion drives the module entry with a loopback stub of the
API and controlled time. The renderer is replaced by a spy, so each test
observes the protocol work the module itself does: the claim, the ordered
inputs it imports, the frozen board and assets it hands the renderer, the
renewal of its lease, the terminal write and the cleanup of its temporary
files.
"""

from __future__ import annotations

import base64
import http.server
import importlib
import io
import json
import os
import queue
import re
import socket
import tempfile
import threading
import time
from collections.abc import Callable, Iterator, Sequence
from contextlib import ExitStack, contextmanager, redirect_stderr, redirect_stdout
from dataclasses import dataclass
from pathlib import Path
from typing import cast
from unittest.mock import patch

import pytest

from veyra_worker import renderer

TOPIC = "11111111-1111-4111-8111-111111111111"
REVISION = "22222222-2222-4222-8222-222222222222"
JOB = "33333333-3333-4333-8333-333333333333"
LEASE = "44444444-4444-4444-8444-444444444444"

VISUAL_IDS = (
    "a1a1a1a1-1111-4111-8111-111111111111",
    "b2b2b2b2-2222-4222-8222-222222222222",
    "c3c3c3c3-3333-4333-8333-333333333333",
    "d4d4d4d4-4444-4444-8444-444444444444",
    "e5e5e5e5-5555-4555-8555-555555555555",
)
WAV_ASSET = "f6f6f6f6-6666-4666-8666-666666666666"
TAKE_IDS = (
    "1a1a1a1a-1111-4111-a111-111111111111",
    "2b2b2b2b-2222-4222-b222-222222222222",
    "3c3c3c3c-3333-4333-8333-333333333333",
    "4d4d4d4d-4444-4444-8444-444444444444",
    "5e5e5e5e-5555-4555-8555-555555555555",
)
BEATS = ("Hook", "Setup", "Change", "Result", "Takeaway")

VISUAL_BYTES = {
    ident: f"visual-{index}".encode() for index, ident in enumerate(VISUAL_IDS, start=1)
}
WAV_BYTES = b"wav-soundtrack-bytes"
TAKE_BYTES = {
    ident: f"take-{index}".encode() for index, ident in enumerate(TAKE_IDS, start=1)
}

WAV_SOUNDTRACK: dict[str, object] = {"kind": "wav", "assetId": WAV_ASSET}
NARRATION_SOUNDTRACK: dict[str, object] = {
    "kind": "narration",
    "takeIds": list(TAKE_IDS),
}
SILENT_SOUNDTRACK: dict[str, object] = {"kind": "silent"}

MP4_BYTES = b"\x00\x00\x00\x18ftypmp42preview-video-bytes"
VTT_BYTES = b"WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nHook caption\n"

Reply = tuple[int, dict[str, str], bytes]
Responder = Callable[[str, str, bytes], Reply]


@dataclass(frozen=True)
class Request:
    method: str
    path: str
    body: bytes


class Server(http.server.ThreadingHTTPServer):
    """A loopback stand-in for the local API."""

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


@dataclass
class FakeClock:
    """The only monotonic clock the module sees when a test supplies it."""

    now: float = 1000.0
    start: float = 1000.0

    def monotonic(self) -> float:
        return self.now


def api_envelope(data: object, status: int = 200) -> Reply:
    body = json.dumps({"ret": 0, "data": data}, separators=(",", ":")).encode()
    return status, {"Content-Type": "application/json"}, body


def raw_reply(status: int, payload: bytes, content_type: str = "text/plain") -> Reply:
    return status, {"Content-Type": content_type}, payload


def redirect(location: str = "/followed") -> Reply:
    return 302, {"Location": location}, b""


def make_board(style: str = "Color") -> dict[str, object]:
    return {
        "style": style,
        "scenes": [
            {
                "seconds": 2,
                "line": f"{beat} line",
                "caption": f"{beat} caption",
                "note": f"{beat} note",
            }
            for beat in BEATS
        ],
    }


def _scenes() -> list[dict[str, object]]:
    return cast(list[dict[str, object]], make_board()["scenes"])


def _board_with(style: str = "Color", scenes: object = None) -> dict[str, object]:
    board = make_board(style)
    if scenes is not None:
        board["scenes"] = scenes
    return board


def bytes_of(descriptor: dict[str, object]) -> bytes:
    """The stored bytes one manifest descriptor names."""
    source = cast(str, descriptor["source"])
    mime = cast(str, descriptor["mime"])
    if source == "take":
        return TAKE_BYTES[cast(str, descriptor["id"])]
    if mime == "audio/wav":
        return WAV_BYTES
    return VISUAL_BYTES[cast(str, descriptor["id"])]


def _descriptors(
    visuals: Sequence[str | None], soundtrack: dict[str, object]
) -> list[dict[str, object]]:
    """The ordered descriptors of one manifest, in first-use order."""
    descriptors: list[dict[str, object]] = []
    seen: set[tuple[str, str]] = set()
    for ident in visuals:
        if ident is None or ("media", ident) in seen:
            continue
        seen.add(("media", ident))
        descriptors.append(
            {
                "source": "media",
                "id": ident,
                "mime": "image/png",
                "bytes": len(VISUAL_BYTES[ident]),
            }
        )
    kind = soundtrack["kind"]
    if kind == "wav":
        asset = cast(str, soundtrack["assetId"])
        if ("media", asset) not in seen:
            seen.add(("media", asset))
            descriptors.append(
                {
                    "source": "media",
                    "id": asset,
                    "mime": "audio/wav",
                    "bytes": len(WAV_BYTES),
                }
            )
    elif kind == "narration":
        for ident in cast(list[str], soundtrack["takeIds"]):
            if ("take", ident) in seen:
                continue
            seen.add(("take", ident))
            descriptors.append(
                {
                    "source": "take",
                    "id": ident,
                    "mime": "audio/flac",
                    "bytes": len(TAKE_BYTES[ident]),
                }
            )
    return descriptors


def make_manifest(
    *,
    style: str = "Color",
    visuals: Sequence[str | None] = VISUAL_IDS,
    soundtrack: dict[str, object] | None = None,
    inputs: object = None,
) -> dict[str, object]:
    chosen = WAV_SOUNDTRACK if soundtrack is None else soundtrack
    return {
        "version": 1,
        "id": JOB,
        "topicId": TOPIC,
        "revisionId": REVISION,
        "lease": LEASE,
        "board": make_board(style),
        "visuals": list(visuals),
        "soundtrack": chosen,
        "inputs": _descriptors(visuals, chosen) if inputs is None else inputs,
    }


def public_job(
    manifest: object, state: str = "ready", error: object = None
) -> dict[str, object]:
    source = cast(dict[str, object], manifest) if isinstance(manifest, dict) else {}
    return {
        "id": JOB,
        "topicId": TOPIC,
        "revisionId": REVISION,
        "visuals": source.get("visuals"),
        "soundtrack": source.get("soundtrack"),
        "state": state,
        "error": error,
    }


INPUT_PATH = re.compile(rf"/preview-jobs/{JOB}/inputs/(\d+)\Z")


def api_responder(
    manifest: object,
    *,
    claim_reply: Reply | None = None,
    inputs: dict[int, Reply] | None = None,
    renew_reply: Reply | None = None,
    finish_reply: Reply | None = None,
    input_status: int | None = None,
) -> Responder:
    def respond(method: str, path: str, body: bytes) -> Reply:
        if method == "POST" and path == "/preview-jobs/claim":
            if claim_reply is not None:
                return claim_reply
            return api_envelope(manifest)
        matched = INPUT_PATH.match(path)
        if method == "POST" and matched is not None:
            index = int(matched.group(1))
            if inputs is not None and index in inputs:
                return inputs[index]
            descriptors = (
                cast(dict[str, object], manifest).get("inputs")
                if isinstance(manifest, dict)
                else None
            )
            if not isinstance(descriptors, list) or index >= len(descriptors):
                return raw_reply(404, b"missing input")
            if input_status is not None:
                return raw_reply(input_status, b"refused")
            return raw_reply(
                200,
                bytes_of(cast(dict[str, object], descriptors[index])),
                "application/octet-stream",
            )
        if method == "POST" and path == f"/preview-jobs/{JOB}/renew":
            if renew_reply is not None:
                return renew_reply
            return api_envelope(True)
        if method == "POST" and path == f"/preview-jobs/{JOB}/finish":
            if finish_reply is not None:
                return finish_reply
            payload = cast(dict[str, object], json.loads(body))
            if "error" in payload:
                return api_envelope(public_job(manifest, "failed", payload["error"]))
            return api_envelope(public_job(manifest, "ready", None))
        return raw_reply(404, b"missing")

    return respond


@dataclass(frozen=True)
class RenderCall:
    board: object
    soundtrack: object
    assets: object
    workdir: str
    cancel: object


def write_outputs(
    workdir: str, mp4: bytes = MP4_BYTES, vtt: bytes = VTT_BYTES
) -> tuple[str, str]:
    mp4_path = os.path.join(workdir, "preview.mp4")
    vtt_path = os.path.join(workdir, "preview.vtt")
    with open(mp4_path, "wb") as handle:
        handle.write(mp4)
    with open(vtt_path, "wb") as handle:
        handle.write(vtt)
    return mp4_path, vtt_path


def fake_render(
    calls: list[RenderCall],
    *,
    mp4: bytes = MP4_BYTES,
    vtt: bytes = VTT_BYTES,
    error: renderer.RenderError | None = None,
    during: Callable[[RenderCall], None] | None = None,
) -> Callable[..., tuple[str, str]]:
    def render(
        board: object,
        soundtrack: object,
        assets: object,
        workdir: object,
        cancel: object = None,
    ) -> tuple[str, str]:
        work = cast(str, workdir)
        call = RenderCall(
            board=board,
            soundtrack=soundtrack,
            assets=assets,
            workdir=work,
            cancel=cancel,
        )
        calls.append(call)
        if during is not None:
            during(call)
        if error is not None:
            raise error
        return write_outputs(work, mp4, vtt)

    return render


def run_composition(
    api: Server, clock: FakeClock | None = None
) -> tuple[int, str, str]:
    """Run the module entry against one stub API and one controlled clock."""
    module = importlib.import_module("veyra_worker.composition")
    stdout, stderr = io.StringIO(), io.StringIO()
    with ExitStack() as stack:
        stack.enter_context(patch.object(module, "_API_URL", api.url))
        if clock is not None:
            stack.enter_context(patch.object(module, "_monotonic", clock.monotonic))
        with redirect_stdout(stdout), redirect_stderr(stderr):
            code = cast(Callable[[], int], module.main)()
    return code, stdout.getvalue(), stderr.getvalue()


def body_json(request: Request) -> dict[str, object]:
    value = json.loads(request.body)
    assert isinstance(value, dict)
    return cast(dict[str, object], value)


def paths_of(api: Server) -> list[tuple[str, str]]:
    return [(request.method, request.path) for request in api.requests]


def input_requests(api: Server) -> list[Request]:
    return [request for request in api.requests if INPUT_PATH.match(request.path)]


def renew_requests(api: Server) -> list[Request]:
    return [
        request
        for request in api.requests
        if request.path == f"/preview-jobs/{JOB}/renew"
    ]


def finish_requests(api: Server) -> list[Request]:
    return [
        request
        for request in api.requests
        if request.path == f"/preview-jobs/{JOB}/finish"
    ]


def wait_until(predicate: Callable[[], bool], timeout: float = 5.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.005)
    return predicate()


# ---------------------------------------------------------------------------
# AC-1: the claim is one empty post and null means idle
# ---------------------------------------------------------------------------


def test_claim_posts_an_empty_object_and_idle_exits_zero() -> None:
    """AC-1: a null claim exits zero with idle after one empty-object post."""
    calls: list[RenderCall] = []
    with (
        serve(api_responder(None, claim_reply=api_envelope(None))) as api,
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
        patch.object(renderer, "render", fake_render(calls)),
    ):
        os.environ.pop("NO_PROXY", None)
        os.environ.pop("no_proxy", None)
        code, out, err = run_composition(api)
    assert (code, out, err) == (0, "idle\n", "")
    assert paths_of(api) == [("POST", "/preview-jobs/claim")]
    assert api.requests[0].body == b"{}"
    assert calls == []


# ---------------------------------------------------------------------------
# AC-2: a malformed manifest is refused before any input download
# ---------------------------------------------------------------------------


def _manifest_without(*keys: str) -> dict[str, object]:
    manifest = make_manifest()
    return {key: value for key, value in manifest.items() if key not in keys}


def _with_inputs(inputs: object) -> dict[str, object]:
    return make_manifest(inputs=inputs)


def _scene(index: int, **changes: object) -> list[dict[str, object]]:
    scenes = _scenes()
    scenes[index] = {**scenes[index], **changes}
    return scenes


def _refusal_calls(manifest: object) -> list[tuple[str, str]]:
    """What a refused manifest may call: its claim, then one leased failure.

    A manifest that names a usable job and lease is failed at once, so the job
    is not handed out again; anything else leaves nothing to report with.
    """
    calls = [("POST", "/preview-jobs/claim")]
    if (
        isinstance(manifest, dict)
        and manifest.get("id") == JOB
        and manifest.get("lease") == LEASE
    ):
        calls.append(("POST", f"/preview-jobs/{JOB}/finish"))
    return calls


BAD_MANIFESTS: list[object] = [
    [],
    "claim",
    {**make_manifest(), "version": 2},
    {**make_manifest(), "version": True},
    {**make_manifest(), "version": 1.0},
    _manifest_without("lease"),
    {**make_manifest(), "extra": True},
    {**make_manifest(), "id": "not-a-uuid"},
    {**make_manifest(), "id": VISUAL_IDS[0].upper()},
    {**make_manifest(), "topicId": TAKE_IDS[0].upper()},
    {**make_manifest(), "revisionId": "22222222-2222-9222-8222-222222222222"},
    {**make_manifest(), "lease": "not-a-lease"},
    {**make_manifest(), "lease": TAKE_IDS[2].upper()},
    {**make_manifest(), "board": "board"},
    {**make_manifest(), "board": _board_with("Neon")},
    {**make_manifest(), "board": {**_board_with(), "extra": True}},
    {**make_manifest(), "board": _board_with(scenes=_scenes()[:4])},
    {**make_manifest(), "board": _board_with(scenes=[*_scenes(), _scenes()[0]])},
    {**make_manifest(), "board": _board_with(scenes=_scene(0, seconds="2"))},
    {**make_manifest(), "board": _board_with(scenes=_scene(0, seconds=0))},
    {**make_manifest(), "board": _board_with(scenes=_scene(0, seconds=91))},
    {**make_manifest(), "board": _board_with(scenes=_scene(0, seconds=2.0))},
    {**make_manifest(), "board": _board_with(scenes=_scene(0, seconds=True))},
    {**make_manifest(), "board": _board_with(scenes=_scene(0, caption="   "))},
    {**make_manifest(), "board": _board_with(scenes=_scene(0, line=""))},
    {**make_manifest(), "board": _board_with(scenes=_scene(0, note=7))},
    {**make_manifest(), "board": _board_with(scenes=_scene(0, caption="a\x00b"))},
    {**make_manifest(), "board": _board_with(scenes=_scene(0, extra="key"))},
    {**make_manifest(), "visuals": list(VISUAL_IDS[:4])},
    {**make_manifest(), "visuals": [*VISUAL_IDS, VISUAL_IDS[0]]},
    {**make_manifest(), "visuals": ["not-a-uuid", *VISUAL_IDS[1:]]},
    {**make_manifest(), "visuals": [VISUAL_IDS[0].upper(), *VISUAL_IDS[1:]]},
    {**make_manifest(), "soundtrack": "wav"},
    {**make_manifest(), "soundtrack": {"kind": "music"}},
    {**make_manifest(), "soundtrack": {"kind": "wav"}},
    {**make_manifest(), "soundtrack": {"kind": "wav", "assetId": "not-a-uuid"}},
    {**make_manifest(), "soundtrack": {**WAV_SOUNDTRACK, "extra": True}},
    {**make_manifest(), "soundtrack": {"kind": "narration", "takeIds": list(TAKE_IDS[:4])}},
    {**make_manifest(), "soundtrack": {"kind": "narration", "takeIds": ["x", *TAKE_IDS[1:]]}},
    {**make_manifest(), "soundtrack": {"kind": "silent", "assetId": WAV_ASSET}},
    _with_inputs("inputs"),
    _with_inputs({}),
    _with_inputs([*_descriptors(VISUAL_IDS, WAV_SOUNDTRACK), None]),
    _with_inputs(_descriptors(VISUAL_IDS, WAV_SOUNDTRACK)[:-1]),
    _with_inputs(list(reversed(_descriptors(VISUAL_IDS, WAV_SOUNDTRACK)))),
    _with_inputs(
        [_descriptors(VISUAL_IDS, WAV_SOUNDTRACK)[0], *_descriptors(VISUAL_IDS, WAV_SOUNDTRACK)]
    ),
    _with_inputs(
        [{**_descriptors(VISUAL_IDS, WAV_SOUNDTRACK)[0], "extra": True}]
        + _descriptors(VISUAL_IDS, WAV_SOUNDTRACK)[1:]
    ),
    _with_inputs(
        [{**_descriptors(VISUAL_IDS, WAV_SOUNDTRACK)[0], "source": "upload"}]
        + _descriptors(VISUAL_IDS, WAV_SOUNDTRACK)[1:]
    ),
    _with_inputs(
        [{**_descriptors(VISUAL_IDS, WAV_SOUNDTRACK)[0], "bytes": "9"}]
        + _descriptors(VISUAL_IDS, WAV_SOUNDTRACK)[1:]
    ),
    _with_inputs(
        [{**_descriptors(VISUAL_IDS, WAV_SOUNDTRACK)[0], "bytes": 9.0}]
        + _descriptors(VISUAL_IDS, WAV_SOUNDTRACK)[1:]
    ),
    _with_inputs(
        [{**_descriptors(VISUAL_IDS, WAV_SOUNDTRACK)[0], "bytes": True}]
        + _descriptors(VISUAL_IDS, WAV_SOUNDTRACK)[1:]
    ),
    _with_inputs(
        [{**_descriptors(VISUAL_IDS, WAV_SOUNDTRACK)[0], "bytes": 0}]
        + _descriptors(VISUAL_IDS, WAV_SOUNDTRACK)[1:]
    ),
    _with_inputs(
        [{**_descriptors(VISUAL_IDS, WAV_SOUNDTRACK)[0], "bytes": 10 * 1024 * 1024 + 1}]
        + _descriptors(VISUAL_IDS, WAV_SOUNDTRACK)[1:]
    ),
    _with_inputs(
        _descriptors(VISUAL_IDS, NARRATION_SOUNDTRACK)[:-1]
        + [
            {
                **_descriptors(VISUAL_IDS, NARRATION_SOUNDTRACK)[-1],
                "bytes": 4 * 1024 * 1024 + 1,
            }
        ]
    ),
]


@pytest.mark.parametrize("manifest", BAD_MANIFESTS)
def test_malformed_manifest_is_refused_before_downloading_inputs(
    manifest: object,
) -> None:
    """AC-2: a malformed manifest downloads nothing and renders nothing."""
    calls: list[RenderCall] = []
    with (
        serve(api_responder(manifest)) as api,
        patch.object(renderer, "render", fake_render(calls)),
    ):
        code, out, err = run_composition(api)
    assert (code, out, err) == (1, "", "composition failed\n")
    assert paths_of(api) == _refusal_calls(manifest)
    for finish in finish_requests(api):
        assert body_json(finish) == {"lease": LEASE, "error": "worker"}
    assert calls == []


def test_a_valid_manifest_is_claimed_once_and_imports_its_inputs() -> None:
    """AC-2: the valid twin of the malformed matrix does import its inputs."""
    manifest = make_manifest()
    calls: list[RenderCall] = []
    with (
        serve(api_responder(manifest)) as api,
        patch.object(renderer, "render", fake_render(calls)),
    ):
        code, out, err = run_composition(api)
    assert (code, out, err) == (0, f"ready {JOB}\n", "")
    assert len(input_requests(api)) == len(cast(list[object], manifest["inputs"]))
    assert len(calls) == 1


# ---------------------------------------------------------------------------
# AC-3: one leased download per indexed input
# ---------------------------------------------------------------------------


def test_a_repeated_visual_posts_the_lease_to_each_indexed_input_once() -> None:
    """AC-3: a visual named twice is downloaded once, at its own index."""
    manifest = make_manifest(
        style="Simple",
        visuals=[VISUAL_IDS[0], VISUAL_IDS[1], VISUAL_IDS[0], None, VISUAL_IDS[2]],
    )
    calls: list[RenderCall] = []
    with (
        serve(api_responder(manifest)) as api,
        patch.object(renderer, "render", fake_render(calls)),
    ):
        code, out, err = run_composition(api)
    assert (code, out, err) == (0, f"ready {JOB}\n", "")
    requests = input_requests(api)
    assert [request.path for request in requests] == [
        f"/preview-jobs/{JOB}/inputs/0",
        f"/preview-jobs/{JOB}/inputs/1",
        f"/preview-jobs/{JOB}/inputs/2",
        f"/preview-jobs/{JOB}/inputs/3",
    ]
    assert [body_json(request) for request in requests] == [{"lease": LEASE}] * 4
    assert len(calls) == 1


def test_narration_inputs_are_each_downloaded_once_in_beat_order() -> None:
    """AC-3: five takes are five leased downloads in first-use order."""
    manifest = make_manifest(soundtrack=NARRATION_SOUNDTRACK)
    calls: list[RenderCall] = []
    with (
        serve(api_responder(manifest)) as api,
        patch.object(renderer, "render", fake_render(calls)),
    ):
        code, out, err = run_composition(api)
    assert (code, out, err) == (0, f"ready {JOB}\n", "")
    requests = input_requests(api)
    assert [request.path for request in requests] == [
        f"/preview-jobs/{JOB}/inputs/{index}" for index in range(10)
    ]
    assert [body_json(request) for request in requests] == [{"lease": LEASE}] * 10


# ---------------------------------------------------------------------------
# AC-4: a mismatched length or unsupported media type prevents encoding
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("soundtrack", "index", "mime"),
    [
        (WAV_SOUNDTRACK, 0, "audio/wav"),
        (WAV_SOUNDTRACK, 0, "audio/flac"),
        (WAV_SOUNDTRACK, 0, "image/gif"),
        (WAV_SOUNDTRACK, 5, "image/png"),
        (NARRATION_SOUNDTRACK, 5, "image/png"),
        (NARRATION_SOUNDTRACK, 0, "audio/flac"),
    ],
)
def test_an_unsupported_media_type_prevents_encoding(
    soundtrack: dict[str, object], index: int, mime: str
) -> None:
    """AC-4: a descriptor naming another namespace's media type never renders."""
    descriptors = _descriptors(VISUAL_IDS, soundtrack)
    descriptors[index] = {**descriptors[index], "mime": mime}
    manifest = make_manifest(soundtrack=soundtrack, inputs=descriptors)
    calls: list[RenderCall] = []
    with (
        serve(api_responder(manifest)) as api,
        patch.object(renderer, "render", fake_render(calls)),
    ):
        code, out, err = run_composition(api)
    assert (code, out, err) == (1, "", "composition failed\n")
    assert paths_of(api) == _refusal_calls(manifest)
    for finish in finish_requests(api):
        assert body_json(finish) == {"lease": LEASE, "error": "worker"}
    assert calls == []


@pytest.mark.parametrize("short", [True, False])
def test_a_mismatched_input_length_prevents_encoding(short: bool) -> None:
    """AC-4: bytes that are not the declared length never reach the renderer."""
    manifest = make_manifest()
    descriptors = cast(list[dict[str, object]], manifest["inputs"])
    declared = cast(int, descriptors[0]["bytes"])
    served = bytes_of(descriptors[0])
    delivered = served[:-1] if short else served + b"-extra"
    assert len(delivered) != declared
    calls: list[RenderCall] = []
    with (
        serve(
            api_responder(
                manifest,
                inputs={0: raw_reply(200, delivered, "application/octet-stream")},
            )
        ) as api,
        patch.object(renderer, "render", fake_render(calls)),
    ):
        code, out, err = run_composition(api)
    assert (code, out, err) == (1, "", "composition failed: media\n")
    assert len(input_requests(api)) == 1
    assert calls == []
    finishes = finish_requests(api)
    assert len(finishes) == 1
    assert body_json(finishes[0]) == {"lease": LEASE, "error": "media"}


# ---------------------------------------------------------------------------
# AC-5: one render call with the frozen inputs and a cancel signal
# ---------------------------------------------------------------------------


def read_bytes(path: str) -> bytes:
    with open(path, "rb") as handle:
        return handle.read()


def probe_render(
    probe: dict[str, object],
    *,
    mp4: bytes = MP4_BYTES,
    vtt: bytes = VTT_BYTES,
) -> Callable[..., tuple[str, str]]:
    """A renderer stand-in that records what it was handed, then writes."""

    def render(
        board: object,
        soundtrack: object,
        assets: object,
        workdir: object,
        cancel: object = None,
    ) -> tuple[str, str]:
        work = cast(str, workdir)
        bundle = cast(renderer.RenderAssets, assets)
        probe["board"] = board
        probe["soundtrack"] = soundtrack
        probe["workdir"] = work
        probe["workdir_exists"] = os.path.isdir(work)
        probe["visual_paths"] = tuple(bundle.visuals)
        probe["audio_paths"] = tuple(bundle.audio)
        probe["visuals"] = tuple(
            None if path is None else read_bytes(path) for path in bundle.visuals
        )
        probe["audio"] = tuple(read_bytes(path) for path in bundle.audio)
        probe["inside"] = all(
            path is None or os.path.dirname(path) == work for path in bundle.visuals
        ) and all(os.path.dirname(path) == work for path in bundle.audio)
        probe["cancel_is_event"] = callable(getattr(cancel, "is_set", None))
        probe["cancel_set"] = bool(cast(threading.Event, cancel).is_set()) if cancel else False
        return write_outputs(work, mp4, vtt)

    return render


def test_render_is_called_once_with_the_frozen_inputs_and_a_cancel_signal() -> None:
    """AC-5: one render call carries the frozen board, assets and cancellation."""
    visuals = [VISUAL_IDS[0], VISUAL_IDS[1], VISUAL_IDS[0], None, VISUAL_IDS[2]]
    manifest = make_manifest(style="Simple", visuals=visuals)
    probe: dict[str, object] = {}
    with (
        serve(api_responder(manifest)) as api,
        patch.object(renderer, "render", probe_render(probe)),
    ):
        code, out, err = run_composition(api)
    assert (code, out, err) == (0, f"ready {JOB}\n", "")
    assert probe["board"] == manifest["board"]
    assert probe["soundtrack"] == manifest["soundtrack"]
    assert probe["workdir_exists"] is True
    assert probe["inside"] is True
    assert probe["visuals"] == (
        VISUAL_BYTES[VISUAL_IDS[0]],
        VISUAL_BYTES[VISUAL_IDS[1]],
        VISUAL_BYTES[VISUAL_IDS[0]],
        None,
        VISUAL_BYTES[VISUAL_IDS[2]],
    )
    assert probe["audio"] == (WAV_BYTES,)
    # One downloaded file per distinct input, named by the worker.
    paths = cast(tuple[str | None, ...], probe["visual_paths"]) + cast(
        tuple[str, ...], probe["audio_paths"]
    )
    names = [os.path.basename(path) for path in paths if path is not None]
    assert len(names) == 5
    assert len(set(names)) == 4
    assert names[0] == names[2]
    assert cast(tuple[str | None, ...], probe["visual_paths"])[0] == cast(
        tuple[str | None, ...], probe["visual_paths"]
    )[2]
    assert probe["cancel_is_event"] is True
    assert probe["cancel_set"] is False


@pytest.mark.parametrize(
    ("soundtrack", "expected"),
    [
        (NARRATION_SOUNDTRACK, tuple(TAKE_BYTES[ident] for ident in TAKE_IDS)),
        (SILENT_SOUNDTRACK, ()),
    ],
)
def test_render_receives_the_ordered_audio_of_the_frozen_soundtrack(
    soundtrack: dict[str, object], expected: tuple[bytes, ...]
) -> None:
    """AC-5: the audio paths follow the frozen soundtrack, in beat order."""
    manifest = make_manifest(soundtrack=soundtrack)
    probe: dict[str, object] = {}
    with (
        serve(api_responder(manifest)) as api,
        patch.object(renderer, "render", probe_render(probe)),
    ):
        code, out, err = run_composition(api)
    assert (code, out, err) == (0, f"ready {JOB}\n", "")
    assert probe["audio"] == expected


# ---------------------------------------------------------------------------
# AC-8: one canonical base64 artifact pair with the lease
# ---------------------------------------------------------------------------


def test_success_sends_one_canonical_base64_pair_with_the_lease_to_finish() -> None:
    """AC-8: the finish body is the lease and both base64 artifacts, once."""
    manifest = make_manifest()
    calls: list[RenderCall] = []
    with (
        serve(api_responder(manifest)) as api,
        patch.object(renderer, "render", fake_render(calls)),
    ):
        code, out, err = run_composition(api)
    assert (code, out, err) == (0, f"ready {JOB}\n", "")
    finishes = finish_requests(api)
    assert len(finishes) == 1
    assert paths_of(api)[-1] == ("POST", f"/preview-jobs/{JOB}/finish")
    assert body_json(finishes[0]) == {
        "lease": LEASE,
        "mp4": base64.b64encode(MP4_BYTES).decode("ascii"),
        "vtt": base64.b64encode(VTT_BYTES).decode("ascii"),
    }


# ---------------------------------------------------------------------------
# AC-9: only a matching ready acknowledgement is a success
# ---------------------------------------------------------------------------


def test_a_matching_ready_acknowledgement_prints_ready_and_the_job_id() -> None:
    """AC-9: a matching ready job prints ready with the claimed job id."""
    manifest = make_manifest()
    calls: list[RenderCall] = []
    with (
        serve(api_responder(manifest)) as api,
        patch.object(renderer, "render", fake_render(calls)),
    ):
        code, out, err = run_composition(api)
    assert (code, out, err) == (0, f"ready {JOB}\n", "")


ACKNOWLEDGEMENTS: list[dict[str, object]] = [
    {**public_job(make_manifest()), "id": "55555555-5555-4555-8555-555555555555"},
    {**public_job(make_manifest()), "topicId": "66666666-6666-4666-8666-666666666666"},
    {**public_job(make_manifest()), "revisionId": "77777777-7777-4777-8777-777777777777"},
    {**public_job(make_manifest()), "visuals": list(reversed(VISUAL_IDS))},
    {**public_job(make_manifest()), "soundtrack": SILENT_SOUNDTRACK},
    {**public_job(make_manifest()), "state": "failed", "error": "media"},
    {**public_job(make_manifest()), "state": "running"},
    {**public_job(make_manifest()), "state": "interrupted"},
    {**public_job(make_manifest()), "state": "queued"},
    {**public_job(make_manifest()), "error": "worker"},
    {**public_job(make_manifest()), "extra": True},
    {**public_job(make_manifest()), "state": "published"},
    {
        key: value
        for key, value in public_job(make_manifest()).items()
        if key != "error"
    },
]


@pytest.mark.parametrize("acknowledgement", ACKNOWLEDGEMENTS)
def test_only_a_matching_ready_acknowledgement_prints_ready(
    acknowledgement: object,
) -> None:
    """AC-9: a mismatched or non-ready acknowledgement is never a success."""
    manifest = make_manifest()
    calls: list[RenderCall] = []
    with (
        serve(
            api_responder(manifest, finish_reply=api_envelope(acknowledgement))
        ) as api,
        patch.object(renderer, "render", fake_render(calls)),
    ):
        code, out, err = run_composition(api)
    assert (code, out, err) == (1, "", "composition failed\n")
    assert len(finish_requests(api)) == 1


# ---------------------------------------------------------------------------
# AC-10: a lost finish response is never written twice
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "reply",
    [
        (0, {}, b""),
        raw_reply(200, b'{"ret":0,"data":null,"extra":true}', "application/json"),
        raw_reply(200, b"not json", "application/json"),
        raw_reply(409, b"conflict"),
        raw_reply(503, b"unavailable"),
    ],
    ids=["dropped", "invalid-envelope", "invalid-json", "conflict", "unavailable"],
)
def test_a_lost_finish_response_exits_nonzero_without_a_second_write(
    reply: Reply,
) -> None:
    """AC-10: an unknown finish outcome leaves exactly one terminal write."""
    manifest = make_manifest()
    calls: list[RenderCall] = []
    with (
        serve(api_responder(manifest, finish_reply=reply)) as api,
        patch.object(renderer, "render", fake_render(calls)),
    ):
        code, out, err = run_composition(api)
    assert (code, out, err) == (1, "", "composition failed\n")
    finishes = finish_requests(api)
    assert len(finishes) == 1
    assert body_json(finishes[0])["mp4"] == base64.b64encode(MP4_BYTES).decode("ascii")


# ---------------------------------------------------------------------------
# AC-11: missing codecs or invalid media report a sanitized leased code
# ---------------------------------------------------------------------------

RENDER_FAILURES: list[tuple[renderer.PreviewErrorCode, str]] = [
    ("tooling", "ffmpeg and ffprobe are required"),
    ("tooling", "ffmpeg lacks H.264 or AAC encoding"),
    ("media", "invalid or unsupported input media"),
    ("media", "Documentary requires real footage in every beat"),
    ("duration", "adjusted duration exceeds 450 seconds"),
    ("limit", "video exceeds the 64 MiB limit"),
    ("worker", "render cancelled"),
]


@pytest.mark.parametrize(("code", "message"), RENDER_FAILURES)
def test_render_failures_report_a_sanitized_leased_failure_code(
    code: renderer.PreviewErrorCode, message: str
) -> None:
    """AC-11: a renderer failure reports its code and prints nothing raw."""
    manifest = make_manifest()
    calls: list[RenderCall] = []
    with (
        serve(api_responder(manifest)) as api,
        patch.object(
            renderer,
            "render",
            fake_render(calls, error=renderer.RenderError(code, message)),
        ),
    ):
        code_result, out, err = run_composition(api)
    assert (code_result, out, err) == (1, "", f"composition failed: {code}\n")
    finishes = finish_requests(api)
    assert len(finishes) == 1
    assert body_json(finishes[0]) == {"lease": LEASE, "error": code}
    assert message not in out
    assert message not in err


# ---------------------------------------------------------------------------
# AC-13: no redirect leaves the configured loopback API
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("target", ["claim", "inputs", "renew", "finish"])
def test_no_redirect_is_followed_to_another_location(target: str) -> None:
    """AC-13: a redirect carries no input and no lease anywhere else."""
    manifest = make_manifest()
    clock = FakeClock()
    calls: list[RenderCall] = []
    responder = api_responder(
        manifest,
        claim_reply=redirect() if target == "claim" else None,
        inputs={0: redirect()} if target == "inputs" else None,
        renew_reply=redirect() if target == "renew" else None,
        finish_reply=redirect() if target == "finish" else None,
    )
    with serve(responder) as api:
        def during(call: RenderCall) -> None:
            if target != "renew":
                return
            clock.now = clock.start + 21
            wait_until(
                lambda: any(
                    request.path == f"/preview-jobs/{JOB}/renew"
                    for request in api.requests
                )
            )

        with patch.object(
            renderer, "render", fake_render(calls, during=during)
        ):
            code, out, err = run_composition(api, clock)
    assert code == 1
    assert out == ""
    assert err.startswith("composition failed")
    assert all(request.path != "/followed" for request in api.requests)
    if target == "claim":
        assert paths_of(api) == [("POST", "/preview-jobs/claim")]


# ---------------------------------------------------------------------------
# AC-14: temporary files are cleaned up on every exit
# ---------------------------------------------------------------------------


def test_success_and_failure_both_remove_the_temporary_directory(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """AC-14: the isolated directory and its files never outlive a run."""
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    manifest = make_manifest()
    for error in (None, renderer.RenderError("tooling", "ffmpeg and ffprobe are required")):
        calls: list[RenderCall] = []
        with (
            serve(api_responder(manifest)) as api,
            patch.object(renderer, "render", fake_render(calls, error=error)),
        ):
            code, out, err = run_composition(api)
        if error is None:
            assert (code, out, err) == (0, f"ready {JOB}\n", "")
        else:
            assert (code, out, err) == (1, "", "composition failed: tooling\n")
        assert len(calls) == 1
        assert os.path.dirname(calls[0].workdir) == str(tmp_path)
        assert not os.path.exists(calls[0].workdir)
        assert list(tmp_path.iterdir()) == []


def test_a_refused_input_also_removes_the_temporary_directory(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """AC-14: an imported input is cleaned up even when no render starts."""
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    manifest = make_manifest()
    calls: list[RenderCall] = []
    with (
        serve(
            api_responder(
                manifest, inputs={0: raw_reply(200, b"short", "application/octet-stream")}
            )
        ) as api,
        patch.object(renderer, "render", fake_render(calls)),
    ):
        code, out, err = run_composition(api)
    assert (code, out, err) == (1, "", "composition failed: media\n")
    assert calls == []
    assert list(tmp_path.iterdir()) == []


# ---------------------------------------------------------------------------
# AC-15: an oversized output fails before artifact upload
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("artifact", ["mp4", "vtt"])
def test_an_oversized_output_fails_before_any_artifact_upload(artifact: str) -> None:
    """AC-15: an output past its decoded limit is never uploaded."""
    manifest = make_manifest()
    limit = 64 * 1024 * 1024 if artifact == "mp4" else 64 * 1024

    def render(
        board: object,
        soundtrack: object,
        assets: object,
        workdir: object,
        cancel: object = None,
    ) -> tuple[str, str]:
        work = cast(str, workdir)
        mp4_path, vtt_path = write_outputs(work)
        target = mp4_path if artifact == "mp4" else vtt_path
        with open(target, "wb") as handle:
            handle.truncate(limit + 1)
        return mp4_path, vtt_path

    with serve(api_responder(manifest)) as api, patch.object(renderer, "render", render):
        code, out, err = run_composition(api)
    assert (code, out, err) == (1, "", "composition failed: limit\n")
    finishes = finish_requests(api)
    assert len(finishes) == 1
    assert body_json(finishes[0]) == {"lease": LEASE, "error": "limit"}


def test_an_empty_output_is_never_uploaded() -> None:
    """AC-15: an empty artifact fails before any upload."""
    manifest = make_manifest()

    def render(
        board: object,
        soundtrack: object,
        assets: object,
        workdir: object,
        cancel: object = None,
    ) -> tuple[str, str]:
        return write_outputs(cast(str, workdir), mp4=b"", vtt=VTT_BYTES)

    with serve(api_responder(manifest)) as api, patch.object(renderer, "render", render):
        code, out, err = run_composition(api)
    assert (code, out, err) == (1, "", "composition failed: worker\n")
    finishes = finish_requests(api)
    assert len(finishes) == 1
    assert body_json(finishes[0]) == {"lease": LEASE, "error": "worker"}


# ---------------------------------------------------------------------------
# AC-6: the live lease is renewed every 20 seconds while the work runs
# ---------------------------------------------------------------------------


def test_ownership_is_renewed_every_twenty_seconds_while_rendering() -> None:
    """AC-6: each 20 seconds of work renews the current lease once."""
    manifest = make_manifest()
    clock = FakeClock()
    calls: list[RenderCall] = []
    with serve(api_responder(manifest)) as api:

        def during(call: RenderCall) -> None:
            clock.now = clock.start + 19
            time.sleep(0.2)
            assert renew_requests(api) == []
            clock.now = clock.start + 20
            assert wait_until(lambda: len(renew_requests(api)) == 1)
            clock.now = clock.start + 39
            time.sleep(0.2)
            assert len(renew_requests(api)) == 1
            clock.now = clock.start + 40
            assert wait_until(lambda: len(renew_requests(api)) == 2)

        with patch.object(renderer, "render", fake_render(calls, during=during)):
            code, out, err = run_composition(api, clock)
    assert (code, out, err) == (0, f"ready {JOB}\n", "")
    renews = renew_requests(api)
    assert len(renews) == 2
    assert [body_json(request) for request in renews] == [
        {"lease": LEASE},
        {"lease": LEASE},
    ]
    assert len(finish_requests(api)) == 1


def test_ownership_is_renewed_while_an_input_is_still_transferring() -> None:
    """AC-6: renewals do not wait for an import to finish."""
    manifest = make_manifest()
    clock = FakeClock()
    calls: list[RenderCall] = []
    base = api_responder(manifest)
    holder: dict[str, Server] = {}

    def respond(method: str, path: str, body: bytes) -> Reply:
        matched = INPUT_PATH.match(path)
        if method == "POST" and matched is not None and matched.group(1) == "0":
            api = holder["api"]
            clock.now = clock.start + 20
            assert wait_until(lambda: len(renew_requests(api)) >= 1)
            clock.now = clock.start + 40
            assert wait_until(lambda: len(renew_requests(api)) >= 2)
        return base(method, path, body)

    with serve(respond) as api, patch.object(renderer, "render", fake_render(calls)):
        holder["api"] = api
        code, out, err = run_composition(api, clock)
    assert (code, out, err) == (0, f"ready {JOB}\n", "")
    renews = renew_requests(api)
    assert len(renews) == 2
    assert [body_json(request) for request in renews] == [
        {"lease": LEASE},
        {"lease": LEASE},
    ]
    assert len(input_requests(api)) == 6


# ---------------------------------------------------------------------------
# AC-7: losing ownership cancels the work and submits no result
# ---------------------------------------------------------------------------


def test_losing_ownership_cancels_the_render_without_any_terminal_write() -> None:
    """AC-7: a refused renewal cancels the active render and writes nothing."""
    manifest = make_manifest()
    clock = FakeClock()
    calls: list[RenderCall] = []
    observed: dict[str, object] = {}

    def during(call: RenderCall) -> None:
        cancel = cast(threading.Event, call.cancel)
        clock.now = clock.start + 20
        observed["cancelled"] = cancel.wait(5)
        raise renderer.RenderError("worker", "render cancelled")

    with (
        serve(api_responder(manifest, renew_reply=raw_reply(409, b"conflict"))) as api,
        patch.object(renderer, "render", fake_render(calls, during=during)),
    ):
        code, out, err = run_composition(api, clock)
    assert (code, out, err) == (1, "", "composition failed\n")
    assert len(calls) == 1
    assert observed["cancelled"] is True
    assert len(renew_requests(api)) == 1
    assert finish_requests(api) == []


def test_an_unusable_renewal_answer_also_gives_up_ownership() -> None:
    """AC-7: a renewal that is not true grants nothing, so nothing is submitted."""
    manifest = make_manifest()
    clock = FakeClock()
    calls: list[RenderCall] = []
    observed: dict[str, object] = {}

    def during(call: RenderCall) -> None:
        cancel = cast(threading.Event, call.cancel)
        clock.now = clock.start + 20
        observed["cancelled"] = cancel.wait(5)
        raise renderer.RenderError("worker", "render cancelled")

    with (
        serve(api_responder(manifest, renew_reply=api_envelope(False))) as api,
        patch.object(renderer, "render", fake_render(calls, during=during)),
    ):
        code, out, err = run_composition(api, clock)
    assert (code, out, err) == (1, "", "composition failed\n")
    assert observed["cancelled"] is True
    assert finish_requests(api) == []


@pytest.mark.parametrize(
    "blip", [raw_reply(0, b""), raw_reply(503, b"busy"), raw_reply(200, b"not json")]
)
def test_one_failed_renewal_is_retried_while_the_lease_is_live(blip: Reply) -> None:
    """AC-6: a dropped or unreadable renewal answer does not lose the render."""
    manifest = make_manifest()
    clock = FakeClock()
    calls: list[RenderCall] = []
    base = api_responder(manifest)
    renews = 0

    def respond(method: str, path: str, body: bytes) -> Reply:
        nonlocal renews
        if path == f"/preview-jobs/{JOB}/renew":
            renews += 1
            if renews == 1:
                return blip
        return base(method, path, body)

    with serve(respond) as api:

        def during(call: RenderCall) -> None:
            clock.now = clock.start + 20
            assert wait_until(lambda: len(renew_requests(api)) == 1)
            time.sleep(0.2)
            assert len(renew_requests(api)) == 1, "a retry waits before asking again"
            clock.now = clock.start + 25
            assert wait_until(lambda: len(renew_requests(api)) == 2)
            # The answered retry starts a new twenty second interval.
            clock.now = clock.start + 44
            time.sleep(0.2)
            assert len(renew_requests(api)) == 2
            assert not cast(threading.Event, call.cancel).is_set()

        with patch.object(renderer, "render", fake_render(calls, during=during)):
            code, out, err = run_composition(api, clock)
    assert (code, out, err) == (0, f"ready {JOB}\n", "")
    assert len(finish_requests(api)) == 1


def test_renewals_that_keep_failing_give_up_when_the_lease_ends() -> None:
    """AC-7: sixty seconds without one renewal means the lease is gone."""
    manifest = make_manifest()
    clock = FakeClock()
    calls: list[RenderCall] = []
    observed: dict[str, object] = {}

    with serve(api_responder(manifest, renew_reply=raw_reply(503, b"busy"))) as api:

        def during(call: RenderCall) -> None:
            cancel = cast(threading.Event, call.cancel)
            clock.now = clock.start + 20
            assert wait_until(lambda: len(renew_requests(api)) == 1)
            clock.now = clock.start + 25
            assert wait_until(lambda: len(renew_requests(api)) == 2)
            observed["early"] = cancel.is_set()
            clock.now = clock.start + 60
            observed["cancelled"] = cancel.wait(5)
            raise renderer.RenderError("worker", "render cancelled")

        with patch.object(renderer, "render", fake_render(calls, during=during)):
            code, out, err = run_composition(api, clock)
    assert (code, out, err) == (1, "", "composition failed\n")
    assert observed == {"early": False, "cancelled": True}
    assert finish_requests(api) == []


def test_a_render_that_ends_after_the_lease_submits_nothing() -> None:
    """AC-7: work finished between the last retry and now is no longer ours."""
    manifest = make_manifest()
    clock = FakeClock()
    calls: list[RenderCall] = []

    with serve(api_responder(manifest, renew_reply=raw_reply(503, b"busy"))) as api:

        def during(call: RenderCall) -> None:
            clock.now = clock.start + 58
            assert wait_until(lambda: len(renew_requests(api)) == 1)
            time.sleep(0.2)
            # The lease ends at sixty seconds, before a full retry interval.
            clock.now = clock.start + 60
            assert cast(threading.Event, call.cancel).wait(5)

        with patch.object(renderer, "render", fake_render(calls, during=during)):
            code, out, err = run_composition(api, clock)
    assert (code, out, err) == (1, "", "composition failed\n")
    assert finish_requests(api) == []


def test_an_outcome_is_refused_once_the_lease_has_ended() -> None:
    """AC-7: an outcome waiting in the queue does not outlive the lease."""
    module = importlib.import_module("veyra_worker.composition")
    clock = FakeClock()
    outcomes: queue.Queue[object] = queue.Queue()
    outcomes.put(object())
    started = clock.start
    clock.now = clock.start + 60
    with (
        patch.object(module, "_monotonic", clock.monotonic),
        pytest.raises(module._LostOwnership),
    ):
        module._supervise(None, started, started + 900, outcomes)


# ---------------------------------------------------------------------------
# AC-12: the overall 15 minute deadline terminates a stalled operation
# ---------------------------------------------------------------------------


def test_the_overall_deadline_terminates_a_stalled_render() -> None:
    """AC-12: a render still running at the deadline is cancelled and failed."""
    manifest = make_manifest()
    clock = FakeClock()
    calls: list[RenderCall] = []
    observed: dict[str, object] = {}

    def during(call: RenderCall) -> None:
        cancel = cast(threading.Event, call.cancel)
        clock.now = clock.start + 901
        observed["cancelled"] = cancel.wait(5)
        raise renderer.RenderError("worker", "render cancelled")

    with (
        serve(api_responder(manifest)) as api,
        patch.object(renderer, "render", fake_render(calls, during=during)),
    ):
        code, out, err = run_composition(api, clock)
    assert (code, out, err) == (1, "", "composition failed: worker\n")
    assert len(calls) == 1
    assert observed["cancelled"] is True
    assert renew_requests(api) == []
    finishes = finish_requests(api)
    assert len(finishes) == 1
    assert body_json(finishes[0]) == {"lease": LEASE, "error": "worker"}


def test_the_overall_deadline_terminates_a_stalled_input_transfer() -> None:
    """AC-12: an input transfer that never answers still ends at the deadline."""
    manifest = make_manifest()
    clock = FakeClock()
    calls: list[RenderCall] = []
    release = threading.Event()
    base = api_responder(manifest)

    def respond(method: str, path: str, body: bytes) -> Reply:
        if method == "POST" and INPUT_PATH.match(path) is not None:
            clock.now = clock.start + 901
            release.wait(5)
            return raw_reply(404, b"gone")
        return base(method, path, body)

    with serve(respond) as api:
        with patch.object(renderer, "render", fake_render(calls)):
            started = time.monotonic()
            code, out, err = run_composition(api, clock)
            elapsed = time.monotonic() - started
        release.set()
    assert (code, out, err) == (1, "", "composition failed: worker\n")
    assert elapsed < 5
    assert calls == []
    finishes = finish_requests(api)
    assert len(finishes) == 1
    assert body_json(finishes[0]) == {"lease": LEASE, "error": "worker"}
