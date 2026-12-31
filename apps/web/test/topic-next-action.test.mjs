// US-004: one next action per topic, on the library card and in the topic
// header. The built studio runs on a free loopback port with every API request
// intercepted, so the progress rows, runs and briefs are deterministic.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  studio,
  studioBase,
  both,
  ok,
  httpError,
  revisionView,
  choice,
} from "./outputs-browser.mjs";

const topic = both(40, "Synthetic next action topic", "Documentary");
const other = both(41, "Another synthetic topic", "Simple");
const runId = "77777777-7777-4777-8777-000000000040";

/** One valid progress row with no source and no output unless overridden. */
function row(overrides = {}) {
  return {
    id: topic.id,
    hasSource: false,
    verified: false,
    brief: null,
    Post: null,
    Video: null,
    ...overrides,
  };
}

/** A valid stopped run for the Overview's current-run read. */
function stoppedRun() {
  const blocked = { eligible: false, blockedBy: "approval" };
  return {
    topicId: topic.id,
    runId,
    version: 3,
    format: "Both",
    status: "stopped",
    stages: [],
    reason: "Stopped by the creator",
    nextAction: null,
    usage: { completions: 0, remaining: 8 },
    candidates: { brief: null, post: null, video: null },
    citations: [],
    files: [],
    eligibility: { post: blocked, video: blocked, both: blocked },
    worker: null,
  };
}

/** Serve the progress rows, the current run read and the brief view. */
function serve({ rows = [row()], current = null, brief = { verified: [], history: [] } } = {}) {
  return async ({ route, url }) => {
    if (url.pathname === "/api/topic-progress") {
      await route.fulfill(ok(rows));
      return true;
    }
    if (url.pathname.endsWith("/studio/current")) {
      await route.fulfill(current === null ? httpError(404) : ok(current));
      return true;
    }
    if (url.pathname.endsWith("/brief")) {
      await route.fulfill(ok(brief));
      return true;
    }
    if (url.pathname.endsWith("/research")) {
      await route.fulfill(ok({ sources: [], claims: [] }));
      return true;
    }
    return false;
  };
}

const header = (page) => page.locator('[data-role="topic-detail"] .topic-header');
const card = (page, id = topic.id) => page.locator(`[data-topic-id="${id}"]`);

/** Wait until a header button with this exact text is present and enabled. */
async function headerAction(page, name) {
  const action = header(page).getByRole("button", { name, exact: true });
  await action.waitFor();
  await page.waitForFunction((label) => {
    const button = [...document.querySelectorAll('[data-role="topic-detail"] .topic-header button')]
      .find((el) => (el.getAttribute("aria-label") ?? el.textContent ?? "").trim() === label);
    return !!button && !button.disabled;
  }, name);
  return action;
}

test("AC-1 a library card for a topic with no source and no output shows Generate draft with its arrow", async (t) => {
  const h = await studio(t, { active: [topic], intercept: serve({ rows: [row()] }) });
  await h.waitForCollection([topic.id]);
  await card(h.page).getByText("No sources yet").waitFor();
  const action = card(h.page).getByRole("button", { name: "Generate draft →", exact: true });
  assert.equal(await action.count(), 1);
  assert.equal(await action.isVisible(), true);
});

/** What a library card says about each output, by its label. */
const outputs = (page) =>
  card(page).locator(".output-status").evaluateAll((els) =>
    Object.fromEntries(els.map((el) => [
      el.querySelector("span").textContent.trim(),
      el.querySelector("strong").textContent.trim(),
    ])));
const run = (status, post = false, video = false) => ({ status, post, video });

