"""Compose one synchronized private video preview.

The renderer takes the frozen board, soundtrack choice and local asset paths a
claimed preview job supplied, computes the integer 30 fps / 48 kHz timeline
before encoding, writes one fast-start H.264/AAC MP4 and its adjacent WebVTT
captions, and cleans every temporary file on every exit. FFmpeg and ffprobe are
always invoked with argument arrays, local-file protocols only, bounded
processes, decode dimensions, temperature file usage and output bytes. Raw
tool output, input paths and input bytes never leave this module in an error.
"""

from __future__ import annotations

import json
import os
import re
import secrets
import shutil
import subprocess
import tempfile
import time
from collections.abc import Mapping, Sequence
from contextlib import suppress
from dataclasses import dataclass
from io import BytesIO
from typing import BinaryIO, Literal, cast

from PIL import Image, ImageDraw, ImageFont

from .still_limits import MAX_STILL_DIMENSION, MAX_STILL_PIXELS, still_within_limits

_WIDTH = 720
_HEIGHT = 1280
_FPS = 30
_SAMPLE_RATE = 48000
_SAMPLES_PER_FRAME = 1600
_MP4_PIXEL_FORMAT = "yuv420p"

_MAX_CLIP_DIMENSION = 4096
_MAX_DURATION_SECONDS = 450
_MAX_DECODE_SECONDS = _MAX_DURATION_SECONDS + 1
_MAX_MP4_BYTES = 64 * 1024 * 1024
_MAX_VTT_BYTES = 64 * 1024
_MAX_TEMP_BYTES = 512 * 1024 * 1024

_PROBE_TIMEOUT_SECONDS = 30.0
_DECODE_TIMEOUT_SECONDS = 120.0
_ENCODE_TIMEOUT_SECONDS = 15 * 60.0
_POLL_SECONDS = 0.02

_STYLES = ("Color", "Simple", "Documentary")

_UUID = re.compile(
    r"[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\Z"
)
_SCHEME = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*:")
_DRIVE = re.compile(r"^[A-Za-z]:[\\/]")

_IMAGE_FORMATS = frozenset(
    {"png_pipe", "jpeg_pipe", "png", "jpeg", "mjpeg", "jpg_pipe", "image2", "image2pipe"}
)
_MP4_FORMATS = frozenset({"mov", "mp4", "m4a", "3gp", "3g2", "mj2"})
_SUPPORTED_VISUAL_KINDS = frozenset({"image", "clip"})

# Restrict every probe and input to the demuxers the renderer accepts, so a
# playlist such as FFconcat or HLS is refused before it can dereference a
# referenced local or remote file.
_DEMUXER_WHITELIST = ",".join(
    sorted(set(_IMAGE_FORMATS) | {"mov", "wav", "flac", "s16le"})
)
_AUDIO_LENGTH_TOLERANCE = 2

# WAV codec tags whose block_align maps one-to-one to sample frames, and the
# block ADPCM codecs whose blocks decode to several samples each.
_WAVE_FORMAT_MS_ADPCM = 0x0002
_WAVE_FORMAT_IMA_ADPCM = 0x0011
_WAVE_FORMAT_EXTENSIBLE = 0xFFFE
_SIMPLE_WAV_CODECS = frozenset({0x0001, 0x0003, 0x0006, 0x0007})
_BLOCK_WAV_CODECS = frozenset({_WAVE_FORMAT_MS_ADPCM, _WAVE_FORMAT_IMA_ADPCM})
# The fixed KSDATAFORMAT_SUBTYPE_* GUID bytes after its first 16-bit tag.
_KSDATAFORMAT_SUFFIX = bytes.fromhex("000000001000800000aa00389b71")

_FIELD_COLORS: dict[str, tuple[int, int, int]] = {
    "Color": (13, 17, 23),
    "Simple": (244, 241, 234),
    "Documentary": (13, 17, 23),
}

PreviewErrorCode = Literal["media", "duration", "limit", "tooling", "worker"]
SoundtrackKind = Literal["silent", "wav", "narration"]
MediaKind = Literal["image", "clip", "wav", "flac"]

_Visuals = tuple[str | None, str | None, str | None, str | None, str | None]


class RenderError(RuntimeError):
    """One sanitized composition failure carrying its public failure code."""

    def __init__(self, code: PreviewErrorCode, message: str) -> None:
        super().__init__(message)
        self.code: PreviewErrorCode = code


@dataclass(frozen=True)
class RenderAssets:
    """Five nullable visual paths and ordered audio paths."""

    visuals: _Visuals
    audio: tuple[str, ...] = ()


@dataclass(frozen=True)
class _Scene:
    seconds: int
    line: str
    caption: str
    note: str


@dataclass(frozen=True)
class _Board:
    style: str
    scenes: tuple[_Scene, _Scene, _Scene, _Scene, _Scene]

    @property
    def captions(self) -> tuple[str, str, str, str, str]:
        return (
            self.scenes[0].caption,
            self.scenes[1].caption,
            self.scenes[2].caption,
            self.scenes[3].caption,
            self.scenes[4].caption,
        )


@dataclass(frozen=True)
class _Soundtrack:
    kind: SoundtrackKind


@dataclass(frozen=True)
class _Assets:
    visuals: _Visuals
    audio: tuple[str, ...]


@dataclass(frozen=True)
class _Tools:
    ffmpeg: str
    ffprobe: str


@dataclass(frozen=True)
class _MediaInfo:
    kind: MediaKind
    width: int
    height: int
    seconds: float | None = None


@dataclass(frozen=True)
class _AudioContainer:
    sample_rate: int
    frames: int | None
    # Codec padding frames a decoder may add beyond the declared length.
    extra_frames: int = 0


@dataclass(frozen=True)
class _Visual:
    path: str
    is_clip: bool
    seconds: float | None = None


@dataclass(frozen=True)
class _Caption:
    path: str
    x: int
    y: int


@dataclass(frozen=True)
class _Timeline:
    frames: tuple[int, int, int, int, int]
    starts: tuple[int, int, int, int, int]
    cues_ms: tuple[tuple[int, int], tuple[int, int], tuple[int, int], tuple[int, int], tuple[int, int]]


class _Budget:
    """The temporary file budget shared by every file one render writes."""

    def __init__(self, limit: int) -> None:
        self._limit = limit
        self._used = 0

    def remaining(self) -> int:
        return max(0, self._limit - self._used)

    def reserve(self, size: int) -> None:
        if size < 0 or self._used + size > self._limit:
            raise RenderError("limit", "temporary file budget exceeded")
        self._used += size


