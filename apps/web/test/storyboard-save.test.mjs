// Browser scenarios for US-005: save eligible Video storyboards through the
// guarded revisions path and reconcile reloads, conflicts and uncertain
// writes. Each scenario drives the built Next app on a free loopback port and
// answers /api/topics requests from the shared studio fixture.
import test from "node:test";
import assert from "node:assert/strict";
import {
  studio,
  id,
  video,
  both,
  choice,
  ok,
  httpError,
  revisionId,
  revisionEntry,
  revisionView,
  snapshotId,
  settled,
} from "./outputs-browser.mjs";
import { STORYBOARD_PREFIX } from "../app/storyboard.ts";

const payload =
  '{"style":"Color","scenes":[{"seconds":4,"line":"How much smaller?","caption":"Smaller?","note":""},{"seconds":6,"line":"Start with 1,000 KB.","caption":"1,000 KB","note":""},{"seconds":6,"line":"Convert to 600 KB.","caption":"600 KB","note":""},{"seconds":7,"line":"That saves 400 KB.","caption":"40% saved","note":"Pause"},{"seconds":7,"line":"Check the image quality.","caption":"Check quality","note":""}]}';
const encodedExample = `${STORYBOARD_PREFIX}${payload}`;
const encodedSimpleExample = encodedExample.replace(
  '"style":"Color"',
  '"style":"Simple"',
);

const SCENE_NAMES = ["Hook", "Setup", "Change", "Result", "Takeaway"];
const EXAMPLE_SCENES = JSON.parse(payload).scenes;

const pathOf = (topicId, kind) =>
  `/api/topics/${topicId}/outputs/${kind}/revisions`;

const waitForResponse = (page, topicId, kind, method = "GET") =>
  page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === pathOf(topicId, kind) &&
      response.request().method() === method
    );
  });

