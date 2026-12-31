// Browser scenarios for US-006: plain-text revision saves from the mounted
// Outputs panel. Each scenario drives the built Next app on a free loopback
// port, observes the captured /api/topics requests and answers them with
// deterministic pending, delayed and failing fixtures.
import test from "node:test";
import assert from "node:assert/strict";
import {
  studio,
  snapshotId,
  revisionId,
  post,
  both,
  ok,
  httpError,
  choice,
  revisionEntry,
  revisionView,
  settled,
} from "./outputs-browser.mjs";

const pathOf = (topicId, kind) =>
  `/api/topics/${topicId}/outputs/${kind}/revisions`;

const waitForResponse = (page, topicId, kind, method) =>
  page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === pathOf(topicId, kind) &&
      response.request().method() === method
    );
  });

const waitForPost = (page, topicId, kind) =>
  page.waitForRequest((request) => {
    const url = new URL(request.url());
    return (
      url.pathname === pathOf(topicId, kind) && request.method() === "POST"
    );
  });

/** The mounted panel's save, draft, brief and error controls. */
const controls = (outputs) => {
  const root = outputs();
  return {
    save: root.locator('[data-role="outputs-save"]'),
    draft: root.locator('[data-role="outputs-draft"]'),
    brief: root.locator('[data-role="outputs-brief"]'),
    saveError: root.locator('[data-role="outputs-save-error"]'),
    history: root.locator('[data-role="outputs-history"] > li'),
  };
};

const kindButton = (outputs, kind) =>
  outputs.locator('[data-role="outputs-kinds"] button', { hasText: kind });

/** The saved text of one confirmed history row. */
const savedText = (outputs, text) =>
  controls(outputs).history.getByText(text, { exact: true });

const saves = (requests) =>
  requests.filter((entry) => entry.method === "POST");

/** Record and answer the browser's confirm dialog with the chosen decision. */
function dialogControl(page, { accept = false } = {}) {
  const state = { messages: [], accept };
  state.answer = (value) => {
    state.accept = value;
  };
  page.on("dialog", (dialog) => {
    state.messages.push(dialog.message());
    if (state.accept) void dialog.accept();
    else void dialog.dismiss();
  });
  return state;
}

/** Set an exact draft value, including code points a keyboard cannot type. */
async function setDraft(page, value) {
  await page.evaluate((text) => {
    const area = document.querySelector('[data-role="outputs-draft"]');
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    ).set;
    setter.call(area, text);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
}

/** Open Outputs on one topic and wait for its first confirmed view. */
async function openOutputs(t, options, topicId, kind) {
  const harness = await studio(t, options);
  await harness.waitForCollection((options.active ?? []).map((topic) => topic.id));
  const loaded = waitForResponse(harness.page, topicId, kind, "GET");
  await harness.openOutputs(topicId);
  await loaded;
  await harness.outputs().locator('[data-role="outputs-draft"]').waitFor();
  await harness.page.waitForFunction(
    () =>
      !document
        .querySelector('[data-role="outputs"]')
        ?.textContent?.includes("Loading revisions…"),
  );
  return harness;
}

// --- AC-1: older brief on empty history ------------------------------------

test("AC-1: choosing older brief S1 and saving sends exactly {snapshotId:S1,expectedHeadId:null,text:\"First\"} to Post", async (t) => {
  const topic = post(1, "Save first topic");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [],
      choices: [choice(2), choice(1)],
    }),
  };
  const { page, outputs, requests } = await openOutputs(
    t,
    { active: [topic], views },
    topic.id,
    "Post",
  );
  const { save, draft, brief } = controls(outputs);
  assert.equal(
    await brief.inputValue(),
    snapshotId(2),
    "the newest eligible brief is selected first",
  );
  await brief.selectOption(snapshotId(1));
  await draft.fill("First");

  const saved = waitForResponse(page, topic.id, "Post", "POST");
  await save.click();
  assert.equal((await saved).status(), 201);

  const issued = saves(requests);
  assert.equal(issued.length, 1, "exactly one POST is issued");
  assert.equal(issued[0].path, pathOf(topic.id, "Post"));
  assert.deepEqual(JSON.parse(issued[0].body), {
    snapshotId: snapshotId(1),
    expectedHeadId: null,
    text: "First",
  });
});

// --- AC-2: the current format head, not another output ---------------------

test("AC-2: with Video head V1 and Post head P2, saving Video sends {snapshotId:S2,expectedHeadId:V1,text:\"Shot\"}", async (t) => {
  const topic = both(1, "Both heads topic", "Color");
  const postHead = revisionId(202);
  const videoHead = revisionId(301);
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [
        revisionEntry({
          topicId: topic.id,
          kind: "Post",
          version: 2,
          briefVersion: 2,
          text: "Post head two",
          revision: 202,
        }),
        revisionEntry({
          topicId: topic.id,
          kind: "Post",
          version: 1,
          briefVersion: 1,
          text: "Post head one",
          revision: 201,
        }),
      ],
      choices: [choice(2)],
    }),
    [`${topic.id}:Video`]: revisionView(topic.id, "Video", {
      history: [
        revisionEntry({
          topicId: topic.id,
          kind: "Video",
          version: 1,
          briefVersion: 1,
          text: "Video head one",
          revision: 301,
        }),
      ],
      choices: [choice(2), choice(1)],
    }),
  };
  const { page, outputs, requests } = await openOutputs(
    t,
    { active: [topic], views },
    topic.id,
    "Post",
  );
  await savedText(outputs, "Post head two").waitFor();
  assert.equal(views[`${topic.id}:Post`].history[0].revision.id, postHead);

  const videoLoaded = waitForResponse(page, topic.id, "Video", "GET");
  await kindButton(outputs(), "Video").click();
  await videoLoaded;
  await savedText(outputs, "Video head one").waitFor();

  const { save, draft, brief } = controls(outputs);
  await brief.selectOption(snapshotId(2));
  await draft.fill("Shot");
  const saved = waitForResponse(page, topic.id, "Video", "POST");
  await save.click();
  assert.equal((await saved).status(), 201);
  await settled(page);

  const issued = saves(requests);
  assert.equal(issued.length, 1, "only the Video save is issued");
  assert.equal(issued[0].path, pathOf(topic.id, "Video"));
  assert.deepEqual(JSON.parse(issued[0].body), {
    snapshotId: snapshotId(2),
    expectedHeadId: videoHead,
    text: "Shot",
  });
  assert.ok(
    !issued.some((entry) => entry.path === pathOf(topic.id, "Post")),
    "Post history is not saved",
  );

  const backToPost = waitForResponse(page, topic.id, "Post", "GET");
  await kindButton(outputs(), "Post").click();
  await backToPost;
  await savedText(outputs, "Post head two").waitFor();
  assert.equal(
    await controls(outputs).history.first().locator("h4").textContent().then((text) => text.trim()),
    "r2 · Brief 2",
    "the Post head is untouched",
  );
});

