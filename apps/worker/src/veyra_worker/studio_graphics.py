"""Original scene graphics: a few fixed layouts filled with short, bounded words.

The layout and its words arrive as data. Nothing here loads an image, follows a
path or runs a command. Everything is drawn above SAFE_BOTTOM, the highest point
a burned-in caption can reach, so captions never cover the graphic.
"""
from __future__ import annotations

import os
import re
import textwrap
import unicodedata
from typing import Any, NamedTuple

from PIL import Image, ImageDraw, ImageFont

from . import renderer

WIDTH, HEIGHT = 720, 1280
LEFT, RIGHT, SAFE_BOTTOM = 48, 672, 770
COVER_BOTTOM = 1100  # A cover carries no captions.
SPAN = RIGHT - LEFT
SCENES = 5
# Smallest and largest number of items each layout can show.
LAYOUTS = {"card": (0, 0), "grid": (2, 4), "steps": (2, 4), "inside": (2, 4), "ask": (3, 3), "ask-photo": (3, 3),
           "versus": (2, 2)}
LIMITS = {"title": 40, "subtitle": 60, "name": 30, "text": 60}
_OVERSAMPLE = 2
_MIN_SIZE = 14

Font = ImageFont.FreeTypeFont | ImageFont.ImageFont


class Box(NamedTuple):
    x: float
    y: float
    w: float
    h: float


class Palette(NamedTuple):
    ground: str
    card: str
    line: str
    ink: str
    dim: str
    accent: str
    mark: str
    on_accent: str


PALETTES = {
    "Simple": Palette("#f4f1ea", "#ffffff", "#cfd3cf", "#172033", "#566173", "#0b7d68", "#b4500b", "#ffffff"),
    "Color": Palette("#0d1821", "#152733", "#2c4553", "#f5f3ea", "#a9bac4", "#64ecca", "#ffab5c", "#0d1821"),
}


def _words(value: object, limit: int, *, empty: bool) -> str:
    if (not isinstance(value, str) or len(value) > limit or (not empty and not value.strip())
            or any(unicodedata.category(c) in ("Cc", "Cs", "Zl", "Zp") for c in value)):
        raise ValueError("invalid graphic text")
    return value


def validate(value: object) -> dict[str, Any]:
    """Accept one exact graphic, or raise ValueError without repeating its text."""
    if not isinstance(value, dict) or set(value) != {"layout", "title", "subtitle", "items", "highlight"}:
        raise ValueError("invalid graphic")
    layout, items, highlight = value["layout"], value["items"], value["highlight"]
    if not isinstance(layout, str) or layout not in LAYOUTS or not isinstance(items, list):
        raise ValueError("invalid graphic layout")
    low, high = LAYOUTS[layout]
    if not low <= len(items) <= high:
        raise ValueError("invalid graphic item count")
    _words(value["title"], LIMITS["title"], empty=False)
    _words(value["subtitle"], LIMITS["subtitle"], empty=True)
    for item in items:
        if not isinstance(item, dict) or set(item) != {"name", "text"}:
            raise ValueError("invalid graphic item")
        _words(item["name"], LIMITS["name"], empty=False)
        _words(item["text"], LIMITS["text"], empty=not layout.startswith("ask"))
    if highlight is not None and (type(highlight) is not int or not 1 <= highlight <= len(items)):
        raise ValueError("invalid graphic highlight")
    return value


def fallback(caption: str) -> dict[str, Any]:
    """The plain title card for a scene that names no usable graphic."""
    plain = " ".join(re.sub(r"\[\d+(?:\.\d+)?\]", " ", caption).split())
    title = textwrap.shorten(plain, 90, placeholder="…")
    if title in ("", "…"):  # One long unspaced run, as in Chinese, has no word to break at.
        title = plain[:89] + "…"
    return {"layout": "card", "title": title, "subtitle": "", "items": [], "highlight": None}