const waitForRequest = (page, topicId, kind, method = "POST") =>
  page.waitForRequest((request) => {
    const url = new URL(request.url());
    return (
      url.pathname === pathOf(topicId, kind) && request.method() === method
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

/** One Video head carrying the complete File Format example. */
function exampleVideoView(topic, revision = 401) {
  return revisionView(topic.id, "Video", {
    history: [
      revisionEntry({
        topicId: topic.id,
        kind: "Video",
        version: 1,
        briefVersion: 1,
        text: encodedExample,
        revision,
      }),
    ],
    choices: [choice(1)],
  });
}

/** A returned Video view with an arbitrary topic, kind, text and brief. */
function videoHeadView({
  topicId,
  kind = "Video",
  text,
  snapshot = 1,
  revision = 701,
  version = 1,
  briefVersion = 1,
}) {
  return revisionView(topicId, kind, {
    history: [
      revisionEntry({
        topicId,
        kind,
        version,
        briefVersion,
        text,
        snapshot,
        revision,
      }),
    ],
    choices: [choice(snapshot, briefVersion)],
  });
}

/** Open Outputs on one topic and switch to the requested kind if needed. */
async function openOutputsOn(t, options, topicId, kind) {
  const h = await studio(t, options);
  h.page.setDefaultTimeout(10000);
  const active = options.active ?? [];
  await h.waitForCollection(active.map((topic) => topic.id));
  const topic = active.find((entry) => entry.id === topicId);
  const first = topic.format === "Both" ? "Post" : topic.format;
  const initial = waitForResponse(h.page, topicId, first, "GET");
  await h.openOutputs(topicId);
  await initial;
  if (kind !== first) {
    const switched = waitForResponse(h.page, topicId, kind, "GET");
    await h
      .outputs()
      .locator('[data-role="outputs-kinds"] button', { hasText: kind })
      .click();
    await switched;
  }
  await h.page.waitForFunction(() => {
    const root = document.querySelector('[data-role="outputs"]');
    return root !== null && !root.textContent?.includes("Loading revisions…");
  });
  return h;
}

const editor = (h) => h.outputs().locator('[data-role="storyboard-editor"]');
const treatment = (h) =>
  h.outputs().locator('[data-role="storyboard-treatment"]');
const field = (h, role) => h.outputs().locator(`[data-role="${role}"]`);
const saveButton = (h) => h.outputs().locator('[data-role="outputs-save"]');
const saveError = (h) => h.outputs().locator('[data-role="outputs-save-error"]');
const briefSelect = (h) => h.outputs().locator('[data-role="outputs-brief"]');
const draftArea = (h) => h.outputs().locator('[data-role="outputs-draft"]');
const historyRows = (h) =>
  h.outputs().locator('[data-role="outputs-history"] > li');
const reloadOutputs = (h) =>
  h.outputs().getByRole("button", { name: "Reload drafts", exact: true });
const backToTopic = (h) =>
  h.outputs().getByRole("button", { name: "Back to topic", exact: true });
const kindButton = (h, kind) =>
  h
    .outputs()
    .locator('[data-role="outputs-kinds"] button')
    .filter({ hasText: new RegExp(`^${kind}$`) });

const postsOf = (h) => h.requests.filter((entry) => entry.method === "POST");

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

async function selectTreatment(h, style) {
  await treatment(h).selectOption(style);
  await h.page.waitForFunction(
    (expected) =>
      document.querySelector('[data-role="storyboard-treatment"]')?.value ===
      expected,
    style,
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

async function readAllScenes(h) {
  const read = {};
  for (const name of SCENE_NAMES) {
    await selectScene(h, name);
    read[name] = {
      seconds: await field(h, "scene-seconds").inputValue(),
      line: await field(h, "scene-line").inputValue(),
      caption: await field(h, "scene-caption").inputValue(),
      note: await field(h, "scene-note").inputValue(),
    };
  }
  return read;
}

function fieldsOf(scenes) {
  return Object.fromEntries(
    SCENE_NAMES.map((name, index) => [
      name,
      {
        seconds: String(scenes[index].seconds),
        line: scenes[index].line,
        caption: scenes[index].caption,
        note: scenes[index].note,
      },
    ]),
  );
}

/** Try to submit through any route a disabled Save might still take. */
async function attemptSave(h) {
  await saveButton(h)
    .click({ force: true, timeout: 500 })
    .catch(() => null);
  await h.page.evaluate(() => {
    document
      .querySelector('[data-role="outputs-save"]')
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await h.page.waitForTimeout(200);
}

async function waitForSaveSettled(h) {
  await h.page.waitForFunction(
    () =>
      !document
        .querySelector('[data-role="outputs"]')
        ?.textContent?.includes("Saving revision…"),
  );
}

async function waitForSaveEnabled(h) {
  await h.page.waitForFunction(
    () => document.querySelector('[data-role="outputs-save"]')?.disabled === false,
  );
}

async function waitForSaveDisabled(h) {
  await h.page.waitForFunction(
    () => document.querySelector('[data-role="outputs-save"]')?.disabled === true,
  );
}

// --- AC-1: first explicit save with no head posts the example -------------

test("AC-1: with no head the first explicit Save posts {snapshotId:S1, expectedHeadId:null, text:encodedExample}", async (t) => {
  const topic = video(1, "No head first save", "Color");
  const views = {
    [`${topic.id}:Video`]: revisionView(topic.id, "Video", {
      choices: [choice(2), choice(1)],
    }),
  };
  const h = await openOutputsOn(
    t,
    { active: [topic], views },
    topic.id,
    "Video",
  );
  await draftArea(h).waitFor();
  await h
    .outputs()
    .getByRole("button", { name: "Start storyboard", exact: true })
    .click();
  await editor(h).waitFor();
  await fillExampleText(h);
  await briefSelect(h).selectOption(snapshotId(1));
  await waitForSaveEnabled(h);

  const saved = waitForResponse(h.page, topic.id, "Video", "POST");
  await saveButton(h).click();
  assert.equal((await saved).status(), 201);

  const posts = postsOf(h);
  assert.equal(posts.length, 1, "exactly one Video POST is issued");
  assert.equal(posts[0].path, pathOf(topic.id, "Video"));
  assert.deepEqual(JSON.parse(posts[0].body), {
    snapshotId: snapshotId(1),
    expectedHeadId: null,
    text: encodedExample,
  });
});

// --- AC-2: a Both topic saves Video against V1 and S2 ---------------------

test("AC-2: with Video head V1 and a Post head on Both, saving Simple against S2 posts encodedSimpleExample", async (t) => {
  const topic = both(1, "Both save topic", "Color");
  const postHead = revisionId(202);
  const videoHead = revisionId(301);
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [
        revisionEntry({
          topicId: topic.id,
          kind: "Post",
          version: 1,
          briefVersion: 1,
          text: "Companion post",
          revision: 202,
        }),
      ],
      choices: [choice(2), choice(1)],
    }),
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
      choices: [choice(2), choice(1)],
    }),
  };
  const h = await openOutputsOn(
    t,
    { active: [topic], views },
    topic.id,
    "Video",
  );
  await editor(h).waitFor();
  assert.equal(await briefSelect(h).inputValue(), snapshotId(2));
  await selectTreatment(h, "Simple");
  await waitForSaveEnabled(h);

  const saved = waitForResponse(h.page, topic.id, "Video", "POST");
  await saveButton(h).click();
  assert.equal((await saved).status(), 201);

  const posts = postsOf(h);
  assert.equal(posts.length, 1, "only the Video save is issued");
  assert.equal(posts[0].path, pathOf(topic.id, "Video"));
  assert.deepEqual(JSON.parse(posts[0].body), {
    snapshotId: snapshotId(2),
    expectedHeadId: videoHead,
    text: encodedSimpleExample,
  });
  assert.ok(
    !posts.some((entry) => entry.path === pathOf(topic.id, "Post")),
    "the companion Post is never written",
  );

  await waitForSaveSettled(h);
  const postLoaded = waitForResponse(h.page, topic.id, "Post", "GET");
  await kindButton(h, "Post").click();
  await postLoaded;
  const postRows = h.outputs().locator('[data-role="outputs-history"] > li');
  await postRows.first().waitFor();
  assert.equal(await postRows.first().getAttribute("data-revision-id"), postHead);
  await h
    .outputs()
    .locator('[data-role="outputs-history"]')
    .getByText("Companion post", { exact: true })
    .waitFor();
});

// --- AC-3: no eligible brief prevents Save --------------------------------

test("AC-3: no eligible brief prevents Save", async (t) => {
  const topic = video(1, "No eligible brief storyboard", "Color");
  const view = exampleVideoView(topic, 401);
  const views = { [`${topic.id}:Video`]: view };
  const h = await openOutputsOn(
    t,
    { active: [topic], views },
    topic.id,
    "Video",
  );
  await editor(h).waitFor();
  await waitForSaveEnabled(h);

  h.fixture.setView(topic.id, "Video", { ...view, choices: [] });
  const reloaded = waitForResponse(h.page, topic.id, "Video", "GET");
  await reloadOutputs(h).click();
  await reloaded;
  await h
    .outputs()
    .getByText("Confirm the brief to start writing.", { exact: true })
    .waitFor();
  await waitForSaveDisabled(h);
  assert.equal(await briefSelect(h).count(), 0, "no brief choice is offered");

  await attemptSave(h);
  assert.equal(postsOf(h).length, 0, "no revision POST is issued");
});

// --- AC-4: invalid scenes or oversize prevent any POST --------------------

async function openInvalidCase(t, title) {
  const topic = video(1, title, "Color");
  const views = { [`${topic.id}:Video`]: exampleVideoView(topic, 401) };
  const h = await openOutputsOn(
    t,
    { active: [topic], views },
    topic.id,
    "Video",
  );
  await editor(h).waitFor();
  await waitForSaveEnabled(h);
  return h;
}

test("AC-4: an invalid duration prevents a revision POST", async (t) => {
  const h = await openInvalidCase(t, "Invalid duration storyboard");
  await selectScene(h, "Result");
  await fillField(h, "scene-seconds", "0");
  await h
    .outputs()
    .locator(
      '[data-role="storyboard-issue"][data-field="seconds"][data-beat="Result"]',
    )
    .waitFor();
  await waitForSaveDisabled(h);
  await attemptSave(h);
  assert.equal(postsOf(h).length, 0);
});

test("AC-4: a missing spoken line prevents a revision POST", async (t) => {
  const h = await openInvalidCase(t, "Missing line storyboard");
  await selectScene(h, "Setup");
  await fillField(h, "scene-line", "");
  const issue = h
    .outputs()
    .locator(
      '[data-role="storyboard-issue"][data-field="line"][data-beat="Setup"]',
    );
  await issue.waitFor();
  assert.match((await issue.textContent()) ?? "", /spoken line/i);
  await waitForSaveDisabled(h);
  await attemptSave(h);
  assert.equal(postsOf(h).length, 0);
});

test("AC-4: a blank caption prevents a revision POST", async (t) => {
  const h = await openInvalidCase(t, "Blank caption storyboard");
  await selectScene(h, "Change");
  await fillField(h, "scene-caption", "");
  await h
    .outputs()
    .locator(
      '[data-role="storyboard-issue"][data-field="caption"][data-beat="Change"]',
    )
    .waitFor();
  await waitForSaveDisabled(h);
  await attemptSave(h);
  assert.equal(postsOf(h).length, 0);
});

test("AC-4: an oversized document prevents a revision POST", async (t) => {
  const h = await openInvalidCase(t, "Oversized storyboard");
  await selectScene(h, "Takeaway");
  await fillField(h, "scene-note", "x".repeat(4001));
  const issue = h
    .outputs()
    .locator('[data-role="storyboard-issue"][data-field="document"]');
  await issue.waitFor();
  assert.match((await issue.textContent()) ?? "", /4,000/);
  await waitForSaveDisabled(h);
  await attemptSave(h);
  assert.equal(postsOf(h).length, 0);
});

// --- AC-5: unchanged head text against the same brief sends nothing -------

test("AC-5: saving unchanged head text against the same snapshot sends nothing", async (t) => {
  const topic = video(1, "Unchanged head storyboard", "Color");
  const views = { [`${topic.id}:Video`]: exampleVideoView(topic, 401) };
  const h = await openOutputsOn(
    t,
    { active: [topic], views },
    topic.id,
    "Video",
  );
  await editor(h).waitFor();
  await waitForSaveEnabled(h);

  await saveButton(h).click();
  await h.page.waitForTimeout(300);
  assert.equal(
    postsOf(h).length,
    0,
    "clean head text against its own brief sends nothing",
  );

  // Even a dirty board that serializes back to the head text is suppressed.
  await selectTreatment(h, "Simple");
  await selectTreatment(h, "Color");
  await waitForSaveEnabled(h);
  await saveButton(h).click();
  await h.page.waitForTimeout(300);
  assert.equal(
    postsOf(h).length,
    0,
    "unchanged serialized text with the same brief sends nothing",
  );
  assert.equal(await historyRows(h).count(), 1);
});

// --- AC-6: two immediate activations issue one POST -----------------------

test("AC-6: two immediate Save activations issue one POST", async (t) => {
  const topic = video(1, "Double activation storyboard", "Color");
  const views = { [`${topic.id}:Video`]: exampleVideoView(topic, 401) };
  const gate = Promise.withResolvers();
  try {
    const h = await openOutputsOn(
      t,
      {
        active: [topic],
        views,
        intercept: async ({ route, request, url, fixture }) => {
          if (
            request.method() === "POST" &&
            url.pathname === pathOf(topic.id, "Video")
          ) {
            const saved = fixture.save(
              topic.id,
              "Video",
              JSON.parse(request.postData()),
            );
            await gate.promise;
            await route.fulfill(ok(saved.view, 201));
            return true;
          }
          return false;
        },
      },
      topic.id,
      "Video",
    );
    await editor(h).waitFor();
    await selectTreatment(h, "Simple");
    await waitForSaveEnabled(h);

    const requested = waitForRequest(h.page, topic.id, "Video", "POST");
    const posted = waitForResponse(h.page, topic.id, "Video", "POST");
    await saveButton(h).click();
    await requested;

    await saveButton(h)
      .click({ force: true, timeout: 500 })
      .catch(() => null);
    await h.page.evaluate(() => {
      document
        .querySelector('[data-role="outputs-save"]')
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await h.page.waitForTimeout(250);
    assert.equal(postsOf(h).length, 1, "no second POST while pending");

    gate.resolve();
    assert.equal((await posted).status(), 201);
    await waitForSaveSettled(h);
    assert.equal(postsOf(h).length, 1, "still one POST after it settles");
  } finally {
    gate.resolve();
  }
});

// --- AC-7: the storyboard cannot be edited while saving -------------------

test("AC-7: while Save is pending the storyboard cannot be edited", async (t) => {
  const topic = video(1, "Pending storyboard edit", "Color");
  const views = { [`${topic.id}:Video`]: exampleVideoView(topic, 401) };
  const gate = Promise.withResolvers();
  try {
    const h = await openOutputsOn(
      t,
      {
        active: [topic],
        views,
        intercept: async ({ route, request, url, fixture }) => {
          if (
            request.method() === "POST" &&
            url.pathname === pathOf(topic.id, "Video")
          ) {
            const saved = fixture.save(
              topic.id,
              "Video",
              JSON.parse(request.postData()),
            );
            await gate.promise;
            await route.fulfill(ok(saved.view, 201));
            return true;
          }
          return false;
        },
      },
      topic.id,
      "Video",
    );
    await editor(h).waitFor();
    await selectTreatment(h, "Simple");
    await waitForSaveEnabled(h);

    const requested = waitForRequest(h.page, topic.id, "Video", "POST");
    const posted = waitForResponse(h.page, topic.id, "Video", "POST");
    await saveButton(h).click();
    await requested;
    await h.page.waitForFunction(
      () =>
        document.querySelector('[data-role="storyboard-treatment"]')?.disabled ===
        true,
    );

    assert.equal(await treatment(h).isDisabled(), true, "treatment locked");
    assert.equal(
      await h
        .outputs()
        .locator('[data-role="storyboard-scene-tab"]')
        .first()
        .isDisabled(),
      true,
      "scene tabs locked",
    );
    for (const role of [
      "scene-seconds",
      "scene-line",
      "scene-caption",
      "scene-note",
    ]) {
      assert.equal(
        await field(h, role).isDisabled(),
        true,
        `${role} is disabled while saving`,
      );
    }
    assert.equal(await saveButton(h).isDisabled(), true);

    gate.resolve();
    assert.equal((await posted).status(), 201);
    await h.page.waitForFunction(
      () =>
        document.querySelector('[data-role="storyboard-treatment"]')?.disabled ===
        false,
    );
    assert.equal(await field(h, "scene-caption").isDisabled(), false);
  } finally {
    gate.resolve();
  }
});

// --- AC-8: reopening after a successful save restores every saved field ---

test("AC-8: reopening after a successful save restores every saved scene field and treatment", async (t) => {
  const topic = video(1, "Reopen saved storyboard", "Color");
  const views = { [`${topic.id}:Video`]: exampleVideoView(topic, 401) };
  const h = await openOutputsOn(
    t,
    { active: [topic], views },
    topic.id,
    "Video",
  );
  await editor(h).waitFor();

  const scenes = EXAMPLE_SCENES.map((scene) => ({ ...scene }));
  scenes[3] = {
    seconds: 9,
    line: "That saves 400 KB in total.",
    caption: "400 KB saved",
    note: "Pause on the save",
  };
  scenes[1].caption = "Start with 1,000 KB";

  await selectTreatment(h, "Simple");
  await selectScene(h, "Result");
  await fillField(h, "scene-seconds", "9");
  await fillField(h, "scene-line", scenes[3].line);
  await fillField(h, "scene-caption", scenes[3].caption);
  await fillField(h, "scene-note", scenes[3].note);
  await selectScene(h, "Setup");
  await fillField(h, "scene-caption", scenes[1].caption);
  await waitForSaveEnabled(h);

  const saved = waitForResponse(h.page, topic.id, "Video", "POST");
  await saveButton(h).click();
  assert.equal((await saved).status(), 201);
  await waitForSaveSettled(h);

  const dialogs = dialogControl(h.page, { accept: false });
  await backToTopic(h).click();
  await h.page.waitForFunction(
    () => document.querySelector('[data-role="outputs"]') === null,
  );
  assert.deepEqual(dialogs.messages, [], "a successful save leaves no dirty prompt");

  const reopened = waitForResponse(h.page, topic.id, "Video", "GET");
  await h
    .detail()
    .getByRole("button", { name: "Outputs", exact: true })
    .click();
  await reopened;
  await editor(h).waitFor();
  assert.equal(
    await treatment(h).inputValue(),
    "Simple",
    "the saved treatment is restored",
  );
  assert.deepEqual(
    await readAllScenes(h),
    fieldsOf(scenes),
    "every saved scene field is restored",
  );
});

test("AC-8: a saved multiline caption and delivery note keep their line breaks through edit, save and reopen", async (t) => {
  const topic = video(1, "Multiline storyboard fields", "Color");
  const scenes = EXAMPLE_SCENES.map((scene) => ({ ...scene }));
  scenes[3] = {
    ...scenes[3],
    caption: "40%\nsaved",
    note: "Pause\nfor effect",
  };
  const multilineText = `${STORYBOARD_PREFIX}${JSON.stringify({
    style: "Color",
    scenes,
  })}`;
  const views = {
    [`${topic.id}:Video`]: revisionView(topic.id, "Video", {
      history: [
        revisionEntry({
          topicId: topic.id,
          kind: "Video",
          version: 1,
          briefVersion: 1,
          text: multilineText,
          revision: 401,
        }),
      ],
      choices: [choice(1)],
    }),
  };
  const h = await openOutputsOn(
    t,
    { active: [topic], views },
    topic.id,
    "Video",
  );
  await editor(h).waitFor();
  await selectScene(h, "Result");
  assert.equal(
    await field(h, "scene-caption").evaluate((el) => el.tagName),
    "TEXTAREA",
    "the caption uses a multiline control",
  );
  assert.equal(
    await field(h, "scene-note").evaluate((el) => el.tagName),
    "TEXTAREA",
    "the delivery note uses a multiline control",
  );
  assert.equal(
    await field(h, "scene-caption").inputValue(),
    "40%\nsaved",
    "the saved caption line break is displayed",
  );
  assert.equal(
    await field(h, "scene-note").inputValue(),
    "Pause\nfor effect",
    "the saved note line break is displayed",
  );

  await fillField(h, "scene-caption", "42%\nsaved");
  await fillField(h, "scene-note", "Pause\non the save");
  await waitForSaveEnabled(h);
  const saved = waitForResponse(h.page, topic.id, "Video", "POST");
  await saveButton(h).click();
  assert.equal((await saved).status(), 201);
  await waitForSaveSettled(h);

  const posts = postsOf(h);
  assert.equal(posts.length, 1);
  const posted = JSON.parse(posts[0].body);
  const postedDoc = JSON.parse(posted.text.slice(STORYBOARD_PREFIX.length));
  assert.equal(
    postedDoc.scenes[3].caption,
    "42%\nsaved",
    "the submitted document keeps the edited caption newline",
  );
  assert.equal(
    postedDoc.scenes[3].note,
    "Pause\non the save",
    "the submitted document keeps the edited note newline",
  );

  const dialogs = dialogControl(h.page, { accept: false });
  await backToTopic(h).click();
  await h.page.waitForFunction(
    () => document.querySelector('[data-role="outputs"]') === null,
  );
  assert.deepEqual(
    dialogs.messages,
    [],
    "a successful save leaves no dirty prompt",
  );

  const reopened = waitForResponse(h.page, topic.id, "Video", "GET");
  await h
    .detail()
    .getByRole("button", { name: "Outputs", exact: true })
    .click();
  await reopened;
  await editor(h).waitFor();
  await selectScene(h, "Result");
  assert.equal(
    await field(h, "scene-caption").inputValue(),
    "42%\nsaved",
    "the reopened caption keeps its line break",
  );
  assert.equal(
    await field(h, "scene-note").inputValue(),
    "Pause\non the save",
    "the reopened note keeps its line break",
  );
});

// --- AC-9: a clean board clears when a newer plain head arrives -----------

test("AC-9: reloading a clean board after a newer plain head removes the stale board editor", async (t) => {
  const topic = video(1, "Stale clean board", "Color");
  const views = { [`${topic.id}:Video`]: exampleVideoView(topic, 401) };
  const h = await openOutputsOn(
    t,
    { active: [topic], views },
    topic.id,
    "Video",
  );
  await editor(h).waitFor();
  await selectTreatment(h, "Simple");
  await waitForSaveEnabled(h);

  const saved = waitForResponse(h.page, topic.id, "Video", "POST");
  await saveButton(h).click();
  assert.equal((await saved).status(), 201);
  await waitForSaveSettled(h);
  assert.equal(await treatment(h).inputValue(), "Simple");

  h.fixture.setView(
    topic.id,
    "Video",
    revisionView(topic.id, "Video", {
      history: [
        revisionEntry({
          topicId: topic.id,
          kind: "Video",
          version: 2,
          briefVersion: 1,
          text: "Newer plain Video head",
          revision: 402,
        }),
      ],
      choices: [choice(1)],
    }),
  );
  const reloaded = waitForResponse(h.page, topic.id, "Video", "GET");
  await reloadOutputs(h).click();
  await reloaded;
  await h.page.waitForFunction(
    () => document.querySelector('[data-role="storyboard-editor"]') === null,
  );
  assert.equal(await editor(h).count(), 0, "the stale board editor is gone");
  await draftArea(h).waitFor();
  assert.equal(await draftArea(h).isEditable(), true);
  await h
    .outputs()
    .getByText("Newer plain Video head", { exact: true })
    .waitFor();
});

test("AC-9: a confirmed discard after a failed save hydrates the refreshed head instead of the stale board", async (t) => {
  const topic = both(1, "Discarded stale board", "Color");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [
        revisionEntry({
          topicId: topic.id,
          kind: "Post",
          version: 1,
          briefVersion: 1,
          text: "Companion post",
          revision: 201,
        }),
      ],
      choices: [choice(1)],
    }),
    [`${topic.id}:Video`]: exampleVideoView(topic, 401),
  };
  let failed = false;
  const h = await openOutputsOn(
    t,
    {
      active: [topic],
      views,
      intercept: async ({ route, request, url }) => {
        if (
          !failed &&
          request.method() === "POST" &&
          url.pathname === pathOf(topic.id, "Video")
        ) {
          failed = true;
          await route.fulfill(httpError(409));
          return true;
        }
        return false;
      },
    },
    topic.id,
    "Video",
  );
  await editor(h).waitFor();
  await selectTreatment(h, "Simple");
  await waitForSaveEnabled(h);
  await saveButton(h).click();
  await saveError(h).waitFor();
  assert.equal(postsOf(h).length, 1);

  // Switching to Post confirms the discard, resetting the Video board to its
  // confirmed head while the retry block stays pending.
  const dialogs = dialogControl(h.page, { accept: true });
  const postLoaded = waitForResponse(h.page, topic.id, "Post", "GET");
  await kindButton(h, "Post").click();
  await postLoaded;
  assert.equal(
    dialogs.messages.length,
    1,
    "the dirty board asked before discarding",
  );
  assert.match(dialogs.messages[0], /discard/i);
  await draftArea(h).waitFor();

  const freshScenes = EXAMPLE_SCENES.map((scene) => ({ ...scene }));
  freshScenes[3] = { ...freshScenes[3], caption: "Fresh head caption" };
  const freshText = `${STORYBOARD_PREFIX}${JSON.stringify({
    style: "Simple",
    scenes: freshScenes,
  })}`;
  h.fixture.setView(
    topic.id,
    "Video",
    revisionView(topic.id, "Video", {
      history: [
        revisionEntry({
          topicId: topic.id,
          kind: "Video",
          version: 2,
          briefVersion: 1,
          snapshot: 1,
          text: freshText,
          revision: 402,
        }),
      ],
      choices: [choice(1)],
    }),
  );

  // Returning to Video loads the newer head and hydrates the clean board even
  // though the failed save's retry block remains until a manual Reload.
  const videoLoaded = waitForResponse(h.page, topic.id, "Video", "GET");
  await kindButton(h, "Video").click();
  await videoLoaded;
  await settled(h.page);
  await editor(h).waitFor();
  assert.equal(
    await treatment(h).inputValue(),
    "Simple",
    "the refreshed treatment is shown",
  );
  await selectScene(h, "Result");
  assert.equal(
    await field(h, "scene-caption").inputValue(),
    "Fresh head caption",
    "the refreshed saved scene is shown",
  );
  assert.equal(
    await saveButton(h).isDisabled(),
    true,
    "the retry block still holds Save",
  );
  await h
    .outputs()
    .locator('[data-role="outputs-save-blocked"]')
    .waitFor();

  const reloaded = waitForResponse(h.page, topic.id, "Video", "GET");
  await reloadOutputs(h).click();
  await reloaded;
  await h.page.waitForFunction(
    () => document.querySelector('[data-role="outputs-save-blocked"]') === null,
  );
  assert.equal(
    await treatment(h).inputValue(),
    "Simple",
    "the refreshed board survives the manual Reload",
  );
  await selectScene(h, "Result");
  assert.equal(
    await field(h, "scene-caption").inputValue(),
    "Fresh head caption",
    "the discarded stale board does not replace the refreshed one",
  );
  await waitForSaveEnabled(h);

  await saveButton(h).click();
  await h.page.waitForTimeout(300);
  assert.equal(
    postsOf(h).length,
    1,
    "the refreshed clean board is not re-posted as stale work",
  );
});

// --- AC-10: rejected, lost, malformed or mismatched responses block ------

const ac10Cases = [
  {
    name: "a rejected save",
    respond: async ({ route }) => route.fulfill(httpError(503)),
  },
  {
    name: "a lost save response",
    respond: async ({ route }) => route.abort("failed"),
  },
  {
    name: "malformed JSON",
    respond: async ({ route }) =>
      route.fulfill({
        status: 201,
        contentType: "application/json",
        body: "{",
      }),
  },
  {
    name: "a rejected envelope",
    respond: async ({ route }) =>
      route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({ ret: -1, data: null }),
      }),
  },
  {
    name: "a response for the wrong topic",
    respond: async ({ route }) =>
      route.fulfill(
        ok(
          videoHeadView({
            topicId: id(999),
            text: encodedSimpleExample,
            snapshot: 1,
            revision: 701,
          }),
          201,
        ),
      ),
  },
  {
    name: "a response for the wrong kind",
    respond: async ({ route, topic }) =>
      route.fulfill(
        ok(
          videoHeadView({
            topicId: topic.id,
            kind: "Post",
            text: encodedSimpleExample,
            snapshot: 1,
            revision: 702,
          }),
          201,
        ),
      ),
  },
  {
    name: "a response with the wrong text",
    respond: async ({ route, topic }) =>
      route.fulfill(
        ok(
          videoHeadView({
            topicId: topic.id,
            text: encodedExample,
            snapshot: 1,
            revision: 703,
          }),
          201,
        ),
      ),
  },
  {
    name: "a response with the wrong brief",
    respond: async ({ route, topic }) =>
      route.fulfill(
        ok(
          videoHeadView({
            topicId: topic.id,
            text: encodedSimpleExample,
            snapshot: 2,
            revision: 704,
          }),
          201,
        ),
      ),
  },
];

