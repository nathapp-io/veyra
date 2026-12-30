"""Run one supervised Wan motion job in an operator-approved GPU window.

The entry point claims one queued motion attempt from the local API, checks
the frozen still it carries, uploads one sanitized frame to the operator's
ComfyUI instance, submits the selected pinned graph once, follows the one
prompt it was given, verifies the candidate that prompt names and reports one
terminal outcome. Nothing of the still, the prompt, the lease or a local path
ever reaches an operator log.
"""

from __future__ import annotations

import base64
import binascii
import http.client
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import urllib.request
from collections.abc import Callable, Mapping, Sequence
from contextlib import suppress
from dataclasses import dataclass
from fractions import Fraction
from typing import Any, cast

from . import motion_graph
from .still_limits import still_within_limits

_API_URL = "http://127.0.0.1:8080"
_COMFY_URL = "http://127.0.0.1:8188"

_EXCHANGE_TIMEOUT_SECONDS = 10.0
_POLL_INTERVAL_SECONDS = 2.0
_WORK_BUDGET_SECONDS = 15 * 60.0

# Reply limits of the protocol: one ComfyUI JSON answer, one media reply and
# one API envelope, which may carry one still or one clip as base64.
_MAX_API_BYTES = 16 * 1024 * 1024
_MAX_JSON_BYTES = 1024 * 1024
_MAX_MEDIA_BYTES = 10 * 1024 * 1024

# Bounds of the local still and clip checks.
_MAX_STILL_BYTES = 10 * 1024 * 1024

# The uploaded frame is RGBA, four bytes a pixel, and noise barely compresses.
# This many pixels fit the byte limit however detailed the photo is, and leave
# far more than the 480 x 832 the clip needs.
_MAX_UPLOAD_PIXELS = 2_400_000
_UPLOAD_SCALE = f"min(1,sqrt({_MAX_UPLOAD_PIXELS}/(iw*ih)))"
_UPLOAD_FILTER = (
    f"scale=w='max(1,trunc(iw*{_UPLOAD_SCALE}))':h='max(1,trunc(ih*{_UPLOAD_SCALE}))'"
)

# The local media tools one job may run, and how long each may take.
_PROBE_TIMEOUT_SECONDS = 30.0
_TRANSCODE_TIMEOUT_SECONDS = 60.0
_DECODE_TIMEOUT_SECONDS = 120.0
_TOOL_POLL_SECONDS = 0.02
_MAX_PROBE_BYTES = 256 * 1024

_USAGE = "usage: python -m veyra_worker.motion --exclusive\n"
_FLAG = "--exclusive"

_UUID = re.compile(
    r"[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\Z"
)
_PROMPT_UUID = re.compile(
    r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}\Z"
)
_BASE64 = re.compile(r"[A-Za-z0-9+/]+={0,2}\Z")
_DRIVE = re.compile(r"^[A-Za-z]:")

_CLAIM_KEYS = {"version", "id", "lease", "workflow", "direction", "seed", "image"}
_IMAGE_KEYS = {"mime", "base64"}
_STILL_MIMES = ("image/png", "image/jpeg")

_JOB_KEYS = {
    "id",
    "revisionId",
    "beat",
    "sourceAssetId",
    "direction",
    "seed",
    "workflow",
    "state",
    "assetId",
}
_BEATS = frozenset({"Hook", "Setup", "Change", "Result", "Takeaway"})
_STATES = frozenset({"queued", "running", "interrupted", "failed", "ready"})

_MAX_DIRECTION_CODE_POINTS = 500
_SEED_LIMIT = 2147483647

_PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
_JPEG_MAGIC = b"\xff\xd8\xff"
# The only PNG chunks an upload may carry: no profile, EXIF, text or private
# chunk survives from the source still.
_PNG_SAFE_CHUNKS = frozenset({b"IHDR", b"PLTE", b"IDAT", b"IEND"})

# The container families ffprobe reports for an MP4 movie.
_CLIP_FORMATS = frozenset({"mov", "mp4", "m4a", "3gp", "3g2", "mj2"})
_CLIP_RATE = f"{motion_graph.FPS}/1"

# The only history status values that still mean "keep waiting".
_PENDING_STATES = frozenset({"pending", "running"})


# The seams a test may replace to control the monotonic work budget and waits.
def _clock() -> float:
    return time.monotonic()


def _wait(seconds: float) -> None:
    time.sleep(seconds)


_monotonic: Callable[[], float] = _clock
_sleep: Callable[[float], None] = _wait


class _Failure(RuntimeError):
    """One refused stage: the CLI reports only 'motion failed' for it."""


