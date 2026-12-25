"""Run one local video composition preview claim.

The entry point mirrors the narration worker: it claims one queued preview job,
validates the frozen manifest the claim returns before trusting any of it,
imports the ordered inputs its descriptors name, renders one private MP4 and
its WebVTT captions from the frozen board, soundtrack and assets, renews its
lease while the work runs and reports one terminal outcome. Raw tool output,
paths, lease values and input bytes never leave this module in a status.
"""

from __future__ import annotations

import base64
import http.client
import json
import os
import queue
import re
import secrets
import shutil
import socket
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Mapping, Sequence
from contextlib import suppress
from dataclasses import dataclass
from typing import Any, cast

from . import renderer

_API_URL = "http://127.0.0.1:8080"

_EXCHANGE_TIMEOUT_SECONDS = 10.0
_JOB_DEADLINE_SECONDS = 15 * 60.0

# The lease the claim granted lasts sixty seconds unrenewed, so renewing every
# twenty seconds keeps it live with a wide margin.
_RENEW_INTERVAL_SECONDS = 20.0
_LEASE_SECONDS = 60.0

# How soon a renewal that got no usable answer is asked for again.
_RENEW_RETRY_SECONDS = 5.0

# How often the supervisor looks for a posted outcome, and how long it waits
# for a cancelled attempt to unwind before the process ends.
_SUPERVISE_INTERVAL_SECONDS = 0.02
_STOP_SECONDS = 2.0

_MAX_JSON_BYTES = 1024 * 1024

# The per-input caps of the protocol: one imported asset is at most 10 MiB and
# one narration take recording at most 4 MiB.
_MAX_INPUT_BYTES = 10 * 1024 * 1024
_MAX_FLAC_BYTES = 4 * 1024 * 1024

# The decoded artifact limits the API stores, checked before uploading.
_MAX_MP4_BYTES = 64 * 1024 * 1024
_MAX_VTT_BYTES = 64 * 1024

_UUID = re.compile(
    r"[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\Z"
)

_CLAIM_KEYS = {
    "version",
    "id",
    "topicId",
    "revisionId",
    "lease",
    "board",
    "visuals",
    "soundtrack",
    "inputs",
}
_BOARD_KEYS = {"style", "scenes"}
_SCENE_KEYS = {"seconds", "line", "caption", "note"}
_INPUT_KEYS = {"source", "id", "mime", "bytes"}
_JOB_KEYS = {
    "id",
    "topicId",
    "revisionId",
    "visuals",
    "soundtrack",
    "state",
    "error",
}

_BEATS = 5
_STYLES = frozenset({"Color", "Simple", "Documentary"})
_STATES = frozenset({"queued", "running", "interrupted", "ready", "failed"})
_ERROR_CODES = frozenset({"media", "duration", "limit", "tooling", "worker"})
_SOURCES = frozenset({"media", "take"})

_VISUAL_MIMES = frozenset({"image/png", "image/jpeg", "video/mp4"})
_WAV_MIMES = frozenset({"audio/wav"})
_TAKE_MIMES = frozenset({"audio/flac"})


# The seams a test may replace to control the monotonic budget clock.
def _clock() -> float:
    return time.monotonic()


_monotonic: Callable[[], float] = _clock


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(
        self, req: Any, fp: Any, code: int, msg: str, headers: Any, newurl: str
    ) -> None:
        return None


