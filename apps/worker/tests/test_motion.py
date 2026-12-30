"""Behaviour of the optional supervised Wan motion worker entry point.

Every acceptance criterion drives the module entry with loopback stubs of the
API and ComfyUI, synthetic media generated with the local FFmpeg build and,
where time matters, a controlled monotonic clock. The CLI reports one
supervised job at a time: it claims one queued attempt, uploads one sanitized
still, submits the pinned graph, fetches the one candidate it names and
reports one terminal outcome.
"""

from __future__ import annotations

import base64
import http.server
import importlib
import io
import itertools
import json
import os
import re
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import urllib.request
import zlib
from collections.abc import Callable, Iterator, Sequence
from contextlib import ExitStack, contextmanager, redirect_stderr, redirect_stdout
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, cast
from unittest.mock import patch

import pytest

_FFMPEG = shutil.which("ffmpeg") or ""
_FFPROBE = shutil.which("ffprobe") or ""
_TOOLS_AVAILABLE = bool(_FFMPEG and _FFPROBE)

pytestmark = pytest.mark.skipif(
    not _TOOLS_AVAILABLE, reason="requires local ffmpeg and ffprobe"
)

TOPIC = "11111111-1111-4111-8111-111111111111"
REVISION = "22222222-2222-4222-8222-222222222222"
JOB = "33333333-3333-4333-8333-333333333333"
LEASE = "44444444-4444-4444-8444-444444444444"
SOURCE = "55555555-5555-4555-8555-555555555555"
PROMPT_ID = "66666666-6666-4666-8666-666666666666"
DIRECTION = "Move slowly toward the subject. Keep its shape fixed."
SEED = 42
WORKFLOW = "wan22-i2v-v1"
NEGATIVE = "frozen shot, warped geometry, duplicate objects, subtitles, watermarks, jump cuts"
UPLOAD_NAME = f"veyra-{JOB}.png"
OUTPUT_NAME = f"{JOB}_00001_.mp4"

Reply = tuple[int, dict[str, str], bytes]
Responder = Callable[[str, str, bytes], Reply]


@dataclass(frozen=True)
class Request:
    method: str
    path: str
    body: bytes
    headers: dict[str, str] = field(default_factory=dict)


class Server(http.server.ThreadingHTTPServer):
    """A loopback stand-in for one of the two local services."""

    daemon_threads = True

    def __init__(
        self,
        responder: Responder,
        handler: type[http.server.BaseHTTPRequestHandler] | None = None,
    ) -> None:
        super().__init__(("127.0.0.1", 0), handler or Handler)
        self.responder = responder
        self.requests: list[Request] = []
        address = cast(tuple[str, int], self.server_address)
        self.url = f"http://127.0.0.1:{address[1]}"

    def handle_error(self, request: Any, client_address: Any) -> None:
        # A client that stops reading a refused reply closes its socket; that
        # is the answer the criterion expects, not a stub failure.
        if isinstance(sys.exc_info()[1], OSError):
            return
        super().handle_error(request, client_address)


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        self._handle()

    def do_POST(self) -> None:
        self._handle()

    def _handle(self) -> None:
        server = cast(Server, self.server)
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length) if length else b""
        recorded = {name.lower(): value for name, value in self.headers.items()}
        server.requests.append(Request(self.command, self.path, raw, recorded))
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


def missing(method: str, path: str, body: bytes) -> Reply:
    return raw_reply(404, b"missing")


def run_motion(
    api: Server,
    comfy: Server,
    argv: Sequence[str] = ("--exclusive",),
    clock: FakeClock | None = None,
) -> tuple[int, str, str]:
    """Drive the real module entry point through the process argument list."""
    module = importlib.import_module("veyra_worker.motion")
    stdout, stderr = io.StringIO(), io.StringIO()
    with ExitStack() as stack:
        stack.enter_context(patch.object(module, "_API_URL", api.url))
        stack.enter_context(patch.object(module, "_COMFY_URL", comfy.url))
        stack.enter_context(
            patch.object(sys, "argv", ["python -m veyra_worker.motion", *argv])
        )
        if clock is not None:
            stack.enter_context(patch.object(module, "_monotonic", clock.monotonic))
            stack.enter_context(patch.object(module, "_sleep", clock.sleep))
        with redirect_stdout(stdout), redirect_stderr(stderr):
            code = cast(Callable[[], int], module.main)()
    return code, stdout.getvalue(), stderr.getvalue()


def paths_of(server: Server) -> list[tuple[str, str]]:
    return [(request.method, request.path) for request in server.requests]


def body_json(request: Request) -> dict[str, object]:
    value = json.loads(request.body)
    assert isinstance(value, dict)
    return cast(dict[str, object], value)


# One 8x8 grayscale PNG with a source text chunk the worker must strip.
def _png_chunk(tag: bytes, data: bytes) -> bytes:
    return (
        struct.pack(">I", len(data))
        + tag
        + data
        + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    )


def _png_bytes(
    width: int,
    height: int,
    *,
    text: bytes | None = b"Comment\x00private-source-marker-7f3a",
) -> bytes:
    rows = bytearray()
    for _ in range(height):
        rows.append(0)
        rows.extend(b"\x80" * width)
    header = struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0)
    chunks = b"\x89PNG\r\n\x1a\n" + _png_chunk(b"IHDR", header)
    if text is not None:
        chunks += _png_chunk(b"tEXt", text)
    return chunks + _png_chunk(b"IDAT", zlib.compress(bytes(rows), 9)) + _png_chunk(b"IEND", b"")


PNG_BYTES = _png_bytes(8, 8)
PNG_B64 = base64.b64encode(PNG_BYTES).decode("ascii")


def _indexed_transparent_png() -> bytes:
    """One 4x1 indexed PNG whose transparency lives only in its tRNS chunk."""
    width, height = 4, 1
    header = struct.pack(">IIBBBBB", width, height, 8, 3, 0, 0, 0)
    palette = bytes([255, 0, 0, 0, 255, 0])
    transparency = bytes([255, 0])
    # Filter byte 0 then palette indices: opaque red, transparent green, ...
    rows = bytes([0, 0, 1, 0, 1])
    return (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", header)
        + _png_chunk(b"PLTE", palette)
        + _png_chunk(b"tRNS", transparency)
        + _png_chunk(b"IDAT", zlib.compress(rows, 9))
        + _png_chunk(b"IEND", b"")
    )


def _decode_rgba(data: bytes) -> bytes:
    """Decode one PNG to its exact 8-bit RGBA pixels with the local ffmpeg."""
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "pixels.png"
        path.write_bytes(data)
        result = subprocess.run(
            [
                _FFMPEG, "-v", "error", "-protocol_whitelist", "file",
                "-f", "png_pipe", "-i", str(path),
                "-f", "rawvideo", "-pix_fmt", "rgba", "-",
            ],
            capture_output=True,
            timeout=30,
            check=True,
        )
    return result.stdout

# A marker a source still carries in its profile, EXIF and text metadata.
METADATA_MARKER = b"private-source-marker-7f3a"


def _png_with_hidden_metadata(width: int = 8, height: int = 8) -> bytes:
    """One PNG carrying a source iCCP profile, EXIF, text and a private chunk."""
    rows = bytearray()
    for _ in range(height):
        rows.append(0)
        rows.extend(b"\x80" * width)
    header = struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0)
    profile = b"\x00" * 128 + METADATA_MARKER
    iccp = b"private-profile\x00" + b"\x00" + zlib.compress(profile)
    # A minimal little-endian TIFF IFD with one ASCII entry holding the marker.
    exif = (
        b"II*\x00"
        + struct.pack("<I", 8)
        + struct.pack("<H", 1)
        + struct.pack("<HHI", 0x010E, 2, len(METADATA_MARKER) + 1)
        + struct.pack("<I", 26)
        + struct.pack("<I", 0)
        + METADATA_MARKER
        + b"\x00"
    )
    return (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", header)
        + _png_chunk(b"iCCP", iccp)
        + _png_chunk(b"eXIf", exif)
        + _png_chunk(b"tEXt", b"Comment\x00" + METADATA_MARKER)
        + _png_chunk(b"prVt", METADATA_MARKER)
        + _png_chunk(b"IDAT", zlib.compress(bytes(rows), 9))
        + _png_chunk(b"IEND", b"")
    )


def _mp4_box_offsets(data: bytes, path: Sequence[bytes]) -> list[tuple[int, int, int]]:
    """The (offset, size, header) of each box along one nested MP4 path."""
    offsets: list[tuple[int, int, int]] = []
    start, end = 0, len(data)
    for kind in path:
        cursor = start
        found: tuple[int, int, int] | None = None
        while cursor + 8 <= end:
            size = int.from_bytes(data[cursor : cursor + 4], "big")
            header = 8
            if size == 1:
                size = int.from_bytes(data[cursor + 8 : cursor + 16], "big")
                header = 16
            elif size == 0:
                size = end - cursor
            if size < header or cursor + size > end:
                break
            if data[cursor + 4 : cursor + 8] == kind:
                found = (cursor, size, header)
                break
            cursor += size
        if found is None:
            raise AssertionError(f"missing MP4 box {kind!r}")
        offsets.append(found)
        start, end = found[0] + found[2], found[0] + found[1]
    return offsets


def _remove_mp4_box(data: bytes, path: Sequence[bytes]) -> bytes:
    """Remove one box and shrink every ancestor box by its size."""
    offsets = _mp4_box_offsets(data, path)
    offset, size, _ = offsets[-1]
    out = bytearray(data[:offset] + data[offset + size :])
    for ancestor, _, _ in offsets[:-1]:
        current = int.from_bytes(out[ancestor : ancestor + 4], "big")
        out[ancestor : ancestor + 4] = (current - size).to_bytes(4, "big")
    return bytes(out)


