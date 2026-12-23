// Browser scenarios for US-002: opening the Video editor from the built
// studio. Each scenario runs the built Next app on a free loopback port and
// answers the /api/topics requests from the shared studio fixture, covering
// the plain Video draft, explicit storyboard creation, saved storyboard
// hydration, read-only seconds and treatment, and dirty navigation guards.
import test from "node:test";
import assert from "node:assert/strict";
import {
  studio,
  id,
  post,
  video,
  both,
  choice,
  revisionId,
  revisionEntry,
  revisionView,
  snapshotId,
} from "./outputs-browser.mjs";
import { STORYBOARD_PREFIX } from "../app/storyboard.ts";

const payload =
  '{"style":"Color","scenes":[{"seconds":4,"line":"How much smaller?","caption":"Smaller?","note":""},{"seconds":6,"line":"Start with 1,000 KB.","caption":"1,000 KB","note":""},{"seconds":6,"line":"Convert to 600 KB.","caption":"600 KB","note":""},{"seconds":7,"line":"That saves 400 KB.","caption":"40% saved","note":"Pause"},{"seconds":7,"line":"Check the image quality.","caption":"Check quality","note":""}]}';
const encodedExample = `${STORYBOARD_PREFIX}${payload}`;

const SCENE_NAMES = ["Hook", "Setup", "Change", "Result", "Takeaway"];
const EXAMPLE_SECONDS = [4, 6, 6, 7, 7];

const exampleScene = (index) => JSON.parse(payload).scenes[index];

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

/** Record and answer the browser's confirm dialog with the chosen decision. */
function dialogControl(page, { accept = false } = {}) {
  const state = { messages: [], accept };
  page.on("dialog", (dialog) => {
    state.messages.push(dialog.message());
    if (state.accept) void dialog.accept();
    else void dialog.dismiss();
  });
  return state;
}

/** Open Outputs on one topic, optionally switching to another kind. */
async function openOutputs(t, options, topicId, kind = undefined) {
  const harness = await studio(t, options);
  harness.page.setDefaultTimeout(10000);
  const active = options.active ?? [];
  const topics = [...active, ...(options.archived ?? [])];
  await harness.waitForCollection(active.map((topic) => topic.id));
  const topic = topics.find((entry) => entry.id === topicId);
  const firstKind = topic.format === "Both" ? "Post" : topic.format;
  const loaded = waitForResponse(harness.page, topicId, firstKind);
  await harness.openOutputs(topicId);
  await loaded;
  if (kind !== undefined && kind !== firstKind) {
    const switched = waitForResponse(harness.page, topicId, kind);
    await harness
      .outputs()
      .locator('[data-role="outputs-kinds"] button', { hasText: kind })
      .click();
    await switched;
  }
  // The initial revisions load settles before any editor interaction.
  await harness.page.waitForFunction(() => {
    const root = document.querySelector('[data-role="outputs"]');
    return root !== null && !root.textContent?.includes("Loading revisions…");
  });
  return harness;
}

const draft = (h) => h.outputs().locator('[data-role="outputs-draft"]');
const editor = (h) => h.outputs().locator('[data-role="storyboard-editor"]');
const treatment = (h) =>
  h.outputs().locator('[data-role="storyboard-treatment"]');
const field = (h, role) => h.outputs().locator(`[data-role="${role}"]`);
const startStoryboard = (h) =>
  h.outputs().getByRole("button", { name: "Start storyboard", exact: true });
const saveRevision = (h) => h.outputs().locator('[data-role="outputs-save"]');

async function selectScene(h, name) {
  await h.outputs().getByRole("button", { name, exact: true }).click();
  await h
    .outputs()
    .locator(`[data-role="storyboard-scene"][data-scene="${name}"]`)
    .waitFor();
}

async function readScene(h) {
  return {
    seconds: Number(await field(h, "scene-seconds").inputValue()),
    line: await field(h, "scene-line").inputValue(),
    caption: await field(h, "scene-caption").inputValue(),
    note: await field(h, "scene-note").inputValue(),
  };
}

function exampleView(topic, revision, extra = {}) {
  return revisionView(topic.id, "Video", {
    history: [
      revisionEntry({
        topicId: topic.id,
        kind: "Video",
        version: 1,
        briefVersion: 1,
        text: encodedExample,
        revision,
        ...extra,
      }),
    ],
    choices: [choice(1)],
  });
}

// --- AC-1: Post offers no Start storyboard action --------------------------

