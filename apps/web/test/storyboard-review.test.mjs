// Browser scenarios for US-006: saved storyboard scenes are reviewed
// read-only from the saved Video head, independently of the live draft and of
// the companion Post. Each scenario drives the built Next app on a free
// loopback port and answers the /api/topics requests from the shared studio
// fixture.
import test from "node:test";
import assert from "node:assert/strict";
import {
  studio,
  video,
  both,
  choice,
  ok,
  revisionId,
  revisionEntry,
  revisionView,
  approved,
  inReview,
  snapshotId,
} from "./outputs-browser.mjs";
import { STORYBOARD_PREFIX } from "../app/storyboard.ts";

const payload =
  '{"style":"Color","scenes":[{"seconds":4,"line":"How much smaller?","caption":"Smaller?","note":""},{"seconds":6,"line":"Start with 1,000 KB.","caption":"1,000 KB","note":""},{"seconds":6,"line":"Convert to 600 KB.","caption":"600 KB","note":""},{"seconds":7,"line":"That saves 400 KB.","caption":"40% saved","note":"Pause"},{"seconds":7,"line":"Check the image quality.","caption":"Check quality","note":""}]}';
const encodedExample = `${STORYBOARD_PREFIX}${payload}`;
const SCENE_NAMES = ["Hook", "Setup", "Change", "Result", "Takeaway"];
const EXAMPLE_SCENES = JSON.parse(payload).scenes;
const ORIGINAL_ENDING = EXAMPLE_SCENES[4].line;
const CORRECTED_ENDING = "Check the image quality before you export.";
const HTML_NOTE = '<b>Pause</b> & hold <img src=x onerror="alert(1)">';

const pathOf = (topicId, kind) =>
  `/api/topics/${topicId}/outputs/${kind}/revisions`;
const decisionsPath = (topicId, kind) =>
  `/api/topics/${topicId}/outputs/${kind}/decisions`;

/** The example document with one deliberate mutation, key order intact. */
function encodeDocument(mutate) {
  const doc = JSON.parse(payload);
  mutate(doc);
  return `${STORYBOARD_PREFIX}${JSON.stringify(doc)}`;
}

const waitForRevisions = (page, topicId, kind, method = "GET") =>
  page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === pathOf(topicId, kind) &&
      response.request().method() === method
    );
  });

const kindButton = (h, kind) =>
  h
    .outputs()
    .locator('[data-role="outputs-kinds"] button')
    .filter({ hasText: new RegExp(`^${kind}$`) });
const historyList = (h) =>
  h.outputs().locator('[data-role="outputs-history"]');
const historyRows = (h) =>
  h.outputs().locator('[data-role="outputs-history"] > li');
const rowOf = (h, revision) =>
  historyList(h).locator(`> li[data-revision-id="${revision}"]`);
const reviewRegion = (h, kind, version) =>
  h.outputs().getByRole("region", {
    name: `${kind} r${version} Private review`,
  });
const savedBoard = (scope) =>
  scope.locator('[data-role="saved-storyboard"]');
const savedScenes = (scope) => scope.locator('[data-role="saved-scene"]');
const savedScene = (scope, beat) =>
  scope.locator(`[data-role="saved-scene"][data-beat="${beat}"]`);
const editor = (h) => h.outputs().locator('[data-role="storyboard-editor"]');
const field = (h, role) => h.outputs().locator(`[data-role="${role}"]`);
const saveButton = (h) => h.outputs().locator('[data-role="outputs-save"]');
const briefSelect = (h) => h.outputs().locator('[data-role="outputs-brief"]');
const draftArea = (h) => h.outputs().locator('[data-role="outputs-draft"]');
const startStoryboard = (h) =>
  h.outputs().locator('[data-role="outputs-start-storyboard"]');
const decisionActions = (h) =>
  h.outputs().locator('[data-role="decision-actions"]');
const decisionDialog = (h) => h.page.locator('[data-role="decision-dialog"]');
const decisionConfirm = (h) =>
  h.page.locator('[data-role="decision-confirm"]');

const scenePart = (scene, part) =>
  scene.locator(`[data-part="${part}"]`).textContent();
const reviewPart = (scope, role) =>
  scope.locator(`[data-role="${role}"]`).textContent();

