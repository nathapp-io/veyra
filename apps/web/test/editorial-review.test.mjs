// Browser scenarios for US-005: the saved-head Private review region and the
// per-entry editorial presentation in the mounted Outputs panel. Each scenario
// drives the built Next app on a free loopback port and answers the
// /api/topics requests from the shared studio fixture.
import test from "node:test";
import assert from "node:assert/strict";
import {
  studio,
  post,
  both,
  ok,
  choice,
  revisionId,
  revisionEntry,
  revisionView,
  inReview,
  approved,
  changesRequested,
} from "./outputs-browser.mjs";

/** Wait for one kind's confirmed revisions GET. */
const waitForRevisions = (page, topicId, kind, method = "GET") =>
  page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === `/api/topics/${topicId}/outputs/${kind}/revisions` &&
      response.request().method() === method
    );
  });

/** The saved review region of one kind and revision number. */
const reviewRegion = (outputs, kind, version) =>
  outputs().getByRole("region", { name: `${kind} r${version} Private review` });

/** Every saved review region currently rendered. */
const reviewRegions = (outputs) =>
  outputs().locator('[data-role="outputs-history"] [data-role="saved-review"]');

/** The history row of one saved revision. */
const row = (outputs, revision) =>
  outputs().locator(
    `[data-role="outputs-history"] > li[data-revision-id="${revision}"]`,
  );

/** The recorded status label of one saved revision. */
const entryStatus = (outputs, revision) =>
  row(outputs, revision).locator('[data-role="entry-status"]');

/** Open Outputs on one topic and wait for its first confirmed view. */
async function openOutputs(t, options, topicId, kind) {
  const harness = await studio(t, options);
  await harness.waitForCollection(
    (options.active ?? []).map((topic) => topic.id),
  );
  const loaded = waitForRevisions(harness.page, topicId, kind);
  await harness.openOutputs(topicId);
  await loaded;
  await harness
    .outputs()
    .locator('[data-role="outputs-draft"]')
    .waitFor();
  await harness.page.waitForFunction(
    () =>
      !document
        .querySelector('[data-role="outputs"]')
        ?.textContent?.includes("Loading revisions…"),
  );
  return harness;
}

// --- AC-1: empty history has no saved review region ------------------------

test("AC-1: opening Outputs with empty history shows no saved review region", async (t) => {
  const topic = both(1, "Nothing saved on Post", "Color");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [],
      choices: [choice(1)],
    }),
    [`${topic.id}:Video`]: revisionView(topic.id, "Video", {
      history: [
        revisionEntry({
          topicId: topic.id,
          kind: "Video",
          version: 1,
          briefVersion: 1,
          text: "Video body with a saved head",
          revision: 1,
          editorial: inReview(),
        }),
      ],
      choices: [choice(1)],
    }),
  };
  const { page, outputs } = await openOutputs(
    t,
    { active: [topic], views },
    topic.id,
    "Post",
  );
  await outputs().locator('[data-role="outputs-empty"]').waitFor();
  assert.equal(
    await outputs().getByRole("region", { name: /Private review/ }).count(),
    0,
    "no named Private review region on empty history",
  );
  assert.equal(
    await reviewRegions(outputs).count(),
    0,
    "no saved review markup on empty history",
  );
  // The same selector finds the region once a kind does have a saved head.
  const videoLoaded = waitForRevisions(page, topic.id, "Video");
  await outputs()
    .locator('[data-role="outputs-kinds"] button', { hasText: "Video" })
    .click();
  await videoLoaded;
  await reviewRegions(outputs).first().waitFor();
  assert.equal(
    await reviewRegions(outputs).count(),
    1,
    "the region appears only for a nonempty history",
  );
});

// --- AC-2: the head's own Private review region ---------------------------