// --- AC-3: the draft form is disabled while saving -------------------------

test("AC-3: while Save revision is pending the draft form is disabled", async (t) => {
  const topic = post(1, "Pending save topic");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [],
      choices: [choice(1)],
    }),
  };
  const gate = Promise.withResolvers();
  try {
    const { page, outputs, requests } = await openOutputs(
      t,
      {
        active: [topic],
        views,
        intercept: async ({ route, request, url, fixture }) => {
          if (
            request.method() === "POST" &&
            url.pathname === pathOf(topic.id, "Post")
          ) {
            await gate.promise;
            const saved = fixture.save(
              topic.id,
              "Post",
              JSON.parse(request.postData()),
            );
            await route.fulfill(ok(saved.view, 201));
            return true;
          }
          return false;
        },
      },
      topic.id,
      "Post",
    );
    const { save, draft, brief } = controls(outputs);
    await draft.fill("Pending draft");
    const requested = waitForPost(page, topic.id, "Post");
    const posted = waitForResponse(page, topic.id, "Post", "POST");
    await save.click();
    await requested;

    assert.equal(await draft.isDisabled(), true, "draft is disabled");
    assert.equal(await brief.isDisabled(), true, "brief selector is disabled");
    assert.equal(await save.isDisabled(), true, "save is disabled");

    gate.resolve();
    await posted;
    await settled(page);
    assert.equal(await draft.isDisabled(), false, "draft is enabled again");
    assert.equal(await brief.isDisabled(), false, "brief selector is enabled");
    assert.equal(await save.isDisabled(), false, "save is enabled again");
    assert.equal(saves(requests).length, 1);
  } finally {
    gate.resolve();
  }
});

// --- AC-4: repeated activation sends no second POST ------------------------

test("AC-4: repeated Save revision activation during a pending request sends no second POST", async (t) => {
  const topic = post(1, "Duplicate guard topic");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [],
      choices: [choice(1)],
    }),
  };
  const gate = Promise.withResolvers();
  try {
    const { page, outputs, requests } = await openOutputs(
      t,
      {
        active: [topic],
        views,
        intercept: async ({ route, request, url, fixture }) => {
          if (
            request.method() === "POST" &&
            url.pathname === pathOf(topic.id, "Post")
          ) {
            await gate.promise;
            const saved = fixture.save(
              topic.id,
              "Post",
              JSON.parse(request.postData()),
            );
            await route.fulfill(ok(saved.view, 201));
            return true;
          }
          return false;
        },
      },
      topic.id,
      "Post",
    );
    const { save, draft, history } = controls(outputs);
    await draft.fill("Once only");
    const firstRequest = waitForPost(page, topic.id, "Post");
    const posted = waitForResponse(page, topic.id, "Post", "POST");
    await save.click();
    await firstRequest;

    await save.click({ force: true, timeout: 1000 }).catch(() => null);
    await page.evaluate(() => {
      const button = document.querySelector('[data-role="outputs-save"]');
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await save.focus().catch(() => null);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    assert.equal(saves(requests).length, 1, "no second POST while pending");

    gate.resolve();
    await posted;
    await history.first().waitFor();
    assert.equal(saves(requests).length, 1, "still one POST after it settles");
    assert.deepEqual(
      await history
        .locator('[data-part="revision-text"]')
        .evaluateAll((els) => els.map((el) => el.textContent)),
      ["Once only"],
      "the revision is stored once",
    );
  } finally {
    gate.resolve();
  }
});

// --- AC-5: the confirmed head becomes the clean baseline -------------------

test("AC-5: a successful Save revision displays the confirmed head as the clean draft baseline", async (t) => {
  const topic = post(1, "Clean baseline topic");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [],
      choices: [choice(1)],
    }),
  };
  const { page, outputs, requests, detail } = await openOutputs(
    t,
    { active: [topic], views },
    topic.id,
    "Post",
  );
  const dialogs = dialogControl(page);
  const { save, draft, history } = controls(outputs);
  await draft.fill("  First revision  ");
  const saved = waitForResponse(page, topic.id, "Post", "POST");
  await save.click();
  assert.equal((await saved).status(), 201);
  await history.first().waitFor();

  assert.equal(
    await draft.inputValue(),
    "First revision",
    "the confirmed head text is the draft",
  );
  assert.deepEqual(
    await history
      .locator('[data-part="revision-text"]')
      .evaluateAll((els) => els.map((el) => el.textContent)),
    ["First revision"],
    "the returned history is authoritative",
  );
  assert.equal(
    await history.first().locator("h4").textContent().then((text) => text.trim()),
    "r1 · Brief 1",
  );
  assert.equal(await save.isDisabled(), false, "the form is usable after saving");

  // A clean baseline needs no discard confirmation when the editor closes.
  await detail().getByRole("button", { name: "Back to Topics", exact: true }).click();
  await detail().waitFor({ state: "hidden" });
  assert.deepEqual(dialogs.messages, [], "closing a clean editor asks nothing");
  assert.equal(saves(requests).length, 1);
});

// --- AC-6: no selection, pending load or failed load cannot submit ---------

test("AC-6: Save revision cannot submit without an eligible brief selection", async (t) => {
  const topic = post(1, "No eligible brief topic");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [],
      choices: [],
    }),
  };
  const { page, outputs, requests } = await openOutputs(
    t,
    { active: [topic], views },
    topic.id,
    "Post",
  );
  await outputs().getByText("Confirm the brief to start writing.", { exact: true }).waitFor();
  const { save, draft } = controls(outputs);
  await setDraft(page, "Text without an eligible brief");
  assert.equal(await draft.inputValue(), "Text without an eligible brief");
  assert.equal(await save.isDisabled(), true, "Save revision is disabled");

  await save.click({ force: true, timeout: 1000 }).catch(() => null);
  await page.evaluate(() => {
    document
      .querySelector('[data-role="outputs-save"]')
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await page.waitForTimeout(200);
  assert.equal(saves(requests).length, 0, "no POST is issued");
});

