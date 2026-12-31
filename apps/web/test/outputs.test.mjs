// Browser scenarios for US-005: Outputs from Topics and Archive, independent
// format histories, eligible brief choices, Reload selection rules, errors,
// responsive panels and keyboard focus. Every scenario runs against the built
// Next app on a free loopback port and intercepts /api/topics requests.
import test from "node:test";
import assert from "node:assert/strict";
import {
  studio,
  studioBase,
  id,
  snapshotId,
  post,
  video,
  both,
  ok,
  httpError,
  choice,
  revisionEntry,
  revisionView,
} from "./outputs-browser.mjs";

const selectedKindButton = (outputs) =>
  outputs.locator('[data-role="outputs-kinds"] button[aria-pressed="true"]');

const outputsResponse = (page, topicId, kind) => {
  const expected = `/api/topics/${topicId}/outputs/${kind}/revisions`;
  return page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === expected;
  });
};

// --- AC-1: open Outputs from Topics and Archive ----------------------------

test("AC-1: opening Outputs from Topics and Archive observes GET for the selected kind", async (t) => {
  const active = [
    post(1, "Active post topic"),
    video(2, "Active video topic", "Simple"),
    both(3, "Active both topic", "Documentary"),
  ];
  const archived = [
    video(4, "Archived video topic", "Color"),
    both(5, "Archived both topic", "Simple"),
  ];
  const views = {};
  for (const topic of [...active, ...archived]) {
    const kinds = topic.format === "Both" ? ["Post", "Video"] : [topic.format];
    for (const kind of kinds) {
      views[`${topic.id}:${kind}`] = revisionView(topic.id, kind, {
        history: [],
        choices: [choice(1)],
      });
    }
  }
  const {
    page,
    requests,
    outputs,
    waitForCollection,
    openOutputs,
    closeDetail,
    showCollection,
  } = await studio(t, { active, archived, views });

  const assertOpening = async (topic) => {
    const expectedKind = topic.format === "Video" ? "Video" : "Post";
    const expectedPath = `/api/topics/${topic.id}/outputs/${expectedKind}/revisions`;
    const before = requests.length;
    const response = outputsResponse(page, topic.id, expectedKind);
    await openOutputs(topic.id);
    await response;
    await outputs().locator('[data-role="outputs-brief"]').waitFor();
    assert.equal(
      (await selectedKindButton(outputs()).textContent()).trim(),
      expectedKind,
      `${topic.title} selected kind`,
    );
    const opened = requests.slice(before);
    assert.deepEqual(
      opened.filter((entry) => entry.path.includes("/outputs/")),
      [{ method: "GET", path: expectedPath, body: null }],
      `${topic.title} requested only the selected kind`,
    );
    await closeDetail();
  };

  await waitForCollection(active.map((topic) => topic.id));
  for (const topic of active) await assertOpening(topic);

  await showCollection("Archive");
  await waitForCollection(archived.map((topic) => topic.id));
  for (const topic of archived) await assertOpening(topic);
});

// --- AC-2: single-format topics offer only their configured output -------