def _is_uuid(value: object) -> bool:
    return isinstance(value, str) and _UUID.fullmatch(value) is not None


def _valid_text(value: object, allow_blank: bool) -> str:
    if not isinstance(value, str):
        raise RenderError("media", "invalid storyboard")
    if "\x00" in value:
        raise RenderError("media", "invalid storyboard")
    try:
        value.encode("utf-8")
    except UnicodeEncodeError as error:
        raise RenderError("media", "invalid storyboard") from error
    if not allow_blank and value.strip() == "":
        raise RenderError("media", "invalid storyboard")
    return value


def _validate_board(value: object) -> _Board:
    if not isinstance(value, Mapping):
        raise RenderError("media", "invalid storyboard")
    mapping = cast(Mapping[object, object], value)
    if set(mapping.keys()) != {"style", "scenes"}:
        raise RenderError("media", "invalid storyboard")
    style = mapping["style"]
    if not isinstance(style, str) or style not in _STYLES:
        raise RenderError("media", "invalid storyboard")
    scenes_value = mapping["scenes"]
    if not isinstance(scenes_value, (list, tuple)) or len(scenes_value) != 5:
        raise RenderError("media", "invalid storyboard")
    scenes: list[_Scene] = []
    for item in cast(Sequence[object], scenes_value):
        if not isinstance(item, Mapping):
            raise RenderError("media", "invalid storyboard")
        scene = cast(Mapping[object, object], item)
        if set(scene.keys()) != {"seconds", "line", "caption", "note"}:
            raise RenderError("media", "invalid storyboard")
        seconds = scene["seconds"]
        if type(seconds) is not int or not 1 <= seconds <= 90:
            raise RenderError("media", "invalid storyboard")
        scenes.append(
            _Scene(
                seconds=seconds,
                line=_valid_text(scene["line"], allow_blank=False),
                caption=_valid_text(scene["caption"], allow_blank=False),
                note=_valid_text(scene["note"], allow_blank=True),
            )
        )
    return _Board(
        style=style,
        scenes=(scenes[0], scenes[1], scenes[2], scenes[3], scenes[4]),
    )


def _validate_soundtrack(value: object) -> _Soundtrack:
    if not isinstance(value, Mapping):
        raise RenderError("media", "invalid soundtrack")
    mapping = cast(Mapping[object, object], value)
    kind = mapping.get("kind")
    if kind == "silent":
        if set(mapping.keys()) != {"kind"}:
            raise RenderError("media", "invalid soundtrack")
        return _Soundtrack("silent")
    if kind == "wav":
        if set(mapping.keys()) != {"kind", "assetId"} or not _is_uuid(mapping.get("assetId")):
            raise RenderError("media", "invalid soundtrack")
        return _Soundtrack("wav")
    if kind == "narration":
        if set(mapping.keys()) != {"kind", "takeIds"}:
            raise RenderError("media", "invalid soundtrack")
        take_ids = mapping.get("takeIds")
        if not isinstance(take_ids, (list, tuple)) or len(take_ids) != 5:
            raise RenderError("media", "invalid soundtrack")
        if not all(_is_uuid(item) for item in cast(Sequence[object], take_ids)):
            raise RenderError("media", "invalid soundtrack")
        return _Soundtrack("narration")
    raise RenderError("media", "invalid soundtrack")


def _local_path(value: object) -> str:
    if isinstance(value, str):
        raw = value
    elif isinstance(value, os.PathLike):
        path_value = os.fspath(cast("os.PathLike[str]", value))
        if not isinstance(path_value, str):
            raise RenderError("media", "invalid asset path")
        raw = path_value
    else:
        raise RenderError("media", "invalid asset path")
    if raw == "" or any(character in raw for character in ("\x00", "\n", "\r")):
        raise RenderError("media", "invalid asset path")
    if _SCHEME.match(raw) is not None and _DRIVE.match(raw) is None:
        raise RenderError("media", "forbidden external reference in asset path")
    if not os.path.isfile(raw):
        raise RenderError("media", "missing or unreadable input media")
    return raw


def _normalize_assets(value: object, soundtrack: _Soundtrack) -> _Assets:
    visuals_value: object
    audio_value: object
    if isinstance(value, RenderAssets):
        visuals_value = value.visuals
        audio_value = value.audio
    elif isinstance(value, Mapping):
        mapping = cast(Mapping[object, object], value)
        if set(mapping.keys()) != {"visuals", "audio"}:
            raise RenderError("media", "invalid assets")
        visuals_value = mapping["visuals"]
        audio_value = mapping["audio"]
    elif isinstance(value, (list, tuple)) and len(value) == 2:
        pair = cast(Sequence[object], value)
        visuals_value = pair[0]
        audio_value = pair[1]
    else:
        raise RenderError("media", "invalid assets")
    if not isinstance(visuals_value, (list, tuple)) or len(visuals_value) != 5:
        raise RenderError("media", "invalid assets")
    slots = cast(Sequence[object], visuals_value)
    visual_paths: list[str | None] = []
    for slot in slots:
        visual_paths.append(None if slot is None else _local_path(slot))
    visuals: _Visuals = (
        visual_paths[0],
        visual_paths[1],
        visual_paths[2],
        visual_paths[3],
        visual_paths[4],
    )
    if not isinstance(audio_value, (list, tuple)):
        raise RenderError("media", "invalid assets")
    audio = tuple(_local_path(slot) for slot in cast(Sequence[object], audio_value))
    expected_audio = 0 if soundtrack.kind == "silent" else 1 if soundtrack.kind == "wav" else 5
    if len(audio) != expected_audio:
        raise RenderError("media", "invalid soundtrack audio inputs")
    return _Assets(visuals=visuals, audio=audio)


def _prepare_workdir(value: object) -> str:
    if isinstance(value, str):
        raw = value
    elif isinstance(value, os.PathLike):
        path_value = os.fspath(cast("os.PathLike[str]", value))
        if not isinstance(path_value, str):
            raise RenderError("media", "invalid work directory")
        raw = path_value
    else:
        raise RenderError("media", "invalid work directory")
    if (
        raw == ""
        or "\x00" in raw
        or (_SCHEME.match(raw) is not None and _DRIVE.match(raw) is None)
    ):
        raise RenderError("media", "invalid work directory")
    try:
        os.makedirs(raw, exist_ok=True)
    except OSError as error:
        raise RenderError("media", "unusable work directory") from error
    if not os.path.isdir(raw):
        raise RenderError("media", "unusable work directory")
    return raw


