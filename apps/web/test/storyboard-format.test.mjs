import test from "node:test";
import assert from "node:assert/strict";
import {
  encodeStoryboard,
  decodeStoryboard,
  STORYBOARD_PREFIX,
  STORYBOARD_MAX_CODE_POINTS,
  STORYBOARD_SCENE_NAMES,
  newStoryboard,
} from "../app/storyboard.ts";

const payload =
  '{"style":"Color","scenes":[{"seconds":4,"line":"How much smaller?","caption":"Smaller?","note":""},{"seconds":6,"line":"Start with 1,000 KB.","caption":"1,000 KB","note":""},{"seconds":6,"line":"Convert to 600 KB.","caption":"600 KB","note":""},{"seconds":7,"line":"That saves 400 KB.","caption":"40% saved","note":"Pause"},{"seconds":7,"line":"Check the image quality.","caption":"Check quality","note":""}]}';
const encodedExample = `${STORYBOARD_PREFIX}${payload}`;

const example = () => ({
  style: "Color",
  scenes: [
    { seconds: 4, line: "How much smaller?", caption: "Smaller?", note: "" },
    { seconds: 6, line: "Start with 1,000 KB.", caption: "1,000 KB", note: "" },
    { seconds: 6, line: "Convert to 600 KB.", caption: "600 KB", note: "" },
    { seconds: 7, line: "That saves 400 KB.", caption: "40% saved", note: "Pause" },
    { seconds: 7, line: "Check the image quality.", caption: "Check quality", note: "" },
  ],
});

function encoded(value) {
  const result = encodeStoryboard(value);
  assert.equal(result.ok, true, `expected ${JSON.stringify(value)} to encode`);
  return result.text;
}

test("AC-1: encoding the example produces the exact prefix and compact JSON", () => {
  const result = encodeStoryboard(example());
  assert.equal(result.ok, true);
  assert.equal(result.text, encodedExample);
});

test("AC-2: decoding the encoded example reproduces the complete input including notes", () => {
  const decoded = decodeStoryboard(encodedExample);
  assert.equal(decoded.kind, "storyboard");
  assert.deepEqual(decoded.storyboard, example());
});

test("AC-3: decoding plain text, a different version or malformed JSON returns the literal-text fallback", () => {
  const cases = [
    "Plain legacy video text",
    `VeyraStoryboard/2\n${payload}`,
    `${STORYBOARD_PREFIX}{not json`,
    '{"style":"Color","scenes":[]}',
  ];
  for (const text of cases) {
    assert.deepEqual(decodeStoryboard(text), { kind: "text", text }, text);
  }
});

test("AC-8: encoding accepts integer seconds at both 1 and 90", () => {
  const board = example();
  board.scenes[0].seconds = 1;
  board.scenes[4].seconds = 90;
  const result = encodeStoryboard(board);
  assert.equal(result.ok, true);
  const decoded = decodeStoryboard(result.text);
  assert.equal(decoded.kind, "storyboard");
  assert.deepEqual(
    decoded.storyboard.scenes.map((scene) => scene.seconds),
    [1, 6, 6, 7, 90],
  );
});

test("AC-13: a round trip preserves leading spaces, newlines, quotes and emoji in notes", () => {
  const board = example();
  const notes = [
    "  leading spaces",
    "first\nsecond\r\nthird",
    'She said "check" and \'compare\'',
    "Pause 🎬✨",
    "trailing  ",
  ];
  board.scenes.forEach((scene, index) => {
    scene.note = notes[index];
  });
  const decoded = decodeStoryboard(encoded(board));
  assert.equal(decoded.kind, "storyboard");
  assert.deepEqual(
    decoded.storyboard.scenes.map((scene) => scene.note),
    notes,
  );
  assert.deepEqual(decoded.storyboard, board);
});

function boundaryBoard() {
  const board = example();
  board.scenes[0].note = "😀";
  const basePoints = Array.from(encoded(board)).length;
  const padding = STORYBOARD_MAX_CODE_POINTS - basePoints;
  assert.ok(padding > 0, "the example leaves room for padding");
  board.scenes[0].note = `😀${"a".repeat(padding)}`;
  return board;
}

