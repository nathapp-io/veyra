"""Every layout stays readable, labeled and clear of the burned-in captions."""
from __future__ import annotations

import io
from typing import Any

import pytest
from PIL import Image, ImageChops, ImageColor, ImageFont
from test_studio_media import claim

from veyra_worker import renderer, studio_graphics, studio_media

COUNTS = [(layout, n) for layout, (low, high) in studio_graphics.LAYOUTS.items() for n in range(low, high + 1)]


def graphic(layout: str = "steps", count: int = 2, word: str = "Aster") -> dict[str, Any]:
    def fill(key: str) -> str:
        return (word * 60)[:studio_graphics.LIMITS[key]] if word in ("W", "漢") else word
    return {"layout": layout, "title": fill("title"), "subtitle": fill("subtitle"),
            "items": [{"name": fill("name"), "text": fill("text")} for _ in range(count)],
            "highlight": count or None}


def drawn_box(image: Image.Image) -> tuple[int, int, int, int]:
    ground = Image.new("RGB", image.size, image.getpixel((2, 2)))
    box = ImageChops.difference(image, ground).getbbox()
    assert box is not None
    return box


@pytest.mark.parametrize("word", ["Aster", "W", "漢"])
@pytest.mark.parametrize(("layout", "count"), COUNTS)
def test_layout_never_leaves_the_caption_safe_area(layout: str, count: int, word: str) -> None:
    for style in ("Simple", "Color"):
        image = studio_graphics.paint(studio_graphics.validate(graphic(layout, count, word)), style, beat=4)
        left, top, right, bottom = drawn_box(image)
        assert image.size == (720, 1280)
        assert left >= studio_graphics.LEFT - 2 and right <= studio_graphics.RIGHT + 2
        assert top >= 50 and bottom <= studio_graphics.SAFE_BOTTOM + 2
        assert image.info == {"label": "Illustration", "template": f"{style.lower()}-{layout}-v1"}


def test_layouts_fit_with_the_built_in_font(monkeypatch: pytest.MonkeyPatch) -> None:
    built_in = ImageFont.load_default
    monkeypatch.setattr(renderer, "_caption_font", lambda size: built_in(size=size))
    monkeypatch.setattr(studio_graphics, "_regular", lambda size: built_in(size=size))
    for layout, count in COUNTS:
        assert drawn_box(studio_graphics.paint(graphic(layout, count, "W"), "Color"))[3] <= studio_graphics.SAFE_BOTTOM + 2


def test_only_steps_and_questions_are_joined_by_arrows(monkeypatch: pytest.MonkeyPatch) -> None:
    arrows: list[float] = []
    monkeypatch.setattr(studio_graphics._Canvas, "arrow", lambda self, y, height: arrows.append(y))
    joined = {}
    for layout, count in (("card", 0), ("grid", 3), ("steps", 3), ("inside", 4), ("ask", 3), ("ask-photo", 3), ("versus", 2)):
        arrows.clear()
        studio_graphics.paint(graphic(layout, count), "Color")
        joined[layout] = len(arrows)
    assert joined == {"card": 0, "grid": 0, "steps": 2, "inside": 0, "ask": 2, "ask-photo": 2, "versus": 0}


def test_an_opening_comparison_gives_both_names_equal_room() -> None:
    for style in ("Simple", "Color"):
        p, image = studio_graphics.PALETTES[style], studio_graphics.paint(graphic("versus", 2), style, beat=0)
        amounts = [sum(count for count, color in image.getcolors(1 << 20) or [] if color == ImageColor.getrgb(name))
                   for name in (p.accent, p.mark)]
        assert min(amounts) > 100_000 and abs(amounts[0] - amounts[1]) < max(amounts) * .05


def test_the_tallest_caption_stays_below_every_graphic(tmp_path: Any) -> None:
    tops: list[int] = []
    for words in range(1, 90):
        try:
            tops.append(renderer._write_caption("Simple", " ".join(["caption"] * words), str(tmp_path / "c.png"), renderer._Budget(10**8)).y)
        except renderer.RenderError:  # Longer captions are refused, never drawn higher.
            break
    assert len(tops) > 20 and min(tops) > studio_graphics.SAFE_BOTTOM


@pytest.mark.parametrize("change", [
    {"layout": "photo"}, {"layout": ["card"]}, {"items": []}, {"items": [{"name": "A", "text": "B"}] * 5}, {"items": "ab"},
    {"items": [{"name": "A"}, {"name": "B", "text": ""}]}, {"title": ""}, {"title": "x" * 41}, {"title": "a\nb"}, {"title": "\ud800"},
    {"subtitle": 3}, {"highlight": 0}, {"highlight": 3}, {"highlight": True}, {"path": "/etc/passwd"},
])
def test_rejects_a_graphic_outside_the_contract(change: dict[str, Any]) -> None:
    payload = claim()["payload"] | {"graphic": graphic() | change}
    with pytest.raises(studio_media.MediaError) as failure:
        studio_media.illustration(payload)
    assert failure.value.code == "media"


def test_a_graphic_changes_the_picture_and_marks_its_scene() -> None:
    payload = claim()["payload"]
    plain = studio_media.illustration(payload)
    first = studio_media.illustration(payload | {"graphic": graphic()}, 0)
    last = studio_media.illustration(payload | {"graphic": graphic()}, 4)
    assert plain.info["template"] == "simple-card-v1" and first.info["template"] == "simple-steps-v1"
    assert first.tobytes() != plain.tobytes() and first.tobytes() != last.tobytes()
    # Only the five-part strip differs between scenes that share a graphic.
    assert first.crop((0, 70, 720, 1280)).tobytes() == last.crop((0, 70, 720, 1280)).tobytes()


def test_footage_and_documentary_never_carry_a_graphic() -> None:
    for change in ({"style": "Documentary"}, {"asset": {"inputId": "x"}}):
        with pytest.raises(studio_media.MediaError):
            studio_media._scene(claim()["payload"] | {"graphic": graphic()} | change)


def test_plain_card_drops_cue_times_and_shortens_a_long_caption() -> None:
    card = studio_graphics.fallback("[0.00] One clear\n[1.50] result")
    assert card["title"] == "One clear result"
    assert studio_graphics.fallback("漢" * 91)["title"] == "漢" * 89 + "…"
    assert len(studio_graphics.fallback("long words " * 100)["title"]) <= 90
    studio_graphics.paint(studio_graphics.fallback("W" * 2000), "Simple")


@pytest.mark.parametrize(("title", "subtitle"), [("W" * 160, "W" * 240), ("Synthetic methods", ""), ("word " * 32, "word " * 48)])
def test_cover_fits_the_longest_accepted_text(title: str, subtitle: str) -> None:
    for style in ("Simple", "Color", "Documentary"):
        with Image.open(io.BytesIO(studio_media.cover({"title": title, "subtitle": subtitle, "style": style}))) as image:
            assert image.size == (1080, 1920)