class _Deadline:
    """One monotonic budget for a whole HTTP exchange.

    A socket timeout bounds one blocking call, so a peer that trickles a byte
    at a time keeps resetting it. This deadline instead shuts the socket down
    when the budget is spent, so connecting, reading the headers and reading
    the complete body all share one exchange budget. It measures its own real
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
        # Inputs, renewals and the finish carry a private lease to the local
        # API, so ambient proxies must never see one of these requests and a
        # redirect must never forward one somewhere else.
        urllib.request.ProxyHandler({}),
        _NoRedirect,
        _DeadlineHTTPHandler(deadline),
    )


class _ResponseTooLarge(ValueError):
    """A response that carried more bytes than its caller accepts."""


def _exchange(
    method: str,
    url: str,
    payload: object | None,
    limit: int,
    deadline: float | None = None,
    accept: str = "application/json",
) -> bytes:
    data = (
        None
        if payload is None
        else json.dumps(payload, separators=(",", ":")).encode("utf-8")
    )
    headers = {"Accept": accept}
    if data is not None:
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    budget = _EXCHANGE_TIMEOUT_SECONDS
    if deadline is not None:
        remaining = deadline - _monotonic()
        if remaining <= 0:
            raise ValueError("operation timed out")
        budget = min(budget, remaining)
    exchange_deadline = _Deadline(budget)
    try:
        with _opener(exchange_deadline).open(request, timeout=budget) as response:
            if response.getcode() != 200:
                raise ValueError("unexpected status")
            body = cast(bytes, response.read(limit + 1))
    finally:
        exchange_deadline.close()
    # A response that arrived after the exchange budget is spent, or after the
    # job budget it was bounded by, is a timed out operation too, even when no
    # single socket call ever reached timeout.
    if exchange_deadline.spent():
        raise ValueError("operation timed out")
    if deadline is not None and _monotonic() >= deadline:
        raise ValueError("operation timed out")
    if len(body) > limit:
        raise _ResponseTooLarge("response too large")
    return body


def _api_request(
    method: str,
    path: str,
    payload: object,
    deadline: float | None = None,
) -> object:
    body = json.loads(
        _exchange(method, _API_URL + path, payload, _MAX_JSON_BYTES, deadline)
    )
    if not isinstance(body, dict) or set(body) != {"ret", "data"}:
        raise ValueError("invalid response envelope")
    if type(body["ret"]) is not int or body["ret"] != 0:
        raise ValueError("invalid response code")
    return body["data"]


def _is_uuid(value: object) -> bool:
    return isinstance(value, str) and _UUID.fullmatch(value) is not None


@dataclass(frozen=True)
class _Input:
    """One frozen input descriptor of a claimed manifest."""

    source: str
    id: str
    mime: str
    bytes: int


@dataclass(frozen=True)
class _Claim:
    """The validated version 1 manifest of one claimed preview job."""

    id: str
    topic_id: str
    revision_id: str
    lease: str
    board: dict[str, object]
    visuals: tuple[str | None, str | None, str | None, str | None, str | None]
    soundtrack: dict[str, object]
    inputs: tuple[_Input, ...]


class _LostOwnership(RuntimeError):
    """The lease is gone, so no terminal write is allowed."""


class _JobFailure(RuntimeError):
    """One attempt ending that reports its sanitized code to the finish."""

    def __init__(self, code: renderer.PreviewErrorCode) -> None:
        super().__init__(code)
        self.code: renderer.PreviewErrorCode = code


class _Cancelled(RuntimeError):
    """The attempt stopped because its ownership or its deadline was gone."""


def _text(value: object, allow_blank: bool) -> str:
    if not isinstance(value, str) or "\x00" in value:
        raise ValueError("invalid claim board")
    try:
        value.encode("utf-8")
    except UnicodeEncodeError as error:
        raise ValueError("invalid claim board") from error
    if not allow_blank and value.strip() == "":
        raise ValueError("invalid claim board")
    return value


def _validate_board(value: object) -> dict[str, object]:
    if not isinstance(value, Mapping):
        raise TypeError("invalid claim board")
    board = cast(Mapping[object, object], value)
    if set(board.keys()) != _BOARD_KEYS:
        raise ValueError("invalid claim board")
    style = board["style"]
    if not isinstance(style, str) or style not in _STYLES:
        raise ValueError("invalid claim board")
    scenes_value = board["scenes"]
    if not isinstance(scenes_value, (list, tuple)) or len(scenes_value) != _BEATS:
        raise ValueError("invalid claim board")
    scenes: list[dict[str, object]] = []
    for item in cast(Sequence[object], scenes_value):
        if not isinstance(item, Mapping):
            raise TypeError("invalid claim board")
        scene = cast(Mapping[object, object], item)
        if set(scene.keys()) != _SCENE_KEYS:
            raise ValueError("invalid claim board")
        seconds = scene["seconds"]
        if type(seconds) is not int or not 1 <= seconds <= 90:
            raise ValueError("invalid claim board")
        scenes.append(
            {
                "seconds": seconds,
                "line": _text(scene["line"], allow_blank=False),
                "caption": _text(scene["caption"], allow_blank=False),
                "note": _text(scene["note"], allow_blank=True),
            }
        )
    return {"style": style, "scenes": scenes}


def _validate_visuals(value: object) -> tuple[str | None, ...]:
    if not isinstance(value, (list, tuple)) or len(value) != _BEATS:
        raise ValueError("invalid claim visuals")
    slots: list[str | None] = []
    for item in cast(Sequence[object], value):
        if item is None:
            slots.append(None)
        elif _is_uuid(item):
            slots.append(cast(str, item))
        else:
            raise ValueError("invalid claim visuals")
    return (slots[0], slots[1], slots[2], slots[3], slots[4])


def _validate_soundtrack(value: object) -> dict[str, object]:
    if not isinstance(value, Mapping):
        raise TypeError("invalid claim soundtrack")
    soundtrack = cast(Mapping[object, object], value)
    kind = soundtrack.get("kind")
    if kind == "silent":
        if set(soundtrack.keys()) != {"kind"}:
            raise ValueError("invalid claim soundtrack")
        return {"kind": "silent"}
    if kind == "wav":
        asset = soundtrack.get("assetId")
        if set(soundtrack.keys()) != {"kind", "assetId"} or not _is_uuid(asset):
            raise ValueError("invalid claim soundtrack")
        return {"kind": "wav", "assetId": cast(str, asset)}
    if kind == "narration":
        takes = soundtrack.get("takeIds")
        if set(soundtrack.keys()) != {"kind", "takeIds"}:
            raise ValueError("invalid claim soundtrack")
        if not isinstance(takes, (list, tuple)) or len(takes) != _BEATS:
            raise ValueError("invalid claim soundtrack")
        for take in cast(Sequence[object], takes):
            if not _is_uuid(take):
                raise ValueError("invalid claim soundtrack")
        return {"kind": "narration", "takeIds": [cast(str, item) for item in takes]}
    raise ValueError("invalid claim soundtrack")


def _expected_inputs(
    visuals: tuple[str | None, ...], soundtrack: dict[str, object]
) -> list[tuple[str, str, frozenset[str]]]:
    """The distinct references a manifest names, in first-use order.

    Visual slots come first, then the soundtrack, exactly as the manifest
    protocol orders them. One (source, id) pair appears once however often the
    job refers to it, and its allowed MIME types are the intersection of every
    way the job uses it, so one asset cannot be both a still and a WAV.
    """
    order: list[tuple[str, str]] = []
    allowed: dict[tuple[str, str], frozenset[str]] = {}

    def add(source: str, ident: str, mimes: frozenset[str]) -> None:
        key = (source, ident)
        if key in allowed:
            allowed[key] = allowed[key] & mimes
            return
        order.append(key)
        allowed[key] = mimes

    for ident in visuals:
        if ident is not None:
            add("media", ident, _VISUAL_MIMES)
    kind = soundtrack["kind"]
    if kind == "wav":
        add("media", cast(str, soundtrack["assetId"]), _WAV_MIMES)
    elif kind == "narration":
        for ident in cast(list[str], soundtrack["takeIds"]):
            add("take", ident, _TAKE_MIMES)
    return [(source, ident, allowed[(source, ident)]) for source, ident in order]


def _validate_inputs(
    value: object,
    expected: list[tuple[str, str, frozenset[str]]],
) -> tuple[_Input, ...]:
    if not isinstance(value, (list, tuple)) or len(value) != len(expected):
        raise ValueError("invalid claim inputs")
    descriptors: list[_Input] = []
    for index, item in enumerate(cast(Sequence[object], value)):
        if not isinstance(item, Mapping):
            raise TypeError("invalid claim inputs")
        descriptor = cast(Mapping[object, object], item)
        if set(descriptor.keys()) != _INPUT_KEYS:
            raise ValueError("invalid claim inputs")
        source = descriptor["source"]
        ident = descriptor["id"]
        mime = descriptor["mime"]
        length = descriptor["bytes"]
        if not isinstance(source, str) or source not in _SOURCES:
            raise ValueError("invalid claim inputs")
        if not _is_uuid(ident):
            raise ValueError("invalid claim inputs")
        if not isinstance(mime, str):
            raise TypeError("invalid claim inputs")
        if type(length) is not int or length < 1:
            raise ValueError("invalid claim inputs")
        wanted_source, wanted_id, allowed = expected[index]
        if (source, ident) != (wanted_source, wanted_id):
            raise ValueError("invalid claim input order")
        if mime not in allowed:
            raise ValueError("unsupported claim input media type")
        cap = _MAX_FLAC_BYTES if source == "take" else _MAX_INPUT_BYTES
        if length > cap:
            raise ValueError("invalid claim inputs")
        descriptors.append(
            _Input(source=source, id=cast(str, ident), mime=mime, bytes=length)
        )
    return tuple(descriptors)


def _validate_claim(value: object) -> _Claim:
    if not isinstance(value, Mapping):
        raise TypeError("invalid claim")
    claim = cast(Mapping[object, object], value)
    if set(claim.keys()) != _CLAIM_KEYS:
        raise ValueError("invalid claim")
    version = claim["version"]
    if type(version) is not int or version != 1:
        raise ValueError("invalid claim version")
    ids: dict[str, str] = {}
    for key in ("id", "topicId", "revisionId", "lease"):
        item = claim[key]
        if not _is_uuid(item):
            raise ValueError("invalid claim identifier")
        ids[key] = cast(str, item)
    board = _validate_board(claim["board"])
    visuals = _validate_visuals(claim["visuals"])
    soundtrack = _validate_soundtrack(claim["soundtrack"])
    inputs = _validate_inputs(claim["inputs"], _expected_inputs(visuals, soundtrack))
    return _Claim(
        id=ids["id"],
        topic_id=ids["topicId"],
        revision_id=ids["revisionId"],
        lease=ids["lease"],
        board=board,
        visuals=(visuals[0], visuals[1], visuals[2], visuals[3], visuals[4]),
        soundtrack=soundtrack,
        inputs=inputs,
    )


def _download_input(claim: _Claim, index: int, descriptor: _Input, deadline: float) -> bytes:
    """The bytes of one manifest index, bounded by its declared length."""
    url = f"{_API_URL}/preview-jobs/{claim.id}/inputs/{index}"
    try:
        return _exchange(
            "POST",
            url,
            {"lease": claim.lease},
            descriptor.bytes + 1,
            deadline,
            accept="application/octet-stream",
        )
    except _ResponseTooLarge as error:
        raise _JobFailure("media") from error
    except urllib.error.HTTPError as error:
        if error.code == 409:
            raise _LostOwnership() from error
        raise _JobFailure("worker") from error


def _import_inputs(
    claim: _Claim,
    workdir: str,
    cancel: threading.Event,
    deadline: float,
) -> dict[tuple[str, str], str]:
    """Download every indexed input once, under generated local names."""
    token = secrets.token_hex(8)
    paths: dict[tuple[str, str], str] = {}
    for index, descriptor in enumerate(claim.inputs):
        if cancel.is_set():
            raise _Cancelled()
        data = _download_input(claim, index, descriptor, deadline)
        if len(data) != descriptor.bytes:
            raise _JobFailure("media")
        destination = os.path.join(workdir, f"{token}-{index}.input")
        try:
            with open(destination, "wb") as handle:
                handle.write(data)
        except OSError as error:
            raise _JobFailure("worker") from error
        paths[(descriptor.source, descriptor.id)] = destination
    return paths


def _build_assets(
    claim: _Claim, paths: dict[tuple[str, str], str]
) -> renderer.RenderAssets:
    """Five nullable visual paths then the ordered audio paths of the job."""
    visuals = [
        None if ident is None else paths[("media", ident)] for ident in claim.visuals
    ]
    audio: list[str] = []
    kind = claim.soundtrack["kind"]
    if kind == "wav":
        audio.append(paths[("media", cast(str, claim.soundtrack["assetId"]))])
    elif kind == "narration":
        for ident in cast(list[str], claim.soundtrack["takeIds"]):
            audio.append(paths[("take", ident)])
    return renderer.RenderAssets(
        visuals=(visuals[0], visuals[1], visuals[2], visuals[3], visuals[4]),
        audio=tuple(audio),
    )


def _read_artifact(value: object, limit: int) -> bytes:
    """One rendered artifact, size-checked before its bytes are uploaded."""
    if not isinstance(value, str) or value == "" or "\x00" in value:
        raise _JobFailure("worker")
    try:
        size = os.path.getsize(value)
    except OSError as error:
        raise _JobFailure("worker") from error
    if size <= 0:
        raise _JobFailure("worker")
    if size > limit:
        raise _JobFailure("limit")
    try:
        with open(value, "rb") as handle:
            data = handle.read(limit + 1)
    except OSError as error:
        raise _JobFailure("worker") from error
    if len(data) != size:
        raise _JobFailure("worker")
    return data


def _same_visuals(value: object, expected: tuple[str | None, ...]) -> bool:
    if not isinstance(value, (list, tuple)) or len(value) != _BEATS:
        return False
    for item, wanted in zip(cast(Sequence[object], value), expected):
        if item != wanted:
            return False
    return True


def _same_soundtrack(value: object, expected: dict[str, object]) -> bool:
    if not isinstance(value, Mapping):
        return False
    actual = cast(Mapping[object, object], value)
    kind = expected["kind"]
    if actual.get("kind") != kind:
        return False
    if kind == "wav":
        return (
            set(actual.keys()) == {"kind", "assetId"}
            and actual.get("assetId") == expected["assetId"]
        )
    if kind == "narration":
        takes = actual.get("takeIds")
        if set(actual.keys()) != {"kind", "takeIds"}:
            return False
        if not isinstance(takes, (list, tuple)):
            return False
        return list(cast(Sequence[object], takes)) == list(
            cast(list[str], expected["takeIds"])
        )
    return set(actual.keys()) == {"kind"}


def _public_job(value: object, claim: _Claim) -> tuple[str, str | None]:
    """The terminal public job an acknowledgement returned, checked against the claim."""
    if not isinstance(value, Mapping):
        raise TypeError("invalid public job")
    job = cast(Mapping[object, object], value)
    if set(job.keys()) != _JOB_KEYS:
        raise ValueError("invalid public job")
    if (
        job["id"] != claim.id
        or job["topicId"] != claim.topic_id
        or job["revisionId"] != claim.revision_id
    ):
        raise ValueError("invalid public job")
    if not _same_visuals(job["visuals"], claim.visuals):
        raise ValueError("invalid public job")
    if not _same_soundtrack(job["soundtrack"], claim.soundtrack):
        raise ValueError("invalid public job")
    state = job["state"]
    if not isinstance(state, str) or state not in _STATES:
        raise ValueError("invalid public job")
    error = job["error"]
    if state == "failed":
        if not isinstance(error, str) or error not in _ERROR_CODES:
            raise ValueError("invalid public job")
        return state, error
    if error is not None:
        raise ValueError("invalid public job")
    return state, None


def _post_finish(claim: _Claim, payload: dict[str, object]) -> object:
    try:
        return _api_request("POST", f"/preview-jobs/{claim.id}/finish", payload)
    except urllib.error.HTTPError as error:
        if error.code == 409:
            raise _LostOwnership() from error
        raise


def _finish_ready(claim: _Claim, mp4: bytes, vtt: bytes) -> None:
    """Fill the job's terminal state with the verified artifact pair."""
    payload: dict[str, object] = {
        "lease": claim.lease,
        "mp4": base64.b64encode(mp4).decode("ascii"),
        "vtt": base64.b64encode(vtt).decode("ascii"),
    }
    state, error = _public_job(_post_finish(claim, payload), claim)
    if state != "ready" or error is not None:
        raise ValueError("unexpected finish state")