test("AC-2: opening Outputs with a saved head exposes one Private review region named for the head alone", async (t) => {
  const topic = post(1, "Reviewed head");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [
        revisionEntry({
          topicId: topic.id,
          kind: "Post",
          version: 2,
          briefVersion: 2,
          text: "Head saved body",
          revision: 2,
          editorial: approved(),
        }),
        revisionEntry({
          topicId: topic.id,
          kind: "Post",
          version: 1,
          briefVersion: 1,
          text: "Older saved body",
          revision: 1,
        }),
      ],
      choices: [choice(2), choice(1)],
    }),
  };
  const { outputs } = await openOutputs(
    t,
    { active: [topic], views },
    topic.id,
    "Post",
  );
  const region = reviewRegion(outputs, "Post", 2);
  await region.waitFor();
  assert.equal(
    await outputs().getByRole("region", { name: /Private review/ }).count(),
    1,
    "exactly one saved review region",
  );
  assert.equal(
    await reviewRegion(outputs, "Post", 1).count(),
    0,
    "the older revision carries no review region",
  );
  assert.equal(
    await reviewRegions(outputs).count(),
    1,
    "the region is rendered once",
  );
  assert.equal(
    (await region.locator('[data-part="revision-text"]').textContent()).trim(),
    "Head saved body",
    "the region shows the head's saved text",
  );
  assert.equal(
    (await region.locator('[data-part="review-brief"]').textContent()).trim(),
    "Post r2 · Brief 2",
    "the region shows the head's linked brief version",
  );
  assert.equal(
    await row(outputs, revisionId(2))
      .locator('[data-role="saved-review"]')
      .count(),
    1,
    "the region is attached to history[0]",
  );
  assert.equal(
    await row(outputs, revisionId(1))
      .locator('[data-role="saved-review"]')
      .count(),
    0,
    "no region is attached to the older row",
  );
});

// --- AC-3: the region is independent of the editable draft and brief ------

test("AC-3: editing Draft or selecting a different brief leaves the review region on the saved text and brief", async (t) => {
  const topic = post(1, "Independent review");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [
        revisionEntry({
          topicId: topic.id,
          kind: "Post",
          version: 2,
          briefVersion: 2,
          snapshot: 2,
          text: "Original saved text",
          revision: 2,
          editorial: inReview(),
        }),
      ],
      choices: [choice(3), choice(2)],
    }),
  };
  const { outputs } = await openOutputs(
    t,
    { active: [topic], views },
    topic.id,
    "Post",
  );
  const region = reviewRegion(outputs, "Post", 2);
  await region.waitFor();
  const draft = outputs().locator('[data-role="outputs-draft"]');
  const brief = outputs().locator('[data-role="outputs-brief"]');
  assert.equal(
    await brief.inputValue(),
    choice(3).snapshotId,
    "the newest brief is selected first",
  );

  await draft.fill("Unsaved rewrite of the head");
  await brief.selectOption(choice(2).snapshotId);

  assert.equal(
    await draft.inputValue(),
    "Unsaved rewrite of the head",
    "the draft took the edit",
  );
  assert.equal(
    await brief.inputValue(),
    choice(2).snapshotId,
    "the selector took the brief change",
  );
  assert.equal(
    (await region.locator('[data-part="revision-text"]').textContent()).trim(),
    "Original saved text",
    "the region still shows the saved head text",
  );
  assert.equal(
    (await region.locator('[data-part="review-brief"]').textContent()).trim(),
    "Post r2 · Brief 2",
    "the region still shows the head's linked brief version",
  );
});

// --- AC-4: every history entry carries its editorial label ----------------

test("AC-4: opening a mixed history labels each entry Draft, In review, Approved or Changes requested", async (t) => {
  const topic = post(1, "Mixed history");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [
        revisionEntry({
          topicId: topic.id,
          kind: "Post",
          version: 4,
          briefVersion: 4,
          text: "Approved body",
          revision: 4,
          editorial: approved(),
        }),
        revisionEntry({
          topicId: topic.id,
          kind: "Post",
          version: 3,
          briefVersion: 3,
          text: "Reviewing body",
          revision: 3,
          editorial: inReview(),
        }),
        revisionEntry({
          topicId: topic.id,
          kind: "Post",
          version: 2,
          briefVersion: 2,
          text: "Rejected body",
          revision: 2,
          editorial: changesRequested("Show metric units"),
        }),
        revisionEntry({
          topicId: topic.id,
          kind: "Post",
          version: 1,
          briefVersion: 1,
          text: "Undecided body",
          revision: 1,
        }),
      ],
      choices: [choice(4), choice(1)],
    }),
  };
  const { outputs } = await openOutputs(
    t,
    { active: [topic], views },
    topic.id,
    "Post",
  );
  await reviewRegions(outputs).first().waitFor();
  const expected = [
    [4, "Approved"],
    [3, "In review"],
    [2, "Changes requested"],
    [1, "Draft"],
  ];
  for (const [version, status] of expected) {
    assert.equal(
      (await entryStatus(outputs, revisionId(version)).textContent()).trim(),
      status,
      `r${version} label`,
    );
  }
});

// --- AC-5: a Changes requested note stays literal text ---------------------

