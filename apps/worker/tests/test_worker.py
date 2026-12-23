import io
import json
import runpy
import sys
import urllib.request
from collections.abc import Callable
from contextlib import redirect_stderr, redirect_stdout
from typing import Self, cast
from unittest.mock import patch

import pytest

TOPIC = "11111111-1111-4111-8111-111111111111"
REVISION = "22222222-2222-4222-8222-222222222222"
JOB = "33333333-3333-4333-8333-333333333333"
LEASE = "44444444-4444-4444-8444-444444444444"
ASSET = "55555555-5555-4555-8555-555555555555"
SLOTS: dict[str, str | None] = {key: ASSET for key in ("Hook", "Setup", "Change", "Result", "Takeaway")}
SLOTS["Audio"] = None
CLAIM = {"version": 1, "id": JOB, "topicId": TOPIC, "revisionId": REVISION, "slots": SLOTS, "lease": LEASE}


def job(state: str, progress: int, receipt: object = None) -> dict[str, object]:
    return {"id": JOB, "topicId": TOPIC, "revisionId": REVISION, "slots": SLOTS, "state": state, "progress": progress, "receipt": receipt}


class Response:
    def __init__(self, payload: object, status: int = 200, raw: bytes | None = None) -> None:
        self.status = status
        self._raw = raw if raw is not None else json.dumps({"ret": 0, "data": payload}).encode()

    def read(self) -> bytes:
        return self._raw

    def getcode(self) -> int:
        return self.status

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *args: object) -> None:
        return None


class StubOpener:
    def __init__(self, responses: list[object]) -> None:
        self.responses = responses
        self.requests: list[tuple[urllib.request.Request, float]] = []

    def open(self, request: urllib.request.Request, timeout: float) -> Response:
        self.requests.append((request, timeout))
        response = self.responses.pop(0)
        if isinstance(response, BaseException):
            raise response
        return response  # type: ignore[return-value]


def invoke(responses: list[object]) -> tuple[int, str, str, StubOpener]:
    opener = StubOpener(responses)
    stdout, stderr = io.StringIO(), io.StringIO()
    with (
        patch.object(urllib.request, "build_opener", return_value=opener),
        patch.object(sys, "argv", ["veyra_worker"]),
        redirect_stdout(stdout),
        redirect_stderr(stderr),
    ):
        try:
            runpy.run_module("veyra_worker", run_name="__main__")
            code = 0
        except SystemExit as error:
            code = error.code if isinstance(error.code, int) else 1
    return code, stdout.getvalue(), stderr.getvalue(), opener


def body(request: urllib.request.Request) -> dict[str, object]:
    assert request.data is not None
    return cast(dict[str, object], json.loads(cast(bytes, request.data)))


def test_idle_claim_is_one_post_and_has_no_reports() -> None:
    code, out, err, opener = invoke([Response(None)])
    assert (code, out, err) == (0, "idle\n", "")
    assert len(opener.requests) == 1
    request, timeout = opener.requests[0]
    assert (request.method, request.full_url, body(request), timeout) == ("POST", "http://127.0.0.1:8080/render-jobs/claim", {}, 10)


def test_valid_claim_reports_fifty_then_hundred_and_prints_receipt() -> None:
    code, out, err, opener = invoke([Response(CLAIM), Response(job("running", 50)), Response(job("prepared", 100, {"version": 1, "jobId": JOB}))])
    assert (code, out, err) == (0, f"prepared {JOB}\n", "")
    assert [request.full_url for request, _ in opener.requests] == [
        "http://127.0.0.1:8080/render-jobs/claim",
        f"http://127.0.0.1:8080/render-jobs/{JOB}/report",
        f"http://127.0.0.1:8080/render-jobs/{JOB}/report",
    ]
    assert [body(request) for request, _ in opener.requests] == [{}, {"lease": LEASE, "progress": 50}, {"lease": LEASE, "progress": 100}]
    assert all(timeout == 10 for _, timeout in opener.requests)