test("AC-6: Save revision cannot submit while a revisions load is pending", async (t) => {
  const topic = post(1, "Pending load topic");
  const view = revisionView(topic.id, "Post", {
    history: [],
    choices: [choice(1)],
  });
  const gate = Promise.withResolvers();
  let delayNextRead = false;
  try {
    const { page, outputs, requests } = await openOutputs(
      t,
      {
        active: [topic],
        views: { [`${topic.id}:Post`]: view },
        intercept: async ({ route, request, url }) => {
          if (
            delayNextRead &&
            request.method() === "GET" &&
            url.pathname === pathOf(topic.id, "Post")
          ) {
            delayNextRead = false;
            await gate.promise;
            await route.fulfill(ok(view));
            return true;
          }
          return false;
        },
      },
      topic.id,
      "Post",
    );
    const { save, draft } = controls(outputs);
    await draft.fill("Waiting on a load");
    assert.equal(await save.isDisabled(), false, "save starts enabled");

    delayNextRead = true;
    const requested = page.waitForRequest(
      (request) =>
        request.method() === "GET" &&
        new URL(request.url()).pathname === pathOf(topic.id, "Post"),
    );
    const reloaded = waitForResponse(page, topic.id, "Post", "GET");
    await outputs()
      .getByRole("button", { name: "Reload drafts", exact: true })
      .click();
    await requested;
    assert.equal(await save.isDisabled(), true, "save is disabled while loading");
    await save.click({ force: true, timeout: 1000 }).catch(() => null);
    await page.waitForTimeout(200);
    assert.equal(saves(requests).length, 0, "no POST while the load is pending");

    gate.resolve();
    await reloaded;
    await page.waitForFunction(
      () => !document.querySelector('[data-role="outputs-save"]')?.disabled,
    );
    assert.equal(await save.isDisabled(), false, "save returns after the load");
  } finally {
    gate.resolve();
  }
});

test("AC-6: Save revision cannot submit after a failed load and returns after a successful Reload", async (t) => {
  const topic = post(1, "Failed load topic");
  const view = revisionView(topic.id, "Post", {
    history: [],
    choices: [choice(1)],
  });
  let reads = 0;
  let failReads = false;
  const { page, outputs, requests } = await openOutputs(
    t,
    {
      active: [topic],
      views: { [`${topic.id}:Post`]: view },
      intercept: async ({ route, request, url }) => {
        if (
          failReads &&
          request.method() === "GET" &&
          url.pathname === pathOf(topic.id, "Post")
        ) {
          reads += 1;
          await route.fulfill(httpError(503));
          return true;
        }
        return false;
      },
    },
    topic.id,
    "Post",
  );
  const { save, draft } = controls(outputs);
  await draft.fill("Draft during a failed load");
  assert.equal(await save.isDisabled(), false, "save starts enabled");

  failReads = true;
  const failed = waitForResponse(page, topic.id, "Post", "GET");
  await outputs()
    .getByRole("button", { name: "Reload drafts", exact: true })
    .click();
  await failed;
  await outputs().locator('[data-role="outputs-error"]').waitFor();
  assert.equal(reads, 1);
  assert.equal(await save.isDisabled(), true, "save is disabled after a failure");
  await save.click({ force: true, timeout: 1000 }).catch(() => null);
  await page.waitForTimeout(200);
  assert.equal(saves(requests).length, 0, "no POST after a failed load");

  failReads = false;
  const reloaded = waitForResponse(page, topic.id, "Post", "GET");
  await outputs().locator('[data-role="outputs-error"]').getByRole("button", { name: "Reload", exact: true }).click();
  await reloaded;
  await page.waitForFunction(
    () => !document.querySelector('[data-role="outputs-save"]')?.disabled,
  );
  assert.equal(await save.isDisabled(), false, "save returns after a Reload");
  assert.equal(await draft.inputValue(), "Draft during a failed load");
});

// --- AC-7: a rejected save preserves the text with a visible error --------

const rejections = [
  { name: "400", answer: (route) => route.fulfill(httpError(400)) },
  { name: "404", answer: (route) => route.fulfill(httpError(404)) },
  { name: "409", answer: (route) => route.fulfill(httpError(409)) },
  { name: "503", answer: (route) => route.fulfill(httpError(503)) },
  { name: "network loss", answer: (route) => route.abort("failed") },
];

for (const rejection of rejections) {
  test(`AC-7: a ${rejection.name} save rejection preserves the entered text with a visible error`, async (t) => {
    const topic = post(1, `Rejected ${rejection.name} topic`);
    const views = {
      [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
        history: [],
        choices: [choice(1)],
      }),
    };
    const { page, outputs, requests } = await openOutputs(
      t,
      {
        active: [topic],
        views,
        intercept: async ({ route, request, url }) => {
          if (
            request.method() === "POST" &&
            url.pathname === pathOf(topic.id, "Post")
          ) {
            await rejection.answer(route);
            return true;
          }
          return false;
        },
      },
      topic.id,
      "Post",
    );
    const { save, draft, saveError } = controls(outputs);
    await draft.fill("Keep me after a rejection");
    await save.click();

    await saveError.waitFor();
    assert.equal(
      await saveError.getAttribute("role"),
      "alert",
      "the save error is announced",
    );
    assert.match(
      (await saveError.textContent()) ?? "",
      /could not save/i,
      "the error is visible and names the failure",
    );
    assert.equal(
      await draft.inputValue(),
      "Keep me after a rejection",
      "the entered text is preserved",
    );
    assert.equal(saves(requests).length, 1);
    assert.equal(
      await outputs().locator('[data-role="outputs-history"] > li').count(),
      0,
      "nothing is appended to the confirmed history",
    );
    await outputs().getByText("No revisions yet.", { exact: true }).waitFor();
  });
}

// --- AC-8: no retry until a manual Reload and another explicit save --------