/** One Video revision view whose saved head is the example by default. */
function exampleVideoView(
  topic,
  {
    revision = 401,
    text = encodedExample,
    version = 1,
    briefVersion = 1,
    editorial,
    needsReview = false,
  } = {},
) {
  return revisionView(topic.id, "Video", {
    history: [
      revisionEntry({
        topicId: topic.id,
        kind: "Video",
        version,
        briefVersion,
        text,
        revision,
        editorial,
        needsReview,
      }),
    ],
    choices: [choice(briefVersion)],
  });
}

/** One Post revision view whose saved head is approved. */
function approvedPostView(
  topic,
  {
    revision = 601,
    text = "# Companion post",
    version = 1,
    briefVersion = 1,
  } = {},
) {
  return revisionView(topic.id, "Post", {
    history: [
      revisionEntry({
        topicId: topic.id,
        kind: "Post",
        version,
        briefVersion,
        text,
        revision,
        editorial: approved(),
      }),
    ],
    choices: [choice(briefVersion)],
  });
}

/** Open Outputs on one topic and switch to the requested kind if needed. */
async function openOutputs(t, options, topicId, kind) {
  const h = await studio(t, options);
  h.page.setDefaultTimeout(10000);
  const active = options.active ?? [];
  await h.waitForCollection(active.map((entry) => entry.id));
  const topic = active.find((entry) => entry.id === topicId);
  const first = topic.format === "Both" ? "Post" : topic.format;
  const initial = waitForRevisions(h.page, topicId, first, "GET");
  await h.openOutputs(topicId);
  await initial;
  if (kind !== first) {
    const switched = waitForRevisions(h.page, topicId, kind, "GET");
    await kindButton(h, kind).click();
    await switched;
  }
  await h.page.waitForFunction(() => {
    const root = document.querySelector('[data-role="outputs"]');
    return root !== null && !root.textContent?.includes("Loading revisions…");
  });
  return h;
}

async function selectScene(h, name) {
  await h
    .outputs()
    .locator(`[data-role="storyboard-scene-tab"][data-scene="${name}"]`)
    .click();
  await h
    .outputs()
    .locator(`[data-role="storyboard-scene"][data-scene="${name}"]`)
    .waitFor();
}

async function fillField(h, role, value) {
  await field(h, role).fill(value);
  await h.page.waitForFunction(
    ([selector, expected]) =>
      document.querySelector(selector)?.value === expected,
    [`[data-role="${role}"]`, value],
  );
}

async function fillExampleText(h) {
  for (const [index, name] of SCENE_NAMES.entries()) {
    await selectScene(h, name);
    const scene = EXAMPLE_SCENES[index];
    await fillField(h, "scene-line", scene.line);
    await fillField(h, "scene-caption", scene.caption);
    await fillField(h, "scene-note", scene.note);
  }
}

async function editEnding(h, line) {
  await selectScene(h, "Takeaway");
  await fillField(h, "scene-line", line);
}

async function waitForSaveEnabled(h) {
  await h.page.waitForFunction(
    () =>
      document.querySelector('[data-role="outputs-save"]')?.disabled === false,
  );
}

async function waitForSaveSettled(h) {
  await h.page.waitForFunction(
    () =>
      !document
        .querySelector('[data-role="outputs"]')
        ?.textContent?.includes("Saving revision…"),
  );
}

// --- AC-1: saving the example renders the five beats in review ------------

test("AC-1: saving the example renders all five saved beats in Private review in order", async (t) => {
  const topic = video(1, "Saved example beats", "Color");
  const views = {
    [`${topic.id}:Video`]: revisionView(topic.id, "Video", {
      choices: [choice(1)],
    }),
  };
  const h = await openOutputs(t, { active: [topic], views }, topic.id, "Video");
  await draftArea(h).waitFor();
  await startStoryboard(h).click();
  await editor(h).waitFor();
  await fillExampleText(h);
  await briefSelect(h).selectOption(snapshotId(1));
  await waitForSaveEnabled(h);

  const saved = waitForRevisions(h.page, topic.id, "Video", "POST");
  await saveButton(h).click();
  const response = await saved;
  assert.equal(response.status(), 201);
  const savedHead = (await response.json()).data.history[0];
  assert.equal(
    savedHead.revision.text,
    encodedExample,
    "the save submits the complete example document",
  );
  await waitForSaveSettled(h);

  const region = reviewRegion(h, "Video", savedHead.revision.version);
  await region.waitFor();
  assert.equal(
    await savedBoard(region).count(),
    1,
    "the saved head renders as a saved storyboard",
  );
  assert.deepEqual(
    await region.locator('[data-part="saved-scene-beat"]').allTextContents(),
    SCENE_NAMES,
    "all five saved beats render in Private review in order",
  );
  assert.deepEqual(
    await savedScenes(region).evaluateAll((els) =>
      els.map((el) => el.dataset.beat),
    ),
    SCENE_NAMES,
    "each saved scene indexes its beat by name",
  );
});