test("AC-1: Post offers no Start storyboard action", async (t) => {
  const postTopic = post(1, "Post only topic");
  const bothTopic = both(2, "Both topic", "Color");
  const views = {
    [`${postTopic.id}:Post`]: revisionView(postTopic.id, "Post", {
      choices: [choice(1)],
    }),
    [`${bothTopic.id}:Post`]: revisionView(bothTopic.id, "Post", {
      choices: [choice(1)],
    }),
    [`${bothTopic.id}:Video`]: revisionView(bothTopic.id, "Video", {
      choices: [choice(1)],
    }),
  };
  const h = await openOutputs(
    t,
    { active: [postTopic, bothTopic], views },
    postTopic.id,
  );
  assert.equal(
    await startStoryboard(h).count(),
    0,
    "a Post topic offers no Start storyboard action",
  );
  await h.closeDetail();

  const postLoaded = waitForResponse(h.page, bothTopic.id, "Post");
  await h.openOutputs(bothTopic.id);
  await postLoaded;
  assert.equal(
    await startStoryboard(h).count(),
    0,
    "Both on Post offers no Start storyboard action",
  );

  const videoLoaded = waitForResponse(h.page, bothTopic.id, "Video");
  await h.outputs().getByRole("button", { name: "Video", exact: true }).click();
  await videoLoaded;
  await startStoryboard(h).waitFor();
  assert.equal(
    await startStoryboard(h).count(),
    1,
    "Video offers the Start storyboard action",
  );
});

// --- AC-2: an ordinary Video head keeps the Draft textarea editable -------

test("AC-2: opening Video with an ordinary text head keeps the Draft textarea editable", async (t) => {
  const topic = video(1, "Plain video head topic", "Color");
  const views = {
    [`${topic.id}:Video`]: revisionView(topic.id, "Video", {
      history: [
        revisionEntry({
          topicId: topic.id,
          kind: "Video",
          version: 1,
          briefVersion: 1,
          text: "Legacy video text",
          revision: 201,
        }),
      ],
      choices: [choice(1)],
    }),
  };
  const h = await openOutputs(t, { active: [topic], views }, topic.id);
  const area = draft(h);
  await area.waitFor();
  assert.equal(
    await area.isDisabled(),
    false,
    "the Draft textarea is not disabled",
  );
  assert.equal(
    await area.isEditable(),
    true,
    "the Draft textarea stays editable",
  );
  await area.fill("Edited legacy draft");
  assert.equal(await area.inputValue(), "Edited legacy draft");
  assert.equal(
    await editor(h).count(),
    0,
    "no storyboard editor mounts for an ordinary Video head",
  );
  await startStoryboard(h).waitFor();
});

// --- AC-3: a legacy Video draft still saves its literal text --------------

test('AC-3: a legacy Video draft still posts the literal text "Shot"', async (t) => {
  const topic = video(1, "Legacy video draft topic", "Color");
  const head = revisionId(202);
  const views = {
    [`${topic.id}:Video`]: revisionView(topic.id, "Video", {
      history: [
        revisionEntry({
          topicId: topic.id,
          kind: "Video",
          version: 1,
          briefVersion: 1,
          text: "Legacy head",
          revision: 202,
        }),
      ],
      choices: [choice(1)],
    }),
  };
  const h = await openOutputs(t, { active: [topic], views }, topic.id);
  await draft(h).waitFor();
  await draft(h).fill("Shot");
  const saved = waitForResponse(h.page, topic.id, "Video", "POST");
  await saveRevision(h).click();
  assert.equal((await saved).status(), 201);
  const posts = h.requests.filter((entry) => entry.method === "POST");
  assert.equal(posts.length, 1, "exactly one revision write is sent");
  assert.equal(posts[0].path, revisionsPath(topic.id, "Video"));
  assert.deepEqual(JSON.parse(posts[0].body), {
    snapshotId: snapshotId(1),
    expectedHeadId: head,
    text: "Shot",
  });
  await h
    .outputs()
    .locator('[data-role="outputs-history"]')
    .getByText("Shot", { exact: true })
    .first()
    .waitFor();
});

// --- AC-4: starting a storyboard presents the five beats in order ---------

