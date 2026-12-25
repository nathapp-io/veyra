// Browser scenarios for US-003: one export in flight at a time across both
// formats, superseded attempts discarded, and explicit verification versus
// local-failure recovery in the mounted studio's Post Private review.
import test from "node:test";
import assert from "node:assert/strict";
import {
  studio, post, both, ok, httpError, choice, revisionId, snapshotId,
  revisionEntry, revisionView, approved, inReview,
} from "./outputs-browser.mjs";

const VERIFY_MESSAGE = "Could not verify Post. Reload to retry.";
const LOCAL_MESSAGE = "Download failed. Try again.";

const readPath = (topicId, kind = "Post") =>
  `/api/topics/${topicId}/outputs/${kind}/revisions`;

const approvedPost = (topicId, text = "Saved body", revision = 2) =>
  revisionView(topicId, "Post", {
    history: [
      revisionEntry({
        topicId,
        kind: "Post",
        version: 2,
        briefVersion: 2,
        text,
        revision,
        editorial: approved(),
      }),
    ],
    choices: [choice(2)],
  });

const videoView = (topicId) =>
  revisionView(topicId, "Video", {
    history: [
      revisionEntry({
        topicId,
        kind: "Video",
        version: 1,
        briefVersion: 1,
        text: "Video text",
        revision: 1,
      }),
    ],
    choices: [choice(1)],
  });

/** Every Post revisions read the page has issued, automatic ones included. */
const readsOf = (h, topicId, kind = "Post") =>
  h.requests.filter((r) => r.method === "GET" && r.path === readPath(topicId, kind));

const downloadsOf = (h, topicId, kind = "Post") =>
  h.requests.filter((r) => r.method === "POST" && r.path === readPath(topicId, kind));

/** The download labels a creator could actually activate right now. */
const enabledDownloads = (h) =>
  h
    .outputs()
    .locator('[data-role="post-download-actions"] button')
    .evaluateAll((buttons) =>
      buttons.filter((b) => !b.disabled).map((b) => b.textContent.trim()),
    );

const review = (h) => h.outputs().locator('[data-role="saved-review"]');
const exportError = (h) => h.outputs().locator('[data-role="post-export-error"]');
const draft = (h) => h.outputs().locator('[data-role="outputs-draft"]');
const named = (h, name) =>
  h.outputs().getByRole("button", { name, exact: true });