def _regular(size: int) -> Font:
    # A configured caption font covers other scripts, so it sets every word.
    if os.environ.get("VEYRA_CAPTION_FONT"):
        return renderer._caption_font(size)
    for path in ("/System/Library/Fonts/Supplemental/Arial.ttf",
                 "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "C:/Windows/Fonts/arial.ttf"):
        try:
            return ImageFont.truetype(path, size)
        except OSError:
            continue
    return ImageFont.load_default(size=size)


def _wrap(value: str, font: Font, width: float) -> tuple[list[str], bool]:
    """Greedy lines within width, and whether a single word had to be cut."""
    lines: list[str] = []
    line, cut = "", False
    for word in value.split():
        joined = f"{line} {word}" if line else word
        if font.getlength(joined) <= width:
            line = joined
            continue
        if line:
            lines.append(line)
        line = ""
        for char in word:
            if line and font.getlength(line + char) > width:
                lines.append(line)
                line, cut = "", True
            line += char
    return ([*lines, line] if line else lines), cut


class _Canvas:
    """A 720-unit wide drawing surface, painted larger and reduced for clean edges."""
    def __init__(self, palette: Palette, size: tuple[int, int]) -> None:
        self.palette = palette
        self.k = size[0] * _OVERSAMPLE / WIDTH
        self.image = Image.new("RGB", (size[0] * _OVERSAMPLE, size[1] * _OVERSAMPLE), palette.ground)
        self.draw = ImageDraw.Draw(self.image)

    def finish(self) -> Image.Image:
        return self.image.reduce(_OVERSAMPLE)

    def box(self, area: Box, fill: str, outline: str | None = None, *, radius: float = 20, line: float = 3) -> None:
        k = self.k
        self.draw.rounded_rectangle(
            (area.x * k, area.y * k, (area.x + area.w) * k, (area.y + area.h) * k),
            radius=int(min(radius, area.h / 2) * k), fill=fill, outline=outline, width=max(1, int(line * k)))

    def fit(self, value: str, width: float, height: float, size: int, *, bold: bool = True) -> tuple[Font, list[str], float]:
        """The largest font, its lines and line height that fit the given space."""
        for points in range(size, _MIN_SIZE - 1, -2):
            pixels = int(points * self.k)
            font = renderer._caption_font(pixels) if bold else _regular(pixels)
            lines, cut = _wrap(value, font, width * self.k)
            leading = points * 1.2
            # Prefer a smaller size over cutting a word in half.
            if len(lines) * leading <= height and (not cut or points - 2 < _MIN_SIZE):
                return font, lines, leading
        raise ValueError("graphic text does not fit")

    def text(self, value: str, area: Box, size: int, color: str, *, bold: bool = True, middle: bool = False) -> float:
        """Draw the largest size that fits the area; return the height used."""
        if not value.strip():
            return 0
        font, lines, leading = self.fit(value, area.w, area.h, size, bold=bold)
        used = len(lines) * leading
        top = area.y + ((area.h - used) / 2 if middle else 0)
        for index, line in enumerate(lines):
            self.draw.text((area.x * self.k, (top + (index + 0.5) * leading) * self.k), line, font=font, fill=color,
                           anchor="lm" if isinstance(font, ImageFont.FreeTypeFont) else None)
        return used

    def arrow(self, y: float, height: float) -> None:
        k, x, tip = self.k, WIDTH / 2, y + height - 3
        self.draw.line((x * k, (y + 3) * k, x * k, (tip - 8) * k), fill=self.palette.accent, width=int(5 * k))
        self.draw.polygon([((x - 11) * k, (tip - 13) * k), ((x + 11) * k, (tip - 13) * k), (x * k, tip * k)],
                          fill=self.palette.accent)

    def picture(self, area: Box) -> None:
        """A generic picture symbol; it never pretends to show the subject."""
        p, k = self.palette, self.k
        self.box(area, p.ground, p.accent, radius=12, line=4)
        x, y, w, h = area
        self.draw.ellipse(((x + w * .62) * k, (y + h * .18) * k, (x + w * .62 + h * .2) * k, (y + h * .38) * k), fill=p.mark)
        base = y + h * .84
        for start, peak, end, top in ((.12, .36, .62, .36), (.44, .66, .88, .54)):
            self.draw.polygon([((x + w * start) * k, base * k), ((x + w * peak) * k, (y + h * top) * k), ((x + w * end) * k, base * k)], fill=p.accent)


def _header(c: _Canvas, graphic: dict[str, Any]) -> float:
    y = 122 + c.text(graphic["title"], Box(LEFT, 122, SPAN, 104), 84, c.palette.ink)
    if graphic["subtitle"].strip():
        y += c.text(graphic["subtitle"], Box(LEFT, y, SPAN, 48), 38, c.palette.accent)
    return y + 22


def _entry(c: _Canvas, item: dict[str, str], area: Box, marked: bool, *, name: int = 44, detail: int = 34) -> None:
    p = c.palette
    c.box(area, p.card, p.mark if marked else p.line, line=5 if marked else 3)
    inner = Box(area.x + 24, area.y + 8, area.w - 48, area.h - 16)
    color = p.mark if marked else p.ink
    if not item["text"].strip():
        c.text(item["name"], inner, name, color, middle=True)
        return
    # The name and its text are centred in the box as one pair.
    head, body = inner.h * .46, inner.h * .54
    _, names, high = c.fit(item["name"], inner.w, head, name)
    _, details, low = c.fit(item["text"], inner.w, body, detail, bold=False)
    top = inner.y + (inner.h - len(names) * high - len(details) * low) / 2
    c.text(item["name"], Box(inner.x, top, inner.w, head), name, color)
    c.text(item["text"], Box(inner.x, top + len(names) * high, inner.w, body), detail, p.dim, bold=False)


def _grid(c: _Canvas, g: dict[str, Any], top: float) -> None:
    items, gap = g["items"], 16
    columns = 2 if len(items) == 4 else 1
    rows = len(items) // columns
    w = (SPAN - gap * (columns - 1)) / columns
    h = min((SAFE_BOTTOM - top - gap * (rows - 1)) / rows, 200)
    for i, item in enumerate(items):
        area = Box(LEFT + (i % columns) * (w + gap), top + (i // columns) * (h + gap), w, h)
        _entry(c, item, area, g["highlight"] == i + 1, name=60, detail=32)


def _steps(c: _Canvas, g: dict[str, Any], top: float) -> None:
    items, gap = g["items"], 32
    h = min((SAFE_BOTTOM - top - gap * (len(items) - 1)) / len(items), 150)
    for i, item in enumerate(items):
        y = top + i * (h + gap)
        _entry(c, item, Box(LEFT, y, SPAN, h), g["highlight"] == i + 1)
        if i + 1 < len(items):
            c.arrow(y + h, gap)


def _inside(c: _Canvas, g: dict[str, Any], top: float) -> None:
    outer, parts = g["items"][0], g["items"][1:]
    p, gap, head = c.palette, 16, 92  # Parts have no order, so nothing joins them.
    h = min((SAFE_BOTTOM - top - head - 22 - gap * (len(parts) - 1)) / len(parts), 140)
    marked = g["highlight"] == 1
    c.box(Box(LEFT, top, SPAN, head + 22 + h * len(parts) + gap * (len(parts) - 1)), p.ground, p.mark if marked else p.accent, line=5)
    used = c.text(outer["name"], Box(LEFT + 26, top + 12, SPAN - 52, 40), 34, p.mark if marked else p.accent)
    c.text(outer["text"], Box(LEFT + 26, top + 14 + used, SPAN - 52, head - used - 20), 26, p.dim, bold=False)
    for i, item in enumerate(parts):
        y = top + head + i * (h + gap)
        _entry(c, item, Box(LEFT + 26, y, SPAN - 52, h), g["highlight"] == i + 2)


def _ask(c: _Canvas, g: dict[str, Any], top: float) -> None:
    p, gap = c.palette, 34
    photo = g["layout"] == "ask-photo"
    room = SAFE_BOTTOM - top - 2 * gap
    heights: tuple[float, ...] = (room * .42, room * .27, room * .31) if photo else (room / 3,) * 3
    y: float = top
    for i, (item, h) in enumerate(zip(g["items"], heights, strict=True)):
        answer = i == 2
        marked = g["highlight"] == i + 1
        c.box(Box(LEFT, y, SPAN, h), p.accent if answer else p.card, p.mark if marked else None if answer else p.line, line=5 if marked else 3)
        x: float = LEFT + 26
        if photo and i == 0:
            side = h - 32
            c.picture(Box(LEFT + 16, y + 16, side * 1.25, side))
            x = LEFT + 16 + side * 1.25 + 22
        w = RIGHT - 22 - x
        used = c.text(item["name"], Box(x, y + 10, w, (h - 20) * .36), 28, p.on_accent if answer else p.dim, bold=False)
        c.text(item["text"], Box(x, y + 10 + used, w, h - 20 - used), 46, p.on_accent if answer else p.ink, middle=True)
        y += h
        if i < 2:
            c.arrow(y, gap)
            y += gap


def _versus(c: _Canvas, g: dict[str, Any], top: float) -> None:
    p, gap, badge = c.palette, 20, 88
    h = (SAFE_BOTTOM - top - gap) / 2
    # Two equally strong colors: an opening question never hints at the winner.
    for i, (item, fill) in enumerate(zip(g["items"], (p.accent, p.mark), strict=True)):
        y = top + i * (h + gap)
        c.box(Box(LEFT, y, SPAN, h), fill, radius=28)
        # The badge covers the inner edge of both panels, so words keep clear of it.
        clear = badge / 2
        area = Box(LEFT + 36, y + (clear if i else 16), SPAN - 72, h - clear - 16)
        _pair(c, item["name"], item["text"], area, (104, 38), p.on_accent, bold=False)
    side = Box(WIDTH / 2 - badge / 2, top + h + gap / 2 - badge / 2, badge, badge)
    c.box(side, p.ground, radius=badge / 2)
    font, _, _ = c.fit("vs", 56, 48, 40)
    c.draw.text((WIDTH / 2 * c.k, (side.y + badge / 2) * c.k), "vs", font=font, fill=p.ink,
                anchor="mm" if isinstance(font, ImageFont.FreeTypeFont) else None)


def _pair(c: _Canvas, head: str, body: str, area: Box, sizes: tuple[int, int], color: str, *, bold: bool = True) -> None:
    """A large line and a smaller one, centred in the area as one block."""
    gap = 18 if body.strip() else 0
    room = area.h * .6 if gap else area.h
    _, lines, leading = c.fit(head, area.w, room, sizes[0])
    high = len(lines) * leading
    low: float = 0
    if gap:
        _, details, small = c.fit(body, area.w, area.h - high - gap, sizes[1], bold=bold)
        low = len(details) * small
    y = area.y + (area.h - high - gap - low) / 2
    c.text(head, Box(area.x, y, area.w, room), sizes[0], color)
    c.text(body, Box(area.x, y + high + gap, area.w, area.h - high - gap), sizes[1], color, bold=bold)


def _card(c: _Canvas, title: str, subtitle: str, bottom: float) -> None:
    c.box(Box(LEFT, 122, SPAN, bottom - 122), c.palette.accent, radius=28)
    _pair(c, title, subtitle, Box(LEFT + 40, 154, SPAN - 80, bottom - 186), (112, 44), c.palette.on_accent)


def paint(graphic: dict[str, Any], style: str, *, beat: int | None = None,
          size: tuple[int, int] = (WIDTH, HEIGHT), bottom: float = SAFE_BOTTOM) -> Image.Image:
    """Draw one graphic; `beat` marks the scene's place in the five-part strip."""
    p = PALETTES["Simple" if style == "Simple" else "Color"]
    c = _Canvas(p, size)
    if beat is not None:
        for i in range(SCENES):
            c.box(Box(LEFT + i * 127, 52, 116, 6), p.accent if i <= beat else p.line, radius=3)
    # Every original graphic is visibly labeled so it is never taken for footage.
    c.text("Illustration", Box(LEFT, 72, SPAN, 32), 24, p.dim, bold=False)
    layout = graphic["layout"]
    if layout == "card":
        _card(c, graphic["title"], graphic["subtitle"], bottom)
    else:
        top = _header(c, graphic)
        {"grid": _grid, "steps": _steps, "inside": _inside, "ask": _ask, "ask-photo": _ask, "versus": _versus}[layout](c, graphic, top)
    image = c.finish()
    image.info.update(label="Illustration", template=f"{style.lower()}-{layout}-v1")
    return image
