// Browser scenarios for US-003: editable scene seconds, cumulative timing and
// the full narration ending in Takeaway. Each scenario drives the built studio
// on a free loopback port with /api/topics requests answered by the shared
// fixture, using the saved File Format example as a complete draft.
import test from "node:test";
import assert from "node:assert/strict";
import {
  studio,
  video,
  choice,
  revisionEntry,
  revisionView,
} from "./outputs-browser.mjs";
import { STORYBOARD_PREFIX } from "../app/storyboard.ts";

const payload =
  '{"style":"Color","scenes":[{"seconds":4,"line":"How much smaller?","caption":"Smaller?","note":""},{"seconds":6,"line":"Start with 1,000 KB.","caption":"1,000 KB","note":""},{"seconds":6,"line":"Convert to 600 KB.","caption":"600 KB","note":""},{"seconds":7,"line":"That saves 400 KB.","caption":"40% saved","note":"Pause"},{"seconds":7,"line":"Check the image quality.","caption":"Check quality","note":""}]}';
const encodedExample = `${STORYBOARD_PREFIX}${payload}`;

const SCENE_NAMES = ["Hook", "Setup", "Change", "Result", "Takeaway"];
const EXAMPLE_SECONDS = ["4", "6", "6", "7", "7"];
const EXAMPLE_LINES = JSON.parse(payload).scenes.map((scene) => scene.line);

const revisionsPath = (topicId, kind) =>
  `/api/topics/${topicId}/outputs/${kind}/revisions`;

const waitForResponse = (page, topicId, kind, method = "GET") =>
  page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === revisionsPath(topicId, kind) &&
      response.request().method() === method
    );
  });

/** Open Outputs on one Video topic and wait for its first confirmed view. */
async function openVideoOutputs(t, options, topicId) {
  const harness = await studio(t, options);
  harness.page.setDefaultTimeout(10000);
  await harness.waitForCollection((options.active ?? []).map((topic) => topic.id));
  const loaded = waitForResponse(harness.page, topicId, "Video");
  await harness.openOutputs(topicId);
  await loaded;
  await harness.page.waitForFunction(() => {
    const root = document.querySelector('[data-role="outputs"]');
    return root !== null && !root.textContent?.includes("Loading revisions…");
  });
  return harness;
}

/** A Video topic whose saved head is the complete File Format example. */
async function openExample(t) {
  const topic = video(1, "Storyboard timing topic", "Color");
  const views = {
    [`${topic.id}:Video`]: revisionView(topic.id, "Video", {
      history: [
        revisionEntry({
          topicId: topic.id,
          kind: "Video",
          version: 1,
          briefVersion: 1,
          text: encodedExample,
          revision: 301,
        }),
      ],
      choices: [choice(1)],
    }),
  };
  const h = await openVideoOutputs(t, { active: [topic], views }, topic.id);
  await editor(h).waitFor();
  return h;
}

const draft = (h) => h.outputs().locator('[data-role="outputs-draft"]');
const editor = (h) => h.outputs().locator('[data-role="storyboard-editor"]');
const seconds = (h) => h.outputs().locator('[data-role="scene-seconds"]');
const line = (h) => h.outputs().locator('[data-role="scene-line"]');
const caption = (h) => h.outputs().locator('[data-role="scene-caption"]');
const note = (h) => h.outputs().locator('[data-role="scene-note"]');
const total = (h) => h.outputs().locator('[data-role="storyboard-total"]');
const beats = (h) => h.outputs().locator('[data-role="timing-beat"]');
const startOf = (h, name) =>
  h
    .outputs()
    .locator(
      `[data-role="timing-beat"][data-beat="${name}"] [data-part="timing-start"]`,
    );
const narration = (h) => h.outputs().locator('[data-role="narration-line"]');
const issue = (h, beat, field) =>
  h
    .outputs()
    .locator(
      `[data-role="storyboard-issue"][data-beat="${beat}"][data-field="${field}"]`,
    );

async function selectScene(h, name) {
  await h.outputs().getByRole("button", { name, exact: true }).click();
  await h
    .outputs()
    .locator(`[data-role="storyboard-scene"][data-scene="${name}"]`)
    .waitFor();
}

/** Wait until a re-render has committed the value a control was given. */
async function settled(h, role, value) {
  await h.page.waitForFunction(
    ([selector, expected]) =>
      document.querySelector(selector)?.value === expected,
    [`[data-role="${role}"]`, value],
  );
}

/** Wait until a timing beat advertises the start the test expects. */
async function startSettled(h, beat, start) {
  await h.page.waitForFunction(
    ([name, expected]) =>
      document.querySelector(`[data-role="timing-beat"][data-beat="${name}"]`)
        ?.dataset.start === expected,
    [beat, start],
  );
}

// --- AC-1: a new board's example durations --------------------------------

