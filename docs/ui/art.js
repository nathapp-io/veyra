// Local, deterministic cover illustrations. These thumbnails are never evidence.
let artworkId = 0;
function illustration(index) {
  const id = "a" + ++artworkId,
    k = index % 6;
  let seed = 29 + k * 100;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const many = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join("");
  const circle = (x, y, r, c) =>
    `<circle cx="${x}" cy="${y}" r="${r}" fill="${c}"/>`;
  const path = (d, c) => `<path d="${d}" fill="${c}"/>`;
  const box = (x, y, w, h, c) =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${c}"/>`;
  const colors = [
    ["#5537aa", "#ed7f99", "#ffc380"],
    ["#031039", "#16458c", "#45ddd6"],
    ["#0e615b", "#85cc92", "#ffe598"],
    ["#211054", "#764bce", "#fb98cb"],
    ["#e65948", "#ff9c53", "#ffe196"],
    ["#39569f", "#75aeec", "#ffd6d1"],
  ][k];
  let art = "";
  const ridges = (y, h, c, phase = 0) => {
    let noise = 0;
    return path(
      "M0 340 " +
        many(161, (i) => {
          noise = noise * 0.84 + (rand() - 0.5) * 7;
          return (
            "L" +
            i * 4 +
            " " +
            (y +
              h *
                (Math.sin(i / 18 + phase) * 0.65 +
                  Math.sin(i / 9 + phase) * 0.25 +
                  Math.sin(i / 5 + phase) * 0.09) +
              noise)
          );
        }) +
        "V340Z",
      c,
    );
  };
  const tree = (x, y, h, c) =>
    `<g transform="translate(${x} ${y}) scale(${h / 100})">${box(-1, -100, 2, 100, c) + many(10, (j) => path(`M0 ${-102 + j * 8}l${4 + j * 1.5} 24l-${8 + j * 3} 0Z`, c))}</g>`;
  const flock = (x, y) =>
    many(
      6,
      (i) =>
        `<path transform="translate(${x + i * 21} ${y + rand() * 25}) scale(${0.4 + rand() * 0.6})" d="M-12 -5Q-4 -5 0 0Q5 -8 12 -8Q3 -4 0 5Z" fill="#29204e"/>`,
    );
  const stars = many(145, () =>
    circle(rand() * 640, rand() * 228, rand() * 1.45, "#fffa"),
  );
  const clouds = many(23, () => {
    const x = rand() * 640,
      y = rand() * 130 + 45;
    return path(`M${x} ${y}q25 -4 54 -4l50 4Z`, "#fff4ce38");
  });
  if (k === 0) {
    art =
      stars +
      circle(414, 119, 71, "#ffd59233") +
      circle(414, 119, 57, "#ffde9b") +
      clouds +
      ridges(179, 46, "#c25a8d", 1) +
      ridges(205, 54, "#814190", 4) +
      ridges(230, 44, "#452679", 3) +
      flock(185, 76);
    art += path("M0 155Q105 200 187 259Q315 320 640 210V340H0Z", "#271c57");
    art += many(100, (i) => {
      const x = rand() * 640;
      return tree(
        x,
        290 - Math.pow(Math.abs(x - 330) / 330, 2) * 94,
        rand() * 55 + 9,
        "#271c57",
      );
    });
    art += many(50, (i) =>
      tree(i * 14, 335, 36 + (rand() * 130 * Math.abs(i - 24)) / 24, "#131537"),
    );
  }
  if (k === 1) {
    art =
      stars +
      circle(454, 89, 45, "#8ce4ff25") +
      circle(454, 89, 32, "#e6fff7") +
      ridges(198, 29, "#18345f", 2) +
      box(0, 192, 640, 148, "#0b3764");
    art += many(125, () =>
      box(
        455 + (rand() - 0.5) * 100,
        192 + rand() * 110,
        rand() * 35,
        1,
        "#82effa77",
      ),
    );
    for (let i = 0; i < 4; i++) {
      art +=
        `<g transform="translate(${i * 45 - 80} ${i * 36 - 12})">` +
        path(
          "M-100 204Q40 260 193 133Q295 52 360 139Q254 102 287 179Q312 238 700 188V350H-100Z",
          ["#1881a4", "#13adbf", "#116093", "#102a5c"][i],
        );
      art += path(
        "M-100 204Q40 260 193 133Q295 52 360 139Q293 76 194 148Q70 252 -100 204",
        "#74fff5",
      );
      art +=
        many(130, () => {
          const x = rand() * 360;
          return circle(
            x,
            179 + Math.cos(x / 90) * 74 + rand() * 23 - 16,
            rand() * 2.2,
            "#73fff4aa",
          );
        }) + "</g>";
    }
  }
  if (k === 2) {
    art =
      circle(299, 108, 78, "#fff0ad") +
      clouds +
      ridges(183, 40, "#80b780", 4) +
      ridges(211, 40, "#388774", 2);
    for (let n = 0; n < 3; n++)
      art += many(34, () => {
        const x = rand() * 640;
        return tree(
          x,
          269 + 45 * n,
          42 + Math.abs(290 - x) * (0.28 + n * 0.16) + rand() * 63,
          ["#256a60", "#124b4b", "#083238"][n],
        );
      });
    art +=
      path("M0 247Q260 307 640 235V340H0Z", "#123b3c") +
      path(
        "M305 261Q230 275 326 283Q371 291 246 330H447Q471 288 333 277Q269 271 305 261",
        "#a8db9c",
      ) +
      flock(214, 72);
    art += tree(45, 336, 345, "#092c32") + tree(613, 331, 311, "#092c32");
  }
  if (k === 3) {
    art =
      stars +
      circle(300, 154, 111, "#ef96dc") +
      circle(289, 175, 102, "#c871cf") +
      circle(259, 212, 117, "#9a5cca") +
      circle(240, 240, 112, "#7643b1");
    art +=
      '<g transform="rotate(-18 300 154)"><ellipse cx="300" cy="154" rx="260" ry="29" stroke="#ffd2cd" stroke-width="10" fill="none"/><ellipse cx="300" cy="154" rx="229" ry="23" stroke="#fff9" stroke-width="2" fill="none"/></g>' +
      path("M189 154A111 111 0 0 1 404 115L193 182Z", "#e68edb") +
      circle(102, 63, 18, "#d7cbff") +
      circle(531, 217, 25, "#8c6bde") +
      ridges(286, 56, "#452683", 3) +
      ridges(318, 53, "#201743", 3);
  }
  if (k === 4) {
    art = circle(225, 144, 93, "#fff1ad") + clouds + flock(293, 60);
    for (let n = 0; n < 3; n++)
      art += many(24, (i) => {
        const x = i * 30 - 20,
          y = rand() * 83 + 107 + n * 51 - Math.abs(x - 220) * 0.12;
        const c = ["#dc6044", "#9c3745", "#47223c"][n];
        return (
          box(x, y, 37, 330, c) +
          box(x + 9, y - 12, 13, 18, c) +
          box(x + 16, y - 24, 1, 20, c) +
          many(24, (j) =>
            rand() > 0.62
              ? box(
                  x + 4 + (j % 4) * 7,
                  y + 7 + Math.floor(j / 4) * 12,
                  3,
                  6,
                  "#ffa663",
                )
              : "",
          )
        );
      });
    art += path(
      "M0 245Q120 269 255 232T640 202V214Q452 192 255 244T0 257Z",
      "#29182e",
    );
    art += many(6, (i) => box(i * 119, 172, 4, 155, "#29182e"));
  }
  if (k === 5) {
    art =
      clouds +
      circle(210, 103, 54, "#ffedde") +
      flock(105, 47) +
      ridges(188, 52, "#6b73bb", 4) +
      box(0, 208, 640, 140, "#3959a1") +
      many(175, () =>
        box(rand() * 640, 210 + rand() * 90, rand() * 58, 1.5, "#9ddaff80"),
      );
    art +=
      path(
        "M254 330L271 290 321 267 369 193 440 197 490 221 640 242V340Z",
        "#293763",
      ) +
      path("M377 207L391 81H417L430 207Z", "#fbe7d3") +
      path("M385 124H421L425 158H382Z", "#e65755") +
      box(384, 78, 40, 9, "#293763") +
      box(390, 54, 28, 24, "#ffe8a2") +
      path("M380 54L404 33 428 54Z", "#a34450") +
      tree(554, 263, 131, "#1c2846") +
      tree(595, 266, 179, "#1c2846") +
      ridges(297, 42, "#172343", 2);
  }
  return `<svg viewBox="0 0 640 320" aria-hidden="true" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="${id}" x2="0" y2="1">${colors.map((color, i) => `<stop offset="${i * 0.4}" stop-color="${color}"/>`).join("")}</linearGradient><filter id="g${id}"><feTurbulence baseFrequency=".6" numOctaves="3" stitchTiles="stitch"/></filter></defs>${box(0, 0, 640, 320, "url(#" + id + ")")}${art}<rect width="100%" height="100%" filter="url(#g${id})" opacity=".18" style="mix-blend-mode:overlay"/></svg>`;
}