for (const saveCase of ac10Cases) {
  test(`AC-10: ${saveCase.name} blocks further submissions pending manual reload`, async (t) => {
    const topic = video(1, `AC-10 ${saveCase.name}`, "Color");
    const views = { [`${topic.id}:Video`]: exampleVideoView(topic, 401) };
    let handled = false;
    const h = await openOutputsOn(
      t,
      {
        active: [topic],
        views,
        intercept: async ({ route, request, url, topic: ignored }) => {
          if (
            !handled &&
            request.method() === "POST" &&
            url.pathname === pathOf(topic.id, "Video")
          ) {
            handled = true;
            await saveCase.respond({ route, request, url, topic });
            return true;
          }
          return false;
        },
      },
      topic.id,
      "Video",
    );
    await editor(h).waitFor();
    await selectTreatment(h, "Simple");
    await waitForSaveEnabled(h);

    await saveButton(h).click();
    await saveError(h).waitFor();
    assert.match(
      (await saveError(h).textContent()) ?? "",
      /could not save/i,
      "the failure is visible",
    );
    await waitForSaveDisabled(h);
    assert.equal(
      await treatment(h).inputValue(),
      "Simple",
      "the draft is preserved",
    );
    assert.equal(postsOf(h).length, 1, "one POST was attempted");
    assert.equal(await historyRows(h).count(), 1, "history is unchanged");
    assert.equal(
      await historyRows(h).first().getAttribute("data-revision-id"),
      revisionId(401),
      "the confirmed head is still the only row",
    );

    await attemptSave(h);
    assert.equal(
      postsOf(h).length,
      1,
      "no further submission is allowed until a manual reload",
    );
  });
}

