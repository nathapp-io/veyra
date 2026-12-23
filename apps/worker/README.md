# Media worker

This optional Python 3.11+ package currently provides the build and test scaffold.
The studio runs independently. No queue or render process starts on import.

Run these checks from this directory with uv.

```sh
uv sync --locked
uv run --locked pytest
uv run --locked ruff check .
uv run --locked mypy src tests
uv build
```