test("AC-8: after a save failure no retry POST occurs until a successful manual Reload and another explicit Save revision", async (t) => {
  const topic = post(1, "Retry gate topic");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [],
      choices: [choice(1)],
    }),
  };
  let attempts = 0;
  const { page, outputs, requests } = await openOutputs(
    t,
    {
      active: [topic],
      views,
      intercept: async ({ route, request, url, fixture }) => {
        if (
          request.method() === "POST" &&
          url.pathname === pathOf(topic.id, "Post")
        ) {
          attempts += 1;
          if (attempts === 1) {
            await route.fulfill(httpError(503));
            return true;
          }
          const saved = fixture.save(
            topic.id,
            "Post",
            JSON.parse(request.postData()),
          );
          await route.fulfill(ok(saved.view, 201));
          return true;
        }
        return false;
      },
    },
    topic.id,
    "Post",
  );
  const { save, draft, saveError, history } = controls(outputs);
  await draft.fill("Retry me");
  await save.click();
  await saveError.waitFor();
  assert.equal(await save.isDisabled(), true, "resubmission is blocked");
  await page.waitForTimeout(300);
  assert.equal(saves(requests).length, 1, "no retry without a Reload");

  const reloaded = waitForResponse(page, topic.id, "Post", "GET");
  await saveError.getByRole("button", { name: "Reload", exact: true }).click();
  await reloaded;
  await page.waitForFunction(
    () => !document.querySelector('[data-role="outputs-save"]')?.disabled,
  );
  assert.equal(saves(requests).length, 1, "the Reload does not save on its own");
  assert.equal(await draft.inputValue(), "Retry me", "the draft is retained");
  assert.equal(
    await outputs().locator('[data-role="outputs-save-error"]').count(),
    0,
    "a successful Reload clears the error",
  );

  const retried = waitForResponse(page, topic.id, "Post", "POST");
  await save.click();
  assert.equal((await retried).status(), 201);
  assert.equal(saves(requests).length, 2, "the explicit Save revision retries");
  await history.first().waitFor();
  assert.deepEqual(
    await history
      .locator('[data-part="revision-text"]')
      .evaluateAll((els) => els.map((el) => el.textContent)),
    ["Retry me"],
  );
});

// --- AC-8: automatic kind loads preserve a save failure's recovery block ---

test("AC-8: switching kinds after a failed brief-only save keeps the block until a manual Reload succeeds", async (t) => {
  const topic = both(1, "Switch after failed save topic", "Color");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [],
      choices: [choice(2), choice(1)],
    }),
    [`${topic.id}:Video`]: revisionView(topic.id, "Video", {
      history: [],
      choices: [choice(1)],
    }),
  };
  let postAttempts = 0;
  const { page, outputs, requests } = await openOutputs(
    t,
    {
      active: [topic],
      views,
      intercept: async ({ route, request, url }) => {
        if (
          request.method() === "POST" &&
          url.pathname === pathOf(topic.id, "Post")
        ) {
          postAttempts += 1;
          if (postAttempts === 2) {
            await route.fulfill(httpError(503));
            return true;
          }
        }
        return false;
      },
    },
    topic.id,
    "Post",
  );
  const { save, draft, brief, saveError } = controls(outputs);

  // A first save succeeds and leaves the confirmed head as a clean baseline.
  await draft.fill("Saved head");
  const firstSaved = waitForResponse(page, topic.id, "Post", "POST");
  await save.click();
  assert.equal((await firstSaved).status(), 201);
  await savedText(outputs, "Saved head").waitFor();
  assert.equal(await draft.inputValue(), "Saved head");

  // Selecting another brief and submitting the unchanged clean text fails.
  await brief.selectOption(snapshotId(1));
  assert.equal(await save.isDisabled(), false, "another brief can be saved");
  await save.click();
  await saveError.waitFor();
  assert.equal(postAttempts, 2);
  assert.equal(
    await draft.inputValue(),
    "Saved head",
    "the clean draft is preserved after the failure",
  );
  assert.equal(await save.isDisabled(), true, "resubmission is blocked");

  // Switching away and letting the automatic load return must not clear the
  // per-kind recovery block or the visible failure.
  const videoLoaded = waitForResponse(page, topic.id, "Video", "GET");
  await kindButton(outputs(), "Video").click();
  await videoLoaded;
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-role="outputs-kinds"] button[aria-pressed="true"]')
        ?.textContent.trim() === "Video" &&
      document.querySelector('[data-role="outputs"] [role="status"]') === null,
  );

  const postLoaded = waitForResponse(page, topic.id, "Post", "GET");
  await kindButton(outputs(), "Post").click();
  await postLoaded;
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-role="outputs-kinds"] button[aria-pressed="true"]')
        ?.textContent.trim() === "Post" &&
      document.querySelector('[data-role="outputs"] [role="status"]') === null &&
      document.querySelector('[data-role="outputs-draft"]')?.value ===
        "Saved head",
  );
  assert.equal(
    await saveError.count(),
    1,
    "the save failure stays visible after an automatic load",
  );
  assert.equal(
    await save.isDisabled(),
    true,
    "the automatic load does not lift the recovery block",
  );
  await save.click({ force: true, timeout: 1000 }).catch(() => null);
  await page.evaluate(() => {
    document
      .querySelector('[data-role="outputs-save"]')
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await page.waitForTimeout(200);
  assert.equal(postAttempts, 2, "no automatic retry POST is issued");

  // Only a successful manual Reload clears the failure and enables a retry.
  const reloaded = waitForResponse(page, topic.id, "Post", "GET");
  await saveError
    .getByRole("button", { name: "Reload", exact: true })
    .click();
  await reloaded;
  await page.waitForFunction(
    () => !document.querySelector('[data-role="outputs-save"]')?.disabled,
  );
  assert.equal(
    await saveError.count(),
    0,
    "the manual Reload clears the failure",
  );
  assert.equal(postAttempts, 2, "the Reload does not save on its own");

  const retried = waitForResponse(page, topic.id, "Post", "POST");
  await save.click();
  assert.equal((await retried).status(), 201);
  assert.equal(postAttempts, 3);
  assert.deepEqual(
    JSON.parse(saves(requests)[2].body),
    JSON.parse(saves(requests)[1].body),
    "the explicit retry repeats the blocked save payload",
  );
  // Wait for the returned view to render before counting the history rows.
  await savedText(outputs, "Saved head").nth(1).waitFor();
  assert.equal(
    await savedText(outputs, "Saved head").count(),
    2,
    "the retried revision is appended",
  );
});

// --- AC-9: Reload after a conflict keeps the draft and shows the new head --

