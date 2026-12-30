"""Behaviour of the local video composition renderer.

Every acceptance criterion renders synthetic fixtures with the local FFmpeg
build, decodes the produced MP4 or WebVTT, and checks the observable result.
The module is skipped when ffmpeg or ffprobe is not installed.
"""

from __future__ import annotations

import http.server
import json
import math
import os
import shutil
import struct
import subprocess
import threading
import time
import wave
import zlib
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import cast

import pytest

from veyra_worker import renderer

_FFMPEG = shutil.which("ffmpeg") or ""
_FFPROBE = shutil.which("ffprobe") or ""
_TOOLS_AVAILABLE = bool(_FFMPEG and _FFPROBE)

pytestmark = pytest.mark.skipif(
    not _TOOLS_AVAILABLE, reason="requires local ffmpeg and ffprobe"
)

WIDTH = 720
HEIGHT = 1280
FPS = 30
SAMPLE_RATE = 48000
SAMPLES_PER_FRAME = 1600
MAX_FRAME_BYTES = WIDTH * HEIGHT * 3

TOPIC = "11111111-1111-4111-8111-111111111111"
REVISION = "22222222-2222-4222-8222-222222222222"
JOB = "33333333-3333-4333-8333-333333333333"
ASSET = "44444444-4444-4444-8444-444444444444"
TAKES = tuple(
    f"{index:08x}-1111-4111-8111-111111111111" for index in range(1, 6)
)
NARRATION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"


@dataclass(frozen=True)
class Media:
    wide_red_png: Path
    wide_green_png: Path
    wide_yellow_png: Path
    tall_blue_jpg: Path
    oversized_png: Path
    long_red_clip: Path
    two_tone_clip: Path
    motion_clip: Path
    sound_clip: Path
    anamorphic_clip: Path
    extreme_sar_clip: Path
    short_wav: Path
    extended_wav: Path
    truncated_wav: Path
    ima_adpcm_wav: Path
    ms_adpcm_wav: Path
    yamaha_adpcm_wav: Path
    take_silent_1s: Path
    take_silent_2s: Path
    take_silent_101: Path
    take_tone_mid: Path
    take_tone_next: Path
    take_tone_225: Path
    take_long: Path


def _run_tool(argv: list[str], timeout: float = 120) -> bytes:
    result = subprocess.run(argv, capture_output=True, timeout=timeout, check=True)
    return result.stdout


def _ffmpeg(*args: str, timeout: float = 120) -> None:
    _run_tool([_FFMPEG, "-hide_banner", "-loglevel", "error", "-y", *args], timeout)


def _write_png_rgb(path: Path, width: int, height: int, color: tuple[int, int, int]) -> None:
    row = b"\x00" + bytes(color) * width
    raw = row * height

    def chunk(tag: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    data = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(raw, 6))
        + chunk(b"IEND", b"")
    )
    path.write_bytes(data)


def _sine_pcm(
    frequency: float | None,
    sample_count: int,
    amplitude: float = 0.5,
    phase_offset: int = 0,
) -> bytes:
    if frequency is None:
        return b"\x00\x00" * sample_count
    output = bytearray(sample_count * 2)
    for index in range(sample_count):
        sample = phase_offset + index
        value = round(amplitude * 32767 * math.sin(2 * math.pi * frequency * sample / SAMPLE_RATE))
        struct.pack_into("<h", output, index * 2, value)
    return bytes(output)


def _write_wav(path: Path, pcm: bytes) -> None:
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(SAMPLE_RATE)
        handle.writeframes(pcm)


def _wav_to_flac(source: Path, target: Path) -> None:
    _ffmpeg("-i", str(source), "-c:a", "flac", str(target))


def _silence_flac(path: Path, sample_count: int) -> None:
    wav = path.with_suffix(".wav")
    _write_wav(wav, _sine_pcm(None, sample_count))
    _wav_to_flac(wav, path)
    wav.unlink()


def _tone_flac(path: Path, frequency: float, sample_count: int) -> None:
    wav = path.with_suffix(".wav")
    _write_wav(wav, _sine_pcm(frequency, sample_count))
    _wav_to_flac(wav, path)
    wav.unlink()


def _make_clip(path: Path, color: str, width: int, height: int, seconds: float) -> None:
    _ffmpeg(
        "-f",
        "lavfi",
        "-i",
        f"color=c={color}:s={width}x{height}:r=30:d={seconds}",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        str(path),
    )


def _make_motion_clip(path: Path) -> None:
    _ffmpeg(
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=180x320:r=30:d=1",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        str(path),
    )


def _make_sound_clip(path: Path) -> None:
    _ffmpeg(
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=180x320:r=30:d=1",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=1",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-ar",
        "48000",
        "-shortest",
        str(path),
    )


def _make_two_tone_clip(path: Path) -> None:
    _ffmpeg(
        "-f",
        "lavfi",
        "-i",
        "color=c=blue:s=180x320:r=30:d=0.2",
        "-f",
        "lavfi",
        "-i",
        "color=c=red:s=180x320:r=30:d=0.2",
        "-filter_complex",
        "[0:v][1:v]concat=n=2:v=1:a=0",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        str(path),
    )