def _report_failure(claim: _Claim, code: renderer.PreviewErrorCode) -> None:
    """Fill the job's terminal state with one sanitized leased failure code."""
    state, error = _public_job(
        _post_finish(claim, {"lease": claim.lease, "error": code}), claim
    )
    if state != "failed" or error != code:
        raise ValueError("unexpected finish state")


@dataclass(frozen=True)
class _Outcome:
    """What one composition attempt produced, or why it produced nothing."""

    code: renderer.PreviewErrorCode | None = None
    mp4: object = None
    vtt: object = None
    lost: bool = False


def _compose(
    claim: _Claim,
    workdir: str,
    cancel: threading.Event,
    deadline: float,
    outcomes: queue.Queue[_Outcome],
) -> None:
    """Import the frozen inputs and render them, reporting one outcome."""
    try:
        paths = _import_inputs(claim, workdir, cancel, deadline)
        assets = _build_assets(claim, paths)
        mp4, vtt = renderer.render(
            claim.board, claim.soundtrack, assets, workdir, cancel
        )
    except _LostOwnership:
        outcomes.put(_Outcome(lost=True))
        return
    except _Cancelled:
        outcomes.put(_Outcome(code="worker"))
        return
    except _JobFailure as failure:
        outcomes.put(_Outcome(code=failure.code))
        return
    except renderer.RenderError as error:
        outcomes.put(_Outcome(code=error.code))
        return
    except Exception:  # noqa: BLE001 - one attempt reports one sanitized code.
        outcomes.put(_Outcome(code="worker"))
        return
    outcomes.put(_Outcome(mp4=mp4, vtt=vtt))