@dataclass(frozen=True)
class _Claim:
    """The validated version 1 claim of one motion job."""

    id: str
    lease: str
    direction: str
    seed: int
    mime: str
    still: bytes
    workflow: str = motion_graph.WORKFLOW


@dataclass(frozen=True)
class _Tools:
    """The local ffmpeg and ffprobe binaries of one job."""

    ffmpeg: str
    ffprobe: str


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect is never followed: it could forward a lease somewhere else."""

    def redirect_request(
        self, req: Any, fp: Any, code: int, msg: str, headers: Any, newurl: str
    ) -> None:
        return None


class _Deadline:
    """One monotonic budget for a whole HTTP exchange.

    A socket timeout bounds one blocking call, so a peer that trickles a byte
    at a time keeps resetting it. This deadline instead shuts the socket down
    when the budget is spent, so connecting, reading the headers and reading
    the complete body all share the same ten seconds. It measures its own real
    time, so a test may control the job budget without freezing a socket.
    """

    def __init__(self, budget: float) -> None:
        self._end = time.monotonic() + budget
        self._lock = threading.Lock()
        self._socket: socket.socket | None = None
        self.expired = False
        self._timer = threading.Timer(budget, self._expire)
        self._timer.daemon = True
        self._timer.start()

    def remaining(self) -> float:
        return self._end - time.monotonic()

    def watch(self, sock: socket.socket) -> None:
        """Track one connected socket: cap its next call and abort at the end."""
        with self._lock:
            self._socket = sock
            expired = self.expired
        self._cap(sock)
        if expired:
            self._abort(sock)

    def _cap(self, sock: socket.socket) -> None:
        try:
            sock.settimeout(max(self.remaining(), 0.001))
        except OSError:
            return

    def _expire(self) -> None:
        with self._lock:
            self.expired = True
            sock = self._socket
        if sock is not None:
            self._abort(sock)

    @staticmethod
    def _abort(sock: socket.socket) -> None:
        try:
            sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            return

    def spent(self) -> bool:
        return self.expired or self.remaining() <= 0

    def close(self) -> None:
        self._timer.cancel()


class _DeadlineHTTPHandler(urllib.request.HTTPHandler):
    """Plain HTTP whose every connection is watched by one request deadline."""

    def __init__(self, deadline: _Deadline) -> None:
        super().__init__()
        self._deadline = deadline

    def http_open(self, req: urllib.request.Request) -> Any:
        deadline = self._deadline

        class _Connection(http.client.HTTPConnection):
            def connect(self) -> None:
                super().connect()
                if self.sock is not None:
                    deadline.watch(self.sock)

        return self.do_open(_Connection, req)


def _opener(deadline: _Deadline) -> Any:
    """One direct opener: no environment proxy, no redirects, one deadline."""
    return urllib.request.build_opener(
        # Claims, stills and finishes carry a private lease to the local API and
        # the local ComfyUI exchanges stay on loopback, so ambient proxies must
        # never see one of these requests.
        urllib.request.ProxyHandler({}),
        _NoRedirect,
        _DeadlineHTTPHandler(deadline),
    )


def _is_uuid(value: object) -> bool:
    return isinstance(value, str) and _UUID.fullmatch(value) is not None


def _is_prompt_uuid(value: object) -> bool:
    return isinstance(value, str) and _PROMPT_UUID.fullmatch(value) is not None


def _decode_base64(value: object) -> bytes | None:
    """The bytes of one canonical padded base64 field, or None for anything else."""
    if not isinstance(value, str) or value == "":
        return None
    if len(value) % 4 != 0 or _BASE64.fullmatch(value) is None:
        return None
    try:
        data = base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError):
        return None
    if base64.b64encode(data).decode("ascii") != value:
        return None
    return data


def _direction(value: object) -> str:
    """The creator's direction, checked in code points after trimming."""
    if not isinstance(value, str) or "\x00" in value:
        raise _Failure("invalid claim direction")
    try:
        value.encode("utf-8")
    except UnicodeEncodeError as error:
        raise _Failure("invalid claim direction") from error
    if not 1 <= len(value.strip()) <= _MAX_DIRECTION_CODE_POINTS:
        raise _Failure("invalid claim direction")
    return value