test("AC-5: a Changes requested note renders as literal text on its own revision only", async (t) => {
  const topic = post(1, "Literal notes");
  const headNote = "<b>Show units</b> & keep <script>x</script>";
  const olderNote = "<em>Older note</em>";
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [
        revisionEntry({
          topicId: topic.id,
          kind: "Post",
          version: 3,
          briefVersion: 3,
          text: "Head body",
          revision: 3,
          editorial: changesRequested(headNote),
        }),
        revisionEntry({
          topicId: topic.id,
          kind: "Post",
          version: 2,
          briefVersion: 2,
          text: "Older body",
          revision: 2,
          editorial: changesRequested(olderNote),
        }),
        revisionEntry({
          topicId: topic.id,
          kind: "Post",
          version: 1,
          briefVersion: 1,
          text: "Approved body",
          revision: 1,
          editorial: approved(),
        }),
      ],
      choices: [choice(3), choice(1)],
    }),
  };
  const { outputs } = await openOutputs(
    t,
    { active: [topic], views },
    topic.id,
    "Post",
  );
  const head = row(outputs, revisionId(3));
  const older = row(outputs, revisionId(2));
  await head.locator('[data-part="review-note"]').waitFor();
  assert.equal(
    (await head.locator('[data-part="review-note"]').textContent()).trim(),
    headNote,
    "the head's note is literal text",
  );
  assert.equal(
    (await older.locator('[data-part="review-note"]').textContent()).trim(),
    olderNote,
    "the older revision keeps its own note",
  );
  assert.equal(
    await head.getByText(olderNote, { exact: true }).count(),
    0,
    "the head row does not carry the older note",
  );
  assert.equal(
    await older.getByText(headNote, { exact: true }).count(),
    0,
    "the older row does not carry the head note",
  );
  assert.equal(
    await row(outputs, revisionId(1))
      .locator('[data-part="review-note"]')
      .count(),
    0,
    "an approved revision has no note",
  );
  const markup = await outputs()
    .locator('[data-role="outputs-history"]')
    .evaluate((el) => ({
      b: el.querySelectorAll("b").length,
      em: el.querySelectorAll("em").length,
      script: el.querySelectorAll("script").length,
    }));
  assert.deepEqual(markup, { b: 0, em: 0, script: 0 }, "no markup is parsed");
});

// --- AC-6: a flagged head leads with Recheck -------------------------------

test("AC-6: a flagged Approved head shows Recheck as primary with Approved kept as history", async (t) => {
  const topic = post(1, "Flagged approval");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [
        revisionEntry({
          topicId: topic.id,
          kind: "Post",
          version: 2,
          briefVersion: 2,
          text: "Approved but flagged body",
          revision: 2,
          needsReview: true,
          editorial: approved(),
        }),
      ],
      choices: [choice(2)],
    }),
  };
  const { outputs } = await openOutputs(
    t,
    { active: [topic], views },
    topic.id,
    "Post",
  );
  const head = row(outputs, revisionId(2));
  const region = reviewRegion(outputs, "Post", 2);
  await region.waitFor();

  assert.equal(
    (await head.locator("h4").textContent()).trim(),
    "r2 · Brief 2",
    "the saved heading is unchanged",
  );
  assert.equal(
    (await head.locator('[data-role="needs-review"]').textContent()).trim(),
    "Needs review",
    "the evidence warning pill is unchanged",
  );
  assert.equal(
    (await region.locator('[data-role="review-primary"]').textContent()).trim(),
    "Recheck",
    "Recheck leads the review state",
  );
  assert.equal(
    await region.getByText("Needs review").count(),
    0,
    "the evidence warning stays a separate heading marker",
  );
  assert.match(
    (await region.locator('[data-role="recorded"]').textContent()).trim(),
    /Approved/,
    "the recorded outcome stays visible as history",
  );
  assert.equal(
    (await entryStatus(outputs, revisionId(2)).textContent()).trim(),
    "Approved",
    "the flagged revision is still labelled with its returned status",
  );
});

// --- AC-7: each kind keeps its own review state ----------------------------