// --- AC-2: the saved Result shows the exact example contents --------------

test("AC-2: the saved Result displays the exact scene contents from the example", async (t) => {
  const topic = video(1, "Saved result contents", "Color");
  const views = {
    [`${topic.id}:Video`]: exampleVideoView(topic, { revision: 401 }),
  };
  const h = await openOutputs(t, { active: [topic], views }, topic.id, "Video");
  const region = reviewRegion(h, "Video", 1);
  await region.waitFor();
  assert.equal(
    await savedScenes(region).count(),
    5,
    "the saved head renders its five scenes",
  );
  const result = savedScene(region, "Result");
  const example = EXAMPLE_SCENES[3];
  assert.equal(await result.count(), 1, "the Result beat is rendered");
  assert.equal(
    await scenePart(result, "saved-scene-beat"),
    "Result",
    "the beat is named Result",
  );
  assert.equal(
    await scenePart(result, "saved-scene-seconds"),
    `${example.seconds}s`,
    "the saved Result duration is shown",
  );
  assert.equal(
    await result.getAttribute("data-seconds"),
    String(example.seconds),
    "the saved Result duration is exposed as data",
  );
  assert.equal(
    await scenePart(result, "saved-scene-line"),
    example.line,
    "the saved Result spoken line is exact",
  );
  assert.equal(
    await scenePart(result, "saved-scene-caption"),
    example.caption,
    "the saved Result caption is exact",
  );
  assert.equal(
    await scenePart(result, "saved-scene-note"),
    example.note,
    "the saved Result delivery note is exact",
  );
});

// --- AC-3: the review identifies the saved treatment ----------------------

test("AC-3: the review identifies the saved treatment over the topic default and the live draft", async (t) => {
  const topic = video(1, "Saved treatment review", "Simple");
  const views = {
    [`${topic.id}:Video`]: exampleVideoView(topic, { revision: 402 }),
  };
  const h = await openOutputs(t, { active: [topic], views }, topic.id, "Video");
  const region = reviewRegion(h, "Video", 1);
  await region.waitFor();
  assert.equal(
    await savedBoard(region).count(),
    1,
    "the saved head renders as a saved storyboard",
  );
  assert.equal(
    await savedBoard(region).getAttribute("data-treatment"),
    "Color",
    "the saved Color treatment overrides the Simple topic default",
  );
  assert.equal(
    (await scenePart(region, "saved-treatment")).trim(),
    "Treatment: Color",
    "the review names the saved treatment",
  );
  assert.equal(
    await field(h, "storyboard-treatment").inputValue(),
    "Color",
    "the draft hydrates from the saved treatment",
  );

  await field(h, "storyboard-treatment").selectOption("Documentary");
  await h.page.waitForFunction(
    () =>
      document.querySelector('[data-role="storyboard-treatment"]')?.value ===
      "Documentary",
  );
  assert.equal(
    await savedBoard(region).getAttribute("data-treatment"),
    "Color",
    "an unsaved treatment change leaves the saved treatment in review",
  );
  assert.equal(
    (await scenePart(region, "saved-treatment")).trim(),
    "Treatment: Color",
    "the review still names the saved treatment",
  );
});

// --- AC-4: an unsaved Takeaway change leaves the saved ending intact ------

test("AC-4: an unsaved change to Takeaway leaves the saved spoken ending intact in review", async (t) => {
  const topic = video(1, "Unsaved ending", "Color");
  const views = {
    [`${topic.id}:Video`]: exampleVideoView(topic, { revision: 403 }),
  };
  const h = await openOutputs(t, { active: [topic], views }, topic.id, "Video");
  await editor(h).waitFor();
  const region = reviewRegion(h, "Video", 1);
  await region.waitFor();
  await editEnding(h, CORRECTED_ENDING);
  assert.equal(
    await field(h, "scene-line").inputValue(),
    CORRECTED_ENDING,
    "the live draft holds the unsaved change",
  );
  assert.equal(
    await savedScenes(region).count(),
    5,
    "the saved head still renders its five scenes",
  );
  assert.equal(
    await scenePart(savedScene(region, "Takeaway"), "saved-scene-line"),
    ORIGINAL_ENDING,
    "the saved spoken ending is intact in review",
  );
  assert.equal(
    await region.getByText(CORRECTED_ENDING, { exact: true }).count(),
    0,
    "the unsaved change never reaches the review",
  );
});

