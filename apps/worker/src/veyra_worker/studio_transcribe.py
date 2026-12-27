"""Optional faster-whisper or mlx-whisper subprocess. Local absolute model directories only.

The model format picks the runtime: model.bin for faster-whisper, or config.json
with weights.npz or weights.safetensors for mlx-whisper on Apple silicon.

The worker environment need not install an inference runtime. Operators can
point VEYRA_ALIGNER_PYTHON at a separately provisioned environment. Model load
uses local_files_only, and receives neither the script nor a recognition hint.
"""
from __future__ import annotations

import importlib
import json
import os
import sys
import wave
from pathlib import Path
from typing import Any


def model_format(path: Path) -> str | None:
    """The local runtime a complete model directory belongs to, if any."""
    if not path.is_absolute() or not path.is_dir():
        return None
    if (path / "model.bin").is_file():
        return "faster-whisper"
    if (path / "config.json").is_file() and any(
            (path / name).is_file() for name in ("weights.npz", "weights.safetensors")):
        return "mlx-whisper"
    return None


def _faster_whisper(path: Path, audio: Path | None) -> list[dict[str, Any]]:
    runtime = importlib.import_module("faster_whisper")
    model = runtime.WhisperModel(str(path), device="cpu", compute_type="int8", local_files_only=True)
    if audio is None:
        return []
    segments, _ = model.transcribe(str(audio), word_timestamps=True, beam_size=5,
                                   condition_on_previous_text=False, vad_filter=False)
    return [{"word": word.word, "start": word.start, "end": word.end, "confidence": word.probability}
            for segment in segments for word in segment.words or []]


def _mlx_whisper(path: Path, audio: Path | None) -> list[dict[str, Any]]:
    if audio is None:
        importlib.import_module("mlx_whisper.load_models").load_model(str(path))
        return []
    runtime = importlib.import_module("mlx_whisper")
    numpy = importlib.import_module("numpy")
    with wave.open(str(audio), "rb") as source:
        if (source.getnchannels(), source.getsampwidth(), source.getframerate()) != (1, 2, 48000):
            raise ValueError("audio")
        data = source.readframes(source.getnframes() // 3 * 3)
    # Averaging each three samples turns 48 kHz speech into Whisper's 16 kHz.
    samples = numpy.frombuffer(data, "<i2").astype(numpy.float32).reshape(-1, 3).mean(axis=1) / 32768
    result = runtime.transcribe(samples, path_or_hf_repo=str(path), word_timestamps=True, temperature=0.0,
                                condition_on_previous_text=False)
    return [{"word": word["word"], "start": float(word["start"]), "end": float(word["end"]),
             "confidence": float(word["probability"])}
            for segment in result["segments"] for word in segment.get("words", [])]


def main() -> int:
    try:
        if len(sys.argv) not in (2, 3):
            return 1
        path = Path(sys.argv[1])
        kind = model_format(path)
        if kind is None:
            return 1
        audio = Path(sys.argv[2]) if len(sys.argv) == 3 else None
        if audio is not None and (not audio.is_absolute() or not audio.is_file()):
            return 1
        # Prevent the optional runtime from consulting network-backed caches.
        os.environ["HF_HUB_OFFLINE"] = "1"
        os.environ["TRANSFORMERS_OFFLINE"] = "1"
        words = (_faster_whisper if kind == "faster-whisper" else _mlx_whisper)(path, audio)
        if len(words) > 2000:
            return 1
        print("true" if audio is None else json.dumps(words, allow_nan=False))
        return 0
    except Exception:  # noqa: BLE001 - private audio/model paths never enter logs.
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