test("AC-1: a new board shows durations 4, 6, 6, 7 and 7 seconds in order", async (t) => {
  const topic = video(1, "New board timing topic", "Color");
  const views = {
    [`${topic.id}:Video`]: revisionView(topic.id, "Video", {
      choices: [choice(1)],
    }),
  };
  const h = await openVideoOutputs(t, { active: [topic], views }, topic.id);
  await draft(h).waitFor();
  await h
    .outputs()
    .getByRole("button", { name: "Start storyboard", exact: true })
    .click();
  await editor(h).waitFor();

  const shown = [];
  for (const name of SCENE_NAMES) {
    await selectScene(h, name);
    await seconds(h).waitFor();
    assert.equal(
      await seconds(h).isDisabled(),
      false,
      `${name} seconds are editable`,
    );
    shown.push(await seconds(h).inputValue());
  }
  assert.deepEqual(
    shown,
    EXAMPLE_SECONDS,
    "the five beats show their durations in order",
  );
  assert.deepEqual(
    await beats(h).evaluateAll((els) =>
      els.map((el) => `${el.dataset.beat}:${el.dataset.seconds}`),
    ),
    ["Hook:4", "Setup:6", "Change:6", "Result:7", "Takeaway:7"],
    "the timing list repeats the five durations in beat order",
  );
});

// --- AC-2: the example's cumulative starts --------------------------------

test("AC-2: the example shows scene starts at 0, 4, 10, 16 and 23 seconds", async (t) => {
  const h = await openExample(t);
  const starts = h
    .outputs()
    .locator('[data-role="timing-beat"] [data-part="timing-start"]');
  await starts.first().waitFor();
  assert.deepEqual(
    await starts.allTextContents(),
    ["Starts at 0s", "Starts at 4s", "Starts at 10s", "Starts at 16s", "Starts at 23s"],
    "each start is the sum of the preceding durations",
  );
  assert.deepEqual(
    await beats(h).evaluateAll((els) =>
      els.map((el) => `${el.dataset.beat}:${el.dataset.start}`),
    ),
    ["Hook:0", "Setup:4", "Change:10", "Result:16", "Takeaway:23"],
  );
});

// --- AC-3: a longer Setup moves Takeaway --------------------------------

test("AC-3: changing Setup to 8 seconds moves Takeaway to 25 seconds", async (t) => {
  const h = await openExample(t);
  await selectScene(h, "Setup");
  await seconds(h).fill("8");
  await settled(h, "scene-seconds", "8");
  await startSettled(h, "Takeaway", "25");
  assert.equal((await startOf(h, "Takeaway").textContent()).trim(), "Starts at 25s");
  assert.equal(
    (await startOf(h, "Change").textContent()).trim(),
    "Starts at 12s",
    "the beat after the change also moves",
  );
  assert.equal(
    (await startOf(h, "Result").textContent()).trim(),
    "Starts at 18s",
  );
});

// --- AC-4: the same change updates the total ----------------------------

test("AC-4: changing Setup to 8 seconds updates total duration to 32 seconds", async (t) => {
  const h = await openExample(t);
  assert.equal(
    (await total(h).textContent()).trim(),
    "Total duration: 30 seconds",
    "the example runs for 30 seconds",
  );
  await selectScene(h, "Setup");
  await seconds(h).fill("8");
  await settled(h, "scene-seconds", "8");
  await h.page.waitForFunction(
    () =>
      document.querySelector('[data-role="storyboard-total"]')?.dataset
        .seconds === "32",
  );
  assert.equal(
    (await total(h).textContent()).trim(),
    "Total duration: 32 seconds",
  );
});

// --- AC-5: a cleared duration survives a scene switch --------------------

test("AC-5: a cleared seconds input remains empty after a scene switch", async (t) => {
  const h = await openExample(t);
  await selectScene(h, "Setup");
  await seconds(h).fill("");
  await settled(h, "scene-seconds", "");
  assert.equal(await seconds(h).inputValue(), "", "the cleared field is empty");

  await selectScene(h, "Takeaway");
  await settled(h, "scene-seconds", "7");
  await selectScene(h, "Setup");
  assert.equal(
    await seconds(h).inputValue(),
    "",
    "returning to the beat keeps the cleared duration empty",
  );
  assert.equal(
    await total(h).count(),
    0,
    "the cleared duration still suppresses the total after the switch",
  );
});

// --- AC-6: invalid seconds suppress the total ----------------------------

test("AC-6: invalid seconds suppress the total", async (t) => {
  const h = await openExample(t);
  await total(h).waitFor();
  await selectScene(h, "Setup");
  await seconds(h).fill("");
  await settled(h, "scene-seconds", "");
  await total(h).waitFor({ state: "detached" });
  assert.equal(
    await total(h).count(),
    0,
    "the total is suppressed while a duration is invalid",
  );
});

// --- AC-7: invalid durations name the affected beat ----------------------

test("AC-7: for empty, fractional, zero or 91 seconds a visible error identifies the affected beat", async (t) => {
  const h = await openExample(t);
  await selectScene(h, "Setup");
  for (const value of ["", "1.5", "0", "91"]) {
    await seconds(h).fill(value);
    await settled(h, "scene-seconds", value);
    const message = issue(h, "Setup", "seconds");
    await message.waitFor();
    assert.equal(
      await message.isVisible(),
      true,
      `the error for ${JSON.stringify(value)} is visible`,
    );
    const text = (await message.textContent()).trim();
    assert.match(text, /^Setup\b/, `the error names the beat: ${text}`);
    assert.match(text, /1 to 90/, `the error states the allowed range: ${text}`);
  }
  assert.equal(
    await issue(h, "Hook", "seconds").count(),
    0,
    "no other beat is blamed for Setup's duration",
  );
});