// --- AC-5: an older storyboard row keeps its own ending -------------------

test("AC-5: an older storyboard row retains its original ending after saving an edited revision", async (t) => {
  const topic = video(1, "Older storyboard ending", "Color");
  const previousHead = revisionId(501);
  const views = {
    [`${topic.id}:Video`]: exampleVideoView(topic, { revision: 501 }),
  };
  const h = await openOutputs(t, { active: [topic], views }, topic.id, "Video");
  await editor(h).waitFor();
  await editEnding(h, CORRECTED_ENDING);
  await waitForSaveEnabled(h);
  const saved = waitForRevisions(h.page, topic.id, "Video", "POST");
  await saveButton(h).click();
  const response = await saved;
  assert.equal(response.status(), 201);
  const savedHead = (await response.json()).data.history[0];
  await waitForSaveSettled(h);

  const head = rowOf(h, savedHead.revision.id);
  await head.waitFor();
  const older = rowOf(h, previousHead);
  assert.equal(await older.count(), 1, "the earlier revision keeps its row");
  assert.equal(
    await savedScenes(older).count(),
    5,
    "the older storyboard row renders its saved scenes",
  );
  assert.equal(
    await scenePart(savedScene(older, "Takeaway"), "saved-scene-line"),
    ORIGINAL_ENDING,
    "the older row retains its original spoken ending",
  );
  assert.equal(
    await scenePart(savedScene(head, "Takeaway"), "saved-scene-line"),
    CORRECTED_ENDING,
    "the new head shows the edited ending",
  );
});

// --- AC-6: no valid storyboard row shows the serialization prefix ---------

test("AC-6: no valid storyboard row displays the serialization prefix", async (t) => {
  const topic = video(1, "No prefix in history", "Color");
  const head = revisionEntry({
    topicId: topic.id,
    kind: "Video",
    version: 2,
    briefVersion: 2,
    text: encodedExample,
    revision: 502,
  });
  const older = revisionEntry({
    topicId: topic.id,
    kind: "Video",
    version: 1,
    briefVersion: 1,
    text: encodeDocument((doc) => {
      doc.style = "Simple";
    }),
    revision: 501,
  });
  const views = {
    [`${topic.id}:Video`]: revisionView(topic.id, "Video", {
      history: [head, older],
      choices: [choice(2), choice(1)],
    }),
  };
  const h = await openOutputs(t, { active: [topic], views }, topic.id, "Video");
  await historyRows(h).first().waitFor();
  assert.equal(await historyRows(h).count(), 2, "both rows render");
  const listText = await historyList(h).textContent();
  assert.ok(
    !listText.includes("VeyraStoryboard"),
    "no history row displays the serialization prefix",
  );
  assert.ok(
    !listText.includes(encodedExample),
    "no history row displays the encoded document",
  );
  for (const revision of [502, 501]) {
    const row = rowOf(h, revisionId(revision));
    assert.equal(
      await savedBoard(row).count(),
      1,
      `r${revision} renders a saved storyboard`,
    );
    assert.equal(
      await row.locator('[data-part="revision-text"]').count(),
      0,
      `r${revision} never renders the serialized document`,
    );
  }
});

// --- AC-7: an older ordinary Video revision stays literal -----------------

