"""Run in the optional local Kokoro environment. Print how it would say each line."""

import json
import sys
from pathlib import Path


def main() -> None:
    from kokoro_onnx.tokenizer import Tokenizer  # type: ignore[import-not-found]

    engine = Tokenizer()
    lines = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    print(json.dumps([engine.phonemize(line, "en-us") for line in lines]))


if __name__ == "__main__":
    main()