@pytest.mark.parametrize("bad_claim", [
    {**CLAIM, "version": 2}, {**CLAIM, "version": 1.0}, {**CLAIM, "id": "not-a-uuid"},
    {**CLAIM, "id": "00000000-0000-0000-0000-000000000000"},
    {**CLAIM, "id": "33333333-3333-0333-8333-333333333333"},
    {**CLAIM, "id": "33333333-3333-4333-0333-333333333333"},
    {**CLAIM, "slots": {**SLOTS, "Hook": None}}, {**CLAIM, "extra": True},
])
def test_invalid_claim_fails_without_reports(bad_claim: object) -> None:
    code, out, err, opener = invoke([Response(bad_claim)])
    assert (code, out, err) == (1, "", "Preparation failed\n")
    assert len(opener.requests) == 1


def test_invalid_responses_and_transport_failures_are_sanitized() -> None:
    for response in [Response(None, 503), Response(None, raw=b"not json"), TimeoutError()]:
        code, out, err, _ = invoke([response])
        assert (code, out, err) == (1, "", "Preparation failed\n")


def test_failed_fifty_never_sends_hundred_and_lost_finish_is_not_retried() -> None:
    code, out, err, opener = invoke([Response(CLAIM), Response(job("interrupted", 0))])
    assert (code, out, err) == (1, "", "Preparation failed\n")
    assert [body(request)["progress"] for request, _ in opener.requests[1:]] == [50]
    code, out, err, opener = invoke([Response(CLAIM), Response(job("running", 50)), TimeoutError()])
    assert (code, out, err) == (1, "", "Preparation failed\n")
    assert [body(request)["progress"] for request, _ in opener.requests[1:]] == [50, 100]


def test_redirect_is_rejected_without_contacting_target() -> None:
    code, out, err, opener = invoke([Response(None, 302)])
    assert (code, out, err) == (1, "", "Preparation failed\n")
    assert len(opener.requests) == 1


@pytest.mark.parametrize("alter", [
    lambda value: value.update(id=REVISION),
    lambda value: value.update(topicId=REVISION),
    lambda value: value.update(revisionId=TOPIC),
    lambda value: value.update(slots={**SLOTS, "Hook": TOPIC}),
    lambda value: value.update(progress=0),
    lambda value: value.update(state="interrupted"),
    lambda value: value.update(receipt={"version": 1, "jobId": JOB}),
])
def test_each_mismatched_fifty_report_field_fails(alter: Callable[[dict[str, object]], None]) -> None:
    altered = job("running", 50)
    alter(altered)
    code, out, err, opener = invoke([Response(CLAIM), Response(altered)])
    assert (code, out, err) == (1, "", "Preparation failed\n")
    assert len(opener.requests) == 2


def test_mismatched_completion_receipt_fails_without_retry() -> None:
    bad = job("prepared", 100, {"version": 1, "jobId": TOPIC})
    code, out, err, opener = invoke([Response(CLAIM), Response(job("running", 50)), Response(bad)])
    assert (code, out, err) == (1, "", "Preparation failed\n")
    assert [body(request)["progress"] for request, _ in opener.requests[1:]] == [50, 100]


@pytest.mark.parametrize("response", [
    Response(None, raw=b'{"ret":0,"data":null,"extra":true}'),
    Response(None, raw=b'{"ret":true,"data":null}'),
])
def test_envelope_must_be_exact_with_integer_zero_ret(response: Response) -> None:
    code, out, err, _ = invoke([response])
    assert (code, out, err) == (1, "", "Preparation failed\n")


@pytest.mark.parametrize("responses", [
    [Response(None, 302)],
    [Response(CLAIM), Response(job("running", 50), 302)],
    [Response(CLAIM), Response(job("running", 50)), Response(job("prepared", 100, {"version": 1, "jobId": JOB}), 302)],
])
def test_redirect_at_each_operation_never_contacts_target(responses: list[object]) -> None:
    expected_requests = len(responses)
    code, out, err, opener = invoke(responses)
    assert (code, out, err) == (1, "", "Preparation failed\n")
    assert len(opener.requests) == expected_requests
    assert all(request.full_url.startswith("http://127.0.0.1:8080/") for request, _ in opener.requests)