/** Poll `check` until it is truthy, or fail with what was awaited. */
async function until(check, what, ms = 3000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/**
 * A switch in front of every Post revisions read. `"fixture"` lets the shared
 * harness answer; `"hold"` parks the route so the test can answer it later;
 * `"abort"` fails the network read; a number answers with that HTTP error; a
 * function supplies the raw fulfill options.
 */
function readSwitch(topicId) {
  const state = { mode: "fixture", save: "fixture", held: [], heldSaves: [] };
  return {
    held: state.held,
    heldSaves: state.heldSaves,
    set(mode) {
      state.mode = mode;
    },
    holdSaves() {
      state.save = "hold";
    },
    intercept: async ({ route, request, url }) => {
      if (url.pathname !== readPath(topicId)) return false;
      if (request.method() === "POST") {
        if (state.save !== "hold") return false;
        state.heldSaves.push(route);
        return true;
      }
      if (request.method() !== "GET") return false;
      const mode = state.mode;
      if (mode === "fixture") return false;
      if (mode === "hold") {
        state.held.push(route);
        return true;
      }
      if (mode === "abort") {
        await route.abort("failed");
        return true;
      }
      if (typeof mode === "number") {
        await route.fulfill(httpError(mode));
        return true;
      }
      if (typeof mode === "function") {
        await route.fulfill(await mode());
        return true;
      }
      throw new Error(`unknown read mode ${String(mode)}`);
    },
  };
}

/** Open Outputs on a topic whose head is an unflagged Approved r2 Post. */
async function open(t, topic, control, views) {
  const h = await studio(t, {
    active: [topic],
    views: views ?? { [`${topic.id}:Post`]: approvedPost(topic.id) },
    intercept: control.intercept,
  });
  await h.waitForCollection([topic.id]);
  await h.openOutputs(topic.id);
  await h.outputs().locator('[data-role="post-download-actions"]').waitFor();
  return h;
}

async function openBoth(t, topic, control) {
  const views = {
    [`${topic.id}:Post`]: approvedPost(topic.id),
    [`${topic.id}:Video`]: videoView(topic.id),
  };
  const h = await studio(t, { active: [topic], views, intercept: control.intercept });
  await h.waitForCollection([topic.id]);
  await h.openOutputs(topic.id);
  await h.outputs().locator('[data-role="post-download-actions"]').waitFor();
  return h;
}

/** Switch kind inside the mounted panel and wait for that kind's saved head. */
async function switchKind(h, kind) {
  await named(h, kind).click();
  await h.page.waitForFunction(
    (expected) =>
      document
        .querySelector('[data-role="saved-review"]')
        ?.getAttribute("aria-label")
        ?.startsWith(`${expected} r`),
    kind,
  );
}

test("AC-1: a Plain text click while a Markdown read is held issues no second export GET", async (t) => {
  const topic = post(301, "Concurrent formats");
  const control = readSwitch(topic.id);
  const h = await open(t, topic, control);
  control.set("hold");
  await named(h, "Markdown").click();
  await until(() => control.held.length === 1, "the held Markdown read");
  assert.equal(
    await h.outputs().locator('[data-role="post-export-pending"]').count(),
    1,
    "the pending verification is rendered",
  );
  await named(h, "Plain text").click();
  await h.page.waitForTimeout(250);
  assert.equal(readsOf(h, topic.id).length, 2, "one automatic load and one export read");
  assert.equal(control.held.length, 1, "the second format issued no read");
  await control.held[0].fulfill(ok(approvedPost(topic.id)));
  await h.page.waitForTimeout(150);
});

test("AC-2: a repeated Markdown click before the held read resolves formats once", async (t) => {
  const topic = post(302, "Repeated click");
  const control = readSwitch(topic.id);
  const h = await open(t, topic, control, {
    [`${topic.id}:Post`]: approvedPost(topic.id, "Checked body"),
  });
  await h.page.evaluate(() => {
    window.__formatted = [];
    window.__veyraPostExportFormatter = (revision, format) => {
      window.__formatted.push({ revision, format });
      return { filename: `spy-${format}.txt`, blob: new Blob([revision.text]) };
    };
  });
  control.set("hold");
  await named(h, "Markdown").click();
  await until(() => control.held.length === 1, "the held Markdown read");
  await named(h, "Markdown").click();
  await h.page.waitForTimeout(200);
  assert.equal(control.held.length, 1, "the repeat issued no read");
  await control.held[0].fulfill(ok(approvedPost(topic.id, "Checked body")));
  await until(
    async () => (await h.page.evaluate(() => window.__formatted.length)) === 1,
    "one formatter call",
  );
  await h.page.waitForTimeout(150);
  const calls = await h.page.evaluate(() => window.__formatted);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].format, "md");
  assert.deepEqual(calls[0].revision, {
    id: revisionId(2),
    topicId: topic.id,
    snapshotId: snapshotId(2),
    kind: "Post",
    version: 2,
    text: "Checked body",
  });
});

test("AC-3: downloads are disabled during a save and during a revisions read", async (t) => {
  const topic = post(310, "Busy");
  const control = readSwitch(topic.id);
  const h = await open(t, topic, control);
  const downloads = [];
  h.page.on("download", (d) => downloads.push(d));
  assert.deepEqual(await enabledDownloads(h), ["Markdown", "Plain text"]);
  await draft(h).fill("A new draft to save");
  control.holdSaves();
  await named(h, "Save revision").click();
  await until(() => control.heldSaves.length === 1, "the held save");
  assert.deepEqual(await enabledDownloads(h), []);
  assert.equal(await enabledDownloads(h).then((labels) => labels.length), 0);
  await control.heldSaves[0].fulfill(httpError(500));
  await h.outputs().locator('[data-role="outputs-save-error"]').waitFor();
  control.set("hold");
  await named(h, "Reload outputs").click();
  await until(() => control.held.length === 1, "the held revisions read");
  assert.deepEqual(await enabledDownloads(h), [], "a blocked save also disables downloads");
  assert.equal(downloads.length, 0);
  await control.held[0].fulfill(ok(approvedPost(topic.id)));
  await until(
    async () => (await enabledDownloads(h)).length === 2,
    "downloads offered again once the save block clears",
  );
});