def _refuse_claim(value: object) -> None:
    """Fail a claimed job whose manifest is refused, when it can be named.

    Without this the job would only be handed out again once its lease ends,
    and refused again. The refusal itself is what the process reports, so a
    report that does not get through changes nothing.
    """
    if not isinstance(value, Mapping):
        return
    claim = cast(Mapping[object, object], value)
    ident, lease = claim.get("id"), claim.get("lease")
    if not _is_uuid(ident) or not _is_uuid(lease):
        return
    with suppress(Exception):
        _api_request(
            "POST", f"/preview-jobs/{ident}/finish", {"lease": lease, "error": "worker"}
        )


def _renew(claim: _Claim) -> bool:
    """Renew the claimed lease, or say that no usable answer came back.

    An answer that refuses or redirects the renewal means ownership is gone.
    A dropped connection, a server error or an unreadable body says nothing
    about the lease, so the caller may ask again while it is still live.
    """
    try:
        data = _api_request(
            "POST", f"/preview-jobs/{claim.id}/renew", {"lease": claim.lease}
        )
    except urllib.error.HTTPError as error:
        if error.code < 500:
            raise _LostOwnership() from error
        return False
    except (OSError, ValueError, http.client.HTTPException):
        return False
    if data is not True:
        raise _LostOwnership()
    return True


