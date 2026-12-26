"""Run in the optional local Kokoro environment. Emit mono signed 16-bit PCM."""

import os
import sys
from pathlib import Path


def main() -> None:
    import numpy as np  # type: ignore[import-not-found]
    from kokoro_onnx import Kokoro  # type: ignore[import-not-found]

    models = Path(os.environ["VEYRA_KOKORO_DIR"])
    engine = Kokoro(str(models / "kokoro-v1.0.onnx"), str(models / "voices-v1.0.bin"))
    audio, rate = engine.create(
        sys.stdin.buffer.read().decode("utf-8"),
        voice=sys.argv[1], speed=float(sys.argv[2]), lang="en-us",
    )
    if rate != 24000 or audio.ndim != 1 or not np.isfinite(audio).all() or not np.any(audio):
        raise ValueError("invalid speech output")
    sys.stdout.buffer.write((np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes())


if __name__ == "__main__":
    main()