test("AC-3: downloads are disabled while a decision recovery stands", async (t) => {
  const topic = post(313, "Decision recovery");
  const control = readSwitch(topic.id);
  const inReviewView = revisionView(topic.id, "Post", {
    history: [
      revisionEntry({
        topicId: topic.id,
        kind: "Post",
        version: 2,
        briefVersion: 2,
        text: "In review text",
        revision: 2,
        editorial: inReview(),
      }),
    ],
    choices: [choice(2)],
  });
  const h = await studio(t, {
    active: [topic],
    views: { [`${topic.id}:Post`]: inReviewView },
    intercept: control.intercept,
  });
  await h.waitForCollection([topic.id]);
  await h.openOutputs(topic.id);
  await review(h).waitFor();
  await h.outputs().locator('[data-role="decision-actions"]').getByRole("button", { name: "Approve r2", exact: true }).click();
  await h.page.locator('[data-role="decision-dialog"]').waitFor();
  // The saved head moves to an Approved revision behind the open dialog.
  h.fixture.setView(topic.id, "Post", approvedPost(topic.id, "Approved head", 5));
  await named(h, "Reload outputs").dispatchEvent("click");
  await h.outputs().locator('[data-role="post-download-actions"]').waitFor();
  await h.page.locator('[data-role="decision-confirm"]').click();
  await h.outputs().locator('[data-role="decision-error"]').waitFor();
  assert.deepEqual(await enabledDownloads(h), []);
  assert.equal(downloadsOf(h, topic.id).length, 0, "no decision was posted");
});

test("AC-4: while an export read is held with a valid dirty draft Save and every reload are disabled", async (t) => {
  const topic = post(311, "Dirty draft");
  const control = readSwitch(topic.id);
  const h = await open(t, topic, control);
  await draft(h).fill("A valid dirty draft");
  control.set("hold");
  // One synchronous burst so each handler races the render that disables it.
  await h.page.evaluate(() => {
    const buttons = Array.from(document.querySelectorAll('[data-role="outputs"] button'));
    const byLabel = (label) => buttons.filter((b) => b.textContent.trim() === label);
    for (const button of byLabel("Markdown")) button.click();
    for (const button of byLabel("Save revision")) button.click();
    for (const button of byLabel("Reload outputs")) button.click();
  });
  await until(() => control.held.length >= 1, "the held export read");
  await h.page.waitForTimeout(200);
  assert.equal(control.held.length, 1, "no second read started");
  assert.equal(downloadsOf(h, topic.id).length, 0, "no save bypassed the lock");
  assert.equal(readsOf(h, topic.id).length, 2);
  const enabled = await h
    .outputs()
    .locator("button")
    .evaluateAll((buttons) =>
      buttons.filter((b) => !b.disabled).map((b) => b.textContent.trim()),
    );
  assert.deepEqual(
    enabled.filter((label) => label === "Save revision" || label === "Reload outputs"),
    [],
  );
  assert.equal(await named(h, "Save revision").isDisabled(), true);
  assert.equal(await named(h, "Reload outputs").isDisabled(), true);
  await control.held[0].fulfill(ok(approvedPost(topic.id)));
  await h.page.waitForTimeout(150);
  assert.equal(await draft(h).inputValue(), "A valid dirty draft");
});

test("AC-5: leaving Post for Video and back before the held read resolves starts no file", async (t) => {
  const topic = both(350, "Departure");
  const control = readSwitch(topic.id);
  const h = await openBoth(t, topic, control);
  await h.page.evaluate(() => {
    const create = URL.createObjectURL.bind(URL);
    window.__urls = 0;
    URL.createObjectURL = (blob) => {
      window.__urls += 1;
      return create(blob);
    };
  });
  const downloads = [];
  h.page.on("download", (d) => downloads.push(d));
  control.set("hold");
  await named(h, "Markdown").click();
  await until(() => control.held.length === 1, "the held export read");
  control.set("fixture");
  await switchKind(h, "Video");
  await switchKind(h, "Post");
  await h.outputs().locator('[data-role="post-download-actions"]').waitFor();
  // The abandoned attempt answers with a perfectly eligible head.
  await control.held[0].fulfill(ok(approvedPost(topic.id))).catch(() => {});
  await h.page.waitForTimeout(250);
  assert.equal(await h.page.evaluate(() => window.__urls), 0, "no object URL was allocated");
  assert.equal(downloads.length, 0);
  assert.equal(await exportError(h).count(), 0);
  // The panel's own reload must finish before its downloads are enabled.
  await until(async () => (await enabledDownloads(h)).length === 2, "enabled downloads");
  assert.deepEqual(await enabledDownloads(h), ["Markdown", "Plain text"]);
});