test("AC-7: an older ordinary Video revision still shows literal markup", async (t) => {
  const topic = video(1, "Older literal video", "Color");
  const markup = "<b>Earlier</b> & <script>alert(1)</script>";
  const head = revisionEntry({
    topicId: topic.id,
    kind: "Video",
    version: 2,
    briefVersion: 2,
    text: encodedExample,
    revision: 512,
  });
  const older = revisionEntry({
    topicId: topic.id,
    kind: "Video",
    version: 1,
    briefVersion: 1,
    text: markup,
    revision: 511,
  });
  const views = {
    [`${topic.id}:Video`]: revisionView(topic.id, "Video", {
      history: [head, older],
      choices: [choice(2), choice(1)],
    }),
  };
  const h = await openOutputs(t, { active: [topic], views }, topic.id, "Video");
  await historyRows(h).first().waitFor();
  const headRegion = reviewRegion(h, "Video", 2);
  await headRegion.waitFor();
  assert.equal(
    await savedScenes(headRegion).count(),
    5,
    "the storyboard head renders saved scenes",
  );
  const olderRow = rowOf(h, revisionId(511));
  assert.equal(
    await olderRow.locator('[data-part="revision-text"]').textContent(),
    markup,
    "the older ordinary revision stays literal text",
  );
  assert.deepEqual(
    await historyList(h).evaluate((el) => ({
      b: el.querySelectorAll("b").length,
      script: el.querySelectorAll("script").length,
    })),
    { b: 0, script: 0 },
    "literal markup creates no elements",
  );
});

// --- AC-8: an unsupported storyboard version stays literal ---------------

test("AC-8: an unsupported storyboard version renders as literal text in Private review", async (t) => {
  const topic = video(1, "Unsupported version review", "Color");
  const unsupported = `VeyraStoryboard/2\n${payload}`;
  const head = revisionEntry({
    topicId: topic.id,
    kind: "Video",
    version: 2,
    briefVersion: 2,
    text: unsupported,
    revision: 522,
  });
  const older = revisionEntry({
    topicId: topic.id,
    kind: "Video",
    version: 1,
    briefVersion: 1,
    text: encodedExample,
    revision: 521,
  });
  const views = {
    [`${topic.id}:Video`]: revisionView(topic.id, "Video", {
      history: [head, older],
      choices: [choice(2), choice(1)],
    }),
  };
  const h = await openOutputs(t, { active: [topic], views }, topic.id, "Video");
  const region = reviewRegion(h, "Video", 2);
  await region.waitFor();
  assert.equal(
    await region.locator('[data-part="revision-text"]').textContent(),
    unsupported,
    "the unsupported version stays literal in Private review",
  );
  assert.equal(
    await savedBoard(region).count(),
    0,
    "the unsupported version renders no saved storyboard",
  );
  assert.equal(
    await editor(h).count(),
    0,
    "an unsupported head opens no storyboard editor",
  );
  const olderRow = rowOf(h, revisionId(521));
  assert.equal(
    await savedScenes(olderRow).count(),
    5,
    "a valid older storyboard row still renders its saved scenes",
  );
});

// --- AC-9: an HTML-like note stays literal in the saved scene -------------

test("AC-9: an HTML-like note appears as literal text in the saved scene", async (t) => {
  const topic = video(1, "Literal saved note", "Color");
  const text = encodeDocument((doc) => {
    doc.scenes[3].note = HTML_NOTE;
  });
  const views = {
    [`${topic.id}:Video`]: exampleVideoView(topic, { revision: 531, text }),
  };
  const h = await openOutputs(t, { active: [topic], views }, topic.id, "Video");
  const region = reviewRegion(h, "Video", 1);
  await region.waitFor();
  assert.equal(
    await savedScenes(region).count(),
    5,
    "the saved head renders its five scenes",
  );
  const result = savedScene(region, "Result");
  assert.equal(
    await scenePart(result, "saved-scene-note"),
    HTML_NOTE,
    "the HTML-like note appears as literal text",
  );
  assert.deepEqual(
    await historyList(h).evaluate((el) => ({
      b: el.querySelectorAll("b").length,
      img: el.querySelectorAll("img").length,
      script: el.querySelectorAll("script").length,
    })),
    { b: 0, img: 0, script: 0 },
    "the HTML-like note creates no elements",
  );
});

// --- AC-10: a flagged storyboard keeps its Needs review label ------------

test("AC-10: a flagged storyboard retains its Needs review label", async (t) => {
  const topic = video(1, "Flagged storyboard", "Color");
  const views = {
    [`${topic.id}:Video`]: exampleVideoView(topic, {
      revision: 541,
      needsReview: true,
    }),
  };
  const h = await openOutputs(t, { active: [topic], views }, topic.id, "Video");
  const region = reviewRegion(h, "Video", 1);
  await region.waitFor();
  const head = rowOf(h, revisionId(541));
  assert.equal(
    (await head.locator('[data-role="needs-review"]').textContent()).trim(),
    "Needs review",
    "the evidence warning pill stays on the head",
  );
  assert.equal(
    await savedScenes(region).count(),
    5,
    "the flagged storyboard still renders its saved scenes",
  );
  assert.equal(
    (await reviewPart(region, "review-primary")).trim(),
    "Recheck",
    "the flagged head leads with Recheck",
  );
  assert.match(
    (await reviewPart(region, "recorded")).trim(),
    /Draft/,
    "the recorded outcome stays visible as history",
  );
});