def _insert_mp4_box(
    data: bytes, parent: Sequence[bytes], after: bytes, box: bytes
) -> bytes:
    """Insert one box into a container just after a named sibling box."""
    offsets = _mp4_box_offsets(data, parent)
    parent_offset, parent_size, parent_header = offsets[-1]
    cursor, end = parent_offset + parent_header, parent_offset + parent_size
    insert_at: int | None = None
    while cursor + 8 <= end:
        child = int.from_bytes(data[cursor : cursor + 4], "big")
        if data[cursor + 4 : cursor + 8] == after:
            insert_at = cursor + child
            break
        cursor += child
    assert insert_at is not None, f"missing MP4 box {after!r}"
    out = bytearray(data[:insert_at] + box + data[insert_at:])
    for ancestor, _, _ in offsets:
        current = int.from_bytes(out[ancestor : ancestor + 4], "big")
        out[ancestor : ancestor + 4] = (current + len(box)).to_bytes(4, "big")
    return bytes(out)


def _coarse_timestamp_clip(
    data: bytes,
    offsets: Sequence[int],
    *,
    timescale: int = 48,
    delta: int = 2,
) -> bytes:
    """Rewrite a B-frame-free clip onto a coarse 1/48 grid.

    The stts durations still describe an exact 24 fps stream at the new
    timescale (two ticks per frame), so ffprobe keeps both frame rates at 24/1
    and a full decode succeeds even when one composition offset displaces a
    frame's presentation time.
    """
    data = _remove_mp4_box(data, [b"moov", b"trak", b"edts"])
    frames = len(offsets)
    body = bytes([0, 0, 0, 0]) + frames.to_bytes(4, "big")
    for offset in offsets:
        body += (1).to_bytes(4, "big") + offset.to_bytes(4, "big")
    ctts = (len(body) + 8).to_bytes(4, "big") + b"ctts" + body
    data = _insert_mp4_box(
        data,
        [b"moov", b"trak", b"mdia", b"minf", b"stbl"],
        b"stts",
        ctts,
    )
    stts = _mp4_box_offsets(
        data, [b"moov", b"trak", b"mdia", b"minf", b"stbl", b"stts"]
    )[-1]
    assert int.from_bytes(data[stts[0] + 12 : stts[0] + 16], "big") == 1
    mdhd = _mp4_box_offsets(data, [b"moov", b"trak", b"mdia", b"mdhd"])[-1]
    version = data[mdhd[0] + 8]
    timescale_offset = mdhd[0] + (28 if version == 1 else 20)
    out = bytearray(data)
    out[stts[0] + 16 : stts[0] + 20] = frames.to_bytes(4, "big")
    out[stts[0] + 20 : stts[0] + 24] = delta.to_bytes(4, "big")
    out[timescale_offset : timescale_offset + 4] = timescale.to_bytes(4, "big")
    out[timescale_offset + 4 : timescale_offset + 8] = (frames * delta).to_bytes(
        4, "big"
    )
    return bytes(out)


def _displace_presentation_timestamp(
    data: bytes, sample: int, seconds: float
) -> bytes:
    """Keep the nominal timing but shift one sample's composition offset.

    The mp4 sample durations (stts) still describe a perfect 24 fps stream, so
    ffprobe reports both r_frame_rate and avg_frame_rate as 24/1 and a full
    decode exits zero, yet one presented frame jumps away and the next goes
    backwards. The edit list is removed first so the displaced frame is not
    trimmed away as outside the movie duration.
    """
    data = _remove_mp4_box(data, [b"moov", b"trak", b"edts"])
    mdhd = _mp4_box_offsets(data, [b"moov", b"trak", b"mdia", b"mdhd"])[-1]
    mu = data[mdhd[0] + 8]
    timescale_offset = mdhd[0] + (28 if mu == 1 else 20)
    timescale = int.from_bytes(data[timescale_offset : timescale_offset + 4], "big")
    ctts_path = [b"moov", b"trak", b"mdia", b"minf", b"stbl", b"ctts"]
    offsets = _mp4_box_offsets(data, ctts_path)
    offset, size, _ = offsets[-1]
    version = data[offset + 8]
    count = int.from_bytes(data[offset + 12 : offset + 16], "big")
    cursor = offset + 16
    samples: list[int] = []
    for _ in range(count):
        run = int.from_bytes(data[cursor : cursor + 4], "big")
        raw = data[cursor + 4 : cursor + 8]
        value = int.from_bytes(raw, "big") if version == 0 else struct.unpack(">i", raw)[0]
        samples.extend([value] * run)
        cursor += 8
    samples[sample] += int(seconds * timescale)
    body = bytes([version, 0, 0, 0]) + len(samples).to_bytes(4, "big")
    for value in samples:
        body += (1).to_bytes(4) + (
            value.to_bytes(4, "big") if version == 0 else struct.pack(">i", value)
        )
    new_box = (len(body) + 8).to_bytes(4, "big") + b"ctts" + body
    delta = len(new_box) - size
    out = bytearray(data[:offset] + new_box + data[offset + size :])
    for ancestor, _, _ in offsets[:-1]:
        current = int.from_bytes(out[ancestor : ancestor + 4], "big")
        out[ancestor : ancestor + 4] = (current + delta).to_bytes(4, "big")
    return bytes(out)


def _ffmpeg(*args: str, timeout: float = 120) -> None:
    result = subprocess.run(
        [_FFMPEG, "-hide_banner", "-loglevel", "error", "-y", *args],
        capture_output=True,
        timeout=timeout,
        check=False,
    )
    assert result.returncode == 0, result.stderr.decode("utf-8", errors="replace")


@dataclass(frozen=True)
class Media:
    """The synthetic stills and clips every criterion animates or refuses."""

    png: bytes
    jpeg: bytes
    wide_png: bytes
    tall_png: bytes
    clip: bytes
    corrupt_clip: bytes
    wrong_codec_clip: bytes
    wrong_size_clip: bytes
    wrong_rate_clip: bytes
    wrong_count_clip: bytes
    audible_clip: bytes
    irregular_clip: bytes
    coarse_regular_clip: bytes
    coarse_jitter_clip: bytes


def _make_clip(directory: Path, name: str, *args: str) -> bytes:
    target = directory / f"{name}.mp4"
    _ffmpeg(*args, str(target))
    return target.read_bytes()


def _zeroed_mdat(data: bytes) -> bytes:
    """The same container with its media payload replaced by zeros."""
    out = bytearray(data)
    offset = 0
    while offset + 8 <= len(out):
        size = int.from_bytes(out[offset : offset + 4], "big")
        kind = bytes(out[offset + 4 : offset + 8])
        if size < 8:
            break
        if kind == b"mdat":
            for index in range(offset + 8, min(offset + size, len(out))):
                out[index] = 0
        offset += size
    return bytes(out)


@pytest.fixture(scope="module")
def media(tmp_path_factory: pytest.TempPathFactory) -> Media:
    directory = tmp_path_factory.mktemp("motion-media")
    png = _png_bytes(8, 8)
    jpeg_path = directory / "still.jpg"
    png_path = directory / "still.png"
    png_path.write_bytes(png)
    _ffmpeg("-i", str(png_path), str(jpeg_path))
    silent = (
        "-f", "lavfi", "-i", "color=c=gray:s=480x832:r=24:d=3",
        "-frames:v", "49", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast",
    )
    clip = _make_clip(directory, "clip", *silent)
    coarse_base = _make_clip(
        directory,
        "coarse-base",
        "-f", "lavfi", "-i", "color=c=gray:s=480x832:r=24:d=3",
        "-frames:v", "49", "-c:v", "libx264", "-pix_fmt", "yuv420p",
        "-preset", "veryfast", "-bf", "0",
    )
    return Media(
        png=png,
        jpeg=jpeg_path.read_bytes(),
        wide_png=_png_bytes(12_001, 2),
        tall_png=_png_bytes(2, 12_001),
        clip=clip,
        corrupt_clip=_zeroed_mdat(clip),
        wrong_codec_clip=_make_clip(
            directory,
            "wrong-codec",
            "-f", "lavfi", "-i", "color=c=gray:s=480x832:r=24:d=3",
            "-frames:v", "49", "-c:v", "mpeg4",
        ),
        wrong_size_clip=_make_clip(
            directory,
            "wrong-size",
            "-f", "lavfi", "-i", "color=c=gray:s=480x480:r=24:d=3",
            "-frames:v", "49", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast",
        ),
        wrong_rate_clip=_make_clip(
            directory,
            "wrong-rate",
            "-f", "lavfi", "-i", "color=c=gray:s=480x832:r=30:d=3",
            "-frames:v", "49", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast",
        ),
        wrong_count_clip=_make_clip(
            directory,
            "wrong-count",
            "-f", "lavfi", "-i", "color=c=gray:s=480x832:r=24:d=3",
            "-frames:v", "48", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast",
        ),
        audible_clip=_make_clip(
            directory,
            "audible",
            "-f", "lavfi", "-i", "color=c=gray:s=480x832:r=24:d=3",
            "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono",
            "-frames:v", "49", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast",
            "-c:a", "aac", "-shortest",
        ),
        irregular_clip=_displace_presentation_timestamp(
            _make_clip(
                directory,
                "irregular-base",
                "-f", "lavfi", "-i", "color=c=gray:s=480x832:r=24:d=3",
                "-frames:v", "49", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                "-preset", "veryfast",
            ),
            10,
            6.375,
        ),
        coarse_regular_clip=_coarse_timestamp_clip(coarse_base, [2] * 49),
        coarse_jitter_clip=_coarse_timestamp_clip(
            coarse_base, [1 if index == 10 else 2 for index in range(49)]
        ),
    )