def _cancel_requested(cancel: object) -> bool:
    if cancel is None:
        return False
    if isinstance(cancel, bool):
        return cancel
    is_set = getattr(cancel, "is_set", None)
    if callable(is_set):
        return bool(cast(object, is_set()))
    if callable(cancel):
        return bool(cast(object, cancel()))
    return False


def _check_cancel(cancel: object) -> None:
    if _cancel_requested(cancel):
        raise RenderError("worker", "render cancelled")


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


def _run_command(
    argv: list[str],
    timeout: float,
    cancel: object,
    output_path: str | None = None,
    max_output_bytes: int | None = None,
    limit_error: tuple[PreviewErrorCode, str] | None = None,
) -> None:
    try:
        process = subprocess.Popen(
            argv,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    except OSError as error:
        raise RenderError("tooling", "local media tools unavailable") from error
    deadline = time.monotonic() + timeout
    try:
        while True:
            _check_cancel(cancel)
            return_code = process.poll()
            if return_code is not None:
                if return_code != 0:
                    raise RenderError("media", "media processing failed")
                return
            if time.monotonic() >= deadline:
                raise RenderError("worker", "media operation timed out")
            if output_path is not None and max_output_bytes is not None:
                size = 0
                with suppress(OSError):
                    size = os.path.getsize(output_path)
                if size > max_output_bytes:
                    code, message = limit_error or ("limit", "output exceeds the configured limit")
                    raise RenderError(code, message)
            time.sleep(_POLL_SECONDS)
    finally:
        if process.poll() is None:
            _terminate(process)


def _capture_command(
    argv: list[str],
    timeout: float,
    cancel: object,
    workdir: str,
    max_bytes: int,
) -> tuple[int, bytes]:
    try:
        with tempfile.TemporaryFile(dir=workdir) as sink:
            try:
                process = subprocess.Popen(
                    argv,
                    stdin=subprocess.DEVNULL,
                    stdout=sink,
                    stderr=subprocess.DEVNULL,
                )
            except OSError as error:
                raise RenderError("tooling", "local media tools unavailable") from error
            deadline = time.monotonic() + timeout
            return_code = -1
            try:
                while True:
                    _check_cancel(cancel)
                    polled = process.poll()
                    if polled is not None:
                        return_code = polled
                        break
                    if time.monotonic() >= deadline:
                        raise RenderError("worker", "media operation timed out")
                    try:
                        written = os.fstat(sink.fileno()).st_size
                    except OSError:
                        written = 0
                    if written > max_bytes:
                        raise RenderError("media", "invalid or unsupported input media")
                    time.sleep(_POLL_SECONDS)
            finally:
                if process.poll() is None:
                    _terminate(process)
            sink.seek(0)
            data = sink.read(max_bytes + 1)
    except OSError as error:
        raise RenderError("worker", "local temporary storage unavailable") from error
    if len(data) > max_bytes:
        raise RenderError("media", "invalid or unsupported input media")
    return return_code, data


def _resolve_tools(cancel: object, workdir: str) -> _Tools:
    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    if not ffmpeg or not ffprobe:
        raise RenderError("tooling", "ffmpeg and ffprobe are required")
    return_code, output = _capture_command(
        [ffmpeg, "-hide_banner", "-encoders"],
        _PROBE_TIMEOUT_SECONDS,
        cancel,
        workdir,
        1024 * 1024,
    )
    if return_code != 0:
        raise RenderError("tooling", "local media tools are unavailable")
    text = output.decode("utf-8", errors="replace")
    has_h264 = False
    has_aac = False
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith("V") and (
            "libx264" in line or "H.264" in line or re.search(r"\bh264\b", line)
        ):
            has_h264 = True
        if stripped.startswith("A") and re.search(r"(?:^|\s)aac(?:\s|$)", line):
            has_aac = True
    if not has_h264 or not has_aac:
        raise RenderError("tooling", "ffmpeg lacks H.264 or AAC encoding")
    return _Tools(ffmpeg=ffmpeg, ffprobe=ffprobe)


def _probe_media(
    path: str,
    tools: _Tools,
    cancel: object,
    workdir: str,
) -> _MediaInfo:
    command = [
        tools.ffprobe,
        "-v",
        "error",
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        _DEMUXER_WHITELIST,
        "-show_entries",
        (
            "format=format_name:"
            "stream=codec_type,codec_name,width,height,sample_rate,channels,avg_frame_rate,duration"
        ),
        "-of",
        "json",
        path,
    ]
    return_code, output = _capture_command(
        command,
        _PROBE_TIMEOUT_SECONDS,
        cancel,
        workdir,
        256 * 1024,
    )
    if return_code != 0:
        raise RenderError("media", "invalid or unsupported input media")
    try:
        parsed: object = json.loads(output.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise RenderError("media", "invalid or unsupported input media") from error
    if not isinstance(parsed, dict):
        raise RenderError("media", "invalid or unsupported input media")
    info = cast(dict[str, object], parsed)
    format_value = info.get("format")
    if not isinstance(format_value, dict):
        raise RenderError("media", "invalid or unsupported input media")
    format_name = cast(dict[str, object], format_value).get("format_name")
    if not isinstance(format_name, str):
        raise RenderError("media", "invalid or unsupported input media")
    tokens = [token.strip() for token in format_name.split(",") if token.strip()]
    if not tokens:
        raise RenderError("media", "invalid or unsupported input media")

    width: int | None = None
    height: int | None = None
    has_audio = False
    seconds: float | None = None
    streams_value = info.get("streams")
    if not isinstance(streams_value, list):
        raise RenderError("media", "invalid or unsupported input media")
    for item in cast(Sequence[object], streams_value):
        if not isinstance(item, dict):
            continue
        stream = cast(dict[str, object], item)
        codec_type = stream.get("codec_type")
        if codec_type == "audio":
            has_audio = True
        if codec_type == "video" and width is None:
            stream_width = stream.get("width")
            stream_height = stream.get("height")
            if type(stream_width) is int and type(stream_height) is int:
                width = stream_width
                height = stream_height
                with suppress(ValueError, OverflowError):
                    duration = float(str(stream.get("duration")))
                    if 0 < duration < 86400:
                        seconds = duration

    token_set = set(tokens)
    if token_set <= _IMAGE_FORMATS:
        if width is None or height is None:
            raise RenderError("media", "invalid or unsupported input media")
        _check_still_dimensions(width, height)
        return _MediaInfo(kind="image", width=width, height=height)
    if token_set <= _MP4_FORMATS and bool(token_set & {"mov", "mp4"}):
        if width is None or height is None:
            raise RenderError("media", "invalid or unsupported input media")
        _check_clip_dimensions(width, height)
        return _MediaInfo(kind="clip", width=width, height=height, seconds=seconds)
    if token_set == {"wav"}:
        if not has_audio:
            raise RenderError("media", "invalid or unsupported input media")
        return _MediaInfo(kind="wav", width=0, height=0)
    if token_set == {"flac"}:
        if not has_audio:
            raise RenderError("media", "invalid or unsupported input media")
        return _MediaInfo(kind="flac", width=0, height=0)
    raise RenderError("media", "invalid or unsupported input media")


def _check_still_dimensions(width: int, height: int) -> None:
    if width <= 0 or height <= 0:
        raise _invalid_media()
    if not still_within_limits(width, height):
        raise RenderError(
            "limit",
            f"image exceeds {MAX_STILL_DIMENSION} pixels on a side"
            f" or {MAX_STILL_PIXELS} in total",
        )


def _check_clip_dimensions(width: int, height: int) -> None:
    if width <= 0 or height <= 0:
        raise _invalid_media()
    if width > _MAX_CLIP_DIMENSION or height > _MAX_CLIP_DIMENSION:
        raise RenderError("limit", f"clip dimensions exceed {_MAX_CLIP_DIMENSION} pixels")


def _invalid_media() -> RenderError:
    return RenderError("media", "invalid or unsupported input media")


def _adpcm_block_samples(codec: int, block_bytes: int, channels: int, bits: int) -> int:
    """Decoded frames in a full or short final ADPCM block."""
    if codec == _WAVE_FORMAT_IMA_ADPCM:
        # One predictor per channel, then interleaved groups of eight nibbles.
        group = 4 * channels
        if block_bytes < group or block_bytes % group:
            raise _invalid_media()
        return 1 + 8 * (block_bytes // group - 1)
    # MS ADPCM stores two initial samples in each seven-byte channel header.
    payload_bits = (block_bytes - 7 * channels) * 8
    frame_bits = bits * channels
    if payload_bits < 0 or frame_bits <= 0 or payload_bits % frame_bits:
        raise _invalid_media()
    return 2 + payload_bits // frame_bits


def _inspect_wav(source: str) -> _AudioContainer:
    try:
        size = os.path.getsize(source)
        with open(source, "rb") as handle:
            header = handle.read(12)
            if (
                len(header) != 12
                or header[:4] != b"RIFF"
                or header[8:12] != b"WAVE"
            ):
                raise _invalid_media()
            riff_size = int.from_bytes(header[4:8], "little")
            riff_end = riff_size + 8
            if riff_end < 12 or riff_end > size:
                raise _invalid_media()
            offset = 12
            sample_rate: int | None = None
            codec: int | None = None
            channels = 0
            bits = 0
            block_align: int | None = None
            block_samples: int | None = None
            data_bytes: int | None = None
            fact_frames: int | None = None
            chunks = 0
            while offset + 8 <= riff_end:
                chunks += 1
                if chunks > 4096:
                    raise _invalid_media()
                handle.seek(offset)
                chunk_header = handle.read(8)
                if len(chunk_header) != 8:
                    raise _invalid_media()
                chunk_id = chunk_header[:4]
                chunk_size = int.from_bytes(chunk_header[4:8], "little")
                data_start = offset + 8
                data_end = data_start + chunk_size
                if data_end > riff_end:
                    raise _invalid_media()
                if chunk_id == b"fmt ":
                    if chunk_size < 16 or codec is not None:
                        raise _invalid_media()
                    handle.seek(data_start)
                    wanted = min(chunk_size, 40)
                    fmt = handle.read(wanted)
                    if len(fmt) != wanted:
                        raise _invalid_media()
                    format_tag = int.from_bytes(fmt[0:2], "little")
                    channels = int.from_bytes(fmt[2:4], "little")
                    rate = int.from_bytes(fmt[4:8], "little")
                    byte_rate = int.from_bytes(fmt[8:12], "little")
                    align = int.from_bytes(fmt[12:14], "little")
                    bits = int.from_bytes(fmt[14:16], "little")
                    if format_tag == _WAVE_FORMAT_EXTENSIBLE:
                        if chunk_size < 40:
                            raise _invalid_media()
                        cb_size = int.from_bytes(fmt[16:18], "little")
                        if cb_size < 22 or cb_size > chunk_size - 18:
                            raise _invalid_media()
                        if fmt[26:40] != _KSDATAFORMAT_SUFFIX:
                            raise _invalid_media()
                        codec = int.from_bytes(fmt[24:26], "little")
                    else:
                        codec = format_tag
                        if chunk_size >= 18:
                            cb_size = int.from_bytes(fmt[16:18], "little")
                            if cb_size > chunk_size - 18:
                                raise _invalid_media()
                            if (
                                codec in _BLOCK_WAV_CODECS
                                and cb_size >= 2
                                and chunk_size >= 20
                            ):
                                declared = int.from_bytes(fmt[18:20], "little")
                                if declared <= 0:
                                    raise _invalid_media()
                                block_samples = declared
                    if codec == 0 or channels <= 0 or rate <= 0 or align <= 0:
                        raise _invalid_media()
                    if codec in _SIMPLE_WAV_CODECS and (
                        bits <= 0 or byte_rate <= 0
                    ):
                        raise _invalid_media()
                    sample_rate = rate
                    block_align = align
                elif chunk_id == b"data" and data_bytes is None:
                    data_bytes = chunk_size
                elif chunk_id == b"fact" and fact_frames is None:
                    if chunk_size < 4:
                        raise _invalid_media()
                    handle.seek(data_start)
                    fact = handle.read(4)
                    if len(fact) != 4:
                        raise _invalid_media()
                    declared = int.from_bytes(fact, "little")
                    if declared > 0:
                        fact_frames = declared
                offset = data_end + (chunk_size & 1)
            if (
                sample_rate is None
                or codec is None
                or block_align is None
                or data_bytes is None
            ):
                raise _invalid_media()
            extra_frames = 0
            if codec in _SIMPLE_WAV_CODECS:
                # Uncompressed, float and companded samples fill whole frames.
                if data_bytes % block_align != 0:
                    raise _invalid_media()
                frames: int | None = data_bytes // block_align
            elif codec in _BLOCK_WAV_CODECS:
                # The fmt sample count describes full blocks only. A short
                # final block has its own predictors and fewer coded samples.
                blocks, tail = divmod(data_bytes, block_align)
                per_block = block_samples
                if per_block is None:
                    per_block = _adpcm_block_samples(codec, block_align, channels, bits)
                frames = blocks * per_block
                if tail:
                    if fact_frames is not None and fact_frames <= frames:
                        raise _invalid_media()
                    frames += _adpcm_block_samples(codec, tail, channels, bits)
                # fact can exclude encoder padding but cannot claim missing audio.
                if fact_frames is not None and fact_frames > frames:
                    raise _invalid_media()
            else:
                # Other compressed codecs cannot be sized by block, so the
                # fact chunk is the only declared length, widened by one block
                # of decoder padding.
                frames = fact_frames
                if frames is not None:
                    extra_frames = (
                        max(1, (block_align * 8) // bits)
                        if bits > 0
                        else block_align
                    )
            return _AudioContainer(
                sample_rate=sample_rate,
                frames=frames,
                extra_frames=extra_frames,
            )
    except OSError as error:
        raise _invalid_media() from error


def _inspect_flac(source: str) -> _AudioContainer:
    try:
        size = os.path.getsize(source)
        with open(source, "rb") as handle:
            if handle.read(4) != b"fLaC":
                raise _invalid_media()
            offset = 4
            stream: _AudioContainer | None = None
            saw_last = False
            blocks = 0
            while offset + 4 <= size:
                blocks += 1
                if blocks > 4096:
                    raise _invalid_media()
                handle.seek(offset)
                header = handle.read(4)
                if len(header) != 4:
                    raise _invalid_media()
                last = (header[0] & 0x80) != 0
                block_type = header[0] & 0x7F
                length = int.from_bytes(header[1:4], "big")
                data_start = offset + 4
                data_end = data_start + length
                if data_end > size:
                    raise _invalid_media()
                if block_type == 0:
                    if blocks != 1 or length < 34 or stream is not None:
                        raise _invalid_media()
                    handle.seek(data_start)
                    info = handle.read(34)
                    if len(info) != 34:
                        raise _invalid_media()
                    packed = int.from_bytes(info[10:18], "big")
                    rate = packed >> 44
                    channels = ((packed >> 41) & 0x07) + 1
                    bits = ((packed >> 36) & 0x1F) + 1
                    total = packed & ((1 << 36) - 1)
                    if rate <= 0 or channels <= 0 or bits <= 0:
                        raise _invalid_media()
                    stream = _AudioContainer(
                        sample_rate=rate,
                        frames=total if total > 0 else None,
                    )
                offset = data_end
                if last:
                    saw_last = True
                    break
            if stream is None or not saw_last or offset > size:
                raise _invalid_media()
            return stream
    except OSError as error:
        raise _invalid_media() from error


def _inspect_audio_container(source: str, kind: MediaKind) -> _AudioContainer:
    if kind == "wav":
        return _inspect_wav(source)
    if kind == "flac":
        return _inspect_flac(source)
    raise _invalid_media()


def _check_declared_length(container: _AudioContainer, samples: int) -> None:
    if container.frames is None:
        return
    expected = round(container.frames * _SAMPLE_RATE / container.sample_rate)
    extra = round(container.extra_frames * _SAMPLE_RATE / container.sample_rate)
    cap = _MAX_DECODE_SECONDS * _SAMPLE_RATE
    target = min(expected, cap)
    if samples < target - _AUDIO_LENGTH_TOLERANCE:
        raise RenderError("media", "audio decoding failed")
    upper = min(cap, target + max(extra, _AUDIO_LENGTH_TOLERANCE))
    if samples > upper:
        raise RenderError("media", "audio decoding failed")


def _decode_audio(
    source: str,
    kind: MediaKind,
    tools: _Tools,
    cancel: object,
    workdir: str,
    destination: str,
    budget: _Budget,
) -> int:
    container = _inspect_audio_container(source, kind)
    command = [
        tools.ffmpeg,
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-xerror",
        "-y",
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        kind,
        "-i",
        source,
        "-vn",
        "-map",
        "0:a:0",
        "-ac",
        "1",
        "-ar",
        str(_SAMPLE_RATE),
        "-t",
        str(_MAX_DECODE_SECONDS),
        "-f",
        "s16le",
        destination,
    ]
    _run_command(
        command,
        _DECODE_TIMEOUT_SECONDS,
        cancel,
        output_path=destination,
        max_output_bytes=budget.remaining(),
        limit_error=("limit", "temporary file budget exceeded"),
    )
    try:
        size = os.path.getsize(destination)
    except OSError as error:
        raise RenderError("media", "audio decoding failed") from error
    if size == 0:
        raise RenderError("media", "empty audio input")
    if size % 2 != 0:
        raise RenderError("media", "audio decoding failed")
    samples = size // 2
    _check_declared_length(container, samples)
    budget.reserve(size)
    return samples


def _ceil_div(value: int, divisor: int) -> int:
    return (value + divisor - 1) // divisor


def _compute_timeline(
    board: _Board,
    soundtrack: _Soundtrack,
    sample_counts: tuple[int, ...],
) -> _Timeline:
    frames = [scene.seconds * _FPS for scene in board.scenes]
    if soundtrack.kind == "narration":
        for index in range(5):
            frames[index] = max(
                frames[index],
                _ceil_div(sample_counts[index], _SAMPLES_PER_FRAME),
            )
    elif soundtrack.kind == "wav":
        wav_frames = _ceil_div(sample_counts[0], _SAMPLES_PER_FRAME)
        frames[4] += max(0, wav_frames - sum(frames))
    total = sum(frames)
    if total > _MAX_DURATION_SECONDS * _FPS:
        raise RenderError("duration", "adjusted duration exceeds 450 seconds")
    starts: list[int] = []
    cues: list[tuple[int, int]] = []
    elapsed = 0
    for count in frames:
        starts.append(elapsed)
        cues.append(
            (
                round(elapsed * 1000 / _FPS),
                round((elapsed + count) * 1000 / _FPS),
            )
        )
        elapsed += count
    return _Timeline(
        frames=(frames[0], frames[1], frames[2], frames[3], frames[4]),
        starts=(starts[0], starts[1], starts[2], starts[3], starts[4]),
        cues_ms=(cues[0], cues[1], cues[2], cues[3], cues[4]),
    )


def _timestamp(milliseconds: int) -> str:
    hours, remainder = divmod(milliseconds, 3_600_000)
    minutes, remainder = divmod(remainder, 60_000)
    seconds, millis = divmod(remainder, 1000)
    return f"{hours:02d}:{minutes:02d}:{seconds:02d}.{millis:03d}"


def _escape_caption(text: str) -> str:
    escaped = text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    lines = [line.strip() for line in re.split(r"\r\n|\r|\n", escaped)]
    kept = [line for line in lines if line != ""]
    if not kept:
        return "&nbsp;"
    return "\n".join(kept)


@dataclass(frozen=True)
class _Cue:
    start: int  # Scene-relative frames, end exclusive.
    end: int
    text: str


def _scene_cues(caption: str, frames: int) -> list[_Cue]:
    """Opt in with [0.00] on line one. Preserve ordinary multiline captions."""
    if not caption.startswith("[0.00]"):
        return [_Cue(0, frames, caption)]
    starts: list[int] = []
    texts: list[str] = []
    for line in caption.strip().splitlines():
        match = re.fullmatch(r"\[([0-9]{1,3})\.([0-9]{2})\]\s+(.+)", line)
        if not match or not match[3].strip():
            raise RenderError("limit", "expected [seconds.xx] and caption text on each line")
        ticks = int(match[1]) * 100 + int(match[2])
        start = (ticks * _FPS + 50) // 100
        if start >= frames or (starts and start <= starts[-1]):
            raise RenderError("limit", "caption times must increase within the scene")
        if len(starts) >= 12:
            raise RenderError("limit", "more than 12 captions in one scene")
        starts.append(start)
        texts.append(match[3].strip())
    return [_Cue(a, b, t) for a, b, t in zip(starts, [*starts[1:], frames], texts, strict=True)]


def _build_vtt(timeline: _Timeline, scenes: list[list[_Cue]]) -> bytes:
    blocks = ["WEBVTT"]
    for offset, cues in zip(timeline.starts, scenes, strict=True):
        for cue in cues:
            start = _timestamp(round((offset + cue.start) * 1000 / _FPS))
            end = _timestamp(round((offset + cue.end) * 1000 / _FPS))
            blocks.append(f"veyra-burned-{len(blocks)}\n{start} --> {end}\n{_escape_caption(cue.text)}")
    data = ("\n\n".join(blocks) + "\n").encode("utf-8")
    if len(data) > _MAX_VTT_BYTES:
        raise RenderError("limit", "captions exceed the 64 KiB limit")
    return data


def _copy_file(source: str, destination: BinaryIO, cancel: object) -> None:
    with open(source, "rb") as reader:
        while True:
            _check_cancel(cancel)
            chunk = reader.read(1024 * 1024)
            if not chunk:
                break
            destination.write(chunk)


def _write_zeros(destination: BinaryIO, count: int, cancel: object) -> None:
    chunk = b"\x00" * (1024 * 1024)
    remaining = count
    while remaining > 0:
        _check_cancel(cancel)
        size = min(remaining, len(chunk))
        destination.write(chunk[:size])
        remaining -= size


def _assemble_audio(
    soundtrack: _Soundtrack,
    timeline: _Timeline,
    sample_counts: tuple[int, ...],
    decoded_paths: tuple[str, ...],
    destination: str,
    budget: _Budget,
    cancel: object,
) -> None:
    total_bytes = sum(timeline.frames) * _SAMPLES_PER_FRAME * 2
    budget.reserve(total_bytes)
    with open(destination, "wb") as output:
        if soundtrack.kind == "silent":
            _write_zeros(output, total_bytes, cancel)
            return
        if soundtrack.kind == "wav":
            source_size = sample_counts[0] * 2
            _copy_file(decoded_paths[0], output, cancel)
            _write_zeros(output, total_bytes - source_size, cancel)
            return
        for index in range(5):
            take_size = sample_counts[index] * 2
            beat_bytes = timeline.frames[index] * _SAMPLES_PER_FRAME * 2
            if take_size > beat_bytes:
                raise RenderError("media", "audio take exceeds its adjusted beat")
            _copy_file(decoded_paths[index], output, cancel)
            _write_zeros(output, beat_bytes - take_size, cancel)


def _caption_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    configured = os.environ.get("VEYRA_CAPTION_FONT")
    paths = [configured] if configured else [
        "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "C:/Windows/Fonts/arialbd.ttf",
    ]
    for path in paths:
        try:
            return ImageFont.truetype(path, size)
        except OSError:
            if configured:
                raise RenderError("tooling", "configured caption font unavailable") from None
    return ImageFont.load_default(size=size)


def _wrap_caption(text: str, font: ImageFont.FreeTypeFont | ImageFont.ImageFont) -> str | None:
    """Wrap literal text to the phone-safe width, splitting long tokens when needed."""
    lines: list[str] = []
    for paragraph in text.splitlines():
        line = ""
        for word in paragraph.split():
            if len(lines) >= 6:
                return None
            joined = f"{line} {word}" if line else word
            if font.getlength(joined) <= 568:
                line = joined
                continue
            if line:
                lines.append(line)
            line = ""
            for char in word:
                if font.getlength(line + char) > 568:
                    lines.append(line)
                    if len(lines) >= 6:
                        return None
                    line = ""
                line += char
        if line:
            lines.append(line)
    return "\n".join(lines) if len(lines) <= 6 else None


def _write_caption(style: str, text: str, destination: str, budget: _Budget) -> _Caption:
    # Draw text as pixels. User captions never become FFmpeg syntax or filenames.
    for size in (44, 40, 36, 32, 28, 24):
        font = _caption_font(size)
        wrapped = _wrap_caption(text, font)
        if not wrapped:
            continue
        spacing = size // 5
        measure = ImageDraw.Draw(Image.new("L", (1, 1)))
        left, top, right, bottom = measure.multiline_textbbox(
            (0, 0), wrapped, font=font, spacing=spacing, align="center",
        )
        width = int(right - left + 49)
        height = int(bottom - top + 37)
        if width <= 624 and height <= 262:
            break
    else:
        raise RenderError("limit", "caption too long for the video frame")

    image = Image.new("RGBA", (width, height))
    draw = ImageDraw.Draw(image)
    background = (255, 207, 65, 255) if style == "Color" else (13, 17, 23, 234)
    foreground = (13, 17, 23) if style == "Color" else (255, 255, 255)
    draw.rounded_rectangle((0, 0, width - 1, height - 1), radius=17, fill=background)
    draw.multiline_text(
        (24 - left, 18 - top), wrapped, font=font, fill=foreground,
        spacing=spacing, align="center",
    )
    encoded = BytesIO()
    image.save(encoded, format="PNG")
    budget.reserve(encoded.tell())
    with open(destination, "wb") as handle:
        handle.write(encoded.getbuffer())
    return _Caption(path=destination, x=(_WIDTH - width) // 2, y=1040 - height)


def _hex_color(style: str) -> str:
    red, green, blue = _FIELD_COLORS[style]
    return f"{red:02x}{green:02x}{blue:02x}"


def _scale_pad(style: str) -> str:
    sar = "if(gt(sar,0),sar,1)"
    aspect = f"(iw*{sar}/ih)"
    fit_width = f"max(2,2*round({_HEIGHT}*{aspect}/2))"
    fit_height = f"max(2,2*round({_WIDTH}/{aspect}/2))"
    return (
        # Fit the input's display aspect ratio, including any non-square
        # sample aspect ratio, straight into the bounded canvas. A normalising
        # scale to iw*sar first would materialise an unbounded intermediate
        # frame for extreme SAR inputs.
        f"scale=w='if(gte({aspect},{_WIDTH}/{_HEIGHT}),{_WIDTH},{fit_width})':"
        f"h='if(gte({aspect},{_WIDTH}/{_HEIGHT}),{fit_height},{_HEIGHT})',"
        f"setsar=1,"
        f"pad={_WIDTH}:{_HEIGHT}:(ow-iw)/2:(oh-ih)/2:color=0x{_hex_color(style)},"
        f"setsar=1"
    )


def _encode_video(
    board: _Board,
    visuals: tuple[_Visual | None, _Visual | None, _Visual | None, _Visual | None, _Visual | None],
    captions: list[list[tuple[_Cue, _Caption]]],
    timeline: _Timeline,
    audio_pcm: str,
    destination: str,
    tools: _Tools,
    budget: _Budget,
    cancel: object,
) -> None:
    inputs: list[list[str]] = []

    def add_input(arguments: list[str]) -> int:
        inputs.append(arguments)
        return len(inputs) - 1

    parts: list[str] = []
    scale_pad = _scale_pad(board.style)
    field = _hex_color(board.style)
    for index in range(5):
        count = timeline.frames[index]
        duration = count / _FPS
        visual = visuals[index]
        if visual is None:
            parts.append(
                f"color=c=0x{field}:s={_WIDTH}x{_HEIGHT}:r={_FPS}:d={duration + 0.5:.3f},"
                f"trim=end_frame={count},setpts=PTS-STARTPTS[b{index}]"
            )
        else:
            # A still is a clip of one frame: it is decoded and scaled once,
            # then held, instead of being decoded again for every video frame.
            # Phones append further images to a JPEG, such as a gain map of
            # another size: only the first may be shown, and a later one must
            # not rebuild the filter graph and start the trim over.
            still_input = ["-reinit_filter", "0", "-framerate", str(_FPS)]
            first_only = "" if visual.is_clip else "trim=end_frame=1,"
            visual_input = add_input(
                [
                    "-protocol_whitelist",
                    "file",
                    "-format_whitelist",
                    _DEMUXER_WHITELIST,
                    *([] if visual.is_clip else still_input),
                    "-t",
                    f"{duration + 0.2:.3f}",
                    "-i",
                    visual.path,
                ]
            )
            # Preserve short end holds. For a long gap, resolve to the
            # existing caption field before the overlay so words stay sharp.
            transition = ""
            if (visual.seconds is not None and board.style != "Documentary"
                    and duration - visual.seconds >= 1 and captions[index]):
                start = max(0.0, visual.seconds - 0.12)
                transition = f"fade=t=out:st={start:.4f}:d=0.32:c=0x{field},"
            parts.append(
                f"[{visual_input}:v]{first_only}{scale_pad},fps={_FPS},setpts=PTS-STARTPTS,"
                f"tpad=stop_mode=clone:stop_duration={duration + 0.5:.3f},{transition}"
                f"trim=end_frame={count},setpts=PTS-STARTPTS[b{index}]"
            )
        base = f"b{index}"
        for number, (cue, caption) in enumerate(captions[index]):
            # Overlay holds the single decoded PNG until its last enabled frame.
            source = add_input([
                "-protocol_whitelist", "file", "-format_whitelist", _DEMUXER_WHITELIST,
                "-threads", "1", "-framerate", str(_FPS), "-i", caption.path,
            ])
            target = f"sub{index}_{number}"
            parts.append(
                f"[{base}][{source}:v]overlay={caption.x}:{caption.y}:format=auto:"
                f"enable='between(n,{cue.start},{cue.end - 1})'[{target}]"
            )
            base = target
        parts.append(
            f"[{base}]format={_MP4_PIXEL_FORMAT},trim=end_frame={count},setpts=PTS-STARTPTS[v{index}]"
        )
    joined = "".join(f"[v{index}]" for index in range(5))
    parts.append(f"{joined}concat=n=5:v=1:a=0,format={_MP4_PIXEL_FORMAT},setsar=1[vout]")
    audio_input = add_input(
        [
            "-protocol_whitelist",
            "file",
            "-format_whitelist",
            _DEMUXER_WHITELIST,
            "-f",
            "s16le",
            "-ar",
            str(_SAMPLE_RATE),
            "-ac",
            "1",
            "-i",
            audio_pcm,
        ]
    )
    command = [
        tools.ffmpeg,
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
    ]
    for item in inputs:
        command.extend(item)
    command.extend(
        [
            "-filter_complex",
            ";".join(parts),
            "-map",
            "[vout]",
            "-map",
            f"{audio_input}:a:0",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "24",
            "-pix_fmt",
            _MP4_PIXEL_FORMAT,
            "-r",
            str(_FPS),
            "-frames:v",
            str(sum(timeline.frames)),
            "-c:a",
            "aac",
            "-ar",
            str(_SAMPLE_RATE),
            "-ac",
            "1",
            "-b:a",
            "128k",
            "-movflags",
            "+faststart",
            "-map_metadata",
            "-1",
            "-f",
            "mp4",
            destination,
        ]
    )
    remaining_budget = budget.remaining()
    if remaining_budget < _MAX_MP4_BYTES:
        max_output = remaining_budget
        limit_error: tuple[PreviewErrorCode, str] = (
            "limit",
            "temporary file budget exceeded",
        )
    else:
        max_output = _MAX_MP4_BYTES
        limit_error = ("limit", "video exceeds the 64 MiB limit")
    _run_command(
        command,
        _ENCODE_TIMEOUT_SECONDS,
        cancel,
        output_path=destination,
        max_output_bytes=max_output,
        limit_error=limit_error,
    )


def _remove(path: str) -> None:
    with suppress(OSError):
        os.remove(path)


def render(
    board: object,
    soundtrack: object,
    assets: object,
    workdir: object,
    cancel: object = None,
) -> tuple[str, str]:
    """Render one preview and return the generated MP4 and WebVTT paths.

    `board` is the decoded VeyraStoryboard/1 object, `soundtrack` the frozen
    PreviewSoundtrack choice and `assets` either RenderAssets, a mapping with
    `visuals` and `audio` or a `(visuals, audio)` pair. `cancel` is any object
    with `is_set()` (such as threading.Event) or a callable returning whether
    the render must stop. Temporary files live only under `workdir`.
    """
    _check_cancel(cancel)
    parsed_board = _validate_board(board)
    parsed_soundtrack = _validate_soundtrack(soundtrack)
    parsed_assets = _normalize_assets(assets, parsed_soundtrack)

    if parsed_board.style == "Color" and any(slot is None for slot in parsed_assets.visuals):
        raise RenderError("media", "Color requires five visuals")
    if parsed_board.style == "Documentary" and any(
        slot is None for slot in parsed_assets.visuals
    ):
        raise RenderError("media", "Documentary requires five visuals")

    work = _prepare_workdir(workdir)
    tools = _resolve_tools(cancel, work)
    budget = _Budget(_MAX_TEMP_BYTES)
    token = secrets.token_hex(8)

    def generated(name: str) -> str:
        return os.path.join(work, f"{token}-{name}")

    created: list[str] = []
    final_mp4 = generated("preview.mp4")
    final_vtt = generated("preview.vtt")
    success = False
    try:
        _check_cancel(cancel)
        visual_cache: dict[str, _MediaInfo] = {}
        visual_specs: list[_Visual | None] = []
        for slot in parsed_assets.visuals:
            if slot is None:
                visual_specs.append(None)
                continue
            info = visual_cache.get(slot)
            if info is None:
                info = _probe_media(slot, tools, cancel, work)
                visual_cache[slot] = info
            if info.kind not in _SUPPORTED_VISUAL_KINDS:
                raise RenderError("media", "visual input is not an image or clip")
            is_clip = info.kind == "clip"
            if parsed_board.style == "Documentary" and not is_clip:
                raise RenderError("media", "Documentary requires real footage in every beat")
            visual_specs.append(_Visual(path=slot, is_clip=is_clip, seconds=info.seconds))
        visuals: tuple[
            _Visual | None, _Visual | None, _Visual | None, _Visual | None, _Visual | None
        ] = (
            visual_specs[0],
            visual_specs[1],
            visual_specs[2],
            visual_specs[3],
            visual_specs[4],
        )

        audio_cache: dict[str, _MediaInfo] = {}
        audio_kind: MediaKind = "wav" if parsed_soundtrack.kind == "wav" else "flac"
        for slot in parsed_assets.audio:
            info = audio_cache.get(slot)
            if info is None:
                info = _probe_media(slot, tools, cancel, work)
                audio_cache[slot] = info
            if info.kind != audio_kind:
                raise RenderError("media", "audio input has the wrong media type")

        decoded_paths: list[str] = []
        sample_counts: list[int] = []
        for index, slot in enumerate(parsed_assets.audio):
            destination = generated(f"audio-{index}.pcm")
            created.append(destination)
            samples = _decode_audio(
                slot, audio_kind, tools, cancel, work, destination, budget
            )
            decoded_paths.append(destination)
            sample_counts.append(samples)

        timeline = _compute_timeline(
            parsed_board,
            parsed_soundtrack,
            tuple(sample_counts),
        )
        scene_cues = [
            _scene_cues(text, frames)
            for text, frames in zip(parsed_board.captions, timeline.frames, strict=True)
        ]
        vtt_bytes = _build_vtt(timeline, scene_cues)

        audio_pcm = generated("mix.pcm")
        created.append(audio_pcm)
        _assemble_audio(
            parsed_soundtrack,
            timeline,
            tuple(sample_counts),
            tuple(decoded_paths),
            audio_pcm,
            budget,
            cancel,
        )

        captions: list[list[tuple[_Cue, _Caption]]] = []
        for index, cues in enumerate(scene_cues):
            captions.append([])
            for number, cue in enumerate(cues):
                path = generated(f"caption-{index}-{number}.png")
                created.append(path)
                image = _write_caption(parsed_board.style, cue.text, path, budget)
                captions[index].append((cue, image))

        created.append(final_mp4)
        _encode_video(
            parsed_board,
            visuals,
            captions,
            timeline,
            audio_pcm,
            final_mp4,
            tools,
            budget,
            cancel,
        )
        try:
            mp4_size = os.path.getsize(final_mp4)
        except OSError as error:
            raise RenderError("worker", "video output is missing") from error
        if mp4_size <= 0:
            raise RenderError("worker", "video output is empty")
        if mp4_size > _MAX_MP4_BYTES:
            raise RenderError("limit", "video exceeds the 64 MiB limit")
        budget.reserve(mp4_size)

        budget.reserve(len(vtt_bytes))
        created.append(final_vtt)
        with open(final_vtt, "wb") as handle:
            handle.write(vtt_bytes)
        success = True
        return final_mp4, final_vtt
    except OSError as error:
        raise RenderError("worker", "temporary storage failed") from error
    finally:
        keep = {final_mp4, final_vtt} if success else set()
        for path in created:
            if path not in keep:
                _remove(path)