// --- AC-11: a decision on the saved storyboard names its saved revision ---

test('AC-11: submitting the saved storyboard sends exactly {revisionId: savedVideoId, status: "In review"}', async (t) => {
  const topic = video(1, "Submit saved storyboard", "Color");
  const savedVideoId = revisionId(551);
  const saved = exampleVideoView(topic, { revision: 551 });
  const submitted = exampleVideoView(topic, { revision: 551, editorial: inReview() });
  const h = await studio(t, {
    active: [topic],
    views: { [`${topic.id}:Video`]: saved },
    intercept: async ({ route, request, url }) => {
      if (
        request.method() === "POST" &&
        url.pathname === decisionsPath(topic.id, "Video")
      ) {
        await route.fulfill(ok(submitted, 201));
        return true;
      }
      return false;
    },
  });
  h.page.setDefaultTimeout(10000);
  await h.waitForCollection([topic.id]);
  const loaded = waitForRevisions(h.page, topic.id, "Video", "GET");
  await h.openOutputs(topic.id);
  await loaded;
  const region = reviewRegion(h, "Video", 1);
  await region.waitFor();
  assert.equal(
    await savedScenes(region).count(),
    5,
    "the saved storyboard renders its five scenes",
  );

  await decisionActions(h)
    .getByRole("button", { name: "Send to review", exact: true })
    .click();
  await decisionDialog(h).waitFor();
  await decisionConfirm(h).click();
  await decisionDialog(h).waitFor({ state: "hidden" });

  const posts = h.requests.filter(
    (entry) =>
      entry.method === "POST" &&
      entry.path === decisionsPath(topic.id, "Video"),
  );
  assert.equal(posts.length, 1, "exactly one decision POST is sent");
  assert.deepEqual(JSON.parse(posts[0].body), {
    revisionId: savedVideoId,
    status: "In review",
  });
});

// --- AC-12: a corrected ending after approval shows Draft ----------------

test("AC-12: saving a corrected ending after Video approval shows Draft for the new Video revision", async (t) => {
  const topic = video(1, "Approved video then corrected", "Color");
  const approvedHead = revisionId(561);
  const views = {
    [`${topic.id}:Video`]: exampleVideoView(topic, {
      revision: 561,
      editorial: approved(),
    }),
  };
  const h = await openOutputs(t, { active: [topic], views }, topic.id, "Video");
  await editor(h).waitFor();
  const approvedRegion = reviewRegion(h, "Video", 1);
  await approvedRegion.waitFor();
  assert.equal(
    (await reviewPart(approvedRegion, "review-primary")).trim(),
    "Approved",
    "the saved head starts approved",
  );

  await editEnding(h, CORRECTED_ENDING);
  await waitForSaveEnabled(h);
  const saved = waitForRevisions(h.page, topic.id, "Video", "POST");
  await saveButton(h).click();
  const response = await saved;
  assert.equal(response.status(), 201);
  const savedHead = (await response.json()).data.history[0];
  await waitForSaveSettled(h);

  const newRegion = reviewRegion(h, "Video", savedHead.revision.version);
  await newRegion.waitFor();
  assert.equal(
    await savedScenes(newRegion).count(),
    5,
    "the saved revision renders its saved scenes",
  );
  assert.equal(
    await scenePart(savedScene(newRegion, "Takeaway"), "saved-scene-line"),
    CORRECTED_ENDING,
    "the corrected spoken ending is saved",
  );
  const newHeadRow = rowOf(h, savedHead.revision.id);
  assert.equal(
    (await newHeadRow.locator('[data-role="entry-status"]').textContent()).trim(),
    "Draft",
    "the new Video revision shows Draft",
  );
  assert.equal(
    (await reviewPart(newRegion, "review-primary")).trim(),
    "Draft",
    "Private review shows Draft for the new Video revision",
  );
  assert.equal(
    (
      await rowOf(h, approvedHead)
        .locator('[data-role="entry-status"]')
        .textContent()
    ).trim(),
    "Approved",
    "the approved revision keeps its label in history",
  );
});