def _validate_claim(value: object) -> _Claim:
    """One claim, checked in full before anything leaves this process."""
    if not isinstance(value, Mapping):
        raise _Failure("invalid claim")
    claim = cast(Mapping[object, object], value)
    if set(claim) != _CLAIM_KEYS:
        raise _Failure("invalid claim")
    version = claim["version"]
    if type(version) is not int or version != motion_graph.WORKFLOW_VERSION:
        raise _Failure("invalid claim version")
    ident, lease = claim["id"], claim["lease"]
    if not _is_uuid(ident) or not _is_uuid(lease):
        raise _Failure("invalid claim identifier")
    workflow = claim["workflow"]
    if not isinstance(workflow, str) or workflow not in motion_graph.PROFILES:
        raise _Failure("unsupported claim workflow")
    direction = _direction(claim["direction"])
    seed = claim["seed"]
    if type(seed) is not int or not 0 <= seed <= _SEED_LIMIT:
        raise _Failure("invalid claim seed")
    image = claim["image"]
    if not isinstance(image, Mapping):
        raise _Failure("invalid claim image")
    picture = cast(Mapping[object, object], image)
    if set(picture) != _IMAGE_KEYS:
        raise _Failure("invalid claim image")
    mime = picture["mime"]
    if not isinstance(mime, str) or mime not in _STILL_MIMES:
        raise _Failure("unsupported claim image type")
    still = _decode_base64(picture["base64"])
    if still is None:
        raise _Failure("invalid claim image bytes")
    return _Claim(
        id=cast(str, ident),
        lease=cast(str, lease),
        direction=direction,
        seed=seed,
        mime=mime,
        still=still,
        workflow=workflow,
    )


def _exchange(
    method: str,
    url: str,
    body: bytes | None,
    limit: int,
    deadline: float | None = None,
    content_type: str | None = None,
    accept: str = "application/json",
) -> bytes:
    headers = {"Accept": accept}
    if content_type is not None:
        headers["Content-Type"] = content_type
    request = urllib.request.Request(url, data=body, headers=headers, method=method)
    budget = _EXCHANGE_TIMEOUT_SECONDS
    if deadline is not None:
        remaining = deadline - _monotonic()
        if remaining <= 0:
            raise _Failure("work budget exhausted")
        budget = min(budget, remaining)
    exchange_deadline = _Deadline(budget)
    try:
        with _opener(exchange_deadline).open(request, timeout=budget) as response:
            if response.getcode() != 200:
                raise _Failure("unexpected status")
            payload = cast(bytes, response.read(limit + 1))
    finally:
        exchange_deadline.close()
    # A reply that arrived after the exchange budget is spent, or after the job
    # budget it was bounded by, is a timed out exchange too, even when no
    # single socket call ever reached its timeout.
    if exchange_deadline.spent():
        raise _Failure("operation timed out")
    if deadline is not None and _monotonic() >= deadline:
        raise _Failure("work budget exhausted")
    if len(payload) > limit:
        raise _Failure("response too large")
    return payload


def _json_exchange(
    method: str,
    url: str,
    payload: object | None,
    limit: int,
    deadline: float | None = None,
) -> object:
    body = (
        None
        if payload is None
        else json.dumps(payload, separators=(",", ":")).encode("utf-8")
    )
    raw = _exchange(
        method,
        url,
        body,
        limit,
        deadline,
        content_type=None if body is None else "application/json",
    )
    return json.loads(raw)


def _api_request(method: str, path: str, payload: object) -> object:
    """One call to the local motion job routes, returning the envelope's data."""
    body = _json_exchange(method, _API_URL + path, payload, _MAX_API_BYTES)
    if not isinstance(body, dict) or set(body) != {"ret", "data"}:
        raise _Failure("invalid response envelope")
    if type(body["ret"]) is not int or body["ret"] != 0:
        raise _Failure("invalid response code")
    return body["data"]


def _comfy_json(
    method: str, path: str, payload: object | None, deadline: float
) -> object:
    """One bounded JSON exchange with the operator's ComfyUI instance."""
    return _json_exchange(method, _COMFY_URL + path, payload, _MAX_JSON_BYTES, deadline)


def _remaining(deadline: float) -> float:
    remaining = deadline - _monotonic()
    if remaining <= 0:
        raise _Failure("work budget exhausted")
    return remaining


def _budget(seconds: float, deadline: float) -> float:
    """One local tool budget, never longer than the work still has left."""
    return min(seconds, _remaining(deadline))


def _resolve_tools() -> _Tools:
    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    if not ffmpeg or not ffprobe:
        raise _Failure("ffmpeg and ffprobe are required")
    return _Tools(ffmpeg=ffmpeg, ffprobe=ffprobe)


def _terminate(process: subprocess.Popen[bytes]) -> None:
    if process.poll() is not None:
        return
    with suppress(OSError):
        process.terminate()
    try:
        process.wait(timeout=2)
    except subprocess.TimeoutExpired:
        with suppress(OSError):
            process.kill()
        with suppress(subprocess.TimeoutExpired):
            process.wait(timeout=2)