test("AC-2: a single-format topic offers only its configured output", async (t) => {
  const postTopic = post(1, "Post only topic");
  const videoTopic = video(2, "Video only topic", "Documentary");
  const views = {
    [`${postTopic.id}:Post`]: revisionView(postTopic.id, "Post", {
      history: [],
      choices: [choice(1)],
    }),
    [`${videoTopic.id}:Video`]: revisionView(videoTopic.id, "Video", {
      history: [],
      choices: [choice(1)],
    }),
  };
  const { page, outputs, waitForCollection, openOutputs, closeDetail } =
    await studio(t, { active: [postTopic, videoTopic], views });
  await waitForCollection([postTopic.id, videoTopic.id]);

  const responseForPost = outputsResponse(page, postTopic.id, "Post");
  await openOutputs(postTopic.id);
  await responseForPost;
  await outputs().locator('[data-role="outputs-brief"]').waitFor();
  assert.deepEqual(
    (await outputs().locator('[data-role="outputs-kinds"] button').allTextContents()).map(
      (text) => text.trim(),
    ),
    ["Post"],
    "Post-only topic offers only Post",
  );
  assert.equal(
    await outputs()
      .getByRole("button", { name: "Post", exact: true })
      .getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(
    await outputs().getByRole("button", { name: "Video", exact: true }).count(),
    0,
  );
  await closeDetail();

  const responseForVideo = outputsResponse(page, videoTopic.id, "Video");
  await openOutputs(videoTopic.id);
  await responseForVideo;
  await outputs().locator('[data-role="outputs-brief"]').waitFor();
  assert.deepEqual(
    (await outputs().locator('[data-role="outputs-kinds"] button').allTextContents()).map(
      (text) => text.trim(),
    ),
    ["Video"],
    "Video-only topic offers only Video",
  );
  assert.equal(
    await outputs()
      .getByRole("button", { name: "Video", exact: true })
      .getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(
    await outputs().getByRole("button", { name: "Post", exact: true }).count(),
    0,
  );
});

// --- AC-3: Both switches between independent histories --------------------

test("AC-3: on Both, switching from Post to Video replaces the Post history with the Video history", async (t) => {
  const topic = both(1, "Both histories topic", "Color");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [
        revisionEntry({
          topicId: topic.id,
          kind: "Post",
          version: 2,
          briefVersion: 2,
          text: "Post revision two",
          revision: 202,
        }),
        revisionEntry({
          topicId: topic.id,
          kind: "Post",
          version: 1,
          briefVersion: 1,
          text: "Post revision one",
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
          text: "Video revision one",
          revision: 301,
        }),
      ],
      choices: [choice(1)],
    }),
  };
  const { page, outputs, waitForCollection, openOutputs } = await studio(t, {
    active: [topic],
    views,
  });
  await waitForCollection([topic.id]);
  const postResponse = outputsResponse(page, topic.id, "Post");
  await openOutputs(topic.id);
  await postResponse;
  await outputs().locator('[data-role="outputs-history"]').getByText("Post revision two", { exact: true }).waitFor();
  assert.equal(
    await outputs().getByText("Video revision one", { exact: true }).count(),
    0,
  );

  const videoResponse = outputsResponse(page, topic.id, "Video");
  await outputs()
    .getByRole("button", { name: "Video", exact: true })
    .click();
  await videoResponse;
  await outputs().locator('[data-role="outputs-history"]').getByText("Video revision one", { exact: true }).waitFor();
  assert.equal(
    await outputs().getByText("Post revision two", { exact: true }).count(),
    0,
  );
  assert.equal(
    await outputs().getByText("Post revision one", { exact: true }).count(),
    0,
  );
  assert.equal(
    await outputs()
      .getByRole("button", { name: "Video", exact: true })
      .getAttribute("aria-pressed"),
    "true",
  );
});

// --- AC-4: a late GET cannot replace the active history -------------------

test("AC-4: a late Post response after switching to Video cannot replace the active Video history", async (t) => {
  const topic = both(1, "Late kind topic", "Color");
  const gate = Promise.withResolvers();
  const postView = revisionView(topic.id, "Post", {
    history: [
      revisionEntry({
        topicId: topic.id,
        kind: "Post",
        version: 1,
        briefVersion: 1,
        text: "Stale post history",
        revision: 401,
      }),
    ],
    choices: [choice(1)],
  });
  const videoView = revisionView(topic.id, "Video", {
    history: [
      revisionEntry({
        topicId: topic.id,
        kind: "Video",
        version: 1,
        briefVersion: 1,
        text: "Active video history",
        revision: 402,
      }),
    ],
    choices: [choice(1)],
  });
  try {
    const { page, outputs, waitForCollection, openOutputs } = await studio(t, {
      active: [topic],
      views: { [`${topic.id}:Post`]: postView, [`${topic.id}:Video`]: videoView },
      intercept: async ({ route, url }) => {
        if (url.pathname === `/api/topics/${topic.id}/outputs/Post/revisions`) {
          await gate.promise;
          await route.fulfill(ok(postView));
          return true;
        }
        return false;
      },
    });
    await waitForCollection([topic.id]);
    const postRequested = page.waitForRequest(
      (request) =>
        new URL(request.url()).pathname ===
        `/api/topics/${topic.id}/outputs/Post/revisions`,
    );
    await openOutputs(topic.id);
    await postRequested;

    const videoResponse = outputsResponse(page, topic.id, "Video");
    await outputs()
      .getByRole("button", { name: "Video", exact: true })
      .click();
    await videoResponse;
    await outputs().locator('[data-role="outputs-history"]').getByText("Active video history", { exact: true }).waitFor();

    gate.resolve();
    await page.waitForTimeout(200);
    assert.equal(
      await outputs().locator('[data-role="outputs-history"]').getByText("Active video history", { exact: true }).count(),
      1,
      "the active Video history stays",
    );
    assert.equal(
      await outputs().getByText("Stale post history", { exact: true }).count(),
      0,
      "the late Post history is discarded",
    );
  } finally {
    gate.resolve();
  }
});