// --- AC-13: the companion Post retains Approved after the Video save ------

test("AC-13: the companion Post retains Approved after the Video save", async (t) => {
  const topic = both(1, "Companion post approval isolation", "Color");
  const postHead = revisionId(601);
  const views = {
    [`${topic.id}:Post`]: approvedPostView(topic, { revision: 601 }),
    [`${topic.id}:Video`]: exampleVideoView(topic, {
      revision: 602,
      editorial: approved(),
    }),
  };
  const h = await openOutputs(t, { active: [topic], views }, topic.id, "Video");
  await editor(h).waitFor();
  await editEnding(h, CORRECTED_ENDING);
  await waitForSaveEnabled(h);
  const saved = waitForRevisions(h.page, topic.id, "Video", "POST");
  await saveButton(h).click();
  const response = await saved;
  assert.equal(response.status(), 201);
  const savedHead = (await response.json()).data.history[0];
  await waitForSaveSettled(h);
  const videoRegion = reviewRegion(h, "Video", savedHead.revision.version);
  await videoRegion.waitFor();
  assert.equal(
    await savedScenes(videoRegion).count(),
    5,
    "the saved Video revision renders its scenes",
  );
  assert.equal(
    await scenePart(savedScene(videoRegion, "Takeaway"), "saved-scene-line"),
    CORRECTED_ENDING,
    "the Video save is confirmed and shown",
  );

  const postLoaded = waitForRevisions(h.page, topic.id, "Post", "GET");
  await kindButton(h, "Post").click();
  await postLoaded;
  const postRegion = reviewRegion(h, "Post", 1);
  await postRegion.waitFor();
  const postRow = rowOf(h, postHead);
  assert.equal(await postRow.count(), 1, "the companion Post head is unchanged");
  assert.equal(
    (await postRow.locator('[data-role="entry-status"]').textContent()).trim(),
    "Approved",
    "the companion Post retains Approved",
  );
  assert.equal(
    (await reviewPart(postRegion, "review-primary")).trim(),
    "Approved",
    "the Post Private review still reads Approved",
  );
  assert.equal(
    h.requests.filter(
      (entry) =>
        entry.method === "POST" && entry.path === pathOf(topic.id, "Post"),
    ).length,
    0,
    "the Video save never writes the companion Post",
  );
});

// --- AC-14: the approved companion Post still downloads its Markdown ------

test("AC-14: the approved companion Post still downloads its original Markdown after the Video save", async (t) => {
  const topic = both(1, "Companion post download isolation", "Color");
  const originalMarkdown = "# Original companion markdown";
  const views = {
    [`${topic.id}:Post`]: approvedPostView(topic, {
      revision: 611,
      text: originalMarkdown,
    }),
    [`${topic.id}:Video`]: exampleVideoView(topic, {
      revision: 612,
      editorial: approved(),
    }),
  };
  const h = await openOutputs(t, { active: [topic], views }, topic.id, "Video");
  await editor(h).waitFor();
  await editEnding(h, CORRECTED_ENDING);
  await waitForSaveEnabled(h);
  const saved = waitForRevisions(h.page, topic.id, "Video", "POST");
  await saveButton(h).click();
  const response = await saved;
  assert.equal(response.status(), 201);
  const savedHead = (await response.json()).data.history[0];
  await waitForSaveSettled(h);
  const videoRegion = reviewRegion(h, "Video", savedHead.revision.version);
  await videoRegion.waitFor();
  assert.equal(
    await savedScenes(videoRegion).count(),
    5,
    "the saved Video revision renders its scenes",
  );

  const postLoaded = waitForRevisions(h.page, topic.id, "Post", "GET");
  await kindButton(h, "Post").click();
  await postLoaded;
  await h
    .outputs()
    .locator('[data-role="post-download-actions"]')
    .waitFor();

  const downloadPromise = h.page.waitForEvent("download");
  const verified = waitForRevisions(h.page, topic.id, "Post", "GET");
  await h
    .outputs()
    .getByRole("button", { name: "Markdown", exact: true })
    .click();
  await verified;
  const download = await downloadPromise;
  assert.equal(
    download.suggestedFilename(),
    `topic-${topic.id}-post-r1.md`,
    "the original Markdown export is offered",
  );
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  assert.equal(
    Buffer.concat(chunks).toString("utf8"),
    originalMarkdown,
    "the original saved Markdown is unchanged",
  );
});