def _run_tool(
    argv: Sequence[str],
    timeout: float,
    stdout_limit: int,
    output: tuple[str, int] | None = None,
) -> tuple[int, bytes]:
    """Run one local media tool: no shell, bounded time, bounded output.

    The tool's diagnostics are discarded, so no path, still or prompt of a
    creator can reach an operator's terminal through it.
    """
    try:
        with tempfile.TemporaryFile() as sink:
            try:
                process = subprocess.Popen(
                    list(argv),
                    stdin=subprocess.DEVNULL,
                    stdout=sink,
                    stderr=subprocess.DEVNULL,
                )
            except OSError as error:
                raise _Failure("local media tools unavailable") from error
            deadline = time.monotonic() + timeout
            try:
                while True:
                    return_code = process.poll()
                    if return_code is not None:
                        break
                    if time.monotonic() >= deadline:
                        raise _Failure("media operation timed out")
                    if output is not None:
                        try:
                            size = os.path.getsize(output[0])
                        except OSError:
                            size = 0
                        if size > output[1]:
                            raise _Failure("media output exceeds its limit")
                    time.sleep(_TOOL_POLL_SECONDS)
            finally:
                if process.poll() is None:
                    _terminate(process)
            sink.seek(0)
            data = sink.read(stdout_limit + 1)
    except OSError as error:
        raise _Failure("local temporary storage unavailable") from error
    if len(data) > stdout_limit:
        raise _Failure("tool output too large")
    return return_code, data


def _json_mapping(raw: bytes) -> Mapping[object, object]:
    """One JSON object out of a bounded reply, or a sanitized failure."""
    try:
        parsed: object = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise _Failure("invalid JSON reply") from error
    if not isinstance(parsed, Mapping):
        raise _Failure("invalid JSON reply")
    return cast(Mapping[object, object], parsed)


def _write_file(path: str, data: bytes) -> None:
    try:
        with open(path, "wb") as handle:
            handle.write(data)
    except OSError as error:
        raise _Failure("local temporary storage unavailable") from error


def _read_file(path: str, limit: int) -> bytes:
    """One generated file, read only when it is not empty and inside its limit."""
    try:
        size = os.path.getsize(path)
    except OSError as error:
        raise _Failure("local temporary storage unavailable") from error
    if size <= 0 or size > limit:
        raise _Failure("media output is empty or too large")
    try:
        with open(path, "rb") as handle:
            data = handle.read(limit + 1)
    except OSError as error:
        raise _Failure("local temporary storage unavailable") from error
    if len(data) != size:
        raise _Failure("local temporary storage unavailable")
    return data


def _still_demuxer(claim: _Claim) -> str:
    """The forced demuxer of a still whose own bytes match its declared MIME."""
    if claim.mime == "image/png" and claim.still.startswith(_PNG_MAGIC):
        return "png_pipe"
    if claim.mime == "image/jpeg" and claim.still.startswith(_JPEG_MAGIC):
        return "jpeg_pipe"
    raise _Failure("still is not its declared image type")


def _check_still(source: str, demuxer: str, tools: _Tools, deadline: float) -> None:
    argv = [
        tools.ffprobe,
        "-v",
        "error",
        "-protocol_whitelist",
        "file",
        "-f",
        demuxer,
        "-show_entries",
        "stream=codec_type,width,height",
        "-of",
        "json",
        source,
    ]
    return_code, output = _run_tool(
        argv, _budget(_PROBE_TIMEOUT_SECONDS, deadline), _MAX_PROBE_BYTES
    )
    if return_code != 0:
        raise _Failure("unreadable still")
    streams = _json_mapping(output).get("streams")
    if not isinstance(streams, list) or len(streams) != 1:
        raise _Failure("unreadable still")
    stream = streams[0]
    if not isinstance(stream, Mapping):
        raise _Failure("unreadable still")
    picture = cast(Mapping[object, object], stream)
    width, height = picture.get("width"), picture.get("height")
    if picture.get("codec_type") != "video":
        raise _Failure("unreadable still")
    if type(width) is not int or type(height) is not int or width <= 0 or height <= 0:
        raise _Failure("unreadable still")
    if not still_within_limits(width, height):
        raise _Failure("still dimensions exceed the limit")