// --- AC-11: manual reload after failure keeps dirty drafts ----------------

test("AC-11: manual reload after failure keeps the draft dirty for a different head", async (t) => {
  const topic = video(1, "Recovery different head", "Color");
  const views = { [`${topic.id}:Video`]: exampleVideoView(topic, 401) };
  const h = await openOutputsOn(
    t,
    {
      active: [topic],
      views,
      intercept: async ({ route, request, url }) => {
        if (
          request.method() === "POST" &&
          url.pathname === pathOf(topic.id, "Video")
        ) {
          await route.fulfill(httpError(409));
          return true;
        }
        return false;
      },
    },
    topic.id,
    "Video",
  );
  await editor(h).waitFor();
  await selectTreatment(h, "Simple");
  await selectScene(h, "Result");
  await fillField(h, "scene-caption", "Unsaved draft caption");
  await waitForSaveEnabled(h);

  await saveButton(h).click();
  await saveError(h).waitFor();
  assert.equal(postsOf(h).length, 1);

  h.fixture.setView(
    topic.id,
    "Video",
    videoHeadView({
      topicId: topic.id,
      text: "Different confirmed head",
      snapshot: 1,
      revision: 402,
      version: 2,
    }),
  );
  const reloaded = waitForResponse(h.page, topic.id, "Video", "GET");
  await reloadOutputs(h).click();
  await reloaded;
  await h
    .outputs()
    .getByText("Different confirmed head", { exact: true })
    .waitFor();
  await h
    .page
    .waitForFunction(
      () => document.querySelector('[data-role="outputs-save-error"]') === null,
    );

  assert.equal(await treatment(h).inputValue(), "Simple", "draft treatment kept");
  await selectScene(h, "Result");
  assert.equal(
    await field(h, "scene-caption").inputValue(),
    "Unsaved draft caption",
    "draft scene fields are kept",
  );

  const dialogs = dialogControl(h.page, { accept: false });
  await backToTopic(h).click();
  await h.page.waitForTimeout(200);
  assert.equal(dialogs.messages.length, 1, "the kept draft is still dirty");
  assert.match(dialogs.messages[0], /discard/i);
  assert.equal(await h.outputs().isVisible(), true, "Outputs stays open");
});