# --------------------------------------------------------------------------
# Batch A: the entry point, its flags and the pinned graph
# --------------------------------------------------------------------------


def test_importing_motion_makes_no_transport_call() -> None:
    """AC-1: importing the module opens no connection and spawns no tool."""
    with (
        patch.object(
            urllib.request,
            "build_opener",
            side_effect=AssertionError("network on import"),
        ),
        patch.object(socket, "socket", side_effect=AssertionError("socket on import")),
        patch.object(
            subprocess, "Popen", side_effect=AssertionError("local tool on import")
        ),
    ):
        sys.modules.pop("veyra_worker.motion", None)
        module = importlib.import_module("veyra_worker.motion")
    assert callable(module.main)


@pytest.mark.parametrize(
    "argv",
    [
        [],
        ["extra"],
        ["--force"],
        ["-e"],
        ["--exclusive", "--extra"],
        ["--exclusive", "--exclusive"],
        ["--exclusive=true"],
        ["--exclusive", "in"],
    ],
)
def test_the_cli_refuses_absent_or_unexpected_flags(argv: list[str]) -> None:
    """AC-2: only --exclusive runs; anything else exits 2 with usage first."""
    with services(missing, missing) as (api, comfy):
        code, out, err = run_motion(api, comfy, argv)
    assert code == 2
    assert out == ""
    assert err.startswith("usage:")
    assert "--exclusive" in err
    assert api.requests == []
    assert comfy.requests == []