def _transcode_still(
    source: str, demuxer: str, target: str, tools: _Tools, deadline: float
) -> None:
    """Decode one bounded frame and re-encode it as a metadata-free PNG.

    The frame is always encoded as RGBA so transparency travels in the IDAT
    samples themselves: a palette or tRNS transparency chunk from the source
    cannot be lost when the sanitizer rebuilds the chunk list. A photo with
    more pixels than an upload can always hold is scaled down in proportion;
    a smaller still keeps its exact size and pixels.
    """
    argv = [
        tools.ffmpeg,
        "-hide_banner",
        "-nostdin",
        "-v",
        "error",
        "-xerror",
        "-protocol_whitelist",
        "file",
        "-f",
        demuxer,
        "-i",
        source,
        "-map_metadata",
        "-1",
        "-frames:v",
        "1",
        "-vf",
        _UPLOAD_FILTER,
        "-pix_fmt",
        "rgba",
        "-c:v",
        "png",
        "-f",
        "image2",
        "-bitexact",
        "-protocol_whitelist",
        "file",
        target,
    ]
    return_code, _ = _run_tool(
        argv,
        _budget(_TRANSCODE_TIMEOUT_SECONDS, deadline),
        0,
        output=(target, _MAX_STILL_BYTES),
    )
    if return_code != 0:
        raise _Failure("still could not be decoded")


def _sanitize_png(data: bytes) -> bytes:
    """Rebuild one PNG keeping only the chunks an image needs to decode.

    FFmpeg's metadata mapping does not remove inherited frame side data: a
    source iCCP colour profile or eXIf block survives the transcode. This
    explicit chunk allowlist keeps only the header, palette (if present),
    image data and terminator, so no source profile, EXIF, text chunk or
    private chunk can leave this process with the uploaded still.
    """
    if not data.startswith(_PNG_MAGIC):
        raise _Failure("still could not be decoded")
    out = bytearray(_PNG_MAGIC)
    offset = len(_PNG_MAGIC)
    kinds: list[bytes] = []
    while offset < len(data):
        if offset + 8 > len(data):
            raise _Failure("still could not be decoded")
        length = int.from_bytes(data[offset : offset + 4], "big")
        kind = data[offset + 4 : offset + 8]
        end = offset + 8 + length + 4
        if end > len(data):
            raise _Failure("still could not be decoded")
        if kind in _PNG_SAFE_CHUNKS:
            out += data[offset:end]
            kinds.append(kind)
        offset = end
    if (
        len(kinds) < 3
        or kinds[0] != b"IHDR"
        or kinds[-1] != b"IEND"
        or b"IDAT" not in kinds
    ):
        raise _Failure("still could not be decoded")
    return bytes(out)


def _prepare_still(
    claim: _Claim, workdir: str, tools: _Tools, deadline: float
) -> bytes:
    """The one sanitized PNG frame a job uploads, or why it never will be."""
    if len(claim.still) > _MAX_STILL_BYTES:
        raise _Failure("still exceeds the size limit")
    demuxer = _still_demuxer(claim)
    token = secrets.token_hex(8)
    source = os.path.join(workdir, f"{token}.still")
    _write_file(source, claim.still)
    _check_still(source, demuxer, tools, deadline)
    frame = os.path.join(workdir, f"{token}.png")
    _transcode_still(source, demuxer, frame, tools, deadline)
    return _sanitize_png(_read_file(frame, _MAX_STILL_BYTES))


def _upload_body(boundary: str, name: str, png: bytes) -> bytes:
    """One ComfyUI input upload: the image, its type and no overwriting."""
    dash = b"--" + boundary.encode("ascii")
    return b"\r\n".join(
        [
            dash,
            f'Content-Disposition: form-data; name="image"; filename="{name}"'.encode(),
            b"Content-Type: image/png",
            b"",
            png,
            dash,
            b'Content-Disposition: form-data; name="type"',
            b"",
            b"input",
            dash,
            b'Content-Disposition: form-data; name="overwrite"',
            b"",
            b"false",
            dash + b"--",
            b"",
        ]
    )


def _upload_still(claim: _Claim, png: bytes, deadline: float) -> None:
    """Upload the one frame under its job name and require it back unchanged."""
    name = motion_graph.image_name(claim.id)
    boundary = secrets.token_hex(16)
    raw = _exchange(
        "POST",
        f"{_COMFY_URL}/upload/image",
        _upload_body(boundary, name, png),
        _MAX_JSON_BYTES,
        deadline,
        content_type=f"multipart/form-data; boundary={boundary}",
    )
    reply = _json_mapping(raw)
    if (
        reply.get("name") != name
        or reply.get("type") != "input"
        or reply.get("subfolder") != ""
    ):
        raise _Failure("refused upload reply")


def _submit_prompt(claim: _Claim, deadline: float) -> str:
    """Submit the pinned graph exactly once and return the prompt it was given."""
    graph = motion_graph.prompt_graph(claim.id, claim.direction, claim.seed, claim.workflow)
    reply = _comfy_json("POST", "/prompt", {"prompt": graph}, deadline)
    if not isinstance(reply, Mapping):
        raise _Failure("invalid prompt reply")
    prompt_id = cast(Mapping[object, object], reply).get("prompt_id")
    if not _is_prompt_uuid(prompt_id):
        raise _Failure("invalid prompt id")
    return cast(str, prompt_id)