test("AC-4: a late response for a previous topic cannot replace the active history", async (t) => {
  const slow = post(1, "Slow topic");
  const fast = post(2, "Fast topic");
  const gate = Promise.withResolvers();
  const slowView = revisionView(slow.id, "Post", {
    history: [
      revisionEntry({
        topicId: slow.id,
        kind: "Post",
        version: 1,
        briefVersion: 1,
        text: "Stale slow topic history",
        revision: 411,
      }),
    ],
    choices: [choice(1)],
  });
  const fastView = revisionView(fast.id, "Post", {
    history: [
      revisionEntry({
        topicId: fast.id,
        kind: "Post",
        version: 1,
        briefVersion: 1,
        text: "Active fast topic history",
        revision: 412,
      }),
    ],
    choices: [choice(1)],
  });
  try {
    const { page, outputs, waitForCollection, openOutputs, closeDetail } =
      await studio(t, {
        active: [slow, fast],
        views: {
          [`${slow.id}:Post`]: slowView,
          [`${fast.id}:Post`]: fastView,
        },
        intercept: async ({ route, url }) => {
          if (url.pathname === `/api/topics/${slow.id}/outputs/Post/revisions`) {
            await gate.promise;
            await route.fulfill(ok(slowView));
            return true;
          }
          return false;
        },
      });
    await waitForCollection([slow.id, fast.id]);
    const slowRequested = page.waitForRequest(
      (request) =>
        new URL(request.url()).pathname ===
        `/api/topics/${slow.id}/outputs/Post/revisions`,
    );
    await openOutputs(slow.id);
    await slowRequested;
    await closeDetail();

    const fastResponse = outputsResponse(page, fast.id, "Post");
    await openOutputs(fast.id);
    await fastResponse;
    await outputs()
      .locator('[data-role="outputs-history"]')
      .getByText("Active fast topic history", { exact: true })
      .waitFor();

    gate.resolve();
    await page.waitForTimeout(200);
    assert.equal(
      await outputs()
        .locator('[data-role="outputs-history"]')
        .getByText("Active fast topic history", { exact: true })
        .count(),
      1,
      "the fast topic history stays",
    );
    assert.equal(
      await outputs()
        .getByText("Stale slow topic history", { exact: true })
        .count(),
      0,
      "the previous topic response is discarded",
    );
  } finally {
    gate.resolve();
  }
});

// --- AC-6: newest-first literal history rows ------------------------------

test("AC-6: opening Post revisions shows newest-first rN · Brief M rows with literal markup and line breaks", async (t) => {
  const topic = post(1, "Literal history topic");
  const markup =
    '<b>bold</b> & <img src="https://example.org/pixel.png" onerror="window.__pwned=1">';
  const multiline = `Second line starts\n${markup}`;
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [
        revisionEntry({
          topicId: topic.id,
          kind: "Post",
          version: 3,
          briefVersion: 2,
          text: multiline,
          revision: 603,
        }),
        revisionEntry({
          topicId: topic.id,
          kind: "Post",
          version: 2,
          briefVersion: 1,
          text: "Middle saved text",
          revision: 602,
        }),
        revisionEntry({
          topicId: topic.id,
          kind: "Post",
          version: 1,
          briefVersion: 1,
          text: "First saved text",
          revision: 601,
        }),
      ],
      choices: [choice(2), choice(1)],
    }),
  };
  const { page, outputs, waitForCollection, openOutputs } = await studio(t, {
    active: [topic],
    views,
  });
  await waitForCollection([topic.id]);
  const response = outputsResponse(page, topic.id, "Post");
  await openOutputs(topic.id);
  await response;
  const rows = outputs().locator('[data-role="outputs-history"] > li');
  await rows.first().waitFor();
  assert.equal(await rows.count(), 3);
  assert.deepEqual(
    await rows.evaluateAll((els) =>
      els.map((el) => el.querySelector("h4")?.textContent?.trim()),
    ),
    ["r3 · Brief 2", "r2 · Brief 1", "r1 · Brief 1"],
    "rows are labelled rN · Brief M newest first",
  );
  assert.deepEqual(
    await rows
      .locator('[data-part="revision-text"]')
      .evaluateAll((els) => els.map((el) => el.textContent)),
    [multiline, "Middle saved text", "First saved text"],
    "saved text is rendered literally",
  );
  assert.equal(
    await rows
      .first()
      .locator('[data-part="revision-text"]')
      .evaluate((el) => getComputedStyle(el).whiteSpace),
    "pre-wrap",
    "line breaks in saved text stay visible",
  );
  assert.equal(
    await outputs().locator("b, img, script, a, iframe").count(),
    0,
    "markup in saved text creates no elements",
  );
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.__pwned ?? null), null);
});

