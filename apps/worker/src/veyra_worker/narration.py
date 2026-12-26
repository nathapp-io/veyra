"""Generate one local narration audition for a claimed queued take."""

from __future__ import annotations

import base64
import http.client
import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import urllib.request
from collections.abc import Callable
from contextlib import suppress
from pathlib import Path
from typing import Any, NotRequired, TypedDict, cast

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
_BEATS = {"Hook", "Setup", "Change", "Result", "Takeaway", "Continuous"}
_STATES = {"queued", "running", "interrupted", "ready", "failed"}

_KOKORO = {"Puck": ("am_puck", 1.05), "Heart": ("af_heart", 1.03)}
_REFERENCES = {"A3": "cc005-river.flac", "C3": "cc005-cedar.flac"}
_VOICE_DESIGN = {
    "C3": (
        "A man chatting with a mate, slightly amused, loose and spontaneous, "
        "talking quietly right into a studio microphone, dry clean unaccompanied speech."
    ),
    "A3": (
        "A woman chatting with a mate, slightly amused, loose and spontaneous, "
        "talking quietly right into a studio microphone, dry clean unaccompanied speech."
    ),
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


_VOICE_DESIGN["D"] = _VOICE_DESIGN["A3"]


class _Claim(TypedDict):
    speed: NotRequired[int]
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
        self._end = _monotonic() + budget
        self._lock = threading.Lock()
        self._socket: socket.socket | None = None
        self.expired = False
        self._timer = threading.Timer(budget, self._expire)
        self._timer.daemon = True
        self._timer.start()

    def remaining(self) -> float:
        return self._end - _monotonic()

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


def _exchange_json(
    method: str,
    url: str,
    payload: object | None,
    limit: int,
    deadline: float | None = None,
) -> object:
    return json.loads(_exchange(method, url, payload, limit, deadline))


def _exchange(
    method: str,
    url: str,
    payload: object | None,
    limit: int,
    deadline: float | None = None,
) -> bytes:
    data = None if payload is None else json.dumps(payload, separators=(",", ":")).encode("utf-8")
    headers = {"Accept": "application/json"}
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
    # generation budget it was bounded by, is a timed out operation too, even
    # when no single socket call ever reached timeout.
    if exchange_deadline.spent():
        raise ValueError("operation timed out")
    if deadline is not None and _monotonic() >= deadline:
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
    if not isinstance(value, dict) or set(value) - {"speed"} != _CLAIM_KEYS:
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
    if not isinstance(voice, str) or (voice not in _VOICE_DESIGN and voice not in _KOKORO):
        raise ValueError("invalid claim voice")
    seed = value["seed"]
    if type(seed) is not int or seed < 0 or seed > 2147483647:
        raise ValueError("invalid claim seed")
    speed = value.get("speed", 100)
    if type(speed) is not int or not 75 <= speed <= 125:
        raise ValueError("invalid claim speed")
    return {
        "speed": speed,
        "version": 1,
        "id": claim_id,
        "lease": lease,
        "line": line,
        "voice": voice,
        "seed": seed,
    }


def _prompt_graph(claim: _Claim) -> dict[str, object]:
    inputs: dict[str, object] = {
        "model_name": "VoxCPM2",
        "lora_name": "None",
        "text": claim["line"],
        "voice_design": _VOICE_DESIGN[claim["voice"]],
        "cfg": 1.4 if claim["voice"] in {"A3", "C3", "D"} else 2,
        "steps": 10,
        "normalize_text": False,
        "seed": claim["seed"],
        "force_offload": False,
        "device": "mps",
        "dtype": "auto",
    }
    graph: dict[str, object] = {
        "1": {"class_type": "VoxCPM_TTS", "inputs": inputs},
        "2": {
            "class_type": "SaveAudio",
            "inputs": {
                "audio": ["1", 0],
                "filename_prefix": f"veyra/{claim['id']}",
            },
        },
    }
    if claim["voice"] in _REFERENCES:
        inputs["voice_config"] = ["4", 0]
        graph["3"] = {"class_type": "LoadAudio", "inputs": {"audio": _REFERENCES[claim["voice"]]}}
        graph["4"] = {
            "class_type": "VoxCPM_VoiceCloning",
            "inputs": {"reference_audio": ["3", 0], "trim_silence": False},
        }
    return graph


def _submit_prompt(claim: _Claim, deadline: float) -> str:
    reply = _exchange_json(
        "POST",
        f"{_COMFY_URL}/prompt",
        {"prompt": _prompt_graph(claim)},
        _MAX_JSON_BYTES,
        deadline,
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
            "GET",
            f"{_COMFY_URL}/history/{prompt_id}",
            None,
            _MAX_JSON_BYTES,
            budget_deadline,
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


_SAMPLE_SIZES = {1: 8, 2: 12, 4: 16, 5: 20, 6: 24}
_STREAMINFO_LENGTH = 34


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


class _BitReader:
    """Reads a frame's bits, most significant first, bounded by the buffer."""

    def __init__(self, data: bytes, start_byte: int, end_byte: int) -> None:
        self._bytes = data
        self._bit = start_byte * 8
        self._limit = end_byte * 8

    @property
    def byte_offset(self) -> int:
        return self._bit >> 3

    def read_bits(self, count: int) -> int:
        if self._bit + count > self._limit:
            return -1
        value = 0
        for index in range(count):
            position = self._bit + index
            value = value * 2 + ((self._bytes[position >> 3] >> (7 - (position & 7))) & 1)
        self._bit += count
        return value

    def skip_bits(self, count: int) -> bool:
        if count < 0 or self._bit + count > self._limit:
            return False
        self._bit += count
        return True

    def read_unary(self) -> int:
        count = 0
        while self._bit < self._limit:
            if (
                (self._bit & 7) == 0
                and self._bit + 8 <= self._limit
                and self._bytes[self._bit >> 3] == 0
            ):
                self._bit += 8
                count += 8
                continue
            position = self._bit
            value = (self._bytes[position >> 3] >> (7 - (position & 7))) & 1
            self._bit += 1
            if value == 1:
                return count
            count += 1
        return -1

    def align_to_byte(self) -> bool:
        aligned = (self._bit + 7) & ~7
        if aligned > self._limit:
            return False
        return self.read_bits(aligned - self._bit) == 0


def _coded_number_length(data: bytes, offset: int) -> int | None:
    if offset >= len(data):
        return None
    lead = data[offset]
    if lead < 0x80:
        return 1
    ones = 0
    while ones < 8 and ((lead >> (7 - ones)) & 1) == 1:
        ones += 1
    if ones < 2 or ones > 7:
        return None
    if offset + ones > len(data):
        return None
    for index in range(1, ones):
        if (data[offset + index] & 0xC0) != 0x80:
            return None
    return ones


def _read_block_size(data: bytes, code: int, cursor: int) -> int | None:
    if code == 0:
        return None
    if code == 1:
        return 192
    if 2 <= code <= 5:
        return 576 << (code - 2)
    if code >= 8:
        return 256 << (code - 8)
    if code == 6:
        return data[cursor] + 1 if cursor < len(data) else None
    if cursor + 2 > len(data):
        return None
    return int.from_bytes(data[cursor : cursor + 2], "big") + 1


def _is_side_channel(assignment: int, channel: int) -> bool:
    if assignment == 8:
        return channel == 1
    if assignment == 9:
        return channel == 0
    if assignment == 10:
        return channel == 1
    return False


def _read_residual(reader: _BitReader, block_size: int, predictor_order: int) -> bool:
    method = reader.read_bits(2)
    if method < 0 or method > 1:
        return False
    parameter_bits = 4 if method == 0 else 5
    escape = 15 if method == 0 else 31
    partition_order = reader.read_bits(4)
    if partition_order < 0:
        return False
    partitions = 1 << partition_order
    partition_samples = block_size >> partition_order
    if partition_samples << partition_order != block_size:
        return False
    for partition in range(partitions):
        samples = partition_samples - (predictor_order if partition == 0 else 0)
        if samples < 0:
            return False
        parameter = reader.read_bits(parameter_bits)
        if parameter < 0:
            return False
        if parameter == escape:
            raw_bits = reader.read_bits(5)
            if raw_bits < 0:
                return False
            if raw_bits > 0 and not reader.skip_bits(raw_bits * samples):
                return False
            continue
        for _ in range(samples):
            if reader.read_unary() < 0:
                return False
            if not reader.skip_bits(parameter):
                return False
    return True


def _read_subframe(reader: _BitReader, channel_bits: int, block_size: int) -> bool:
    if reader.read_bits(1) != 0:
        return False
    subframe_type = reader.read_bits(6)
    if subframe_type < 0:
        return False
    wasted_flag = reader.read_bits(1)
    if wasted_flag != 0 and wasted_flag != 1:
        return False
    wasted = 0
    if wasted_flag == 1:
        unary = reader.read_unary()
        if unary < 0:
            return False
        wasted = unary + 1
    bits_per_sample = channel_bits - wasted
    if bits_per_sample <= 0:
        return False
    if subframe_type == 0:
        return reader.skip_bits(bits_per_sample)
    if subframe_type == 1:
        return reader.skip_bits(bits_per_sample * block_size)
    if 8 <= subframe_type <= 12:
        order = subframe_type - 8
        return reader.skip_bits(bits_per_sample * order) and _read_residual(
            reader, block_size, order
        )
    if subframe_type >= 32:
        order = (subframe_type & 0x1F) + 1
        if not reader.skip_bits(bits_per_sample * order):
            return False
        precision = reader.read_bits(4)
        if precision < 0 or precision == 0x0F:
            return False
        if reader.read_bits(5) < 0:
            return False
        return reader.skip_bits((precision + 1) * order) and _read_residual(
            reader, block_size, order
        )
    return False


def _frame_end(
    data: bytes, offset: int, stream_info_bits: int
) -> tuple[int, int] | None:
    if offset + 6 > len(data):
        return None
    if data[offset] != 0xFF or (data[offset + 1] & 0xFE) != 0xF8:
        return None
    block_size_code = (data[offset + 2] >> 4) & 0x0F
    sample_rate_code = data[offset + 2] & 0x0F
    channel_assignment = (data[offset + 3] >> 4) & 0x0F
    sample_size_code = (data[offset + 3] >> 1) & 0x07
    if (data[offset + 3] & 0x01) != 0:
        return None
    if channel_assignment > 10:
        return None
    if sample_rate_code == 15:
        return None
    if sample_size_code == 0:
        bits_per_sample = stream_info_bits
    else:
        bits_per_sample = _SAMPLE_SIZES.get(sample_size_code, -1)
    if bits_per_sample < 0:
        return None

    cursor = offset + 4
    coded = _coded_number_length(data, cursor)
    if coded is None:
        return None
    cursor += coded

    block_size = _read_block_size(data, block_size_code, cursor)
    if block_size is None:
        return None
    if block_size_code == 6:
        cursor += 1
    if block_size_code == 7:
        cursor += 2
    if sample_rate_code == 12:
        cursor += 1
    elif sample_rate_code == 13 or sample_rate_code == 14:
        cursor += 2
    if cursor >= len(data):
        return None
    if data[cursor] != _crc8(data[offset:cursor]):
        return None

    channels = channel_assignment + 1 if channel_assignment < 8 else 2
    reader = _BitReader(data, cursor + 1, len(data))
    for channel in range(channels):
        channel_bits = bits_per_sample + (
            1 if _is_side_channel(channel_assignment, channel) else 0
        )
        if not _read_subframe(reader, channel_bits, block_size):
            return None
    if not reader.align_to_byte():
        return None
    footer = reader.byte_offset
    if footer + 2 > len(data):
        return None
    checksum = (data[footer] << 8) | data[footer + 1]
    if checksum != _crc16(data[offset:footer]):
        return None
    return footer + 2, block_size


def _stream_info_fields(info: bytes) -> tuple[int, int, int, int, int, int] | None:
    min_block_size = int.from_bytes(info[0:2], "big")
    max_block_size = int.from_bytes(info[2:4], "big")
    if min_block_size < 16 or max_block_size < min_block_size:
        return None
    # Minimum and maximum encoded frame size in bytes. Zero means the encoder
    # did not record the bound; when both are known the minimum cannot exceed
    # the maximum.
    min_frame_size = int.from_bytes(info[4:7], "big")
    max_frame_size = int.from_bytes(info[7:10], "big")
    if min_frame_size != 0 and max_frame_size != 0 and min_frame_size > max_frame_size:
        return None
    sample_rate = (info[10] << 12) | (info[11] << 4) | (info[12] >> 4)
    bits_per_sample = (((info[12] & 0x01) << 4) | (info[13] >> 4)) + 1
    if sample_rate <= 0 or not 4 <= bits_per_sample <= 32:
        return None
    total_samples = ((info[13] & 0x0F) << 32) | int.from_bytes(info[14:18], "big")
    return (
        bits_per_sample,
        min_block_size,
        max_block_size,
        min_frame_size,
        max_frame_size,
        total_samples,
    )


def _is_complete_flac(data: bytes) -> bool:
    if len(data) < 4 + 4 + _STREAMINFO_LENGTH:
        return False
    if data[:4] != b"fLaC":
        return False
    offset = 4
    fields: tuple[int, int, int, int, int, int] | None = None
    first = True
    while True:
        if offset + 4 > len(data):
            return False
        header = data[offset]
        last = (header & 0x80) != 0
        block_type = header & 0x7F
        length = int.from_bytes(data[offset + 1 : offset + 4], "big")
        if block_type == 127:
            return False
        if first and (block_type != 0 or length != _STREAMINFO_LENGTH):
            return False
        if offset + 4 + length > len(data):
            return False
        if first:
            fields = _stream_info_fields(data[offset + 4 : offset + 4 + length])
            if fields is None:
                return False
        first = False
        offset += 4 + length
        if last:
            break
    if fields is None:
        return False
    (
        bits_per_sample,
        min_block_size,
        max_block_size,
        min_frame_size,
        max_frame_size,
        total_samples,
    ) = fields
    frames = 0
    decoded_samples = 0
    previous_block_size: int | None = None
    while offset < len(data):
        next_frame = _frame_end(data, offset, bits_per_sample)
        if next_frame is None:
            return False
        end, block_size = next_frame
        frame_bytes = end - offset
        if block_size > max_block_size:
            return False
        # A recorded encoded frame-size bound constrains every parsed frame;
        # zero on either side means the encoder did not measure that bound.
        if max_frame_size != 0 and frame_bytes > max_frame_size:
            return False
        if min_frame_size != 0 and frame_bytes < min_frame_size:
            return False
        if previous_block_size is not None and previous_block_size < min_block_size:
            return False
        previous_block_size = block_size
        decoded_samples += block_size
        offset = end
        frames += 1
    if frames == 0:
        return False
    return total_samples == 0 or decoded_samples == total_samples


def _validate_flac(data: bytes) -> None:
    if not _is_complete_flac(data):
        raise ValueError("invalid recording")


def _fetch_audio(filename: str, subfolder: str, deadline: float) -> bytes:
    query = urllib.parse.urlencode(
        {"filename": filename, "subfolder": subfolder, "type": "output"}
    )
    audio = _exchange(
        "GET",
        f"{_COMFY_URL}/view?{query}",
        None,
        _MAX_VIEW_BYTES,
        deadline,
    )
    _validate_flac(audio)
    return audio


def _comfy_audio(claim: _Claim, budget_deadline: float) -> bytes:
    prompt_id = _submit_prompt(claim, budget_deadline)
    entry = _wait_for_success(prompt_id, budget_deadline)
    filename, subfolder = _extract_output(entry)
    if _monotonic() >= budget_deadline:
        raise ValueError("generation budget exhausted")
    audio = _fetch_audio(filename, subfolder, budget_deadline)
    return audio


def _remaining(deadline: float) -> float:
    seconds = deadline - _monotonic()
    if seconds <= 0:
        raise ValueError("generation budget exhausted")
    return seconds


def _kokoro_audio(claim: _Claim, deadline: float) -> bytes:
    voice, base_speed = _KOKORO[claim["voice"]]
    # Only the worker operator can configure the executable and model directory.
    # Keep the script off the process command line and out of diagnostics.
    result = subprocess.run(
        [os.environ.get("VEYRA_KOKORO_PYTHON", sys.executable),
         str(Path(__file__).with_name("kokoro_local.py")), voice,
         str(base_speed * claim.get("speed", 100) / 100)],
        input=claim["line"].encode("utf-8"), stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL, timeout=_remaining(deadline), check=True,
    )
    if not result.stdout or len(result.stdout) > 10 * 1024 * 1024:
        raise ValueError("invalid speech output")
    return result.stdout


def _encode_audio(data: bytes, pcm: bool, speed: int, deadline: float) -> bytes:
    # A seekable file lets FFmpeg finalize the FLAC sample count.
    with tempfile.TemporaryDirectory(prefix="veyra-speech-") as work:
        path = Path(work) / "take.flac"
        source = ["-f", "s16le", "-ar", "24000", "-ac", "1"] if pcm else ["-f", "flac"]
        tempo = [] if pcm else ["-af", f"atempo={speed / 100}"]
        subprocess.run(
            ["ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "pipe",
             *source, "-i", "pipe:0", "-map", "0:a:0", "-map_metadata", "-1",
             *tempo, "-sample_fmt", "s16", "-c:a", "flac", str(path)],
            input=data, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            timeout=_remaining(deadline), check=True,
        )
        if path.stat().st_size > _MAX_VIEW_BYTES:
            raise ValueError("recording too large")
        audio = path.read_bytes()
    _validate_flac(audio)
    return audio


def _generate(claim: _Claim) -> str:
    budget_deadline = _monotonic() + _GENERATION_BUDGET_SECONDS
    speed = claim.get("speed", 100)
    if claim["voice"] in _KOKORO:
        audio = _encode_audio(_kokoro_audio(claim, budget_deadline), True, speed, budget_deadline)
    else:
        audio = _comfy_audio(claim, budget_deadline)
        if speed != 100:
            audio = _encode_audio(audio, False, speed, budget_deadline)
    if _monotonic() >= budget_deadline:
        raise ValueError("generation budget exhausted")
    return base64.b64encode(audio).decode("ascii")


def _validate_take(value: object, claim: _Claim) -> str:
    if not isinstance(value, dict) or set(value) - {"speed"} != _TAKE_KEYS:
        raise ValueError("invalid public take")
    speed = value.get("speed", 100)
    if type(speed) is not int or speed != claim.get("speed", 100):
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
