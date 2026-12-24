"""Run one Veyra render preparation claim."""

from __future__ import annotations

import http.client
import json
import re
import socket
import sys
import threading
import time
import urllib.request
from typing import Any

_BASE_URL = "http://127.0.0.1:8080"
_TIMEOUT_SECONDS = 10
_UUID = re.compile(
    r"[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\Z"
)
_SLOT_KEYS = {"Hook", "Setup", "Change", "Result", "Takeaway", "Audio"}
_CLAIM_KEYS = {"version", "id", "topicId", "revisionId", "slots", "lease"}
_JOB_KEYS = {"id", "topicId", "revisionId", "slots", "state", "progress", "receipt"}


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req: Any, fp: Any, code: int, msg: str, headers: Any, newurl: str) -> None:
        return None


class _Deadline:
    """One monotonic budget for a whole HTTP operation.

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
        # The claim and report carry a private lease to the local API, so the
        # ambient proxy settings must never be able to see the request.
        urllib.request.ProxyHandler({}),
        _NoRedirect,
        _DeadlineHTTPHandler(deadline),
    )


def _is_uuid(value: object) -> bool:
    return isinstance(value, str) and _UUID.fullmatch(value) is not None


def _valid_slots(value: object) -> bool:
    if not isinstance(value, dict) or set(value) != _SLOT_KEYS:
        return False
    return all(_is_uuid(value[key]) for key in _SLOT_KEYS - {"Audio"}) and (
        value["Audio"] is None or _is_uuid(value["Audio"])
    )


def _validate_claim(value: object) -> dict[str, Any]:
    if not isinstance(value, dict) or set(value) != _CLAIM_KEYS:
        raise ValueError("invalid claim")
    if type(value["version"]) is not int or value["version"] != 1:
        raise ValueError("invalid claim version")
    if not all(_is_uuid(value[key]) for key in ("id", "topicId", "revisionId", "lease")):
        raise ValueError("invalid claim identifier")
    if not _valid_slots(value["slots"]):
        raise ValueError("invalid claim slots")
    return value


def _request(path: str, payload: dict[str, object]) -> object:
    request = urllib.request.Request(
        _BASE_URL + path,
        data=json.dumps(payload, separators=(",", ":")).encode("utf-8"),
        headers={"Content-Type": "application/json", "Accept": "application/json"},
        method="POST",
    )
    deadline = _Deadline(_TIMEOUT_SECONDS)
    try:
        with _opener(deadline).open(request, timeout=_TIMEOUT_SECONDS) as response:
            if response.getcode() != 200:
                raise ValueError("unexpected status")
            body = response.read()
    finally:
        deadline.close()
    # A response that arrived after the budget is spent is a timed-out
    # operation too, even when no single socket call ever reached the timeout.
    if deadline.spent():
        raise ValueError("operation timed out")
    envelope = json.loads(body)
    if not isinstance(envelope, dict) or set(envelope) != {"ret", "data"}:
        raise ValueError("invalid response envelope")
    if type(envelope["ret"]) is not int or envelope["ret"] != 0:
        raise ValueError("invalid response code")
    return envelope["data"]


def _validate_job(value: object, claim: dict[str, Any], progress: int) -> None:
    if not isinstance(value, dict) or set(value) != _JOB_KEYS:
        raise ValueError("invalid public job")
    for key in ("id", "topicId", "revisionId", "slots"):
        if value[key] != claim[key]:
            raise ValueError("report identity mismatch")
    if type(value["progress"]) is not int or value["progress"] != progress:
        raise ValueError("invalid report progress")
    if progress == 50:
        if value["state"] != "running" or value["receipt"] is not None:
            raise ValueError("invalid running report")
        return
    receipt = value["receipt"]
    if (
        value["state"] != "prepared"
        or not isinstance(receipt, dict)
        or set(receipt) != {"version", "jobId"}
        or type(receipt["version"]) is not int
        or receipt["version"] != 1
        or receipt["jobId"] != claim["id"]
    ):
        raise ValueError("invalid prepared report")


def _run() -> str:
    claim_value = _request("/render-jobs/claim", {})
    if claim_value is None:
        return "idle"
    claim = _validate_claim(claim_value)
    path = f"/render-jobs/{claim['id']}/report"
    first = _request(path, {"lease": claim["lease"], "progress": 50})
    _validate_job(first, claim, 50)
    second = _request(path, {"lease": claim["lease"], "progress": 100})
    _validate_job(second, claim, 100)
    return f"prepared {claim['id']}"


def main() -> int:
    try:
        result = _run()
    except Exception:  # noqa: BLE001 - the CLI must sanitize every transport/protocol failure.
        print("Preparation failed", file=sys.stderr)
        return 1
    print(result)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