// --- AC-7: amber Needs review beside the original brief reference --------

test("AC-7: flagged rows display an amber #FFCC81 Needs review label beside their brief reference", async (t) => {
  const topic = post(1, "Review label topic");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [
        revisionEntry({
          topicId: topic.id,
          kind: "Post",
          version: 2,
          briefVersion: 3,
          text: "Clean revision",
          needsReview: false,
          revision: 702,
        }),
        revisionEntry({
          topicId: topic.id,
          kind: "Post",
          version: 1,
          briefVersion: 1,
          text: "Flagged revision",
          needsReview: true,
          revision: 701,
        }),
      ],
      choices: [choice(3)],
    }),
  };
  const { page, outputs, waitForCollection, openOutputs } = await studio(t, {
    active: [topic],
    views,
  });
  await waitForCollection([topic.id]);
  const response = outputsResponse(page, topic.id, "Post");
  await openOutputs(topic.id);
  await response;
  const clean = outputs().locator('[data-role="outputs-history"] > li[data-version="2"]');
  const flagged = outputs().locator('[data-role="outputs-history"] > li[data-version="1"]');
  await flagged.waitFor();
  assert.equal(await clean.locator('[data-role="needs-review"]').count(), 0);
  const label = flagged.locator('[data-role="needs-review"]');
  assert.equal(await label.count(), 1);
  assert.equal((await label.textContent()).trim(), "Needs review");
  const placement = await flagged.evaluate((row) => {
    const title = row.querySelector("h4");
    const badge = row.querySelector('[data-role="needs-review"]');
    return {
      title: title?.textContent?.trim(),
      heading: (title?.parentElement?.textContent ?? "")
        .replace(/\s+/g, " ")
        .trim(),
      beside: title?.parentElement === badge?.parentElement,
    };
  });
  assert.equal(placement.title, "r1 · Brief 1");
  assert.equal(placement.beside, true, "the label sits beside Brief 1");
  assert.match(placement.heading, /^r1 · Brief 1\s*Needs review$/);
  assert.equal(
    await label.evaluate((el) => getComputedStyle(el).color),
    "rgb(255, 204, 129)",
    "the label uses amber #FFCC81",
  );
});

// --- AC-8: first load lists every choice and selects the newest ------------

test("AC-8: the first successful load lists every choice by brief version with the newest selected", async (t) => {
  const topic = post(1, "Brief choices topic");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [],
      choices: [choice(3), choice(2), choice(1)],
    }),
  };
  const { page, outputs, waitForCollection, openOutputs } = await studio(t, {
    active: [topic],
    views,
  });
  await waitForCollection([topic.id]);
  const response = outputsResponse(page, topic.id, "Post");
  await openOutputs(topic.id);
  await response;
  const select = outputs().locator('[data-role="outputs-brief"]');
  await select.waitFor();
  assert.deepEqual(
    (await select.locator("option").allTextContents()).map((text) => text.trim()),
    ["Brief 3", "Brief 2", "Brief 1"],
  );
  assert.deepEqual(
    await select
      .locator("option")
      .evaluateAll((els) => els.map((el) => el.value)),
    [snapshotId(3), snapshotId(2), snapshotId(1)],
  );
  assert.equal(await select.inputValue(), snapshotId(3), "the newest is selected");
});

// --- AC-9: empty history ---------------------------------------------------

test("AC-9: an empty history displays No revisions yet", async (t) => {
  const topic = post(1, "Empty history topic");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [],
      choices: [choice(1)],
    }),
  };
  const { page, outputs, waitForCollection, openOutputs } = await studio(t, {
    active: [topic],
    views,
  });
  await waitForCollection([topic.id]);
  const response = outputsResponse(page, topic.id, "Post");
  await openOutputs(topic.id);
  await response;
  const empty = outputs().locator('[data-role="outputs-empty"]');
  await empty.waitFor();
  assert.equal((await empty.textContent()).trim(), "No revisions yet.");
  assert.equal(await outputs().locator('[data-role="outputs-history"]').count(), 0);
});

// --- AC-10: empty choices --------------------------------------------------