test("AC-6: closing Outputs and reopening it before the old read fails leaves a clean panel", async (t) => {
  const topic = post(351, "Reopen");
  const control = readSwitch(topic.id);
  const h = await open(t, topic, control);
  control.set("hold");
  await named(h, "Markdown").click();
  await until(() => control.held.length === 1, "the held export read");
  control.set("fixture");
  await named(h, "Back to topic").click();
  await h.detail().getByRole("button", { name: "Outputs", exact: true }).click();
  await h.outputs().locator('[data-role="post-download-actions"]').waitFor();
  // The abandoned attempt now fails.
  await control.held[0].fulfill(httpError(503)).catch(() => {});
  await h.page.waitForTimeout(250);
  assert.equal(await exportError(h).count(), 0, "the stale failure never reaches the new panel");
  // The panel's own reload must finish before its downloads are enabled.
  await until(async () => (await enabledDownloads(h)).length === 2, "enabled downloads");
  assert.deepEqual(await enabledDownloads(h), ["Markdown", "Plain text"]);
  assert.equal(downloadsOf(h, topic.id).length, 0);
  // The new panel's own failed verification is reported, so the absence above
  // is the discarded stale failure rather than a missing error surface.
  control.set(503);
  await named(h, "Markdown").click();
  await exportError(h).waitFor();
  assert.equal(
    await review(h).locator('[data-role="post-export-error"] p').textContent(),
    VERIFY_MESSAGE,
  );
  assert.equal(await h.page.getByText(VERIFY_MESSAGE, { exact: true }).count(), 1);
});

test("AC-7: a failed network read or any rejected verification response shows the verify message in Private review", async (t) => {
  const cases = [
    ["network failure", "abort"],
    ["HTTP 503", 503],
    ["invalid JSON", () => ({ status: 200, contentType: "application/json", body: "{" })],
    ["rejected envelope", () => ({ status: 200, contentType: "application/json", body: JSON.stringify({ ret: -1, data: null }) })],
    ["moved head", (topic) => ok(approvedPost(topic.id, "Changed body", 7))],
    ["no longer approved", (topic) => ok(revisionView(topic.id, "Post", {
      history: [revisionEntry({ topicId: topic.id, kind: "Post", version: 2, briefVersion: 2, text: "Saved body", revision: 2 })],
      choices: [choice(2)],
    }))],
  ];
  for (const [index, [name, mode]] of cases.entries()) {
    const topic = post(340 + index, name);
    const control = readSwitch(topic.id);
    const h = await open(t, topic, control);
    const downloads = [];
    h.page.on("download", (d) => downloads.push(d));
    control.set(typeof mode === "function" ? () => mode(topic) : mode);
    await named(h, "Markdown").click();
    await exportError(h).waitFor();
    assert.equal(
      await review(h).locator('[data-role="post-export-error"] p').textContent(),
      VERIFY_MESSAGE,
      name,
    );
    assert.equal(await h.page.getByText(VERIFY_MESSAGE, { exact: true }).count(), 1, name);
    assert.deepEqual(await enabledDownloads(h), [], name);
    assert.equal(downloads.length, 0, name);
    assert.equal(await review(h).getByText(VERIFY_MESSAGE, { exact: true }).count(), 1, name);
  }
});

test("AC-8, AC-9, AC-10: a verification block survives departure and automatic reads until a successful manual Reload", async (t) => {
  const topic = both(320, "Latch");
  const control = readSwitch(topic.id);
  const h = await openBoth(t, topic, control);
  const downloads = [];
  h.page.on("download", (d) => downloads.push(d));
  control.set(503);
  await named(h, "Markdown").click();
  await exportError(h).waitFor();
  const trace = [await enabledDownloads(h)];
  control.set("fixture");
  await switchKind(h, "Video");
  await switchKind(h, "Post");
  await h.outputs().locator('[data-role="post-download-actions"]').waitFor();
  trace.push(await enabledDownloads(h));
  control.set(503);
  await named(h, "Reload outputs").click();
  await h.outputs().locator('[data-role="outputs-error"]').waitFor();
  control.set("fixture");
  trace.push(await enabledDownloads(h));
  assert.deepEqual(trace, [[], [], []]);
  assert.equal(downloads.length, 0, "no download started without another click");
  // AC-9 and AC-10: a successful manual Reload of an eligible head re-enables.
  await named(h, "Reload outputs").click();
  await until(
    async () => (await enabledDownloads(h)).length === 2,
    "downloads offered after a successful manual Reload",
  );
  assert.equal(await exportError(h).count(), 0, "the block cleared with the Reload");
  assert.equal(downloads.length, 0, "a Reload never starts a download by itself");
  await named(h, "Markdown").click();
  await until(() => downloads.length === 1, "the explicit download after recovery");
  assert.equal(downloads[0].suggestedFilename(), `topic-${topic.id}-post-r2.md`);
});