test("AC-11: manual reload keeps the draft dirty for identical text on S1 when S2 was submitted", async (t) => {
  const topic = video(1, "Recovery identical text S1", "Color");
  const views = {
    [`${topic.id}:Video`]: revisionView(topic.id, "Video", {
      history: [
        revisionEntry({
          topicId: topic.id,
          kind: "Video",
          version: 1,
          briefVersion: 1,
          text: encodedExample,
          revision: 401,
        }),
      ],
      choices: [choice(2), choice(1)],
    }),
  };
  let submitted = null;
  const h = await openOutputsOn(
    t,
    {
      active: [topic],
      views,
      intercept: async ({ route, request, url }) => {
        if (
          submitted === null &&
          request.method() === "POST" &&
          url.pathname === pathOf(topic.id, "Video")
        ) {
          submitted = JSON.parse(request.postData());
          await route.fulfill(httpError(503));
          return true;
        }
        return false;
      },
    },
    topic.id,
    "Video",
  );
  await editor(h).waitFor();
  assert.equal(await briefSelect(h).inputValue(), snapshotId(2));

  // Dirty the board without changing its serialized content.
  await selectScene(h, "Hook");
  await fillField(h, "scene-line", "Temporary edit");
  await fillField(h, "scene-line", EXAMPLE_SCENES[0].line);
  await waitForSaveEnabled(h);

  await saveButton(h).click();
  await saveError(h).waitFor();
  assert.deepEqual(submitted, {
    snapshotId: snapshotId(2),
    expectedHeadId: revisionId(401),
    text: encodedExample,
  });

  const reloaded = waitForResponse(h.page, topic.id, "Video", "GET");
  await reloadOutputs(h).click();
  await reloaded;
  await h
    .page
    .waitForFunction(
      () => document.querySelector('[data-role="outputs-save-error"]') === null,
    );
  await waitForSaveEnabled(h);

  const dialogs = dialogControl(h.page, { accept: false });
  await backToTopic(h).click();
  await h.page.waitForTimeout(200);
  assert.equal(
    dialogs.messages.length,
    1,
    "a head on S1 does not confirm the S2 submission",
  );
  assert.match(dialogs.messages[0], /discard/i);
  assert.equal(await h.outputs().isVisible(), true, "Outputs stays open");
});