test("AC-7: switching from Post to Video on Both shows only Video's review state after a delayed Post read", async (t) => {
  const topic = both(1, "Both kinds reviewed", "Color");
  const postView = revisionView(topic.id, "Post", {
    history: [
      revisionEntry({
        topicId: topic.id,
        kind: "Post",
        version: 1,
        briefVersion: 1,
        text: "Post review body",
        revision: 1,
        editorial: approved(),
      }),
    ],
    choices: [choice(1)],
  });
  const videoView = revisionView(topic.id, "Video", {
    history: [
      revisionEntry({
        topicId: topic.id,
        kind: "Video",
        version: 2,
        briefVersion: 1,
        text: "Video review body",
        revision: 2,
        editorial: inReview(),
      }),
    ],
    choices: [choice(1)],
  });
  let releasePost;
  const postGate = new Promise((resolve) => {
    releasePost = resolve;
  });
  const { page, outputs, waitForCollection, openOutputs } = await studio(t, {
    active: [topic],
    views: {
      [`${topic.id}:Post`]: postView,
      [`${topic.id}:Video`]: videoView,
    },
    intercept: async ({ route, request, url }) => {
      if (
        request.method() !== "GET" ||
        url.pathname !== `/api/topics/${topic.id}/outputs/Post/revisions`
      ) {
        return false;
      }
      await postGate;
      await route.fulfill(ok(postView));
      return true;
    },
  });
  try {
    await waitForCollection([topic.id]);
    const videoLoaded = waitForRevisions(page, topic.id, "Video");
    await openOutputs(topic.id);
    await outputs()
      .locator('[data-role="outputs-kinds"] button', { hasText: "Video" })
      .click();
    await videoLoaded;
    const videoRegion = reviewRegion(outputs, "Video", 2);
    await videoRegion.waitFor();

    releasePost();
    await page.waitForTimeout(150);

    assert.equal(
      (await videoRegion
        .locator('[data-part="revision-text"]')
        .textContent()).trim(),
      "Video review body",
      "the mounted kind keeps its saved review text",
    );
    assert.equal(
      await reviewRegions(outputs).count(),
      1,
      "only the active kind's review region is rendered",
    );
    assert.equal(
      await outputs().getByRole("region", { name: /Post r\d+ Private review/ }).count(),
      0,
      "the superseded Post review never mounts",
    );
    assert.equal(
      await outputs().getByText("Post review body", { exact: true }).count(),
      0,
      "the superseded Post head text never reaches the panel",
    );
    assert.equal(
      (
        await outputs()
          .locator('[data-role="outputs-kinds"] button[aria-pressed="true"]')
          .textContent()
      ).trim(),
      "Video",
      "Video stays the active kind",
    );
  } finally {
    releasePost();
  }
});

// --- AC-10: the saved review region fits every viewport --------------------

for (const width of [390, 768, 1440]) {
  test(`AC-10: at ${width}px the saved review region fits the viewport with a long unbroken change reason`, async (t) => {
    const topic = post(1, `Unbroken reason ${width}`);
    const reason = `Reason-${"z".repeat(450)}`;
    const views = {
      [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
        history: [
          revisionEntry({
            topicId: topic.id,
            kind: "Post",
            version: 1,
            briefVersion: 1,
            text: "Saved body for the reason check",
            revision: 1,
            editorial: changesRequested(reason),
          }),
        ],
        choices: [choice(1)],
      }),
    };
    const { page, outputs, detail } = await openOutputs(
      t,
      { width, height: 900, active: [topic], views },
      topic.id,
      "Post",
    );
    const region = reviewRegion(outputs, "Post", 1);
    await region.waitFor();
    const note = outputs()
      .locator('[data-role="outputs-history"] > li')
      .locator('[data-part="review-note"]');
    assert.equal(await note.textContent(), reason, "the whole reason renders");

    const geometry = await region.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const noteEl = el
        .closest("li")
        .querySelector('[data-part="review-note"]');
      const noteRect = noteEl.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        noteScrollWidth: noteEl.scrollWidth,
        noteClientWidth: noteEl.clientWidth,
        noteRight: noteRect.right,
      };
    });
    assert.ok(
      geometry.left >= 0 && geometry.right <= width,
      `the review region stays in the viewport: ${JSON.stringify(geometry)}`,
    );
    assert.ok(
      geometry.scrollWidth <= geometry.clientWidth,
      `the review region does not scroll sideways: ${JSON.stringify(geometry)}`,
    );
    assert.ok(
      geometry.noteScrollWidth <= geometry.noteClientWidth,
      `the reason does not scroll sideways: ${JSON.stringify(geometry)}`,
    );
    assert.ok(
      geometry.noteRight <= width,
      `the reason stays inside the viewport: ${JSON.stringify(geometry)}`,
    );
    const pageWidths = await page.evaluate(() => ({
      viewport: window.innerWidth,
      document: document.documentElement.scrollWidth,
      body: document.body.scrollWidth,
    }));
    assert.ok(
      pageWidths.document <= pageWidths.viewport,
      `document width ${pageWidths.document} exceeds ${pageWidths.viewport}`,
    );
    assert.ok(
      pageWidths.body <= pageWidths.viewport,
      `body width ${pageWidths.body} exceeds ${pageWidths.viewport}`,
    );
    const dialogWidths = await detail().evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    assert.ok(
      dialogWidths.scrollWidth <= dialogWidths.clientWidth,
      `dialog content width ${dialogWidths.scrollWidth} exceeds ${dialogWidths.clientWidth}`,
    );
  });
}