for (const [name, overrides, expected, action] of [
  ["a finished run", { run: run("review", true, true) }, { Post: "Draft ready", "Video script": "Draft ready" }, "Open draft run →"],
  ["a run writing its first draft", { run: run("running") }, { Post: "In progress", "Video script": "Not started" }, "Open draft run →"],
  ["a run past its Post", { run: run("running", true) }, { Post: "Draft ready", "Video script": "In progress" }, "Open draft run →"],
  ["a run stopped before the Video", { run: run("stopped", true) }, { Post: "Draft ready", "Video script": "Needs attention" }, "Open draft run →"],
  ["a blocked run without a draft", { run: run("blocked") }, { Post: "Needs attention", "Video script": "Not started" }, "Open draft run →"],
  ["a finished run that needs a check", { run: run("blocked", true, true) }, { Post: "Needs attention", "Video script": "Needs attention" }, "Open draft run →"],
  [
    "a saved Post and a held run",
    { hasSource: true, verified: true, brief: 1, Post: { version: 2, status: "Approved", needsReview: false }, run: run("blocked", true, true) },
    { "Post r2": "Approved", "Video script": "Needs attention" },
    "Start storyboard →",
  ],
  [
    "saved work beside an unsaved Video",
    { hasSource: true, verified: true, brief: 1, Post: { version: 2, status: "Draft", needsReview: false }, run: run("review", true, true) },
    { "Post r2": "Draft", "Video script": "Draft ready" },
    "Continue Post →",
  ],
  [
    "a saved Post whose Video is only drafted",
    { hasSource: true, verified: true, brief: 1, Post: { version: 2, status: "Approved", needsReview: false }, run: run("review", true, true) },
    { "Post r2": "Approved", "Video script": "Draft ready" },
    "Open draft run →",
  ],
  ["a run status this page does not know", { run: run("paused", true) }, null, "Generate draft →"],
])
  test(`R6 a library card with ${name} says so`, async (t) => {
    const h = await studio(t, { active: [topic], intercept: serve({ rows: [row(overrides)] }) });
    await h.waitForCollection([topic.id]);
    await card(h.page).getByRole("button", { name: action, exact: true }).waitFor();
    if (expected) assert.deepEqual(await outputs(h.page), expected);
    else await card(h.page).getByText("Progress unavailable").waitFor();
  });

test("R6 a drafted output and the card action both open the draft run", async (t) => {
  const h = await studio(t, {
    active: [topic],
    intercept: serve({ rows: [row({ run: run("review", true, true) })], current: stoppedRun() }),
  });
  for (const name of [/^Post\s*Draft ready$/, "Open draft run →"]) {
    await h.page.goto(studioBase());
    await h.waitForCollection([topic.id]);
    await card(h.page).getByRole("button", { name }).click();
    await h.page.getByRole("region", { name: "Guided studio" }).waitFor();
    assert.equal(new URL(h.page.url()).searchParams.get("section"), "studio");
  }
});

test("US-006 AC-4 progress shows Brief 2 confirmed", async (t) => {
  const h = await studio(t, { active: [topic], intercept: serve({ rows: [row({ brief: 2, hasSource: true, verified: true })] }) });
  await h.waitForCollection([topic.id]);
  await card(h.page).getByText("Brief 2 confirmed", { exact: true }).waitFor();
  assert.equal(await card(h.page).getByText("Brief 2 frozen", { exact: true }).count(), 0);
});

test("AC-2 activating that button opens the topic with address parameter section=studio", async (t) => {
  const h = await studio(t, { active: [topic], intercept: serve({ rows: [row()] }) });
  await h.waitForCollection([topic.id]);
  await card(h.page).getByRole("button", { name: "Generate draft →", exact: true }).click();
  await h.detail().waitFor();
  const params = new URL(h.page.url()).searchParams;
  assert.equal(params.get("topic"), topic.id);
  assert.equal(params.get("section"), "studio");
  await h.page.getByRole("region", { name: "Guided studio" }).waitFor();
});

test("AC-3 a library card whose progress request failed shows Generate draft with its arrow", async (t) => {
  const h = await studio(t, {
    active: [topic],
    intercept: async ({ route, url }) => {
      if (url.pathname !== "/api/topic-progress") return false;
      await route.fulfill(httpError(503));
      return true;
    },
  });
  await h.waitForCollection([topic.id]);
  await card(h.page).getByText("Progress unavailable").waitFor();
  const action = card(h.page).getByRole("button", { name: "Generate draft →", exact: true });
  assert.equal(await action.count(), 1);
  assert.equal(await action.isVisible(), true);
});