test("AC-14: padding a note to exactly 4,000 encoded code points including one emoji succeeds", () => {
  const board = boundaryBoard();
  const result = encodeStoryboard(board);
  assert.equal(result.ok, true);
  assert.equal(
    Array.from(result.text).length,
    STORYBOARD_MAX_CODE_POINTS,
    "the encoded document is exactly 4,000 code points",
  );
  assert.equal(
    result.text.length,
    STORYBOARD_MAX_CODE_POINTS + 1,
    "the emoji counts as one code point, not two UTF-16 units",
  );
  const decoded = decodeStoryboard(result.text);
  assert.equal(decoded.kind, "storyboard");
  assert.deepEqual(decoded.storyboard, board);
});

test("AC-4: a syntactically valid marked document that fails validation returns the literal-text fallback", () => {
  const invalidBoards = [];

  const badStyle = example();
  badStyle.style = "Monochrome";
  invalidBoards.push(badStyle);

  const fourScenes = example();
  fourScenes.scenes = fourScenes.scenes.slice(0, 4);
  invalidBoards.push(fourScenes);

  const blankCaption = example();
  blankCaption.scenes[0].caption = "  ";
  invalidBoards.push(blankCaption);

  const fractionalSeconds = example();
  fractionalSeconds.scenes[2].seconds = 1.5;
  invalidBoards.push(fractionalSeconds);

  const nulLine = example();
  nulLine.scenes[0].line = "How\0much smaller?";
  invalidBoards.push(nulLine);

  const loneSurrogateCaption = example();
  loneSurrogateCaption.scenes[1].caption = "1,000 KB\ud800";
  invalidBoards.push(loneSurrogateCaption);

  for (const board of invalidBoards) {
    const text = `${STORYBOARD_PREFIX}${JSON.stringify(board)}`;
    assert.deepEqual(decodeStoryboard(text), { kind: "text", text });
  }
});

test("AC-5: encoding refuses missing or extra keys at either object level", () => {
  const cases = [];

  for (const key of ["style", "scenes"]) {
    const board = example();
    delete board[key];
    cases.push([`missing top-level ${key}`, board]);
  }
  cases.push(["extra top-level key", { ...example(), extra: true }]);

  for (const key of ["seconds", "line", "caption", "note"]) {
    const board = example();
    delete board.scenes[0][key];
    cases.push([`missing scene ${key}`, board]);
  }

  const extraSceneKey = example();
  extraSceneKey.scenes[4] = { ...extraSceneKey.scenes[4], extra: "no" };
  cases.push(["extra scene key", extraSceneKey]);

  for (const [name, board] of cases) {
    const result = encodeStoryboard(board);
    assert.equal(result.ok, false, name);
    assert.equal(result.reason, "invalid", name);
  }
});

test("AC-6: encoding refuses a non-array or scene counts other than five", () => {
  for (const scenes of ["not an array", { 0: "no" }, null, 5]) {
    const board = { ...example(), scenes };
    const result = encodeStoryboard(board);
    assert.equal(result.ok, false, `scenes ${JSON.stringify(scenes)}`);
    assert.equal(result.reason, "invalid");
  }

  for (const count of [0, 1, 4, 6]) {
    const board = example();
    board.scenes = Array.from(
      { length: count },
      (_, index) => ({ ...example().scenes[index % 5] }),
    );
    const result = encodeStoryboard(board);
    assert.equal(result.ok, false, `${count} scenes`);
    assert.equal(result.reason, "invalid");
  }
});

test("AC-7: encoding refuses any style outside the three listed values", () => {
  const accepted = ["Color", "Simple", "Documentary"];
  for (const style of accepted) {
    const board = { ...example(), style };
    const result = encodeStoryboard(board);
    assert.equal(result.ok, true, style);
    const decoded = decodeStoryboard(result.text);
    assert.equal(decoded.kind, "storyboard");
    assert.equal(decoded.storyboard.style, style);
  }
  for (const style of ["color", "Monochrome", "", "Color ", "COLOR", null, 1]) {
    const board = { ...example(), style };
    const result = encodeStoryboard(board);
    assert.equal(result.ok, false, `style ${JSON.stringify(style)}`);
    assert.equal(result.reason, "invalid");
  }
});