test("AC-11: an unsuccessful snapshot-only submission stays dirty after reload", async (t) => {
  const topic = video(1, "Snapshot-only failure", "Color");
  const views = {
    [`${topic.id}:Video`]: revisionView(topic.id, "Video", {
      history: [
        revisionEntry({
          topicId: topic.id,
          kind: "Video",
          version: 1,
          briefVersion: 2,
          text: encodedExample,
          revision: 401,
        }),
      ],
      choices: [choice(1, 2), choice(2, 1)],
    }),
  };
  let submitted = null;
  const h = await openOutputsOn(
    t,
    {
      active: [topic],
      views,
      intercept: async ({ route, request, url }) => {
        if (
          submitted === null &&
          request.method() === "POST" &&
          url.pathname === pathOf(topic.id, "Video")
        ) {
          submitted = JSON.parse(request.postData());
          await route.fulfill(httpError(409));
          return true;
        }
        return false;
      },
    },
    topic.id,
    "Video",
  );
  await editor(h).waitFor();
  assert.equal(
    await briefSelect(h).inputValue(),
    snapshotId(1),
    "the saved head's brief is selected first",
  );
  // Choose another eligible brief without editing any scene.
  await briefSelect(h).selectOption(snapshotId(2));
  await waitForSaveEnabled(h);
  await saveButton(h).click();
  await saveError(h).waitFor();
  assert.deepEqual(submitted, {
    snapshotId: snapshotId(2),
    expectedHeadId: revisionId(401),
    text: encodedExample,
  });
  assert.equal(postsOf(h).length, 1);

  const reloaded = waitForResponse(h.page, topic.id, "Video", "GET");
  await reloadOutputs(h).click();
  await reloaded;
  await h.page.waitForFunction(
    () => document.querySelector('[data-role="outputs-save-error"]') === null,
  );
  await editor(h).waitFor();

  const dialogs = dialogControl(h.page, { accept: false });
  await backToTopic(h).click();
  await h.page.waitForTimeout(200);
  assert.equal(
    dialogs.messages.length,
    1,
    "the unconfirmed snapshot-only submission is still dirty",
  );
  assert.match(dialogs.messages[0], /discard/i);
  assert.equal(await h.outputs().isVisible(), true, "Outputs stays open");
});