test("AC-9: Reload after a conflict retains the draft and shows the newly confirmed head", async (t) => {
  const topic = post(1, "Conflict topic");
  const first = revisionView(topic.id, "Post", {
    history: [
      revisionEntry({
        topicId: topic.id,
        kind: "Post",
        version: 1,
        briefVersion: 1,
        text: "Original head",
        revision: 901,
      }),
    ],
    choices: [choice(1)],
  });
  const conflicted = revisionView(topic.id, "Post", {
    history: [
      revisionEntry({
        topicId: topic.id,
        kind: "Post",
        version: 2,
        briefVersion: 1,
        text: "Other writer revision",
        revision: 902,
      }),
      revisionEntry({
        topicId: topic.id,
        kind: "Post",
        version: 1,
        briefVersion: 1,
        text: "Original head",
        revision: 901,
      }),
    ],
    choices: [choice(1)],
  });
  const { page, outputs, fixture, requests } = await openOutputs(
    t,
    {
      active: [topic],
      views: { [`${topic.id}:Post`]: first },
      intercept: async ({ route, request, url }) => {
        if (
          request.method() === "POST" &&
          url.pathname === pathOf(topic.id, "Post")
        ) {
          fixture.setView(topic.id, "Post", conflicted);
          await route.fulfill(httpError(409));
          return true;
        }
        return false;
      },
    },
    topic.id,
    "Post",
  );
  const { save, draft, saveError, history } = controls(outputs);
  await savedText(outputs, "Original head").waitFor();
  assert.equal(await draft.inputValue(), "Original head", "the Post draft opens from the confirmed head");
  await draft.fill("My draft");
  await save.click();
  await saveError.waitFor();
  assert.equal(await draft.inputValue(), "My draft", "the draft survives a 409");
  assert.equal(
    await outputs().getByText("Other writer revision", { exact: true }).count(),
    0,
    "the conflict is not silently adopted",
  );

  const reloaded = waitForResponse(page, topic.id, "Post", "GET");
  await outputs()
    .getByRole("button", { name: "Reload drafts", exact: true })
    .click();
  await reloaded;
  await outputs()
    .getByText("Other writer revision", { exact: true })
    .waitFor();
  assert.deepEqual(
    await history.locator("h4").evaluateAll((els) => els.map((el) => el.textContent.trim())),
    ["r2 · Brief 1", "r1 · Brief 1"],
    "the newly confirmed head is shown",
  );
  assert.equal(await draft.inputValue(), "My draft", "the draft is retained");
  assert.equal(await save.isDisabled(), false, "an explicit save is allowed");

  const retried = waitForResponse(page, topic.id, "Post", "POST");
  await save.click();
  await retried;
  const resubmitted = saves(requests).at(-1);
  assert.deepEqual(JSON.parse(resubmitted.body), {
    snapshotId: snapshotId(1),
    expectedHeadId: revisionId(902),
    text: "My draft",
  });
});

// --- AC-10: Reload that flags the selected brief needs explicit selection --

test("AC-10: Reload that flags the selected brief requires explicit selection of another eligible snapshot", async (t) => {
  const topic = post(1, "Flagged brief topic");
  const first = revisionView(topic.id, "Post", {
    history: [
      revisionEntry({
        topicId: topic.id,
        kind: "Post",
        version: 1,
        briefVersion: 2,
        text: "First confirmed revision",
        revision: 1001,
        snapshot: 2,
      }),
    ],
    choices: [choice(2), choice(1)],
  });
  const flagged = revisionView(topic.id, "Post", {
    history: [
      revisionEntry({
        topicId: topic.id,
        kind: "Post",
        version: 2,
        briefVersion: 2,
        text: "Flagged head",
        needsReview: true,
        revision: 1002,
        snapshot: 2,
      }),
      revisionEntry({
        topicId: topic.id,
        kind: "Post",
        version: 1,
        briefVersion: 2,
        text: "First confirmed revision",
        needsReview: true,
        revision: 1001,
        snapshot: 2,
      }),
    ],
    choices: [choice(1)],
  });
  const { page, outputs, fixture, requests } = await openOutputs(
    t,
    { active: [topic], views: { [`${topic.id}:Post`]: first } },
    topic.id,
    "Post",
  );
  const { save, draft, brief } = controls(outputs);
  assert.equal(
    await brief.inputValue(),
    snapshotId(2),
    "the newest brief is selected first",
  );
  await draft.fill("Draft against a flagged brief");

  fixture.setView(topic.id, "Post", flagged);
  const reloaded = waitForResponse(page, topic.id, "Post", "GET");
  await outputs()
    .getByRole("button", { name: "Reload drafts", exact: true })
    .click();
  await reloaded;
  await savedText(outputs, "Flagged head").waitFor();
  assert.equal(
    await outputs().locator('[data-role="needs-review"]').count(),
    2,
    "both rows report the review flag",
  );
  assert.equal(await brief.inputValue(), "", "the flag clears the selection");
  assert.equal(
    await saves(requests).length,
    0,
    "no save is attempted for a flagged brief",
  );
  assert.equal(await save.isDisabled(), true, "saving needs a selection");
  assert.equal(
    await draft.inputValue(),
    "Draft against a flagged brief",
    "the draft is retained while the selection is cleared",
  );

  await brief.selectOption(snapshotId(1));
  assert.equal(await save.isDisabled(), false, "an explicit selection enables save");
  const saved = waitForResponse(page, topic.id, "Post", "POST");
  await save.click();
  assert.equal((await saved).status(), 201);
  assert.deepEqual(JSON.parse(saves(requests)[0].body), {
    snapshotId: snapshotId(1),
    expectedHeadId: revisionId(1002),
    text: "Draft against a flagged brief",
  });
});

// --- AC-11: cancelling the discard confirmation keeps the editor -----------