def _supervise(
    claim: _Claim,
    started: float,
    deadline: float,
    outcomes: queue.Queue[_Outcome],
) -> _Outcome:
    """Await the attempt's outcome while the job stays ours and in time.

    Renewals are scheduled from the moment the job was claimed, not from the
    moment an encoding or a transfer finishes, so ownership stays live however
    long one import or one encode takes. The lease is counted from before the
    request that granted it, so it is never believed to last too long.
    """
    next_renew = started + _RENEW_INTERVAL_SECONDS
    lease_ends = started + _LEASE_SECONDS
    while True:
        try:
            outcome = outcomes.get(timeout=_SUPERVISE_INTERVAL_SECONDS)
        except queue.Empty:
            pass
        else:
            if _monotonic() >= lease_ends:
                raise _LostOwnership()
            return outcome
        now = _monotonic()
        if now >= deadline:
            raise _JobFailure("worker")
        if now >= next_renew:
            if _renew(claim):
                next_renew = now + _RENEW_INTERVAL_SECONDS
                lease_ends = now + _LEASE_SECONDS
            elif _monotonic() >= lease_ends:
                raise _LostOwnership()
            else:
                next_renew = min(now + _RENEW_RETRY_SECONDS, lease_ends)


def _run() -> str:
    started = _monotonic()
    claim_value = _api_request("POST", "/preview-jobs/claim", {})
    if claim_value is None:
        return "idle"
    try:
        claim = _validate_claim(claim_value)
    except (TypeError, ValueError):
        _refuse_claim(claim_value)
        raise
    deadline = started + _JOB_DEADLINE_SECONDS
    cancel = threading.Event()
    outcomes: queue.Queue[_Outcome] = queue.Queue()
    workdir = tempfile.mkdtemp(prefix="veyra-preview-")
    try:
        worker = threading.Thread(
            target=_compose,
            args=(claim, workdir, cancel, deadline, outcomes),
            daemon=True,
        )
        worker.start()
        try:
            outcome = _supervise(claim, started, deadline, outcomes)
            if outcome.lost:
                raise _LostOwnership()
            if outcome.code is not None:
                raise _JobFailure(outcome.code)
            mp4 = _read_artifact(outcome.mp4, _MAX_MP4_BYTES)
            vtt = _read_artifact(outcome.vtt, _MAX_VTT_BYTES)
            _finish_ready(claim, mp4, vtt)
        except _LostOwnership:
            cancel.set()
            worker.join(timeout=_STOP_SECONDS)
            raise
        except _JobFailure as failure:
            cancel.set()
            worker.join(timeout=_STOP_SECONDS)
            _report_failure(claim, failure.code)
            raise
        except BaseException:
            cancel.set()
            worker.join(timeout=_STOP_SECONDS)
            raise
        return f"ready {claim.id}"
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


def main() -> int:
    try:
        result = _run()
    except _JobFailure as failure:
        print(f"composition failed: {failure.code}", file=sys.stderr)
        return 1
    except Exception:  # noqa: BLE001 - the CLI must sanitize every transport/protocol failure.
        print("composition failed", file=sys.stderr)
        return 1
    print(result)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