// --- AC-12: a reload matching a lost save clears the dirty prompt ---------

test("AC-12: a reload matching a lost save clears the dirty navigation prompt", async (t) => {
  const topic = video(1, "Lost matching save", "Color");
  const views = { [`${topic.id}:Video`]: exampleVideoView(topic, 401) };
  let submittedText = "";
  const h = await openOutputsOn(
    t,
    {
      active: [topic],
      views,
      intercept: async ({ route, request, url, fixture }) => {
        if (
          request.method() === "POST" &&
          url.pathname === pathOf(topic.id, "Video")
        ) {
          const payload = JSON.parse(request.postData());
          submittedText = payload.text;
          fixture.save(topic.id, "Video", payload);
          await route.abort("failed");
          return true;
        }
        return false;
      },
    },
    topic.id,
    "Video",
  );
  await editor(h).waitFor();
  await selectTreatment(h, "Simple");
  await waitForSaveEnabled(h);

  await saveButton(h).click();
  await saveError(h).waitFor();
  assert.equal(submittedText, encodedSimpleExample);
  assert.equal(postsOf(h).length, 1);

  const reloaded = waitForResponse(h.page, topic.id, "Video", "GET");
  await reloadOutputs(h).click();
  await reloaded;
  await h
    .page
    .waitForFunction(
      () => document.querySelector('[data-role="outputs-save-error"]') === null,
    );
  await waitForSaveEnabled(h);
  assert.equal(
    await treatment(h).inputValue(),
    "Simple",
    "the recovered board keeps the saved treatment",
  );

  const dialogs = dialogControl(h.page, { accept: false });
  await backToTopic(h).click();
  await h.page.waitForFunction(
    () => document.querySelector('[data-role="outputs"]') === null,
  );
  assert.deepEqual(
    dialogs.messages,
    [],
    "the matching reload cleared the dirty navigation prompt",
  );
  assert.equal(postsOf(h).length, 1, "no second POST is sent");
});

// --- AC-13: reload after an uncertain save sends no automatic POST --------