@pytest.fixture(scope="module")
def media(tmp_path_factory: pytest.TempPathFactory) -> Media:
    base = tmp_path_factory.mktemp("render-media")

    wide_red_png = base / "wide-red.png"
    _write_png_rgb(wide_red_png, 360, 180, (255, 0, 0))
    wide_green_png = base / "wide-green.png"
    _write_png_rgb(wide_green_png, 360, 180, (0, 255, 0))
    wide_yellow_png = base / "wide-yellow.png"
    _write_png_rgb(wide_yellow_png, 360, 180, (255, 255, 0))
    oversized_png = base / "oversized.png"
    _write_png_rgb(oversized_png, 12_001, 8, (255, 0, 0))

    tall_blue_jpg = base / "tall-blue.jpg"
    _ffmpeg(
        "-f",
        "lavfi",
        "-i",
        "color=c=blue:s=180x360",
        "-frames:v",
        "1",
        "-q:v",
        "2",
        str(tall_blue_jpg),
    )

    long_red_clip = base / "long-red.mp4"
    _make_clip(long_red_clip, "red", 180, 320, 2.0)
    two_tone_clip = base / "two-tone.mp4"
    _make_two_tone_clip(two_tone_clip)
    motion_clip = base / "motion.mp4"
    _make_motion_clip(motion_clip)
    sound_clip = base / "sound.mp4"
    _make_sound_clip(sound_clip)

    short_wav = base / "short.wav"
    _write_wav(short_wav, _sine_pcm(880.0, SAMPLE_RATE // 2))
    extended_wav = base / "extended.wav"
    first = _sine_pcm(440.0, 4 * SAMPLE_RATE)
    second = _sine_pcm(880.0, 2 * SAMPLE_RATE, phase_offset=4 * SAMPLE_RATE)
    _write_wav(extended_wav, first + second)
    truncated_wav = base / "truncated.wav"
    _write_wav(truncated_wav, _sine_pcm(440.0, 192000))
    declared = truncated_wav.read_bytes()
    truncated_wav.write_bytes(declared[: len(declared) - (192000 - 144000) * 2])

    anamorphic_clip = base / "anamorphic.mp4"
    _ffmpeg(
        "-f",
        "lavfi",
        "-i",
        "color=c=red:s=180x320:r=30:d=1",
        "-vf",
        "setsar=2/1",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        str(anamorphic_clip),
    )

    extreme_sar_clip = base / "extreme-sar.mp4"
    _ffmpeg(
        "-f",
        "lavfi",
        "-i",
        "color=c=red:s=512x512:r=30:d=1",
        "-vf",
        "setsar=100/1",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        str(extreme_sar_clip),
    )

    def adpcm_wav(name: str, encoder: str) -> Path:
        path = base / name
        _ffmpeg(
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=1:sample_rate=48000",
            "-ac",
            "1",
            "-c:a",
            encoder,
            str(path),
        )
        return path

    ima_adpcm_wav = adpcm_wav("ima-adpcm.wav", "adpcm_ima_wav")
    ms_adpcm_wav = adpcm_wav("ms-adpcm.wav", "adpcm_ms")
    yamaha_adpcm_wav = adpcm_wav("yamaha-adpcm.wav", "adpcm_yamaha")

    take_silent_1s = base / "take-silent-1s.flac"
    _silence_flac(take_silent_1s, SAMPLE_RATE)
    take_silent_2s = base / "take-silent-2s.flac"
    _silence_flac(take_silent_2s, 2 * SAMPLE_RATE)
    take_silent_101 = base / "take-silent-101.flac"
    _silence_flac(take_silent_101, 48480)
    take_tone_mid = base / "take-tone-mid.flac"
    _tone_flac(take_tone_mid, 440.0, int(1.5 * SAMPLE_RATE))
    take_tone_next = base / "take-tone-next.flac"
    _tone_flac(take_tone_next, 880.0, SAMPLE_RATE)
    take_tone_225 = base / "take-tone-225.flac"
    _tone_flac(take_tone_225, 880.0, int(2.25 * SAMPLE_RATE))

    take_long = base / "take-long.flac"
    _ffmpeg(
        "-f",
        "lavfi",
        "-i",
        "anullsrc=r=48000:cl=mono",
        "-t",
        "451",
        "-c:a",
        "flac",
        str(take_long),
    )

    return Media(
        wide_red_png=wide_red_png,
        wide_green_png=wide_green_png,
        wide_yellow_png=wide_yellow_png,
        tall_blue_jpg=tall_blue_jpg,
        oversized_png=oversized_png,
        long_red_clip=long_red_clip,
        two_tone_clip=two_tone_clip,
        motion_clip=motion_clip,
        sound_clip=sound_clip,
        anamorphic_clip=anamorphic_clip,
        extreme_sar_clip=extreme_sar_clip,
        short_wav=short_wav,
        extended_wav=extended_wav,
        truncated_wav=truncated_wav,
        ima_adpcm_wav=ima_adpcm_wav,
        ms_adpcm_wav=ms_adpcm_wav,
        yamaha_adpcm_wav=yamaha_adpcm_wav,
        take_silent_1s=take_silent_1s,
        take_silent_2s=take_silent_2s,
        take_silent_101=take_silent_101,
        take_tone_mid=take_tone_mid,
        take_tone_next=take_tone_next,
        take_tone_225=take_tone_225,
        take_long=take_long,
    )


def _board(
    style: str,
    seconds: list[int] | tuple[int, ...],
    captions: list[str] | None = None,
) -> dict[str, object]:
    assert len(seconds) == 5
    scene_captions = captions or [f"Caption {index + 1}" for index in range(5)]
    return {
        "style": style,
        "scenes": [
            {
                "seconds": seconds[index],
                "line": f"Spoken line {index + 1}.",
                "caption": scene_captions[index],
                "note": "",
            }
            for index in range(5)
        ],
    }


def _silent() -> dict[str, object]:
    return {"kind": "silent"}


def _wav_soundtrack() -> dict[str, object]:
    return {"kind": "wav", "assetId": ASSET}


def _narration_soundtrack() -> dict[str, object]:
    return {"kind": "narration", "takeIds": list(TAKES)}


def _assets(
    visuals: tuple[str | None, str | None, str | None, str | None, str | None],
    audio: tuple[str, ...] = (),
) -> renderer.RenderAssets:
    return renderer.RenderAssets(visuals=visuals, audio=audio)


def _probe(path: Path) -> dict[str, object]:
    output = _run_tool(
        [
            _FFPROBE,
            "-v",
            "error",
            "-show_entries",
            (
                "format=format_name,duration:"
                "stream=codec_name,codec_type,width,height,sample_aspect_ratio,"
                "avg_frame_rate,r_frame_rate,pix_fmt,nb_frames,sample_rate,channels"
            ),
            "-of",
            "json",
            str(path),
        ],
        timeout=30,
    )
    value: object = json.loads(output)
    assert isinstance(value, dict)
    return cast(dict[str, object], value)


def _stream(info: dict[str, object], codec_type: str) -> dict[str, object]:
    streams = info.get("streams")
    assert isinstance(streams, list)
    for item in streams:
        assert isinstance(item, dict)
        stream = cast(dict[str, object], item)
        if stream.get("codec_type") == codec_type:
            return stream
    raise AssertionError(f"missing {codec_type} stream")


def _format(info: dict[str, object]) -> dict[str, object]:
    value = info.get("format")
    assert isinstance(value, dict)
    return cast(dict[str, object], value)


def _decode_audio(path: Path) -> list[int]:
    data = _run_tool(
        [
            _FFMPEG,
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            str(path),
            "-vn",
            "-ac",
            "1",
            "-ar",
            str(SAMPLE_RATE),
            "-f",
            "s16le",
            "-",
        ],
        timeout=60,
    )
    return [value for (value,) in struct.iter_unpack("<h", data)]


def _extract_frame(path: Path, seconds: float) -> bytes:
    frame = _run_tool(
        [
            _FFMPEG,
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            str(path),
            "-ss",
            f"{seconds:.3f}",
            "-frames:v",
            "1",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "-",
        ],
        timeout=60,
    )
    assert len(frame) == MAX_FRAME_BYTES
    return frame


def _pixel(frame: bytes, x: int, y: int) -> tuple[int, int, int]:
    offset = (y * WIDTH + x) * 3
    return frame[offset], frame[offset + 1], frame[offset + 2]


def _mean_pixel(frame: bytes, x: int, y: int, radius: int = 3) -> tuple[int, int, int]:
    red = green = blue = count = 0
    for row in range(y - radius, y + radius + 1):
        for column in range(x - radius, x + radius + 1):
            r, g, b = _pixel(frame, column, row)
            red += r
            green += g
            blue += b
            count += 1
    return red // count, green // count, blue // count


Predicate = Callable[[int, int, int], bool]


def _count_matching(
    frame: bytes,
    x0: int,
    y0: int,
    x1: int,
    y1: int,
    predicate: Predicate,
) -> int:
    count = 0
    stride = WIDTH * 3
    for y in range(y0, y1):
        row = frame[y * stride : (y + 1) * stride]
        for x in range(x0, x1):
            offset = x * 3
            if predicate(row[offset], row[offset + 1], row[offset + 2]):
                count += 1
    return count


def _bbox(frame: bytes, predicate: Predicate) -> tuple[int, int, int, int]:
    min_x = WIDTH
    min_y = HEIGHT
    max_x = -1
    max_y = -1
    stride = WIDTH * 3
    for y in range(HEIGHT):
        row = frame[y * stride : (y + 1) * stride]
        for x in range(WIDTH):
            offset = x * 3
            if predicate(row[offset], row[offset + 1], row[offset + 2]):
                min_x = min(min_x, x)
                max_x = max(max_x, x)
                min_y = min(min_y, y)
                max_y = max(max_y, y)
    assert max_x >= min_x and max_y >= min_y, "no matching pixels"
    return min_x, min_y, max_x, max_y


def _is_red(r: int, g: int, b: int) -> bool:
    return r > 140 and g < 90 and b < 90


def _is_green(r: int, g: int, b: int) -> bool:
    return g > 140 and r < 100 and b < 100


def _is_blue(r: int, g: int, b: int) -> bool:
    return b > 140 and r < 100 and g < 100


def _is_yellow(r: int, g: int, b: int) -> bool:
    return r > 170 and g > 170 and b < 110


def _is_dark(r: int, g: int, b: int) -> bool:
    return r < 70 and g < 70 and b < 70


def _is_light(r: int, g: int, b: int) -> bool:
    return r > 195 and g > 195 and b > 180


def _is_accent(r: int, g: int, b: int) -> bool:
    return r > 170 and 90 < g < 220 and b < 130


def _tone_energy(
    samples: list[int],
    start_seconds: float,
    frequency: float,
    window_seconds: float = 0.05,
) -> float:
    base = round(start_seconds * SAMPLE_RATE)
    count = round(window_seconds * SAMPLE_RATE)
    real = 0.0
    imaginary = 0.0
    for index in range(count):
        sample = samples[base + index] / 32768.0
        angle = 2 * math.pi * frequency * index / SAMPLE_RATE
        real += sample * math.cos(angle)
        imaginary += sample * math.sin(angle)
    return (real * real + imaginary * imaginary) / count


def _peak_normalized(samples: list[int]) -> float:
    if not samples:
        return 0.0
    return max(abs(min(samples)), abs(max(samples))) / 32768.0


def _top_level_boxes(data: bytes) -> list[str]:
    boxes: list[str] = []
    offset = 0
    while offset < len(data):
        assert offset + 8 <= len(data)
        size = int.from_bytes(data[offset : offset + 4], "big")
        kind = data[offset + 4 : offset + 8].decode("latin1")
        if size == 1:
            assert offset + 16 <= len(data)
            size = int.from_bytes(data[offset + 8 : offset + 16], "big")
        elif size == 0:
            size = len(data) - offset
        assert size >= 8 and offset + size <= len(data)
        boxes.append(kind)
        offset += size
    return boxes


def _remaining_files(workdir: Path) -> list[str]:
    return sorted(entry.name for entry in workdir.iterdir())


def test_ac1_synthetic_png_and_jpeg_scenes_retain_aspect_ratio_and_centered_padding(
    media: Media, tmp_path: Path
) -> None:
    """AC-1: wide PNG and tall JPEG fit without cropping, centered with padding."""
    board = _board("Color", [1, 1, 1, 1, 1])
    assets = _assets(
        (
            str(media.wide_red_png),
            str(media.tall_blue_jpg),
            str(media.wide_green_png),
            str(media.wide_green_png),
            str(media.wide_green_png),
        )
    )
    mp4, _vtt = renderer.render(board, _silent(), assets, tmp_path, None)

    wide_frame = _extract_frame(Path(mp4), 0.5)
    min_x, min_y, max_x, max_y = _bbox(wide_frame, _is_red)
    width = max_x - min_x + 1
    height = max_y - min_y + 1
    assert abs(width / height - 2.0) < 0.05
    assert abs((min_x + max_x) / 2 - (WIDTH - 1) / 2) <= 2
    assert abs((min_y + max_y) / 2 - (HEIGHT - 1) / 2) <= 2
    assert height < HEIGHT - 100

    tall_frame = _extract_frame(Path(mp4), 1.5)
    min_x, min_y, max_x, max_y = _bbox(tall_frame, _is_blue)
    width = max_x - min_x + 1
    height = max_y - min_y + 1
    assert abs(width / height - 0.5) < 0.05
    assert abs((min_x + max_x) / 2 - (WIDTH - 1) / 2) <= 2
    assert abs((min_y + max_y) / 2 - (HEIGHT - 1) / 2) <= 2
    assert width < WIDTH - 20


def test_ac1_extreme_sar_fits_the_bounded_canvas_under_an_allocation_cap(
    media: Media, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-1/AC-15: a 100:1 SAR clip fits without a huge intermediate frame."""
    original = renderer._run_command
    cap = 16 * 1024 * 1024

    def capped_command(
        argv: list[str],
        timeout: float,
        cancel: object,
        output_path: str | None = None,
        max_output_bytes: int | None = None,
        limit_error: tuple[renderer.PreviewErrorCode, str] | None = None,
    ) -> None:
        if argv and argv[0] == _FFMPEG:
            argv = [argv[0], "-max_alloc", str(cap), *argv[1:]]
        original(argv, timeout, cancel, output_path, max_output_bytes, limit_error)

    monkeypatch.setattr(renderer, "_run_command", capped_command)
    board = _board("Color", [1, 1, 1, 1, 1])
    assets = _assets(
        (
            str(media.extreme_sar_clip),
            str(media.wide_green_png),
            str(media.wide_green_png),
            str(media.wide_green_png),
            str(media.wide_green_png),
        )
    )
    mp4, _vtt = renderer.render(board, _silent(), assets, tmp_path, None)

    frame = _extract_frame(Path(mp4), 0.5)
    min_x, min_y, max_x, max_y = _bbox(frame, _is_red)
    width = max_x - min_x + 1
    height = max_y - min_y + 1
    assert width == WIDTH
    assert 2 <= height <= 10
    assert abs((min_x + max_x) / 2 - (WIDTH - 1) / 2) <= 2
    assert abs((min_y + max_y) / 2 - (HEIGHT - 1) / 2) <= 2


def test_ac1_anamorphic_clip_retains_display_aspect_ratio(
    media: Media, tmp_path: Path
) -> None:
    """AC-1: a 180x320 clip with 2:1 SAR fits as a centered 720x640 image."""
    board = _board("Color", [1, 1, 1, 1, 1])
    assets = _assets(
        (
            str(media.anamorphic_clip),
            str(media.wide_green_png),
            str(media.wide_green_png),
            str(media.wide_green_png),
            str(media.wide_green_png),
        )
    )
    mp4, _vtt = renderer.render(board, _silent(), assets, tmp_path, None)

    frame = _extract_frame(Path(mp4), 0.5)
    min_x, min_y, max_x, max_y = _bbox(frame, _is_red)
    width = max_x - min_x + 1
    height = max_y - min_y + 1
    assert abs(width / height - 9 / 8) < 0.02
    assert abs(height - 640) <= 4
    assert abs((min_x + max_x) / 2 - (WIDTH - 1) / 2) <= 2
    assert abs((min_y + max_y) / 2 - (HEIGHT - 1) / 2) <= 2


def test_ac2_simple_burns_the_saved_caption_when_a_slot_is_empty(
    tmp_path: Path,
) -> None:
    """AC-2: Simple permits empty visual slots and draws the caption on its field."""
    board = _board("Simple", [1, 1, 1, 1, 1])
    assets = _assets((None, None, None, None, None))
    mp4, _vtt = renderer.render(board, _silent(), assets, tmp_path, None)

    frame = _extract_frame(Path(mp4), 0.5)
    # The solid field covers the frame.
    field = _mean_pixel(frame, WIDTH // 2, HEIGHT // 2, 10)
    assert _is_light(*field)
    assert _count_matching(frame, 0, 60, WIDTH, 200, _is_dark) == 0
    assert _count_matching(frame, 0, 800, WIDTH, 1040, _is_dark) > 500
    assert _count_matching(frame, 0, 1050, WIDTH, HEIGHT, _is_dark) == 0
    # Identical words on different beats must render the same ink. A text
    # change must be visible even without a WebVTT player.
    other = tmp_path / "changed"
    other.mkdir()
    changed = _board("Simple", [1] * 5, ["Same", "Same", "40% saved", "Four", "Five"])
    video, _ = renderer.render(changed, _silent(), assets, other, None)
    first, second, third = (_extract_frame(Path(video), t) for t in (0.5, 1.5, 2.5))
    def dark_pixels(data: bytes) -> int:
        return _count_matching(data, 0, 800, WIDTH, 1040, _is_dark)
    assert abs(dark_pixels(first) - dark_pixels(second)) < 100
    assert dark_pixels(third) > dark_pixels(first) + 1000


def test_ac3_color_draws_a_colored_caption_against_a_dark_field(media: Media, tmp_path: Path) -> None:
    """AC-3: Color keeps a dark field and paints a colored caption."""
    board = _board("Color", [1, 1, 1, 1, 1])
    assets = _assets(
        (
            str(media.wide_red_png),
            str(media.wide_red_png),
            str(media.wide_red_png),
            str(media.wide_red_png),
            str(media.wide_red_png),
        )
    )
    mp4, _vtt = renderer.render(board, _silent(), assets, tmp_path, None)

    frame = _extract_frame(Path(mp4), 0.5)
    for x, y in ((8, 8), (WIDTH - 9, 8), (8, HEIGHT - 9), (WIDTH - 9, HEIGHT - 9)):
        assert _is_dark(*_mean_pixel(frame, x, y, 1))
    label_pixels = _count_matching(frame, 0, 800, WIDTH, 1040, _is_accent)
    assert label_pixels > 500


def test_ac4_documentary_keeps_real_clip_motion_through_available_frames(
    media: Media, tmp_path: Path
) -> None:
    """AC-4: Documentary plays real clip motion instead of a frozen still."""
    board = _board("Documentary", [1, 1, 1, 1, 1])
    clip = str(media.motion_clip)
    assets = _assets((clip, clip, clip, clip, clip))
    mp4, _vtt = renderer.render(board, _silent(), assets, tmp_path, None)

    first = _extract_frame(Path(mp4), 0.1)
    second = _extract_frame(Path(mp4), 0.8)
    difference = 0
    samples = 0
    for y in range(300, 1000, 8):
        for x in range(80, 640, 8):
            r1, g1, b1 = _pixel(first, x, y)
            r2, g2, b2 = _pixel(second, x, y)
            difference += abs(r1 - r2) + abs(g1 - g2) + abs(b1 - b2)
            samples += 3
    assert difference / samples > 5.0


def test_ac5_a_short_clip_holds_its_final_frame_through_the_beat_boundary(
    media: Media, tmp_path: Path
) -> None:
    """AC-5: a clip shorter than its beat freezes on its final frame."""
    board = _board("Color", [1, 1, 1, 1, 1])
    assets = _assets(
        (
            str(media.two_tone_clip),
            str(media.wide_green_png),
            str(media.wide_green_png),
            str(media.wide_green_png),
            str(media.wide_green_png),
        )
    )
    mp4, _vtt = renderer.render(board, _silent(), assets, tmp_path, None)

    early = _mean_pixel(_extract_frame(Path(mp4), 0.05), WIDTH // 2, HEIGHT // 2, 4)
    assert _is_blue(*early)
    mid = _mean_pixel(_extract_frame(Path(mp4), 0.33), WIDTH // 2, HEIGHT // 2, 4)
    assert _is_red(*mid)
    late = _mean_pixel(_extract_frame(Path(mp4), 0.9), WIDTH // 2, HEIGHT // 2, 4)
    assert _is_red(*late)


def test_ac6_a_long_clip_ends_at_the_requested_beat_boundary(
    media: Media, tmp_path: Path
) -> None:
    """AC-6: a clip longer than its beat is trimmed at the beat boundary."""
    board = _board("Color", [1, 1, 1, 1, 1])
    assets = _assets(
        (
            str(media.long_red_clip),
            str(media.wide_green_png),
            str(media.wide_green_png),
            str(media.wide_green_png),
            str(media.wide_green_png),
        )
    )
    mp4, _vtt = renderer.render(board, _silent(), assets, tmp_path, None)

    first = _mean_pixel(_extract_frame(Path(mp4), 0.5), WIDTH // 2, HEIGHT // 2, 4)
    assert _is_red(*first)
    second = _mean_pixel(_extract_frame(Path(mp4), 1.2), WIDTH // 2, HEIGHT // 2, 4)
    assert _is_green(*second)


def test_ac7_silent_mode_decodes_to_silence_even_with_a_sounding_source_clip(
    media: Media, tmp_path: Path
) -> None:
    """AC-7: silent mode discards sounding clip audio and emits silence."""
    board = _board("Simple", [1, 1, 1, 1, 1])
    assets = _assets((str(media.sound_clip), None, None, None, None))
    mp4, _vtt = renderer.render(board, _silent(), assets, tmp_path, None)

    samples = _decode_audio(Path(mp4))
    assert len(samples) >= 5 * SAMPLE_RATE
    assert _peak_normalized(samples) <= 0.002


def test_clip_sound_never_mixes_into_a_supplied_soundtrack(
    media: Media, tmp_path: Path
) -> None:
    """Clip audio is discarded whenever a soundtrack is supplied."""
    board = _board("Simple", [1, 1, 1, 1, 1])
    assets = _assets((str(media.sound_clip), None, None, None, None), (str(media.short_wav),))
    mp4, _vtt = renderer.render(board, _wav_soundtrack(), assets, tmp_path, None)

    samples = _decode_audio(Path(mp4))
    assert _tone_energy(samples, 0.1, 880.0) > 0.01
    assert _tone_energy(samples, 0.1, 440.0) < 0.005


def test_ac8_a_continuous_supplied_wav_extending_beyond_the_board_keeps_its_final_tone(
    media: Media, tmp_path: Path
) -> None:
    """AC-8: an overlong WAV extends the last beat and keeps its final tone."""
    board = _board("Simple", [1, 1, 1, 1, 1])
    assets = _assets((None, None, None, None, str(media.wide_yellow_png)), (str(media.extended_wav),))
    mp4, _vtt = renderer.render(board, _wav_soundtrack(), assets, tmp_path, None)

    info = _probe(Path(mp4))
    video = _stream(info, "video")
    assert int(cast(str, video["nb_frames"])) == 180
    assert abs(float(cast(str, _format(info)["duration"])) - 6.0) < 0.05

    samples = _decode_audio(Path(mp4))
    late_880 = _tone_energy(samples, 5.45, 880.0)
    late_440 = _tone_energy(samples, 5.45, 440.0)
    assert late_880 > 0.01
    assert late_880 > late_440 * 10

    frame = _extract_frame(Path(mp4), 5.5)
    assert _is_yellow(*_mean_pixel(frame, WIDTH // 2, HEIGHT // 2, 4))


def test_ac9_a_short_wav_receives_trailing_silence_through_the_last_frame(
    media: Media, tmp_path: Path
) -> None:
    """AC-9: a short supplied WAV is padded once with silence to the last frame."""
    board = _board("Simple", [1, 1, 1, 1, 1])
    assets = _assets((None, None, None, None, None), (str(media.short_wav),))
    mp4, _vtt = renderer.render(board, _wav_soundtrack(), assets, tmp_path, None)

    info = _probe(Path(mp4))
    assert int(cast(str, _stream(info, "video")["nb_frames"])) == 150

    samples = _decode_audio(Path(mp4))
    assert len(samples) >= 5 * SAMPLE_RATE
    assert _tone_energy(samples, 0.1, 880.0) > 0.01
    tail = samples[int(0.6 * SAMPLE_RATE) : 5 * SAMPLE_RATE]
    assert _peak_normalized(tail) <= 0.002


def test_ac15_truncated_supplied_wav_reports_media_without_artifacts(
    media: Media, tmp_path: Path
) -> None:
    """AC-15: a WAV declaring more samples than it contains fails as media."""
    board = _board("Simple", [1, 1, 1, 1, 1])
    assets = _assets((None, None, None, None, None), (str(media.truncated_wav),))
    with pytest.raises(renderer.RenderError) as caught:
        renderer.render(board, _wav_soundtrack(), assets, tmp_path, None)
    assert caught.value.code == "media"
    assert _remaining_files(tmp_path) == []


@pytest.mark.parametrize(
    "fixture_name",
    ["ima_adpcm_wav", "ms_adpcm_wav", "yamaha_adpcm_wav"],
)
def test_ac8_valid_compressed_adpcm_wav_passes_declared_length_validation(
    media: Media, tmp_path: Path, fixture_name: str
) -> None:
    """AC-8: valid IMA, MS and Yamaha ADPCM WAVs render without length failure."""
    wav = cast(Path, getattr(media, fixture_name))
    board = _board("Simple", [1, 1, 1, 1, 1])
    assets = _assets((None, None, None, None, None), (str(wav),))
    work = tmp_path / fixture_name
    work.mkdir()
    mp4, _vtt = renderer.render(board, _wav_soundtrack(), assets, work, None)

    info = _probe(Path(mp4))
    assert int(cast(str, _stream(info, "video")["nb_frames"])) == 150
    samples = _decode_audio(Path(mp4))
    assert _tone_energy(samples, 0.1, 440.0) > 0.01


def _shorten_adpcm(source: Path, target: Path, tail_bytes: int, frames: int) -> None:
    # The mono FFmpeg fixtures end in 24 blocks of 1024 bytes each.
    wav = bytearray(source.read_bytes())
    data = wav.index(b"data") + 8
    assert len(wav) - data == 24 * 1024
    del wav[data + 23 * 1024 + tail_bytes :]
    struct.pack_into("<I", wav, data - 4, len(wav) - data)
    struct.pack_into("<I", wav, wav.index(b"fact") + 8, frames)
    if len(wav) % 2:
        wav.append(0)  # RIFF padding is not part of the data chunk.
    struct.pack_into("<I", wav, 4, len(wav) - 8)
    target.write_bytes(wav)


@pytest.mark.parametrize(
    ("fixture_name", "frames"), [("ima_adpcm_wav", 47_960), ("ms_adpcm_wav", 47_840)]
)
def test_ac8_partial_adpcm_block_keeps_final_tone(
    media: Media, tmp_path: Path, fixture_name: str, frames: int
) -> None:
    wav = tmp_path / "partial.wav"
    _shorten_adpcm(getattr(media, fixture_name), wav, 512, frames)
    board = _board("Simple", [1, 1, 1, 1, 1])
    assets = _assets((None, None, None, None, None), (str(wav),))
    work = tmp_path / "work"
    work.mkdir()
    mp4, _vtt = renderer.render(board, _wav_soundtrack(), assets, work, None)

    samples = _decode_audio(Path(mp4))
    # The final 10 ms are entirely within the short block.
    assert _tone_energy(samples, frames / SAMPLE_RATE - 0.01, 440.0, 0.01) > 0.01


@pytest.mark.parametrize(
    ("fixture_name", "tail_bytes", "frames"),
    [
        ("ima_adpcm_wav", 512, 47_961),  # fact exceeds decoded capacity by one
        ("ms_adpcm_wav", 512, 47_841),
        ("ima_adpcm_wav", 511, 47_958),  # incomplete four-byte group
        ("ms_adpcm_wav", 6, 46_829),  # incomplete seven-byte header
    ],
)
def test_ac15_malformed_partial_adpcm_block_fails_without_artifacts(
    media: Media, tmp_path: Path, fixture_name: str, tail_bytes: int, frames: int
) -> None:
    wav = tmp_path / "malformed.wav"
    _shorten_adpcm(getattr(media, fixture_name), wav, tail_bytes, frames)
    board = _board("Simple", [1, 1, 1, 1, 1])
    assets = _assets((None, None, None, None, None), (str(wav),))
    work = tmp_path / "work"
    work.mkdir()
    with pytest.raises(renderer.RenderError) as caught:
        renderer.render(board, _wav_soundtrack(), assets, work, None)
    assert caught.value.code == "media"
    assert _remaining_files(work) == []


def test_ac10_an_overlong_middle_flac_shifts_subsequent_beat_starts_without_overlap(
    media: Media, tmp_path: Path
) -> None:
    """AC-10: a long middle take shifts later beats and never overlaps the next."""
    board = _board("Simple", [1, 1, 1, 1, 1])
    assets = _assets(
        (None, None, None, None, None),
        (
            str(media.take_silent_1s),
            str(media.take_silent_1s),
            str(media.take_tone_mid),
            str(media.take_tone_next),
            str(media.take_silent_1s),
        ),
    )
    mp4, vtt = renderer.render(board, _narration_soundtrack(), assets, tmp_path, None)

    info = _probe(Path(mp4))
    assert int(cast(str, _stream(info, "video")["nb_frames"])) == 165

    captions = Path(vtt).read_text(encoding="utf-8")
    assert "00:00:02.000 --> 00:00:03.500" in captions
    assert "00:00:03.500 --> 00:00:04.500" in captions

    samples = _decode_audio(Path(mp4))
    before_440 = _tone_energy(samples, 3.35, 440.0)
    before_880 = _tone_energy(samples, 3.35, 880.0)
    assert before_440 > 0.01
    assert before_440 > before_880 * 10

    after_880 = _tone_energy(samples, 3.55, 880.0)
    after_440 = _tone_energy(samples, 3.55, 440.0)
    assert after_880 > 0.01
    assert after_880 > after_440 * 10


def test_ac11_five_two_second_beats_ending_in_a_two_and_quarter_second_take(
    media: Media, tmp_path: Path
) -> None:
    """AC-11: the ending fixture yields 308 frames and tone in the final 10 ms."""
    board = _board("Simple", [2, 2, 2, 2, 2])
    assets = _assets(
        (None, None, None, None, None),
        (
            str(media.take_silent_2s),
            str(media.take_silent_2s),
            str(media.take_silent_2s),
            str(media.take_silent_2s),
            str(media.take_tone_225),
        ),
    )
    mp4, _vtt = renderer.render(board, _narration_soundtrack(), assets, tmp_path, None)

    info = _probe(Path(mp4))
    video = _stream(info, "video")
    assert int(cast(str, video["nb_frames"])) == 308

    samples = _decode_audio(Path(mp4))
    start = int(10.24 * SAMPLE_RATE)
    end = int(10.25 * SAMPLE_RATE)
    assert len(samples) >= end
    peak = max(abs(value) for value in samples[start:end]) / 32768.0
    assert peak > 0.02


def test_ac12_adjusted_timeline_beyond_450_seconds_yields_a_duration_failure(
    media: Media, tmp_path: Path
) -> None:
    """AC-12: an adjusted timeline past 450 seconds fails as a duration error."""
    board = _board("Simple", [1, 1, 1, 1, 1])
    assets = _assets(
        (None, None, None, None, None),
        (
            str(media.take_long),
            str(media.take_silent_1s),
            str(media.take_silent_1s),
            str(media.take_silent_1s),
            str(media.take_silent_1s),
        ),
    )
    with pytest.raises(renderer.RenderError) as caught:
        renderer.render(board, _narration_soundtrack(), assets, tmp_path, None)
    assert caught.value.code == "duration"
    assert "450" in str(caught.value)
    assert _remaining_files(tmp_path) == []


def test_ac13_real_synthetic_render_probes_as_fast_start_h264_aac(tmp_path: Path) -> None:
    """AC-13: output is fast-start 720x1280 30 fps H.264 yuv420p with 48 kHz AAC."""
    board = _board("Simple", [1, 1, 1, 1, 1])
    assets = _assets((None, None, None, None, None))
    mp4, vtt = renderer.render(board, _silent(), assets, tmp_path, None)

    data = Path(mp4).read_bytes()
    boxes = _top_level_boxes(data)
    assert boxes.index("ftyp") < boxes.index("moov") < boxes.index("mdat")

    info = _probe(Path(mp4))
    video = _stream(info, "video")
    assert video["codec_name"] == "h264"
    assert video["width"] == WIDTH
    assert video["height"] == HEIGHT
    assert video["sample_aspect_ratio"] == "1:1"
    assert video["avg_frame_rate"] == "30/1"
    assert video["r_frame_rate"] == "30/1"
    assert video["pix_fmt"] == "yuv420p"

    audio = _stream(info, "audio")
    assert audio["codec_name"] == "aac"
    assert audio["sample_rate"] == "48000"
    assert abs(float(cast(str, _format(info)["duration"])) - 5.0) < 0.05
    assert Path(vtt).read_bytes().startswith(b"WEBVTT\n")


def test_ac14_five_adjacent_webvtt_cues_follow_cumulative_frame_boundaries(
    media: Media, tmp_path: Path
) -> None:
    """AC-14: escaping and blank-line normalization keep exactly five adjacent cues."""
    captions = [
        "<b>Hook</b>\n\nnext & final",
        "line one\r\n\r\n\r\nline two",
        "café — ünicode",
        "a < b > c",
        "Take\n\naway",
    ]
    board = _board("Simple", [1, 1, 1, 1, 1], captions)
    assets = _assets(
        (None, None, None, None, None),
        (
            str(media.take_silent_101),
            str(media.take_silent_1s),
            str(media.take_silent_1s),
            str(media.take_silent_1s),
            str(media.take_silent_1s),
        ),
    )
    _mp4, vtt = renderer.render(board, _narration_soundtrack(), assets, tmp_path, None)

    text = Path(vtt).read_text(encoding="utf-8")
    assert text.startswith("WEBVTT\n\n")
    assert text.count(" --> ") == 5
    assert "\n\n\n" not in text
    blocks = [block for block in text.split("\n\n") if block.strip()]
    assert blocks[0] == "WEBVTT"
    cue_blocks = blocks[1:]
    assert len(cue_blocks) == 5
    expected_timings = [
        "00:00:00.000 --> 00:00:01.033",
        "00:00:01.033 --> 00:00:02.033",
        "00:00:02.033 --> 00:00:03.033",
        "00:00:03.033 --> 00:00:04.033",
        "00:00:04.033 --> 00:00:05.033",
    ]
    assert [block.splitlines()[0] for block in cue_blocks] == [f"veyra-burned-{i}" for i in range(1, 6)]
    assert [block.splitlines()[1] for block in cue_blocks] == expected_timings
    first_payload = cue_blocks[0]
    assert "&lt;b&gt;Hook&lt;/b&gt;" in first_payload
    assert "next &amp; final" in first_payload
    assert "<b>" not in first_payload
    assert "café — ünicode" in cue_blocks[2]
    assert "a &lt; b &gt; c" in cue_blocks[3]
    assert "Take" in cue_blocks[4] and "away" in cue_blocks[4]


def test_ac15_cancellation_before_render_stops_without_output(tmp_path: Path) -> None:
    """AC-15: an already cancelled render fails without encoding or files."""
    board = _board("Simple", [1, 1, 1, 1, 1])
    assets = _assets((None, None, None, None, None))
    cancel = threading.Event()
    cancel.set()
    with pytest.raises(renderer.RenderError) as caught:
        renderer.render(board, _silent(), assets, tmp_path, cancel)
    assert caught.value.code == "worker"
    assert _remaining_files(tmp_path) == []


def test_ac15_cancellation_during_encoding_stops_the_subprocess(tmp_path: Path) -> None:
    """AC-15: a cancelled encode terminates FFmpeg and cleans temporary files."""
    board = _board("Simple", [30, 30, 30, 30, 30])
    assets = _assets((None, None, None, None, None))
    cancel = threading.Event()
    timer = threading.Timer(0.15, cancel.set)
    timer.start()
    started = time.monotonic()
    try:
        with pytest.raises(renderer.RenderError) as caught:
            renderer.render(board, _silent(), assets, tmp_path, cancel)
    finally:
        timer.cancel()
    elapsed = time.monotonic() - started
    assert caught.value.code == "worker"
    assert elapsed < 10
    assert _remaining_files(tmp_path) == []


def test_ac15_a_24_megapixel_photo_renders(media: Media, tmp_path: Path) -> None:
    """AC-15: a phone photo larger than 4096 pixels is an ordinary still."""
    photo = tmp_path / "photo.input"
    _ffmpeg(
        "-f", "lavfi", "-i", "color=c=red:s=4284x5712",
        "-frames:v", "1", "-q:v", "8", "-f", "image2", "-c:v", "mjpeg", str(photo),
    )
    work = tmp_path / "work"
    work.mkdir()
    board = _board("Color", [1, 1, 1, 1, 1])
    assets = _assets((str(photo),) * 5)
    mp4, _ = renderer.render(board, _silent(), assets, work, None)
    assert os.path.getsize(mp4) > 0


@pytest.mark.parametrize("second", ["600x800", "1200x1600"])
def test_ac15_only_the_first_image_of_a_photo_is_shown(
    second: str, tmp_path: Path
) -> None:
    """AC-15: a gain map a phone appends to its JPEG never replaces the photo."""
    data = b""
    for name, colour, size in (("a", "red", "1200x1600"), ("b", "gray", second)):
        part = tmp_path / f"{name}.jpg"
        _ffmpeg(
            "-f", "lavfi", "-i", f"color=c={colour}:s={size}",
            "-frames:v", "1", "-q:v", "2", str(part),
        )
        data += part.read_bytes()
    # Named as the worker names its inputs: a .jpg suffix would make FFmpeg
    # choose a reader that never sees the second image.
    photo = tmp_path / "photo.input"
    photo.write_bytes(data)
    work = tmp_path / "work"
    work.mkdir()
    board = _board("Color", [1, 1, 1, 1, 1])
    mp4, _ = renderer.render(board, _silent(), _assets((str(photo),) * 5), work, None)
    frames = subprocess.run(
        [
            "ffmpeg", "-v", "error", "-i", mp4,
            "-vf", "crop=8:8:356:700,scale=1:1", "-pix_fmt", "rgb24",
            "-f", "rawvideo", "-",
        ],
        capture_output=True,
        check=True,
        timeout=60,
    ).stdout
    assert len(frames) == 150 * 3
    for index in range(150):
        red, green, blue = frames[index * 3 : index * 3 + 3]
        assert red > 200 and green < 60 and blue < 60, f"frame {index}"


def test_ac15_a_clip_past_4096_pixels_still_fails_closed(
    media: Media, tmp_path: Path
) -> None:
    """AC-15: only stills are decoded once, so clips keep the smaller limit."""
    clip = tmp_path / "wide.mp4"
    _ffmpeg(
        "-f", "lavfi", "-i", "color=c=red:s=4098x16:r=1:d=1",
        "-c:v", "mpeg4", str(clip),
    )
    work = tmp_path / "work"
    work.mkdir()
    board = _board("Color", [1, 1, 1, 1, 1])
    with pytest.raises(renderer.RenderError) as caught:
        renderer.render(board, _silent(), _assets((str(clip),) * 5), work, None)
    assert caught.value.code == "limit"
    assert "4096" in str(caught.value)
    assert _remaining_files(work) == []


def test_ac15_oversized_dimensions_fail_closed(media: Media, tmp_path: Path) -> None:
    """AC-15: a still dimension past 12000 pixels stops the render."""
    board = _board("Color", [1, 1, 1, 1, 1])
    assets = _assets(
        (
            str(media.oversized_png),
            str(media.wide_green_png),
            str(media.wide_green_png),
            str(media.wide_green_png),
            str(media.wide_green_png),
        )
    )
    with pytest.raises(renderer.RenderError) as caught:
        renderer.render(board, _silent(), assets, tmp_path, None)
    assert caught.value.code == "limit"
    assert "12000" in str(caught.value)
    assert _remaining_files(tmp_path) == []


class _RecordingServer(http.server.ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self) -> None:
        super().__init__(("127.0.0.1", 0), _RecordingHandler)
        self.paths: list[str] = []
        address = cast(tuple[str, int], self.server_address)
        self.url = f"http://127.0.0.1:{address[1]}"


class _RecordingHandler(http.server.BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        cast(_RecordingServer, self.server).paths.append(self.path)
        self.send_response(404)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def log_message(self, format: str, *args: object) -> None:
        return None


@contextmanager
def _recording_server() -> Iterator[_RecordingServer]:
    server = _RecordingServer()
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


def test_ac15_forbidden_external_references_stop_without_contacting_them(
    tmp_path: Path,
) -> None:
    """AC-15: a URL path or a local playlist naming a URL is rejected."""
    with _recording_server() as server:
        playlist = tmp_path / "external.m3u8"
        playlist.write_text(
            "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:1\n"
            "#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:1.0,\n"
            f"{server.url}/segment.ts\n#EXT-X-ENDLIST\n",
            encoding="utf-8",
        )
        board = _board("Simple", [1, 1, 1, 1, 1])

        with pytest.raises(renderer.RenderError) as caught:
            renderer.render(
                board,
                _silent(),
                _assets((f"{server.url}/image.png", None, None, None, None)),
                tmp_path,
                None,
            )
        assert caught.value.code == "media"

        with pytest.raises(renderer.RenderError) as caught:
            renderer.render(
                board,
                _silent(),
                _assets((str(playlist), None, None, None, None)),
                tmp_path,
                None,
            )
        assert caught.value.code == "media"
        assert server.paths == []
    assert _remaining_files(tmp_path) == ["external.m3u8"]


def test_ac15_local_reference_playlist_is_rejected_before_dereferencing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-15: a local playlist naming a local file never opens that file."""
    if not hasattr(os, "mkfifo"):
        pytest.skip("requires named pipes")
    monkeypatch.setattr(renderer, "_PROBE_TIMEOUT_SECONDS", 2.0)
    fixtures = tmp_path / "fixtures"
    work = tmp_path / "work"
    fixtures.mkdir()
    work.mkdir()
    referenced = fixtures / "referenced.wav"
    os.mkfifo(referenced)
    playlist = fixtures / "local.ffconcat"
    playlist.write_text(
        f"ffconcat version 1.0\nfile '{referenced}'\n",
        encoding="utf-8",
    )
    board = _board("Simple", [1, 1, 1, 1, 1])

    with pytest.raises(renderer.RenderError) as caught:
        renderer.render(
            board,
            _silent(),
            _assets((str(playlist), None, None, None, None)),
            work,
            None,
        )
    assert caught.value.code == "media"
    assert _remaining_files(work) == []


def test_ac15_exhausted_file_budget_fails_closed(
    media: Media, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-15: the temporary file budget stops the render before encoding."""
    monkeypatch.setattr(renderer, "_MAX_TEMP_BYTES", 1024)
    board = _board("Simple", [1, 1, 1, 1, 1])
    assets = _assets((None, None, None, None, None))
    with pytest.raises(renderer.RenderError) as caught:
        renderer.render(board, _silent(), assets, tmp_path, None)
    assert caught.value.code == "limit"
    assert "budget" in str(caught.value).lower()
    assert _remaining_files(tmp_path) == []


def test_styles_are_enforced_without_silent_changes(media: Media, tmp_path: Path) -> None:
    """Styles never silently change: Color needs five and Documentary needs clips."""
    board = _board("Color", [1, 1, 1, 1, 1])
    with pytest.raises(renderer.RenderError) as caught:
        renderer.render(
            board,
            _silent(),
            _assets((None, None, None, None, None)),
            tmp_path,
            None,
        )
    assert caught.value.code == "media"

    documentary = _board("Documentary", [1, 1, 1, 1, 1])
    with pytest.raises(renderer.RenderError) as caught:
        renderer.render(
            documentary,
            _silent(),
            _assets((None, None, None, None, None)),
            tmp_path,
            None,
        )
    assert caught.value.code == "media"
    with pytest.raises(renderer.RenderError) as caught:
        renderer.render(
            documentary,
            _silent(),
            _assets(
                (
                    str(media.wide_red_png),
                    str(media.wide_red_png),
                    str(media.wide_red_png),
                    str(media.wide_red_png),
                    str(media.wide_red_png),
                )
            ),
            tmp_path,
            None,
        )
    assert caught.value.code == "media"
    assert _remaining_files(tmp_path) == []


def test_output_limits_stop_an_oversized_mp4_and_captions(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """File format limits fail closed for an oversized MP4 or caption document."""
    board = _board("Simple", [1, 1, 1, 1, 1])
    assets = _assets((None, None, None, None, None))

    monkeypatch.setattr(renderer, "_MAX_VTT_BYTES", 8)
    with pytest.raises(renderer.RenderError) as caught:
        renderer.render(board, _silent(), assets, tmp_path, None)
    assert caught.value.code == "limit"
    assert _remaining_files(tmp_path) == []

    monkeypatch.setattr(renderer, "_MAX_VTT_BYTES", 64 * 1024)
    monkeypatch.setattr(renderer, "_MAX_MP4_BYTES", 512)
    with pytest.raises(renderer.RenderError) as caught:
        renderer.render(board, _silent(), assets, tmp_path, None)
    assert caught.value.code == "limit"
    assert _remaining_files(tmp_path) == []


def test_render_returns_existing_utf8_webvtt_and_missing_tools_fail_closed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The renderer returns both paths and reports missing tools as tooling."""
    board = _board("Simple", [1, 1, 1, 1, 1])
    assets = _assets((None, None, None, None, None))
    mp4, vtt = renderer.render(board, _silent(), assets, tmp_path, None)
    assert Path(mp4).is_file() and Path(vtt).is_file()
    Path(vtt).read_bytes().decode("utf-8")

    monkeypatch.setattr(shutil, "which", lambda _name: None)
    other = tmp_path / "missing-tools"
    other.mkdir()
    with pytest.raises(renderer.RenderError) as caught:
        renderer.render(board, _silent(), assets, other, None)
    assert caught.value.code == "tooling"
    assert _remaining_files(other) == []


def test_missing_h264_or_aac_encoder_fails_as_tooling(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A tool without H.264 and AAC encoders cannot compose a preview."""
    echo = shutil.which("echo")
    assert echo is not None
    monkeypatch.setattr(shutil, "which", lambda _name: echo)
    board = _board("Simple", [1, 1, 1, 1, 1])
    assets = _assets((None, None, None, None, None))
    with pytest.raises(renderer.RenderError) as caught:
        renderer.render(board, _silent(), assets, tmp_path, None)
    assert caught.value.code == "tooling"
    assert _remaining_files(tmp_path) == []


def test_caption_wrap_preserves_long_tokens_and_respects_line_budget() -> None:
    font = renderer._caption_font(32)
    token = "W" * 40
    wrapped = renderer._wrap_caption("First line\n" + token, font)
    assert wrapped is not None
    assert wrapped.startswith("First line\n")
    assert wrapped.split("\n", 1)[1].replace("\n", "") == token
    assert all(font.getlength(line) <= 568 for line in wrapped.splitlines())
    assert renderer._wrap_caption("word\n" * 7, font) is None


def test_missing_configured_caption_font(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("VEYRA_CAPTION_FONT", str(tmp_path / "missing.ttf"))
    with pytest.raises(renderer.RenderError, match="font unavailable"):
        renderer._caption_font(32)


def test_timed_caption_boundaries() -> None:
    assert renderer._scene_cues("[0.00] One\n[0.55] Two", 30) == [
        renderer._Cue(0, 17, "One"), renderer._Cue(17, 30, "Two"),
    ]
    for line in ("missing time", "[0.01] collision", "[1.00] outside", "[0.50] "):
        with pytest.raises(renderer.RenderError):
            renderer._scene_cues("[0.00] One\n" + line, 30)


def test_timed_caption_render(media: Media, tmp_path: Path) -> None:
    board = _board("Simple", [1] * 5, ["Plain", "[0.00] One\n[0.55] Two & three"] + ["End"] * 3)
    assets = _assets((None, None, None, None, None), (str(media.take_silent_1s),) * 5)
    _, vtt = renderer.render(board, _narration_soundtrack(), assets, tmp_path, None)
    text = Path(vtt).read_text()
    assert text.count(" --> ") == 6
    assert "00:00:01.000 --> 00:00:01.567\nOne" in text
    assert "00:00:01.567 --> 00:00:02.000\nTwo &amp; three" in text


def test_long_gap_resolves_to_caption_field(media: Media, tmp_path: Path) -> None:
    still = str(media.wide_green_png)
    assets = _assets((str(media.two_tone_clip), still, still, still, still))
    mp4, _ = renderer.render(_board("Color", [3, 1, 1, 1, 1]), _silent(), assets, tmp_path, None)
    assert _is_blue(*_mean_pixel(_extract_frame(Path(mp4), 0.05), WIDTH // 2, HEIGHT // 2, 4))
    late = _mean_pixel(_extract_frame(Path(mp4), 2.5), WIDTH // 2, HEIGHT // 2, 4)
    assert max(late) < 40
