"""Optional faster-whisper subprocess. Local absolute model directories only.

The worker environment need not install an inference runtime. Operators can
point VEYRA_ALIGNER_PYTHON at a separately provisioned environment. Model load
uses local_files_only, and receives neither the script nor a recognition hint.
"""
from __future__ import annotations

import importlib
import json
import os
import sys
from pathlib import Path


def main() -> int:
    try:
        if len(sys.argv) not in (2, 3):
            return 1
        path = Path(sys.argv[1])
        if not path.is_absolute() or not path.is_dir() or not (path / "model.bin").is_file():
            return 1
        # Prevent the optional runtime from consulting network-backed caches.
        os.environ["HF_HUB_OFFLINE"] = "1"
        os.environ["TRANSFORMERS_OFFLINE"] = "1"
        runtime = importlib.import_module("faster_whisper")
        model = runtime.WhisperModel(str(path), device="cpu", compute_type="int8", local_files_only=True)
        if len(sys.argv) == 2:
            print("true")
            return 0
        audio = Path(sys.argv[2])
        if not audio.is_absolute() or not audio.is_file():
            return 1
        segments, _ = model.transcribe(str(audio), word_timestamps=True, beam_size=5,
                                       condition_on_previous_text=False, vad_filter=False)
        words = []
        for segment in segments:
            for word in segment.words or []:
                words.append({"word": word.word, "start": word.start, "end": word.end,
                              "confidence": word.probability})
                if len(words) > 2000:
                    return 1
        print(json.dumps(words, allow_nan=False))
        return 0
    except Exception:  # noqa: BLE001 - private audio/model paths never enter logs.
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