test("AC-4: starting a storyboard on Video presents Hook, Setup, Change, Result and Takeaway in order", async (t) => {
  const topic = video(1, "Storyboard order topic", "Simple");
  const views = {
    [`${topic.id}:Video`]: revisionView(topic.id, "Video", {
      choices: [choice(1)],
    }),
  };
  const h = await openOutputs(t, { active: [topic], views }, topic.id);
  await draft(h).waitFor();
  await startStoryboard(h).click();
  await editor(h).waitFor();
  const tabs = h.outputs().locator('[data-role="storyboard-scene-tab"]');
  assert.deepEqual(
    (await tabs.allTextContents()).map((text) => text.trim()),
    SCENE_NAMES,
    "the five beats are listed in order",
  );
  assert.deepEqual(
    await tabs.evaluateAll((els) => els.map((el) => el.dataset.scene)),
    SCENE_NAMES,
    "each tab indexes its beat by name",
  );
  assert.equal(
    await tabs.first().getAttribute("aria-pressed"),
    "true",
    "Hook is the first selected beat",
  );
});

// --- AC-5: Both with a Simple topic starts at Simple -----------------------

test("AC-5: starting on Both with a Simple topic initializes Simple as the treatment", async (t) => {
  const topic = both(1, "Both simple topic", "Simple");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      choices: [choice(1)],
    }),
    [`${topic.id}:Video`]: revisionView(topic.id, "Video", {
      choices: [choice(1)],
    }),
  };
  const h = await openOutputs(t, { active: [topic], views }, topic.id, "Video");
  await draft(h).waitFor();
  await startStoryboard(h).click();
  await editor(h).waitFor();
  assert.equal(await treatment(h).inputValue(), "Simple");
  assert.equal(
    await treatment(h).isDisabled(),
    true,
    "the treatment stays read-only until US-004",
  );
});

// --- AC-6: missing topic style initializes Color ---------------------------

test("AC-6: a Video topic missing its optional style initializes Color", async (t) => {
  const topic = { id: id(1), title: "Unstyled video topic", format: "Video" };
  const views = {
    [`${topic.id}:Video`]: revisionView(topic.id, "Video", {
      choices: [choice(1)],
    }),
  };
  const h = await openOutputs(t, { active: [topic], views }, topic.id);
  await draft(h).waitFor();
  await startStoryboard(h).click();
  await editor(h).waitFor();
  assert.equal(await treatment(h).inputValue(), "Color");
});

// --- AC-7: a new storyboard matches the empty five-scene fixture ----------

test("AC-7: a new storyboard matches the empty five-scene fixture defined in File Format", async (t) => {
  const topic = video(1, "Empty storyboard fixture topic", "Color");
  const views = {
    [`${topic.id}:Video`]: revisionView(topic.id, "Video", {
      choices: [choice(1)],
    }),
  };
  const h = await openOutputs(t, { active: [topic], views }, topic.id);
  await draft(h).waitFor();
  await startStoryboard(h).click();
  await editor(h).waitFor();
  for (const [index, name] of SCENE_NAMES.entries()) {
    await selectScene(h, name);
    assert.deepEqual(
      await readScene(h),
      { seconds: EXAMPLE_SECONDS[index], line: "", caption: "", note: "" },
      `${name} starts with its example duration and empty text`,
    );
  }
  assert.equal(
    await field(h, "scene-seconds").isDisabled(),
    true,
    "seconds stay read-only until US-003",
  );
  assert.equal(await treatment(h).inputValue(), "Color");
});

// --- AC-8: a saved board's style overrides the topic style ----------------

test("AC-8: opening the saved example on a Documentary topic selects the saved Color treatment", async (t) => {
  const topic = video(1, "Documentary topic", "Documentary");
  const views = { [`${topic.id}:Video`]: exampleView(topic, 801) };
  const h = await openOutputs(t, { active: [topic], views }, topic.id);
  await editor(h).waitFor();
  assert.equal(
    await treatment(h).inputValue(),
    "Color",
    "the saved Color board overrides the topic Documentary treatment",
  );
  assert.equal(
    await treatment(h).isDisabled(),
    true,
    "the treatment stays read-only until US-004",
  );
});

// --- AC-9: Result holds the exact saved scene object -----------------------

test("AC-9: opening the saved example populates Result with the exact saved scene object", async (t) => {
  const topic = video(1, "Saved example scene topic", "Color");
  const views = { [`${topic.id}:Video`]: exampleView(topic, 901) };
  const h = await openOutputs(t, { active: [topic], views }, topic.id);
  await editor(h).waitFor();
  await selectScene(h, "Result");
  assert.deepEqual(await readScene(h), exampleScene(3));
  assert.deepEqual(await readScene(h), {
    seconds: 7,
    line: "That saves 400 KB.",
    caption: "40% saved",
    note: "Pause",
  });
  assert.equal(
    await field(h, "scene-seconds").isDisabled(),
    true,
    "the saved seconds stay read-only until US-003",
  );
});

