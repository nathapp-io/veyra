"""Run one Veyra render preparation claim."""

from __future__ import annotations

import json
import re
import sys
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


def _request(opener: Any, path: str, payload: dict[str, object]) -> object:
    request = urllib.request.Request(
        _BASE_URL + path,
        data=json.dumps(payload, separators=(",", ":")).encode("utf-8"),
        headers={"Content-Type": "application/json", "Accept": "application/json"},
        method="POST",
    )
    with opener.open(request, timeout=_TIMEOUT_SECONDS) as response:
        if response.getcode() != 200:
            raise ValueError("unexpected status")
        envelope = json.loads(response.read())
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
    opener = urllib.request.build_opener(_NoRedirect)
    claim_value = _request(opener, "/render-jobs/claim", {})
    if claim_value is None:
        return "idle"
    claim = _validate_claim(claim_value)
    path = f"/render-jobs/{claim['id']}/report"
    first = _request(opener, path, {"lease": claim["lease"], "progress": 50})
    _validate_job(first, claim, 50)
    second = _request(opener, path, {"lease": claim["lease"], "progress": 100})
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