def _wait_for_success(prompt_id: str, deadline: float) -> Mapping[object, object]:
    """Poll only this prompt every two seconds until it finishes or fails."""
    while True:
        if _monotonic() >= deadline:
            raise _Failure("work budget exhausted")
        history = _comfy_json("GET", f"/history/{prompt_id}", None, deadline)
        if not isinstance(history, Mapping):
            raise _Failure("invalid history")
        entry = cast(Mapping[object, object], history).get(prompt_id)
        if entry is not None:
            if not isinstance(entry, Mapping):
                raise _Failure("invalid history entry")
            record = cast(Mapping[object, object], entry)
            status = record.get("status")
            if not isinstance(status, Mapping):
                raise _Failure("invalid history status")
            status_str = cast(Mapping[object, object], status).get("status_str")
            if status_str == "error":
                raise _Failure("generation failed")
            if status_str == "success":
                return record
            if status_str not in _PENDING_STATES:
                raise _Failure("invalid history status")
        remaining = deadline - _monotonic()
        if remaining <= 0:
            raise _Failure("work budget exhausted")
        _sleep(min(_POLL_INTERVAL_SECONDS, remaining))


def _candidate_pattern(job_id: str) -> re.Pattern[str]:
    """The one basename SaveVideo may report for this job."""
    return re.compile(re.escape(job_id) + r"_\d+_?\.mp4\Z")


def _check_candidate_path(filename: str, subfolder: str, claim: _Claim) -> None:
    """Only the pinned output subfolder and this job's own basename are fetched."""
    if filename in {"", ".", ".."} or _DRIVE.match(filename) is not None:
        raise _Failure("unsafe output path")
    if any(char in filename for char in ("/", "\\", "\x00")):
        raise _Failure("unsafe output path")
    if subfolder != motion_graph.OUTPUT_SUBFOLDER:
        raise _Failure("unsafe output path")
    if _candidate_pattern(claim.id).fullmatch(filename) is None:
        raise _Failure("unsafe output path")


def _candidate_output(entry: Mapping[object, object], claim: _Claim) -> tuple[str, str]:
    """The one candidate the pinned SaveVideo node of this prompt reported."""
    outputs = entry.get("outputs")
    if not isinstance(outputs, Mapping):
        raise _Failure("invalid outputs")
    node = cast(Mapping[object, object], outputs).get(motion_graph.SAVE_VIDEO_NODE)
    if not isinstance(node, Mapping):
        raise _Failure("missing video output")
    images = cast(Mapping[object, object], node).get("images")
    if not isinstance(images, (list, tuple)):
        raise _Failure("missing video output")
    entries = cast(Sequence[object], images)
    if len(entries) != 1:
        raise _Failure("unexpected candidate count")
    chosen = entries[0]
    if not isinstance(chosen, Mapping):
        raise _Failure("invalid video output")
    item = cast(Mapping[object, object], chosen)
    filename, subfolder = item.get("filename"), item.get("subfolder")
    if (
        not isinstance(filename, str)
        or not isinstance(subfolder, str)
        or item.get("type") != "output"
    ):
        raise _Failure("invalid video output")
    _check_candidate_path(filename, subfolder, claim)
    return filename, subfolder


def _fetch_clip(filename: str, subfolder: str, deadline: float) -> bytes:
    query = urllib.parse.urlencode(
        {"filename": filename, "subfolder": subfolder, "type": "output"}
    )
    return _exchange(
        "GET",
        f"{_COMFY_URL}/view?{query}",
        None,
        _MAX_MEDIA_BYTES,
        deadline,
        accept="video/mp4",
    )


def _parse_time_base(value: object) -> Fraction:
    """One stream time base as the seconds of a single tick."""
    if not isinstance(value, str) or value.count("/") != 1:
        raise _Failure("unreadable candidate clip")
    numerator, denominator = value.split("/")
    if not numerator.isdigit() or not denominator.isdigit():
        raise _Failure("unreadable candidate clip")
    num, den = int(numerator), int(denominator)
    if num <= 0 or den <= 0:
        raise _Failure("unreadable candidate clip")
    return Fraction(num, den)


