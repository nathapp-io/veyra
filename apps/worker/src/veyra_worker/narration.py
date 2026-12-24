"""Generate one local narration audition for a claimed queued take."""

from __future__ import annotations

import base64
import http.client
import json
import re
import socket
import sys
import threading
import time
import urllib.parse
import urllib.request
from collections.abc import Callable
from contextlib import suppress
from typing import Any, TypedDict, cast

_API_URL = "http://127.0.0.1:8080"
_COMFY_URL = "http://127.0.0.1:8196"

_EXCHANGE_TIMEOUT_SECONDS = 10.0
_POLL_INTERVAL_SECONDS = 2.0
_GENERATION_BUDGET_SECONDS = 15 * 60.0

_MAX_JSON_BYTES = 1024 * 1024
_MAX_VIEW_BYTES = 4 * 1024 * 1024

# The two seams a test may replace to control the monotonic budget clock.
def _clock() -> float:
    return time.monotonic()


def _wait(seconds: float) -> None:
    time.sleep(seconds)


_monotonic: Callable[[], float] = _clock
_sleep: Callable[[float], None] = _wait

_UUID = re.compile(
    r"[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\Z"
)
_PROMPT_UUID = re.compile(
    r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}\Z"
)

_CLAIM_KEYS = {"version", "id", "lease", "line", "voice", "seed"}
_TAKE_KEYS = {"id", "revisionId", "beat", "voice", "seed", "state"}
_BEATS = {"Hook", "Setup", "Change", "Result", "Takeaway"}
_STATES = {"queued", "running", "interrupted", "ready", "failed"}

_VOICE_DESIGN = {
    "River": (
        "Adult female speaking conversational English in a clear, warm midrange. "
        "Lively and matter-of-fact at first, then pleasantly surprised, as if "
        "sharing a discovery with a close friend."
    ),
    "Cedar": (
        "Adult male speaking conversational American English, warm lower midrange "
        "with a little texture. Relaxed, telling a friend what happened, slightly "
        "amused at the unexpected result."
    ),
}


class _Claim(TypedDict):
    version: int
    id: str
    lease: str
    line: str
    voice: str
    seed: int


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req: Any, fp: Any, code: int, msg: str, headers: Any, newurl: str) -> None:
        return None