test("a manual Video Reload does not clear the Post verification block", async (t) => {
  const topic = both(322, "Video reload");
  const control = readSwitch(topic.id);
  const h = await openBoth(t, topic, control);
  control.set(503);
  await named(h, "Markdown").click();
  await exportError(h).waitFor();
  control.set("fixture");
  await switchKind(h, "Video");
  await named(h, "Reload outputs").click();
  await until(
    async () => (await h.outputs().locator('[data-role="outputs-error"]').count()) === 0,
    "the Video reload to settle",
  );
  await switchKind(h, "Post");
  await h.outputs().locator('[data-role="post-download-actions"]').waitFor();
  // The Post head was never re-confirmed, so the block still stands.
  assert.deepEqual(await enabledDownloads(h), []);
  assert.equal(
    await review(h).locator('[data-role="post-export-error"] p').textContent(),
    VERIFY_MESSAGE,
  );
});

test("AC-11: a successful manual Reload onto a newer Draft leaves the old approval ineligible", async (t) => {
  const topic = post(321, "Newer draft");
  const control = readSwitch(topic.id);
  const h = await open(t, topic, control);
  control.set(503);
  await named(h, "Markdown").click();
  await exportError(h).waitFor();
  h.fixture.setView(
    topic.id,
    "Post",
    revisionView(topic.id, "Post", {
      history: [
        revisionEntry({
          topicId: topic.id,
          kind: "Post",
          version: 3,
          briefVersion: 2,
          text: "newer draft",
          revision: 3,
        }),
      ],
      choices: [choice(2)],
    }),
  );
  control.set("fixture");
  await named(h, "Reload outputs").click();
  await h.page.waitForFunction(
    () =>
      document.querySelector('[data-role="saved-review"] [data-part="revision-text"]')
        ?.textContent === "newer draft",
  );
  assert.equal(await h.outputs().locator('[data-role="post-download-actions"]').count(), 0);
  assert.deepEqual(await enabledDownloads(h), []);
  const downloads = [];
  h.page.on("download", (d) => downloads.push(d));
  await h.page.waitForTimeout(150);
  assert.equal(downloads.length, 0);
  assert.equal(await h.outputs().locator('[data-role="review-primary"]').textContent(), "Draft");
});

test("AC-12, AC-13, AC-14, AC-15: a dispatch exception is reported locally, releases the URL and later clicks verify fresh", async (t) => {
  const topic = post(330, "Dispatch failure");
  const control = readSwitch(topic.id);
  const h = await open(t, topic, control);
  await h.page.evaluate(() => {
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    window.__created = 0;
    window.__revoked = 0;
    URL.createObjectURL = (blob) => {
      window.__created += 1;
      return create(blob);
    };
    URL.revokeObjectURL = (url) => {
      window.__revoked += 1;
      return revoke(url);
    };
    const dispatch = HTMLAnchorElement.prototype.click;
    window.__restoreDispatch = () => {
      HTMLAnchorElement.prototype.click = dispatch;
    };
    HTMLAnchorElement.prototype.click = function () {
      throw new Error("dispatch blocked");
    };
  });
  const downloads = [];
  h.page.on("download", (d) => downloads.push(d));
  await named(h, "Markdown").click();
  await exportError(h).waitFor();
  assert.equal(
    await review(h).locator('[data-role="post-export-error"] p').textContent(),
    LOCAL_MESSAGE,
  );
  assert.equal(await h.page.getByText(LOCAL_MESSAGE, { exact: true }).count(), 1);
  assert.equal(downloads.length, 0);
  assert.equal(await h.page.evaluate(() => window.__created), 1);
  assert.equal(await h.page.evaluate(() => window.__revoked), 1, "the object URL was released");
  assert.equal(readsOf(h, topic.id).length, 2);
  // AC-14: another explicit click verifies again rather than reusing the read.
  await h.page.evaluate(() => window.__restoreDispatch());
  await named(h, "Markdown").click();
  await until(() => readsOf(h, topic.id).length === 3, "a fresh verification read");
  await until(() => downloads.length === 1, "the recovered download");
  assert.equal(await exportError(h).count(), 0);
  assert.equal(downloads[0].suggestedFilename(), `topic-${topic.id}-post-r2.md`);
  // AC-15: the other format verifies on its own fresh read too.
  await named(h, "Plain text").click();
  await until(() => readsOf(h, topic.id).length === 4, "the Plain text verification read");
  await until(() => downloads.length === 2, "the Plain text download");
  assert.equal(downloads[1].suggestedFilename(), `topic-${topic.id}-post-r2.txt`);
});