test("AC-10: empty choices display Freeze a brief first", async (t) => {
  const topic = post(1, "No eligible briefs topic");
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [
        revisionEntry({
          topicId: topic.id,
          kind: "Post",
          version: 1,
          briefVersion: 1,
          text: "Saved without eligible brief",
          needsReview: true,
          revision: 1001,
        }),
      ],
      choices: [],
    }),
  };
  const { page, outputs, waitForCollection, openOutputs } = await studio(t, {
    active: [topic],
    views,
  });
  await waitForCollection([topic.id]);
  const response = outputsResponse(page, topic.id, "Post");
  await openOutputs(topic.id);
  await response;
  await outputs()
    .getByText("Confirm the brief to start writing.", { exact: true })
    .waitFor();
  assert.equal(await outputs().locator('[data-role="outputs-brief"]').count(), 0);
  assert.equal(
    await outputs().locator('[data-role="outputs-history"]').getByText("Saved without eligible brief", { exact: true }).count(),
    1,
    "the saved history still shows beside the empty choices",
  );
});

// --- AC-11: Reload selection rules ----------------------------------------

test("AC-11: Outputs Reload retains a still eligible selection instead of the newest choice", async (t) => {
  const topic = post(1, "Reload retains topic");
  const first = revisionView(topic.id, "Post", {
    history: [],
    choices: [choice(3), choice(1)],
  });
  const refreshed = revisionView(topic.id, "Post", {
    history: [],
    choices: [choice(4), choice(1), choice(3)],
  });
  const { page, outputs, fixture, waitForCollection, openOutputs } = await studio(
    t,
    {
      active: [topic],
      views: { [`${topic.id}:Post`]: first },
    },
  );
  await waitForCollection([topic.id]);
  const initial = outputsResponse(page, topic.id, "Post");
  await openOutputs(topic.id);
  await initial;
  const select = outputs().locator('[data-role="outputs-brief"]');
  await select.waitFor();
  assert.equal(await select.inputValue(), snapshotId(3));
  await select.selectOption(snapshotId(1));

  fixture.setView(topic.id, "Post", refreshed);
  const reloaded = outputsResponse(page, topic.id, "Post");
  await outputs()
    .getByRole("button", { name: "Reload drafts", exact: true })
    .click();
  await reloaded;
  await page.waitForFunction(
    (value) => {
      const element = document.querySelector('[data-role="outputs-brief"]');
      return [...(element?.options ?? [])].some((option) => option.value === value);
    },
    snapshotId(4),
  );
  assert.equal(await select.inputValue(), snapshotId(1), "Brief 1 stays selected");
  assert.deepEqual(
    (await select.locator("option").allTextContents()).map((text) => text.trim()),
    ["Brief 4", "Brief 1", "Brief 3"],
  );
});

test("AC-11: Outputs Reload leaves the selector unselected when the selected brief is no longer eligible", async (t) => {
  const topic = post(1, "Reload ineligible topic");
  const first = revisionView(topic.id, "Post", {
    history: [],
    choices: [choice(3), choice(2)],
  });
  const refreshed = revisionView(topic.id, "Post", {
    history: [],
    choices: [choice(4)],
  });
  const { page, outputs, fixture, waitForCollection, openOutputs } = await studio(
    t,
    {
      active: [topic],
      views: { [`${topic.id}:Post`]: first },
    },
  );
  await waitForCollection([topic.id]);
  const initial = outputsResponse(page, topic.id, "Post");
  await openOutputs(topic.id);
  await initial;
  const select = outputs().locator('[data-role="outputs-brief"]');
  await select.waitFor();
  assert.equal(await select.inputValue(), snapshotId(3));
  await select.selectOption(snapshotId(2));

  fixture.setView(topic.id, "Post", refreshed);
  const reloaded = outputsResponse(page, topic.id, "Post");
  await outputs()
    .getByRole("button", { name: "Reload drafts", exact: true })
    .click();
  await reloaded;
  await page.waitForFunction(
    (value) => {
      const element = document.querySelector('[data-role="outputs-brief"]');
      return [...(element?.options ?? [])].some((option) => option.value === value);
    },
    snapshotId(4),
  );
  assert.equal(await select.inputValue(), "", "the selector is unselected");
  assert.deepEqual(
    (await select.locator("option").allTextContents()).map((text) => text.trim()),
    ["Select a brief", "Brief 4"],
    "the remaining choice is not silently selected",
  );
  assert.equal(
    await select.evaluate((el) => el.selectedOptions[0]?.textContent?.trim()),
    "Select a brief",
  );
});

