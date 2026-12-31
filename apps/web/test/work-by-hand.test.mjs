// US-005: Work by hand replaces Production tools, the Work by hand page offers
// Open guided draft only when an output exists, and the Overview hides the
// guided run panel until a run exists or reading it failed. The built studio
// runs on a free loopback port with every API request intercepted, so progress
// rows, runs and briefs are deterministic.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  studio,
  both,
  ok,
  httpError,
  revisionView,
} from "./outputs-browser.mjs";

const topic = both(50, "Synthetic manual tools topic", "Documentary");
const runId = "77777777-7777-4777-8777-000000000050";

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

/** A topic with a saved Post, so the Work by hand page has an output. */
const savedPost = row({
  hasSource: true,
  verified: true,
  brief: 1,
  Post: { version: 1, status: "Draft", needsReview: false },
});

/** A valid stopped run for the Overview's current-run read. */
function stoppedRun() {
  const blocked = { eligible: false, blockedBy: "approval" };
  return {
    topicId: topic.id,
    runId,
    version: 2,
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

/** The Video revision view the Work by hand page reads for a Both topic. */
function views() {
  return {
    [`${topic.id}:Video`]: revisionView(topic.id, "Video", {
      history: [],
      choices: [],
    }),
  };
}

/** Serve progress, AI options, the brief and the current run read. */
function serve({ rows = [row()], current = null, progressStatus = 200 } = {}) {
  return async ({ route, url }) => {
    if (url.pathname === "/api/topic-progress") {
      await route.fulfill(
        progressStatus === 200 ? ok(rows) : httpError(progressStatus),
      );
      return true;
    }
    if (url.pathname === "/api/ai/options") {
      await route.fulfill(ok({ pairs: [], prompt: "Reply with OK" }));
      return true;
    }
    if (url.pathname.endsWith("/brief")) {
      await route.fulfill(ok({ verified: [], history: [] }));
      return true;
    }
    if (url.pathname.endsWith("/studio/current")) {
      await route.fulfill(current === null ? httpError(404) : ok(current));
      return true;
    }
    return false;
  };
}

const card = (page) => page.locator(`[data-topic-id="${topic.id}"]`);
const header = (page) =>
  page.locator('[data-role="topic-detail"] .topic-header');
const guided = (page) => page.getByRole("region", { name: "Guided studio" });
const openGuidedDraft = (page) =>
  page.getByRole("button", { name: "Open guided draft", exact: true });

/** Open the studio on the library; the progress answer is already shown. */
async function library(t, options = {}) {
  const h = await studio(t, {
    active: [topic],
    views: views(),
    intercept: serve(options),
  });
  await h.waitForCollection([topic.id]);
  return h;
}

/** Open the topic from the library card's Work by hand button. */
async function workByHand(t, options = {}) {
  const h = await library(t, options);
  await card(h.page)
    .getByRole("button", { name: "Work by hand", exact: true })
    .click();
  await h.page
    .getByRole("heading", { name: "Work by hand", exact: true })
    .waitFor();
  return h;
}

test("AC-1 activating Work by hand on a library card opens the topic with address parameter section=generate", async (t) => {
  const h = await library(t);
  await card(h.page)
    .getByRole("button", { name: "Work by hand", exact: true })
    .click();
  await h.detail().waitFor();
  const params = new URL(h.page.url()).searchParams;
  assert.equal(params.get("topic"), topic.id);
  assert.equal(params.get("section"), "generate");
});

test("AC-2 the Work by hand page shows the heading Work by hand", async (t) => {
  const h = await workByHand(t);
  const heading = h.page.getByRole("heading", {
    name: "Work by hand",
    exact: true,
  });
  assert.equal(await heading.count(), 1);
  assert.equal(await heading.isVisible(), true);
  // The page content is unchanged: the saved inputs are still checked.
  await h.page.getByText("Start with a source", { exact: true }).waitFor();
});

test("AC-3 the topic header offers a Work by hand button on the Overview", async (t) => {
  const h = await library(t);
  await h.openTopic(topic.id);
  const action = header(h.page).getByRole("button", {
    name: "Work by hand",
    exact: true,
  });
  await action.waitFor();
  assert.equal(await action.isVisible(), true);
});

test("AC-4 the Work by hand page of a topic with a saved Post shows Open guided draft", async (t) => {
  const h = await workByHand(t, { rows: [savedPost] });
  await openGuidedDraft(h.page).waitFor();
  assert.equal(await openGuidedDraft(h.page).isVisible(), true);
});

test("AC-5 activating Open guided draft opens the guided studio section", async (t) => {
  const h = await workByHand(t, { rows: [savedPost] });
  await openGuidedDraft(h.page).click();
  await guided(h.page).waitFor();
  assert.equal(new URL(h.page.url()).searchParams.get("section"), "studio");
});

test("AC-6 the Work by hand page shows no Open guided draft button when the topic has no output", async (t) => {
  const h = await library(t, { rows: [row()] });
  await card(h.page).getByText("No sources yet").waitFor();
  const read = h.page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/topic-progress",
  );
  await card(h.page)
    .getByRole("button", { name: "Work by hand", exact: true })
    .click();
  await read;
  await h.page
    .getByRole("heading", { name: "Work by hand", exact: true })
    .waitFor();
  assert.equal(await openGuidedDraft(h.page).count(), 0);
});

test("AC-7 the Work by hand page shows no Open guided draft button when progress is unavailable", async (t) => {
  // The topic has a saved Post, so only the failed progress read can hide it.
  const h = await library(t, { rows: [savedPost], progressStatus: 503 });
  await card(h.page).getByText("Progress unavailable").waitFor();
  const read = h.page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/topic-progress",
  );
  await card(h.page)
    .getByRole("button", { name: "Work by hand", exact: true })
    .click();
  await read;
  await h.page
    .getByRole("heading", { name: "Work by hand", exact: true })
    .waitFor();
  assert.equal(await openGuidedDraft(h.page).count(), 0);
});