// --- AC-10: a malformed marked head remains literal history text ----------

test("AC-10: a malformed marked Video head remains visible as literal history text", async (t) => {
  const truncated = video(1, "Malformed marked head topic", "Color");
  const invalidDoc = video(2, "Invalid marked document topic", "Simple");
  const truncatedText = `${STORYBOARD_PREFIX}{not json`;
  const invalidText = `${STORYBOARD_PREFIX}${JSON.stringify({
    ...JSON.parse(payload),
    scenes: JSON.parse(payload).scenes.slice(0, 4),
  })}`;
  const views = {
    [`${truncated.id}:Video`]: revisionView(truncated.id, "Video", {
      history: [
        revisionEntry({
          topicId: truncated.id,
          kind: "Video",
          version: 1,
          briefVersion: 1,
          text: truncatedText,
          revision: 1001,
        }),
      ],
      choices: [choice(1)],
    }),
    [`${invalidDoc.id}:Video`]: revisionView(invalidDoc.id, "Video", {
      history: [
        revisionEntry({
          topicId: invalidDoc.id,
          kind: "Video",
          version: 1,
          briefVersion: 1,
          text: invalidText,
          revision: 1002,
        }),
      ],
      choices: [choice(1)],
    }),
  };
  for (const [topic, headText] of [
    [truncated, truncatedText],
    [invalidDoc, invalidText],
  ]) {
    const h = await openOutputs(
      t,
      { active: [truncated, invalidDoc], views },
      topic.id,
    );
    await draft(h).waitFor();
    assert.equal(
      await editor(h).count(),
      0,
      "no storyboard editor mounts for an unreadable head",
    );
    assert.equal(
      await draft(h).isEditable(),
      true,
      "the plain Draft textarea stays available",
    );
    const head = h
      .outputs()
      .locator('[data-role="outputs-history"] [data-part="revision-text"]');
    await head.waitFor();
    assert.equal(
      await head.textContent(),
      headText,
      "the unreadable head remains literal history text",
    );
    assert.equal(
      await h
        .outputs()
        .locator(
          '[data-role="outputs-history"] b, [data-role="outputs-history"] script',
        )
        .count(),
      0,
      "the literal text creates no markup",
    );
  }
});

// --- AC-11: declining replacement keeps the unsaved plain draft -----------

test("AC-11: declining Start storyboard replacement keeps the unsaved plain draft", async (t) => {
  const topic = video(1, "Decline replacement topic", "Color");
  const views = {
    [`${topic.id}:Video`]: revisionView(topic.id, "Video", {
      choices: [choice(1)],
    }),
  };
  const h = await openOutputs(t, { active: [topic], views }, topic.id);
  await draft(h).waitFor();
  await draft(h).fill("Unsaved plain draft");
  const dialogs = dialogControl(h.page, { accept: false });
  await startStoryboard(h).click();
  assert.equal(
    dialogs.messages.length,
    1,
    "replacing unsaved text asked for confirmation",
  );
  assert.match(dialogs.messages[0], /replace the unsaved text/i);
  assert.equal(
    await editor(h).count(),
    0,
    "no storyboard editor opens when replacement is declined",
  );
  assert.equal(await draft(h).isVisible(), true, "the Draft textarea stays");
  assert.equal(await draft(h).isEditable(), true, "the Draft stays editable");
  assert.equal(
    await draft(h).inputValue(),
    "Unsaved plain draft",
    "the unsaved plain draft is kept",
  );
});

// --- AC-12: confirming replacement opens the empty storyboard -------------

test("AC-12: confirming replacement opens the empty storyboard", async (t) => {
  const topic = video(1, "Confirm replacement topic", "Color");
  const views = {
    [`${topic.id}:Video`]: revisionView(topic.id, "Video", {
      choices: [choice(1)],
    }),
  };
  const h = await openOutputs(t, { active: [topic], views }, topic.id);
  await draft(h).waitFor();
  await draft(h).fill("Unsaved plain draft");
  const dialogs = dialogControl(h.page, { accept: true });
  await startStoryboard(h).click();
  await editor(h).waitFor();
  assert.equal(
    dialogs.messages.length,
    1,
    "replacing unsaved text asked for confirmation",
  );
  assert.equal(
    await draft(h).count(),
    0,
    "the plain Draft textarea is replaced by the storyboard editor",
  );
  for (const [index, name] of SCENE_NAMES.entries()) {
    await selectScene(h, name);
    assert.deepEqual(
      await readScene(h),
      { seconds: EXAMPLE_SECONDS[index], line: "", caption: "", note: "" },
      `${name} opens empty`,
    );
  }
  assert.equal(await treatment(h).inputValue(), "Color");
});