test("AC-11: cancelling the dirty-draft confirmation on output switch preserves the current editor", async (t) => {
  const topic = both(1, "Cancel switch topic", "Color");
  const view = (kind) =>
    revisionView(topic.id, kind, { history: [], choices: [choice(1)] });
  const { page, outputs, requests } = await openOutputs(
    t,
    {
      active: [topic],
      views: {
        [`${topic.id}:Post`]: view("Post"),
        [`${topic.id}:Video`]: view("Video"),
      },
    },
    topic.id,
    "Post",
  );
  const dialogs = dialogControl(page, { accept: false });
  const { draft } = controls(outputs);
  await draft.fill("Unsaved post text");
  const videoReadsBefore = requests.filter(
    (entry) => entry.path === pathOf(topic.id, "Video"),
  ).length;

  await kindButton(outputs(), "Video").click();
  await page.waitForTimeout(300);

  assert.equal(dialogs.messages.length, 1, "one confirmation was asked");
  assert.match(dialogs.messages[0], /discard/i);
  assert.equal(
    await kindButton(outputs(), "Post").getAttribute("aria-pressed"),
    "true",
    "Post stays the selected output",
  );
  assert.equal(
    await draft.inputValue(),
    "Unsaved post text",
    "the current editor keeps its draft",
  );
  assert.equal(
    requests.filter((entry) => entry.path === pathOf(topic.id, "Video")).length,
    videoReadsBefore,
    "no Video history is requested",
  );
});

test("AC-11: cancelling the dirty-draft confirmation on Back preserves the current editor", async (t) => {
  const topic = post(1, "Cancel back topic");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [],
      choices: [choice(1)],
    }),
  };
  const { page, outputs, detail } = await openOutputs(
    t,
    { active: [topic], views },
    topic.id,
    "Post",
  );
  const dialogs = dialogControl(page, { accept: false });
  const { draft } = controls(outputs);
  await draft.fill("Unsaved back text");

  await outputs()
    .getByRole("button", { name: "Back to topic", exact: true })
    .click();
  await page.waitForTimeout(300);

  assert.equal(dialogs.messages.length, 1, "one confirmation was asked");
  assert.match(dialogs.messages[0], /discard/i);
  assert.equal(await outputs().isVisible(), true, "Outputs stays mounted");
  assert.equal(
    await detail().getByRole("button", { name: "Back to Topics", exact: true }).isVisible(),
    true,
  );
  assert.equal(
    await draft.inputValue(),
    "Unsaved back text",
    "the draft is intact",
  );
});

test("AC-11: cancelling the dirty-draft confirmation on Escape preserves the current editor", async (t) => {
  const topic = post(1, "Cancel escape topic");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [],
      choices: [choice(1)],
    }),
  };
  const { page, outputs, detail } = await openOutputs(
    t,
    { active: [topic], views },
    topic.id,
    "Post",
  );
  const dialogs = dialogControl(page, { accept: false });
  const { draft } = controls(outputs);
  await draft.fill("Unsaved escape text");

  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);

  assert.equal(dialogs.messages.length, 1, "one confirmation was asked");
  assert.match(dialogs.messages[0], /discard/i);
  assert.equal(await detail().isVisible(), true, "the topic dialog stays open");
  assert.equal(await outputs().isVisible(), true, "Outputs stays mounted");
  assert.equal(
    await draft.inputValue(),
    "Unsaved escape text",
    "the draft is intact",
  );
});

// --- AC-12: confirming discard resets unsaved state ------------------------

test("AC-12: confirming discard on Outputs navigation prevents unsaved text from leaking into another output", async (t) => {
  const topic = both(1, "Discard switch topic", "Color");
  const view = (kind) =>
    revisionView(topic.id, kind, { history: [], choices: [choice(1)] });
  const { page, outputs } = await openOutputs(
    t,
    {
      active: [topic],
      views: {
        [`${topic.id}:Post`]: view("Post"),
        [`${topic.id}:Video`]: view("Video"),
      },
    },
    topic.id,
    "Post",
  );
  const dialogs = dialogControl(page, { accept: true });
  const { draft } = controls(outputs);
  await draft.fill("Post unsaved text");

  const videoLoaded = waitForResponse(page, topic.id, "Video", "GET");
  await kindButton(outputs(), "Video").click();
  await videoLoaded;
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-role="outputs-kinds"] button[aria-pressed="true"]')
        ?.textContent.trim() === "Video",
  );
  assert.equal(dialogs.messages.length, 1, "the switch asked for confirmation");
  assert.equal(
    await draft.inputValue(),
    "",
    "the Video draft is the Video baseline, not the discarded Post text",
  );
  assert.equal(
    await outputs().getByText("Post unsaved text").count(),
    0,
    "the discarded text is gone from the editor",
  );

  const postLoaded = waitForResponse(page, topic.id, "Post", "GET");
  await kindButton(outputs(), "Post").click();
  await postLoaded;
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-role="outputs-kinds"] button[aria-pressed="true"]')
        ?.textContent.trim() === "Post",
  );
  assert.equal(
    await draft.inputValue(),
    "",
    "the discarded Post draft was reset to its clean baseline",
  );
});

// --- selecting the already active collection is not navigation -------------

test("selecting the already active collection asks nothing and keeps the dirty-draft guard armed", async (t) => {
  const topic = post(1, "Active collection topic");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [],
      choices: [choice(1)],
    }),
  };
  const { page, outputs, detail } = await openOutputs(
    t,
    { active: [topic], views },
    topic.id,
    "Post",
  );
  const dialogs = dialogControl(page, { accept: true });
  const { draft } = controls(outputs);
  await draft.fill("Unsaved active collection text");

  // Activate the collection that is already selected, the way the rail nav
  // does. The topic dialog stays open for it.
  await page.evaluate(() => {
    const nav = document.querySelector('nav[aria-label="Collections"]');
    const active = Array.from(nav?.querySelectorAll("button") ?? []).find(
      (button) => button.getAttribute("aria-current") === "page",
    );
    active?.click();
  });
  await page.waitForTimeout(200);

  assert.deepEqual(
    dialogs.messages,
    [],
    "selecting the already active collection is not navigation and asks nothing",
  );
  assert.equal(await outputs().isVisible(), true, "Outputs stays mounted");
  assert.equal(
    await draft.inputValue(),
    "Unsaved active collection text",
    "the dirty draft is untouched",
  );

  // The guard is still armed: closing the editor still asks to discard.
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  assert.equal(
    dialogs.messages.length,
    1,
    "closing the editor still confirms the discard",
  );
  await detail().waitFor({ state: "hidden" });
});

// --- AC-13: a late POST response cannot change another editor --------------