test("AC-11: Outputs Reload keeps the selector unselected when a previously empty list gains its first option", async (t) => {
  const topic = post(1, "Reload empty choices topic");
  const first = revisionView(topic.id, "Post", {
    history: [],
    choices: [],
  });
  const refreshed = revisionView(topic.id, "Post", {
    history: [],
    choices: [choice(1)],
  });
  const { page, outputs, fixture, waitForCollection, openOutputs } = await studio(
    t,
    {
      active: [topic],
      views: { [`${topic.id}:Post`]: first },
    },
  );
  await waitForCollection([topic.id]);
  const initial = outputsResponse(page, topic.id, "Post");
  await openOutputs(topic.id);
  await initial;
  await outputs()
    .getByText("Confirm the brief to start writing.", { exact: true })
    .waitFor();

  fixture.setView(topic.id, "Post", refreshed);
  const reloaded = outputsResponse(page, topic.id, "Post");
  await outputs()
    .getByRole("button", { name: "Reload drafts", exact: true })
    .click();
  await reloaded;
  const select = outputs().locator('[data-role="outputs-brief"]');
  await select.waitFor();
  assert.equal(await select.inputValue(), "", "the first option is not auto-selected");
  assert.deepEqual(
    (await select.locator("option").allTextContents()).map((text) => text.trim()),
    ["Select a brief", "Brief 1"],
  );
});

// --- AC-12: failed GET preserves confirmed views and offers Reload -------

test("AC-12: a failed initial GET shows a visible error with Reload and recovers on retry", async (t) => {
  const topic = post(1, "Initial failure topic");
  const recovered = revisionView(topic.id, "Post", {
    history: [
      revisionEntry({
        topicId: topic.id,
        kind: "Post",
        version: 1,
        briefVersion: 1,
        text: "Recovered after reload",
        revision: 1201,
      }),
    ],
    choices: [choice(1)],
  });
  let attempts = 0;
  const { page, outputs, waitForCollection, openOutputs } = await studio(t, {
    active: [topic],
    views: { [`${topic.id}:Post`]: recovered },
    intercept: async ({ route, request, url }) => {
      if (
        request.method() === "GET" &&
        url.pathname === `/api/topics/${topic.id}/outputs/Post/revisions`
      ) {
        attempts += 1;
        if (attempts === 1) {
          await route.fulfill(httpError(503));
          return true;
        }
      }
      return false;
    },
  });
  await waitForCollection([topic.id]);
  await openOutputs(topic.id);
  const alert = outputs().getByRole("alert");
  await alert.waitFor();
  assert.match(await alert.textContent(), /could not load/i);
  const reloadButton = alert.getByRole("button", { name: "Reload", exact: true });
  assert.equal(await reloadButton.isVisible(), true);

  const retry = outputsResponse(page, topic.id, "Post");
  await reloadButton.click();
  await retry;
  await outputs()
    .locator('[data-role="outputs-history"]')
    .getByText("Recovered after reload", { exact: true })
    .waitFor();
  assert.equal(await outputs().getByRole("alert").count(), 0);
  assert.equal(attempts, 2);
});

test("AC-12: a failed reload shows an error with Reload while preserving the confirmed history, selection and draft", async (t) => {
  const topic = post(1, "Failed reload topic");
  const view = revisionView(topic.id, "Post", {
    history: [
      revisionEntry({
        topicId: topic.id,
        kind: "Post",
        version: 2,
        briefVersion: 2,
        text: "Confirmed history stays",
        revision: 1211,
      }),
    ],
    choices: [choice(2), choice(1)],
  });
  let failReload = false;
  const { page, outputs, waitForCollection, openOutputs } = await studio(t, {
    active: [topic],
    views: { [`${topic.id}:Post`]: view },
    intercept: async ({ route, request, url }) => {
      if (
        failReload &&
        request.method() === "GET" &&
        url.pathname === `/api/topics/${topic.id}/outputs/Post/revisions`
      ) {
        await route.fulfill(httpError(503));
        return true;
      }
      return false;
    },
  });
  await waitForCollection([topic.id]);
  const initial = outputsResponse(page, topic.id, "Post");
  await openOutputs(topic.id);
  await initial;
  await outputs().locator('[data-role="outputs-history"]').getByText("Confirmed history stays", { exact: true }).waitFor();
  const select = outputs().locator('[data-role="outputs-brief"]');
  await select.selectOption(snapshotId(1));
  await outputs().locator('[data-role="outputs-draft"]').fill("Keep this draft");

  failReload = true;
  const failed = outputsResponse(page, topic.id, "Post");
  await outputs()
    .getByRole("button", { name: "Reload drafts", exact: true })
    .click();
  await failed;
  const alert = outputs().getByRole("alert");
  await alert.waitFor();
  assert.match(await alert.textContent(), /could not refresh/i);
  assert.equal(
    await alert.getByRole("button", { name: "Reload", exact: true }).isVisible(),
    true,
  );
  assert.equal(
    await outputs().locator('[data-role="outputs-history"]').getByText("Confirmed history stays", { exact: true }).count(),
    1,
    "the confirmed history stays visible",
  );
  assert.equal(await select.inputValue(), snapshotId(1), "the selection stays");
  assert.equal(
    await outputs().locator('[data-role="outputs-draft"]').inputValue(),
    "Keep this draft",
  );

  failReload = false;
  const reloaded = outputsResponse(page, topic.id, "Post");
  await alert.getByRole("button", { name: "Reload", exact: true }).click();
  await reloaded;
  await page.waitForFunction(
    () => !document.querySelector('[data-role="outputs"] [role="alert"]'),
  );
  assert.equal(
    await outputs().locator('[data-role="outputs-history"]').getByText("Confirmed history stays", { exact: true }).count(),
    1,
  );
  assert.equal(await select.inputValue(), snapshotId(1));
});