test("AC-4 the topic header shows Generate draft when progress loads without a row for that topic", async (t) => {
  const h = await studio(t, {
    active: [topic],
    intercept: serve({ rows: [row({ id: other.id })] }),
  });
  await h.waitForCollection([topic.id]);
  await h.openTopic(topic.id);
  const action = await headerAction(h.page, "Generate draft");
  assert.equal(await action.isEnabled(), true);
});

test("AC-5 a topic with an evidence flag on its Post shows the header action Recheck evidence", async (t) => {
  const flagged = row({
    hasSource: true,
    verified: true,
    brief: 1,
    Post: { version: 2, status: "Approved", needsReview: true },
  });
  const h = await studio(t, {
    active: [topic],
    views: { [`${topic.id}:Post`]: revisionView(topic.id, "Post", { choices: [choice(1)] }) },
    intercept: serve({ rows: [flagged] }),
  });
  await h.waitForCollection([topic.id]);
  await h.openTopic(topic.id);
  const action = header(h.page).getByRole("button", { name: "Recheck evidence", exact: true });
  await action.waitFor();
  assert.equal(await action.isVisible(), true);
});

test("AC-6 activating Recheck evidence opens the Brief section", async (t) => {
  const flagged = row({
    hasSource: true,
    verified: true,
    brief: 1,
    Post: { version: 2, status: "Approved", needsReview: true },
  });
  const h = await studio(t, {
    active: [topic],
    views: { [`${topic.id}:Post`]: revisionView(topic.id, "Post", { choices: [choice(1)] }) },
    intercept: serve({ rows: [flagged] }),
  });
  await h.waitForCollection([topic.id]);
  await h.openTopic(topic.id);
  await header(h.page).getByRole("button", { name: "Recheck evidence", exact: true }).click();
  await h.page.getByRole("region", { name: "Topic brief" }).waitFor();
  assert.equal(new URL(h.page.url()).searchParams.get("section"), "brief");
});

test("AC-7 the Overview shows no button whose name ends with the arrow used on library cards", async (t) => {
  const h = await studio(t, { active: [topic], intercept: serve({ rows: [row()] }) });
  await h.waitForCollection([topic.id]);
  await h.openTopic(topic.id);
  // Positive control: the Overview carries the same action without an arrow.
  await headerAction(h.page, "Generate draft");
  await h.detail().getByText("No sources yet").waitFor();
  const names = await h
    .detail()
    .getByRole("button")
    .evaluateAll((els) => els.map((el) => (el.getAttribute("aria-label") ?? el.textContent ?? "").trim()));
  assert.deepEqual(names.filter((name) => name.endsWith("→")), []);
});

test("AC-8 the Overview shows no button named Create draft", async (t) => {
  const h = await studio(t, { active: [topic], intercept: serve({ rows: [row()] }) });
  await h.waitForCollection([topic.id]);
  await h.openTopic(topic.id);
  await h.detail().getByText("No sources yet").waitFor();
  assert.equal(
    await h.detail().getByRole("button", { name: "Create draft", exact: true }).count(),
    0,
  );
  assert.equal(
    await header(h.page).getByRole("button", { name: "Generate draft", exact: true }).count(),
    1,
  );
});

test("AC-9 a direct link with section=research shows an enabled Generate draft header action once progress is read", async (t) => {
  const h = await studio(t, { active: [topic], intercept: serve({ rows: [row()] }) });
  await h.page.goto(`${studioBase()}/?topic=${topic.id}&section=research`);
  await h.page.getByRole("region", { name: "Topic research" }).waitFor();
  const action = await headerAction(h.page, "Generate draft");
  assert.equal(await action.isEnabled(), true);
  assert.equal(new URL(h.page.url()).searchParams.get("section"), "research");
});