class _Deadline:
    """One monotonic budget for a whole HTTP exchange.

    A socket timeout bounds one blocking call, so a peer that trickles a byte
    at a time keeps resetting it. This deadline instead shuts the socket down
    when the budget is spent, so connecting, reading the headers and reading
    the complete body all share the same ten seconds.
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
        # Claims and finishes carry a private lease to the local API and the
        # local ComfyUI graph stays on loopback, so ambient proxies must never
        # see either request.
        urllib.request.ProxyHandler({}),
        _NoRedirect,
        _DeadlineHTTPHandler(deadline),
    )


def _is_uuid(value: object) -> bool:
    return isinstance(value, str) and _UUID.fullmatch(value) is not None


def _is_prompt_uuid(value: object) -> bool:
    return isinstance(value, str) and _PROMPT_UUID.fullmatch(value) is not None


def _exchange_json(method: str, url: str, payload: object | None, limit: int) -> object:
    return json.loads(_exchange(method, url, payload, limit))


def _exchange(method: str, url: str, payload: object | None, limit: int) -> bytes:
    data = None if payload is None else json.dumps(payload, separators=(",", ":")).encode("utf-8")
    headers = {"Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    deadline = _Deadline(_EXCHANGE_TIMEOUT_SECONDS)
    try:
        with _opener(deadline).open(request, timeout=_EXCHANGE_TIMEOUT_SECONDS) as response:
            if response.getcode() != 200:
                raise ValueError("unexpected status")
            body = cast(bytes, response.read(limit + 1))
    finally:
        deadline.close()
    # A response that arrived after the exchange budget is spent is a timed
    # out operation too, even when no single socket call ever reached timeout.
    if deadline.spent():
        raise ValueError("operation timed out")
    if len(body) > limit:
        raise ValueError("response too large")
    return body


def _api_request(method: str, path: str, payload: object | None) -> object:
    body = _exchange_json(method, _API_URL + path, payload, _MAX_JSON_BYTES)
    if not isinstance(body, dict) or set(body) != {"ret", "data"}:
        raise ValueError("invalid response envelope")
    if type(body["ret"]) is not int or body["ret"] != 0:
        raise ValueError("invalid response code")
    return body["data"]


def _validate_claim(value: object) -> _Claim:
    if not isinstance(value, dict) or set(value) != _CLAIM_KEYS:
        raise ValueError("invalid claim")
    version = value["version"]
    if type(version) is not int or version != 1:
        raise ValueError("invalid claim version")
    claim_id = value["id"]
    lease = value["lease"]
    if not isinstance(claim_id, str) or not _is_uuid(claim_id):
        raise ValueError("invalid claim identifier")
    if not isinstance(lease, str) or not _is_uuid(lease):
        raise ValueError("invalid claim identifier")
    line = value["line"]
    if not isinstance(line, str) or not line.strip():
        raise ValueError("invalid claim line")
    voice = value["voice"]
    if not isinstance(voice, str) or voice not in _VOICE_DESIGN:
        raise ValueError("invalid claim voice")
    seed = value["seed"]
    if type(seed) is not int or seed < 0 or seed > 2147483647:
        raise ValueError("invalid claim seed")
    return {
        "version": 1,
        "id": claim_id,
        "lease": lease,
        "line": line,
        "voice": voice,
        "seed": seed,
    }


def _prompt_graph(claim: _Claim) -> dict[str, object]:
    return {
        "1": {
            "class_type": "VoxCPM_TTS",
            "inputs": {
                "model_name": "VoxCPM2",
                "lora_name": "None",
                "text": claim["line"],
                "voice_design": _VOICE_DESIGN[claim["voice"]],
                "cfg": 2,
                "steps": 10,
                "normalize_text": False,
                "seed": claim["seed"],
                "force_offload": False,
                "device": "mps",
                "dtype": "auto",
            },
        },
        "2": {
            "class_type": "SaveAudio",
            "inputs": {
                "audio": ["1", 0],
                "filename_prefix": f"veyra/{claim['id']}",
            },
        },
    }


def _submit_prompt(claim: _Claim) -> str:
    reply = _exchange_json(
        "POST", f"{_COMFY_URL}/prompt", {"prompt": _prompt_graph(claim)}, _MAX_JSON_BYTES
    )
    if not isinstance(reply, dict):
        raise TypeError("invalid prompt reply")
    prompt_id = reply.get("prompt_id")
    if not isinstance(prompt_id, str) or not _is_prompt_uuid(prompt_id):
        raise ValueError("invalid prompt id")
    return prompt_id


def _wait_for_success(prompt_id: str, budget_deadline: float) -> dict[str, object]:
    while True:
        if _monotonic() >= budget_deadline:
            raise ValueError("generation budget exhausted")
        history = _exchange_json(
            "GET", f"{_COMFY_URL}/history/{prompt_id}", None, _MAX_JSON_BYTES
        )
        if not isinstance(history, dict):
            raise TypeError("invalid history")
        entry = history.get(prompt_id)
        if entry is not None:
            if not isinstance(entry, dict):
                raise ValueError("invalid history entry")
            status = entry.get("status")
            if not isinstance(status, dict):
                raise ValueError("invalid history status")
            status_str = status.get("status_str")
            if not isinstance(status_str, str):
                raise ValueError("invalid history status")
            if status_str == "error":
                raise ValueError("generation failed")
            if status_str == "success":
                return entry
        remaining = budget_deadline - _monotonic()
        if remaining <= 0:
            raise ValueError("generation budget exhausted")
        _sleep(min(_POLL_INTERVAL_SECONDS, remaining))


def _validate_output_path(filename: str, subfolder: str) -> None:
    if not filename or filename in {".", ".."}:
        raise ValueError("unsafe output path")
    if any(char in filename for char in ("/", "\\", "\x00")):
        raise ValueError("unsafe output path")
    if re.match(r"^[A-Za-z]:", filename):
        raise ValueError("unsafe output path")
    if not subfolder or "\x00" in subfolder:
        raise ValueError("unsafe output path")
    if subfolder.startswith(("/", "\\")) or re.match(r"^[A-Za-z]:", subfolder):
        raise ValueError("unsafe output path")
    segments = re.split(r"[/\\]", subfolder)
    if any(segment in ("", ".", "..") for segment in segments):
        raise ValueError("unsafe output path")
    if segments[0] != "veyra":
        raise ValueError("unsafe output path")


def _extract_output(entry: dict[str, object]) -> tuple[str, str]:
    outputs = entry.get("outputs")
    if not isinstance(outputs, dict):
        raise TypeError("invalid outputs")
    node = outputs.get("2")
    if not isinstance(node, dict):
        raise TypeError("missing audio output")
    audio = node.get("audio")
    if not isinstance(audio, list) or not audio:
        raise TypeError("missing audio output")
    chosen = audio[0]
    if not isinstance(chosen, dict):
        raise TypeError("invalid audio output")
    filename = chosen.get("filename")
    subfolder = chosen.get("subfolder")
    kind = chosen.get("type")
    if not isinstance(filename, str) or not isinstance(subfolder, str) or kind != "output":
        raise ValueError("invalid audio output")
    _validate_output_path(filename, subfolder)
    return filename, subfolder


def _validate_flac(data: bytes) -> None:
    if len(data) <= 42 or data[:4] != b"fLaC":
        raise ValueError("invalid recording")
    if data[4] & 0x7F != 0:
        raise ValueError("invalid recording header")
    if int.from_bytes(data[5:8], "big") != 34:
        raise ValueError("invalid recording header")
    info = data[8:42]
    sample_rate = (info[10] << 12) | (info[11] << 4) | (info[12] >> 4)
    bits_per_sample = (((info[12] & 0x01) << 4) | (info[13] >> 4)) + 1
    if sample_rate <= 0 or not 4 <= bits_per_sample <= 32:
        raise ValueError("invalid recording header")


def _fetch_audio(filename: str, subfolder: str) -> bytes:
    query = urllib.parse.urlencode(
        {"filename": filename, "subfolder": subfolder, "type": "output"}
    )
    audio = _exchange("GET", f"{_COMFY_URL}/view?{query}", None, _MAX_VIEW_BYTES)
    _validate_flac(audio)
    return audio


def _generate(claim: _Claim) -> str:
    budget_deadline = _monotonic() + _GENERATION_BUDGET_SECONDS
    prompt_id = _submit_prompt(claim)
    entry = _wait_for_success(prompt_id, budget_deadline)
    filename, subfolder = _extract_output(entry)
    if _monotonic() >= budget_deadline:
        raise ValueError("generation budget exhausted")
    audio = _fetch_audio(filename, subfolder)
    return base64.b64encode(audio).decode("ascii")


def _validate_take(value: object, claim: _Claim) -> str:
    if not isinstance(value, dict) or set(value) != _TAKE_KEYS:
        raise ValueError("invalid public take")
    take_id = value["id"]
    revision = value["revisionId"]
    beat = value["beat"]
    voice = value["voice"]
    seed = value["seed"]
    state = value["state"]
    if not isinstance(take_id, str) or take_id != claim["id"]:
        raise ValueError("invalid public take")
    if not isinstance(revision, str) or not _is_uuid(revision):
        raise ValueError("invalid public take")
    if not isinstance(beat, str) or beat not in _BEATS:
        raise ValueError("invalid public take")
    if not isinstance(voice, str) or voice != claim["voice"]:
        raise ValueError("invalid public take")
    if type(seed) is not int or seed != claim["seed"]:
        raise ValueError("invalid public take")
    if not isinstance(state, str) or state not in _STATES:
        raise ValueError("invalid public take")
    return state


def _finish(claim: _Claim, audio: str | None) -> str:
    data = _api_request(
        "POST",
        f"/narration-jobs/{claim['id']}/finish",
        {"lease": claim["lease"], "audio": audio},
    )
    return _validate_take(data, claim)


def _run() -> str:
    claim_value = _api_request("POST", "/narration-jobs/claim", {})
    if claim_value is None:
        return "idle"
    claim = _validate_claim(claim_value)
    try:
        audio = _generate(claim)
    except Exception:
        with suppress(Exception):
            _finish(claim, None)
        raise
    state = _finish(claim, audio)
    if state != "ready":
        raise ValueError("unexpected finish state")
    return "ready"


def main() -> int:
    try:
        result = _run()
    except Exception:  # noqa: BLE001 - the CLI must sanitize every transport/protocol failure.
        print("narration failed", file=sys.stderr)
        return 1
    print(result)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