test("AC-12: a failed GET for a second kind keeps each kind's confirmed view separate", async (t) => {
  const topic = both(1, "Per-kind failure topic", "Simple");
  const postView = revisionView(topic.id, "Post", {
    history: [
      revisionEntry({
        topicId: topic.id,
        kind: "Post",
        version: 1,
        briefVersion: 1,
        text: "Confirmed Post history",
        revision: 1221,
      }),
    ],
    choices: [choice(2), choice(1)],
  });
  const videoView = revisionView(topic.id, "Video", {
    history: [
      revisionEntry({
        topicId: topic.id,
        kind: "Video",
        version: 1,
        briefVersion: 1,
        text: "Video history should not replace Post",
        revision: 1222,
      }),
    ],
    choices: [choice(1)],
  });
  const { page, outputs, waitForCollection, openOutputs } = await studio(t, {
    active: [topic],
    views: { [`${topic.id}:Post`]: postView, [`${topic.id}:Video`]: videoView },
    intercept: async ({ route, request, url }) => {
      if (
        request.method() === "GET" &&
        url.pathname === `/api/topics/${topic.id}/outputs/Video/revisions`
      ) {
        await route.fulfill(httpError(503));
        return true;
      }
      return false;
    },
  });
  await waitForCollection([topic.id]);
  const initial = outputsResponse(page, topic.id, "Post");
  await openOutputs(topic.id);
  await initial;
  await outputs().locator('[data-role="outputs-history"]').getByText("Confirmed Post history", { exact: true }).waitFor();
  await outputs().locator('[data-role="outputs-brief"]').selectOption(snapshotId(1));

  const failedVideo = outputsResponse(page, topic.id, "Video");
  await outputs()
    .getByRole("button", { name: "Video", exact: true })
    .click();
  await failedVideo;
  const alert = outputs().getByRole("alert");
  await alert.waitFor();
  assert.match(await alert.textContent(), /could not load/i, "Video starts empty");
  assert.equal(
    await outputs().getByText("Confirmed Post history", { exact: true }).count(),
    0,
    "Post's confirmed history is not shown as Video's",
  );
  assert.equal(
    await outputs().getByText("Video history should not replace Post", { exact: true }).count(),
    0,
  );

  const backToPost = outputsResponse(page, topic.id, "Post");
  await outputs()
    .getByRole("button", { name: "Post", exact: true })
    .click();
  await backToPost;
  await outputs().locator('[data-role="outputs-history"]').getByText("Confirmed Post history", { exact: true }).waitFor();
  assert.equal(
    await outputs().locator('[data-role="outputs-brief"]').inputValue(),
    snapshotId(1),
    "Post's still eligible selection is retained",
  );
});

// --- AC-13: side-by-side panels at 768 and 1440 ---------------------------

for (const width of [768, 1440]) {
  test(`AC-13: at ${width}px the two Outputs panels sit side by side with #1B1C37, #30314C and 16px corners`, async (t) => {
    const topic = both(1, `Panel layout ${width}`, "Color");
    const views = {
      [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
        history: [
          revisionEntry({
            topicId: topic.id,
            kind: "Post",
            version: 1,
            briefVersion: 1,
            text: "Panel layout history",
            revision: 1300 + width,
          }),
        ],
        choices: [choice(1)],
      }),
      [`${topic.id}:Video`]: revisionView(topic.id, "Video", {
        history: [],
        choices: [choice(1)],
      }),
    };
    const { page, outputs, waitForCollection, openOutputs } = await studio(t, {
      width,
      active: [topic],
      views,
    });
    await waitForCollection([topic.id]);
    const response = outputsResponse(page, topic.id, "Post");
    await openOutputs(topic.id);
    await response;
    await outputs().locator('[data-role="outputs-history"]').getByText("Panel layout history", { exact: true }).waitFor();
    const panels = outputs().locator('[data-role="outputs-panel"]');
    assert.equal(await panels.count(), 2);
    const geometry = await panels.evaluateAll((els) =>
      els.map((el) => {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          background: style.backgroundColor,
          border: style.borderTopColor,
          radius: style.borderTopLeftRadius,
        };
      }),
    );
    assert.ok(
      Math.abs(geometry[0].top - geometry[1].top) < 2,
      `panels share a row at ${width}px: ${JSON.stringify(geometry)}`,
    );
    assert.ok(
      geometry[0].right <= geometry[1].left + 1,
      `left panel sits before right panel at ${width}px`,
    );
    assert.ok(
      geometry[0].bottom > geometry[1].top + 1,
      `panels overlap vertically at ${width}px`,
    );
    for (const panel of geometry) {
      assert.equal(panel.background, "rgb(27, 28, 55)", "#1B1C37 background");
      assert.equal(panel.border, "rgb(48, 49, 76)", "#30314C border");
      assert.equal(panel.radius, "16px", "16px corners");
    }
  });
}