def _check_clip_stream(path: str, tools: _Tools, deadline: float) -> Fraction:
    """One 24 fps H.264 stream, 49 decoded frames at 480 x 832 and nothing else."""
    argv = [
        tools.ffprobe,
        "-v",
        "error",
        "-protocol_whitelist",
        "file",
        "-f",
        "mp4",
        "-count_frames",
        "-show_entries",
        (
            "format=format_name:"
            "stream=codec_type,codec_name,width,height,avg_frame_rate,"
            "r_frame_rate,nb_read_frames,time_base"
        ),
        "-of",
        "json",
        path,
    ]
    return_code, output = _run_tool(
        argv, _budget(_PROBE_TIMEOUT_SECONDS, deadline), _MAX_PROBE_BYTES
    )
    if return_code != 0:
        raise _Failure("unreadable candidate clip")
    info = _json_mapping(output)
    format_value = info.get("format")
    if not isinstance(format_value, Mapping):
        raise _Failure("unreadable candidate clip")
    format_name = cast(Mapping[object, object], format_value).get("format_name")
    if not isinstance(format_name, str):
        raise _Failure("unreadable candidate clip")
    tokens = {token.strip() for token in format_name.split(",") if token.strip()}
    if not tokens or not tokens <= _CLIP_FORMATS or not tokens & {"mov", "mp4"}:
        raise _Failure("candidate clip is not an MP4")
    streams = info.get("streams")
    if not isinstance(streams, list) or len(streams) != 1:
        raise _Failure("unexpected candidate streams")
    stream = streams[0]
    if not isinstance(stream, Mapping):
        raise _Failure("unreadable candidate clip")
    video = cast(Mapping[object, object], stream)
    if video.get("codec_type") != "video" or video.get("codec_name") != "h264":
        raise _Failure("candidate clip is not one H.264 video stream")
    if (
        video.get("width") != motion_graph.WIDTH
        or video.get("height") != motion_graph.HEIGHT
    ):
        raise _Failure("candidate clip has unexpected dimensions")
    if (
        video.get("avg_frame_rate") != _CLIP_RATE
        or video.get("r_frame_rate") != _CLIP_RATE
    ):
        raise _Failure("candidate clip is not a constant 24 fps stream")
    if video.get("nb_read_frames") != str(motion_graph.FRAMES):
        raise _Failure("candidate clip has an unexpected frame count")
    return _parse_time_base(video.get("time_base"))


def _check_clip_timing(
    path: str, time_base: Fraction, tools: _Tools, deadline: float
) -> None:
    """Every one of the 49 frames presents at a uniform 1/24 s interval.

    Nominal and average frame rates do not prove presentation timing: a
    displaced composition offset leaves both rates at 24 fps. The per-frame
    presentation timestamps must be strictly increasing. When the 1/24 s
    interval is a whole number of time-base ticks each step must equal that
    exact count: a coarse base such as 1/48 puts one frame at two ticks, so a
    one- or three-tick step is not rounding but a different presentation time.
    Only a fractional tick interval is compared against the rational
    presentation grid, allowing the rounding of each timestamp and bounding the
    cumulative error at that one tick.
    """
    argv = [
        tools.ffprobe,
        "-v",
        "error",
        "-protocol_whitelist",
        "file",
        "-f",
        "mp4",
        "-select_streams",
        "v:0",
        "-show_entries",
        "frame=pts",
        "-of",
        "json",
        path,
    ]
    return_code, output = _run_tool(
        argv, _budget(_PROBE_TIMEOUT_SECONDS, deadline), _MAX_PROBE_BYTES
    )
    if return_code != 0:
        raise _Failure("unreadable candidate clip")
    frames = _json_mapping(output).get("frames")
    if not isinstance(frames, list) or len(frames) != motion_graph.FRAMES:
        raise _Failure("candidate clip has an unexpected frame count")
    ticks: list[int] = []
    for frame in frames:
        if not isinstance(frame, Mapping):
            raise _Failure("unreadable candidate clip")
        value = cast(Mapping[object, object], frame).get("pts")
        if type(value) is not int:
            raise _Failure("unreadable candidate clip")
        ticks.append(value)
    expected = Fraction(1, motion_graph.FPS) / time_base
    if expected <= 0:
        raise _Failure("unreadable candidate clip")
    if expected.denominator == 1:
        exact = int(expected)
        for index in range(1, len(ticks)):
            if ticks[index] - ticks[index - 1] != exact:
                raise _Failure("candidate clip is not a constant 24 fps stream")
        return
    low = expected.numerator // expected.denominator
    if low < 1:
        raise _Failure("unreadable candidate clip")
    high = low + 1
    start = ticks[0]
    for index in range(1, len(ticks)):
        step = ticks[index] - ticks[index - 1]
        if step not in (low, high):
            raise _Failure("candidate clip is not a constant 24 fps stream")
        ideal = Fraction(start) + index * expected
        if abs(Fraction(ticks[index]) - ideal) > 1:
            raise _Failure("candidate clip is not a constant 24 fps stream")