// --- AC-13: cancelling a switch to Post retains the edited scene ----------

test("AC-13: editing a scene then cancelling a switch to Post retains the edited value", async (t) => {
  const topic = both(1, "Cancel switch topic", "Color");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [],
      choices: [choice(1)],
    }),
    [`${topic.id}:Video`]: exampleView(topic, 1301),
  };
  const h = await openOutputs(t, { active: [topic], views }, topic.id, "Video");
  await editor(h).waitFor();
  await selectScene(h, "Setup");
  await field(h, "scene-line").fill("Edited setup line");
  await field(h, "scene-note").fill("Emphasize");

  const dialogs = dialogControl(h.page, { accept: false });
  await h.outputs().getByRole("button", { name: "Post", exact: true }).click();
  assert.equal(
    dialogs.messages.length,
    1,
    "switching kinds asked for confirmation",
  );
  assert.match(dialogs.messages[0], /discard the unsaved text/i);
  await h.page.waitForFunction(
    () =>
      document
        .querySelector(
          '[data-role="outputs-kinds"] button[aria-pressed="true"]',
        )
        ?.textContent?.trim() === "Video",
  );
  assert.equal(
    await h
      .outputs()
      .locator('[data-role="storyboard-scene"][data-scene="Setup"]')
      .count(),
    1,
    "the edited Setup scene stays selected",
  );
  assert.equal(
    await field(h, "scene-line").inputValue(),
    "Edited setup line",
    "the edited line is retained",
  );
  assert.equal(
    await field(h, "scene-note").inputValue(),
    "Emphasize",
    "the edited delivery note is retained",
  );
  assert.equal(await editor(h).isVisible(), true);
});

// --- AC-14: confirmed discard on Back reopens the saved board -------------

test("AC-14: confirming discard on Back and reopening shows the saved board without the discarded edit", async (t) => {
  const topic = video(1, "Discard saved board topic", "Color");
  const views = { [`${topic.id}:Video`]: exampleView(topic, 1401) };
  const h = await openOutputs(t, { active: [topic], views }, topic.id);
  await editor(h).waitFor();
  await selectScene(h, "Result");
  await field(h, "scene-caption").fill("Discarded caption");
  await field(h, "scene-line").fill("Discarded line");

  const dialogs = dialogControl(h.page, { accept: true });
  await h
    .outputs()
    .getByRole("button", { name: "Back to topic", exact: true })
    .click();
  assert.equal(dialogs.messages.length, 1, "Back asked before discarding");
  await h.outputs().waitFor({ state: "detached" });
  await h
    .detail()
    .getByRole("button", { name: "Outputs", exact: true })
    .waitFor();

  const reopened = waitForResponse(h.page, topic.id, "Video");
  await h
    .detail()
    .getByRole("button", { name: "Outputs", exact: true })
    .click();
  await reopened;
  await editor(h).waitFor();
  await selectScene(h, "Result");
  assert.deepEqual(
    await readScene(h),
    exampleScene(3),
    "the saved Result scene returns without the discarded edit",
  );
});

// --- AC-15: starting and editing sends no revision write ------------------

test("AC-15: starting and editing sends no revision write", async (t) => {
  const topic = video(1, "No write topic", "Color");
  const views = {
    [`${topic.id}:Video`]: revisionView(topic.id, "Video", {
      choices: [choice(1)],
    }),
  };
  const h = await openOutputs(t, { active: [topic], views }, topic.id);
  await draft(h).waitFor();
  await startStoryboard(h).click();
  await editor(h).waitFor();
  assert.equal(
    await saveRevision(h).isDisabled(),
    true,
    "storyboard Save stays disabled until US-005",
  );
  await selectScene(h, "Takeaway");
  await field(h, "scene-line").fill("Check the image quality.");
  await field(h, "scene-caption").fill("Check quality");
  await field(h, "scene-note").fill("Pause");
  await selectScene(h, "Hook");
  await field(h, "scene-line").fill("How much smaller?");
  await h.page.waitForTimeout(300);
  assert.deepEqual(
    h.requests.filter((entry) => entry.method !== "GET"),
    [],
    "starting and editing sends no revision write",
  );
});