// --- AC-14: stacked without overflow at 390 --------------------------------

test("AC-14: at 390px the Outputs panels stack without horizontal overflow for long unbroken text", async (t) => {
  const topic = post(1, "Narrow long text topic");
  const longText = `Long${"x".repeat(1500)}`;
  const views = {
    [`${topic.id}:Post`]: revisionView(topic.id, "Post", {
      history: [
        revisionEntry({
          topicId: topic.id,
          kind: "Post",
          version: 1,
          briefVersion: 1,
          text: longText,
          revision: 1401,
        }),
      ],
      choices: [choice(1)],
    }),
  };
  const { page, outputs, detail, waitForCollection, openOutputs } = await studio(
    t,
    { width: 390, height: 900, active: [topic], views },
  );
  await waitForCollection([topic.id]);
  const response = outputsResponse(page, topic.id, "Post");
  await openOutputs(topic.id);
  await response;
  await outputs().locator('[data-role="outputs-history"] > li').waitFor();
  const geometry = await outputs()
    .locator('[data-role="outputs-panel"]')
    .evaluateAll((els) =>
      els.map((el) => {
        const rect = el.getBoundingClientRect();
        return {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
        };
      }),
    );
  assert.equal(geometry.length, 2);
  assert.ok(
    geometry[1].top >= geometry[0].bottom - 1,
    `panels stack vertically at 390px: ${JSON.stringify(geometry)}`,
  );
  for (const panel of geometry) {
    assert.ok(
      panel.scrollWidth <= panel.clientWidth,
      `panel content width ${panel.scrollWidth} exceeds ${panel.clientWidth}`,
    );
    assert.ok(panel.left >= 0 && panel.right <= 390, "panel stays in the viewport");
  }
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
  const textWidths = await outputs()
    .locator('[data-part="revision-text"]')
    .evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      rectRight: el.getBoundingClientRect().right,
    }));
  assert.ok(textWidths.scrollWidth <= textWidths.clientWidth);
  assert.ok(textWidths.rectRight <= 390, "long text stays inside the viewport");
});

// --- AC-15: visible focus on the selected format control -------------------

test("AC-15: keyboard navigation shows a visible focus indicator on the selected Outputs format control", async (t) => {
  const topic = both(1, "Keyboard focus topic", "Color");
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
  const { page, outputs, waitForCollection, openOutputs } = await studio(t, {
    active: [topic],
    views,
  });
  await waitForCollection([topic.id]);
  const response = outputsResponse(page, topic.id, "Post");
  await openOutputs(topic.id);
  await response;
  const selected = selectedKindButton(outputs());
  await selected.waitFor();
  const before = await selected.evaluate((el) => ({
    focusVisible: el.matches(":focus-visible"),
    outlineStyle: getComputedStyle(el).outlineStyle,
  }));
  assert.equal(before.focusVisible, false);

  let reached = false;
  for (let step = 0; step < 25 && !reached; step += 1) {
    await page.keyboard.press("Tab");
    reached = await selected.evaluate((el) => document.activeElement === el);
  }
  assert.equal(reached, true, "Tab reaches the selected format control");
  const focused = await selected.evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      focusVisible: el.matches(":focus-visible"),
      outlineStyle: style.outlineStyle,
      outlineWidth: parseFloat(style.outlineWidth),
      outlineColor: style.outlineColor,
    };
  });
  assert.equal(focused.focusVisible, true);
  assert.notEqual(focused.outlineStyle, "none");
  assert.ok(
    focused.outlineWidth >= 2,
    `outline width ${focused.outlineWidth} is visible`,
  );
  assert.equal(focused.outlineColor, "rgb(199, 187, 255)");
});