test("AC-13: reload after an uncertain save sends no automatic POST", async (t) => {
  const topic = video(1, "Uncertain save reload", "Color");
  const views = { [`${topic.id}:Video`]: exampleVideoView(topic, 401) };
  let handled = false;
  const h = await openOutputsOn(
    t,
    {
      active: [topic],
      views,
      intercept: async ({ route, request, url, fixture }) => {
        if (
          !handled &&
          request.method() === "POST" &&
          url.pathname === pathOf(topic.id, "Video")
        ) {
          handled = true;
          const payload = JSON.parse(request.postData());
          fixture.save(topic.id, "Video", payload);
          // The store persisted the save, but the response is mismatched.
          await route.fulfill(
            ok(
              videoHeadView({
                topicId: topic.id,
                text: encodedExample,
                snapshot: 1,
                revision: 799,
              }),
              201,
            ),
          );
          return true;
        }
        return false;
      },
    },
    topic.id,
    "Video",
  );
  await editor(h).waitFor();
  await selectTreatment(h, "Simple");
  await waitForSaveEnabled(h);

  await saveButton(h).click();
  await saveError(h).waitFor();
  assert.equal(postsOf(h).length, 1, "one uncertain POST was attempted");

  const reloaded = waitForResponse(h.page, topic.id, "Video", "GET");
  await reloadOutputs(h).click();
  await reloaded;
  await h
    .page
    .waitForFunction(
      () => document.querySelector('[data-role="outputs-save-error"]') === null,
    );
  await h.page.waitForTimeout(400);
  assert.equal(
    postsOf(h).length,
    1,
    "the reload confirms the head without replaying the POST",
  );
  assert.equal(await treatment(h).inputValue(), "Simple");
});

// --- AC-14: after conflict and reload a retry binds the refreshed head ----

test("AC-14: after conflict and reload an explicit retry binds to the refreshed Video head ID", async (t) => {
  const topic = video(1, "Conflict retry storyboard", "Color");
  const views = { [`${topic.id}:Video`]: exampleVideoView(topic, 401) };
  let attempts = 0;
  const h = await openOutputsOn(
    t,
    {
      active: [topic],
      views,
      intercept: async ({ route, request, url, fixture }) => {
        if (
          request.method() === "POST" &&
          url.pathname === pathOf(topic.id, "Video")
        ) {
          attempts += 1;
          if (attempts === 1) {
            fixture.setView(
              topic.id,
              "Video",
              videoHeadView({
                topicId: topic.id,
                text: "Conflict video head",
                snapshot: 1,
                revision: 402,
                version: 2,
              }),
            );
            await route.fulfill(httpError(409));
            return true;
          }
        }
        return false;
      },
    },
    topic.id,
    "Video",
  );
  await editor(h).waitFor();
  await selectTreatment(h, "Simple");
  await waitForSaveEnabled(h);

  await saveButton(h).click();
  await saveError(h).waitFor();
  assert.equal(postsOf(h).length, 1);

  const reloaded = waitForResponse(h.page, topic.id, "Video", "GET");
  await reloadOutputs(h).click();
  await reloaded;
  await h
    .outputs()
    .getByText("Conflict video head", { exact: true })
    .waitFor();
  await h
    .page
    .waitForFunction(
      () => document.querySelector('[data-role="outputs-save-error"]') === null,
    );
  await waitForSaveEnabled(h);

  const retried = waitForResponse(h.page, topic.id, "Video", "POST");
  await saveButton(h).click();
  assert.equal((await retried).status(), 201);
  const posts = postsOf(h);
  assert.equal(posts.length, 2, "the explicit retry sends a second POST");
  assert.deepEqual(JSON.parse(posts[1].body), {
    snapshotId: snapshotId(1),
    expectedHeadId: revisionId(402),
    text: encodedSimpleExample,
  });
});

// --- AC-15: a late Video response cannot replace the Post editor ---------

test("AC-15: a late Video save response after confirmed navigation cannot replace the Post editor", async (t) => {
  const topic = both(1, "Late video storyboard save", "Color");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      choices: [choice(1)],
    }),
    [`${topic.id}:Video`]: exampleVideoView(topic, 401),
  };
  const gate = Promise.withResolvers();
  try {
    const h = await openOutputsOn(
      t,
      {
        active: [topic],
        views,
        intercept: async ({ route, request, url, fixture }) => {
          if (
            request.method() === "POST" &&
            url.pathname === pathOf(topic.id, "Video")
          ) {
            const payload = JSON.parse(request.postData());
            await gate.promise;
            const saved = fixture.save(topic.id, "Video", payload);
            await route.fulfill(ok(saved.view, 201));
            return true;
          }
          return false;
        },
      },
      topic.id,
      "Video",
    );
    await editor(h).waitFor();
    await selectTreatment(h, "Simple");
    await waitForSaveEnabled(h);

    const dialogs = dialogControl(h.page, { accept: true });
    const requested = waitForRequest(h.page, topic.id, "Video", "POST");
    await saveButton(h).click();
    await requested;

    const postLoaded = waitForResponse(h.page, topic.id, "Post", "GET");
    await kindButton(h, "Post").click();
    await postLoaded;
    await h.page.waitForFunction(
      () =>
        document
          .querySelector('[data-role="outputs-kinds"] button[aria-pressed="true"]')
          ?.textContent.trim() === "Post",
    );
    assert.equal(dialogs.messages.length, 1, "navigation confirmed the discard");
    assert.match(dialogs.messages[0], /discard/i);

    await draftArea(h).waitFor();
    await draftArea(h).fill("Post draft after switch");
    await h.page.waitForFunction(
      () =>
        document.querySelector('[data-role="outputs-draft"]')?.value ===
        "Post draft after switch",
    );

    const lateResponse = waitForResponse(h.page, topic.id, "Video", "POST");
    gate.resolve();
    await lateResponse;
    await h.page.waitForTimeout(300);

    assert.equal(
      await draftArea(h).inputValue(),
      "Post draft after switch",
      "the Post draft is untouched",
    );
    assert.equal(await editor(h).count(), 0, "no storyboard editor replaces Post");
    assert.equal(
      await h.outputs().getByText("No revisions yet.", { exact: true }).count(),
      1,
      "the late Video revision is not shown on Post",
    );
    assert.equal(await historyRows(h).count(), 0);
  } finally {
    gate.resolve();
  }
});
