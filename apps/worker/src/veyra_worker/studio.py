"""Supervised, loopback-only candidate worker (python -m veyra_worker.studio).

One active claim, ten-second heartbeat/renewal, 45-second lease, bounded local
attempt. Uncertain transport outcomes are never replayed by this worker. The
API is the final CAS fence for stops, consent expiry and changed input heads.
"""
from __future__ import annotations

import json
import queue
import signal
import sys
import threading
import time
import urllib.error
import urllib.parse
from collections.abc import Callable
from typing import Any

from . import composition, studio_media

_INTERVAL = 10.0
_LEASE_SECONDS = 45.0
_JOB_SECONDS = 900.0
_MAX_RESPONSE = 128 * 1024 * 1024
_MAX_FINISH = 90 * 1024 * 1024
_LEASE_KEYS = ("version", "jobId", "leaseId", "step", "inputDigest")


def _ack(value: object, key: str) -> bool:
    return isinstance(value, dict) and set(value) == {key} and value[key] is True


class Worker:
    def __init__(self, api_url: str = "http://127.0.0.1:8080", worker_id: str = "studio-local",
                 clock: Callable[[], float] = time.monotonic) -> None:
        url = urllib.parse.urlsplit(api_url)
        if (url.scheme != "http" or url.hostname not in ("127.0.0.1", "localhost", "::1")
                or url.username is not None or url.password is not None or url.path not in ("", "/") or url.query or url.fragment):
            raise ValueError("studio API must be loopback")
        studio_media.text(worker_id, 200)
        self.api_url = api_url.rstrip("/")
        self.worker_id = worker_id
        self.clock = clock
        self.next_heartbeat = float("-inf")

    def request(self, name: str, payload: object) -> object:
        limit = _MAX_RESPONSE if name == "claim" else 1024 * 1024
        raw = composition._exchange("POST", self.api_url + "/studio-jobs/" + name, payload, limit)
        body = studio_media.record(json.loads(raw), {"ret", "data"})
        if type(body["ret"]) is not int or body["ret"] != 0:
            raise ValueError("invalid studio response")
        return body["data"]

    def heartbeat(self) -> None:
        if self.clock() < self.next_heartbeat:
            return
        data = self.request("heartbeat", {"version": 1, "workerId": self.worker_id,
                                           "capabilities": studio_media.capabilities()})
        if not _ack(data, "accepted"):
            raise ValueError("invalid studio heartbeat")
        self.next_heartbeat = self.clock() + _INTERVAL

    def run_once(self, stop: threading.Event) -> str:
        if stop.is_set():
            return "cancelled"
        self.heartbeat()
        started = self.clock()
        value = self.request("claim", {})
        if value is None:
            return "idle"
        job = studio_media.validate_job(value)
        lease = {key: job[key] for key in _LEASE_KEYS}
        cancel = threading.Event()
        outcomes: queue.Queue[tuple[dict[str, Any] | None, str | None, int | None]] = queue.Queue(maxsize=1)

        def produce() -> None:
            try:
                outcomes.put((studio_media.process(job, cancel), None, None))
            except studio_media.MediaError as error:
                outcomes.put((None, error.code if error.code in studio_media.FAILURES else "worker",
                              error.word if error.code == "speech" else None))
            except Exception:  # noqa: BLE001 - sanitize all adapter failures.
                outcomes.put((None, "worker", None))

        thread = threading.Thread(target=produce, name="studio-candidate", daemon=True)
        thread.start()
        renew_at = started + _INTERVAL
        expires = started + _LEASE_SECONDS
        try:
            while True:
                now = self.clock()
                # Cancellation wins even when a late result is already queued.
                if stop.is_set() or now >= expires:
                    return "cancelled"
                if now >= renew_at:
                    try:
                        if not _ack(self.request("renew", lease), "renewed"):
                            return "cancelled"
                    except (OSError, ValueError):
                        return "cancelled"  # Ownership is uncertain: never submit success.
                    # Count from before dispatch, not from the response.
                    expires = now + _LEASE_SECONDS
                    renew_at = now + _INTERVAL
                    self.heartbeat()
                if self.clock() >= started + _JOB_SECONDS:
                    outcome: tuple[dict[str, Any] | None, str | None, int | None] = (None, "worker", None)
                else:
                    try:
                        outcome = outcomes.get(timeout=0.02)
                    except queue.Empty:
                        continue
                if stop.is_set() or self.clock() >= expires:
                    return "cancelled"
                result, error, misheard = outcome
                payload = dict(lease)
                if error is not None:
                    payload["error"] = error
                    if misheard is not None:
                        payload["misheard"] = misheard
                else:
                    self._validate_result(job["step"], result)
                    payload["result"] = result
                if len(json.dumps(payload, separators=(",", ":")).encode()) > _MAX_FINISH:
                    payload = {**lease, "error": "limit"}
                    error = "limit"
                if stop.is_set() or self.clock() >= expires:
                    return "cancelled"
                try:
                    data = self.request("finish", payload)
                except urllib.error.HTTPError as failure:
                    if failure.code == 409:
                        return "cancelled"
                    raise  # Never send a second terminal write after response loss.
                if not _ack(data, "accepted"):
                    raise ValueError("invalid studio finish")
                return error or "ready"
        finally:
            cancel.set()
            thread.join(timeout=5)

    @staticmethod
    def _validate_result(step: str, result: object) -> None:
        limits = {
            "narration": {"audio": studio_media.AUDIO_LIMIT},
            "visuals": {"clip": studio_media.ASSET_LIMIT},
            "render": {"mp4": 64 * 1024 * 1024, "vtt": 64 * 1024, "srt": 64 * 1024, "cover": studio_media.ASSET_LIMIT},
        }
        if step == "alignment":
            from . import studio_alignment
            studio_alignment.validate_result(result)
            return
        fields = limits[step]
        data = studio_media.record(result, set(fields))
        for key, maximum in fields.items():
            studio_media.decoded(data[key], maximum)

    def run(self, stop: threading.Event) -> None:
        while not stop.is_set():
            try:
                self.run_once(stop)
            except Exception:  # noqa: BLE001 - paths, leases and payloads stay private.
                print("studio worker exchange failed", file=sys.stderr)
            stop.wait(2)


def main() -> int:
    stop = threading.Event()
    for name in (signal.SIGINT, signal.SIGTERM):
        signal.signal(name, lambda *_: stop.set())
    try:
        Worker().run(stop)
    except Exception:  # noqa: BLE001 - sanitized CLI boundary.
        print("studio worker failed", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
