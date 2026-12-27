"""A word is respelled only when the local voice cannot say it differently."""
from __future__ import annotations

import json
import sys
import threading
from itertools import pairwise
from pathlib import Path
from typing import Any

import pytest

from veyra_worker import renderer, studio_alignment, studio_media

SOUNDS = {"cited": "sˈaɪɾᵻd", "sighted": "sˈaɪɾᵻd", "5": "fˈaɪv", "five": "fˈaɪv", "50": "fˈɪfti", "fifty": "fˈɪfti", "for": "fɔːɹ", "four": "fˈɔːɹ", "4": "fˈɔːɹ", "can": "kˈæn", "can't": "kˈænt"}


def words(line: str, confidence: float = 0.99) -> list[dict[str, Any]]:
    return [{"word": word, "start": i * 0.4, "end": i * 0.4 + 0.2, "confidence": confidence} for i, word in enumerate(line.split())]


@pytest.fixture
def voice(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Stands in for the Kokoro environment: known words get their sound, others themselves."""
    asked, executable = tmp_path / "asked.json", tmp_path / "voice"
    executable.write_text(f"#!{sys.executable}\nimport json, sys\nlines = json.load(open(sys.argv[2]))\n"
                          f"json.dump(lines, open({str(asked)!r}, 'w'))\nsounds = {SOUNDS!r}\n"
                          "print(json.dumps([' '.join(sounds.get(w.strip('.,()“”‘’…'+chr(34)).lower(), w) for w in line.split()) for line in lines]))\n",
                          encoding="utf-8")
    executable.chmod(0o700)
    monkeypatch.setenv("VEYRA_KOKORO_DIR", str(tmp_path))
    monkeypatch.setenv("VEYRA_KOKORO_PYTHON", str(executable))
    return asked


def respelled(line: str, heard: str, work: Path, confidence: float = 0.99) -> str:
    result = studio_alignment.same_sound(line, words(heard, confidence), work, threading.Event())
    assert isinstance(result, list)
    return " ".join(w["word"] for w in result)


def test_a_word_that_sounds_the_same_takes_its_script_spelling(voice: Path, tmp_path: Path) -> None:
    line = "In the cited paper, wait for it."
    heard = words("In the sighted paper wait four it.")
    before = json.dumps(heard)
    with pytest.raises(studio_media.MediaError, match="speech"):
        studio_alignment.align_scene(line, heard, 4)
    fixed = studio_alignment.same_sound(line, heard, tmp_path, threading.Event())
    result = studio_alignment.align_scene(line, fixed, 4)
    assert " ".join(cue["text"] for cue in result["cues"]) == line
    assert json.dumps(heard) == before, "the recognized words are not changed in place"
    assert json.loads(voice.read_text())[1:] == ["In the sighted paper, wait for it.", "In the cited paper, wait four it."]


@pytest.mark.parametrize(("line", "heard"), [
    ("You can go.", "You can't go."), ("You can't go.", "You can go."),  # A different sound.
    ("The cited paper.", "The paper."), ("The paper.", "The sighted paper."),  # A missing or added word.
    ("The cited paper.", "The site id paper."),  # Another number of words.
    ("The 漢 paper.", "The 中 paper."),
    # A sign is a spoken word, so a missing, added or different one blocks.
    ("Rates rose 50% today.", "Rates rose 50 today."), ("Rates rose 50% today.", "Rates rose fifty today."),
    ("Rates rose 50 today.", "Rates rose 50% today."), ("Up 3.5% now.", "Up $3.5 now."),
    ("It costs $5 now.", "It costs 5% now."), ("It costs $5 now.", "It costs five now."), ("Pay 5+ now.", "Pay five now."),
])
def test_anything_else_stays_as_heard_and_blocks(voice: Path, tmp_path: Path, line: str, heard: str) -> None:
    assert respelled(line, heard, tmp_path) == heard
    with pytest.raises(studio_media.MediaError):
        studio_alignment.align_scene(line, words(respelled(line, heard, tmp_path)), 4)


@pytest.mark.parametrize("quoted", ["(cited)", "“cited”", "‘cited’", '"cited",', "cited…"])
def test_quotes_and_brackets_around_a_word_do_not_matter(voice: Path, tmp_path: Path, quoted: str) -> None:
    assert respelled(f"The {quoted} paper.", "The sighted, paper.", tmp_path) == f"The {quoted} paper."


def test_a_cancelled_or_missing_voice_reports_the_right_reason(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VEYRA_KOKORO_DIR", str(tmp_path))
    monkeypatch.setenv("VEYRA_KOKORO_PYTHON", str(tmp_path / "missing"))
    assert respelled("The cited paper.", "The sighted paper.", tmp_path) == "The sighted paper."
    cancel = threading.Event()
    cancel.set()
    with pytest.raises(renderer.RenderError):
        studio_alignment.same_sound("The cited paper.", words("The sighted paper."), tmp_path, cancel)


def test_a_number_keeps_its_stricter_confidence(voice: Path, tmp_path: Path) -> None:
    assert respelled("Wait four days.", "Wait 4 days.", tmp_path) == "Wait four days."
    assert respelled("Wait four days.", "Wait 4 days.", tmp_path, 0.4) == "Wait 4 days."


@pytest.mark.parametrize("reply", ["raise SystemExit(1)", "print('no')", "print('[1, 2]')", "print('[\"a\"]')", "print('[\"\", \"\"]')"])
def test_an_unusable_voice_reply_keeps_the_strict_check(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, reply: str) -> None:
    assert respelled("The cited paper.", "The sighted paper.", tmp_path) == "The sighted paper."
    executable = tmp_path / "voice"
    executable.write_text(f"#!{sys.executable}\n{reply}\n")
    executable.chmod(0o700)
    monkeypatch.setenv("VEYRA_KOKORO_DIR", str(tmp_path))
    monkeypatch.setenv("VEYRA_KOKORO_PYTHON", str(executable))
    assert respelled("The cited paper.", "The sighted paper.", tmp_path) == "The sighted paper."


@pytest.mark.parametrize(("line", "heard"), [
    ("Because they're more secure.", "Because they are more secure."), ("Because they are more secure.", "Because they're more secure."),
    ("You can’t guess it.", "You can not guess it."), ("It won't work.", "It will not work."), ("It isn't safe.", "It is not safe."),
    ("It's safe, and we'll see.", "It is safe and we will see."), ("It has been safe.", "It's been safe."), ("I'm sure.", "I am sure."),
    ("You can't go.", "You cannot go."), ("You cannot go.", "You can't go."), ("It's got one.", "It has got one."),
])
def test_a_contraction_and_its_full_form_are_the_same_words(tmp_path: Path, line: str, heard: str) -> None:
    before = words(heard)
    with pytest.raises(studio_media.MediaError, match="speech"):
        studio_alignment.align_scene(line, before, 4)
    fixed = studio_alignment.same_sound(line, before, tmp_path, threading.Event())
    assert " ".join(cue["text"] for cue in studio_alignment.align_scene(line, fixed, 4)["cues"]) == line
    assert before == words(heard), "the recognized words are not changed in place"
    assert isinstance(fixed, list) and all(a["end"] <= b["start"] or a["end"] == b["start"] for a, b in pairwise(fixed))


@pytest.mark.parametrize(("line", "heard"), [
    ("You can't go.", "You can go."), ("You can go.", "You can not go."), ("It isn't safe.", "It is safe."), ("They're safe.", "They were safe."),
    ("The site's safe.", "The site is safe."), ("I'd go.", "I would go."), ("They're not safe.", "They are safe."), ("We'll go.", "We well go."),
    ("It has a problem.", "It's a problem."), ("It's a problem.", "It has a problem."), ("He has a doctor.", "He's a doctor."), ("You cannot go.", "You can go."),
])
def test_a_changed_or_unclear_meaning_still_blocks(tmp_path: Path, line: str, heard: str) -> None:
    with pytest.raises(studio_media.MediaError):
        studio_alignment.align_scene(line, studio_alignment.same_sound(line, words(heard), tmp_path, threading.Event()), 4)


def test_malformed_recognition_is_left_for_the_strict_check(tmp_path: Path) -> None:
    for value in (None, "x", [1], [{"word": 3}]):
        assert studio_alignment.same_sound("A line.", value, tmp_path, threading.Event()) is value