def _decode_clip(path: str, tools: _Tools, deadline: float) -> None:
    """Decode every frame offline, so a corrupt payload can never pass."""
    argv = [
        tools.ffmpeg,
        "-hide_banner",
        "-nostdin",
        "-v",
        "error",
        "-xerror",
        "-protocol_whitelist",
        "file",
        "-f",
        "mp4",
        "-i",
        path,
        "-f",
        "null",
        "-",
    ]
    return_code, _ = _run_tool(
        argv, _budget(_DECODE_TIMEOUT_SECONDS, deadline), 0
    )
    if return_code != 0:
        raise _Failure("candidate clip could not be decoded")


def _verify_clip(clip: bytes, workdir: str, tools: _Tools, deadline: float) -> None:
    if not clip or len(clip) > _MAX_MEDIA_BYTES:
        raise _Failure("candidate clip exceeds its limit")
    path = os.path.join(workdir, f"{secrets.token_hex(8)}.clip.mp4")
    _write_file(path, clip)
    time_base = _check_clip_stream(path, tools, deadline)
    _check_clip_timing(path, time_base, tools, deadline)
    _decode_clip(path, tools, deadline)


def _public_job(value: object, claim: _Claim, expected: str) -> None:
    """The finish acknowledgement, checked against the job that submitted it."""
    if not isinstance(value, Mapping):
        raise _Failure("invalid public job")
    job = cast(Mapping[object, object], value)
    if set(job) != _JOB_KEYS:
        raise _Failure("invalid public job")
    if job["id"] != claim.id:
        raise _Failure("invalid public job")
    if not _is_uuid(job["revisionId"]) or not _is_uuid(job["sourceAssetId"]):
        raise _Failure("invalid public job")
    beat = job["beat"]
    if not isinstance(beat, str) or beat not in _BEATS:
        raise _Failure("invalid public job")
    if job["direction"] != claim.direction:
        raise _Failure("invalid public job")
    seed = job["seed"]
    if type(seed) is not int or seed != claim.seed:
        raise _Failure("invalid public job")
    if job["workflow"] != claim.workflow:
        raise _Failure("invalid public job")
    state = job["state"]
    if not isinstance(state, str) or state not in _STATES:
        raise _Failure("invalid public job")
    promoted = job["assetId"]
    if promoted is not None and not _is_uuid(promoted):
        raise _Failure("invalid public job")
    if state != expected:
        raise _Failure("unexpected finish state")


def _finish(claim: _Claim, clip_base64: str | None) -> None:
    """Report the one terminal outcome of this job, metered by its own lease."""
    data = _api_request(
        "POST",
        f"/motion-jobs/{claim.id}/finish",
        {"lease": claim.lease, "clipBase64": clip_base64},
    )
    _public_job(data, claim, "failed" if clip_base64 is None else "ready")


def _generate(claim: _Claim, workdir: str, deadline: float) -> bytes:
    """One still, one upload, one prompt, one verified candidate clip."""
    tools = _resolve_tools()
    if claim.workflow == motion_graph.DUAL and os.environ.get("VEYRA_ENABLE_WAN_A14B") != "yes":
        raise _Failure("A14B is disabled")
    png = _prepare_still(claim, workdir, tools, deadline)
    _upload_still(claim, png, deadline)
    prompt_id = _submit_prompt(claim, deadline)
    entry = _wait_for_success(prompt_id, deadline)
    filename, subfolder = _candidate_output(entry, claim)
    clip = _fetch_clip(filename, subfolder, deadline)
    _verify_clip(clip, workdir, tools, deadline)
    return clip


def _run() -> str:
    claim_value = _api_request("POST", "/motion-jobs/claim", {})
    if claim_value is None:
        return "idle"
    claim = _validate_claim(claim_value)
    deadline = _monotonic() + _WORK_BUDGET_SECONDS
    workdir: str | None = None
    try:
        try:
            # Temporary storage is part of the generation phase: a machine
            # that cannot create it is a known local failure after the claim.
            workdir = tempfile.mkdtemp(prefix="veyra-motion-")
            clip = _generate(claim, workdir, deadline)
        except Exception:
            # One known failure is reported while the lease is valid; an
            # uncertain answer is never retried, so a refused report only ends
            # this attempt. An ambiguous finish stays outside this handler.
            with suppress(Exception):
                _finish(claim, None)
            raise
        _finish(claim, base64.b64encode(clip).decode("ascii"))
        return "ready"
    finally:
        if workdir is not None:
            shutil.rmtree(workdir, ignore_errors=True)


def main() -> int:
    """Parse the operator's one flag, then run at most one supervised job."""
    if list(sys.argv[1:]) != [_FLAG]:
        print(_USAGE, end="", file=sys.stderr)
        return 2
    try:
        result = _run()
    except Exception:  # noqa: BLE001 - the CLI sanitizes every transport failure.
        print("motion failed", file=sys.stderr)
        return 1
    print(result)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