def test_an_idle_claim_prints_idle_and_skips_comfyui() -> None:
    """AC-3: a null claim prints idle and exits 0 without touching ComfyUI."""
    with services(
        lambda method, path, body: api_envelope(None), missing
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (0, "idle\n", "")
    assert paths_of(api) == [("POST", "/motion-jobs/claim")]
    assert api.requests[0].body == b"{}"
    assert comfy.requests == []


def expected_graph(
    job_id: str = JOB, direction: str = DIRECTION, seed: int = SEED
) -> dict[str, object]:
    """The golden wan22-i2v-v1 graph of one job, written out in full."""
    return {
        "1": {
            "class_type": "UNETLoader",
            "inputs": {
                "unet_name": "wan2.2_ti2v_5B_fp16.safetensors",
                "weight_dtype": "default",
            },
        },
        "2": {
            "class_type": "CLIPLoader",
            "inputs": {
                "clip_name": "umt5_xxl_fp8_e4m3fn_scaled.safetensors",
                "type": "wan",
                "device": "default",
            },
        },
        "3": {
            "class_type": "VAELoader",
            "inputs": {"vae_name": "wan2.2_vae.safetensors"},
        },
        "4": {
            "class_type": "CLIPTextEncode",
            "inputs": {"text": direction, "clip": ["2", 0]},
        },
        "5": {
            "class_type": "CLIPTextEncode",
            "inputs": {"text": NEGATIVE, "clip": ["2", 0]},
        },
        "6": {
            "class_type": "LoadImage",
            "inputs": {"image": f"veyra-{job_id}.png"},
        },
        "7": {
            "class_type": "Wan22ImageToVideoLatent",
            "inputs": {
                "vae": ["3", 0],
                "start_image": ["6", 0],
                "width": 480,
                "height": 832,
                "length": 49,
                "batch_size": 1,
            },
        },
        "8": {
            "class_type": "ModelSamplingSD3",
            "inputs": {"model": ["1", 0], "shift": 8},
        },
        "9": {
            "class_type": "KSampler",
            "inputs": {
                "model": ["8", 0],
                "positive": ["4", 0],
                "negative": ["5", 0],
                "latent_image": ["7", 0],
                "seed": seed,
                "steps": 20,
                "cfg": 5,
                "sampler_name": "uni_pc",
                "scheduler": "simple",
                "denoise": 1,
            },
        },
        "10": {
            "class_type": "VAEDecode",
            "inputs": {"samples": ["9", 0], "vae": ["3", 0]},
        },
        "11": {
            "class_type": "CreateVideo",
            "inputs": {"images": ["10", 0], "fps": 24},
        },
        "12": {
            "class_type": "SaveVideo",
            "inputs": {
                "video": ["11", 0],
                "filename_prefix": f"video/veyra/{job_id}",
                "format": "mp4",
                "codec": "h264",
            },
        },
    }


def test_the_versioned_graph_matches_the_golden_workflow() -> None:
    """AC-8: the workflow graph is the complete pinned wan22-i2v-v1 preset."""
    from veyra_worker import motion_graph

    assert motion_graph.WORKFLOW == WORKFLOW
    assert motion_graph.WORKFLOW_VERSION == 1
    assert motion_graph.image_name(JOB) == UPLOAD_NAME
    assert motion_graph.output_prefix(JOB) == f"video/veyra/{JOB}"
    assert motion_graph.prompt_graph(JOB, DIRECTION, SEED) == expected_graph()


def test_the_graph_builder_carries_the_supplied_seed_direction_and_job() -> None:
    """AC-8: only the seed, direction and job identity change between jobs."""
    from veyra_worker import motion_graph

    other = "77777777-7777-4777-8777-777777777777"
    graph = cast(dict[str, dict[str, object]], motion_graph.prompt_graph(other, "Slow pan left.", 7))
    assert graph["4"]["inputs"] == {"text": "Slow pan left.", "clip": ["2", 0]}
    assert graph["5"]["inputs"] == {"text": NEGATIVE, "clip": ["2", 0]}
    assert graph["6"]["inputs"] == {"image": f"veyra-{other}.png"}
    assert graph["9"]["inputs"]["seed"] == 7  # type: ignore[index]
    assert graph["12"]["inputs"]["filename_prefix"] == f"video/veyra/{other}"  # type: ignore[index]


# --------------------------------------------------------------------------
# Batch B: one job through the whole supervised delivery
# --------------------------------------------------------------------------


def make_claim(
    mime: str = "image/png",
    still_b64: str | None = None,
    **changes: object,
) -> dict[str, object]:
    """One version 1 claim, with only the named fields changed."""
    claim: dict[str, object] = {
        "version": 1,
        "id": JOB,
        "lease": LEASE,
        "workflow": WORKFLOW,
        "direction": DIRECTION,
        "seed": SEED,
        "image": {
            "mime": mime,
            "base64": PNG_B64 if still_b64 is None else still_b64,
        },
    }
    for key, value in changes.items():
        claim[key] = value
    return claim


def public_job(state: str = "ready", **changes: object) -> dict[str, object]:
    """The public job metadata one finish acknowledgement carries."""
    job: dict[str, object] = {
        "id": JOB,
        "revisionId": REVISION,
        "beat": "Hook",
        "sourceAssetId": SOURCE,
        "direction": DIRECTION,
        "seed": SEED,
        "workflow": WORKFLOW,
        "state": state,
        "assetId": None,
    }
    for key, value in changes.items():
        job[key] = value
    return job


def success_history(
    filename: str = OUTPUT_NAME,
    subfolder: str = "video/veyra",
    kind: str = "output",
    node: str = "12",
    **node_extra: object,
) -> dict[str, object]:
    """One successful history entry whose SaveVideo node names one candidate."""
    output: dict[str, object] = {
        "images": [{"filename": filename, "subfolder": subfolder, "type": kind}],
        "animated": [True],
    }
    output.update(node_extra)
    return {
        PROMPT_ID: {
            "outputs": {node: output},
            "status": {"status_str": "success"},
        }
    }


def _claim_payload(reply: Reply) -> dict[str, object]:
    """The claim data of one canned claim reply, when it carries any."""
    try:
        envelope = cast(dict[str, object], json.loads(reply[2]))
    except (ValueError, TypeError):
        return {}
    data = envelope.get("data")
    return cast(dict[str, object], data) if isinstance(data, dict) else {}


def api_responder(claim_reply: Reply, finish_reply: Reply | None = None) -> Responder:
    """The two motion job routes, with one canned claim and finish.

    The acknowledgement reports the very job the canned claim described, so it
    matches unless a test deliberately hands the finish its own reply.
    """
    claimed = _claim_payload(claim_reply)

    def respond(method: str, path: str, body: bytes) -> Reply:
        if method == "POST" and path == "/motion-jobs/claim":
            return claim_reply
        if method == "POST" and path == f"/motion-jobs/{JOB}/finish":
            if finish_reply is not None:
                return finish_reply
            payload = cast(dict[str, object], json.loads(body))
            state = "failed" if payload.get("clipBase64") is None else "ready"
            return api_envelope(
                public_job(
                    state,
                    direction=claimed.get("direction", DIRECTION),
                    seed=claimed.get("seed", SEED),
                )
            )
        return raw_reply(404, b"missing")

    return respond


def comfy_responder(
    clip: bytes,
    *,
    upload_reply: Reply | None = None,
    prompt_reply: Reply | None = None,
    history_reply: Reply | None = None,
    history_replies: list[Reply] | None = None,
    view_reply: Reply | None = None,
) -> Responder:
    """The four ComfyUI exchanges one job makes, in the order it makes them."""
    pending = list(history_replies) if history_replies is not None else None

    def respond(method: str, path: str, body: bytes) -> Reply:
        if method == "POST" and path == "/upload/image":
            if upload_reply is not None:
                return upload_reply
            return comfy_json({"name": UPLOAD_NAME, "type": "input", "subfolder": ""})
        if method == "POST" and path == "/prompt":
            if prompt_reply is not None:
                return prompt_reply
            return comfy_json({"prompt_id": PROMPT_ID})
        if method == "GET" and path == f"/history/{PROMPT_ID}":
            if pending is not None:
                if len(pending) > 1:
                    return pending.pop(0)
                return pending[0]
            if history_reply is not None:
                return history_reply
            return comfy_json(success_history())
        if method == "GET" and path.startswith("/view?"):
            if view_reply is not None:
                return view_reply
            return 200, {"Content-Type": "video/mp4"}, clip
        return raw_reply(404, b"missing")

    return respond


def finishes_of(api: Server) -> list[Request]:
    return [
        request for request in api.requests if request.path == f"/motion-jobs/{JOB}/finish"
    ]


def assert_one_null_finish(api: Server) -> None:
    finishes = finishes_of(api)
    assert len(finishes) == 1
    assert body_json(finishes[0]) == {"lease": LEASE, "clipBase64": None}


def upload_parts(request: Request) -> dict[str, tuple[str | None, bytes]]:
    """The named parts of one multipart upload, each with its own file name."""
    content_type = request.headers.get("content-type", "")
    assert content_type.startswith("multipart/form-data; boundary=")
    boundary = content_type.split("boundary=", 1)[1].encode("ascii")
    parts: dict[str, tuple[str | None, bytes]] = {}
    for chunk in request.body.split(b"--" + boundary)[1:]:
        if chunk.startswith(b"--"):
            continue
        assert chunk.startswith(b"\r\n")
        head, _, content = chunk[2:].partition(b"\r\n\r\n")
        assert content.endswith(b"\r\n")
        disposition = next(
            line
            for line in head.split(b"\r\n")
            if line.lower().startswith(b"content-disposition:")
        ).decode("utf-8")
        name = re.search(r'name="([^"]*)"', disposition)
        file_name = re.search(r'filename="([^"]*)"', disposition)
        assert name is not None
        parts[name.group(1)] = (file_name.group(1) if file_name else None, content[:-2])
    return parts


def png_chunk_types(data: bytes) -> list[str]:
    """The chunk tags of one PNG file, in file order."""
    assert data.startswith(b"\x89PNG\r\n\x1a\n")
    tags: list[str] = []
    offset = 8
    while offset + 8 <= len(data):
        size = int.from_bytes(data[offset : offset + 4], "big")
        tags.append(data[offset + 4 : offset + 8].decode("latin1"))
        offset += 12 + size
    return tags


def test_one_valid_claim_runs_upload_prompt_history_view_and_finish(
    media: Media,
) -> None:
    """AC-4: one claim travels the whole delivery and prints ready."""
    with services(
        api_responder(api_envelope(make_claim())), comfy_responder(media.clip)
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (0, "ready\n", "")
    assert paths_of(api) == [
        ("POST", "/motion-jobs/claim"),
        ("POST", f"/motion-jobs/{JOB}/finish"),
    ]
    assert paths_of(comfy)[:3] == [
        ("POST", "/upload/image"),
        ("POST", "/prompt"),
        ("GET", f"/history/{PROMPT_ID}"),
    ]
    assert len(comfy.requests) == 4
    view = comfy.requests[3]
    assert view.path.startswith("/view?")
    assert urllib.parse.parse_qs(
        urllib.parse.urlsplit(view.path).query, strict_parsing=True
    ) == {"filename": [OUTPUT_NAME], "subfolder": ["video/veyra"], "type": ["output"]}
    assert body_json(api.requests[1]) == {
        "lease": LEASE,
        "clipBase64": base64.b64encode(media.clip).decode("ascii"),
    }


def test_the_prompt_submits_the_complete_pinned_graph(media: Media) -> None:
    """AC-8: the one prompt carries the whole pinned graph of this job."""
    claim = make_claim(seed=7, direction="Slow pan left.")
    with services(
        api_responder(api_envelope(claim)), comfy_responder(media.clip)
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (0, "ready\n", "")
    prompts = [request for request in comfy.requests if request.path == "/prompt"]
    assert len(prompts) == 1
    assert body_json(prompts[0]) == {
        "prompt": expected_graph(direction="Slow pan left.", seed=7)
    }


BAD_CLAIMS: list[object] = [
    "claim",
    [],
    make_claim(version=2),
    make_claim(version=True),
    make_claim(version=1.0),
    {key: value for key, value in make_claim().items() if key != "lease"},
    {**make_claim(), "extra": True},
    make_claim(id="not-a-uuid"),
    make_claim(id="AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA"),
    make_claim(lease="not-a-lease"),
    make_claim(lease="BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB"),
    make_claim(workflow="wan22-i2v-v2"),
    make_claim(workflow=None),
    make_claim(direction=""),
    make_claim(direction="   "),
    make_claim(direction="a" * 501),
    make_claim(direction="bad\x00direction"),
    make_claim(direction="lone\ud800surrogate"),
    make_claim(direction=7),
    make_claim(seed=-1),
    make_claim(seed=2147483648),
    make_claim(seed=42.0),
    make_claim(seed=True),
    make_claim(seed="42"),
    make_claim(image=None),
    make_claim(image={"mime": "image/png"}),
    make_claim(image={"mime": "image/png", "base64": PNG_B64, "extra": 1}),
    make_claim(image={"mime": "video/mp4", "base64": PNG_B64}),
    make_claim(image={"mime": "image/gif", "base64": PNG_B64}),
    make_claim(image={"mime": "image/png", "base64": ""}),
    make_claim(image={"mime": "image/png", "base64": "YWJjZA"}),
    make_claim(image={"mime": "image/png", "base64": "YR=="}),
    make_claim(image={"mime": "image/png", "base64": PNG_B64 + "\n"}),
    make_claim(image={"mime": "image/png", "base64": "----_w=="}),
]


@pytest.mark.parametrize("bad_claim", BAD_CLAIMS)
def test_a_malformed_or_unsupported_claim_never_uploads(
    bad_claim: object, media: Media
) -> None:
    """AC-5: a refused claim is reported once, with nothing sent to ComfyUI."""
    with services(
        api_responder(api_envelope(bad_claim)), comfy_responder(media.clip)
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (1, "", "motion failed\n")
    assert comfy.requests == []
    assert paths_of(api) == [("POST", "/motion-jobs/claim")]


def test_boundary_directions_and_seeds_are_accepted(media: Media) -> None:
    """AC-5: a 500 code point direction and the largest seed are still valid."""
    direction = "\U0001f3a5" * 500
    claim = make_claim(direction=direction, seed=2147483647)
    with services(
        api_responder(api_envelope(claim)), comfy_responder(media.clip)
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (0, "ready\n", "")
    prompts = [request for request in comfy.requests if request.path == "/prompt"]
    assert body_json(prompts[0]) == {
        "prompt": expected_graph(direction=direction, seed=2147483647)
    }


@pytest.mark.parametrize(
    ("mime", "still_b64"),
    [
        ("image/png", base64.b64encode(b"RIFF not an image").decode("ascii")),
        ("image/jpeg", base64.b64encode(b"RIFF not an image").decode("ascii")),
    ],
)
def test_a_still_that_is_not_the_declared_format_never_uploads(
    mime: str, still_b64: str, media: Media
) -> None:
    """AC-6: a still whose own bytes are not its MIME type is refused."""
    claim = make_claim(mime=mime, still_b64=still_b64)
    with services(
        api_responder(api_envelope(claim)), comfy_responder(media.clip)
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (1, "", "motion failed\n")
    assert comfy.requests == []
    assert_one_null_finish(api)


def test_a_png_claim_with_jpeg_bytes_never_uploads(media: Media) -> None:
    """AC-6: the declared MIME must agree with the bytes that arrived."""
    claim = make_claim(
        mime="image/png", still_b64=base64.b64encode(media.jpeg).decode("ascii")
    )
    with services(
        api_responder(api_envelope(claim)), comfy_responder(media.clip)
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (1, "", "motion failed\n")
    assert comfy.requests == []
    assert_one_null_finish(api)


def test_a_jpeg_claim_with_png_bytes_never_uploads(media: Media) -> None:
    """AC-6: a JPEG claim carrying PNG bytes is refused the same way."""
    claim = make_claim(mime="image/jpeg", still_b64=PNG_B64)
    with services(
        api_responder(api_envelope(claim)), comfy_responder(media.clip)
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (1, "", "motion failed\n")
    assert comfy.requests == []
    assert_one_null_finish(api)


@pytest.mark.parametrize("which", ["wide", "tall"])
def test_a_still_beyond_the_pixel_limit_never_uploads(which: str, media: Media) -> None:
    """AC-6: a still past 12000 pixels on either axis is refused before upload."""
    still = media.wide_png if which == "wide" else media.tall_png
    claim = make_claim(still_b64=base64.b64encode(still).decode("ascii"))
    with services(
        api_responder(api_envelope(claim)), comfy_responder(media.clip)
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (1, "", "motion failed\n")
    assert comfy.requests == []
    assert_one_null_finish(api)


def test_a_still_at_the_pixel_limit_is_still_animated(media: Media) -> None:
    """AC-6: exactly 12000 pixels on an axis is inside the limit."""
    still = _png_bytes(12_000, 2, text=None)
    claim = make_claim(still_b64=base64.b64encode(still).decode("ascii"))
    with services(
        api_responder(api_envelope(claim)), comfy_responder(media.clip)
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (0, "ready\n", "")
    assert paths_of(comfy)[0] == ("POST", "/upload/image")


def _detailed_photo(directory: Path, width: int, height: int) -> bytes:
    """One noisy JPEG whose full-size PNG would be far past ten mebibytes."""
    path = directory / "photo.jpg"
    _ffmpeg(
        "-f", "lavfi",
        "-i", f"color=c=gray:s={width}x{height},noise=alls=14:allf=t",
        "-frames:v", "1", "-q:v", "8", str(path),
    )
    return path.read_bytes()


@pytest.mark.parametrize(
    ("width", "height"), [(3024, 4032), (4284, 5712), (8064, 6048)]
)
def test_a_detailed_phone_photo_is_scaled_to_fit_the_upload(
    width: int, height: int, media: Media, tmp_path: Path
) -> None:
    """AC-6/AC-7: a 12, 24 or 48 megapixel photo uploads as one bounded PNG."""
    photo = _detailed_photo(tmp_path, width, height)
    assert len(photo) < 10 * 1024 * 1024
    claim = make_claim(
        mime="image/jpeg", still_b64=base64.b64encode(photo).decode("ascii")
    )
    with services(
        api_responder(api_envelope(claim)), comfy_responder(media.clip)
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (0, "ready\n", "")
    upload = next(
        request for request in comfy.requests if request.path == "/upload/image"
    )
    uploaded = upload_parts(upload)["image"][1]
    assert len(uploaded) <= 10 * 1024 * 1024
    codec, sent_width, sent_height = _probe_still(uploaded)
    assert codec == "png"
    # Still larger than the 480 x 832 clip, and the same shape as the source.
    assert sent_width >= 480 and sent_height >= 832
    assert sent_width / sent_height == pytest.approx(width / height, rel=0.002)


def test_a_still_past_the_total_pixel_limit_never_uploads(
    media: Media, tmp_path: Path
) -> None:
    """AC-6: both axes may be allowed while the whole picture is not."""
    path = tmp_path / "huge.jpg"
    _ffmpeg(
        "-f", "lavfi", "-i", "color=c=gray:s=8000x6400",
        "-frames:v", "1", "-q:v", "31", str(path),
    )
    claim = make_claim(
        mime="image/jpeg",
        still_b64=base64.b64encode(path.read_bytes()).decode("ascii"),
    )
    with services(
        api_responder(api_envelope(claim)), comfy_responder(media.clip)
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (1, "", "motion failed\n")
    assert comfy.requests == []
    assert_one_null_finish(api)


def test_an_oversized_still_never_uploads(media: Media) -> None:
    """AC-6: a still past the ten mebibyte limit is refused before upload."""
    oversized = b"\x89PNG\r\n\x1a\n" + b"\x00" * (10 * 1024 * 1024)
    claim = make_claim(still_b64=base64.b64encode(oversized).decode("ascii"))
    with services(
        api_responder(api_envelope(claim)), comfy_responder(media.clip)
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (1, "", "motion failed\n")
    assert comfy.requests == []
    assert_one_null_finish(api)


def test_the_upload_is_one_metadata_free_png_named_for_the_job(
    media: Media,
) -> None:
    """AC-7: one PNG frame, stripped of source metadata, under the job name."""
    assert b"private-source-marker-7f3a" in PNG_BYTES
    with services(
        api_responder(api_envelope(make_claim())), comfy_responder(media.clip)
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (0, "ready\n", "")
    uploads = [request for request in comfy.requests if request.path == "/upload/image"]
    assert len(uploads) == 1
    parts = upload_parts(uploads[0])
    assert parts["image"][0] == UPLOAD_NAME
    assert parts["type"] == (None, b"input")
    assert parts["overwrite"] == (None, b"false")
    uploaded = parts["image"][1]
    assert uploaded.startswith(b"\x89PNG\r\n\x1a\n")
    assert b"private-source-marker-7f3a" not in uploaded
    assert not {"tEXt", "iTXt", "zTXt"} & set(png_chunk_types(uploaded))
    assert _probe_still(uploaded) == ("png", 8, 8)


def test_the_upload_drops_a_source_colour_profile_exif_text_and_private_chunks(
    media: Media,
) -> None:
    """AC-7: frame side data such as an ICC profile or EXIF never leaves."""
    rich = _png_with_hidden_metadata()
    assert b"iCCP" in rich and b"eXIf" in rich and METADATA_MARKER in rich
    claim = make_claim(still_b64=base64.b64encode(rich).decode("ascii"))
    with services(
        api_responder(api_envelope(claim)), comfy_responder(media.clip)
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (0, "ready\n", "")
    uploads = [request for request in comfy.requests if request.path == "/upload/image"]
    assert len(uploads) == 1
    uploaded = upload_parts(uploads[0])["image"][1]
    assert uploaded.startswith(b"\x89PNG\r\n\x1a\n")
    tags = set(png_chunk_types(uploaded))
    assert tags <= {"IHDR", "PLTE", "IDAT", "IEND"}, tags
    assert not {"iCCP", "eXIf", "tEXt", "iTXt", "zTXt", "prVt"} & tags
    assert METADATA_MARKER not in uploaded
    assert _probe_still(uploaded) == ("png", 8, 8)


def test_a_transparent_indexed_still_keeps_its_pixels(media: Media) -> None:
    """AC-7/B13: tRNS transparency survives the sanitizer as decoded pixels."""
    indexed = _indexed_transparent_png()
    source_pixels = _decode_rgba(indexed)
    assert len(source_pixels) == 4 * 4
    assert any(
        source_pixels[index] == 0 for index in range(3, len(source_pixels), 4)
    ), "the fixture carries a fully transparent pixel"
    claim = make_claim(still_b64=base64.b64encode(indexed).decode("ascii"))
    with services(
        api_responder(api_envelope(claim)), comfy_responder(media.clip)
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (0, "ready\n", "")
    upload = next(
        request for request in comfy.requests if request.path == "/upload/image"
    )
    uploaded = upload_parts(upload)["image"][1]
    assert _decode_rgba(uploaded) == source_pixels


def _probe_still(data: bytes) -> tuple[str, int, int]:
    """Probe one uploaded still with the local ffprobe, forcing the PNG demuxer."""
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "probe.png"
        path.write_bytes(data)
        result = subprocess.run(
            [
                _FFPROBE, "-v", "error", "-protocol_whitelist", "file",
                "-f", "png_pipe", "-show_entries",
                "stream=codec_name,width,height", "-of", "json", str(path),
            ],
            capture_output=True,
            timeout=30,
            check=True,
        )
    info = json.loads(result.stdout)
    stream = info["streams"][0]
    return stream["codec_name"], stream["width"], stream["height"]


def test_a_jpeg_still_is_uploaded_as_a_sanitized_png(media: Media) -> None:
    """AC-7: a JPEG source becomes one PNG frame, never the original bytes."""
    claim = make_claim(
        mime="image/jpeg", still_b64=base64.b64encode(media.jpeg).decode("ascii")
    )
    with services(
        api_responder(api_envelope(claim)), comfy_responder(media.clip)
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (0, "ready\n", "")
    upload = next(
        request for request in comfy.requests if request.path == "/upload/image"
    )
    parts = upload_parts(upload)
    assert parts["image"][0] == UPLOAD_NAME
    uploaded = parts["image"][1]
    assert uploaded.startswith(b"\x89PNG\r\n\x1a\n")
    assert _probe_still(uploaded) == ("png", 8, 8)


@pytest.mark.parametrize(
    "upload_reply",
    [
        comfy_json({"name": "renamed.png", "type": "input", "subfolder": ""}),
        comfy_json({"name": f"veyra-{JOB}.png", "type": "temp", "subfolder": ""}),
        comfy_json({"name": f"veyra-{JOB}.png", "type": "input", "subfolder": "sub"}),
        comfy_json({"name": f"veyra-{JOB}.png", "type": "input"}),
        comfy_json({"name": f"../veyra-{JOB}.png", "type": "input", "subfolder": ""}),
        comfy_json(["not", "an", "object"]),
    ],
)
def test_a_renamed_or_misfiled_upload_reply_is_refused(
    upload_reply: Reply, media: Media
) -> None:
    """AC-7: only the exact uploaded name, input type and empty subfolder pass."""
    with services(
        api_responder(api_envelope(make_claim())),
        comfy_responder(media.clip, upload_reply=upload_reply),
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (1, "", "motion failed\n")
    assert paths_of(comfy) == [("POST", "/upload/image")]
    assert_one_null_finish(api)


def test_pending_history_polls_every_two_seconds_and_submits_once(
    media: Media,
) -> None:
    """AC-4: pending polls wait two seconds each and never resubmit the prompt."""
    clock = FakeClock()
    replies = [
        comfy_json({}),
        comfy_json({PROMPT_ID: {"status": {"status_str": "pending"}}}),
        comfy_json(success_history()),
    ]
    with services(
        api_responder(api_envelope(make_claim())),
        comfy_responder(media.clip, history_replies=replies),
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy, clock=clock)
    assert (code, out, err) == (0, "ready\n", "")
    assert clock.sleeps == [2.0, 2.0]
    assert len([r for r in comfy.requests if r.path == "/prompt"]) == 1
    history = [r for r in comfy.requests if r.path == f"/history/{PROMPT_ID}"]
    assert len(history) == 3


def test_an_exhausted_work_budget_reports_null_once(media: Media) -> None:
    """AC-11: a job that never finishes stops at the fifteen minute budget."""
    clock = FakeClock()
    with services(
        api_responder(api_envelope(make_claim())),
        comfy_responder(media.clip, history_reply=comfy_json({})),
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy, clock=clock)
    assert (code, out, err) == (1, "", "motion failed\n")
    assert_one_null_finish(api)
    assert clock.sleeps == [2.0] * 450
    assert clock.now - clock.start == 900.0
    assert len([r for r in comfy.requests if r.path == "/prompt"]) == 1
    assert len([r for r in comfy.requests if r.path == f"/history/{PROMPT_ID}"]) == 450


@pytest.mark.parametrize(
    "acknowledgement",
    [
        api_envelope(public_job("failed")),
        api_envelope(public_job("running")),
        api_envelope(public_job("queued")),
        api_envelope(public_job("failed", assetId=SOURCE)),
    ],
)
def test_the_finish_acknowledgement_must_report_the_expected_state(
    acknowledgement: Reply, media: Media
) -> None:
    """AC-15: a finish whose reported state is not the one submitted is refused."""
    with services(
        api_responder(api_envelope(make_claim()), acknowledgement),
        comfy_responder(media.clip),
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (1, "", "motion failed\n")
    assert len(finishes_of(api)) == 1


def test_a_matching_ready_acknowledgement_prints_ready(media: Media) -> None:
    """AC-4: the exact ready acknowledgement of the submitted job prints ready."""
    acknowledgement = api_envelope(public_job("ready"))
    with services(
        api_responder(api_envelope(make_claim()), acknowledgement),
        comfy_responder(media.clip),
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (0, "ready\n", "")
    assert len(finishes_of(api)) == 1


@pytest.mark.parametrize(
    "failure",
    [
        "history-error",
        "prompt-500",
        "upload-500",
        "view-404",
        "malformed-history",
        "prompt-html",
    ],
)
def test_a_known_generation_failure_reports_null_once(
    failure: str, media: Media
) -> None:
    """AC-13: a known failure reports null once and prints only the sanitized word."""
    marker = "PRIVATE-UPSTREAM-DIAGNOSTIC-MARKER-7f3a"
    comfy_kwargs: dict[str, object] = {}
    if failure == "history-error":
        comfy_kwargs["history_reply"] = comfy_json(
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
    elif failure == "prompt-500":
        comfy_kwargs["prompt_reply"] = raw_reply(500, marker.encode())
    elif failure == "prompt-html":
        comfy_kwargs["prompt_reply"] = raw_reply(
            200, f"<html>{marker}</html>".encode(), "text/html"
        )
    elif failure == "upload-500":
        comfy_kwargs["upload_reply"] = raw_reply(500, marker.encode())
    elif failure == "view-404":
        comfy_kwargs["view_reply"] = raw_reply(404, marker.encode())
    elif failure == "malformed-history":
        comfy_kwargs["history_reply"] = raw_reply(
            200, marker.encode(), "application/json"
        )
    with services(
        api_responder(api_envelope(make_claim())),
        comfy_responder(media.clip, **comfy_kwargs),  # type: ignore[arg-type]
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (1, "", "motion failed\n")
    assert marker not in out
    assert marker not in err
    assert_one_null_finish(api)


def test_an_unwritable_temporary_directory_reports_null_once(media: Media) -> None:
    """AC-13: a setup failure after claim reports null once and releases the attempt."""
    module = importlib.import_module("veyra_worker.motion")
    with (
        services(
            api_responder(api_envelope(make_claim())),
            comfy_responder(media.clip),
        ) as (api, comfy),
        patch.object(module.tempfile, "mkdtemp", side_effect=OSError("no temp")),
        patch.object(module.shutil, "rmtree") as cleanup,
    ):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (1, "", "motion failed\n")
    assert comfy.requests == []
    assert_one_null_finish(api)
    assert cleanup.call_count == 0, "no directory was initialized to clean up"


@pytest.mark.parametrize(
    "mode", ["prompt-dropped", "prompt-truncated", "finish-dropped", "finish-extra-key"]
)
def test_an_ambiguous_prompt_or_finish_is_never_repeated(
    mode: str, media: Media
) -> None:
    """AC-14: an unanswered prompt or finish is reported once and never resent."""
    comfy_kwargs: dict[str, object] = {}
    finish_reply: Reply | None = None
    if mode == "prompt-dropped":
        comfy_kwargs["prompt_reply"] = (0, {}, b"")
    elif mode == "prompt-truncated":
        comfy_kwargs["prompt_reply"] = api_envelope(None)
    elif mode == "finish-dropped":
        finish_reply = (0, {}, b"")
    else:
        finish_reply = (
            200,
            {"Content-Type": "application/json"},
            b'{"ret":0,"data":' + json.dumps(public_job("ready")).encode() + b',"extra":1}',
        )
    with services(
        api_responder(api_envelope(make_claim()), finish_reply),
        comfy_responder(media.clip, **comfy_kwargs),  # type: ignore[arg-type]
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (1, "", "motion failed\n")
    assert len([r for r in comfy.requests if r.path == "/prompt"]) == 1
    finishes = finishes_of(api)
    assert len(finishes) == 1
    if mode in ("finish-dropped", "finish-extra-key"):
        assert body_json(finishes[0])["clipBase64"] == base64.b64encode(media.clip).decode("ascii")
    else:
        assert body_json(finishes[0]) == {"lease": LEASE, "clipBase64": None}


# --------------------------------------------------------------------------
# Batch C: the hostile answer, the bounded reply and the pinned candidate
# --------------------------------------------------------------------------

# One byte every 200 ms: never a pause a socket timeout could fire on, yet far
# more than ten seconds of body in total.
_TRICKLE_PAUSE = 0.2
_TRICKLE_SECONDS = 25.0


class _TrickleHandler(http.server.BaseHTTPRequestHandler):
    """Answers the upload and the prompt, then trickles the history forever."""

    def do_GET(self) -> None:
        self._handle()

    def do_POST(self) -> None:
        self._handle()

    def _handle(self) -> None:
        server = cast(Server, self.server)
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length) if length else b""
        server.requests.append(Request(self.command, self.path, raw))
        if self.path == "/history/" + PROMPT_ID:
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            # More bytes than are ever sent, so no body ever completes.
            self.send_header("Content-Length", "10000000")
            self.end_headers()
            stop = time.monotonic() + _TRICKLE_SECONDS
            try:
                while time.monotonic() < stop:
                    self.wfile.write(b" ")
                    self.wfile.flush()
                    time.sleep(_TRICKLE_PAUSE)
            except OSError:
                return
            return
        status, headers, payload = server.responder(self.command, self.path, raw)
        try:
            self.send_response(status)
            for name, value in headers.items():
                self.send_header(name, value)
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
        except (BrokenPipeError, ConnectionResetError, OSError):
            return

    def log_message(self, format: str, *args: object) -> None:
        return None


@contextmanager
def trickling(responder: Responder) -> Iterator[Server]:
    server = Server(responder, _TrickleHandler)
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


@pytest.mark.parametrize(
    "target", ["claim", "upload", "prompt", "history", "view", "finish"]
)
def test_no_http_redirect_is_followed_on_either_origin(
    target: str, media: Media
) -> None:
    """AC-9: a redirect at any exchange is refused, never followed."""
    claim_reply = redirect() if target == "claim" else api_envelope(make_claim())
    finish_reply = redirect() if target == "finish" else None
    comfy_kwargs: dict[str, object] = {}
    if target == "upload":
        comfy_kwargs["upload_reply"] = redirect()
    elif target == "prompt":
        comfy_kwargs["prompt_reply"] = redirect()
    elif target == "history":
        comfy_kwargs["history_reply"] = redirect()
    elif target == "view":
        comfy_kwargs["view_reply"] = redirect()
    with services(
        api_responder(claim_reply, finish_reply),
        comfy_responder(media.clip, **comfy_kwargs),  # type: ignore[arg-type]
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (1, "", "motion failed\n")
    assert all(request.path != "/followed" for request in api.requests)
    assert all(request.path != "/followed" for request in comfy.requests)
    expected = {
        "claim": [],
        "upload": [("POST", "/upload/image")],
        "prompt": [("POST", "/upload/image"), ("POST", "/prompt")],
        "history": [
            ("POST", "/upload/image"),
            ("POST", "/prompt"),
            ("GET", f"/history/{PROMPT_ID}"),
        ],
        "view": [
            ("POST", "/upload/image"),
            ("POST", "/prompt"),
            ("GET", f"/history/{PROMPT_ID}"),
        ],
        "finish": [
            ("POST", "/upload/image"),
            ("POST", "/prompt"),
            ("GET", f"/history/{PROMPT_ID}"),
        ],
    }[target]
    assert paths_of(comfy)[: len(expected)] == expected
    if target != "claim":
        assert paths_of(api) == [
            ("POST", "/motion-jobs/claim"),
            ("POST", f"/motion-jobs/{JOB}/finish"),
        ]


def test_environment_proxies_are_ignored_on_both_origins(media: Media) -> None:
    """AC-9: ambient proxy variables never see a claim, a lease or a prompt."""
    proxy = "http://proxy.invalid:8888"
    with (
        services(
            api_responder(api_envelope(make_claim())), comfy_responder(media.clip)
        ) as (api, comfy),
        patch.dict(
            os.environ,
            {
                "HTTP_PROXY": proxy,
                "http_proxy": proxy,
                "HTTPS_PROXY": proxy,
                "https_proxy": proxy,
                "ALL_PROXY": proxy,
                "all_proxy": proxy,
            },
            clear=False,
        ),
    ):
        os.environ.pop("NO_PROXY", None)
        os.environ.pop("no_proxy", None)
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (0, "ready\n", "")
    assert paths_of(api) == [
        ("POST", "/motion-jobs/claim"),
        ("POST", f"/motion-jobs/{JOB}/finish"),
    ]
    assert len(comfy.requests) == 4


@pytest.mark.parametrize(
    "prompt_reply",
    [
        comfy_json({"prompt_id": "not-a-uuid"}),
        comfy_json({"prompt_id": ""}),
        comfy_json({"prompt_id": 7}),
        comfy_json({"prompt_id": None}),
        comfy_json({}),
        comfy_json(["prompt"]),
        comfy_json({"prompt_id": f"{PROMPT_ID}/extra"}),
        comfy_json({"prompt_id": f"../{PROMPT_ID}"}),
    ],
)
def test_a_malformed_prompt_id_is_refused_before_any_poll(
    prompt_reply: Reply, media: Media
) -> None:
    """AC-10: a prompt answer that names no valid prompt never reaches history."""
    with services(
        api_responder(api_envelope(make_claim())),
        comfy_responder(media.clip, prompt_reply=prompt_reply),
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (1, "", "motion failed\n")
    assert paths_of(comfy) == [("POST", "/upload/image"), ("POST", "/prompt")]
    assert_one_null_finish(api)


def test_an_unrelated_node_output_is_never_fetched(media: Media) -> None:
    """AC-10: only the pinned SaveVideo node names the candidate of this job."""
    unrelated = {
        "9": {
            "images": [
                {
                    "filename": f"{JOB}_00009_.mp4",
                    "subfolder": "video/veyra",
                    "type": "output",
                }
            ]
        }
    }
    history = {
        PROMPT_ID: {
            "outputs": unrelated,
            "status": {"status_str": "success"},
        }
    }
    with services(
        api_responder(api_envelope(make_claim())),
        comfy_responder(media.clip, history_reply=comfy_json(history)),
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (1, "", "motion failed\n")
    assert not any(request.path.startswith("/view") for request in comfy.requests)
    assert_one_null_finish(api)


def test_only_the_save_node_candidate_is_fetched_beside_unrelated_outputs(
    media: Media,
) -> None:
    """AC-10: an unrelated node output beside the pinned one is ignored."""
    history = success_history()
    entry = cast(dict[str, object], history[PROMPT_ID])
    outputs = cast(dict[str, object], entry["outputs"])
    outputs["9"] = {
        "images": [
            {"filename": "decoy.mp4", "subfolder": "video/veyra", "type": "output"}
        ]
    }
    with services(
        api_responder(api_envelope(make_claim())),
        comfy_responder(media.clip, history_reply=comfy_json(history)),
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (0, "ready\n", "")
    views = [request for request in comfy.requests if request.path.startswith("/view")]
    assert len(views) == 1
    assert urllib.parse.parse_qs(
        urllib.parse.urlsplit(views[0].path).query, strict_parsing=True
    )["filename"] == [OUTPUT_NAME]


@pytest.mark.parametrize(
    ("filename", "subfolder", "kind"),
    [
        ("../other.mp4", "video/veyra", "output"),
        ("/etc/passwd.mp4", "video/veyra", "output"),
        ("a/b.mp4", "video/veyra", "output"),
        ("a\\b.mp4", "video/veyra", "output"),
        ("..", "video/veyra", "output"),
        ("C:\\clip.mp4", "video/veyra", "output"),
        ("other.mp4", "video/veyra", "output"),
        (f"{JOB}_00001_.mov", "video/veyra", "output"),
        (f"{JOB}_abc.mp4", "video/veyra", "output"),
        (f"{JOB}_00001_.mp4.exe", "video/veyra", "output"),
        (f"x{JOB}_00001_.mp4", "video/veyra", "output"),
        (f"{JOB}_00001_.mp4\x00.mp4", "video/veyra", "output"),
        (OUTPUT_NAME, "other", "output"),
        (OUTPUT_NAME, "video/veyra/../other", "output"),
        (OUTPUT_NAME, "video", "output"),
        (OUTPUT_NAME, "video/veyra/", "output"),
        (OUTPUT_NAME, "", "output"),
        (OUTPUT_NAME, "video/veyra", "temp"),
        (OUTPUT_NAME, "video/veyra", "input"),
    ],
)
def test_an_unsafe_or_unrelated_candidate_path_is_refused(
    filename: str, subfolder: str, kind: str, media: Media
) -> None:
    """AC-10: an unsafe path, subfolder or output type is never fetched."""
    with services(
        api_responder(api_envelope(make_claim())),
        comfy_responder(
            media.clip,
            history_reply=comfy_json(success_history(filename, subfolder, kind)),
        ),
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (1, "", "motion failed\n")
    assert paths_of(comfy) == [
        ("POST", "/upload/image"),
        ("POST", "/prompt"),
        ("GET", f"/history/{PROMPT_ID}"),
    ]
    assert_one_null_finish(api)


@pytest.mark.parametrize(
    "entry",
    [
        {
            "images": [
                {"filename": OUTPUT_NAME, "subfolder": "video/veyra", "type": "output"},
                {"filename": "second.mp4", "subfolder": "video/veyra", "type": "output"},
            ]
        },
        {"images": []},
        {"images": "not-a-list"},
        {"animated": [True]},
        {"images": [f"{JOB}_00001_.mp4"]},
        {"images": [{"filename": OUTPUT_NAME, "subfolder": "video/veyra"}]},
    ],
)
def test_multiple_or_missing_candidates_are_refused(
    entry: dict[str, object], media: Media
) -> None:
    """AC-10: a node that names no single usable candidate is refused."""
    history = {
        PROMPT_ID: {
            "outputs": {"12": entry},
            "status": {"status_str": "success"},
        }
    }
    with services(
        api_responder(api_envelope(make_claim())),
        comfy_responder(media.clip, history_reply=comfy_json(history)),
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (1, "", "motion failed\n")
    assert not any(request.path.startswith("/view") for request in comfy.requests)
    assert_one_null_finish(api)


def test_a_history_reply_past_one_mebibyte_is_refused(media: Media) -> None:
    """AC-11: a ComfyUI JSON reply past one mebibyte is refused unread."""
    body = json.dumps(success_history(), separators=(",", ":")).encode()
    padded = (
        200,
        {"Content-Type": "application/json"},
        body + b" " * (1024 * 1024 + 1 - len(body)),
    )
    with services(
        api_responder(api_envelope(make_claim())),
        comfy_responder(media.clip, history_reply=padded),
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (1, "", "motion failed\n")
    assert_one_null_finish(api)


def test_a_view_reply_past_ten_mebibytes_is_refused(media: Media) -> None:
    """AC-11: a media reply past ten mebibytes is refused unread."""
    oversized = media.clip + b"\x00" * (10 * 1024 * 1024 + 1 - len(media.clip))
    with services(
        api_responder(api_envelope(make_claim())),
        comfy_responder(
            media.clip, view_reply=(200, {"Content-Type": "video/mp4"}, oversized)
        ),
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (1, "", "motion failed\n")
    assert_one_null_finish(api)


def test_a_claim_reply_past_sixteen_mebibytes_is_refused(media: Media) -> None:
    """AC-11: an API envelope past the base64 allowance is refused unread."""
    body = json.dumps({"ret": 0, "data": make_claim()}, separators=(",", ":")).encode()
    padded = (
        200,
        {"Content-Type": "application/json"},
        body + b" " * (16 * 1024 * 1024 + 1 - len(body)),
    )
    with services(
        lambda method, path, body: padded, comfy_responder(media.clip)
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (1, "", "motion failed\n")
    assert comfy.requests == []
    assert paths_of(api) == [("POST", "/motion-jobs/claim")]


def test_a_trickling_reply_is_stopped_by_the_ten_second_exchange_budget(
    media: Media,
) -> None:
    """AC-11: a reply that never finishes hits one ten second exchange budget."""
    with (
        services(api_responder(api_envelope(make_claim())), missing) as (api, _),
        trickling(comfy_responder(media.clip)) as comfy,
    ):
        started = time.monotonic()
        code, out, err = run_motion(api, comfy)
        elapsed = time.monotonic() - started
    assert (code, out, err) == (1, "", "motion failed\n")
    assert len([r for r in comfy.requests if r.path == "/prompt"]) == 1
    assert elapsed < 15.0, elapsed
    assert elapsed >= 9.0, elapsed
    assert_one_null_finish(api)


def test_the_coarse_timestamp_fixture_retains_24_fps_and_decodes(
    media: Media,
) -> None:
    """AC-12/B10: the 1/48 fixture defeats the rate checks alone and decodes."""
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "coarse-jitter.mp4"
        path.write_bytes(media.coarse_jitter_clip)
        probe = subprocess.run(
            [
                _FFPROBE, "-v", "error", "-protocol_whitelist", "file", "-f", "mp4",
                "-count_frames", "-show_entries",
                "stream=time_base,avg_frame_rate,r_frame_rate,nb_read_frames",
                "-of", "json", str(path),
            ],
            capture_output=True,
            timeout=30,
            check=True,
        )
        info = json.loads(probe.stdout)
        stream = info["streams"][0]
        assert stream["time_base"] == "1/48"
        assert stream["r_frame_rate"] == "24/1"
        assert stream["avg_frame_rate"] == "24/1"
        assert stream["nb_read_frames"] == "49"
        timestamps = subprocess.run(
            [
                _FFPROBE, "-v", "error", "-protocol_whitelist", "file", "-f", "mp4",
                "-select_streams", "v:0", "-show_entries", "frame=pts", "-of", "json",
                str(path),
            ],
            capture_output=True,
            timeout=30,
            check=True,
        )
        pts = [int(frame["pts"]) for frame in json.loads(timestamps.stdout)["frames"]]
        assert len(pts) == 49
        steps = [second - first for first, second in itertools.pairwise(pts)]
        assert min(steps) == 1 and max(steps) == 3, steps
        decode = subprocess.run(
            [
                _FFMPEG, "-hide_banner", "-nostdin", "-v", "error", "-xerror",
                "-protocol_whitelist", "file", "-f", "mp4", "-i", str(path),
                "-f", "null", "-",
            ],
            capture_output=True,
            timeout=60,
            check=False,
        )
        assert decode.returncode == 0, decode.stderr.decode("utf-8", errors="replace")


def test_a_coarse_time_base_regular_clip_is_accepted(media: Media) -> None:
    """AC-12/B10: an exact two-tick grid at 1/48 is a constant 24 fps clip."""
    with services(
        api_responder(api_envelope(make_claim())),
        comfy_responder(media.coarse_regular_clip),
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (0, "ready\n", "")
    assert len(finishes_of(api)) == 1


def test_the_irregular_timestamp_fixture_still_reports_24_fps_and_decodes(
    media: Media,
) -> None:
    """The irregular fixture defeats the rate checks alone, as the finding says."""
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "irregular.mp4"
        path.write_bytes(media.irregular_clip)
        probe = subprocess.run(
            [
                _FFPROBE, "-v", "error", "-protocol_whitelist", "file", "-f", "mp4",
                "-count_frames", "-show_entries",
                "stream=avg_frame_rate,r_frame_rate,nb_read_frames", "-of", "json",
                str(path),
            ],
            capture_output=True,
            timeout=30,
            check=True,
        )
        info = json.loads(probe.stdout)
        stream = info["streams"][0]
        assert stream["r_frame_rate"] == "24/1"
        assert stream["avg_frame_rate"] == "24/1"
        assert stream["nb_read_frames"] == "49"
        timestamps = subprocess.run(
            [
                _FFPROBE, "-v", "error", "-protocol_whitelist", "file", "-f", "mp4",
                "-select_streams", "v:0", "-show_entries", "frame=pts_time", "-of", "csv=p=0",
                str(path),
            ],
            capture_output=True,
            timeout=30,
            check=True,
        ).stdout.decode("utf-8")
        seconds = [float(token.strip(",")) for token in timestamps.split() if token.strip(",")]
        assert len(seconds) == 49
        steps = [b - a for a, b in itertools.pairwise(seconds)]
        assert max(steps) > 1.0, steps
        assert min(steps) < 0.0, steps
        decode = subprocess.run(
            [
                _FFMPEG, "-hide_banner", "-nostdin", "-v", "error", "-xerror",
                "-protocol_whitelist", "file", "-f", "mp4", "-i", str(path),
                "-f", "null", "-",
            ],
            capture_output=True,
            timeout=60,
            check=False,
        )
        assert decode.returncode == 0, decode.stderr.decode("utf-8", errors="replace")


@pytest.mark.parametrize(
    "variant",
    [
        "corrupt",
        "truncated",
        "wrong-codec",
        "wrong-size",
        "wrong-rate",
        "wrong-count",
        "audible",
        "empty",
        "not-mp4",
        "irregular-timestamps",
        "coarse-irregular-timestamps",
    ],
)
def test_a_clip_that_is_not_the_pinned_candidate_is_refused(
    variant: str, media: Media
) -> None:
    """AC-12: only a decodable 24 fps H.264 480x832 silent 49 frame clip passes."""
    clip = {
        "corrupt": media.corrupt_clip,
        "truncated": media.clip[: len(media.clip) // 2],
        "wrong-codec": media.wrong_codec_clip,
        "wrong-size": media.wrong_size_clip,
        "wrong-rate": media.wrong_rate_clip,
        "wrong-count": media.wrong_count_clip,
        "audible": media.audible_clip,
        "empty": b"",
        "not-mp4": b"\x00\x00\x00\x18ftypmp42" + b"not really a clip",
        "irregular-timestamps": media.irregular_clip,
        "coarse-irregular-timestamps": media.coarse_jitter_clip,
    }[variant]
    with services(
        api_responder(api_envelope(make_claim())), comfy_responder(clip)
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (1, "", "motion failed\n")
    assert paths_of(api) == [
        ("POST", "/motion-jobs/claim"),
        ("POST", f"/motion-jobs/{JOB}/finish"),
    ]
    assert_one_null_finish(api)


@pytest.mark.parametrize(
    "acknowledgement",
    [
        api_envelope(public_job("ready", id=SOURCE)),
        api_envelope(public_job("ready", revisionId="not-a-uuid")),
        api_envelope(public_job("ready", beat="Prologue")),
        api_envelope(public_job("ready", sourceAssetId="not-a-uuid")),
        api_envelope(public_job("ready", direction="Move somewhere else.")),
        api_envelope(public_job("ready", seed=7)),
        api_envelope(public_job("ready", workflow="wan22-i2v-v2")),
        api_envelope(public_job("ready", assetId="not-a-uuid")),
        api_envelope(public_job("ready", assetId=True)),
        api_envelope(
            {key: value for key, value in public_job("ready").items() if key != "assetId"}
        ),
        api_envelope({**public_job("ready"), "extra": 1}),
    ],
)
def test_a_mismatched_finish_acknowledgement_is_refused(
    acknowledgement: Reply, media: Media
) -> None:
    """AC-15: an acknowledgement of another job or shape is refused."""
    with services(
        api_responder(api_envelope(make_claim()), acknowledgement),
        comfy_responder(media.clip),
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (1, "", "motion failed\n")
    assert len(finishes_of(api)) == 1


@pytest.mark.parametrize(
    "history_reply",
    [
        comfy_json(["not", "an", "object"]),
        comfy_json("pending"),
        comfy_json({PROMPT_ID: ["not", "an", "entry"]}),
        comfy_json({PROMPT_ID: {"status": "success"}}),
        comfy_json({PROMPT_ID: {"status": {"status_str": "unknown-state"}}}),
    ],
)
def test_an_unusable_history_reply_fails_without_a_second_poll(
    history_reply: Reply, media: Media
) -> None:
    """AC-10: a history reply that is not one usable entry stops at once."""
    with services(
        api_responder(api_envelope(make_claim())),
        comfy_responder(media.clip, history_reply=history_reply),
    ) as (api, comfy):
        code, out, err = run_motion(api, comfy)
    assert (code, out, err) == (1, "", "motion failed\n")
    assert len([r for r in comfy.requests if r.path == f"/history/{PROMPT_ID}"]) == 1
    assert not any(request.path.startswith("/view") for request in comfy.requests)
    assert_one_null_finish(api)


def test_paired_trial_uses_identical_stills_and_real_worker_protocol(
    tmp_path: Path, media: Media
) -> None:
    """Exercise twelve paired requests against loopback, with no GPU calls."""
    import csv
    import hashlib

    from veyra_worker.motion_trial import prepare

    root = tmp_path / "trial"
    prepare(root)
    with pytest.raises(FileExistsError):
        prepare(root)
    with (root / "key.csv").open() as file:
        rows = list(csv.DictReader(file))
    assert len(rows) == 15
    review = (root / "review.html").read_text()
    seen: set[tuple[str, int, str]] = set()
    for row in rows:
        png = (root / row["input_file"]).read_bytes()
        assert png == (root / (row["fixture"] + ".png")).read_bytes()
        assert hashlib.sha256(png).hexdigest() == row["input_digest"]
        if row["recipe"] == "still":
            continue
        assert row["blind_id"] + ".mp4" in review
        assert row["direction"] not in review
        seed = int(row["seed"])
        direction = row["direction"]
        seen.add((row["fixture"], seed, row["recipe"]))
        claim = make_claim(seed=seed, direction=direction,
                           still_b64=base64.b64encode(png).decode("ascii"))
        with services(
            api_responder(api_envelope(claim)), comfy_responder(media.clip)
        ) as (api, comfy):
            assert run_motion(api, comfy) == (0, "ready\n", "")
        # The loopback API uses a fixed job UUID. Normalize only that ID.
        graph = (root / (row["job_id"] + ".json")).read_text()
        assert body_json(comfy.requests[1]) == {
            "prompt": json.loads(graph.replace(row["job_id"], JOB))
        }
    assert seen == {
        (name, seed, recipe)
        for name in ("Bottle", "Socket", "Herb")
        for seed in (4201, 4202)
        for recipe in ("A", "B")
    }


def test_motion_profiles_and_a14b_interlock(media: Media, monkeypatch: pytest.MonkeyPatch) -> None:
    from veyra_worker import motion_graph as graph

    for profile in (graph.SHIFT_TRIAL, graph.DUAL):
        claim = make_claim(workflow=profile)
        if profile == graph.DUAL:
            monkeypatch.delenv("VEYRA_ENABLE_WAN_A14B", raising=False)
            with services(api_responder(api_envelope(claim)), comfy_responder(media.clip)) as (api, comfy):
                assert run_motion(api, comfy)[0] == 1
                assert not comfy.requests
            monkeypatch.setenv("VEYRA_ENABLE_WAN_A14B", "yes")
        with services(api_responder(api_envelope(claim), api_envelope(public_job(workflow=profile))),
                      comfy_responder(media.clip)) as (api, comfy):
            assert run_motion(api, comfy)[0] == 0
        nodes = cast(dict[str, Any], body_json(comfy.requests[1])["prompt"])
        assert nodes["8"]["inputs"]["shift"] == 5
        if profile == graph.DUAL:
            assert nodes["7"]["class_type"] == "WanImageToVideo"
            assert nodes["9"]["inputs"]["latent_image"] == ["15", 0]
            assert nodes["9"]["inputs"]["start_at_step"] == nodes["15"]["inputs"]["end_at_step"]
            assert nodes["9"]["inputs"]["add_noise"] == "disable"
        else:
            assert nodes["9"]["class_type"] == "KSampler"