test("AC-13: a delayed POST response cannot change the other kind's editor", async (t) => {
  const topic = both(1, "Late save kind topic", "Color");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [],
      choices: [choice(1)],
    }),
    [`${topic.id}:Video`]: revisionView(topic.id, "Video", {
      history: [],
      choices: [choice(1)],
    }),
  };
  const gate = Promise.withResolvers();
  const lateView = {
    ...views[`${topic.id}:Post`],
    history: [
      revisionEntry({
        topicId: topic.id,
        kind: "Post",
        version: 1,
        briefVersion: 1,
        text: "Delayed post revision",
        revision: 1301,
      }),
    ],
  };
  try {
    const { page, outputs } = await openOutputs(
      t,
      {
        active: [topic],
        views,
        intercept: async ({ route, request, url }) => {
          if (
            request.method() === "POST" &&
            url.pathname === pathOf(topic.id, "Post")
          ) {
            await gate.promise;
            await route.fulfill(ok(lateView, 201));
            return true;
          }
          return false;
        },
      },
      topic.id,
      "Post",
    );
    const dialogs = dialogControl(page, { accept: true });
    const { save, draft } = controls(outputs);
    await draft.fill("Delayed post draft");
    const posted = waitForPost(page, topic.id, "Post");
    await save.click();
    await posted;

    const videoLoaded = waitForResponse(page, topic.id, "Video", "GET");
    await kindButton(outputs(), "Video").click();
    await videoLoaded;
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-role="outputs-kinds"] button[aria-pressed="true"]')
          ?.textContent.trim() === "Video",
    );
    assert.equal(dialogs.messages.length, 1, "the switch asked before discarding");

    gate.resolve();
    await page.waitForTimeout(300);
    assert.equal(
      await draft.inputValue(),
      "",
      "the Video draft is untouched by the late Post response",
    );
    assert.equal(
      await outputs().getByText("Delayed post revision").count(),
      0,
      "the late Post history is not shown as Video's",
    );
    await outputs().getByText("No revisions yet.", { exact: true }).waitFor();

    const postLoaded = waitForResponse(page, topic.id, "Post", "GET");
    await kindButton(outputs(), "Post").click();
    await postLoaded;
    await settled(page);
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-role="outputs-kinds"] button[aria-pressed="true"]')
          ?.textContent.trim() === "Post",
    );
    assert.equal(
      await draft.isDisabled(),
      false,
      "the discarded response does not leave the Post editor saving",
    );
    assert.equal(
      await outputs().getByText("Saving revision…").count(),
      0,
      "no save is still pending on Post",
    );
    assert.equal(
      await outputs().getByText("Delayed post revision").count(),
      0,
      "the discarded response is not applied to Post either",
    );
    await draft.fill("After the late response");
    assert.equal(
      await save.isDisabled(),
      false,
      "the Post editor accepts a new explicit save",
    );
  } finally {
    gate.resolve();
  }
});

test("AC-13: a delayed POST response cannot change another topic's editor", async (t) => {
  const slow = post(1, "Delayed save topic");
  const other = post(2, "Other topic");
  const views = {
    [`${slow.id}:Post`]: revisionView(slow.id, "Post", {
      history: [],
      choices: [choice(1)],
    }),
    [`${other.id}:Post`]: revisionView(other.id, "Post", {
      history: [],
      choices: [choice(1)],
    }),
  };
  const gate = Promise.withResolvers();
  const lateView = {
    ...views[`${slow.id}:Post`],
    history: [
      revisionEntry({
        topicId: slow.id,
        kind: "Post",
        version: 1,
        briefVersion: 1,
        text: "Delayed slow topic revision",
        revision: 1311,
      }),
    ],
  };
  try {
    const { page, outputs, requests } = await openOutputs(
      t,
      {
        active: [slow, other],
        views,
        intercept: async ({ route, request, url }) => {
          if (
            request.method() === "POST" &&
            url.pathname === pathOf(slow.id, "Post")
          ) {
            await gate.promise;
            await route.fulfill(ok(lateView, 201));
            return true;
          }
          return false;
        },
      },
      slow.id,
      "Post",
    );
    const dialogs = dialogControl(page, { accept: true });
    const { save, draft, history } = controls(outputs);
    await draft.fill("Delayed slow topic draft");
    const posted = waitForPost(page, slow.id, "Post");
    await save.click();
    await posted;

    await page.keyboard.press("Escape");
    await page.waitForFunction(
      () =>
        !document.querySelector('[data-role="topic-detail"]'),
    );
    assert.equal(dialogs.messages.length, 1, "closing asked before discarding");

    const otherLoaded = waitForResponse(page, other.id, "Post", "GET");
    await outputs().waitFor({ state: "hidden" }).catch(() => null);
    await page
      .locator(`[data-topic-id="${other.id}"]`)
      .getByRole("button", { name: /^Open / })
      .click();
    const target = page.locator('[data-role="topic-detail"]');
    await target.waitFor();
    await target.getByRole("button", { name: "Outputs", exact: true }).click();
    await otherLoaded;
    await outputs().locator('[data-role="outputs-draft"]').waitFor();

    gate.resolve();
    await page.waitForTimeout(300);
    assert.equal(
      await draft.inputValue(),
      "",
      "the other topic's draft is untouched",
    );
    assert.equal(
      await outputs().getByText("Delayed slow topic revision").count(),
      0,
      "the late revision is not shown on the other topic",
    );
    assert.equal(await history.count(), 0, "the other topic has no history");
    await outputs().getByText("No revisions yet.", { exact: true }).waitFor();
    assert.equal(
      saves(requests).length,
      1,
      "no save was issued for the other topic",
    );
  } finally {
    gate.resolve();
  }
});

// --- AC-14: the Save revision target at three widths -----------------------

for (const width of [390, 768, 1440]) {
  test(`AC-14: at ${width}px the labelled editor has a white-on-#7853ED Save revision button at least 44px high`, async (t) => {
    const topic = post(1, `Save target ${width}`);
    const views = {
      [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
        history: [],
        choices: [choice(1)],
      }),
    };
    const { outputs, page } = await openOutputs(
      t,
      { width, height: 900, active: [topic], views },
      topic.id,
      "Post",
    );
    const label = outputs().locator('label[for="outputs-draft"]');
    await label.waitFor();
    assert.equal(
      (await label.textContent()).trim(),
      "Draft",
      "the editor has a visible label",
    );
    const editor = outputs().getByLabel("Draft", { exact: true });
    assert.equal(await editor.count(), 1, "the label names one editor");

    const save = outputs().getByRole("button", {
      name: "Save draft",
      exact: true,
    });
    assert.equal(await save.count(), 1, "one Save revision action");
    // Navigation can leave the pointer over a control after responsive reflow.
    // Check the resting design, not an interpolated hover transition.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.mouse.move(0, 0);
    const style = await save.evaluate((el) => {
      const computed = getComputedStyle(el);
      return {
        color: computed.color,
        background: computed.backgroundColor,
        rect: el.getBoundingClientRect().height,
      };
    });
    assert.equal(style.color, "rgb(255, 255, 255)", "white label");
    assert.equal(style.background, "rgb(120, 83, 237)", "#7853ED primary");
    const box = await save.boundingBox();
    assert.ok(
      box !== null && box.height >= 44,
      `target height ${box?.height} is at least 44px at ${width}px`,
    );
    assert.ok(style.rect >= 44, "rendered height is at least 44px");
  });
}