test("AC-9: encoding refuses seconds of 0, 91, 1.5 or string \"5\"", () => {
  for (const seconds of [0, 91, 1.5, "5", -1, Number.NaN, Infinity, null]) {
    const board = example();
    board.scenes[2].seconds = seconds;
    const result = encodeStoryboard(board);
    assert.equal(result.ok, false, `seconds ${String(seconds)}`);
    assert.equal(result.reason, "invalid");
  }
});

test("AC-10: encoding refuses a non-string line, caption or note", () => {
  for (const field of ["line", "caption", "note"]) {
    for (const value of [42, null, false, ["text"], { text: "x" }, undefined]) {
      const board = example();
      board.scenes[1][field] = value;
      const result = encodeStoryboard(board);
      assert.equal(result.ok, false, `${field} ${JSON.stringify(value)}`);
      assert.equal(result.reason, "invalid");
    }
  }
});

test("AC-11: encoding refuses whitespace-only narration or caption", () => {
  for (const value of ["", "   ", "\t\n", "\u00a0"]) {
    for (const field of ["line", "caption"]) {
      const board = example();
      board.scenes[3][field] = value;
      const result = encodeStoryboard(board);
      assert.equal(result.ok, false, `${field} ${JSON.stringify(value)}`);
      assert.equal(result.reason, "invalid");
    }
  }

  const spacedNote = example();
  spacedNote.scenes[0].note = "   ";
  const accepted = encodeStoryboard(spacedNote);
  assert.equal(accepted.ok, true, "whitespace-only notes are allowed");
  const decoded = decodeStoryboard(accepted.text);
  assert.equal(decoded.kind, "storyboard");
  assert.equal(decoded.storyboard.scenes[0].note, "   ");
});

test("AC-12: encoding refuses NUL or lone surrogates in a field even when JSON could escape them", () => {
  const badValues = [
    "\0",
    "a\0b",
    "\ud800",
    "\udc00",
    "a\ud800b",
    "a\udc00b",
  ];
  for (const field of ["line", "caption", "note"]) {
    for (const value of badValues) {
      const board = example();
      board.scenes[0][field] = value;
      const result = encodeStoryboard(board);
      assert.equal(
        result.ok,
        false,
        `${field} ${JSON.stringify(value)}`,
      );
      assert.equal(result.reason, "invalid");
    }
  }

  const paired = example();
  paired.scenes[0].line = "Emoji 😀 line";
  paired.scenes[0].caption = "😀";
  paired.scenes[2].note = "🎬 ✨";
  assert.equal(encodeStoryboard(paired).ok, true, "paired surrogates are valid");
});

test("AC-15: adding one further ASCII character to that boundary fixture fails encoding", () => {
  const board = boundaryBoard();
  board.scenes[0].note += "a";
  const result = encodeStoryboard(board);
  assert.equal(result.ok, false);
  assert.equal(result.reason, "too-long");
});

test("newStoryboard uses example durations, empty strings and the topic style or Color", () => {
  assert.deepEqual(newStoryboard("Simple"), {
    style: "Simple",
    scenes: [
      { seconds: 4, line: "", caption: "", note: "" },
      { seconds: 6, line: "", caption: "", note: "" },
      { seconds: 6, line: "", caption: "", note: "" },
      { seconds: 7, line: "", caption: "", note: "" },
      { seconds: 7, line: "", caption: "", note: "" },
    ],
  });
  assert.equal(newStoryboard().style, "Color");
  assert.equal(newStoryboard(undefined).style, "Color");
  assert.deepEqual(STORYBOARD_SCENE_NAMES, [
    "Hook",
    "Setup",
    "Change",
    "Result",
    "Takeaway",
  ]);
});