test("AC-8 the Overview of a topic with no run shows no Guided studio region", async (t) => {
  const h = await library(t, { rows: [row()], current: null });
  const read = h.page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith("/studio/current"),
  );
  await h.openTopic(topic.id);
  await read;
  await h.detail().getByText("Workspace").waitFor();
  assert.equal(await guided(h.page).count(), 0);
  assert.equal(await h.page.getByText("No active draft run.").count(), 0);
});

test("AC-9 when reading the current run answers 503 the Overview shows Recheck run", async (t) => {
  let failing = true;
  const h = await studio(t, {
    active: [topic],
    views: views(),
    intercept: async ({ route, url }) => {
      if (url.pathname.endsWith("/studio/current")) {
        await route.fulfill(failing ? httpError(503) : httpError(404));
        return true;
      }
      return serve({ rows: [row()] })({ route, url });
    },
  });
  await h.waitForCollection([topic.id]);
  await h.openTopic(topic.id);
  const recheck = guided(h.page).getByRole("button", {
    name: "Recheck run",
    exact: true,
  });
  await recheck.waitFor();
  assert.equal(await guided(h.page).getByRole("alert").count(), 1);
  // A recheck that succeeds without a run hides the panel again: it is shown
  // only while a run exists or reading it failed.
  failing = false;
  await recheck.click();
  await guided(h.page).waitFor({ state: "hidden" });
  assert.equal(await guided(h.page).count(), 0);
});

test("a stopped run keeps the Overview guided run panel", async (t) => {
  const h = await studio(t, {
    active: [topic],
    views: views(),
    intercept: serve({ rows: [row()], current: stoppedRun() }),
  });
  await h.waitForCollection([topic.id]);
  await h.openTopic(topic.id);
  await guided(h.page).getByText("Stopped by the creator").waitFor();
  assert.equal(await guided(h.page).count(), 1);
});
