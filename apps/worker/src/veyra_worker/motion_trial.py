"""Build an offline, paired ComfyUI trial. Never opens a network connection."""

import argparse
import csv
import hashlib
import json
import secrets
import uuid
from pathlib import Path

from PIL import Image, ImageDraw

from . import motion_graph as graph

DIRECTIONS = {
    "Socket": (
        "A cinematic close-up of the connected blue cable. The camera moves closer.",
        "One continuous close-up. The camera slowly pushes straight forward. The blue plug stays fully seated in the same socket. Cable curve, port edges, light levels and focus stay constant.",
    ),
    "Bottle": (
        "A studio product shot of the bottle with a gentle side move.",
        "One continuous shot. The camera slides slightly right at a steady speed. The matte bottle stands still. Its cap, silhouette and position on the plinth stay fixed. Soft light stays constant.",
    ),
    "Herb": (
        "A calm close-up of the plant moving in a breeze.",
        "Locked camera. A light breeze moves only the tips of the upper leaves. The stem, lower leaves, pot rim and background stay in place. Light and focus stay constant.",
    ),
}


def fixture(name: str) -> Image.Image:
    """Synthetic test cards with fixed silhouettes. No external assets."""
    image = Image.new("RGB", (480, 832), "#e4e6dd")
    draw = ImageDraw.Draw(image)
    if name == "Socket":
        draw.rounded_rectangle((51, 160, 429, 518), 28, "#b0b8be")
        draw.rounded_rectangle((46, 152, 424, 510), 28, "#fafafa")
        for x in (84, 388):
            draw.ellipse((x - 9, 321, x + 9, 339), "#aab6b7")
            draw.line((x - 6, 330, x + 6, 330), "#425668", 2)
        draw.rectangle((144, 241, 328, 411), "#344458")
        draw.rectangle((155, 253, 317, 400), "#172330")
        draw.line(
            [(236, 365), (236, 582), (300, 705), (355, 842)],
            "#124d95",
            38,
            joint="curve",
        )
        draw.rounded_rectangle((172, 272, 300, 392), 7, "#91c7e8")
        draw.rounded_rectangle((187, 307, 285, 430), 10, "#185eaa")
        for y in range(356, 425, 14):
            draw.rounded_rectangle((183, y, 289, y + 6), 3, "#499ad8")
        return image
    draw.rectangle((0, 570, 480, 832), "#b8b4a6")
    draw.ellipse((74, 603, 435, 704), "#969487")
    if name == "Bottle":
        draw.rectangle((64, 580, 416, 700), "#f1e8d6")
        draw.ellipse((64, 525, 416, 638), "#fff5ec")
        draw.rounded_rectangle((156, 258, 324, 584), 43, "#2a6a69")
        draw.rectangle((199, 175, 281, 296), "#2a6a69")
        draw.rounded_rectangle((192, 140, 288, 223), 8, "#272f38")
        draw.rounded_rectangle((178, 311, 191, 545), 6, "#488481")
        return image
    if name != "Herb":
        raise ValueError(name)
    draw.line((240, 510, 240, 198), "#295538", 9)
    for i in range(6):
        x = 139 if i % 2 else 341
        y = 234 + i * 42
        draw.line((240, y + 28, x, y - 15), "#295538", 5)
        draw.ellipse(
            (x - 65, y - 58, x + 65, y + 12), "#528340" if i % 2 else "#326441"
        )
        draw.line((x - 44, y - 23, x + 44, y - 23), "#9bbe77", 2)
    draw.ellipse((209, 109, 271, 217), "#699344")
    draw.polygon([(132, 485), (348, 485), (321, 651), (159, 651)], "#a95037")
    draw.rounded_rectangle((116, 460, 364, 511), 10, "#cc7252")
    return image


def prepare(folder: Path) -> None:
    if (graph.WORKFLOW, graph.WIDTH, graph.HEIGHT, graph.FRAMES, graph.FPS) != (
        "wan22-i2v-v1",
        480,
        832,
        49,
        24,
    ):
        raise ValueError("This comparison requires the original v1 preset")
    folder.mkdir(mode=0o700, parents=True, exist_ok=False)
    rows: list[list[object]] = []
    cards: list[str] = []
    for name, prompts in DIRECTIONS.items():
        original = folder / f"{name}.png"
        fixture(name).save(original)
        png = original.read_bytes()
        digest = hashlib.sha256(png).hexdigest()
        rows.append(
            [
                len(rows) + 1,
                name,
                "still",
                "",
                "",
                "Original still",
                digest,
                original.name,
                "",
                "",
            ]
        )
        for seed, order in [(4201, (0, 1)), (4202, (1, 0))]:
            pair = []
            for index in order:
                job = str(uuid.uuid4())
                blind = uuid.uuid4().hex
                direction = prompts[index]
                prompt = graph.prompt_graph(job, direction, seed)
                (folder / graph.image_name(job)).write_bytes(png)
                (folder / f"{job}.json").write_text(json.dumps(prompt, indent=2))
                rows.append(
                    [
                        len(rows) + 1,
                        name,
                        "AB"[index],
                        seed,
                        graph.WORKFLOW,
                        direction,
                        digest,
                        graph.image_name(job),
                        job,
                        blind,
                    ]
                )
                pair.append(
                    f'<figure><video muted controls loop playsinline src="{blind}.mp4" onerror="this.replaceWith(document.createTextNode(\'Awaiting render\'))"></video><figcaption>Take {blind[:8]}</figcaption></figure>'
                )
            secrets.SystemRandom().shuffle(pair)
            cards.append(
                f'<h2>{name} · Pair {seed - 4200}</h2><section><figure><img alt="{name} control" src="{original.name}"><figcaption>Original still</figcaption></figure>{"".join(pair)}</section>'
            )
    with (folder / "key.csv").open("x", newline="") as file:
        writer = csv.writer(file)
        writer.writerow(
            [
                "order",
                "fixture",
                "recipe",
                "seed",
                "workflow",
                "direction",
                "input_digest",
                "input_file",
                "job_id",
                "blind_id",
            ]
        )
        writer.writerows(rows)
    with (folder / "scores.csv").open("x", newline="") as file:
        writer = csv.writer(file)
        writer.writerow(
            [
                "take",
                "hard_failure",
                "first_bad_frame",
                "reason",
                "identity",
                "plausibility",
                "stability",
                "motion",
                "usefulness",
                "beats_still",
                "selected_seconds",
                "notes",
            ]
        )
        for take in sorted(str(row[-1])[:8] for row in rows if row[-1]):
            writer.writerow([take] + [""] * 11)
    (folder / "review.html").write_text(
        """<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Veyra · Motion review</title>
<style>body{font:16px system-ui;margin:4vw auto;width:min(92vw,960px);background:#101126;color:white}
section{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(200px,100%),1fr));gap:16px}
figure{margin:0;border-radius:12px;padding:12px;background:#1b1c37}img,video{width:100%;border-radius:8px}figcaption{color:#c7bbff;margin-top:8px}</style>
<h1>Motion review</h1><p>Check connections, shape, light and camera movement. Reject invented changes. Record each take in scores.csv before opening the key.</p>"""
        + "".join(cards)
        + "</html>"
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    prepare(parser.parse_args().folder)