// --- AC-8: correcting the only invalid duration restores the total ------

test("AC-8: correcting the only invalid duration restores the total", async (t) => {
  const h = await openExample(t);
  await selectScene(h, "Setup");
  await seconds(h).fill("0");
  await settled(h, "scene-seconds", "0");
  await total(h).waitFor({ state: "detached" });

  await seconds(h).fill("8");
  await settled(h, "scene-seconds", "8");
  await total(h).waitFor();
  assert.equal(
    (await total(h).textContent()).trim(),
    "Total duration: 32 seconds",
    "the total returns once the only invalid duration is fixed",
  );
  assert.equal(await issue(h, "Setup", "seconds").count(), 0);
});

// --- AC-9: a caption edit leaves narration alone ------------------------

test("AC-9: editing a caption leaves narration unchanged", async (t) => {
  const h = await openExample(t);
  await narration(h).first().waitFor();
  const before = await narration(h).allTextContents();
  assert.deepEqual(before, EXAMPLE_LINES);

  await selectScene(h, "Result");
  await caption(h).fill("Edited caption");
  await settled(h, "scene-caption", "Edited caption");
  assert.equal(await caption(h).inputValue(), "Edited caption");
  assert.deepEqual(
    await narration(h).allTextContents(),
    before,
    "the narration still reads the five spoken lines",
  );
});

// --- AC-10: an edited delivery note survives a scene switch ------------

test("AC-10: switching away and back preserves the edited delivery note", async (t) => {
  const h = await openExample(t);
  await selectScene(h, "Change");
  await note(h).fill("Pause after the number");
  await settled(h, "scene-note", "Pause after the number");

  await selectScene(h, "Takeaway");
  await settled(h, "scene-line", "Check the image quality.");
  await selectScene(h, "Change");
  assert.equal(
    await note(h).inputValue(),
    "Pause after the number",
    "the edited delivery note is preserved",
  );
});

// --- AC-11: the narration summary ends in the edited Takeaway -----------

test("AC-11: the narration summary reads all five lines in order ending with the complete edited Takeaway", async (t) => {
  const h = await openExample(t);
  const edited = "Check the image quality before you publish the file.";
  await selectScene(h, "Takeaway");
  await line(h).fill(edited);
  await settled(h, "scene-line", edited);

  assert.deepEqual(
    await narration(h).allTextContents(),
    [...EXAMPLE_LINES.slice(0, 4), edited],
    "the summary reads the five lines in order and ends with the edited Takeaway",
  );
  assert.equal(
    await h
      .outputs()
      .locator('[data-role="storyboard-narration"]')
      .getAttribute("aria-label"),
    "Narration",
    "the summary is labelled as narration",
  );
});

// --- AC-12: a blank Takeaway line names the missing ending -------------

test("AC-12: a blank Takeaway line identifies the missing spoken ending", async (t) => {
  const h = await openExample(t);
  await selectScene(h, "Takeaway");
  await line(h).fill("");
  await settled(h, "scene-line", "");
  const message = issue(h, "Takeaway", "line");
  await message.waitFor();
  assert.equal(await message.isVisible(), true);
  const text = (await message.textContent()).trim();
  assert.match(text, /^Takeaway\b/, `the error names the beat: ${text}`);
  assert.match(text, /spoken ending/i, `the error names what is missing: ${text}`);
  assert.equal(
    await editor(h).isVisible(),
    true,
    "the incomplete draft stays visible",
  );
});

// --- AC-13: a blank caption names the affected beat --------------------

test("AC-13: a blank caption identifies the affected beat", async (t) => {
  const h = await openExample(t);
  await selectScene(h, "Result");
  await caption(h).fill("");
  await settled(h, "scene-caption", "");
  const message = issue(h, "Result", "caption");
  await message.waitFor();
  assert.equal(await message.isVisible(), true);
  const text = (await message.textContent()).trim();
  assert.match(text, /^Result\b/, `the error names the beat: ${text}`);
  assert.match(text, /caption/i, `the error names the missing field: ${text}`);
});

// --- AC-14: an oversized board warns about the limit ------------------

test("AC-14: a board exceeding the encoded limit displays a 4,000-character limit warning", async (t) => {
  const h = await openExample(t);
  const long = "x".repeat(4200);
  await selectScene(h, "Result");
  await note(h).fill(long);
  await settled(h, "scene-note", long);
  const message = h
    .outputs()
    .locator(
      '[data-role="storyboard-issue"][data-beat=""][data-field="document"]',
    );
  await message.waitFor();
  assert.equal(await message.isVisible(), true);
  const text = (await message.textContent()).trim();
  assert.match(text, /4,000-character limit/, `the warning states the limit: ${text}`);
  assert.equal(
    await note(h).inputValue(),
    long,
    "the oversized draft stays visible",
  );
});