// --- AC-15: keyboard entry and submission ---------------------------------

test("AC-15: from the keyboard a creator can focus the plain-text field, enter multiline text and activate Save revision", async (t) => {
  const topic = post(1, "Keyboard save topic");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [],
      choices: [choice(1)],
    }),
  };
  const { page, outputs, requests } = await openOutputs(
    t,
    { active: [topic], views },
    topic.id,
    "Post",
  );
  const { draft, save, history } = controls(outputs);

  let focused = false;
  for (let step = 0; step < 40 && !focused; step += 1) {
    await page.keyboard.press("Tab");
    focused = await draft.evaluate((el) => document.activeElement === el);
  }
  assert.equal(focused, true, "Tab reaches the plain-text field");
  await page.keyboard.type("Line one");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Line two");
  assert.equal(
    await draft.inputValue(),
    "Line one\nLine two",
    "Enter inserts a line break inside the field",
  );

  let onSave = false;
  for (let step = 0; step < 40 && !onSave; step += 1) {
    await page.keyboard.press("Tab");
    onSave = await save.evaluate((el) => document.activeElement === el);
  }
  assert.equal(onSave, true, "Tab reaches Save revision");
  const saved = waitForResponse(page, topic.id, "Post", "POST");
  await page.keyboard.press("Enter");
  assert.equal((await saved).status(), 201);

  const issued = saves(requests);
  assert.equal(issued.length, 1);
  assert.deepEqual(JSON.parse(issued[0].body), {
    snapshotId: snapshotId(1),
    expectedHeadId: null,
    text: "Line one\nLine two",
  });
  await history.first().waitFor();
  const confirmed = await history
    .locator('[data-part="revision-text"]')
    .evaluateAll((els) => els.map((el) => el.textContent));
  assert.deepEqual(
    confirmed,
    ["Line one\nLine two"],
    "internal line breaks are preserved in the saved revision",
  );
});

// --- the verification example: a persisted save with a lost response -------

test("a save that persisted with a lost response is revealed by a manual Reload without repeating the save", async (t) => {
  const topic = post(1, "Lost response topic");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [],
      choices: [choice(1)],
    }),
  };
  const { page, outputs, requests } = await openOutputs(
    t,
    {
      active: [topic],
      views,
      intercept: async ({ route, request, url, fixture }) => {
        if (
          request.method() === "POST" &&
          url.pathname === pathOf(topic.id, "Post")
        ) {
          // The store commits the revision, then the response never arrives.
          fixture.save(topic.id, "Post", JSON.parse(request.postData()));
          await route.abort("failed");
          return true;
        }
        return false;
      },
    },
    topic.id,
    "Post",
  );
  const { save, draft, saveError, history } = controls(outputs);
  await draft.fill("Second");
  await save.click();
  await saveError.waitFor();
  assert.equal(await draft.inputValue(), "Second", "the draft survives the loss");
  assert.equal(saves(requests).length, 1);

  const reloaded = waitForResponse(page, topic.id, "Post", "GET");
  await outputs()
    .getByRole("button", { name: "Reload drafts", exact: true })
    .click();
  await reloaded;
  await savedText(outputs, "Second").waitFor();
  assert.equal(
    await history.locator("h4").textContent().then((text) => text.trim()),
    "r1 · Brief 1",
    "the persisted revision is displayed once",
  );
  assert.equal(await draft.inputValue(), "Second", "the draft is retained");
  assert.equal(
    saves(requests).length,
    1,
    "the Reload never repeats the lost save",
  );

  // An explicit activation of an unchanged draft adds no duplicate revision.
  // The action is enabled, so it is the unchanged-draft guard that stops it.
  assert.equal(
    await save.isDisabled(),
    false,
    "Save revision is enabled, so the no-op guard is what suppresses the POST",
  );
  await save.click();
  await page.waitForTimeout(300);
  assert.equal(
    saves(requests).length,
    1,
    "an unchanged draft is not saved twice",
  );
  assert.equal(await history.count(), 1, "the history still holds one row");
});

// --- the HTTP boundary's text rules are mirrored before any POST -----------

test("the draft text is validated like the HTTP boundary before any POST", async (t) => {
  const topic = post(1, "Draft validation topic");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [],
      choices: [choice(1)],
    }),
  };
  const { page, outputs, requests } = await openOutputs(
    t,
    { active: [topic], views },
    topic.id,
    "Post",
  );
  const { save, draft } = controls(outputs);
  const rejected = [
    ["blank", "   \n  "],
    ["NUL", "before\u0000after"],
    ["unpaired surrogate", "broken \ud800 pair"],
    ["4001 code points", "x".repeat(4001)],
  ];
  for (const [name, value] of rejected) {
    await setDraft(page, value);
    assert.equal(await draft.inputValue(), value, `${name} is in the field`);
    assert.equal(
      await save.isDisabled(),
      true,
      `Save revision is disabled for ${name}`,
    );
    await save.click({ force: true, timeout: 1000 }).catch(() => null);
  }
  await page.waitForTimeout(200);
  assert.equal(saves(requests).length, 0, "no malformed text reaches the API");

  const boundary = "😀".repeat(4000);
  await setDraft(page, boundary);
  assert.equal(
    await save.isDisabled(),
    false,
    "4000 code points of supplementary characters are accepted",
  );
  const saved = waitForResponse(page, topic.id, "Post", "POST");
  await save.click();
  assert.equal((await saved).status(), 201);
  const issued = saves(requests);
  assert.equal(issued.length, 1);
  assert.equal(
    JSON.parse(issued[0].body).text,
    boundary,
    "the raw code points are submitted",
  );
});