test("AC-10 while the progress response is pending the header action is disabled", async (t) => {
  let gated = false;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const h = await studio(t, {
    active: [topic],
    intercept: async ({ route, url }) => {
      if (url.pathname !== "/api/topic-progress") return false;
      if (!gated) {
        await route.fulfill(ok([row()]));
        return true;
      }
      await gate;
      await route.fulfill(ok([row()])).catch(() => {});
      return true;
    },
  });
  await h.waitForCollection([topic.id]);
  gated = true;
  await h.openTopic(topic.id);
  const action = header(h.page).getByRole("button", { name: "Generate draft", exact: true });
  await action.waitFor();
  assert.equal(await action.isDisabled(), true, "the action is disabled while progress is pending");
  release();
  await headerAction(h.page, "Generate draft");
  assert.equal(await action.isEnabled(), true);
});

test("AC-11 the Post editor section shows no header action", async (t) => {
  const h = await studio(t, {
    active: [topic],
    views: { [`${topic.id}:Post`]: revisionView(topic.id, "Post", { choices: [choice(1)] }) },
    intercept: serve({ rows: [row()] }),
  });
  await h.waitForCollection([topic.id]);
  await h.openTopic(topic.id);
  await headerAction(h.page, "Generate draft");
  await h.button("Post").click();
  await h.outputs().waitFor();
  assert.equal(await header(h.page).locator("button.primary").count(), 0);
  assert.equal(
    await header(h.page).getByRole("button", { name: "Create draft", exact: true }).count(),
    0,
  );
});

test("AC-12 the rename view shows no header action", async (t) => {
  const h = await studio(t, { active: [topic], intercept: serve({ rows: [row()] }) });
  await h.waitForCollection([topic.id]);
  await h.openTopic(topic.id);
  await headerAction(h.page, "Generate draft");
  await h.detail().getByRole("button", { name: "Rename", exact: true }).click();
  await h.detail().getByLabel("Topic title").waitFor();
  assert.equal(await header(h.page).locator("button.primary").count(), 0);
  assert.equal(
    await header(h.page).getByRole("button", { name: "Generate draft", exact: true }).count(),
    0,
  );
});

test("AC-13 the Overview of an archived topic shows no header action and reads no progress", async (t) => {
  let progressReads = 0;
  const h = await studio(t, {
    archived: [topic],
    intercept: async ({ route, url }) => {
      if (url.pathname !== "/api/topic-progress") return false;
      progressReads += 1;
      await route.fulfill(ok([row()]));
      return true;
    },
  });
  await h.waitForCollection([]);
  await h.showCollection("Archive");
  await h.waitForCollection([topic.id]);
  await h.openTopic(topic.id);
  await h.detail().getByText("Workspace").waitFor();
  assert.equal(await header(h.page).locator("button.primary").count(), 0);
  assert.equal(
    await header(h.page).getByRole("button", { name: "Generate draft", exact: true }).count(),
    0,
  );
  assert.equal(progressReads, 0, "an archived topic never reads progress");
});

test("AC-14 the Overview of a topic with no output and a stopped run shows Open draft run", async (t) => {
  const h = await studio(t, {
    active: [topic],
    intercept: serve({ rows: [row()], current: stoppedRun() }),
  });
  await h.waitForCollection([topic.id]);
  await h.openTopic(topic.id);
  const action = await headerAction(h.page, "Open draft run");
  assert.equal(await action.isEnabled(), true);
  assert.equal(
    await header(h.page).getByRole("button", { name: "Generate draft", exact: true }).count(),
    0,
  );
});

test("AC-15 with an unsaved brief direction the header action keeps the typed direction on return", async (t) => {
  const h = await studio(t, { active: [topic], intercept: serve({ rows: [row()] }) });
  await h.waitForCollection([topic.id]);
  await h.openTopic(topic.id);
  await h.button("Brief").click();
  await h.page.getByRole("region", { name: "Topic brief" }).waitFor();
  const direction = h.page.locator("#brief-direction");
  await direction.fill("Keep this unsaved direction");
  await (await headerAction(h.page, "Generate draft")).click();
  await h.page.getByRole("region", { name: "Guided studio" }).waitFor();
  await h.button("Brief").click();
  await h.page.getByRole("region", { name: "Topic brief" }).waitFor();
  await h.page.waitForFunction(
    () => document.querySelector("#brief-direction")?.value === "Keep this unsaved direction",
  );
  assert.equal(await direction.inputValue(), "Keep this unsaved direction");
});
