"""The picture size limits the motion and preview workers share.

A still is decoded once and scaled down straight away, so it may be far larger
than a clip, whose every frame is decoded. The limits admit the 48 megapixel
photos phones take and still bound the memory one decode needs.
"""

from __future__ import annotations

MAX_STILL_DIMENSION = 12_000
MAX_STILL_PIXELS = 50_000_000


def still_within_limits(width: int, height: int) -> bool:
    """Whether one still's stored size may be decoded at all."""
    return (
        width <= MAX_STILL_DIMENSION
        and height <= MAX_STILL_DIMENSION
        and width * height <= MAX_STILL_PIXELS
    )
